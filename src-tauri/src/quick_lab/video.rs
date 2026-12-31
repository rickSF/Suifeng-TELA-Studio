// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! 快速创作视频生成（复用 `tela::video_exec::execute_video_job` 统一推理状态机）

use std::time::Instant;

use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::events::AppEventSink;
use crate::history::{self, GenerationRecord};
use crate::media::ffmpeg;
use crate::media::server::LocalMediaServer;
use crate::paths::{AppConfig, AppPaths};
use crate::project::store::now_ms;
use crate::quick_lab::store::{push_history_item, quick_dir, staged_inputs};
use crate::quick_lab::{
    QuickOutputItem, QuickVideoRequest, MAX_QUICK_REF_AUDIOS, MAX_QUICK_REF_IMAGES,
    MAX_QUICK_REF_VIDEOS,
};
use crate::tela::compiler::{
    compute_canvas_dimensions, is_4bit_model, is_fasth3_model, snap_minimax_frames,
    AUTO_WINDOW_TRIGGER_FRAMES, DEFAULT_AUTO_WINDOW_FRAMES, DEFAULT_AUTO_WINDOW_OVERLAP,
    DEFAULT_CFG_GUIDANCE, DEFAULT_NEGATIVE_PROMPT, PIKA_FLEX_KNOTS,
};
use crate::tela::controller::{ProgressReporter, RenderController};
use crate::tela::doctor::{scan_model_inventory, validate_upscaler_ready, ModelInventory};
use crate::tela::supervisor::TelaSupervisor;
use crate::tela::video_exec::execute_video_job;

pub(super) struct QuickHistoryCtx {
    pub task_kind: String,
    pub aspect_ratio: Option<String>,
    pub ref_mode: Option<String>,
    pub first_frame_rel: Option<String>,
    pub last_frame_rel: Option<String>,
    pub ref_image_rels: Vec<String>,
    pub ref_video_rels: Vec<String>,
    pub ref_audio_rels: Vec<String>,
    pub upscaler: Option<String>,
    pub turbo_engine: Option<String>,
    pub latent_upscale: Option<bool>,
    pub codec_opsd: Option<bool>,
    pub upscale_prompt: Option<String>,
    pub upscale_denoise: Option<f64>,
    pub history_source: String,
}

