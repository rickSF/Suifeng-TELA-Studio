//! MCP 导演台项目 CRUD、共享资产池管理与分镜编排工具

use std::collections::HashSet;

use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::mcp::tools::diagnostics::{apply_shot_patch, summarize_project_for_agent};
use crate::mcp::tools::helpers::{
    download_remote_media_to_uploads, format_mention_tag, is_http_url, next_slot_index,
    normalize_prompt_alias_mentions, opt_str, req_str,
};
use crate::mcp::tools::{McpContext, McpToolOutput};
use crate::media::ffmpeg;
use crate::project::store;
use crate::project::types::{DirectorAsset, DirectorProject, DirectorShot, DirectorSourceClip};

fn collect_project_rel_paths(proj: &DirectorProject) -> HashSet<String> {
    let mut cloned = proj.clone();
    let mut set = HashSet::new();
    store::visit_project_rel_paths_mut(&mut cloned, |p| {
        let norm = p.trim().replace('\\', "/");
        if !norm.is_empty() {
            set.insert(norm);
        }
    });
    set
}

fn cleanup_unreferenced_shot_files(
    ctx: &McpContext,
    project_id: &str,
    removed_shots: &[DirectorShot],
    remaining_proj: &DirectorProject,
) {
    let remaining_refs = collect_project_rel_paths(remaining_proj);
    let slice_prefix = format!("projects/{project_id}/takes/src_");
    for shot in removed_shots {
        for take in &shot.takes {
            let rel = take.rel_path.trim().replace('\\', "/");
            if !rel.is_empty() && !remaining_refs.contains(&rel) {
                store::remove_project_rel_file(&ctx.paths, project_id, &rel);
            }
            if let Some(th) = take.thumb_rel_path.as_deref() {
                let norm = th.trim().replace('\\', "/");
                if !norm.is_empty() && !remaining_refs.contains(&norm) {
                    store::remove_project_rel_file(&ctx.paths, project_id, &norm);
                }
            }
            if let Some(src) = take.source_rel_path.as_deref() {
                let norm = src.trim().replace('\\', "/");
                if norm.starts_with(&slice_prefix) && !remaining_refs.contains(&norm) {
                    store::remove_project_rel_file(&ctx.paths, project_id, &norm);
                }
            }
        }
    }
}

pub(super) async fn tool_director_list_projects(ctx: &McpContext) -> AppResult<McpToolOutput> {
    let items = store::list_projects(&ctx.paths)?;
    Ok(McpToolOutput::json(json!({
        "count": items.len(),
        "projects": items,
    })))
}

pub(super) async fn tool_director_get_project(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let project_id = req_str(args, "projectId")?;
    let compact = args.get("compact").and_then(|v| v.as_bool()).unwrap_or(false);
    let proj = store::get_project(&ctx.paths, &project_id)?;
    Ok(McpToolOutput::json(summarize_project_for_agent(
        &ctx.paths, &proj, compact, false,
    )))
}

pub(super) async fn tool_director_create_project(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let title = opt_str(args, "title");
    let template = opt_str(args, "template");
    let aspect = opt_str(args, "aspectRatio");
    let mut proj = store::create_project(
        &ctx.paths,
        title,
        template.as_deref(),
        aspect.as_deref(),
    )?;

    if let Some(cp) = args.get("commonPrompt").and_then(|v| v.as_str()) {
        proj.shared.common_prompt =
            normalize_prompt_alias_mentions(cp.trim(), &proj.shared, None);
    }
    if let Some(arr) = args.get("shots").and_then(|v| v.as_array()) {
        if !arr.is_empty() {
            let mut next_shots = Vec::with_capacity(arr.len());
            for (i, item) in arr.iter().enumerate() {
                let mut s = store::make_default_shot(i + 1, "r2v", "");
                apply_shot_patch(&mut s, item, &proj.shared);
                next_shots.push(s);
            }
            proj.shots = next_shots;
        }
    }

    let saved = store::save_project(&ctx.paths, proj)?;
    ctx.emit_projects_changed(Some(&saved.id));
    Ok(McpToolOutput::json(summarize_project_for_agent(
        &ctx.paths, &saved, false, true,
    )))
}

