//! MCP 系统状态、模型与套餐列表、引擎控制、配置读写、存储维护与角色卡工具

use serde_json::{json, Value};

use crate::commands::{cleanup_temp_caches_impl, compute_storage_diagnostics};
use crate::error::{AppError, AppResult};
use crate::mcp::tools::helpers::{
    download_remote_media_to_uploads, is_http_url, opt_str, req_str,
};
use crate::mcp::tools::{McpContext, McpToolOutput};
use crate::models::{build_model_packs, compute_models_storage};
use crate::project::store;
use crate::quick_lab;
use crate::tela::client;
use crate::tela::doctor;

pub(super) async fn tool_get_system_status(ctx: &McpContext) -> AppResult<McpToolOutput> {
    let cfg = ctx.config.read().await.clone();
    let doc = doctor::run_doctor(&ctx.paths, &cfg).await?;
    let engine = ctx.supervisor.status_with_controller(&ctx.render_ctrl).await;
    let projects = store::list_projects(&ctx.paths).unwrap_or_default();
    let quick_count = quick_lab::list_history(&ctx.paths).map(|v| v.len()).unwrap_or(0);
    let live_total_mb = if engine.vram_total_mb > 0 { engine.vram_total_mb } else { doc.vram_total_mb };
    let live_free_mb = if engine.vram_total_mb > 0 { engine.vram_free_mb } else { doc.vram_free_mb };
    let live_used_mb = if engine.vram_total_mb > 0 {
        engine.vram_used_mb
    } else {
        doc.vram_total_mb.saturating_sub(doc.vram_free_mb)
    };

    Ok(McpToolOutput::json(json!({
        "portable": ctx.paths.portable,
        "telaVersion": doc.tela_version,
        "ready": doc.ok,
        "gpu": {
            "name": if !doc.gpu_name.is_empty() { doc.gpu_name.clone() } else { engine.gpu_name.clone() },
            "supported": doc.gpu_supported,
            "vramTotalMb": live_total_mb,
            "vramUsedMb": live_used_mb,
            "vramFreeMb": live_free_mb,
            "utilizationPct": engine.gpu_util_pct,
        },
        "host": {
            "ramTotalMb": doc.ram_total_mb,
            "ramAvailMb": doc.ram_avail_mb,
        },
        "engine": {
            "running": engine.running,
            "ready": engine.ready,
            "vramLoaded": engine.vram_loaded,
            "activeJobs": engine.active_jobs,
            "queuedJobs": engine.queued_jobs,
            "gpuBusy": engine.gpu_busy,
            "currentTask": engine.current_task,
            "runningAsyncTasks": ctx.tasks.running_count().await,
            "defaultModel": engine.default_model,
            "lastError": engine.last_error,
        },
        "models": {
            "videoReady": doc.inventory.video_ready,
            "hasRef2va": doc.inventory.has_ref2va,
            "hasFl2va": doc.inventory.has_fl2va,
            "hasFasth3": doc.inventory.has_fasth3,
            "hasH3Image": doc.inventory.has_h3_image,
            "hasIdeogram": doc.inventory.has_ideogram,
            "hasViggleRemake": doc.inventory.has_viggle_remake,
            "hasViggleRemakeSwap": doc.inventory.has_viggle_remake_swap,
            "hasViggleRemakeEdit": doc.inventory.has_viggle_remake_edit,
            "hasControlnet": doc.inventory.has_controlnet,
            "hasPih3": doc.inventory.has_pih3,
            "hasPih34step": doc.inventory.has_pih3_4step,
            "hasPih32step": doc.inventory.has_pih3_2step,
            "hasAnyflow2": doc.inventory.has_anyflow2,
            "hasCodecopsd": doc.inventory.has_codecopsd,
            "hasLatentUpscaler3d": doc.inventory.has_latent_upscaler_3d,
            "hasTaomateRefvsr": doc.inventory.has_taomate_refvsr,
            "hasVideoVaeFp16": doc.inventory.has_video_vae_fp16,
            "hasRelayvsr": doc.inventory.has_relayvsr,
            "hasRelayvsrX4": doc.inventory.has_relayvsr_x4,
            "hasSeedvr2": doc.inventory.has_seedvr2,
            "hasSeedvr23b": doc.inventory.has_seedvr2_3b,
            "hasSeedvr27b": doc.inventory.has_seedvr2_7b,
            "missingForVideo": doc.inventory.missing_for_video,
        },
        "projectCount": projects.len(),
        "quickOutputCount": quick_count,
        "upload": {
            "endpoint": "/api/upload",
            "method": "POST",
            "contentType": "multipart/form-data",
            "field": "file",
            "auth": "Authorization: Bearer <mcp_token>",
            "note": "云端 WebUI 模式下可直接流式上传本地图片/视频/音频，返回 paths[]（可作为 localPath 传入）与 relPaths[]（零 base64 落盘）"
        },
    })))
}

