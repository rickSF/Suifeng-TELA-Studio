//! MCP 导演台预检、分镜渲染、Take 超清与管理、整片混音导出、音轨编排与工作坊生图工具

use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::mcp::tools::diagnostics::{build_project_diagnostics, summarize_project_for_agent};
use crate::mcp::tools::helpers::{
    download_remote_media_to_uploads, format_mention_tag, is_http_url, next_slot_index, opt_str,
    req_str,
};
use crate::mcp::tools::{McpContext, McpToolOutput};
use crate::media::ffmpeg;
use crate::project::store;
use crate::project::types::{DirectorAsset, DirectorAudioClip, DirectorAudioTrack};
use crate::tela::client::{self, WorkshopImageRequest};

pub(super) async fn tool_director_validate_project(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let project_id = req_str(args, "projectId")?;
    let proj = store::get_project(&ctx.paths, &project_id)?;
    let cfg = ctx.config.read().await.clone();
    let filter_ids: Option<Vec<String>> = args.get("shotIds").and_then(|v| v.as_array()).map(|arr| {
        arr.iter()
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect()
    });
    let diag = build_project_diagnostics(
        &ctx.paths,
        &proj,
        filter_ids.as_deref(),
        true,
        Some(cfg.quant_profile.as_str()),
    );
    Ok(McpToolOutput::json(diag))
}

pub(super) async fn tool_director_render_shot(
    ctx: &McpContext,
    args: &Value,
    task_id: Option<&str>,
) -> AppResult<McpToolOutput> {
    let app = ctx
        .app
        .as_ref()
        .ok_or_else(|| AppError::msg("当前上下文不支持执行渲染"))?;
    let media_server = ctx
        .media_server
        .as_ref()
        .ok_or_else(|| AppError::msg("本地媒体服务未就绪"))?;

    let project_id = req_str(args, "projectId")?;
    if args
        .get("freeVramBeforeRun")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        let _ = ctx.supervisor.free_vram().await;
    }

    let proj = store::get_project(&ctx.paths, &project_id)?;
    let target_ids: Vec<String> = if let Some(sid) = opt_str(args, "shotId") {
        vec![sid]
    } else if let Some(arr) = args.get("shotIds").and_then(|v| v.as_array()) {
        arr.iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect()
    } else {
        proj.shots
            .iter()
            .filter(|s| s.selected_for_run)
            .map(|s| s.id.clone())
            .collect()
    };

    if target_ids.is_empty() {
        return Err(AppError::msg("没有可渲染的分镜 ID"));
    }
    for sid in &target_ids {
        if !proj.shots.iter().any(|s| s.id == *sid) {
            return Err(AppError::msg(format!("找不到目标分镜: {sid}")));
        }
    }

    let cfg = ctx.config.read().await.clone();
    let mut rendered_takes = Vec::new();
    let total_shots = target_ids.len();

    for (idx, sid) in target_ids.iter().enumerate() {
        if idx > 0 && ctx.render_ctrl.is_cancelled() {
            break;
        }
        let cur_title = proj
            .shots
            .iter()
            .find(|s| s.id == *sid)
            .map(|s| s.title.as_str())
            .unwrap_or(sid.as_str());
        if let Some(tid) = task_id {
            let pct = ((idx as f64 / total_shots.max(1) as f64) * 100.0).round() as u32;
            ctx.tasks
                .update_progress(
                    tid,
                    json!({
                        "completedShots": idx,
                        "totalShots": total_shots,
                        "percent": pct,
                        "currentShotId": sid,
                        "currentShotTitle": cur_title,
                        "renderedTakes": rendered_takes,
                    }),
                )
                .await;
        }
        let latest = client::render_director_shot_with_source(
            app,
            &ctx.paths,
            media_server,
            &ctx.supervisor,
            &ctx.render_ctrl,
            &cfg,
            &project_id,
            sid,
            "mcp",
        )
        .await?;
        if let Some(shot) = latest.shots.iter().find(|s| s.id == *sid) {
            if let Some(take) = shot.takes.first() {
                rendered_takes.push(json!({
                    "shotId": sid,
                    "shotTitle": shot.title,
                    "take": take,
                }));
            }
        }
        if let Some(tid) = task_id {
            let done_cnt = idx + 1;
            let pct = ((done_cnt as f64 / total_shots.max(1) as f64) * 100.0).round() as u32;
            ctx.tasks
                .update_progress(
                    tid,
                    json!({
                        "completedShots": done_cnt,
                        "totalShots": total_shots,
                        "percent": pct,
                        "currentShotId": Value::Null,
                        "currentShotTitle": Value::Null,
                        "renderedTakes": rendered_takes,
                    }),
                )
                .await;
        }
    }
    ctx.emit_projects_changed(Some(&project_id));

    Ok(McpToolOutput::json(json!({
        "ok": true,
        "projectId": project_id,
        "renderedCount": rendered_takes.len(),
        "takes": rendered_takes,
    })))
}