pub(super) async fn tool_director_update_project(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let project_id = req_str(args, "projectId")?;
    let mut proj = store::get_project(&ctx.paths, &project_id)?;

    if let Some(t) = opt_str(args, "title") {
        proj.title = t;
    }
    if let Some(d) = args.get("description").and_then(|v| v.as_str()) {
        proj.description = d.trim().to_string();
    }
    if let Some(cp) = args.get("commonPrompt").and_then(|v| v.as_str()) {
        proj.shared.common_prompt =
            normalize_prompt_alias_mentions(cp.trim(), &proj.shared, None);
    }
    if let Some(ce) = args.get("commonEnabled").and_then(|v| v.as_bool()) {
        proj.shared.common_enabled = ce;
    }
    if let Some(vtm) = args.get("videoTrackMuted").and_then(|v| v.as_bool()) {
        proj.video_track_muted = vtm;
    }
    if let Some(vtv) = args.get("videoTrackVolume").and_then(|v| v.as_f64()) {
        proj.video_track_volume = vtv.clamp(0.0, 2.0);
    }
    if let Some(rse) = args.get("runSelectEnabled").and_then(|v| v.as_bool()) {
        proj.run_select_enabled = rse;
    }

    if let Some(canvas) = args.get("canvas").and_then(|v| v.as_object()) {
        if let Some(ar) = canvas.get("aspectRatio").and_then(|v| v.as_str()) {
            proj.canvas.aspect_ratio = ar.trim().to_string();
        }
        if let Some(mp) = canvas.get("megapixels").and_then(|v| v.as_f64()) {
            proj.canvas.megapixels = mp.clamp(0.2, 2.5);
        }
        if let Some(cw) = canvas.get("customWidth").and_then(|v| v.as_u64()) {
            proj.canvas.custom_width = (cw as u32).clamp(256, 4096);
        }
        if let Some(ch) = canvas.get("customHeight").and_then(|v| v.as_u64()) {
            proj.canvas.custom_height = (ch as u32).clamp(256, 4096);
        }
        if let Some(fps) = canvas.get("fps").and_then(|v| v.as_u64()) {
            proj.canvas.fps = (fps as u32).clamp(12, 60);
        }
        if let Some(am) = canvas.get("audioMode").and_then(|v| v.as_str()) {
            if matches!(am, "generate" | "mute" | "source") {
                proj.canvas.audio_mode = am.to_string();
            }
        }
    }

    if let Some(pipe) = args.get("pipeline").and_then(|v| v.as_object()) {
        if let Some(preset) = pipe.get("preset").and_then(|v| v.as_str()) {
            if matches!(
                preset,
                "turbo_draft" | "standard" | "spectral_fast" | "master_vsr" | "custom"
            ) {
                proj.pipeline.preset = preset.to_string();
                // 按预设自动展开校准后的推荐采样参数，后续字段仍可显式覆盖
                match preset {
                    "turbo_draft" => {
                        proj.pipeline.steps = 6;
                        proj.pipeline.cfg = 1.0;
                        proj.pipeline.sampler = "lcm".to_string();
                        proj.pipeline.use_turbo_lora = true;
                        proj.pipeline.turbo_strength = 1.0;
                        proj.pipeline.spectral_mode = "off".to_string();
                        proj.pipeline.step_cache = "off".to_string();
                        proj.pipeline.upscaler = "none".to_string();
                        proj.pipeline.latent_upscaler = "none".to_string();
                    }
                    "spectral_fast" => {
                        proj.pipeline.steps = 20;
                        proj.pipeline.cfg = 1.0;
                        proj.pipeline.sampler = "res_multistep".to_string();
                        proj.pipeline.use_turbo_lora = false;
                        proj.pipeline.turbo_strength = 0.0;
                        proj.pipeline.spectral_mode = "off".to_string();
                        proj.pipeline.step_cache = "liteca".to_string();
                        proj.pipeline.upscaler = "none".to_string();
                        proj.pipeline.latent_upscaler = "none".to_string();
                    }
                    "standard" => {
                        proj.pipeline.steps = 22;
                        proj.pipeline.cfg = 3.5;
                        proj.pipeline.sampler = "euler".to_string();
                        proj.pipeline.use_turbo_lora = false;
                        proj.pipeline.turbo_strength = 0.0;
                        proj.pipeline.spectral_mode = "off".to_string();
                        proj.pipeline.step_cache = "off".to_string();
                        proj.pipeline.upscaler = "none".to_string();
                        proj.pipeline.latent_upscaler = "none".to_string();
                    }
                    "master_vsr" => {
                        proj.pipeline.steps = 20;
                        proj.pipeline.cfg = 3.0;
                        proj.pipeline.sampler = "euler".to_string();
                        proj.pipeline.use_turbo_lora = false;
                        proj.pipeline.turbo_strength = 0.0;
                        proj.pipeline.spectral_mode = "off".to_string();
                        proj.pipeline.step_cache = "off".to_string();
                        proj.pipeline.upscaler = "relayvsr".to_string();
                        proj.pipeline.latent_upscaler = "none".to_string();
                    }
                    _ => {}
                }
            }
        }
        if let Some(steps) = pipe.get("steps").and_then(|v| v.as_u64()) {
            proj.pipeline.steps = (steps as u32).clamp(1, 60);
        }
        if let Some(cfg) = pipe.get("cfg").and_then(|v| v.as_f64()) {
            proj.pipeline.cfg = cfg.clamp(1.0, 12.0);
        }
        if let Some(neg) = pipe.get("negativePrompt").and_then(|v| v.as_str()) {
            proj.pipeline.negative_prompt = neg.to_string();
        }
        if let Some(sampler) = pipe.get("sampler").and_then(|v| v.as_str()) {
            proj.pipeline.sampler = sampler.to_string();
        }
        if let Some(seed) = pipe.get("seed").and_then(|v| v.as_i64()) {
            proj.pipeline.seed = seed;
        }
        if let Some(ars) = pipe.get("autoRandomSeed").and_then(|v| v.as_bool()) {
            proj.pipeline.auto_random_seed = ars;
        }
        if let Some(utl) = pipe.get("useTurboLora").and_then(|v| v.as_bool()) {
            proj.pipeline.use_turbo_lora = utl;
        }
        if let Some(ts) = pipe.get("turboStrength").and_then(|v| v.as_f64()) {
            proj.pipeline.turbo_strength = ts.clamp(0.1, 2.0);
        }
        if let Some(te) = pipe.get("turboEngine").and_then(|v| v.as_str()) {
            if matches!(te, "auto" | "anyflow2" | "pih3_4step" | "pih3_2step" | "fasth3") {
                proj.pipeline.turbo_engine = te.to_string();
            }
        }
        if let Some(sm) = pipe.get("spectralMode").and_then(|v| v.as_str()) {
            if matches!(sm, "off" | "on" | "speed") {
                proj.pipeline.spectral_mode = sm.to_string();
            }
        }
        if let Some(sc) = pipe.get("stepCache").and_then(|v| v.as_str()) {
            if matches!(sc, "off" | "liteca" | "tea") {
                proj.pipeline.step_cache = sc.to_string();
            }
        }
        if let Some(up) = pipe.get("upscaler").and_then(|v| v.as_str()) {
            if matches!(up, "none" | "relayvsr" | "relayvsr-x4" | "seedvr2" | "seedvr2-7b") {
                proj.pipeline.upscaler = up.to_string();
            }
        }
        if let Some(lu) = pipe.get("latentUpscaler").and_then(|v| v.as_str()) {
            if matches!(lu, "none" | "h3_3d") {
                proj.pipeline.latent_upscaler = lu.to_string();
            }
        }
        if let Some(co) = pipe.get("codecOpsd").and_then(|v| v.as_bool()) {
            proj.pipeline.codec_opsd = co;
        }
        if let Some(wf) = pipe.get("windowFrames").and_then(|v| v.as_u64()) {
            proj.pipeline.window_frames = (wf as u32).min(362);
        }
        if let Some(wo) = pipe.get("windowOverlap").and_then(|v| v.as_u64()) {
            proj.pipeline.window_overlap = (wo as u32).min(120);
        }
        if let Some(v) = pipe.get("fl2vaModel") {
            proj.pipeline.fl2va_model = v
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
        }
        if let Some(v) = pipe.get("ref2vaModel") {
            proj.pipeline.ref2va_model = v
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
        }
        if let Some(v) = pipe.get("fl2vaTurboLora") {
            proj.pipeline.fl2va_turbo_lora = v
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
        }
        if let Some(v) = pipe.get("ref2vaTurboLora") {
            proj.pipeline.ref2va_turbo_lora = v
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
        }
    }

    let saved = store::save_project(&ctx.paths, proj)?;
    ctx.emit_projects_changed(Some(&saved.id));
    Ok(McpToolOutput::json(summarize_project_for_agent(
        &ctx.paths, &saved, false, true,
    )))
}

