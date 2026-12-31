//! 快速创作超清放大（静图 RelayVSR/SeedVR2 + 视频 RelayVSR/SeedVR2/TaoMate-RefVSR）

use std::fs;
use std::time::Instant;

use serde_json::json;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::events::AppEventSink;
use crate::history::{self, GenerationRecord};
use crate::media::ffmpeg;
use crate::media::server::LocalMediaServer;
use crate::paths::{AppConfig, AppPaths};
use crate::project::store::now_ms;
use crate::quick_lab::store::{
    is_image_file_path, push_history_item, quick_dir, resolve_input_path,
};
use crate::quick_lab::video::{submit_quick_video_job, QuickHistoryCtx};
use crate::quick_lab::{QuickOutputItem, QuickUpscaleOptions};
use crate::tela::cli::run_tela_cli_render;
use crate::tela::compiler::{is_4bit_model, snap_minimax_frames};
use crate::tela::controller::{ProgressReporter, RenderController};
use crate::tela::doctor::{scan_model_inventory, validate_upscaler_ready};
use crate::tela::image_exec::format_scale_token;
use crate::tela::supervisor::TelaSupervisor;

/// TaoMate-RefVSR 在 4-bit 权重（INT4/W4A8/NVFP4）下必须使用 `:branch`，其余权重使用 `:fold`
pub(super) fn taomate_lora_mode(base_model: &str, quant_profile: &str) -> &'static str {
    if is_4bit_model(base_model, quant_profile) {
        "branch"
    } else {
        "fold"
    }
}

/// 根据 TELA 0.6.1 各超分引擎实测支持的修饰符白名单，构造精确的 `--upscaler` 规格串与展示倍率标签
pub fn build_upscaler_spec(
    base_spec: &str,
    is_still_image: bool,
    opts: &QuickUpscaleOptions,
) -> (String, String) {
    let trimmed = base_spec.trim();
    let base_low = trimmed
        .split(':')
        .next()
        .unwrap_or(trimmed)
        .to_ascii_lowercase();

    if base_low == "taomate_refvsr" {
        return ("taomate_refvsr".to_string(), "RefVSR 2x".to_string());
    }

    let mut parts: Vec<String> = vec![trimmed.to_string()];

    if base_low.starts_with("relayvsr") {
        if let Some(detail) = opts.detail.filter(|v| v.is_finite()) {
            let d = detail.clamp(0.0, 1.0);
            parts.push(format!("detail={d:.2}"));
        }
        if !is_still_image {
            if let Some(interval) = opts.interval.filter(|&v| v >= 1) {
                parts.push(format!("interval={}", interval.clamp(1, 64)));
            }
        }
        if let Some(seed) = opts.seed.filter(|&s| s >= 0) {
            parts.push(format!("seed={seed}"));
        }
        let scale_label = if base_low.contains("x4") { "4x" } else { "2x" }.to_string();
        return (parts.join(":"), scale_label);
    }

    if base_low.starts_with("seedvr2") {
        let mut scale_label = "2x".to_string();
        if let Some(scale) = opts.scale.filter(|v| v.is_finite() && *v > 1.05) {
            let tok = format_scale_token(scale.clamp(1.2, 4.0));
            scale_label = format!("{tok}x");
            if !trimmed.contains(":x") {
                parts.push(format!("x{tok}"));
            }
        }
        if let Some(cf) = opts
            .color_fix
            .as_deref()
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .filter(|s| matches!(s.as_str(), "lab" | "wavelet" | "adain" | "off"))
        {
            parts.push(format!("color-fix={cf}"));
        }
        if let Some(noise) = opts.noise.filter(|v| v.is_finite() && *v >= 0.0) {
            let n = noise.clamp(0.0, 0.5);
            parts.push(format!("noise={n:.2}"));
        }
        if let Some(tile) = opts.tile.filter(|&v| v >= 256) {
            let t = tile.clamp(256, 2048);
            parts.push(format!("tile={t}"));
            if let Some(tov) = opts.tile_overlap.filter(|&v| v > 0) {
                parts.push(format!("tile-overlap={}", tov.clamp(16, t / 2)));
            }
        }
        if !is_still_image {
            if let Some(batch) = opts.batch.filter(|&v| v >= 5) {
                let snapped = ((((batch.clamp(5, 33) - 1) as f64 / 4.0).round() as u32) * 4 + 1)
                    .clamp(5, 33);
                parts.push(format!("batch={snapped}"));
            }
            if let Some(ov) = opts.overlap {
                parts.push(format!("overlap={}", ov.min(4)));
            }
        }
        if let Some(seed) = opts.seed.filter(|&s| s >= 0) {
            parts.push(format!("seed={seed}"));
        }
        return (parts.join(":"), scale_label);
    }

    let scale_label = if base_low.contains("x4") { "4x" } else { "2x" }.to_string();
    (parts.join(":"), scale_label)
}

