// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! `/api/invoke/{cmd}` 同步/异步命令执行器与宏化参数分发（消除 500+ 行重复 Deserialize 结构体样板）

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::commands::{ops, AppState};
use crate::error::{AppError, AppResult};
use crate::history::GenerationHistoryQuery;
use crate::paths::AppConfig;
use crate::project::types::DirectorProject;
use crate::quick_lab::{QuickImageRequest, QuickUpscaleOptions, QuickVideoRequest};
use crate::tela::client::WorkshopImageRequest;
use crate::web::auth::{is_web_authorized, unauthorized_response};
use crate::web::runtime::{now_epoch_ms, prune_old_tasks, WebTaskRecord};
use crate::web::WebServerState;

#[derive(Deserialize, Default)]
pub(super) struct InvokeQuery {
    #[serde(rename = "async", default)]
    async_mode: Option<String>,
    request_id: Option<String>,
}

fn is_async_requested(q: &InvokeQuery, headers: &HeaderMap) -> bool {
    if let Some(v) = q.async_mode.as_deref() {
        if matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes") {
            return true;
        }
    }
    headers
        .get("x-tela-async")
        .and_then(|v| v.to_str().ok())
        .map(|s| matches!(s.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
        .unwrap_or(false)
}

pub(super) async fn handle_invoke(
    State(state): State<Arc<WebServerState>>,
    headers: HeaderMap,
    Query(q): Query<InvokeQuery>,
    Path(cmd): Path<String>,
    body: Option<Json<Value>>,
) -> Response {
    if !is_web_authorized(&state, &headers, false).await {
        return unauthorized_response();
    }
    if state.instance && (cmd.starts_with("mcp_") || cmd.starts_with("open_") || cmd.starts_with("reveal_")) {
        return (StatusCode::FORBIDDEN,Json(json!({"error":"云端算力服务未开放该管理操作"}))).into_response();
    }
    let args = body.map(|Json(v)| v).unwrap_or_else(|| json!({}));

    if is_async_requested(&q, &headers) {
        let task_id = match q.request_id.as_deref() {
            Some(id) => match Uuid::parse_str(id) {
                Ok(id) => format!("wt_{}", id.simple()),
                Err(_) => return StatusCode::BAD_REQUEST.into_response(),
            },
            None => format!("wt_{}", &Uuid::new_v4().simple().to_string()[..12]),
        };
        // Reordering JSON object keys must not turn an identical retry into a new request.
        use sha2::{Digest, Sha256};
        let mut normalized = args;
        normalized.sort_all_objects();
        let Ok(encoded) = serde_json::to_vec(&normalized) else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        let request_digest: [u8; 32] = Sha256::digest(encoded).into();
        let args = normalized;
        let created_at = now_epoch_ms();
        let record = WebTaskRecord {
            request_digest,
            task_id: task_id.clone(),
            cmd: cmd.clone(),
            status: "running".to_string(),
            result: None,
            error: None,
            created_at,
            finished_at: None,
        };
        {
            let mut tasks=state.tasks.write().await;
            if let Some(old)=tasks.get(&task_id){
                if old.cmd != cmd || old.request_digest != request_digest {
                    return StatusCode::CONFLICT.into_response();
                }
                return (StatusCode::ACCEPTED,Json(json!({"taskId":task_id,"status":old.status}))).into_response();
            }
            tasks.insert(task_id.clone(), record);
        }

        let st = state.clone();
        let tid = task_id.clone();
        let cmd_owned = cmd.clone();
        tokio::spawn(async move {
            let outcome = dispatch_command(&st.app, &cmd_owned, args).await;
            let finished_at = now_epoch_ms();
            let done_rec = match outcome {
                Ok(val) => WebTaskRecord {
                    request_digest,
                    task_id: tid.clone(),
                    cmd: cmd_owned.clone(),
                    status: "succeeded".to_string(),
                    result: Some(val),
                    error: None,
                    created_at,
                    finished_at: Some(finished_at),
                },
                Err(err) => WebTaskRecord {
                    request_digest,
                    task_id: tid.clone(),
                    cmd: cmd_owned.clone(),
                    status: "failed".to_string(),
                    result: None,
                    error: Some(err.to_string()),
                    created_at,
                    finished_at: Some(finished_at),
                },
            };
            {
                let mut guard = st.tasks.write().await;
                if let Some(existing) = guard.get_mut(&tid) {
                    existing.status = done_rec.status.clone();
                    existing.result = done_rec.result.clone();
                    existing.error = done_rec.error.clone();
                    existing.finished_at = done_rec.finished_at;
                }
            }
            st.app.events.emit("tela://web-task-done", &done_rec);
            prune_old_tasks(&st.tasks).await;
        });

        return (
            StatusCode::ACCEPTED,
            Json(json!({
                "taskId": task_id,
                "status": "running"
            })),
        )
            .into_response();
    }

    match dispatch_command(&state.app, &cmd, args).await {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

fn parse_args<T: serde::de::DeserializeOwned>(args: Value) -> AppResult<T> {
    serde_json::from_value(args).map_err(|e| AppError::msg(format!("参数解析失败: {e}")))
}

fn to_val<T: serde::Serialize>(v: T) -> AppResult<Value> {
    serde_json::to_value(v).map_err(AppError::from)
}

/// 声明式参数反序列化并调用 `ops::*`（支持字段级 `#[serde(default)]`）
macro_rules! invoke_ret {
    ($state:expr, $args:expr, $func:path, { $( $(#[$meta:meta])* $field:ident : $ty:ty ),* $(,)? }) => {{
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Args {
            $( $(#[$meta])* $field: $ty, )*
        }
        let a: Args = parse_args($args)?;
        to_val($func($state, $( a.$field ),*).await?)
    }};
}

macro_rules! invoke_void {
    ($state:expr, $args:expr, $func:path, { $( $(#[$meta:meta])* $field:ident : $ty:ty ),* $(,)? }) => {{
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Args {
            $( $(#[$meta])* $field: $ty, )*
        }
        let a: Args = parse_args($args)?;
        $func($state, $( a.$field ),*).await?;
        Ok(Value::Null)
    }};
}

fn to_validated_web_input(state: &AppState, raw: &str) -> AppResult<String> {
    let resolved = state.paths.resolve_server_input_path(raw)?;
    Ok(state
        .paths
        .to_rel_path(&resolved)
        .unwrap_or_else(|| resolved.to_string_lossy().to_string()))
}

fn validate_web_opt_input(state: &AppState, raw: Option<String>) -> AppResult<Option<String>> {
    match raw {
        Some(s) if !s.trim().is_empty() => Ok(Some(to_validated_web_input(state, &s)?)),
        _ => Ok(None),
    }
}

fn validate_web_input_list(state: &AppState, items: Vec<String>) -> AppResult<Vec<String>> {
    let mut out = Vec::with_capacity(items.len());
    for s in items {
        if s.trim().is_empty() {
            continue;
        }
        out.push(to_validated_web_input(state, &s)?);
    }
    Ok(out)
}

fn validate_web_opt_rel_media(state: &AppState, raw: &Option<String>) -> AppResult<()> {
    if let Some(s) = raw.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        state
            .paths
            .resolve_safe_rel_path_in(s, &["projects/", "outputs/", "data/uploads/"])?;
    }
    Ok(())
}

async fn dispatch_command(state: &AppState, cmd: &str, args: Value) -> AppResult<Value> {
    match cmd {
        // 系统与环境
        "get_bootstrap_info" => to_val(ops::get_bootstrap_info(state).await?),
        "run_doctor" => to_val(ops::run_doctor(state).await?),
        "get_config" => to_val(ops::get_config(state).await?),
        "save_config" => invoke_ret!(state, args, ops::save_config_web, { config: AppConfig }),
        "get_storage_diagnostics" => to_val(ops::get_storage_diagnostics(state).await?),
        "cleanup_temp_caches" => invoke_ret!(state, args, ops::cleanup_temp_caches, {
            #[serde(default)] stop_engine_first: Option<bool>,
        }),
        "browse_server_dir" => invoke_ret!(state, args, ops::browse_server_dir, {
            #[serde(default)] path: Option<String>,
        }),
        "read_license_notices" => to_val(ops::read_license_notices(state).await?),
        "open_path_in_os" | "reveal_path_in_os" | "reveal_project_file" | "open_project_folder" => {
            Err(AppError::msg("无头 WebUI 模式不支持调用服务端本地文件管理器"))
        }

        // MCP 与引擎控制
        "mcp_get_status" => to_val(ops::mcp_get_status(state).await?),
        "mcp_set_enabled" => invoke_ret!(state, args, ops::mcp_set_enabled, { enabled: bool }),
        "mcp_set_port" => invoke_ret!(state, args, ops::mcp_set_port, { port: u16 }),
        "mcp_set_access_mode" => invoke_ret!(state, args, ops::mcp_set_access_mode, { access_mode: String }),
        "mcp_regenerate_token" => to_val(ops::mcp_regenerate_token(state).await?),
        "engine_start" => to_val(ops::engine_start(state).await?),
        "engine_restart" => to_val(ops::engine_restart(state).await?),
        "engine_stop" => to_val(ops::engine_stop(state).await?),
        "engine_status" => to_val(ops::engine_status(state).await?),
        "engine_free_vram" => to_val(ops::engine_free_vram(state).await?),

        // 导演台项目与媒体
        "list_projects" => to_val(ops::list_projects(state).await?),
        "get_project" => invoke_ret!(state, args, ops::get_project, { project_id: String }),
        "create_project" => invoke_ret!(state, args, ops::create_project, {
            #[serde(default)] title: Option<String>,
            #[serde(default)] template: Option<String>,
            #[serde(default)] aspect_ratio: Option<String>,
        }),
        "rename_project" => invoke_ret!(state, args, ops::rename_project, { project_id: String, title: String }),
        "duplicate_project" => invoke_ret!(state, args, ops::duplicate_project, { project_id: String }),
        "save_project" => invoke_ret!(state, args, ops::save_project, { project: DirectorProject }),
        "delete_project" => invoke_void!(state, args, ops::delete_project, { project_id: String }),
        "import_project_media" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                project_id: String,
                source_path: String,
                kind: String,
            }
            let a: Args = parse_args(args)?;
            let safe_src = state.paths.resolve_server_input_path(&a.source_path)?;
            to_val(
                ops::import_project_media(
                    state,
                    a.project_id,
                    safe_src.to_string_lossy().to_string(),
                    a.kind,
                )
                .await?,
            )
        }
        "import_project_media_from_rel" => invoke_ret!(state, args, ops::import_project_media_from_rel, {
            project_id: String, source_rel_path: String, kind: String,
        }),
        "probe_project_audio" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                rel_path: String,
            }
            let a: Args = parse_args(args)?;
            state
                .paths
                .resolve_safe_rel_path_in(&a.rel_path, &["projects/", "outputs/", "data/uploads/"])?;
            to_val(ops::probe_project_audio(state, a.rel_path).await?)
        }
        "import_source_clip" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                project_id: String,
                source_path: String,
            }
            let a: Args = parse_args(args)?;
            let safe_src = state.paths.resolve_server_input_path(&a.source_path)?;
            to_val(
                ops::import_source_clip(
                    state,
                    a.project_id,
                    safe_src.to_string_lossy().to_string(),
                )
                .await?,
            )
        }
        "import_source_clip_from_rel" => invoke_ret!(state, args, ops::import_source_clip_from_rel, {
            project_id: String, source_rel_path: String,
        }),
        "list_history_assets" => invoke_ret!(state, args, ops::list_history_assets, {
            #[serde(default)] limit: Option<usize>,
        }),
        "save_shot_mask_png" => invoke_ret!(state, args, ops::save_shot_mask_png, {
            project_id: String, png_bytes: Vec<u8>,
        }),
        "remove_project_file" => invoke_void!(state, args, ops::remove_project_file, {
            project_id: String, rel_path: String,
        }),
        "delete_shot_take" => invoke_ret!(state, args, ops::delete_shot_take, {
            project_id: String, shot_id: String, take_id: String,
        }),
        "capture_video_frame" => invoke_ret!(state, args, ops::capture_video_frame, {
            project_id: String, video_rel_path: String, time_sec: f64,
        }),
        "extract_video_audio" => invoke_ret!(state, args, ops::extract_video_audio, {
            project_id: String, video_rel_path: String,
        }),
        "detect_video_scenes" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                video_rel_path: String,
                #[serde(default)]
                threshold: Option<f64>,
                #[serde(default)]
                min_scene_sec: Option<f64>,
            }
            let a: Args = parse_args(args)?;
            state.paths.resolve_safe_rel_path_in(
                &a.video_rel_path,
                &["projects/", "outputs/", "data/uploads/"],
            )?;
            to_val(
                ops::detect_video_scenes(state, a.video_rel_path, a.threshold, a.min_scene_sec)
                    .await?,
            )
        }
        "export_project_movie" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                project_id: String,
                #[serde(default)]
                out_path: Option<String>,
                #[serde(default)]
                scale_mode: Option<String>,
                #[serde(default)]
                mute_audio: Option<bool>,
                #[serde(default)]
                upscaler: Option<String>,
            }
            let a: Args = parse_args(args)?;
            let safe_out = match a.out_path.as_deref().map(str::trim) {
                Some(p) if !p.is_empty() && !p.starts_with("__web_auto__") => {
                    Some(state.paths.resolve_server_output_path(p)?.to_string_lossy().to_string())
                }
                _ => a.out_path,
            };
            to_val(
                ops::export_project_movie(
                    state,
                    a.project_id,
                    safe_out,
                    a.scale_mode,
                    a.mute_audio,
                    a.upscaler,
                )
                .await?,
            )
        }
        "export_project_pack" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                project_id: String,
                #[serde(default)]
                out_zip_path: String,
            }
            let a: Args = parse_args(args)?;
            let trimmed = a.out_zip_path.trim();
            let safe_zip = if trimmed.is_empty() || trimmed.starts_with("__web_auto__") {
                a.out_zip_path
            } else {
                state
                    .paths
                    .resolve_server_output_path(trimmed)?
                    .to_string_lossy()
                    .to_string()
            };
            to_val(ops::export_project_pack(state, a.project_id, safe_zip).await?)
        }
        "import_project_pack" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                zip_path: String,
            }
            let a: Args = parse_args(args)?;
            let safe_zip = state.paths.resolve_server_input_path(&a.zip_path)?;
            to_val(ops::import_project_pack(state, safe_zip.to_string_lossy().to_string()).await?)
        }

        // 导演台渲染与工作坊
        "run_director_shot" => invoke_ret!(state, args, ops::run_director_shot, {
            project_id: String, shot_id: String,
        }),
        "run_director_batch" => invoke_ret!(state, args, ops::run_director_batch, {
            project_id: String, shot_ids: Vec<String>,
        }),
        "cancel_render_jobs" => {
            ops::cancel_render_jobs(state).await?;
            Ok(Value::Null)
        }
        "upscale_shot_take" => invoke_ret!(state, args, ops::upscale_shot_take, {
            project_id: String, shot_id: String, take_id: String, upscaler: String,
        }),
        "generate_workshop_image" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                request: WorkshopImageRequest,
            }
            let a: Args = parse_args(args)?;
            validate_web_opt_rel_media(state, &a.request.source_rel_path)?;
            validate_web_opt_rel_media(state, &a.request.mask_rel_path)?;
            for rp in &a.request.ref_rel_paths {
                if !rp.trim().is_empty() {
                    state.paths.resolve_safe_rel_path_in(
                        rp,
                        &["projects/", "outputs/", "data/uploads/"],
                    )?;
                }
            }
            to_val(ops::generate_workshop_image(state, a.request).await?)
        }
        "run_creative_tool" => {
            #[derive(Deserialize)]
            struct Args {
                request: crate::commands::CreativeRequest,
            }
            let a: Args = parse_args(args)?;
            // The native and web queues share staged, workspace-relative inputs.
            for rel in a.request.canvas.iter().chain(a.request.mask.iter()).chain(a.request.refs.iter()) {
                let path = state.paths.resolve_safe_rel_path_in(rel, &["projects/", "outputs/"])?;
                if !path.is_file() {
                    return Err(AppError::msg("创作素材已失效，请重新选择并暂存后再提交"));
                }
            }
            ops::run_creative_tool(state, a.request).await
        }
        "create_refmod" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                name: String,
                ref_rel_paths: Vec<String>,
                #[serde(default)]
                description: Option<String>,
            }
            let a: Args = parse_args(args)?;
            for rp in &a.ref_rel_paths {
                if !rp.trim().is_empty() {
                    state.paths.resolve_safe_rel_path_in(
                        rp,
                        &["projects/", "outputs/", "data/uploads/"],
                    )?;
                }
            }
            to_val(ops::create_refmod(state, a.name, a.ref_rel_paths, a.description).await?)
        }
        "list_refmods" => to_val(ops::list_refmods(state).await?),
        "list_refmod_infos" => to_val(ops::list_refmod_infos(state).await?),
        "set_refmod_thumb" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                name: String,
                source_rel_path: String,
            }
            let a: Args = parse_args(args)?;
            state.paths.resolve_safe_rel_path_in(
                &a.source_rel_path,
                &["projects/", "outputs/", "data/uploads/"],
            )?;
            to_val(ops::set_refmod_thumb(state, a.name, a.source_rel_path).await?)
        }
        "delete_refmod" => invoke_void!(state, args, ops::delete_refmod, { name: String }),

        // 模型中心
        "list_model_packs" => to_val(ops::list_model_packs(state).await?),
        "download_model_pack" => invoke_void!(state, args, ops::download_model_pack, { pack_id: String }),
        "download_model_file" => invoke_void!(state, args, ops::download_model_file, {
            pack_id: String, file_id: String,
        }),
        "cancel_model_download" => invoke_void!(state, args, ops::cancel_model_download, { pack_id: String }),
        "delete_model_file" => invoke_void!(state, args, ops::delete_model_file, { dest_rel: String }),
        "get_models_storage_summary" => to_val(ops::get_models_storage_summary(state).await?),

        // 整合包增强层：教程/配音与 MV/本地提示词优化
        "get_kit_status" => to_val(ops::get_kit_status(state).await?),
        "create_mv_project" => invoke_ret!(state, args, ops::create_mv_project, { request: ops::MvRequest }),
        "list_studio_media" => to_val(ops::list_studio_media(state).await?),
        "run_studio_media" => invoke_ret!(state, args, ops::run_studio_media, { request: ops::StudioMediaRequest }),
        "optimize_prompt" => invoke_ret!(state, args, ops::optimize_prompt, {
            prompt: String,
            #[serde(default)] action: Option<String>,
            #[serde(default)] language: Option<String>,
            #[serde(default)] kind: Option<String>,
            #[serde(default)] video: Option<ops::VideoContext>,
            #[serde(default)] image: Option<ops::ImageContext>,
            #[serde(default)] magi_frame: Option<[u32; 3]>,
        }),

        // 快速创作与统一生成历史
        "list_quick_outputs" => to_val(ops::list_quick_outputs(state).await?),
        "delete_quick_output" => invoke_void!(state, args, ops::delete_quick_output, { item_id: String }),
        "stage_quick_input" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                source_path: String,
            }
            let a: Args = parse_args(args)?;
            let safe_src = to_validated_web_input(state, &a.source_path)?;
            to_val(ops::stage_quick_input(state, safe_src).await?)
        }
        "quick_run_video" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                request: QuickVideoRequest,
            }
            let mut a: Args = parse_args(args)?;
            a.request.first_frame_path = validate_web_opt_input(state, a.request.first_frame_path)?;
            a.request.last_frame_path = validate_web_opt_input(state, a.request.last_frame_path)?;
            a.request.ref_image_paths = validate_web_input_list(state, a.request.ref_image_paths)?;
            a.request.ref_video_paths = validate_web_input_list(state, a.request.ref_video_paths)?;
            a.request.ref_audio_paths = validate_web_input_list(state, a.request.ref_audio_paths)?;
            to_val(ops::quick_run_video(state, a.request).await?)
        }
        "quick_run_image" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                request: QuickImageRequest,
            }
            let mut a: Args = parse_args(args)?;
            a.request.source_image_path = validate_web_opt_input(state, a.request.source_image_path)?;
            a.request.ref_image_paths = validate_web_input_list(state, a.request.ref_image_paths)?;
            to_val(ops::quick_run_image(state, a.request).await?)
        }
        "quick_upscale_video" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Args {
                source_path: String,
                upscaler: String,
                #[serde(default)]
                prompt: Option<String>,
                #[serde(default)]
                denoise: Option<f64>,
                #[serde(default)]
                options: Option<QuickUpscaleOptions>,
            }
            let a: Args = parse_args(args)?;
            let safe_src = to_validated_web_input(state, &a.source_path)?;
            to_val(
                ops::quick_upscale_video(
                    state,
                    safe_src,
                    a.upscaler,
                    a.prompt,
                    a.denoise,
                    a.options,
                )
                .await?,
            )
        }
        "promote_quick_to_project" => invoke_ret!(state, args, ops::promote_quick_to_project, { item_id: String }),
        "list_generation_history" => invoke_ret!(state, args, ops::list_generation_history, {
            #[serde(default)] query: Option<GenerationHistoryQuery>,
        }),
        "get_generation_record" => invoke_ret!(state, args, ops::get_generation_record, { record_id: String }),
        "delete_generation_record" => invoke_ret!(state, args, ops::delete_generation_record, {
            record_id: String,
            #[serde(default)] delete_file: Option<bool>,
        }),
        "delete_generation_records" => invoke_ret!(state, args, ops::delete_generation_records, {
            record_ids: Vec<String>,
            #[serde(default)] delete_file: Option<bool>,
        }),
        "clear_failed_generation_records" => to_val(ops::clear_failed_generation_records(state).await?),

        other => Err(AppError::msg(format!("未知 WebUI 命令: {other}"))),
    }
}