pub(super) async fn tool_director_delete_project(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let project_id = req_str(args, "projectId")?;
    store::delete_project(&ctx.paths, &project_id)?;
    ctx.emit_projects_changed(None);
    Ok(McpToolOutput::json(json!({ "ok": true, "deletedProjectId": project_id })))
}

pub(super) async fn tool_director_manage_assets(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let project_id = req_str(args, "projectId")?;
    let action = req_str(args, "action")?;
    let kind = opt_str(args, "kind").unwrap_or_else(|| "image".to_string());
    if !matches!(kind.as_str(), "image" | "video" | "audio") {
        return Err(AppError::msg("kind 必须为 image / video / audio"));
    }

    let mut proj = store::get_project(&ctx.paths, &project_id)?;

    match action.as_str() {
        "add" => {
            let default_ext = match kind.as_str() {
                "video" => "mp4",
                "audio" => "wav",
                _ => "png",
            };
            let (rel_path, orig_name) = if let Some(url) = opt_str(args, "mediaUrl")
                .or_else(|| opt_str(args, "localPath").filter(|s| is_http_url(s)))
            {
                let downloaded =
                    download_remote_media_to_uploads(&ctx.paths, &url, default_ext).await?;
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
                res?
            } else if let Some(rp) = opt_str(args, "relPath") {
                let abs = ctx.paths.resolve_safe_rel_path_in(
                    &rp,
                    &["projects/", "outputs/", "data/uploads/"],
                )?;
                if !abs.is_file() {
                    return Err(AppError::msg(format!("文件不存在: {rp}")));
                }
                let norm = rp.trim().replace('\\', "/");
                let prefix = format!("projects/{project_id}/");
                if norm.starts_with(&prefix) {
                    let name = abs
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("asset")
                        .to_string();
                    (norm, name)
                } else {
                    store::import_file_into_project(&ctx.paths, &project_id, &abs, "assets")?
                }
            } else {
                return Err(AppError::msg("add 需要传入 localPath、mediaUrl 或 relPath"));
            };

            let list = match kind.as_str() {
                "video" => &mut proj.shared.videos,
                "audio" => &mut proj.shared.audios,
                _ => &mut proj.shared.images,
            };
            let slot_idx = next_slot_index(list);
            let default_alias = match kind.as_str() {
                "video" => format!("参考视频{}", slot_idx + 1),
                "audio" => format!("参考音色{}", slot_idx + 1),
                _ => format!("角色{}", slot_idx + 1),
            };
            let alias = opt_str(args, "alias").unwrap_or(default_alias);
            let mut thumb_rel_path: Option<String> = None;
            if let Ok(abs) = ctx.paths.resolve_safe_rel_path(&rel_path) {
                if let Ok(proj_dir) = store::project_dir(&ctx.paths, &project_id) {
                    let _ = std::fs::create_dir_all(proj_dir.join("thumbs"));
                    let stem = abs.file_stem().and_then(|s| s.to_str()).unwrap_or("asset");
                    let thumb_abs = proj_dir.join("thumbs").join(format!("{stem}.jpg"));
                    let thumb_ok = if kind == "video" {
                        ffmpeg::generate_thumbnail(&ctx.paths, &abs, &thumb_abs)
                            .await
                            .is_ok()
                    } else if kind == "image" {
                        ffmpeg::generate_image_thumbnail(&ctx.paths, &abs, &thumb_abs)
                            .await
                            .is_ok()
                    } else {
                        false
                    };
                    if thumb_ok {
                        thumb_rel_path = ctx.paths.to_rel_path(&thumb_abs);
                    }
                }
            }
            let asset = DirectorAsset {
                id: format!("asset_{}", &Uuid::new_v4().simple().to_string()[..8]),
                kind: kind.clone(),
                slot_index: slot_idx,
                alias: alias.clone(),
                rel_path: rel_path.clone(),
                original_name: Some(orig_name),
                thumb_rel_path: thumb_rel_path.clone(),
            };
            let mention_tag = format_mention_tag(&kind, slot_idx);
            let asset_id = asset.id.clone();
            list.push(asset);

            let saved = store::save_project(&ctx.paths, proj)?;
            ctx.emit_projects_changed(Some(&saved.id));
            Ok(McpToolOutput::json(json!({
                "ok": true,
                "asset": {
                    "id": asset_id,
                    "kind": kind,
                    "slotIndex": slot_idx,
                    "alias": alias,
                    "mentionTag": mention_tag,
                    "aliasTag": format!("@{alias}"),
                    "relPath": rel_path,
                    "thumbRelPath": thumb_rel_path,
                }
            })))
        }
        "rename" => {
            let new_alias = req_str(args, "newAlias")?;
            let asset_id = opt_str(args, "assetId");
            let old_alias = opt_str(args, "alias");
            let list = match kind.as_str() {
                "video" => &mut proj.shared.videos,
                "audio" => &mut proj.shared.audios,
                _ => &mut proj.shared.images,
            };
            let target = list
                .iter_mut()
                .find(|a| {
                    asset_id.as_deref() == Some(a.id.as_str())
                        || old_alias.as_deref() == Some(a.alias.as_str())
                })
                .ok_or_else(|| AppError::msg("未找到目标资产"))?;
            target.alias = new_alias.clone();
            let slot_idx = target.slot_index;
            let saved = store::save_project(&ctx.paths, proj)?;
            ctx.emit_projects_changed(Some(&saved.id));
            Ok(McpToolOutput::json(json!({
                "ok": true,
                "alias": new_alias,
                "mentionTag": format_mention_tag(&kind, slot_idx)
            })))
        }
        "remove" => {
            let asset_id = opt_str(args, "assetId");
            let old_alias = opt_str(args, "alias");
            let list = match kind.as_str() {
                "video" => &mut proj.shared.videos,
                "audio" => &mut proj.shared.audios,
                _ => &mut proj.shared.images,
            };
            let pos = list
                .iter()
                .position(|a| {
                    asset_id.as_deref() == Some(a.id.as_str())
                        || old_alias.as_deref() == Some(a.alias.as_str())
                })
                .ok_or_else(|| AppError::msg("未找到目标资产"))?;
            let removed = list.remove(pos);
            let remaining_refs = collect_project_rel_paths(&proj);
            let rel_norm = removed.rel_path.trim().replace('\\', "/");
            if !rel_norm.is_empty() && !remaining_refs.contains(&rel_norm) {
                store::remove_project_rel_file(&ctx.paths, &project_id, &rel_norm);
            }
            if let Some(th) = removed.thumb_rel_path.as_deref() {
                let th_norm = th.trim().replace('\\', "/");
                if !th_norm.is_empty() && !remaining_refs.contains(&th_norm) {
                    store::remove_project_rel_file(&ctx.paths, &project_id, &th_norm);
                }
            }
            let saved = store::save_project(&ctx.paths, proj)?;
            ctx.emit_projects_changed(Some(&saved.id));
            Ok(McpToolOutput::json(json!({
                "ok": true,
                "removedAssetId": removed.id,
                "removedAlias": removed.alias
            })))
        }
        "set_source_video" => {
            let (rel_path, orig_name) = if let Some(url) = opt_str(args, "mediaUrl")
                .or_else(|| opt_str(args, "localPath").filter(|s| is_http_url(s)))
            {
                let downloaded =
                    download_remote_media_to_uploads(&ctx.paths, &url, "mp4").await?;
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
                res?
            } else if let Some(rp) = opt_str(args, "relPath") {
                let abs = ctx.paths.resolve_safe_rel_path_in(
                    &rp,
                    &["projects/", "outputs/", "data/uploads/"],
                )?;
                if !abs.is_file() {
                    return Err(AppError::msg(format!("源视频文件不存在: {rp}")));
                }
                let norm = rp.trim().replace('\\', "/");
                let prefix = format!("projects/{project_id}/");
                if norm.starts_with(&prefix) {
                    let name = abs
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("source.mp4")
                        .to_string();
                    (norm, name)
                } else {
                    store::import_file_into_project(&ctx.paths, &project_id, &abs, "assets")?
                }
            } else {
                return Err(AppError::msg(
                    "set_source_video 需要传入 localPath、mediaUrl 或 relPath",
                ));
            };

            let abs = ctx.paths.resolve_safe_rel_path(&rel_path)?;
            let probed = ffmpeg::probe_video(&ctx.paths, &abs).await.ok();
            let clip = DirectorSourceClip {
                id: format!("clip_{}", &Uuid::new_v4().simple().to_string()[..10]),
                rel_path: rel_path.clone(),
                original_name: Some(orig_name),
                width: probed.as_ref().map(|p| p.width).unwrap_or(0),
                height: probed.as_ref().map(|p| p.height).unwrap_or(0),
                fps: probed.as_ref().map(|p| p.fps).unwrap_or(24.0),
                duration_sec: probed.as_ref().map(|p| p.duration_sec).unwrap_or(5.0),
                frame_count: probed.as_ref().map(|p| p.frame_count).unwrap_or(120),
                has_audio: probed.as_ref().map(|p| p.has_audio).unwrap_or(false),
            };
            proj.source_timeline.clips = vec![clip.clone()];
            let saved = store::save_project(&ctx.paths, proj)?;
            ctx.emit_projects_changed(Some(&saved.id));
            Ok(McpToolOutput::json(json!({
                "ok": true,
                "sourceClip": clip,
            })))
        }
        "clear_source_video" => {
            proj.source_timeline.clips.clear();
            let saved = store::save_project(&ctx.paths, proj)?;
            ctx.emit_projects_changed(Some(&saved.id));
            Ok(McpToolOutput::json(json!({
                "ok": true,
                "sourceTimeline": saved.source_timeline,
            })))
        }
        other => Err(AppError::msg(format!("不支持的 action: {other}"))),
    }
}

