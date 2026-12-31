//! 导演台推理客户端统一门面（视频分镜渲染、Take 超清，及底层执行/工作坊/角色卡重导出）
//!
//! 职责拆分：
//! - `controller`: GPU 并发锁与进度推送器
//! - `cli`: `tela render` CLI 桥接、显存降档重试与错误翻译
//! - `video_exec`: 统一视频 HTTP/轮询/预览/CLI 回退执行状态机
//! - `image_exec`: 统一图像推理与二次采样细化引擎
//! - `workshop`: 导演台工作坊生图/修图/二次采样
//! - `refmod`: RefMod 角色固定卡制作与删除

#[path = "render_models.rs"]
mod render_models;
pub(crate) use render_models::{http_render_body, resolve_render_models};

use std::path::PathBuf;
use std::time::Instant;

use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::events::AppEventSink;
use crate::history::{self, GenerationRecord};
use crate::media::ffmpeg;
use crate::media::server::LocalMediaServer;
use crate::paths::{AppConfig, AppPaths};
use crate::project::store::{self, now_ms};
use crate::project::types::{DirectorProject, DirectorShotTake};
use crate::tela::compiler::compile_shot_video_request;
use crate::tela::doctor::{scan_model_inventory, validate_upscaler_ready};
use crate::tela::supervisor::TelaSupervisor;
use crate::tela::video_exec::execute_video_job;

pub use crate::tela::cli::{
    build_cli_render_args, extract_cli_stderr_error, extract_tela_error,
    is_http_option_disallowed, is_ledger_gate_bug, is_vram_oom_error, next_lower_vram_budget,
    requires_cli_render, run_tela_cli_render, translate_common_error,
};
pub use crate::tela::controller::{
    JobProgressEvent, ProgressReporter, RenderController, RenderRunGuard,
};
pub use crate::tela::refmod::{
    create_refmod, create_refmod_with_supervisor, delete_refmod, list_refmod_infos,
    set_refmod_thumb, RefModInfo,
};
pub use crate::tela::workshop::{
    generate_workshop_image, generate_workshop_image_with_source, WorkshopImageRequest,
    WorkshopImageResponse,
};