#[allow(clippy::too_many_arguments)]
pub async fn run_quick_video(
    app: &AppEventSink,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    req: QuickVideoRequest,
) -> AppResult<QuickOutputItem> {
    run_quick_video_with_source(
        app,
        paths,
        media_server,
        supervisor,
        controller,
        cfg,
        req,
        "quick_lab",
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn run_quick_video_with_source(
    app: &AppEventSink,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    req: QuickVideoRequest,
    history_source: &str,
) -> AppResult<QuickOutputItem> {
    if req.prompt.trim().is_empty() {
        return Err(AppError::msg("请输入视频画面描述"));
    }

    let raw_ff = req
        .first_frame_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let raw_lf = req
        .last_frame_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let raw_refs: Vec<&str> = req
        .ref_image_paths
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .take(MAX_QUICK_REF_IMAGES)
        .collect();
    let raw_ref_videos: Vec<&str> = req
        .ref_video_paths
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .take(MAX_QUICK_REF_VIDEOS)
        .collect();
    let raw_ref_audios: Vec<&str> = req
        .ref_audio_paths
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .take(MAX_QUICK_REF_AUDIOS)
        .collect();
    let has_any_omni_ref =
        !raw_refs.is_empty() || !raw_ref_videos.is_empty() || !raw_ref_audios.is_empty();

    let effective_ref_mode = match req.ref_mode.as_deref().map(str::trim) {
        Some("none") => "none",
        Some("keyframes") => "keyframes",
        Some("omni") => "omni",
        _ => {
            if (raw_ff.is_some() || raw_lf.is_some()) && has_any_omni_ref {
                return Err(AppError::msg(
                    "首尾帧与全能参考为互斥模式，无法同时生效，请切换为其中一种模式后再试",
                ));
            }
            if has_any_omni_ref {
                "omni"
            } else if raw_ff.is_some() || raw_lf.is_some() {
                "keyframes"
            } else {
                "none"
            }
        }
    };

    let inv = scan_model_inventory(paths, cfg);
    let card = req.refmod_id.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let strength = req.refmod_strength.unwrap_or(1.0);
    if let Some(name) = card {
        if effective_ref_mode == "keyframes" || raw_ff.is_some() || raw_lf.is_some() {
            return Err(AppError::msg("角色卡与首尾帧不可同时使用，请改选全能参考或移除角色卡"));
        }
        if !(0.0..=1.0).contains(&strength) || name.chars().any(|c| c.is_control() || "/\\:".contains(c)) || name.contains("..")
           || !inv.refmods.iter().any(|f| f.trim_end_matches(".safetensors")==name) {
            return Err(AppError::msg("当前算力端没有匹配的角色卡或强度无效，请重新选择，强度范围为 0 至 1"));
        }
    }
    let effective_ref_mode = if card.is_some() { "omni" } else { effective_ref_mode };
    let turbo_engine = req
        .turbo_engine
        .as_deref()
        .map(str::trim)
        .unwrap_or("auto");
    let wants_fasth3 =
        req.preset == "turbo_draft" && turbo_engine == "fasth3" && effective_ref_mode != "keyframes";
    let use_ref2va = card.is_some() || (effective_ref_mode == "omni" && has_any_omni_ref);
    let model = if wants_fasth3 {
        inv.default_fasth3
            .clone()
            .or_else(|| inv.default_ref2va.clone())
            .or_else(|| inv.default_fl2va.clone())
    } else if use_ref2va {
        inv.default_ref2va
            .clone()
            .or_else(|| inv.default_fl2va.clone())
    } else {
        inv.default_fl2va
            .clone()
            .or_else(|| inv.default_ref2va.clone())
    }
    .ok_or_else(|| AppError::msg("未找到可用的视频主模型，请先在「模型中心」安装或关联"))?;

    let is_fasth3 = is_fasth3_model(&model);
    let is_ref2va = model.to_ascii_lowercase().contains("ref2va") || is_fasth3;
    let mp = match req.preset.as_str() {
        "standard" | "master_vsr" => 0.72,
        _ => 0.45,
    };
    let (width, height) = compute_canvas_dimensions(&req.aspect_ratio, mp, 864, 480);
    let frames = snap_minimax_frames(req.duration_sec, 24);
    let seed = req
        .seed
        .filter(|&s| s >= 0)
        .unwrap_or_else(|| (rand::random::<u32>() as i64 % 2_000_000_000) + 1);

    let mut body = json!({
        "model": model,
        "prompt": crate::tela::compiler::align_h3(req.prompt.trim(),
            effective_ref_mode == "keyframes" && raw_ff.is_some(),
            effective_ref_mode == "keyframes" && raw_lf.is_some(), frames as f64 / 24.),
        "width": width,
        "height": height,
        "frames": frames,
        "seed": seed,
        "preview": "auto",
        "pix_fmt": "yuv420p",
        "audio": if req.audio_mode == "mute" { "none" } else { "generate" }
    });
    let obj = body.as_object_mut().unwrap();

    let mut first_frame_rel: Option<String> = None;
    let mut last_frame_rel: Option<String> = None;
    let mut ref_image_rels: Vec<String> = Vec::new();
    let mut ref_video_rels: Vec<String> = Vec::new();
    let mut ref_audio_rels: Vec<String> = Vec::new();

    let mut stage = staged_inputs(paths);
    if effective_ref_mode == "keyframes" {
        if let Some(ff) = raw_ff {
            let (rel, p) = stage(ff)?;
            first_frame_rel = Some(rel);
            obj.insert("first_frame".into(), json!(p.to_string_lossy().to_string()));
        }
        if let Some(lf) = raw_lf {
            let (rel, p) = stage(lf)?;
            last_frame_rel = Some(rel);
            obj.insert("last_frame".into(), json!(p.to_string_lossy().to_string()));
        }
    } else if effective_ref_mode == "omni" && has_any_omni_ref {
        let mut stage_list = |raw_items: &[&str], out_rels: &mut Vec<String>| -> AppResult<Vec<String>> {
            let mut abs_list = Vec::with_capacity(raw_items.len());
            for rp in raw_items {
                let (rel, p) = stage(rp)?;
                out_rels.push(rel);
                abs_list.push(p.to_string_lossy().to_string());
            }
            Ok(abs_list)
        };
        if !raw_refs.is_empty() {
            let refs = stage_list(&raw_refs, &mut ref_image_rels)?;
            obj.insert("images".into(), json!(refs));
        }
        if !raw_ref_videos.is_empty() {
            let vids = stage_list(&raw_ref_videos, &mut ref_video_rels)?;
            obj.insert("videos".into(), json!(vids));
        }
        if !raw_ref_audios.is_empty() {
            let auds = stage_list(&raw_ref_audios, &mut ref_audio_rels)?;
            obj.insert("audios".into(), json!(auds));
        }
    }

    let task_kind = if use_ref2va {
        if !ref_video_rels.is_empty() && !ref_image_rels.is_empty() {
            "rv2v"
        } else if !ref_video_rels.is_empty() {
            "v2v"
        } else {
            "r2v"
        }
    } else if first_frame_rel.is_some() && last_frame_rel.is_some() {
        "fl2v"
    } else if first_frame_rel.is_some() || last_frame_rel.is_some() {
        "i2v"
    } else {
        "t2v"
    };

    let pixel_engine = if req.preset == "master_vsr" { "relayvsr" } else { "" };
    let effective = crate::tela::supervisor::for_upscaler(cfg, pixel_engine);
    let cfg = effective.as_ref();
    let use_branch_lora = is_4bit_model(&model, &cfg.quant_profile);
    let has_keyframes = first_frame_rel.is_some() || last_frame_rel.is_some();
    let has_ref_videos = !ref_video_rels.is_empty();
    let want_latent = req.latent_upscale.unwrap_or(false);
    let want_codec_opsd = req.codec_opsd.unwrap_or(false);
    let active_upscaler = apply_quick_video_preset_options(
        obj,
        &req.preset,
        turbo_engine,
        want_latent,
        want_codec_opsd,
        frames,
        is_ref2va,
        is_fasth3,
        use_branch_lora,
        has_keyframes,
        has_ref_videos,
        &inv,
    )?;

    if let Some(name) = card {
        if !is_ref2va {return Err(AppError::msg("角色卡需使用支持 Ref2VA 的视频模型，请到模型中心补齐"));}
        obj.entry("options").or_insert_with(||json!([])).as_array_mut()
            .ok_or_else(|| AppError::msg("视频参数格式错误"))?.push(json!(format!("refmod={name}:{strength:.2}")));
    }
    let _gpu_guard = controller.acquire_gpu("快速创作视频").await;
    submit_quick_video_job(
        app,
        paths,
        media_server,
        supervisor,
        controller,
        cfg,
        "video",
        req.prompt.trim(),
        &body,
        None,
        Some(seed),
        Some(req.preset),
        Some(model),
        "快速创作视频",
        QuickHistoryCtx {
            task_kind: task_kind.into(),
            aspect_ratio: Some(req.aspect_ratio),
            ref_mode: Some(effective_ref_mode.into()),
            first_frame_rel,
            last_frame_rel,
            ref_image_rels,
            ref_video_rels,
            ref_audio_rels,
            upscaler: active_upscaler,
            turbo_engine: Some(turbo_engine.to_string()),
            latent_upscale: Some(want_latent),
            codec_opsd: Some(want_codec_opsd),
            upscale_prompt: None,
            upscale_denoise: None,
            history_source: history_source.into(),
        },
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn submit_quick_video_job(
    app: &AppEventSink,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    kind: &str,
    prompt_label: &str,
    body: &Value,
    source_rel_path: Option<String>,
    seed: Option<i64>,
    preset: Option<String>,
    model_name: Option<String>,
    shot_title: &str,
    hctx: QuickHistoryCtx,
) -> AppResult<QuickOutputItem> {
    let submitted_at = now_ms();
    let wall_timer = Instant::now();

    let item_id = format!("qk_{}", &Uuid::new_v4().simple().to_string()[..10]);
    let vid_dir = quick_dir(paths).join("videos");
    let thumb_dir = quick_dir(paths).join("thumbs");
    tokio::fs::create_dir_all(&vid_dir).await?;
    tokio::fs::create_dir_all(&thumb_dir).await?;
    let out_mp4 = vid_dir.join(format!("{item_id}.mp4"));

    let build_base_record = |status: &str, duration_ms: i64, exec_path: &str| {
        let mut rec = GenerationRecord::new(
            &hctx.history_source,
            "video",
            &hctx.task_kind,
            status,
            submitted_at,
            duration_ms,
            prompt_label,
        );
        rec.apply_request_body(body);
        rec.model = model_name.clone();
        rec.preset = preset.clone();
        rec.aspect_ratio = hctx.aspect_ratio.clone();
        rec.fps = Some(24);
        rec.seed = seed;
        rec.upscaler = hctx.upscaler.clone();
        rec.ref_mode = hctx.ref_mode.clone();
        rec.first_frame_rel = hctx.first_frame_rel.clone();
        rec.last_frame_rel = hctx.last_frame_rel.clone();
        rec.ref_image_rels = hctx.ref_image_rels.clone();
        rec.ref_video_rels = hctx.ref_video_rels.clone();
        rec.ref_audio_rels = hctx.ref_audio_rels.clone();
        rec.source_rel_path = source_rel_path.clone();
        rec.execution_path = Some(exec_path.into());
        let card = body["options"].as_array().and_then(|o|o.iter().filter_map(Value::as_str)
            .find_map(|s|s.strip_prefix("refmod="))).and_then(|s|s.rsplit_once(':'));
        rec.extra_params = json!({
            "refmodId": card.map(|(s,_)|s),
            "refmodStrength": card.and_then(|(_,s)|s.parse::<f64>().ok()),
            "vramBudget": cfg.vram_budget,
            "quantProfile": cfg.quant_profile,
            "turboEngine": hctx.turbo_engine,
            "latentUpscale": hctx.latent_upscale,
            "codecOpsd": hctx.codec_opsd,
            "upscaler": hctx.upscaler,
            "upscalePrompt": hctx.upscale_prompt,
            "upscaleDenoise": hctx.upscale_denoise,
            "options": body.get("options").cloned().unwrap_or(Value::Null),
        });
        rec
    };

    let outcome = match execute_video_job(
        app,
        paths,
        media_server,
        supervisor,
        controller,
        cfg,
        "quick_lab",
        "quick_lab",
        shot_title,
        body,
        &out_mp4,
    )
    .await
    {
        Ok(o) => o,
        Err(f) => {
            let mut rec = build_base_record(
                if f.cancelled { "cancelled" } else { "failed" },
                wall_timer.elapsed().as_millis() as i64,
                f.execution_path,
            );
            rec.error = if f.cancelled {
                None
            } else {
                Some(f.error.to_string())
            };
            let _ = history::record_generation(Some(app), paths, rec);
            return Err(f.error);
        }
    };

    let probed = ffmpeg::probe_video(paths, &out_mp4).await.ok();
    let thumb_abs = thumb_dir.join(format!("{item_id}.jpg"));
    let thumb_rel = if ffmpeg::generate_thumbnail(paths, &out_mp4, &thumb_abs)
        .await
        .is_ok()
    {
        paths.to_rel_path(&thumb_abs)
    } else {
        None
    };

    let rel_path = paths
        .to_rel_path(&out_mp4)
        .ok_or_else(|| AppError::msg("计算输出路径失败"))?;

    let item = push_history_item(
        paths,
        QuickOutputItem {
            id: item_id.clone(),
            kind: kind.to_string(),
            prompt: prompt_label.to_string(),
            rel_path: rel_path.clone(),
            thumb_rel_path: thumb_rel.clone(),
            source_rel_path: source_rel_path.clone(),
            width: probed.as_ref().map(|p| p.width),
            height: probed.as_ref().map(|p| p.height),
            duration_sec: probed.as_ref().map(|p| p.duration_sec),
            preset: preset.clone(),
            model: model_name.clone(),
            seed,
            wall_ms: outcome.wall_ms,
            created_at: now_ms(),
        },
    )?;

    let duration_ms = outcome
        .wall_ms
        .map(|w| w.round().max(0.0) as i64)
        .filter(|&d| d > 0)
        .unwrap_or_else(|| wall_timer.elapsed().as_millis() as i64);
    let mut rec = build_base_record("succeeded", duration_ms, outcome.execution_path);
    rec.quick_item_id = Some(item_id);
    if let Some(p) = &probed {
        rec.width = Some(p.width);
        rec.height = Some(p.height);
        rec.media_duration_sec = Some(p.duration_sec);
    }
    rec.output_rel_path = Some(rel_path);
    rec.thumb_rel_path = thumb_rel;
    rec.file_size_bytes = history::file_size_of_path(&out_mp4);
    let _ = history::record_generation(Some(app), paths, rec);

    let reporter = ProgressReporter::quick(Some(app), &outcome.job_id, shot_title);
    reporter.completed(
        "生成完成",
        outcome.wall_ms.unwrap_or(0.0) / 1000.0,
        outcome.last_preview_seq,
    );

    Ok(item)
}

/// 为快捷创作视频按档位、加速引擎与帧数填充采样参数；超过 15 秒（362 帧）自动启用滑窗长镜。
#[allow(clippy::too_many_arguments)]
pub(super) fn apply_quick_video_preset_options(
    obj: &mut serde_json::Map<String, Value>,
    preset: &str,
    turbo_engine: &str,
    latent_upscale: bool,
    codec_opsd: bool,
    frames: u32,
    is_ref2va: bool,
    is_fasth3: bool,
    use_branch_lora: bool,
    has_keyframes: bool,
    has_ref_videos: bool,
    inv: &ModelInventory,
) -> AppResult<Option<String>> {
    let mut options: Vec<String> = Vec::new();
    let mut active_upscaler: Option<String> = None;
    let mut applied_dwd = false;
    let use_windowing = frames > AUTO_WINDOW_TRIGGER_FRAMES;

    let mut attach_turbo_cfg1 =
        |obj: &mut serde_json::Map<String, Value>, options: &mut Vec<String>, allow_dwd: bool| {
            obj.insert("cfg".into(), json!(1.0));
            if is_fasth3 {
                obj.insert("steps".into(), json!(8));
                obj.insert("sampler".into(), json!("euler"));
                options.push("lora=none".into());
                return;
            }
            if allow_dwd && (turbo_engine == "pih3_4step" || turbo_engine == "pih3_2step") {
                let dwd = if turbo_engine == "pih3_2step" {
                    inv.default_pih3_2step
                        .clone()
                        .or_else(|| inv.default_pih3_4step.clone())
                } else {
                    inv.default_pih3_4step
                        .clone()
                        .or_else(|| inv.default_pih3_2step.clone())
                };
                if let Some(adapter) = dwd {
                    let is_2step = adapter.to_ascii_lowercase().contains("2step");
                    obj.insert("steps".into(), json!(if is_2step { 2 } else { 4 }));
                    obj.insert("sampler".into(), json!("euler"));
                    options.push("lora=none".into());
                    options.push(format!("dwd-adapter={adapter}"));
                    applied_dwd = true;
                    return;
                }
            }
            let turbo = if turbo_engine == "anyflow2" {
                if is_ref2va {
                    inv.default_anyflow2_ref2va
                        .clone()
                        .or_else(|| inv.default_anyflow2_t2va.clone())
                        .or_else(|| inv.default_ref2va_turbo.clone())
                } else {
                    inv.default_anyflow2_t2va
                        .clone()
                        .or_else(|| inv.default_anyflow2_ref2va.clone())
                        .or_else(|| inv.default_fl2va_turbo.clone())
                }
            } else if is_ref2va {
                inv.default_ref2va_turbo.clone()
            } else {
                inv.default_fl2va_turbo.clone()
            };
            if let Some(lora) = turbo {
                let low = lora.to_ascii_lowercase();
                if low.contains("anyflow2") {
                    obj.insert("steps".into(), json!(4));
                    obj.insert("sampler".into(), json!("euler"));
                    options.push("shift=12/3".into());
                    options.push("spark=on".into());
                } else if low.contains("8step") {
                    obj.insert("steps".into(), json!(8));
                    obj.insert("sampler".into(), json!("euler"));
                    options.push("shift=12/3".into());
                } else if low.contains("pika_h3_flex") && !use_windowing {
                    obj.insert("sampler".into(), json!("lcm"));
                    options.push(format!("knots={PIKA_FLEX_KNOTS}"));
                    options.push("spark=on".into());
                } else {
                    obj.insert("steps".into(), json!(6));
                    obj.insert("sampler".into(), json!("lcm"));
                }
                let mode = if use_branch_lora { "branch" } else { "fold" };
                options.push(format!("lora={lora}:1.00:{mode}"));
            } else {
                obj.insert("steps".into(), json!(20));
                obj.insert("sampler".into(), json!("euler"));
                options.push("shift=12/3".into());
                options.push("lora=none".into());
            }
        };

    if use_windowing {
        if preset == "master_vsr" {
            let valid_up = validate_upscaler_ready(inv, "relayvsr")?;
            active_upscaler = Some(valid_up.clone());
            options.push(format!("upscaler={valid_up}"));
        }
        attach_turbo_cfg1(obj, &mut options, false);
        options.push(format!("window-frames={DEFAULT_AUTO_WINDOW_FRAMES}"));
        options.push(format!("window-overlap={DEFAULT_AUTO_WINDOW_OVERLAP}"));
        if has_keyframes {
            options.push("keyframe-until=0".into());
        }
    } else {
        match preset {
            // 均衡细节（实测最优）：20步 + CFG=1.0 + res_multistep + LiteCa，零彩色条纹、零黄化漂移
            "spectral_fast" => {
                obj.insert("steps".into(), json!(20));
                obj.insert("cfg".into(), json!(1.0));
                obj.insert("sampler".into(), json!("res_multistep"));
                options.push("lora=none".into());
                options.push("shift=12/3".into());
                options.push("step-cache=liteca".into());
            }
            // 标准成片（实测最优）：22步 + CFG=3.5 + zero-star,tcfg,norm=1.0 稳定引导，彻底消除彩色条纹爆炸
            "standard" => {
                obj.insert("steps".into(), json!(22));
                obj.insert("cfg".into(), json!(3.5));
                obj.insert("sampler".into(), json!("euler"));
                obj.insert("prompt_neg".into(), json!(DEFAULT_NEGATIVE_PROMPT));
                options.push("lora=none".into());
                options.push(format!("guidance={DEFAULT_CFG_GUIDANCE}"));
                options.push("shift=12/3".into());
                options.push("spark=on".into());
            }
            // 2x 超清母带（实测最优）：20步 + CFG=3.0 + 稳定引导先出干净母片，再联动 RelayVSR 2x
            "master_vsr" => {
                let valid_up = validate_upscaler_ready(inv, "relayvsr")?;
                active_upscaler = Some(valid_up.clone());
                obj.insert("steps".into(), json!(20));
                obj.insert("cfg".into(), json!(3.0));
                obj.insert("sampler".into(), json!("euler"));
                obj.insert("prompt_neg".into(), json!(DEFAULT_NEGATIVE_PROMPT));
                options.push("lora=none".into());
                options.push(format!("guidance={DEFAULT_CFG_GUIDANCE}"));
                options.push("shift=12/3".into());
                options.push("spark=on".into());
                options.push(format!("upscaler={valid_up}"));
            }
            _ => {
                attach_turbo_cfg1(obj, &mut options, true);
            }
        }
    }

    if codec_opsd && is_ref2va && has_ref_videos && !use_windowing && !applied_dwd {
        if let Some(codec_lora) = &inv.default_codecopsd {
            options.retain(|o| o != "lora=none");
            options.push(format!("lora={codec_lora}:1.00:ref"));
            options.push("ref-tokens=codec".into());
        }
    }

    if latent_upscale && preset != "master_vsr" {
        let lu = inv.default_latent_upscaler_3d.as_deref().ok_or_else(|| {
            AppError::msg(
                "未检测到 MiniMax-H3 3D 潜空间放大器权重，请先前往「模型中心」安装或关闭潜空间放大",
            )
        })?;
        options.push(format!("latent-upscaler={lu}:x2:denoise=0.5"));
    }

    if !options.is_empty() {
        obj.insert("options".into(), json!(options));
    }
    Ok(active_upscaler)
}
