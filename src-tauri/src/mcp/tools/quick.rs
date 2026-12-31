//! MCP 快速创作（视频/图像/二次采样/超清/转正式项目）与全客户端生成历史查询工具

use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::history::{self, GenerationHistoryQuery};
use crate::mcp::tools::diagnostics::summarize_project_for_agent;
use crate::mcp::tools::helpers::{
    opt_str, req_str, resolve_quick_mcp_input, resolve_quick_mcp_input_list,
};
use crate::mcp::tools::{McpContext, McpToolOutput};
use crate::quick_lab::{self, QuickImageRequest, QuickVideoRequest};

pub(super) async fn tool_quick_run_video(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let app = ctx
        .app
        .as_ref()
        .ok_or_else(|| AppError::msg("当前上下文不支持执行视频渲染"))?;
    let media_server = ctx
        .media_server
        .as_ref()
        .ok_or_else(|| AppError::msg("本地媒体服务未就绪"))?;

    let raw_ref_images: Vec<String> = args
        .get("refImagePaths")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let raw_ref_videos: Vec<String> = args
        .get("refVideoPaths")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let raw_ref_audios: Vec<String> = args
        .get("refAudioPaths")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();

    let req = QuickVideoRequest {
        refmod_id: None, refmod_strength: None,
        prompt: req_str(args, "prompt")?,
        aspect_ratio: opt_str(args, "aspectRatio").unwrap_or_else(|| "16:9".to_string()),
        duration_sec: args
            .get("durationSec")
            .and_then(|v| v.as_f64())
            .unwrap_or(5.0),
        preset: opt_str(args, "preset").unwrap_or_else(|| "turbo_draft".to_string()),
        audio_mode: opt_str(args, "audioMode").unwrap_or_else(|| "generate".to_string()),
        ref_mode: opt_str(args, "refMode"),
        first_frame_path: resolve_quick_mcp_input(&ctx.paths, opt_str(args, "firstFramePath"), "png").await?,
        last_frame_path: resolve_quick_mcp_input(&ctx.paths, opt_str(args, "lastFramePath"), "png").await?,
        ref_image_paths: resolve_quick_mcp_input_list(&ctx.paths, raw_ref_images, "png").await?,
        ref_video_paths: resolve_quick_mcp_input_list(&ctx.paths, raw_ref_videos, "mp4").await?,
        ref_audio_paths: resolve_quick_mcp_input_list(&ctx.paths, raw_ref_audios, "wav").await?,
        seed: args.get("seed").and_then(|v| v.as_i64()),
        turbo_engine: opt_str(args, "turboEngine"),
        latent_upscale: args.get("latentUpscale").and_then(|v| v.as_bool()),
        codec_opsd: args.get("codecOpsd").and_then(|v| v.as_bool()),
    };

    let cfg = ctx.config.read().await.clone();
    let item = quick_lab::run_quick_video_with_source(
        app,
        &ctx.paths,
        media_server,
        &ctx.supervisor,
        &ctx.render_ctrl,
        &cfg,
        req,
        "mcp",
    )
    .await?;
    Ok(McpToolOutput::json(serde_json::to_value(item)?))
}

pub(super) async fn tool_quick_run_image(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let app = ctx
        .app
        .as_ref()
        .ok_or_else(|| AppError::msg("当前上下文不支持执行图像生成"))?;
    let raw_refs: Vec<String> = args
        .get("refImagePaths")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let req = QuickImageRequest {
        mode: opt_str(args, "mode").unwrap_or_else(|| "generate".to_string()),
        prompt: opt_str(args, "prompt").unwrap_or_default(),
        aspect_ratio: opt_str(args, "aspectRatio").unwrap_or_else(|| "16:9".to_string()),
        megapixels: args
            .get("megapixels")
            .and_then(|v| v.as_f64())
            .unwrap_or(1.0)
            .clamp(0.5, 16.0),
        source_image_path: resolve_quick_mcp_input(&ctx.paths, opt_str(args, "sourceImagePath"), "png").await?,
        ref_image_paths: resolve_quick_mcp_input_list(&ctx.paths, raw_refs, "png").await?,
        snapback: args.get("snapback").and_then(|v| v.as_bool()),
        seed: args.get("seed").and_then(|v| v.as_i64()),
        model: opt_str(args, "model"),
        second_pass: args.get("secondPass").and_then(|v| v.as_bool()),
        second_pass_scale: args.get("secondPassScale").and_then(|v| v.as_f64()),
        second_pass_denoise: args.get("secondPassDenoise").and_then(|v| v.as_f64()),
        second_pass_steps: args
            .get("secondPassSteps")
            .and_then(|v| v.as_u64())
            .map(|n| n as u32),
    };
    let cfg = ctx.config.read().await.clone();
    let item = quick_lab::run_quick_image_with_source(
        app,
        &ctx.paths,
        &ctx.supervisor,
        &ctx.render_ctrl,
        &cfg,
        req,
        "mcp",
    )
    .await?;
    Ok(McpToolOutput::json(serde_json::to_value(item)?))
}

