// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! `tela render` CLI 渲染桥接、显存自适应降档与通用错误翻译
//!
//! 当遇到仅 CLI 支持的参数（如 `dwd-adapter=`、`latent-upscaler=`）或 `tela serve` 触发
//! shared ledger gate / OOM 异常时，自动停服释放显存并直连 `tela render` 执行。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::events::AppEventSink;
use crate::paths::{AppConfig, AppPaths};
use crate::process::silent_tokio_cmd;
use crate::tela::controller::{JobProgressEvent, ProgressReporter, RenderController};
use crate::tela::doctor::{pick_best_image_model, scan_model_inventory};
use crate::tela::job_object::WinJobObject;
use crate::tela::supervisor::TelaSupervisor;

pub fn is_ledger_gate_bug(msg: &str) -> bool {
    msg.to_ascii_lowercase().contains("shared ledger gate")
}

pub fn is_vram_oom_error(msg: &str) -> bool {
    let low = msg.to_ascii_lowercase();
    low.contains("out of memory")
        || low.contains("lower --vram-budget")
        || low.contains("cudaerrormemoryallocation")
        || low.contains("free vram (e.g. taskkill")
        || low.contains("not enough memory")
        || low.contains("oom")
}

/// 检测请求中是否包含仅 `tela render` CLI 支持、而 `tela serve` HTTP 接口禁止的选项（如 `dwd-adapter=`）。
pub fn requires_cli_render(body: &Value) -> bool {
    body.get("options")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str())
                .any(|opt| opt.trim().to_ascii_lowercase().starts_with("dwd-adapter="))
        })
        .unwrap_or(false)
}

/// 检测 `tela serve` HTTP 400 明确拒绝某原生选项的错误，便于无感回退至 `tela render` CLI。
pub fn is_http_option_disallowed(err_text: &str) -> bool {
    err_text
        .to_ascii_lowercase()
        .contains("is not allowed over http")
}

/// 解析显存预算字符串为 GB 数值（如 "12gb" -> Some(12)，"auto" -> None）
fn parse_vram_budget_gb(spec: &str) -> Option<u32> {
    let s = spec.trim().to_ascii_lowercase();
    if s.is_empty() || s == "auto" {
        return None;
    }
    let digits = s.trim_end_matches("gib").trim_end_matches("gb").trim();
    digits.parse::<u32>().ok().filter(|&v| v > 0)
}

/// 当显存紧张触发 OOM 时，自动计算下一档更稳健的流式显存预算（例如 24G auto -> 14gb -> 10gb -> 6gb）
pub fn next_lower_vram_budget(current_budget: &str, vram_total_mb: u64) -> Option<String> {
    let cur_gb = parse_vram_budget_gb(current_budget).unwrap_or_else(|| {
        let total_gb = (vram_total_mb as f64 / 1024.0).round() as u32;
        if total_gb >= 6 {
            total_gb
        } else {
            24
        }
    });
    const LADDER: &[u32] = &[14, 10, 6, 4];
    let ceiling = cur_gb.saturating_sub(2);
    LADDER
        .iter()
        .copied()
        .find(|&gb| gb <= ceiling && gb < cur_gb)
        .map(|gb| format!("{gb}gb"))
}

/// 从 `tela render` 的 stderr 缓冲中精准提取核心报错行（优先保留 OOM 主行，避免只截到末尾提示行）
pub fn extract_cli_stderr_error(lines: &[String], exit_code: i32) -> String {
    if let Some(oom) = lines.iter().rev().find(|l| {
        let low = l.to_ascii_lowercase();
        low.contains("out of memory") || low.contains("cudaerrormemoryallocation")
    }) {
        return oom.clone();
    }
    if let Some(err) = lines.iter().rev().find(|l| {
        let low = l.to_ascii_lowercase();
        low.contains("error")
            || low.contains("failed")
            || low.contains("cannot")
            || low.contains("missing")
            || low.contains("invalid")
            || low.contains("lower --vram-budget")
    }) {
        return err.clone();
    }
    lines
        .last()
        .cloned()
        .unwrap_or_else(|| format!("渲染进程异常退出 ({exit_code})"))
}

