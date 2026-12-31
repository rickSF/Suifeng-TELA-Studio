//! MCP 视觉审片（抽帧/网格预览）、全局资产检索、截帧、音频提取与场景切镜工具

use std::path::Path;

use base64::Engine as _;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::mcp::tools::helpers::{opt_str, req_str};
use crate::mcp::tools::{McpContext, McpToolOutput};
use crate::media::ffmpeg;
use crate::process::silent_tokio_cmd;
use crate::project::store;

pub(super) async fn tool_inspect_media(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let rel = req_str(args, "relPath")?;
    let abs = ctx.paths.resolve_safe_rel_path_in(
        &rel,
        &[
            "projects/",
            "outputs/",
            "data/live_preview/",
            "data/uploads/",
            "models/refmods/",
        ],
    )?;
    if !abs.is_file() {
        return Err(AppError::msg(format!("媒体文件不存在: {rel}")));
    }

    let max_side = args
        .get("maxSide")
        .and_then(|v| v.as_u64())
        .unwrap_or(960)
        .clamp(256, 1280) as u32;
    let ext = abs
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let is_video = matches!(ext.as_str(), "mp4" | "webm" | "mov" | "mkv" | "avi");
    let is_image = matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "bmp");
    if !is_video && !is_image {
        return Err(AppError::msg(format!("暂不支持视觉查看该文件类型: .{ext}")));
    }

    let probed = ffmpeg::probe_video(&ctx.paths, &abs).await.ok();
    let uid = &Uuid::new_v4().simple().to_string()[..10];
    let tmp_jpg = ctx.paths.cache_dir.join(format!("mcp_inspect_{uid}.jpg"));

    let mut sampled_timestamps: Vec<f64> = Vec::new();
    let ok_render = if is_image {
        let vf = format!(
            "scale='min({max_side},iw)':'min({max_side},ih)':force_original_aspect_ratio=decrease"
        );
        run_ffmpeg_quick(
            &ctx.paths.ffmpeg_bin,
            &["-y", "-v", "error", "-i"],
            &abs,
            &["-frames:v", "1", "-vf", &vf, "-q:v", "4"],
            &tmp_jpg,
        )
        .await
    } else if let Some(t) = args.get("timeSec").and_then(|v| v.as_f64()) {
        let dur = probed.as_ref().map(|p| p.duration_sec).unwrap_or(5.0).max(0.1);
        let ts = t.clamp(0.0, (dur - 0.05).max(0.0));
        sampled_timestamps.push((ts * 100.0).round() / 100.0);
        let vf = format!(
            "scale='min({max_side},iw)':'min({max_side},ih)':force_original_aspect_ratio=decrease"
        );
        run_ffmpeg_quick(
            &ctx.paths.ffmpeg_bin,
            &["-y", "-v", "error", "-ss", &format!("{ts:.3}"), "-i"],
            &abs,
            &["-frames:v", "1", "-vf", &vf, "-q:v", "4"],
            &tmp_jpg,
        )
        .await
    } else {
        let n = args
            .get("gridFrames")
            .and_then(|v| v.as_u64())
            .unwrap_or(4)
            .clamp(1, 4) as usize;
        let dur = probed.as_ref().map(|p| p.duration_sec).unwrap_or(5.0).max(0.2);
        let tile = match n {
            1 => "1x1",
            2 => "2x1",
            _ => "2x2",
        };
        let cell_w = if n == 1 { max_side } else { (max_side / 2).max(240) };
        let fps_rate = (n as f64 / dur).max(0.05);
        for i in 0..n {
            let ts = dur * (i as f64 + 0.5) / n as f64;
            sampled_timestamps.push((ts * 100.0).round() / 100.0);
        }
        let vf = format!(
            "fps={fps_rate:.4},scale={cell_w}:-2:force_original_aspect_ratio=decrease,tile={tile}:padding=6:margin=6:color=0x181a20"
        );
        let rendered = run_ffmpeg_quick(
            &ctx.paths.ffmpeg_bin,
            &["-y", "-v", "error", "-i"],
            &abs,
            &["-frames:v", "1", "-vf", &vf, "-q:v", "4"],
            &tmp_jpg,
        )
        .await;
        if rendered {
            true
        } else {
            // 极短视频兜底取首帧
            run_ffmpeg_quick(
                &ctx.paths.ffmpeg_bin,
                &["-y", "-v", "error", "-i"],
                &abs,
                &["-frames:v", "1", "-vf", &format!("scale='min({max_side},iw)':-2"), "-q:v", "4"],
                &tmp_jpg,
            )
            .await
        }
    };

    let mut images = Vec::new();
    let mut preview_bytes = 0usize;
    if ok_render && tmp_jpg.is_file() {
        if let Ok(bytes) = tokio::fs::read(&tmp_jpg).await {
            preview_bytes = bytes.len();
            let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            images.push(("image/jpeg".to_string(), b64));
        }
        let _ = tokio::fs::remove_file(&tmp_jpg).await;
    }

    Ok(McpToolOutput {
        data: json!({
            "relPath": rel,
            "kind": if is_video { "video" } else { "image" },
            "probed": probed,
            "sampledTimestampsSec": sampled_timestamps,
            "previewBytes": preview_bytes,
            "hasPreviewImage": !images.is_empty(),
        }),
        images,
    })
}