pub(super) async fn tool_director_arrange_shots(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let project_id = req_str(args, "projectId")?;
    let action = req_str(args, "action")?;
    let compact = args.get("compact").and_then(|v| v.as_bool()).unwrap_or(true);
    let mut proj = store::get_project(&ctx.paths, &project_id)?;
    let shared_snapshot = proj.shared.clone();

    match action.as_str() {
        "add" => {
            let patch = args.get("shot").unwrap_or(&Value::Null);
            let mut s = store::make_default_shot(proj.shots.len() + 1, "r2v", "");
            apply_shot_patch(&mut s, patch, &shared_snapshot);
            if let Some(ins) = args.get("insertIndex").and_then(|v| v.as_u64()) {
                let pos = (ins as usize).min(proj.shots.len());
                proj.shots.insert(pos, s);
            } else {
                proj.shots.push(s);
            }
        }
        "update" => {
            let patch = args
                .get("shot")
                .ok_or_else(|| AppError::msg("update 缺少 shot 对象"))?;
            let idx = locate_shot_index(&proj, args)?;
            apply_shot_patch(&mut proj.shots[idx], patch, &shared_snapshot);
        }
        "batch_update" => {
            let arr = args
                .get("updates")
                .and_then(|v| v.as_array())
                .ok_or_else(|| AppError::msg("batch_update 缺少 updates 数组"))?;
            for item in arr {
                let idx = locate_shot_index(&proj, item)?;
                let patch = item.get("shot").unwrap_or(item);
                apply_shot_patch(&mut proj.shots[idx], patch, &shared_snapshot);
            }
        }
        "remove" => {
            if proj.shots.len() <= 1 {
                return Err(AppError::msg("至少需保留 1 个分镜"));
            }
            let idx = locate_shot_index(&proj, args)?;
            let removed = proj.shots.remove(idx);
            cleanup_unreferenced_shot_files(ctx, &project_id, &[removed], &proj);
        }
        "reorder" => {
            let ids = args
                .get("orderShotIds")
                .and_then(|v| v.as_array())
                .ok_or_else(|| AppError::msg("reorder 缺少 orderShotIds 数组"))?;
            let mut remaining = std::mem::take(&mut proj.shots);
            let mut reordered = Vec::with_capacity(remaining.len());
            for v in ids {
                if let Some(id) = v.as_str() {
                    if let Some(pos) = remaining.iter().position(|s| s.id == id) {
                        reordered.push(remaining.remove(pos));
                    }
                }
            }
            // 未在 orderShotIds 中列出的分镜严格保留原有时间轴相对顺序
            reordered.extend(remaining);
            proj.shots = reordered;
        }
        "replace_all" => {
            let arr = args
                .get("shots")
                .and_then(|v| v.as_array())
                .ok_or_else(|| AppError::msg("replace_all 缺少 shots 数组"))?;
            if arr.is_empty() {
                return Err(AppError::msg("shots 数组不能为空"));
            }
            let mut next_shots = Vec::with_capacity(arr.len());
            for (i, item) in arr.iter().enumerate() {
                let mut s = store::make_default_shot(i + 1, "r2v", "");
                apply_shot_patch(&mut s, item, &shared_snapshot);
                next_shots.push(s);
            }
            let old_shots = std::mem::replace(&mut proj.shots, next_shots);
            cleanup_unreferenced_shot_files(ctx, &project_id, &old_shots, &proj);
        }
        other => return Err(AppError::msg(format!("不支持的 action: {other}"))),
    }

    let saved = store::save_project(&ctx.paths, proj)?;
    ctx.emit_projects_changed(Some(&saved.id));
    Ok(McpToolOutput::json(summarize_project_for_agent(
        &ctx.paths, &saved, compact, true,
    )))
}