/// 将 HTTP `/v1/videos` 或 `/v1/images/*` JSON 请求载荷转换为等效 `tela render` CLI 参数。
pub fn build_cli_render_args(
    body: &Value,
    cfg: &AppConfig,
    out_path: &Path,
    is_image_output: bool,
    prompt_file: Option<&Path>,
    prompt_neg_file: Option<&Path>,
    vram_budget_override: Option<&str>,
) -> Vec<String> {
    build_cli_render_args_with_vae(
        body,
        cfg,
        out_path,
        is_image_output,
        prompt_file,
        prompt_neg_file,
        vram_budget_override,
        cfg.video_vae_precision == "fp16",
    )
}

#[allow(clippy::too_many_arguments)]
pub fn build_cli_render_args_with_vae(
    body: &Value,
    cfg: &AppConfig,
    out_path: &Path,
    is_image_output: bool,
    prompt_file: Option<&Path>,
    prompt_neg_file: Option<&Path>,
    vram_budget_override: Option<&str>,
    use_vae_fp16: bool,
) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "render".into(),
        "--offline".into(),
        "--preview".into(),
        "off".into(),
    ];

    if let Some(model) = body
        .get("model")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        args.push("--checkpoint".into());
        args.push(model.trim().to_string());
    }
    if let Some(up) = body
        .get("upscaler")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        args.push("--upscaler".into());
        args.push(up.trim().to_string());
    }

    if let Some(pf) = prompt_file {
        args.push("--prompt".into());
        args.push(format!("@{}", pf.to_string_lossy()));
    } else if let Some(prompt) = body
        .get("prompt")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        args.push("--prompt".into());
        args.push(prompt.to_string());
    }

    if let Some(nf) = prompt_neg_file {
        args.push("--prompt-neg".into());
        args.push(format!("@{}", nf.to_string_lossy()));
    } else if let Some(neg) = body
        .get("prompt_neg")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        args.push("--prompt-neg".into());
        args.push(neg.to_string());
    }

    let w = body.get("width").and_then(|v| v.as_u64()).unwrap_or(0);
    let h = body.get("height").and_then(|v| v.as_u64()).unwrap_or(0);
    if w > 0 && h > 0 {
        args.push("--width".into());
        args.push(w.to_string());
        args.push("--height".into());
        args.push(h.to_string());
    } else if let Some(size) = body
        .get("size")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        args.push("--size".into());
        args.push(size.trim().to_string());
    }

    let is_ideogram_model = body
        .get("model")
        .and_then(|v| v.as_str())
        .map(|s| Path::new(s).file_name().unwrap_or_default().to_string_lossy().to_ascii_lowercase().contains("ideogram"))
        .unwrap_or(false);
    if is_image_output && !is_ideogram_model {
        args.push("--frames".into());
        args.push("1".into());
    } else if !is_image_output {
        if let Some(frames) = body
            .get("frames")
            .and_then(|v| v.as_u64())
            .filter(|&f| f > 0)
        {
            args.push("--frames".into());
            args.push(frames.to_string());
        }
    }

    if let Some(seed) = body
        .get("seed")
        .and_then(|v| v.as_i64())
        .filter(|&s| s >= 0)
    {
        args.push("--seed".into());
        args.push(seed.to_string());
    }
    if let Some(steps) = body
        .get("steps")
        .and_then(|v| v.as_u64())
        .filter(|&s| s > 0)
    {
        args.push("--steps".into());
        args.push(steps.to_string());
    }
    if let Some(cfg_scale) = body
        .get("cfg")
        .and_then(|v| v.as_f64())
        .filter(|&c| c > 0.0)
    {
        args.push("--cfg".into());
        args.push(format!("{cfg_scale:.3}"));
    }
    if let Some(sampler) = body
        .get("sampler")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        args.push("--sampler".into());
        args.push(sampler.trim().to_string());
    }
    if !is_image_output {
        if let Some(pix_fmt) = body
            .get("pix_fmt")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            args.push("--pix-fmt".into());
            args.push(pix_fmt.trim().to_string());
        }
        if let Some(audio) = body
            .get("audio")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            args.push("--audio".into());
            args.push(audio.trim().to_string());
        }
    }

    if let Some(ff) = body
        .get("first_frame")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        args.push("--first-frame".into());
        args.push(ff.to_string());
    }
    if let Some(lf) = body
        .get("last_frame")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        args.push("--last-frame".into());
        args.push(lf.to_string());
    }

    let opt_has_prefix = |prefix: &str| -> bool {
        body.get("options")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str())
                    .any(|s| s.to_ascii_lowercase().starts_with(prefix))
            })
            .unwrap_or(false)
    };

    // 图像编辑模式（image + 可选 mask）
    let mask_val = body
        .get("mask")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty());
    let has_canvas_opt = opt_has_prefix("canvas=");

    if let Some(img) = body
        .get("image")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        if mask_val.is_some() && !has_canvas_opt {
            args.push("--canvas".into());
            args.push(img.to_string());
        } else {
            args.push("--ref".into());
            args.push(img.to_string());
        }
    }
    if let Some(mask_path) = mask_val {
        let mut spec = mask_path.to_string();
        if let Some(feather) = body
            .get("mask_feather")
            .and_then(|v| v.as_u64())
            .filter(|&f| f > 0)
        {
            spec.push_str(&format!(":feather={feather}"));
        }
        args.push("--mask".into());
        args.push(spec);
    }

    // 参考图 / 参考视频 / 参考音频
    for key in ["refs", "images", "videos", "audios"] {
        if let Some(arr) = body.get(key).and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(path) = item.as_str().filter(|s| !s.trim().is_empty()) {
                    args.push("--ref".into());
                    args.push(path.to_string());
                }
            }
        }
    }

    if body.get("remake").and_then(|v| v.as_bool()).unwrap_or(false) {
        args.push("--remake".into());
        args.push("on".into());
    }
    if let Some(pins) = body
        .get("pins")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        args.push("--pins".into());
        args.push(pins.to_string());
    }
    if !opt_has_prefix("window-frames=") {
        if let Some(wf) = body
            .get("window_frames")
            .and_then(|v| v.as_u64())
            .filter(|&n| n > 0)
        {
            args.push("--window-frames".into());
            args.push(wf.to_string());
        }
    }
    if !opt_has_prefix("window-overlap=") {
        if let Some(wo) = body
            .get("window_overlap")
            .and_then(|v| v.as_u64())
            .filter(|&n| n > 0)
        {
            args.push("--window-overlap".into());
            args.push(wo.to_string());
        }
    }

    // 透传所有 key=value 原生选项
    if let Some(opts) = body.get("options").and_then(|v| v.as_array()) {
        for item in opts {
            if let Some(raw) = item.as_str() {
                if let Some((k, v)) = raw.split_once('=') {
                    let key = k.trim();
                    let val = v.trim();
                    if key.is_empty() {
                        continue;
                    }
                    if key.eq_ignore_ascii_case("facefix") {
                        if val.eq_ignore_ascii_case("on")
                            || val == "1"
                            || val.eq_ignore_ascii_case("true")
                        {
                            args.push("--facefix".into());
                        }
                    } else {
                        args.push(format!("--{key}"));
                        args.push(val.to_string());
                    }
                }
            }
        }
    }

    // 继承应用显存/内存/量化预算设置（允许 OOM 自动降档流式覆盖）
    let effective_vram = vram_budget_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| cfg.vram_budget.trim());
    if !effective_vram.is_empty() && effective_vram != "auto" {
        args.push("--vram-budget".into());
        args.push(effective_vram.to_string());
    }
    if !cfg.ram_budget.trim().is_empty() && cfg.ram_budget != "auto" {
        args.push("--ram-budget".into());
        args.push(cfg.ram_budget.clone());
    }
    crate::tela::supervisor::append_model_quant(
        &mut args, cfg, body.get("model").and_then(Value::as_str).unwrap_or_default(),
    );
    if !is_image_output && use_vae_fp16 {
        args.push("--quant".into());
        args.push("vae-video-dec=fp16".into());
    }
    if let Some(pk) = cfg
        .plato_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        args.push("--plato-key".into());
        args.push(pk.to_string());
    }

    args.push("-o".into());
    args.push(out_path.to_string_lossy().to_string());
    args
}