pub(super) async fn tool_list_models(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let cfg = ctx.config.read().await.clone();
    let inv = doctor::scan_model_inventory(&ctx.paths, &cfg);
    let refmod_details = client::list_refmod_infos(&ctx.paths, &cfg);
    let cat = opt_str(args, "category").unwrap_or_else(|| "all".to_string());
    let data = match cat.as_str() {
        "diffusion" => json!({ "diffusionModels": inv.diffusion_models }),
        "lora" => json!({ "loras": inv.loras }),
        "upscaler" => json!({ "upscalers": inv.upscalers }),
        "model_patches" => json!({ "modelPatches": inv.model_patches }),
        "refmod" => json!({ "refmods": inv.refmods, "refmodDetails": refmod_details }),
        "vae" => json!({ "vaes": inv.vaes }),
        "text_encoder" => json!({ "textEncoders": inv.text_encoders }),
        _ => {
            let mut val = serde_json::to_value(&inv)?;
            if let Some(obj) = val.as_object_mut() {
                obj.insert(
                    "refmodDetails".to_string(),
                    serde_json::to_value(&refmod_details)?,
                );
            }
            val
        }
    };
    Ok(McpToolOutput::json(data))
}

pub(super) async fn tool_get_task_status(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let engine = ctx.supervisor.status().await;
    let gpu_busy = ctx.render_ctrl.is_busy();
    let current_task = ctx.render_ctrl.current_label().await;
    if let Some(tid) = opt_str(args, "taskId") {
        let rec = ctx
            .tasks
            .get(&tid)
            .await
            .ok_or_else(|| AppError::msg(format!("未找到异步任务: {tid}")))?;
        return Ok(McpToolOutput::json(json!({
            "task": rec,
            "engine": {
                "running": engine.running,
                "activeJobs": engine.active_jobs,
                "queuedJobs": engine.queued_jobs,
                "gpuBusy": gpu_busy,
                "currentTask": current_task,
            }
        })));
    }
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(20)
        .clamp(1, 100) as usize;
    let tasks = ctx.tasks.list(limit).await;
    let running_count = ctx.tasks.running_count().await;
    Ok(McpToolOutput::json(json!({
        "count": tasks.len(),
        "runningCount": running_count,
        "gpuBusy": gpu_busy,
        "currentTask": current_task,
        "tasks": tasks,
    })))
}

pub(super) async fn tool_get_storage_diagnostics(ctx: &McpContext) -> AppResult<McpToolOutput> {
    let cfg = ctx.config.read().await.clone();
    let diag = compute_storage_diagnostics(&ctx.paths, &cfg);
    Ok(McpToolOutput::json(serde_json::to_value(diag)?))
}

pub(super) async fn tool_cleanup_caches(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let stop_first = args
        .get("stopEngineFirst")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let res = cleanup_temp_caches_impl(&ctx.paths, &ctx.supervisor, stop_first).await;
    Ok(McpToolOutput::json(serde_json::to_value(res)?))
}