async fn run_ffmpeg_quick(
    ffmpeg_bin: &Path,
    pre_args: &[&str],
    input: &Path,
    post_args: &[&str],
    output: &Path,
) -> bool {
    if !ffmpeg_bin.exists() {
        return false;
    }
    let mut cmd = silent_tokio_cmd(ffmpeg_bin);
    cmd.args(pre_args).arg(input).args(post_args).arg(output);
    matches!(cmd.output().await, Ok(o) if o.status.success() && output.is_file())
}

pub(super) async fn tool_capture_video_frame(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let project_id = req_str(args, "projectId")?;
    let video_rel = req_str(args, "videoRelPath")?;
    let vid_abs = ctx
        .paths
        .resolve_safe_rel_path_in(&video_rel, &["projects/", "outputs/", "data/uploads/"])?;
    let position = opt_str(args, "position").unwrap_or_else(|| "time".to_string());
    let time_sec = match position.as_str() {
        "first" => 0.05,
        "last" => {
            let info = ffmpeg::probe_video(&ctx.paths, &vid_abs).await.ok();
            info.map(|i| (i.duration_sec - 0.08).max(0.0)).unwrap_or(0.0)
        }
        _ => args.get("timeSec").and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0),
    };

    let proj_dir = store::ensure_project_exists(&ctx.paths, &project_id)?;
    let uid = &Uuid::new_v4().simple().to_string()[..10];
    let out_png = proj_dir.join("assets").join(format!("frame_{uid}.png"));
    ffmpeg::capture_frame(&ctx.paths, &vid_abs, time_sec, &out_png).await?;
    let rel_path = ctx
        .paths
        .to_rel_path(&out_png)
        .ok_or_else(|| AppError::msg("无法计算截帧相对路径"))?;

    Ok(McpToolOutput::json(json!({
        "relPath": rel_path,
        "timeSec": time_sec,
    })))
}

pub(super) async fn tool_extract_audio(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let project_id = req_str(args, "projectId")?;
    let video_rel = req_str(args, "videoRelPath")?;
    let vid_abs = ctx
        .paths
        .resolve_safe_rel_path_in(&video_rel, &["projects/", "outputs/", "data/uploads/"])?;
    let proj_dir = store::ensure_project_exists(&ctx.paths, &project_id)?;
    let uid = &Uuid::new_v4().simple().to_string()[..10];
    let out_wav = proj_dir.join("assets").join(format!("audio_{uid}.wav"));
    ffmpeg::extract_audio(&ctx.paths, &vid_abs, &out_wav).await?;
    let probed = ffmpeg::probe_video(&ctx.paths, &out_wav).await.ok();
    let rel_path = ctx
        .paths
        .to_rel_path(&out_wav)
        .ok_or_else(|| AppError::msg("无法计算音轨相对路径"))?;

    Ok(McpToolOutput::json(json!({
        "relPath": rel_path,
        "durationSec": probed.as_ref().map(|p| p.duration_sec),
    })))
}


pub(super) async fn tool_list_assets(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let media_filter = opt_str(args, "mediaType").unwrap_or_else(|| "all".to_string());
    let source_filter = opt_str(args, "source").unwrap_or_else(|| "all".to_string());
    let search_low = opt_str(args, "search").map(|s| s.to_ascii_lowercase());
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(40)
        .clamp(1, 200) as usize;

    let all_assets = crate::commands::collect_history_assets(&ctx.paths, 500);
    let mut items: Vec<Value> = Vec::new();
    for a in all_assets {
        if media_filter != "all" && media_filter != a.media_type {
            continue;
        }
        let is_upload = a.source_label == "历史上传"
            || a.source_label == "剧组图片"
            || a.source_label == "剧组视频"
            || a.source_label == "剧组音频";
        if source_filter == "uploads" && !is_upload {
            continue;
        }
        if source_filter == "generated" && is_upload {
            continue;
        }
        if let Some(kw) = &search_low {
            let hay = format!(
                "{} {} {} {}",
                a.filename,
                a.source_label,
                a.subtitle.as_deref().unwrap_or(""),
                a.rel_path
            )
            .to_ascii_lowercase();
            if !hay.contains(kw) {
                continue;
            }
        }
        items.push(json!({
            "mediaType": a.media_type,
            "relPath": a.rel_path,
            "thumbRelPath": a.thumb_rel_path,
            "filename": a.filename,
            "sourceLabel": a.source_label,
            "subtitle": a.subtitle,
            "createdAt": a.created_at,
        }));
    }

    let total = items.len();
    items.truncate(limit);
    Ok(McpToolOutput::json(json!({
        "total": total,
        "count": items.len(),
        "items": items,
    })))
}

pub(super) async fn tool_detect_video_scenes(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let rel = req_str(args, "videoRelPath")?;
    let threshold = args
        .get("threshold")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.32)
        .clamp(0.05, 0.9);
    let min_scene_sec = args
        .get("minSceneSec")
        .and_then(|v| v.as_f64())
        .unwrap_or(1.5)
        .clamp(0.3, 30.0);
    let abs = ctx
        .paths
        .resolve_safe_rel_path_in(&rel, &["projects/", "outputs/", "data/uploads/"])?;
    if !abs.is_file() {
        return Err(AppError::msg("目标视频文件不存在"));
    }
    let res = ffmpeg::detect_scenes(&ctx.paths, &abs, threshold, min_scene_sec).await?;
    Ok(McpToolOutput::json(serde_json::to_value(res)?))
}