async fn cleanup_temp_files(files: &[PathBuf]) {
    for tmp in files {
        let _ = tokio::fs::remove_file(tmp).await;
    }
}

/// 直连 `tela render` 执行单次推理（自动释放常驻 serve 显存、绑定 JobObject、支持实时阶段进度与取消）
#[allow(clippy::too_many_arguments)]
pub async fn run_tela_cli_render(
    app: Option<&AppEventSink>,
    paths: &AppPaths,
    supervisor: &TelaSupervisor,
    controller: Option<&RenderController>,
    cfg: &AppConfig,
    body: &Value,
    out_path: &Path,
    is_image_output: bool,
    job_id: &str,
    project_id: &str,
    shot_id: &str,
    shot_title: &str,
) -> AppResult<f64> {
    let tela_bin = paths.effective_tela_bin(cfg);
    if !tela_bin.exists() {
        return Err(AppError::msg(format!("引擎程序缺失: {}", tela_bin.display())));
    }

    let vram_total_mb = supervisor.status().await.vram_total_mb;
    supervisor.stop().await;
    tokio::time::sleep(Duration::from_millis(200)).await;

    let uid = &Uuid::new_v4().simple().to_string()[..10];
    let mut temp_files: Vec<PathBuf> = Vec::new();
    let prompt_file = if let Some(prompt) = body
        .get("prompt")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        let p = paths.cache_dir.join(format!("cli_prompt_{uid}.txt"));
        tokio::fs::write(&p, prompt.as_bytes()).await?;
        temp_files.push(p.clone());
        Some(p)
    } else {
        None
    };
    let prompt_neg_file = if let Some(neg) = body
        .get("prompt_neg")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        let p = paths.cache_dir.join(format!("cli_prompt_neg_{uid}.txt"));
        tokio::fs::write(&p, neg.as_bytes()).await?;
        temp_files.push(p.clone());
        Some(p)
    } else {
        None
    };

    // 兜底保护：非独立超分任务若遗漏 model 字段，自动补齐本地已安装主模型
    let mut effective_body = body.clone();
    let has_model = effective_body
        .get("model")
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let is_standalone_upscaler = effective_body
        .get("upscaler")
        .and_then(|v| v.as_str())
        .map(|s| {
            !s.trim().is_empty()
                && !s.eq_ignore_ascii_case("none")
                && !s.eq_ignore_ascii_case("off")
        })
        .unwrap_or(false)
        || (effective_body
            .get("options")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter().filter_map(|x| x.as_str()).any(|s| {
                    let low = s.to_ascii_lowercase();
                    low.starts_with("upscaler=")
                        && low != "upscaler=none"
                        && low != "upscaler=off"
                })
            })
            .unwrap_or(false)
            && !has_model);
    let inv = scan_model_inventory(paths, cfg);
    let use_vae_fp16 = cfg.video_vae_precision == "fp16" && inv.has_video_vae_fp16;
    if !has_model && !is_standalone_upscaler {
        if let Some(fallback_ckpt) = pick_best_image_model(&inv, is_image_output) {
            if let Some(obj) = effective_body.as_object_mut() {
                obj.insert("model".into(), json!(fallback_ckpt));
            }
        }
    }

    if let Err(err) = crate::tela::client::resolve_render_models(paths, cfg, &mut effective_body) {
        cleanup_temp_files(&temp_files).await;
        return Err(err);
    }
    let implicit = super::engine_models::implicit_args(
        paths, cfg, &inv,
        effective_body.get("model").and_then(Value::as_str).unwrap_or_default(),
        !is_image_output && use_vae_fp16, false,
    );

    let reporter = ProgressReporter::new(app, job_id, project_id, shot_id, shot_title);
    let started = Instant::now();
    let total_steps = body.get("steps").and_then(|v| v.as_u64()).unwrap_or(14).max(1) as f64;
    let mut vram_override: Option<String> = None;

    for attempt in 0..3u8 {
        if attempt == 0 {
            reporter.emit("in_progress", 5, "准备编码参考素材与提示词...", 0.0);
        } else if let Some(budget) = vram_override.as_deref() {
            reporter.emit(
                "in_progress",
                6,
                format!("显存紧张，自动切换 {budget} 流式预算重试中..."),
                started.elapsed().as_secs_f64(),
            );
        }

        let mut args = build_cli_render_args_with_vae(
            &effective_body,
            cfg,
            out_path,
            is_image_output,
            prompt_file.as_deref(),
            prompt_neg_file.as_deref(),
            vram_override.as_deref(),
            use_vae_fp16,
        );

        super::engine_models::append_defaults(&mut args, &implicit);
        let mut cmd = silent_tokio_cmd(&tela_bin);
        cmd.kill_on_drop(true)
            .args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (k, v) in paths.build_tela_env(cfg, None) {
            cmd.env(k, v);
        }

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                cleanup_temp_files(&temp_files).await;
                return Err(AppError::msg(format!("启动直连推理进程失败: {e}")));
            }
        };

        let job_obj = WinJobObject::new();
        if let (Some(jo), Some(pid)) = (&job_obj, child.id()) {
            jo.assign_pid(pid);
        }

        let err_lines = std::sync::Arc::new(Mutex::new(Vec::<String>::new()));

        let stderr_task = child.stderr.take().map(|stderr| {
            let err_buf = err_lines.clone();
            let app_clone = app.cloned();
            let job_id_s = job_id.to_string();
            let project_id_s = project_id.to_string();
            let shot_id_s = shot_id.to_string();
            let shot_title_s = shot_title.to_string();
            tokio::spawn(async move {
                let mut reader = BufReader::new(stderr).lines();
                let mut cur_progress: u32 = 5;
                while let Ok(Some(line)) = reader.next_line().await {
                    let trimmed = line.trim().to_string();
                    if trimmed.is_empty() {
                        continue;
                    }
                    {
                        let mut buf = err_buf.lock().await;
                        if buf.len() >= 64 {
                            buf.remove(0);
                        }
                        buf.push(trimmed.clone());
                    }
                    let (next_p, label): (Option<u32>, Option<String>) =
                        if trimmed.contains("text_encoder") {
                            (Some(10), Some("正在编码提示词与参考素材...".into()))
                        } else if trimmed.contains("codecs released") || trimmed.contains("dit_load")
                        {
                            (Some(24), Some("正在加载视频生成权重...".into()))
                        } else if trimmed.contains("dit_stream") {
                            (Some(32), Some("视频与原生音频生成中...".into()))
                        } else if let Some(rest) = trimmed.strip_prefix("spectral step=") {
                            let step_num = rest
                                .split_whitespace()
                                .next()
                                .and_then(|s| s.parse::<f64>().ok())
                                .unwrap_or(1.0);
                            let pct =
                                (34.0 + (step_num / total_steps).clamp(0.0, 1.0) * 50.0) as u32;
                            (Some(pct), Some(format!("视频与原生音频生成中 ({pct}%)")))
                        } else if trimmed.contains("decode video_vae")
                            || trimmed.contains("video_vae loaded")
                        {
                            (Some(88), Some("正在解码并封装成片...".into()))
                        } else if trimmed.starts_with("render ") || trimmed.starts_with("clip ") {
                            (Some(96), Some("正在收尾写入成片...".into()))
                        } else {
                            (None, None)
                        };

                    if let (Some(p), Some(lbl)) = (next_p, label) {
                        if p > cur_progress {
                            cur_progress = p;
                        }
                        if let Some(handle) = &app_clone {
                            handle.emit(
                                "tela://job-progress",
                                JobProgressEvent {
                                    job_id: job_id_s.clone(),
                                    project_id: project_id_s.clone(),
                                    shot_id: shot_id_s.clone(),
                                    shot_title: shot_title_s.clone(),
                                    status: "in_progress".to_string(),
                                    progress: cur_progress,
                                    phase_label: lbl,
                                    elapsed_s: started.elapsed().as_secs_f64(),
                                    preview_url: None,
                                    preview_seq: 0,
                                    error: None,
                                },
                            );
                        }
                    }
                }
            })
        });

        let stdout_task = child.stdout.take().map(|stdout| {
            tokio::spawn(async move {
                let mut reader = BufReader::new(stdout).lines();
                while let Ok(Some(_)) = reader.next_line().await {}
            })
        });

        let outcome = loop {
            if controller.is_some_and(|ctrl| ctrl.is_cancelled()) {
                break Err(AppError::msg("已取消当前生成任务"));
            }
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) => tokio::time::sleep(Duration::from_millis(180)).await,
                Err(err) => break Err(err.into()),
            }
        };
        if outcome.is_err() {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        // Finish both readers before the caller emits its terminal event. A detached
        // stderr reader could otherwise overwrite cancellation with late progress.
        for reader in [stderr_task, stdout_task].into_iter().flatten() {
            if outcome.is_err() {
                reader.abort();
            }
            let _ = reader.await;
        }
        drop(job_obj);
        let status = match outcome {
            Ok(status) => status,
            Err(err) => {
                cleanup_temp_files(&temp_files).await;
                return Err(err);
            }
        };

        if status.success() && out_path.is_file() {
            cleanup_temp_files(&temp_files).await;
            return Ok(started.elapsed().as_secs_f64() * 1000.0);
        }

        let lines = err_lines.lock().await;
        let raw_err = extract_cli_stderr_error(&lines, status.code().unwrap_or(-1));
        let full_stderr = lines.join("\n");
        let is_oom = is_vram_oom_error(&raw_err) || is_vram_oom_error(&full_stderr);
        drop(lines);

        if is_oom && attempt < 2 {
            let cur_budget = vram_override
                .as_deref()
                .unwrap_or(cfg.vram_budget.as_str());
            if let Some(lower) = next_lower_vram_budget(cur_budget, vram_total_mb) {
                let _ = tokio::fs::remove_file(out_path).await;
                vram_override = Some(lower);
                tokio::time::sleep(Duration::from_millis(250)).await;
                continue;
            }
        }

        cleanup_temp_files(&temp_files).await;
        return Err(AppError::msg(translate_common_error(&raw_err)));
    }

    cleanup_temp_files(&temp_files).await;
    Err(AppError::msg(
        "显存不足：已自动尝试流式降档仍无法分配显存，请在「系统设置」调低显存预算或关闭其他占用显卡的程序后重试。",
    ))
}