pub(super) async fn tool_director_upscale_take(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let app = ctx
        .app
        .as_ref()
        .ok_or_else(|| AppError::msg("当前上下文不支持执行超分任务"))?;
    let media_server = ctx
        .media_server
        .as_ref()
        .ok_or_else(|| AppError::msg("本地媒体服务未就绪"))?;

    let project_id = req_str(args, "projectId")?;
    let shot_id = req_str(args, "shotId")?;
    let upscaler = opt_str(args, "upscaler").unwrap_or_else(|| "relayvsr".to_string());

    let proj = store::get_project(&ctx.paths, &project_id)?;
    let shot = proj
        .shots
        .iter()
        .find(|s| s.id == shot_id)
        .ok_or_else(|| AppError::msg("找不到目标分镜"))?;
    let take_id = opt_str(args, "takeId")
        .or_else(|| shot.active_take_id.clone())
        .or_else(|| shot.takes.first().map(|t| t.id.clone()))
        .ok_or_else(|| AppError::msg("该分镜尚未生成成片，无法超清放大"))?;

    let cfg = ctx.config.read().await.clone();
    let updated = client::upscale_shot_take_with_source(
        app,
        &ctx.paths,
        media_server,
        &ctx.supervisor,
        &ctx.render_ctrl,
        &cfg,
        &project_id,
        &shot_id,
        &take_id,
        &upscaler,
        "mcp",
    )
    .await?;
    ctx.emit_projects_changed(Some(&project_id));
    let new_take = updated
        .shots
        .iter()
        .find(|s| s.id == shot_id)
        .and_then(|s| s.takes.first());

    Ok(McpToolOutput::json(json!({
        "ok": true,
        "projectId": project_id,
        "shotId": shot_id,
        "take": new_take,
    })))
}


pub(super) async fn tool_director_export_movie(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let project_id = req_str(args, "projectId")?;
    let scale_mode = opt_str(args, "scaleMode");
    let upscaler = opt_str(args, "upscaler");
    let mute_audio = args
        .get("muteAudio")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let out_path = match opt_str(args, "outPath") {
        Some(p) => Some(
            ctx.paths
                .resolve_server_output_path(&p)?
                .to_string_lossy()
                .to_string(),
        ),
        None => None,
    };

    let cfg = ctx.config.read().await.clone();
    let upscale_env = ctx
        .media_server
        .as_ref()
        .map(|ms| crate::project::export::ExportUpscaleEnv {
            media_server: ms,
            supervisor: &ctx.supervisor,
            controller: &ctx.render_ctrl,
            cfg: &cfg,
        });

    let res = crate::project::export::export_project_movie(
        ctx.app.as_ref(),
        &ctx.paths,
        upscale_env,
        &project_id,
        out_path,
        scale_mode,
        upscaler,
        mute_audio,
        "mcp",
    )
    .await?;

    Ok(McpToolOutput::json(json!({
        "ok": true,
        "outputPath": res.output_path,
        "relPath": res.rel_path,
        "width": res.width,
        "height": res.height,
        "clipCount": res.clip_count,
        "mixedAudioClipCount": res.mixed_audio_clip_count,
        "upscaler": res.upscaler,
    })))
}