pub(super) async fn tool_quick_upscale_video(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let app = ctx
        .app
        .as_ref()
        .ok_or_else(|| AppError::msg("当前上下文不支持执行超清放大"))?;
    let media_server = ctx
        .media_server
        .as_ref()
        .ok_or_else(|| AppError::msg("本地媒体服务未就绪"))?;
    let raw_source = req_str(args, "sourcePath")?;
    let source_path = resolve_quick_mcp_input(&ctx.paths, Some(raw_source), "mp4")
        .await?
        .unwrap_or_default();
    let upscaler = opt_str(args, "upscaler").unwrap_or_else(|| "relayvsr".to_string());
    let options = quick_lab::QuickUpscaleOptions {
        scale: args.get("scale").and_then(|v| v.as_f64()),
        detail: args.get("detail").and_then(|v| v.as_f64()),
        interval: args.get("interval").and_then(|v| v.as_u64()).map(|n| n as u32),
        color_fix: opt_str(args, "colorFix"),
        noise: args.get("noise").and_then(|v| v.as_f64()),
        tile: args.get("tile").and_then(|v| v.as_u64()).map(|n| n as u32),
        tile_overlap: args
            .get("tileOverlap")
            .and_then(|v| v.as_u64())
            .map(|n| n as u32),
        batch: args.get("batch").and_then(|v| v.as_u64()).map(|n| n as u32),
        overlap: args.get("overlap").and_then(|v| v.as_u64()).map(|n| n as u32),
        seed: args.get("seed").and_then(|v| v.as_i64()),
        prompt: opt_str(args, "prompt"),
        denoise: args.get("denoise").and_then(|v| v.as_f64()),
        steps: args.get("steps").and_then(|v| v.as_u64()).map(|n| n as u32),
    };
    let cfg = ctx.config.read().await.clone();
    let item = quick_lab::run_quick_upscale_with_source(
        app,
        &ctx.paths,
        media_server,
        &ctx.supervisor,
        &ctx.render_ctrl,
        &cfg,
        &source_path,
        &upscaler,
        options,
        "mcp",
    )
    .await?;
    Ok(McpToolOutput::json(serde_json::to_value(item)?))
}

pub(super) async fn tool_quick_delete_output(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let item_id = req_str(args, "itemId")?;
    quick_lab::delete_history_item(&ctx.paths, &item_id)?;
    Ok(McpToolOutput::json(json!({ "ok": true, "deletedId": item_id })))
}

pub(super) async fn tool_quick_promote_to_project(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let item_id = req_str(args, "itemId")?;
    let proj = quick_lab::promote_to_project(&ctx.paths, &item_id)?;
    ctx.emit_projects_changed(Some(&proj.id));
    Ok(McpToolOutput::json(summarize_project_for_agent(
        &ctx.paths, &proj, false, false,
    )))
}

pub(super) async fn tool_list_quick_outputs(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(20)
        .clamp(1, 100) as usize;
    let mut items = quick_lab::list_history(&ctx.paths)?;
    items.truncate(limit);
    Ok(McpToolOutput::json(json!({
        "count": items.len(),
        "items": items,
    })))
}


pub(super) async fn tool_history_list(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let query = GenerationHistoryQuery {
        media_kind: opt_str(args, "mediaKind"),
        source: opt_str(args, "source"),
        status: opt_str(args, "status"),
        project_id: opt_str(args, "projectId"),
        search: opt_str(args, "search"),
        limit: args
            .get("limit")
            .and_then(|v| v.as_u64())
            .map(|n| (n as usize).clamp(1, 200))
            .or(Some(30)),
        offset: args.get("offset").and_then(|v| v.as_u64()).map(|n| n as usize),
    };
    let page = history::list_history(&ctx.paths, Some(query))?;
    Ok(McpToolOutput::json(serde_json::to_value(page)?))
}

pub(super) async fn tool_history_get(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let record_id = req_str(args, "recordId")?;
    let rec = history::get_record(&ctx.paths, &record_id)?;
    Ok(McpToolOutput::json(serde_json::to_value(rec)?))
}

pub(super) async fn tool_history_delete(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let delete_file = args
        .get("deleteFile")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if let Some(arr) = args.get("recordIds").and_then(|v| v.as_array()) {
        let ids: Vec<String> = arr
            .iter()
            .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string))
            .collect();
        if ids.is_empty() {
            return Err(AppError::msg("recordIds 不能为空"));
        }
        let removed_count =
            history::delete_records(ctx.app.as_ref(), &ctx.paths, &ids, delete_file)?;
        return Ok(McpToolOutput::json(json!({
            "ok": true,
            "removedCount": removed_count,
            "recordIds": ids,
        })));
    }
    let record_id = req_str(args, "recordId")?;
    let deleted = history::delete_record(ctx.app.as_ref(), &ctx.paths, &record_id, delete_file)?;
    Ok(McpToolOutput::json(json!({
        "ok": true,
        "deleted": deleted,
        "recordId": record_id,
    })))
}

pub(super) async fn tool_history_clear_failed(ctx: &McpContext) -> AppResult<McpToolOutput> {
    let removed = history::clear_failed_records(ctx.app.as_ref(), &ctx.paths)?;
    Ok(McpToolOutput::json(json!({
        "ok": true,
        "removedCount": removed,
    })))
}

