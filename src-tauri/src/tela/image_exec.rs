// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! 统一图像生成与二次采样执行引擎（快捷创作生图/精修与导演台工作坊共用）
//!
//! 封装：
//! - 模型能力识别（Ideogram 4.6 vs H3-Image 16MP）与二次采样尺寸/潜空间放大参数计算
//! - 首轮推理（原生 `--latent-upscaler` CLI / HTTP `/v1/images/*` + 自动 CLI 回退）
//! - 二轮串联精修（`--canvas <一轮图> --denoise <d> --size <w2>x<h2)`）

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;

const HTTP_IMAGE_GEN_TIMEOUT: Duration = Duration::from_secs(600);
const HTTP_IMAGE_FETCH_TIMEOUT: Duration = Duration::from_secs(60);

async fn wait_for_cancel(controller: &RenderController) {
    loop {
        if controller.is_cancelled() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

fn cancelled_image_failure() -> ImagePassFailure {
    ImagePassFailure {
        error: AppError::msg("已取消当前生成任务"),
        execution_path: "serve",
        cancelled: true,
    }
}

use crate::error::{AppError, AppResult};
use crate::events::AppEventSink;
use crate::paths::{AppConfig, AppPaths};
use crate::tela::cli::{
    extract_tela_error, is_http_option_disallowed, is_ledger_gate_bug, is_vram_oom_error,
    run_tela_cli_render,
};
use crate::tela::controller::RenderController;
use crate::tela::supervisor::TelaSupervisor;

/// 图像模型能力画像
#[derive(Debug, Clone, Copy)]
pub struct ImageModelCaps {
    pub is_ideogram: bool,
    pub is_h3_image: bool,
    pub max_mp: f64,
}

impl ImageModelCaps {
    pub fn from_model(model: &str) -> Self {
        let low = model.to_ascii_lowercase();
        let is_ideogram = low.contains("ideogram");
        let is_h3_image = low.contains("h3_image") || low.contains("h3-image");
        let max_mp = if is_h3_image { 16.0 } else { 4.0 };
        Self {
            is_ideogram,
            is_h3_image,
            max_mp,
        }
    }
}

/// 按目标放大倍率与当前模型像素上限计算 32px 对齐的目标分辨率（用于图片二次采样放大）。
pub fn compute_scaled_image_dims(w: u32, h: u32, scale: f64, max_mp: f64) -> (u32, u32) {
    let s = scale.clamp(1.0, 2.0);
    let mut tw = ((w as f64 * s) / 32.0).round() as u32 * 32;
    let mut th = ((h as f64 * s) / 32.0).round() as u32 * 32;
    let mp = (tw as f64 * th as f64) / 1_000_000.0;
    if mp > max_mp {
        let factor = (max_mp / mp).sqrt();
        tw = (((tw as f64 * factor) / 32.0).floor() as u32 * 32).max(256);
        th = (((th as f64 * factor) / 32.0).floor() as u32 * 32).max(256);
    }
    (tw.max(256), th.max(256))
}

/// 格式化缩放倍率令牌（如 `1.5` -> `"1.5"`, `2.0` -> `"2"`）
pub fn format_scale_token(scale: f64) -> String {
    let rounded = (scale * 10.0).round() / 10.0;
    if (rounded - rounded.round()).abs() < 0.05 {
        format!("{}", rounded.round() as u32)
    } else {
        format!("{rounded:.1}")
    }
}

/// 构造 H3-Image 原生潜空间放大二次采样规格（`--latent-upscaler <model>:x<scale>:denoise=<d>:steps=<n>`）。
pub fn build_image_latent_upscaler_spec(
    upscaler_file: &str,
    scale: f64,
    denoise: f64,
    steps: u32,
) -> String {
    let s_tok = format_scale_token(scale.clamp(1.2, 2.0));
    let d = denoise.clamp(0.15, 0.75);
    let st = steps.clamp(2, 16);
    format!("{upscaler_file}:x{s_tok}:denoise={d:.2}:steps={st}")
}

/// 若「基础尺寸 × 潜空间放大倍率」超出当前模型像素上限，按比例收缩首轮基础尺寸以防 OOM。
pub fn clamp_base_dims_for_latent_upscale(w: u32, h: u32, scale: f64, max_mp: f64) -> (u32, u32) {
    let final_mp = (w as f64 * scale) * (h as f64 * scale) / 1_000_000.0;
    if final_mp > max_mp {
        let shrink = (max_mp / final_mp).sqrt();
        (
            (((w as f64 * shrink) / 32.0).floor() as u32 * 32).max(256),
            (((h as f64 * shrink) / 32.0).floor() as u32 * 32).max(256),
        )
    } else {
        (w, h)
    }
}

pub struct ImagePassOutcome {
    pub used_model: String,
    pub execution_path: &'static str,
}

pub struct ImagePassFailure {
    pub error: AppError,
    pub execution_path: &'static str,
    pub cancelled: bool,
}

/// 执行首轮图像推理（支持原生潜空间放大直连 CLI，或 HTTP `/v1/images/*` + 自动 CLI 回退），直接落盘到 `out_png`。
#[allow(clippy::too_many_arguments)]
pub async fn execute_image_pass(
    app: Option<&AppEventSink>,
    paths: &AppPaths,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    selected_model: &str,
    is_edit: bool,
    force_cli_latent_upscale: bool,
    body: &Value,
    out_png: &Path,
    job_id: &str,
    project_id: &str,
    shot_id: &str,
    shot_title: &str,
) -> Result<ImagePassOutcome, ImagePassFailure> {
    let payload = if force_cli_latent_upscale {
        None
    } else {
        crate::tela::client::http_render_body(paths, cfg, body)
            .map_err(|error| ImagePassFailure {error, execution_path: "serve", cancelled: false})?
    };
    let Some(payload) = payload else {
        let execution_path = if force_cli_latent_upscale { "cli_latent_upscale" } else { "cli_fallback" };
        run_tela_cli_render(
            app,
            paths,
            supervisor,
            Some(controller),
            cfg,
            body,
            out_png,
            true,
            job_id,
            project_id,
            shot_id,
            shot_title,
        )
        .await
        .map_err(|err| {
            let cancelled = err.to_string().contains("已取消");
            ImagePassFailure {
                error: err,
                execution_path,
                cancelled,
            }
        })?;
        return Ok(ImagePassOutcome {
            used_model: selected_model.to_string(),
            execution_path,
        });
    };

    if controller.is_cancelled() {
        return Err(cancelled_image_failure());
    }

    let (port, api_key) = supervisor
        .ensure_started_for(cfg, Some(selected_model))
        .await
        .map_err(|error| ImagePassFailure {
            error,
            execution_path: "serve",
            cancelled: false,
        })?;
    let http = supervisor.http();
    let endpoint = if is_edit {
        format!("http://127.0.0.1:{port}/v1/images/edits")
    } else {
        format!("http://127.0.0.1:{port}/v1/images/generations")
    };

    let payload_bytes = serde_json::to_vec(&payload).map_err(|e| ImagePassFailure {
        error: AppError::from(e),
        execution_path: "serve",
        cancelled: false,
    })?;
    let post_fut = http
        .post(&endpoint)
        .timeout(HTTP_IMAGE_GEN_TIMEOUT)
        .header("Authorization", format!("Bearer {api_key}"))
        .header("Content-Type", "application/json")
        .header("Content-Length", payload_bytes.len().to_string())
        .body(payload_bytes)
        .send();
    let resp = tokio::select! {
        biased;
        _ = wait_for_cancel(controller) => {
            return Err(cancelled_image_failure());
        }
        res = post_fut => {
            res.map_err(|err| ImagePassFailure {
                error: AppError::msg(format!("连接本地推理引擎失败: {err}")),
                execution_path: "serve",
                cancelled: false,
            })?
        }
    };

    let st = resp.status();
    let txt = tokio::select! {
        biased;
        _ = wait_for_cancel(controller) => {
            return Err(cancelled_image_failure());
        }
        res = resp.text() => res.unwrap_or_default(),
    };
    if controller.is_cancelled() {
        return Err(cancelled_image_failure());
    }
    let should_cli_fallback = !st.is_success()
        && (is_ledger_gate_bug(&txt)
            || is_vram_oom_error(&txt)
            || is_http_option_disallowed(&txt));

    if should_cli_fallback {
        run_tela_cli_render(
            app,
            paths,
            supervisor,
            Some(controller),
            cfg,
            body,
            out_png,
            true,
            job_id,
            project_id,
            shot_id,
            shot_title,
        )
        .await
        .map_err(|err| {
            let cancelled = err.to_string().contains("已取消");
            ImagePassFailure {
                error: err,
                execution_path: "cli_fallback",
                cancelled,
            }
        })?;
        return Ok(ImagePassOutcome {
            used_model: selected_model.to_string(),
            execution_path: "cli_fallback",
        });
    }

    if !st.is_success() {
        return Err(ImagePassFailure {
            error: AppError::msg(extract_tela_error(&txt)),
            execution_path: "serve",
            cancelled: false,
        });
    }

    let val: Value = serde_json::from_str(&txt).map_err(|e| ImagePassFailure {
        error: AppError::from(e),
        execution_path: "serve",
        cancelled: false,
    })?;
    let img_url = val
        .pointer("/data/0/url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| ImagePassFailure {
            error: AppError::msg("引擎未返回生成图像地址"),
            execution_path: "serve",
            cancelled: false,
        })?;
    // The engine may echo the absolute --checkpoint. Keep the portable
    // selection for history and the optional second pass.
    let used_model = selected_model.to_owned();

    let fetch_fut = http
        .get(img_url)
        .timeout(HTTP_IMAGE_FETCH_TIMEOUT)
        .header("Authorization", format!("Bearer {api_key}"))
        .send();
    let img_resp = tokio::select! {
        biased;
        _ = wait_for_cancel(controller) => {
            return Err(cancelled_image_failure());
        }
        res = fetch_fut => {
            res.map_err(|e| ImagePassFailure {
                error: AppError::from(e),
                execution_path: "serve",
                cancelled: false,
            })?
        }
    };
    if !img_resp.status().is_success() {
        return Err(ImagePassFailure {
            error: AppError::msg("下载生成图片失败"),
            execution_path: "serve",
            cancelled: false,
        });
    }
    let bytes = tokio::select! {
        biased;
        _ = wait_for_cancel(controller) => {
            return Err(cancelled_image_failure());
        }
        res = img_resp.bytes() => {
            res.map_err(|e| ImagePassFailure {
                error: AppError::from(e),
                execution_path: "serve",
                cancelled: false,
            })?
        }
    };
    if controller.is_cancelled() {
        return Err(cancelled_image_failure());
    }
    let write_res: AppResult<()> = async {
        let mut f = tokio::fs::File::create(out_png).await?;
        f.write_all(&bytes).await?;
        f.flush().await?;
        Ok(())
    }
    .await;
    if let Err(error) = write_res {
        let _ = tokio::fs::remove_file(out_png).await;
        return Err(ImagePassFailure {
            error,
            execution_path: "serve",
            cancelled: false,
        });
    }

    Ok(ImagePassOutcome {
        used_model,
        execution_path: "serve",
    })
}

/// 构造以 `--canvas <src_png> --denoise <d> --size <w2>x<h2)` 为核心的二次采样请求载荷。
#[allow(clippy::too_many_arguments)]
pub fn build_canvas_refine_body(
    model: &str,
    caps: ImageModelCaps,
    prompt: &str,
    canvas_path: &Path,
    w2: u32,
    h2: u32,
    denoise: f64,
    steps: u32,
    seed: Option<i64>,
) -> Value {
    let mut opts = vec![
        format!("canvas={}", canvas_path.to_string_lossy()),
        format!("denoise={denoise:.2}"),
    ];
    if !caps.is_ideogram {
        opts.push("lora=none".to_string());
    }
    let mut body = json!({
        "model": model,
        "prompt": prompt,
        "size": format!("{w2}x{h2}"),
        "steps": steps,
        "options": opts,
    });
    if caps.is_ideogram {
        body["sampler"] = json!("euler");
    }
    if let Some(s) = seed.filter(|&x| x >= 0) {
        body["seed"] = json!(s);
    }
    body
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_image_two_pass_helpers() {
        assert_eq!(compute_scaled_image_dims(1024, 1024, 1.0, 4.0), (1024, 1024));
        assert_eq!(compute_scaled_image_dims(1024, 1024, 1.5, 4.0), (1536, 1536));
        let (w, h) = compute_scaled_image_dims(2048, 2048, 2.0, 4.0);
        assert!(w % 32 == 0 && h % 32 == 0);
        assert!((w as f64 * h as f64) <= 4_000_000.0);
        assert_eq!(
            build_image_latent_upscaler_spec(
                "minimax_h3_latent_upscaler_3d_v1_bf16.safetensors",
                1.5,
                0.38,
                4
            ),
            "minimax_h3_latent_upscaler_3d_v1_bf16.safetensors:x1.5:denoise=0.38:steps=4"
        );
        assert_eq!(
            build_image_latent_upscaler_spec(
                "minimax_h3_latent_upscaler_3d_v1_bf16.safetensors",
                2.0,
                0.42,
                6
            ),
            "minimax_h3_latent_upscaler_3d_v1_bf16.safetensors:x2:denoise=0.42:steps=6"
        );
    }
}