pub(super) async fn tool_generate_workshop_image(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let media_server = ctx
        .media_server
        .as_ref()
        .ok_or_else(|| AppError::msg("本地媒体服务未就绪"))?;
    let project_id = req_str(args, "projectId")?;
    let prompt = req_str(args, "prompt")?;
    let mode = opt_str(args, "mode").unwrap_or_else(|| "generate".to_string());
    let width = args.get("width").and_then(|v| v.as_u64()).unwrap_or(1024) as u32;
    let height = args.get("height").and_then(|v| v.as_u64()).unwrap_or(1024) as u32;

    let source_rel_path = if let Some(url) = opt_str(args, "mediaUrl")
        .or_else(|| opt_str(args, "sourceRelPath").filter(|s| is_http_url(s)))
    {
        let downloaded = download_remote_media_to_uploads(&ctx.paths, &url, "png").await?;
        let imported =
            store::import_file_into_project(&ctx.paths, &project_id, &downloaded, "assets");
        ctx.paths.cleanup_uploaded_temp_file(&downloaded);
        Some(imported?.0)
    } else if let Some(rp) = opt_str(args, "sourceRelPath") {
        ctx.paths
            .resolve_safe_rel_path_in(&rp, &["projects/", "outputs/", "data/uploads/"])?;
        Some(rp)
    } else {
        None
    };

    let raw_ref_rel_paths: Vec<String> = args
        .get("refRelPaths")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let mut ref_rel_paths: Vec<String> = Vec::with_capacity(raw_ref_rel_paths.len());
    for raw in raw_ref_rel_paths {
        if is_http_url(&raw) {
            let downloaded = download_remote_media_to_uploads(&ctx.paths, &raw, "png").await?;
            let imported =
                store::import_file_into_project(&ctx.paths, &project_id, &downloaded, "assets");
            ctx.paths.cleanup_uploaded_temp_file(&downloaded);
            ref_rel_paths.push(imported?.0);
        } else {
            ctx.paths
                .resolve_safe_rel_path_in(&raw, &["projects/", "outputs/", "data/uploads/"])?;
            ref_rel_paths.push(raw);
        }
    }
    let mask_rel_path = match opt_str(args, "maskRelPath") {
        Some(mp) => {
            ctx.paths
                .resolve_safe_rel_path_in(&mp, &["projects/", "outputs/", "data/uploads/"])?;
            Some(mp)
        }
        None => None,
    };

    let cfg = ctx.config.read().await.clone();
    let res = client::generate_workshop_image_with_source(
        ctx.app.as_ref(),
        &ctx.paths,
        media_server,
        &ctx.supervisor,
        &ctx.render_ctrl,
        &cfg,
        WorkshopImageRequest {
            project_id: project_id.clone(),
            mode,
            prompt,
            width,
            height,
            seed: args.get("seed").and_then(|v| v.as_i64()),
            model: opt_str(args, "model"),
            source_rel_path,
            ref_rel_paths,
            mask_rel_path,
            mask_feather: args
                .get("maskFeather")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32),
            denoise: args.get("denoise").and_then(|v| v.as_f64()),
            snapback: args.get("snapback").and_then(|v| v.as_bool()),
            second_pass: args.get("secondPass").and_then(|v| v.as_bool()),
            second_pass_scale: args.get("secondPassScale").and_then(|v| v.as_f64()),
            second_pass_denoise: args.get("secondPassDenoise").and_then(|v| v.as_f64()),
            second_pass_steps: args
                .get("secondPassSteps")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32),
        },
        "mcp",
    )
    .await?;

    let mut added_asset = Value::Null;
    if let Some(alias) = opt_str(args, "addToSharedAlias") {
        let mut proj = store::get_project(&ctx.paths, &project_id)?;
        let slot_idx = next_slot_index(&proj.shared.images);
        let mut thumb_rel_path: Option<String> = None;
        if let Ok(abs) = ctx.paths.resolve_safe_rel_path(&res.media.rel_path) {
            if let Ok(proj_dir) = store::project_dir(&ctx.paths, &project_id) {
                let _ = std::fs::create_dir_all(proj_dir.join("thumbs"));
                let stem = abs.file_stem().and_then(|s| s.to_str()).unwrap_or("workshop");
                let thumb_abs = proj_dir.join("thumbs").join(format!("{stem}.jpg"));
                if ffmpeg::generate_image_thumbnail(&ctx.paths, &abs, &thumb_abs)
                    .await
                    .is_ok()
                {
                    thumb_rel_path = ctx.paths.to_rel_path(&thumb_abs);
                }
            }
        }
        let asset = DirectorAsset {
            id: format!("asset_{}", &Uuid::new_v4().simple().to_string()[..8]),
            kind: "image".to_string(),
            slot_index: slot_idx,
            alias: alias.clone(),
            rel_path: res.media.rel_path.clone(),
            original_name: res.media.original_name.clone(),
            thumb_rel_path: thumb_rel_path.clone(),
        };
        added_asset = json!({
            "id": asset.id,
            "slotIndex": slot_idx,
            "alias": alias,
            "mentionTag": format_mention_tag("image", slot_idx),
            "aliasTag": format!("@{alias}"),
        });
        proj.shared.images.push(asset);
        let _ = store::save_project(&ctx.paths, proj)?;
        ctx.emit_projects_changed(Some(&project_id));
    }

    Ok(McpToolOutput::json(json!({
        "ok": true,
        "media": res.media,
        "model": res.model,
        "width": res.width,
        "height": res.height,
        "sharedAsset": added_asset,
    })))
}