#[allow(clippy::too_many_arguments)]
pub async fn render_director_shot(
    app: &AppEventSink,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    project_id: &str,
    shot_id: &str,
) -> AppResult<DirectorProject> {
    render_director_shot_with_source(
        app,
        paths,
        media_server,
        supervisor,
        controller,
        cfg,
        project_id,
        shot_id,
        "director_shot",
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn render_director_shot_with_source(
    app: &AppEventSink,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    project_id: &str,
    shot_id: &str,
    history_source: &str,
) -> AppResult<DirectorProject> {
    render_director_snapshot(app, paths, media_server, supervisor, controller, cfg,
        project_id, shot_id, history_source, None).await
}

// A queued shot uses the submitted instructions, never a later edit. Resolve
// continuity from the live previous shot, including takes from this same batch.
#[allow(clippy::too_many_arguments)]
pub async fn render_director_snapshot(
    app: &AppEventSink,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    project_id: &str,
    shot_id: &str,
    history_source: &str,
    snapshot: Option<DirectorProject>,
) -> AppResult<DirectorProject> {
    let mut project = store::get_project(paths, project_id)?;
    if let Some(mut submitted) = snapshot {
        let idx = project.shots.iter().position(|s| s.id == shot_id)
            .ok_or_else(|| AppError::msg("排队的分镜已删除，请检查原项目"))?;
        if submitted.id != project_id || submitted.shots.len() != 1 || submitted.shots[0].id != shot_id {
            return Err(AppError::msg("任务与原项目或分镜不匹配，请重新提交"));
        }
        project.shots[idx] = submitted.shots.remove(0);
        project.canvas = submitted.canvas;
        project.pipeline = submitted.pipeline;
        project.shared = submitted.shared;
        project.source_timeline = submitted.source_timeline;
        project.sync_to_audio = submitted.sync_to_audio;
    }
    let shot_idx = project
        .shots
        .iter()
        .position(|s| s.id == shot_id)
        .ok_or_else(|| AppError::msg("未找到目标分镜"))?;
    let shot = &project.shots[shot_idx];
    let shot_title = shot.title.clone();

    let prev_take_abs = if shot.continuity_from_prev && shot_idx > 0 {
        let prev = &project.shots[shot_idx - 1];
        let active_take = prev
            .active_take_id
            .as_deref()
            .and_then(|aid| prev.takes.iter().find(|t| t.id == aid))
            .or_else(|| prev.takes.first());
        active_take.and_then(|t| paths.resolve_safe_rel_path(&t.rel_path).ok())
    } else {
        None
    };

    let mut temp_slice_path: Option<PathBuf> = None;
    let source_video_abs: Option<PathBuf> =
        if (shot.mode == "v2v" || shot.mode == "rv2v" || shot.dub_mode)
            && !project.source_timeline.clips.is_empty()
        {
            let clip = &project.source_timeline.clips[0];
            let clip_abs = paths.resolve_safe_rel_path(&clip.rel_path)?;
            if let (Some(st), Some(ed)) = (shot.source_start_sec, shot.source_end_sec) {
                if ed - st >= 0.3 && (st > 0.05 || (clip.duration_sec - ed) > 0.05) {
                    let sliced = paths.cache_dir.join(format!(
                        "slice_{}.mp4",
                        &Uuid::new_v4().simple().to_string()[..10]
                    ));
                    ffmpeg::slice_video(paths, &clip_abs, st, ed, &sliced).await?;
                    temp_slice_path = Some(sliced.clone());
                    Some(sliced)
                } else {
                    Some(clip_abs)
                }
            } else {
                Some(clip_abs)
            }
        } else {
            None
        };

    let inv = scan_model_inventory(paths, cfg);
    let pixel_engine = if shot.dub_mode { "" } else { project.pipeline.upscaler.as_str() };
    let effective = crate::tela::supervisor::for_upscaler(cfg, pixel_engine);
    let cfg = effective.as_ref();
    let compiled = match compile_shot_video_request(
        paths,
        &project,
        shot_idx,
        &inv,
        &cfg.quant_profile,
        prev_take_abs.as_deref().and_then(|p| p.to_str()),
        source_video_abs.as_deref().and_then(|p| p.to_str()),
    ) {
        Ok(c) => c,
        Err(err) => {
            if let Some(tmp) = temp_slice_path {
                let _ = tokio::fs::remove_file(tmp).await;
            }
            return Err(err);
        }
    };

    // 计算当前渲染的「对比前原片」元数据（仅蒙版重绘 / 视频重绘 / 人物替换 / ControlNet 记录；纯文生/图生不设置）
    let mut compare_source_rel: Option<String> = None;
    let mut compare_source_take_id: Option<String> = None;
    let mut compare_kind: Option<String> = None;
    let mut persist_slice_for_compare = false;

    let has_mask = !shot.dub_mode
        && shot
            .mask_rel_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some();
    let has_control = !shot.dub_mode
        && !has_mask
        && shot
            .control_rel_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some();

    if has_mask {
        if let Some(sf) = &shot.start_frame {
            compare_source_rel = Some(sf.rel_path.clone());
            compare_kind = Some("mask".into());
        } else if source_video_abs.is_some() {
            if temp_slice_path.is_some() {
                persist_slice_for_compare = true;
            } else if let Some(clip) = project.source_timeline.clips.first() {
                compare_source_rel = Some(clip.rel_path.clone());
            }
            compare_kind = Some("mask".into());
        } else if let Some(base_take) = shot
            .active_take_id
            .as_deref()
            .and_then(|aid| shot.takes.iter().find(|t| t.id == aid))
            .or_else(|| shot.takes.first())
        {
            compare_source_rel = Some(base_take.rel_path.clone());
            compare_source_take_id = Some(base_take.id.clone());
            compare_kind = Some("mask".into());
        }
    } else if (shot.remake_enabled || shot.mode == "v2v" || shot.mode == "rv2v")
        && source_video_abs.is_some()
    {
        if temp_slice_path.is_some() {
            persist_slice_for_compare = true;
        } else if let Some(clip) = project.source_timeline.clips.first() {
            compare_source_rel = Some(clip.rel_path.clone());
        }
        compare_kind = Some(if shot.remake_enabled {
            "remake".into()
        } else {
            "repaint".into()
        });
    } else if has_control {
        if let Some(ctrl_rel) = shot
            .control_rel_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            compare_source_rel = Some(ctrl_rel.to_string());
            compare_kind = Some("controlnet".into());
        }
    }

    let history_meta = VideoHistoryMeta {
        source: history_source.into(),
        task_kind: if shot.dub_mode {
            "dub".into()
        } else {
            shot.mode.clone()
        },
        project_title: Some(project.title.clone()),
        prompt: compiled.effective_prompt.clone(),
        aspect_ratio: Some(project.canvas.aspect_ratio.clone()),
        fps: Some(project.canvas.fps),
        ref_mode: Some(shot.mode.clone()),
        first_frame_rel: shot.start_frame.as_ref().map(|m| m.rel_path.clone()),
        last_frame_rel: shot.end_frame.as_ref().map(|m| m.rel_path.clone()),
        ref_image_rels: compiled.ref_image_rels.clone(),
        ref_video_rels: compiled.ref_video_rels.clone(),
        ref_audio_rels: compiled.ref_audio_rels.clone(),
        source_rel_path: compare_source_rel.clone(),
        source_take_id: compare_source_take_id,
        compare_kind,
        slice_source_abs: if persist_slice_for_compare {
            temp_slice_path.clone()
        } else {
            None
        },
        upscaler: compiled
            .body
            .get("options")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str())
                    .find_map(|opt| opt.strip_prefix("upscaler="))
                    .map(str::to_string)
            }),
    };

    let _gpu_guard = controller
        .acquire_gpu(format!("渲染分镜 · {shot_title}"))
        .await;
    let result = submit_and_collect_director_video(
        app,
        paths,
        media_server,
        supervisor,
        controller,
        cfg,
        project_id,
        shot_id,
        &shot_title,
        &compiled.body,
        Some(compiled.seed),
        Some(project.pipeline.preset.clone()),
        Some(compiled.model.clone()),
        history_meta,
    )
    .await;

    if let Some(tmp) = temp_slice_path {
        let _ = tokio::fs::remove_file(tmp).await;
    }
    result
}