pub(super) async fn tool_engine_control(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let action = req_str(args, "action")?;
    let cfg = ctx.config.read().await.clone();
    match action.as_str() {
        "start" => {
            ctx.supervisor.ensure_started(&cfg).await?;
        }
        "restart" => {
            ctx.supervisor.restart(&cfg).await?;
        }
        "stop" => {
            ctx.supervisor.stop().await;
        }
        "free_vram" => {
            let _ = ctx.supervisor.free_vram().await?;
        }
        other => return Err(AppError::msg(format!("不支持的引擎动作: {other}"))),
    }
    let st = ctx.supervisor.status().await;
    Ok(McpToolOutput::json(json!({ "ok": true, "action": action, "engine": st })))
}

pub(super) async fn tool_list_model_packs(ctx: &McpContext) -> AppResult<McpToolOutput> {
    let cfg = ctx.config.read().await.clone();
    let doc = doctor::run_doctor(&ctx.paths, &cfg).await.ok();
    let rec_id = doc
        .as_ref()
        .map(|d| d.recommendation.recommended_pack_id.as_str())
        .unwrap_or("video_core_int4");
    let packs = build_model_packs(&ctx.paths, &cfg, rec_id);
    let storage = compute_models_storage(&ctx.paths, &cfg);
    Ok(McpToolOutput::json(json!({
        "recommendedPackId": rec_id,
        "storage": storage,
        "packs": packs,
    })))
}

pub(super) async fn tool_get_config(ctx: &McpContext) -> AppResult<McpToolOutput> {
    let cfg = ctx.config.read().await.clone();
    let has_plato_key = cfg
        .plato_key
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    Ok(McpToolOutput::json(json!({
        "comfyuiModelsDir": cfg.comfyui_models_dir,
        "vramBudget": cfg.vram_budget,
        "ramBudget": cfg.ram_budget,
        "quantProfile": cfg.quant_profile,
        "videoVaePrecision": cfg.video_vae_precision,
        "idleUnloadSeconds": cfg.idle_unload_seconds,
        "downloadMirror": cfg.download_mirror,
        "hasPlatoKey": has_plato_key,
    })))
}

pub(super) async fn tool_update_config(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    if let Some(v) = opt_str(args, "quantProfile") {
        if !matches!(v.as_str(), "auto" | "int8" | "w4a8" | "nvfp4") {
            return Err(AppError::msg(format!(
                "无效的 quantProfile: {v}（仅支持 auto / int8 / w4a8 / nvfp4）"
            )));
        }
    }
    if let Some(v) = opt_str(args, "videoVaePrecision") {
        if !matches!(v.as_str(), "auto" | "int8" | "fp16") {
            return Err(AppError::msg(format!(
                "无效的 videoVaePrecision: {v}（仅支持 auto / int8 / fp16）"
            )));
        }
    }
    if let Some(v) = opt_str(args, "downloadMirror") {
        if !matches!(v.as_str(), "modelscope" | "hf-mirror" | "huggingface") {
            return Err(AppError::msg(format!(
                "无效的 downloadMirror: {v}（仅支持 modelscope / hf-mirror / huggingface）"
            )));
        }
    }

    let mut cfg = ctx.config.write().await;
    if let Some(v) = opt_str(args, "vramBudget") {
        cfg.vram_budget = v;
    }
    if let Some(v) = opt_str(args, "ramBudget") {
        cfg.ram_budget = v;
    }
    if let Some(v) = opt_str(args, "quantProfile") {
        cfg.quant_profile = v;
    }
    if let Some(v) = opt_str(args, "videoVaePrecision") {
        cfg.video_vae_precision = v;
    }
    if let Some(sec) = args.get("idleUnloadSeconds").and_then(|v| v.as_u64()) {
        cfg.idle_unload_seconds = sec.min(86400) as u32;
    }
    if let Some(v) = opt_str(args, "downloadMirror") {
        cfg.download_mirror = v;
    }
    if let Some(v) = args.get("comfyuiModelsDir") {
        cfg.comfyui_models_dir = v
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
    }
    if let Some(v) = args.get("platoKey") {
        cfg.plato_key = v
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
    }
    ctx.paths.save_config(&cfg)?;
    let saved = cfg.clone();
    drop(cfg);

    let restart = args
        .get("restartEngine")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if restart {
        let _ = ctx.supervisor.restart(&saved).await;
    }
    let has_plato_key = saved
        .plato_key
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    Ok(McpToolOutput::json(json!({
        "ok": true,
        "restartedEngine": restart,
        "config": {
            "comfyuiModelsDir": saved.comfyui_models_dir,
            "vramBudget": saved.vram_budget,
            "ramBudget": saved.ram_budget,
            "quantProfile": saved.quant_profile,
            "videoVaePrecision": saved.video_vae_precision,
            "idleUnloadSeconds": saved.idle_unload_seconds,
            "downloadMirror": saved.download_mirror,
            "hasPlatoKey": has_plato_key,
        }
    })))
}