pub fn extract_tela_error(raw: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(raw) {
        if let Some(m) = v.pointer("/error/message").and_then(|x| x.as_str()) {
            return translate_common_error(m);
        }
        if let Some(m) = v.get("error").and_then(|x| x.as_str()) {
            return translate_common_error(m);
        }
    }
    translate_common_error(raw.trim())
}

pub fn translate_common_error(msg: &str) -> String {
    let low = msg.to_ascii_lowercase();
    if low.contains("relayvsr") && low.contains("quant") && low.contains("only supports int8 or bf16") {
        return "RelayVSR 放大不支持当前推理精度。请在「系统设置 → 显存与性能 → 推理量化精度」选择「INT8 高画质」，点「保存并热重启引擎」后重试。视频解码精度保持不变。".into();
    }
    if is_vram_oom_error(&low) {
        return "显存不足：请在「系统设置」中调低显存预算档位（例如 12GB 或 8GB 流式加载），或关闭其他占用显卡的程序后重试。".to_string();
    }
    if low.contains("missing required") && low.contains("prompt") {
        return "请求缺少画面描述，或所选超分模型尚未安装导致引擎回退到普通生成模式，请检查模型中心安装状态后重试。".to_string();
    }
    if low.contains("flash vae not found") || low.contains("ema vae not found") {
        return format!("缺少配套超分 VAE 解码器，请前往「模型中心」补齐对应超分包：{msg}");
    }
    if low.contains("prompt-neg") || low.contains("negative prompt") {
        return "CFG > 1.0 需要提供非空负向提示词，请在「高级参数」中检查负向提示词或切换为极速样片模式。".to_string();
    }
    if low.contains("spectral: cannot be combined") {
        return format!("当前镜头选项与光谱加速冲突，请关闭光谱加速后重试：{msg}");
    }
    if low.contains("text encoder not found") {
        return format!("找不到配套文本编码器。请检查模型中心关联的 ComfyUI 模型目录及 text_encoders 或 clip 中的权重文件：{msg}");
    }
    if low.contains("not found") && low.contains("vae") {
        return format!("缺少配套解码器权重，请前往「模型中心」补齐：{msg}");
    }
    if low.contains("model_not_found") || low.contains("model not found") {
        return format!("未找到指定模型，请检查模型中心安装状态：{msg}");
    }
    if msg.is_empty() {
        "引擎处理异常，请查看诊断日志或重启引擎后重试".to_string()
    } else {
        msg.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_is_ledger_gate_bug_detection() {
        assert!(is_ledger_gate_bug("cannot upgrade shared ledger gate"));
        assert!(is_ledger_gate_bug(
            "{\"error\":{\"message\":\"cannot upgrade shared ledger gate\"}}"
        ));
        assert!(!is_ledger_gate_bug("out of memory"));
    }

    #[test]
    fn test_vram_oom_detection_and_stepdown() {
        assert!(is_vram_oom_error(
            "lower --vram-budget (e.g. 6gb/12gb) or pass --device <n>"
        ));
        assert!(is_vram_oom_error(
            "RTX 4090 out of memory: 19.2 / 24.0 GiB free"
        ));
        assert_eq!(next_lower_vram_budget("auto", 24564).as_deref(), Some("14gb"));
        assert_eq!(next_lower_vram_budget("14gb", 24564).as_deref(), Some("10gb"));
        assert_eq!(next_lower_vram_budget("10gb", 24564).as_deref(), Some("6gb"));
        assert_eq!(next_lower_vram_budget("6gb", 24564).as_deref(), Some("4gb"));
        assert_eq!(next_lower_vram_budget("4gb", 24564), None);

        let lines = vec![
            "RTX 4090 out of memory: 18.5 / 24.0 GiB free [Heap: map]".to_string(),
            "  top processes holding VRAM on GPU 0:".to_string(),
            "  lower --vram-budget (e.g. 6gb/12gb) or pass --device <n>".to_string(),
        ];
        assert!(extract_cli_stderr_error(&lines, 1).contains("out of memory"));
        assert!(translate_common_error(&lines[2]).contains("显存不足"));
    }

    #[test]
    fn test_build_cli_render_args_for_r2v_with_refs_and_options() {
        let body = json!({
            "model": "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
            "prompt": "<Picture 1> girl smiling",
            "prompt_neg": "blurry",
            "width": 512,
            "height": 896,
            "frames": 124,
            "seed": 42,
            "steps": 14,
            "cfg": 1.0,
            "sampler": "euler",
            "pix_fmt": "yuv420p",
            "audio": "generate",
            "images": ["L:/a.webp", "L:/b.png"],
            "options": [
                "lora=pika_h3_flex_ref2va_v1_bf16.safetensors:0.90:fold",
                "spectral=on",
                "step-cache=liteca",
                "facefix=on"
            ]
        });
        let cfg = AppConfig {
            vram_budget: "12gb".into(),
            ..AppConfig::default()
        };
        let args = build_cli_render_args(
            &body,
            &cfg,
            Path::new("L:/out.mp4"),
            false,
            Some(Path::new("L:/prompt.txt")),
            Some(Path::new("L:/neg.txt")),
            None,
        );
        assert!(args
            .windows(2)
            .any(|w| w == ["--checkpoint", "minimax_h3_ref2va_pruned_int8_convrot.safetensors"]));
        assert!(args.windows(2).any(|w| w == ["--prompt", "@L:/prompt.txt"]));
        assert!(args.windows(2).any(|w| w == ["--prompt-neg", "@L:/neg.txt"]));
        assert!(args.windows(2).any(|w| w == ["--ref", "L:/a.webp"]));
        assert!(args.windows(2).any(|w| w == ["--ref", "L:/b.png"]));
        assert!(args.windows(2).any(|w| w == ["--spectral", "on"]));
        assert!(args.windows(2).any(|w| w == ["--step-cache", "liteca"]));
        assert!(args.windows(2).any(|w| w == ["--vram-budget", "12gb"]));
        assert!(args.iter().any(|a| a == "--facefix"));
        assert!(args.windows(2).any(|w| w == ["-o", "L:/out.mp4"]));

        let override_args = build_cli_render_args(
            &body,
            &cfg,
            Path::new("L:/out.mp4"),
            false,
            None,
            None,
            Some("8gb"),
        );
        assert!(override_args.windows(2).any(|w| w == ["--vram-budget", "8gb"]));

        assert!(!requires_cli_render(&body));
        let dwd_body = json!({
            "model": "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
            "options": ["dwd-adapter=pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors"]
        });
        assert!(requires_cli_render(&dwd_body));
        assert!(is_http_option_disallowed(
            r#"{"error":{"message":"option 'dwd-adapter' is not allowed over HTTP"}}"#
        ));
        assert!(!is_http_option_disallowed("invalid request"));
    }

    #[test]
    fn relayvsr_precision_is_scoped_to_the_current_job() {
        use crate::tela::supervisor::for_upscaler;
        for profile in ["w4a8", "nvfp4", "int8", "auto", "bf16"] {
            let mut cfg = AppConfig::default();
            cfg.quant_profile = profile.into();
            for spec in ["relayvsr:detail=0.50", "RelayVSR-x4"] {
                let task = for_upscaler(&cfg, spec);
                let expected = if matches!(profile, "w4a8" | "nvfp4") { "int8" } else { profile };
                assert_eq!(task.quant_profile, expected);
                for (image, body) in [
                    (true, json!({"refs":["a.png"], "upscaler":spec})),
                    (false, json!({"videos":["a.mp4"], "options":[format!("upscaler={spec}")]}))
                ] {
                    let args = build_cli_render_args(&body, &task, Path::new("out"), image, None, None, None);
                    assert!(!args.iter().any(|a| a == "dit=w4a8" || a == "dit=nvfp4"));
                }
            }
            for other in ["", "seedvr2", "taomate_refvsr"] {
                assert_eq!(for_upscaler(&cfg, other).quant_profile, profile);
            }
            assert_eq!(cfg.quant_profile, profile);
        }
    }

    #[test]
    fn relayvsr_precision_error_names_the_actual_setting() {
        let hint = translate_common_error("tela: relayvsr: --quant dit only supports int8 or bf16");
        for step in ["推理量化精度", "INT8 高画质", "保存并热重启引擎", "视频解码精度保持不变"] {
            assert!(hint.contains(step));
        }
        assert_eq!(translate_common_error("relayvsr: other error"), "relayvsr: other error");
    }

    #[test]
    fn image_quant_follows_each_checkpoint_without_changing_the_h3_profile() {
        for profile in ["w4a8", "nvfp4"] {
            let mut cfg = AppConfig::default();
            cfg.quant_profile = profile.into();
            for model in ["ideogram_4.6_int8_convrot", "minimax_h3_image", "ideogram_4.6_bf16"] {
                let body = json!({"model":model, "prompt":"a boat"});
                let args = build_cli_render_args(&body, &cfg, Path::new("out.png"), true, None, None, None);
                let expected = if model.ends_with("bf16") { "bf16" } else if model.starts_with("ideogram") { "int8" } else { profile };
                assert_eq!(args.iter().filter(|a| a.starts_with("dit=")).collect::<Vec<_>>(), vec![&format!("dit={expected}")]);
                assert_eq!(args.contains(&"--frames".to_string()), !model.starts_with("ideogram"));
            }
        }
    }
}