#[allow(clippy::too_many_arguments)]
pub async fn upscale_shot_take(
    app: &AppEventSink,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    project_id: &str,
    shot_id: &str,
    take_id: &str,
    upscaler: &str,
) -> AppResult<DirectorProject> {
    upscale_shot_take_with_source(
        app,
        paths,
        media_server,
        supervisor,
        controller,
        cfg,
        project_id,
        shot_id,
        take_id,
        upscaler,
        "director_upscale",
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn upscale_shot_take_with_source(
    app: &AppEventSink,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    project_id: &str,
    shot_id: &str,
    take_id: &str,
    upscaler: &str,
    history_source: &str,
) -> AppResult<DirectorProject> {
    let project = store::get_project(paths, project_id)?;
    let shot = project
        .shots
        .iter()
        .find(|s| s.id == shot_id)
        .ok_or_else(|| AppError::msg("未找到目标分镜"))?;
    let take = shot
        .takes
        .iter()
        .find(|t| t.id == take_id)
        .ok_or_else(|| AppError::msg("未找到目标成片"))?;

    let src_abs = paths.resolve_safe_rel_path(&take.rel_path)?;
    if !src_abs.exists() {
        return Err(AppError::msg("待超分的成片文件不存在"));
    }
    let inv = scan_model_inventory(paths, cfg);
    let up_name = validate_upscaler_ready(&inv, upscaler)?;
    let effective = crate::tela::supervisor::for_upscaler(cfg, &up_name);
    let cfg = effective.as_ref();
    let scale_label = if up_name.to_ascii_lowercase().contains("x4") {
        "4x"
    } else {
        "2x"
    };

    let body = json!({
        "videos": [src_abs.to_string_lossy().to_string()],
        "options": [format!("upscaler={up_name}")],
        "pix_fmt": "yuv420p"
    });

    let history_meta = VideoHistoryMeta {
        source: history_source.into(),
        task_kind: "upscale".into(),
        project_title: Some(project.title.clone()),
        prompt: format!("{scale_label} 超清 · {} · {}", project.title, shot.title),
        aspect_ratio: Some(project.canvas.aspect_ratio.clone()),
        fps: Some(project.canvas.fps),
        ref_mode: None,
        first_frame_rel: None,
        last_frame_rel: None,
        ref_image_rels: Vec::new(),
        ref_video_rels: Vec::new(),
        ref_audio_rels: Vec::new(),
        source_rel_path: Some(take.rel_path.clone()),
        source_take_id: Some(take.id.clone()),
        compare_kind: Some("upscale".into()),
        slice_source_abs: None,
        upscaler: Some(up_name.clone()),
    };

    let _gpu_guard = controller
        .acquire_gpu(format!("{scale_label} 超清 · {}", shot.title))
        .await;
    submit_and_collect_director_video(
        app,
        paths,
        media_server,
        supervisor,
        controller,
        cfg,
        project_id,
        shot_id,
        &format!("{} · {scale_label} 超清", shot.title),
        &body,
        take.seed,
        Some(format!("upscale:{up_name}")),
        Some(up_name),
        history_meta,
    )
    .await
}

struct VideoHistoryMeta {
    source: String,
    task_kind: String,
    project_title: Option<String>,
    prompt: String,
    aspect_ratio: Option<String>,
    fps: Option<u32>,
    ref_mode: Option<String>,
    first_frame_rel: Option<String>,
    last_frame_rel: Option<String>,
    ref_image_rels: Vec<String>,
    ref_video_rels: Vec<String>,
    ref_audio_rels: Vec<String>,
    source_rel_path: Option<String>,
    source_take_id: Option<String>,
    compare_kind: Option<String>,
    slice_source_abs: Option<PathBuf>,
    upscaler: Option<String>,
}

#[allow(clippy::too_many_arguments)]
async fn submit_and_collect_director_video(
    app: &AppEventSink,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    project_id: &str,
    shot_id: &str,
    shot_title: &str,
    body: &Value,
    seed: Option<i64>,
    preset: Option<String>,
    model_name: Option<String>,
    history_meta: VideoHistoryMeta,
) -> AppResult<DirectorProject> {
    let submitted_at = now_ms();
    let wall_timer = Instant::now();

    let take_id = format!("take_{}", &Uuid::new_v4().simple().to_string()[..10]);
    let proj_dir = store::project_dir(paths, project_id)?;
    let takes_dir = proj_dir.join("takes");
    let thumbs_dir = proj_dir.join("thumbs");
    tokio::fs::create_dir_all(&takes_dir).await?;
    tokio::fs::create_dir_all(&thumbs_dir).await?;
    let mp4_path = takes_dir.join(format!("{take_id}.mp4"));

    let build_base_record = |status: &str, duration_ms: i64, exec_path: &str| {
        let mut rec = GenerationRecord::new(
            &history_meta.source,
            "video",
            &history_meta.task_kind,
            status,
            submitted_at,
            duration_ms,
            &history_meta.prompt,
        );
        rec.apply_request_body(body);
        rec.project_id = Some(project_id.to_string());
        rec.project_title = history_meta.project_title.clone();
        rec.shot_id = Some(shot_id.to_string());
        rec.shot_title = Some(shot_title.to_string());
        rec.model = model_name.clone();
        rec.preset = preset.clone();
        rec.aspect_ratio = history_meta.aspect_ratio.clone();
        rec.fps = history_meta.fps;
        rec.seed = seed;
        rec.upscaler = history_meta.upscaler.clone();
        rec.ref_mode = history_meta.ref_mode.clone();
        rec.first_frame_rel = history_meta.first_frame_rel.clone();
        rec.last_frame_rel = history_meta.last_frame_rel.clone();
        rec.ref_image_rels = history_meta.ref_image_rels.clone();
        rec.ref_video_rels = history_meta.ref_video_rels.clone();
        rec.ref_audio_rels = history_meta.ref_audio_rels.clone();
        rec.source_rel_path = history_meta.source_rel_path.clone();
        rec.execution_path = Some(exec_path.into());
        rec.extra_params = json!({
            "vramBudget": cfg.vram_budget,
            "quantProfile": cfg.quant_profile,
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
        project_id,
        shot_id,
        shot_title,
        body,
        &mp4_path,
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

    let reporter = ProgressReporter::new(Some(app), &outcome.job_id, project_id, shot_id, shot_title);
    reporter.emit_full(
        "saving",
        98,
        "保存成片并生成缩略图...",
        outcome.wall_ms.unwrap_or(0.0) / 1000.0,
        None,
        outcome.last_preview_seq,
        None,
    );

    let probed = ffmpeg::probe_video(paths, &mp4_path).await.ok();
    let thumb_path = thumbs_dir.join(format!("{take_id}.jpg"));
    let thumb_rel = if ffmpeg::generate_thumbnail(paths, &mp4_path, &thumb_path)
        .await
        .is_ok()
    {
        paths.to_rel_path(&thumb_path)
    } else {
        None
    };

    let mp4_rel = paths
        .to_rel_path(&mp4_path)
        .ok_or_else(|| AppError::msg("计算成片路径失败"))?;

    // 若本次重绘使用了源视频区间裁切临时文件，将裁切片持久落盘供对比视图逐帧对齐播放
    let mut final_source_rel = history_meta.source_rel_path.clone();
    if final_source_rel.is_none() {
        if let Some(slice_abs) = &history_meta.slice_source_abs {
            if slice_abs.is_file() {
                let dst = takes_dir.join(format!("src_{take_id}.mp4"));
                if tokio::fs::copy(slice_abs, &dst).await.is_ok() {
                    final_source_rel = paths.to_rel_path(&dst);
                }
            }
        }
    }

    let take = DirectorShotTake {
        id: take_id.clone(),
        rel_path: mp4_rel.clone(),
        thumb_rel_path: thumb_rel.clone(),
        seed,
        preset: preset.clone(),
        model: model_name.clone(),
        duration_sec: probed.as_ref().map(|p| p.duration_sec),
        width: probed.as_ref().map(|p| p.width),
        height: probed.as_ref().map(|p| p.height),
        wall_ms: outcome.wall_ms,
        created_at: now_ms(),
        starred: false,
        source_rel_path: final_source_rel.clone(),
        source_take_id: history_meta.source_take_id.clone(),
        compare_kind: history_meta.compare_kind.clone(),
    };

    let updated = store::register_take(paths, project_id, shot_id, take)?;

    let duration_ms = outcome
        .wall_ms
        .map(|w| w.round().max(0.0) as i64)
        .filter(|&d| d > 0)
        .unwrap_or_else(|| wall_timer.elapsed().as_millis() as i64);
    let mut rec = build_base_record("succeeded", duration_ms, outcome.execution_path);
    rec.take_id = Some(take_id);
    if final_source_rel.is_some() {
        rec.source_rel_path = final_source_rel;
    }
    if let Some(p) = &probed {
        rec.width = Some(p.width);
        rec.height = Some(p.height);
        rec.media_duration_sec = Some(p.duration_sec);
    }
    rec.output_rel_path = Some(mp4_rel);
    rec.thumb_rel_path = thumb_rel;
    rec.file_size_bytes = history::file_size_of_path(&mp4_path);
    let _ = history::record_generation(Some(app), paths, rec);

    reporter.completed(
        "渲染完成",
        outcome.wall_ms.unwrap_or(0.0) / 1000.0,
        outcome.last_preview_seq,
    );

    Ok(updated)
}