pub(super) async fn tool_cancel_render(ctx: &McpContext) -> AppResult<McpToolOutput> {
    let cancelled_job = ctx.render_ctrl.cancel().await;
    if let Some(job_id) = &cancelled_job {
        if let Some((port, api_key)) = ctx.supervisor.connection_info().await {
            let url = format!("http://127.0.0.1:{port}/v1/videos/{job_id}");
            let _ = ctx
                .supervisor
                .http()
                .delete(&url)
                .header("Authorization", format!("Bearer {api_key}"))
                .send()
                .await;
        }
    }
    Ok(McpToolOutput::json(json!({
        "ok": true,
        "cancelledJobId": cancelled_job,
    })))
}


pub(super) async fn tool_create_refmod(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let name = req_str(args, "name")?;
    let raw_refs: Vec<String> = args
        .get("refRelPaths")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let mut temp_downloads = Vec::new();
    let mut refs = Vec::with_capacity(raw_refs.len());
    for raw in raw_refs {
        if is_http_url(&raw) {
            let dl = download_remote_media_to_uploads(&ctx.paths, &raw, "png").await?;
            let rel = ctx
                .paths
                .to_rel_path(&dl)
                .ok_or_else(|| AppError::msg("无法计算临时参考图相对路径"))?;
            temp_downloads.push(dl);
            refs.push(rel);
        } else {
            let safe_abs = ctx.paths.resolve_server_input_path(&raw)?;
            let rel = ctx
                .paths
                .to_rel_path(&safe_abs)
                .ok_or_else(|| AppError::msg("参考图必须位于受控媒体目录内"))?;
            refs.push(rel);
        }
    }
    let desc = opt_str(args, "description");
    let cfg = ctx.config.read().await.clone();
    let res = client::create_refmod_with_supervisor(
        &ctx.paths,
        &ctx.supervisor,
        &ctx.render_ctrl,
        &cfg,
        &name,
        &refs,
        desc.as_deref(),
    )
    .await;
    for dl in temp_downloads {
        ctx.paths.cleanup_uploaded_temp_file(&dl);
    }
    let safe_name = res?;
    let thumb_rel = client::list_refmod_infos(&ctx.paths, &cfg)
        .into_iter()
        .find(|i| i.name == safe_name)
        .and_then(|i| i.thumb_rel_path);
    Ok(McpToolOutput::json(json!({
        "ok": true,
        "refmodId": safe_name,
        "refCount": refs.len(),
        "thumbRelPath": thumb_rel,
    })))
}

pub(super) async fn tool_delete_refmod(ctx: &McpContext, args: &Value) -> AppResult<McpToolOutput> {
    let name = req_str(args, "name")?;
    client::delete_refmod(&ctx.paths, &name)?;
    Ok(McpToolOutput::json(json!({
        "ok": true,
        "deletedRefmod": name,
    })))
}