#[allow(clippy::too_many_arguments)]
pub async fn run_quick_upscale(
    app: &AppEventSink,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    source_path: &str,
    upscaler: &str,
    options: QuickUpscaleOptions,
) -> AppResult<QuickOutputItem> {
    run_quick_upscale_with_source(
        app,
        paths,
        media_server,
        supervisor,
        controller,
        cfg,
        source_path,
        upscaler,
        options,
        "quick_lab",
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn run_quick_upscale_with_source(
    app: &AppEventSink,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    source_path: &str,
    upscaler: &str,
    options: QuickUpscaleOptions,
    history_source: &str,
) -> AppResult<QuickOutputItem> {
    let src_abs = resolve_input_path(paths, source_path)?;
    let is_still_image = is_image_file_path(&src_abs);
    let inv = scan_model_inventory(paths, cfg);
    let up_base = validate_upscaler_ready(&inv, upscaler)?;
    let effective = crate::tela::supervisor::for_upscaler(cfg, &up_base);
    let cfg = effective.as_ref();

    if up_base == "taomate_refvsr" && is_still_image {
        return Err(AppError::msg(
            "TaoMate-RefVSR 为视频潜空间引导超分引擎，静图超清放大请选择 RelayVSR 或 SeedVR2",
        ));
    }

    let (up_spec, scale_label) = build_upscaler_spec(&up_base, is_still_image, &options);

    let src_dir = quick_dir(paths).join("sources");
    fs::create_dir_all(&src_dir)?;
    let uid = &Uuid::new_v4().simple().to_string()[..10];
    let ext = src_abs
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or(if is_still_image { "png" } else { "mp4" });
    let copied_src = src_dir.join(format!("src_{uid}.{ext}"));
    fs::copy(&src_abs, &copied_src)?;
    let src_rel = paths.to_rel_path(&copied_src);

    let file_label = src_abs
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(if is_still_image { "本地图片" } else { "本地视频" })
        .to_string();

    // 分支 A：静图超清放大
    if is_still_image {
        let submitted_at = now_ms();
        let started = Instant::now();
        let item_id = format!("qu_{}", &Uuid::new_v4().simple().to_string()[..10]);
        let img_dir = quick_dir(paths).join("images");
        tokio::fs::create_dir_all(&img_dir).await?;
        let out_png = img_dir.join(format!("{item_id}.png"));
        let prompt_label = format!("{scale_label} 图片超清 · {file_label}");
        let shot_title = format!("图片 {scale_label} 超清");

        let body = json!({
            "refs": [copied_src.to_string_lossy().to_string()],
            "upscaler": up_spec,
            "options": []
        });

        let _gpu_guard = controller
            .acquire_gpu(format!("快速静图 {scale_label} 超清"))
            .await;
        let reporter = ProgressReporter::quick(Some(app), &item_id, &shot_title);
        reporter.emit(
            "in_progress",
            12,
            format!("正在执行图片 {scale_label} 超清放大…"),
            0.0,
        );

        let wall_ms = match run_tela_cli_render(
            Some(app),
            paths,
            supervisor,
            Some(controller),
            cfg,
            &body,
            &out_png,
            true,
            &item_id,
            "quick_lab",
            "quick_lab",
            &shot_title,
        )
        .await
        {
            Ok(ms) => ms,
            Err(err) => {
                let _ = tokio::fs::remove_file(&out_png).await;
                let _ = fs::remove_file(&copied_src);
                let msg = err.to_string();
                let is_cancel = msg.contains("已取消");
                let mut rec = GenerationRecord::new(
                    history_source,
                    "image",
                    "upscale",
                    if is_cancel { "cancelled" } else { "failed" },
                    submitted_at,
                    started.elapsed().as_millis() as i64,
                    prompt_label,
                );
                rec.model = Some(up_base);
                rec.preset = Some(format!("upscale:{up_spec}"));
                rec.frames = Some(1);
                rec.seed = options.seed;
                rec.upscaler = Some(up_spec.clone());
                rec.execution_path = Some("cli_image_upscale".into());
                rec.error = if is_cancel { None } else { Some(msg.clone()) };
                rec.extra_params = json!({
                    "upscaler": up_spec,
                    "upscaleOptions": options,
                    "vramBudget": cfg.vram_budget,
                    "quantProfile": cfg.quant_profile,
                });
                let _ = history::record_generation(Some(app), paths, rec);
                reporter.terminal_err(&msg, "超清放大失败", started.elapsed().as_secs_f64(), 0);
                return Err(err);
            }
        };

        let probed = ffmpeg::probe_video(paths, &out_png).await.ok();
        let thumb_abs = quick_dir(paths).join("thumbs").join(format!("{item_id}.jpg"));
        let thumb_rel = if ffmpeg::generate_image_thumbnail(paths, &out_png, &thumb_abs)
            .await
            .is_ok()
        {
            paths.to_rel_path(&thumb_abs)
        } else {
            None
        };
        let rel_path = paths
            .to_rel_path(&out_png)
            .ok_or_else(|| AppError::msg("计算超清图片路径失败"))?;
        let item = push_history_item(
            paths,
            QuickOutputItem {
                id: item_id.clone(),
                kind: "upscale".into(),
                prompt: prompt_label.clone(),
                rel_path: rel_path.clone(),
                thumb_rel_path: thumb_rel.clone(),
                source_rel_path: src_rel.clone(),
                width: probed.as_ref().map(|p| p.width),
                height: probed.as_ref().map(|p| p.height),
                duration_sec: None,
                preset: Some(format!("upscale:{up_spec}")),
                model: Some(up_base.clone()),
                seed: options.seed,
                wall_ms: Some(wall_ms),
                created_at: now_ms(),
            },
        )?;
        let mut rec = GenerationRecord::new(
            history_source,
            "image",
            "upscale",
            "succeeded",
            submitted_at,
            wall_ms.round().max(0.0) as i64,
            prompt_label,
        );
        rec.quick_item_id = Some(item_id);
        rec.model = Some(up_base);
        rec.preset = Some(format!("upscale:{up_spec}"));
        rec.width = probed.as_ref().map(|p| p.width);
        rec.height = probed.as_ref().map(|p| p.height);
        rec.frames = Some(1);
        rec.seed = options.seed;
        rec.upscaler = Some(up_spec.clone());
        rec.source_rel_path = src_rel;
        rec.output_rel_path = Some(rel_path);
        rec.thumb_rel_path = thumb_rel;
        rec.file_size_bytes = history::file_size_of_path(&out_png);
        rec.execution_path = Some("cli_image_upscale".into());
        rec.extra_params = json!({
            "upscaler": up_spec,
            "upscaleOptions": options,
            "vramBudget": cfg.vram_budget,
            "quantProfile": cfg.quant_profile,
        });
        let _ = history::record_generation(Some(app), paths, rec);
        reporter.completed("图片超清完成", wall_ms / 1000.0, 0);
        return Ok(item);
    }

    // 分支 B：TaoMate-RefVSR 提示词引导潜空间 2x 视频超分
    if up_base == "taomate_refvsr" {
        let Some(base_model) = inv
            .default_ref2va
            .clone()
            .or_else(|| inv.default_fl2va.clone())
        else {
            let _ = fs::remove_file(&copied_src);
            return Err(AppError::msg("TaoMate-RefVSR 需要已安装 MiniMax-H3 视频主模型"));
        };
        let Some(adapter) = inv.default_taomate_adapter.clone() else {
            let _ = fs::remove_file(&copied_src);
            return Err(AppError::msg("未找到 taomate_refvsr_adapter LoRA 权重"));
        };
        let Some(upsampler_file) = inv.default_taomate_upsampler.clone() else {
            let _ = fs::remove_file(&copied_src);
            return Err(AppError::msg("未找到 taomate_refvsr_upsampler 权重"));
        };
        let probed = ffmpeg::probe_video(paths, &copied_src).await.ok();
        let (src_w, src_h, src_dur) = probed
            .map(|p| (p.width, p.height, p.duration_sec))
            .unwrap_or((864, 480, 5.0));
        let bw = (((src_w.max(256) as f64) / 32.0).round() as u32 * 32).clamp(256, 1280);
        let bh = (((src_h.max(256) as f64) / 32.0).round() as u32 * 32).clamp(256, 1280);
        let frames = snap_minimax_frames(src_dur.clamp(0.5, 15.0), 24);
        let eff_denoise = options.denoise.unwrap_or(0.5).clamp(0.15, 0.85);
        let eff_steps = options.steps.unwrap_or(2).clamp(1, 2);
        let user_prompt = options
            .prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let eff_prompt =
            user_prompt.unwrap_or("high detail, sharp textures, crisp cinematic footage");
        let seed = options
            .seed
            .filter(|&s| s >= 0)
            .unwrap_or_else(|| (rand::random::<u32>() as i64 % 2_000_000_000) + 1);
        let lora_mode = taomate_lora_mode(&base_model, &cfg.quant_profile);

        let body = json!({
            "model": base_model,
            "prompt": eff_prompt,
            "width": bw,
            "height": bh,
            "frames": frames,
            "seed": seed,
            "steps": eff_steps,
            "cfg": 1.0,
            "sampler": "euler",
            "preview": "auto",
            "pix_fmt": "yuv420p",
            "audio": "generate",
            "options": [
                format!("canvas={}", copied_src.to_string_lossy()),
                format!("lora={adapter}:1.00:{lora_mode}"),
                format!("latent-upscaler={upsampler_file}:denoise={eff_denoise:.2}:steps={eff_steps}")
            ]
        });

        let _gpu_guard = controller.acquire_gpu("TaoMate-RefVSR 引导超分").await;
        let res = submit_quick_video_job(
            app,
            paths,
            media_server,
            supervisor,
            controller,
            cfg,
            "upscale",
            &format!("RefVSR 引导超清 · {file_label}"),
            &body,
            src_rel,
            Some(seed),
            Some("upscale:taomate_refvsr".into()),
            Some(upsampler_file),
            "RefVSR 引导超清",
            QuickHistoryCtx {
                task_kind: "upscale".into(),
                aspect_ratio: None,
                ref_mode: None,
                first_frame_rel: None,
                last_frame_rel: None,
                ref_image_rels: Vec::new(),
                ref_video_rels: Vec::new(),
                ref_audio_rels: Vec::new(),
                upscaler: Some("taomate_refvsr".into()),
                turbo_engine: None,
                latent_upscale: None,
                codec_opsd: None,
                upscale_prompt: user_prompt.map(str::to_string),
                upscale_denoise: Some(eff_denoise),
                history_source: history_source.into(),
            },
        )
        .await;
        if res.is_err() {
            let _ = fs::remove_file(&copied_src);
        }
        return res;
    }

    // 分支 C：标准像素视频超清放大（RelayVSR 2x/4x / SeedVR2 3B/7B）
    let body = json!({
        "videos": [copied_src.to_string_lossy().to_string()],
        "options": [format!("upscaler={up_spec}")],
        "pix_fmt": "yuv420p"
    });

    let _gpu_guard = controller
        .acquire_gpu(format!("快速 {scale_label} 超清放大"))
        .await;
    let res = submit_quick_video_job(
        app,
        paths,
        media_server,
        supervisor,
        controller,
        cfg,
        "upscale",
        &format!("{scale_label} 超清 · {file_label}"),
        &body,
        src_rel,
        options.seed.filter(|&s| s >= 0),
        Some(format!("upscale:{up_spec}")),
        Some(up_base),
        &format!("{scale_label} 超清增强"),
        QuickHistoryCtx {
            task_kind: "upscale".into(),
            aspect_ratio: None,
            ref_mode: None,
            first_frame_rel: None,
            last_frame_rel: None,
            ref_image_rels: Vec::new(),
            ref_video_rels: Vec::new(),
            ref_audio_rels: Vec::new(),
            upscaler: Some(up_spec),
            turbo_engine: None,
            latent_upscale: None,
            codec_opsd: None,
            upscale_prompt: None,
            upscale_denoise: None,
            history_source: history_source.into(),
        },
    )
    .await;
    if res.is_err() {
        let _ = fs::remove_file(&copied_src);
    }
    res
}