pub(super) fn locate_shot_index(proj: &DirectorProject, args: &Value) -> AppResult<usize> {
    if let Some(sid) = opt_str(args, "shotId") {
        return proj
            .shots
            .iter()
            .position(|s| s.id == sid)
            .ok_or_else(|| AppError::msg(format!("找不到分镜: {sid}")));
    }
    if let Some(idx) = args.get("shotIndex").and_then(|v| v.as_u64()) {
        let i = idx as usize;
        if i < proj.shots.len() {
            return Ok(i);
        }
        return Err(AppError::msg(format!("shotIndex 越界: {i}")));
    }
    Err(AppError::msg("请传入 shotId 或 shotIndex"))
}


pub(super) async fn tool_director_duplicate_project(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let project_id = req_str(args, "projectId")?;
    let cloned = store::duplicate_project(&ctx.paths, &project_id)?;
    ctx.emit_projects_changed(Some(&cloned.id));
    Ok(McpToolOutput::json(summarize_project_for_agent(
        &ctx.paths, &cloned, false, false,
    )))
}

pub(super) async fn tool_director_export_pack(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let project_id = req_str(args, "projectId")?;
    let proj = store::get_project(&ctx.paths, &project_id)?;
    let dest = match opt_str(args, "outZipPath") {
        Some(p) => ctx.paths.resolve_server_output_path(&p)?,
        None => {
            let safe_title: String = proj
                .title
                .chars()
                .map(|c| {
                    if c.is_alphanumeric() || c == '_' || c == '-' {
                        c
                    } else {
                        '_'
                    }
                })
                .take(30)
                .collect();
            let ts = chrono::Local::now().format("%Y%m%d_%H%M%S");
            ctx.paths.outputs_dir.join(format!(
                "{}_{}.mmxpack.zip",
                if safe_title.is_empty() {
                    "project"
                } else {
                    &safe_title
                },
                ts
            ))
        }
    };
    store::export_project_pack(&ctx.paths, &project_id, &dest)?;
    let bytes = std::fs::metadata(&dest).ok().map(|m| m.len());
    Ok(McpToolOutput::json(json!({
        "ok": true,
        "projectId": project_id,
        "zipPath": dest.to_string_lossy().to_string(),
        "relPath": ctx.paths.to_rel_path(&dest),
        "fileSizeBytes": bytes,
    })))
}

pub(super) async fn tool_director_import_pack(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let (zip_abs, should_cleanup) = if let Some(url) = opt_str(args, "mediaUrl")
        .or_else(|| opt_str(args, "zipPath").filter(|s| is_http_url(s)))
    {
        let downloaded = download_remote_media_to_uploads(&ctx.paths, &url, "zip").await?;
        (downloaded, true)
    } else if let Some(zp) = opt_str(args, "zipPath") {
        (ctx.paths.resolve_server_input_path(&zp)?, true)
    } else if let Some(rp) = opt_str(args, "relPath") {
        (
            ctx.paths
                .resolve_safe_rel_path_in(&rp, &["projects/", "outputs/", "data/uploads/"])?,
            false,
        )
    } else {
        return Err(AppError::msg(
            "导入工程包需要传入 zipPath、relPath 或 mediaUrl",
        ));
    };
    let imported = store::import_project_pack(&ctx.paths, &zip_abs);
    if should_cleanup {
        ctx.paths.cleanup_uploaded_temp_file(&zip_abs);
    }
    let proj = imported?;
    ctx.emit_projects_changed(Some(&proj.id));
    Ok(McpToolOutput::json(summarize_project_for_agent(
        &ctx.paths, &proj, false, true,
    )))
}