pub(super) async fn tool_director_manage_takes(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let project_id = req_str(args, "projectId")?;
    let shot_id = req_str(args, "shotId")?;
    let take_id = req_str(args, "takeId")?;
    let action = req_str(args, "action")?;

    let updated = match action.as_str() {
        "delete" => store::delete_take(&ctx.paths, &project_id, &shot_id, &take_id)?,
        "set_active" => {
            let mut proj = store::get_project(&ctx.paths, &project_id)?;
            let shot = proj
                .shots
                .iter_mut()
                .find(|s| s.id == shot_id)
                .ok_or_else(|| AppError::msg("未找到目标分镜"))?;
            let take = shot
                .takes
                .iter_mut()
                .find(|t| t.id == take_id)
                .ok_or_else(|| AppError::msg("未找到目标 Take 版本"))?;
            shot.active_take_id = Some(take.id.clone());
            store::save_project(&ctx.paths, proj)?
        }
        other => return Err(AppError::msg(format!("不支持的 take action: {other}"))),
    };
    ctx.emit_projects_changed(Some(&project_id));
    Ok(McpToolOutput::json(summarize_project_for_agent(
        &ctx.paths, &updated, true, false,
    )))
}

pub(super) async fn tool_director_manage_audio_tracks(
    ctx: &McpContext,
    args: &Value,
) -> AppResult<McpToolOutput> {
    let project_id = req_str(args, "projectId")?;
    let action = req_str(args, "action")?;
    let mut proj = store::get_project(&ctx.paths, &project_id)?;

    match action.as_str() {
        "add_track" => {
            let role = opt_str(args, "role")
                .filter(|r| matches!(r.as_str(), "sfx" | "voice" | "bgm"))
                .unwrap_or_else(|| "sfx".to_string());
            let name = opt_str(args, "name")
                .unwrap_or_else(|| format!("音效或配乐轨 {}", proj.audio_tracks.len() + 1));
            proj.audio_tracks.push(DirectorAudioTrack {
                id: format!("atrk_{}", &Uuid::new_v4().simple().to_string()[..8]),
                name,
                role,
                volume: args
                    .get("volume")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(1.0)
                    .clamp(0.0, 2.0),
                muted: args.get("muted").and_then(|v| v.as_bool()).unwrap_or(false),
                solo: args.get("solo").and_then(|v| v.as_bool()).unwrap_or(false),
                locked: args.get("locked").and_then(|v| v.as_bool()).unwrap_or(false),
                clips: Vec::new(),
            });
        }
        "update_track" => {
            let track_id = req_str(args, "trackId")?;
            let trk = proj
                .audio_tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| AppError::msg("未找到目标音轨"))?;
            if let Some(n) = opt_str(args, "name") {
                trk.name = n;
            }
            if let Some(r) = opt_str(args, "role") {
                if matches!(r.as_str(), "sfx" | "voice" | "bgm") {
                    trk.role = r;
                }
            }
            if let Some(v) = args.get("volume").and_then(|v| v.as_f64()) {
                trk.volume = v.clamp(0.0, 2.0);
            }
            if let Some(m) = args.get("muted").and_then(|v| v.as_bool()) {
                trk.muted = m;
            }
            if let Some(s) = args.get("solo").and_then(|v| v.as_bool()) {
                trk.solo = s;
            }
            if let Some(l) = args.get("locked").and_then(|v| v.as_bool()) {
                trk.locked = l;
            }
        }
        "remove_track" => {
            let track_id = req_str(args, "trackId")?;
            let before = proj.audio_tracks.len();
            proj.audio_tracks.retain(|t| t.id != track_id);
            if proj.audio_tracks.len() == before {
                return Err(AppError::msg(format!("未找到目标音轨: {track_id}")));
            }
        }
        "add_clip" => {
            let track_id = req_str(args, "trackId")?;
            if !proj.audio_tracks.iter().any(|t| t.id == track_id) {
                return Err(AppError::msg("未找到目标音轨"));
            }
            let (rel_path, default_name) = if let Some(url) = opt_str(args, "mediaUrl")
                .or_else(|| opt_str(args, "localPath").filter(|s| is_http_url(s)))
            {
                let downloaded = download_remote_media_to_uploads(&ctx.paths, &url, "wav").await?;
                let res = store::import_file_into_project(
                    &ctx.paths,
                    &project_id,
                    &downloaded,
                    "assets",
                );
                ctx.paths.cleanup_uploaded_temp_file(&downloaded);
                res?
            } else if let Some(lp) = opt_str(args, "localPath") {
                let p = ctx.paths.resolve_server_input_path(&lp)?;
                let res = store::import_file_into_project(&ctx.paths, &project_id, &p, "assets");
                ctx.paths.cleanup_uploaded_temp_file(&p);
                let (rel, orig) = res?;
                (rel, orig)
            } else if let Some(rp) = opt_str(args, "relPath") {
                let abs = ctx.paths.resolve_safe_rel_path_in(
                    &rp,
                    &["projects/", "outputs/", "data/uploads/"],
                )?;
                if !abs.is_file() {
                    return Err(AppError::msg("音频文件不存在"));
                }
                let norm = rp.trim().replace('\\', "/");
                let prefix = format!("projects/{project_id}/");
                if norm.starts_with(&prefix) {
                    let fname = abs
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("音频片段")
                        .to_string();
                    (norm, fname)
                } else {
                    store::import_file_into_project(&ctx.paths, &project_id, &abs, "assets")?
                }
            } else {
                return Err(AppError::msg("add_clip 需要传入 relPath、localPath 或 mediaUrl"));
            };

            let abs = ctx.paths.resolve_safe_rel_path(&rel_path)?;
            let probed_dur = ffmpeg::probe_video(&ctx.paths, &abs)
                .await
                .ok()
                .map(|p| p.duration_sec)
                .filter(|d| *d > 0.05)
                .unwrap_or(5.0);
            let peaks = ffmpeg::extract_audio_peaks(&ctx.paths, &abs, 240)
                .await
                .unwrap_or_default();

            let trk = proj
                .audio_tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| AppError::msg("未找到目标音轨"))?;
            let trim_start = args
                .get("trimStartSec")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
                .max(0.0);
            let dur = args
                .get("durationSec")
                .and_then(|v| v.as_f64())
                .unwrap_or_else(|| (probed_dur - trim_start).max(0.2))
                .max(0.1);
            trk.clips.push(DirectorAudioClip {
                id: format!("aclip_{}", &Uuid::new_v4().simple().to_string()[..8]),
                rel_path,
                name: opt_str(args, "name").unwrap_or(default_name),
                start_sec: args
                    .get("startSec")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
                    .max(0.0),
                trim_start_sec: trim_start,
                duration_sec: dur,
                source_duration_sec: probed_dur,
                volume: args
                    .get("volume")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(1.0)
                    .clamp(0.0, 2.0),
                fade_in_sec: args
                    .get("fadeInSec")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
                    .max(0.0),
                fade_out_sec: args
                    .get("fadeOutSec")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0)
                    .max(0.0),
                muted: args.get("muted").and_then(|v| v.as_bool()).unwrap_or(false),
                peaks,
            });
        }
        "update_clip" => {
            let track_id = req_str(args, "trackId")?;
            let clip_id = req_str(args, "clipId")?;
            let trk = proj
                .audio_tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| AppError::msg("未找到目标音轨"))?;
            let clip = trk
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| AppError::msg("未找到目标音频片段"))?;
            if let Some(n) = opt_str(args, "name") {
                clip.name = n;
            }
            if let Some(v) = args.get("startSec").and_then(|v| v.as_f64()) {
                clip.start_sec = v.max(0.0);
            }
            if let Some(v) = args.get("trimStartSec").and_then(|v| v.as_f64()) {
                clip.trim_start_sec = v.max(0.0);
            }
            if let Some(v) = args.get("durationSec").and_then(|v| v.as_f64()) {
                clip.duration_sec = v.max(0.1);
            }
            if let Some(v) = args.get("volume").and_then(|v| v.as_f64()) {
                clip.volume = v.clamp(0.0, 2.0);
            }
            if let Some(v) = args.get("fadeInSec").and_then(|v| v.as_f64()) {
                clip.fade_in_sec = v.max(0.0);
            }
            if let Some(v) = args.get("fadeOutSec").and_then(|v| v.as_f64()) {
                clip.fade_out_sec = v.max(0.0);
            }
            if let Some(m) = args.get("muted").and_then(|v| v.as_bool()) {
                clip.muted = m;
            }
        }
        "remove_clip" => {
            let track_id = req_str(args, "trackId")?;
            let clip_id = req_str(args, "clipId")?;
            let trk = proj
                .audio_tracks
                .iter_mut()
                .find(|t| t.id == track_id)
                .ok_or_else(|| AppError::msg("未找到目标音轨"))?;
            let before = trk.clips.len();
            trk.clips.retain(|c| c.id != clip_id);
            if trk.clips.len() == before {
                return Err(AppError::msg(format!("未找到目标音频片段: {clip_id}")));
            }
        }
        other => return Err(AppError::msg(format!("不支持的 audio track action: {other}"))),
    }

    let saved = store::save_project(&ctx.paths, proj)?;
    ctx.emit_projects_changed(Some(&saved.id));
    Ok(McpToolOutput::json(json!({
        "ok": true,
        "projectId": saved.id,
        "audioTracks": saved.audio_tracks,
    })))
}

