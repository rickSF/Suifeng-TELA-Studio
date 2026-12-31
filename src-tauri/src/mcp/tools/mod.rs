//! TELA Studio MCP 工具注册表与领域分发器
//!
//! 职责拆分：
//! - specs: 全部 41 个 MCP 工具的 JSON Schema 注册表与权限过滤
//! - helpers: 参数读取、远程媒体 URL 拉取与 @别名 归一化
//! - diagnostics: 分镜补丁应用、静态工程预检与 AI 摘要构造
//! - system: 系统状态、模型目录、配置、引擎控制、存储维护与角色卡
//! - media: 视觉审片、素材检索、抽帧/音轨提取与场景切镜
//! - director_crud: 导演项目 CRUD、资产池与分镜编排
//! - director_render: 导演预检、渲染/超清、混音导出、工作坊生图、Take 与音轨管理
//! - quick: 快速创作视频/图像/超清与全客户端生成历史查询

mod diagnostics;
mod director_crud;
mod director_render;
mod helpers;
mod media;
mod quick;
mod specs;
mod system;

#[cfg(test)]
mod tests;

use std::sync::Arc;

use serde_json::{json, Value};
use tokio::sync::RwLock;

use crate::error::{AppError, AppResult};
use crate::events::AppEventSink;
use crate::media::server::LocalMediaServer;
use crate::paths::{AppConfig, AppPaths};
use crate::project::store;
use crate::tela::client::RenderController;
use crate::tela::supervisor::TelaSupervisor;

use crate::mcp::access::{is_tool_allowed, not_allowed_message, McpAccessMode, ToolRisk};
use crate::mcp::tasks::McpTaskRegistry;

pub use diagnostics::{build_project_diagnostics, summarize_project_for_agent};
pub use helpers::normalize_prompt_alias_mentions;
pub use specs::{all_tool_specs, count_tools, list_visible_tools_json};

use director_crud::{
    tool_director_arrange_shots, tool_director_create_project, tool_director_delete_project,
    tool_director_duplicate_project, tool_director_export_pack, tool_director_get_project,
    tool_director_import_pack, tool_director_list_projects, tool_director_manage_assets,
    tool_director_update_project,
};
use director_render::{
    tool_director_export_movie, tool_director_manage_audio_tracks, tool_director_manage_takes,
    tool_director_render_shot, tool_director_upscale_take, tool_director_validate_project,
    tool_generate_workshop_image,
};
use media::{
    tool_capture_video_frame, tool_detect_video_scenes, tool_extract_audio, tool_inspect_media,
    tool_list_assets,
};
use quick::{
    tool_history_clear_failed, tool_history_delete, tool_history_get, tool_history_list,
    tool_list_quick_outputs, tool_quick_delete_output, tool_quick_promote_to_project,
    tool_quick_run_image, tool_quick_run_video, tool_quick_upscale_video,
};
use system::{
    tool_cancel_render, tool_cleanup_caches, tool_create_refmod, tool_delete_refmod,
    tool_engine_control, tool_get_config, tool_get_storage_diagnostics, tool_get_system_status,
    tool_get_task_status, tool_list_model_packs, tool_list_models, tool_update_config,
};

/// 支持 `async: true` 后台执行及 SSE keepalive 保活的耗时 GPU/FFmpeg 工具清单
pub const ASYNC_CAPABLE_TOOLS: &[&str] = &[
    "tela_quick_run_video",
    "tela_quick_run_image",
    "tela_quick_upscale_video",
    "tela_director_render_shot",
    "tela_director_upscale_take",
    "tela_director_export_movie",
    "tela_generate_workshop_image",
    "tela_create_refmod",
];

pub fn is_long_running_tool(name: &str) -> bool {
    ASYNC_CAPABLE_TOOLS.contains(&name)
}

/// MCP 工具执行共享上下文（可脱离 Tauri State 直接用于单元测试）
#[derive(Clone)]
pub struct McpContext {
    pub app: Option<AppEventSink>,
    pub paths: AppPaths,
    pub config: Arc<RwLock<AppConfig>>,
    pub media_server: Option<LocalMediaServer>,
    pub supervisor: Arc<TelaSupervisor>,
    pub render_ctrl: Arc<RenderController>,
    pub tasks: Arc<McpTaskRegistry>,
}

impl McpContext {
    pub fn emit_projects_changed(&self, project_id: Option<&str>) {
        if let Some(app) = &self.app {
            app.emit(
                "tela://projects-changed",
                json!({
                    "projectId": project_id,
                    "source": "mcp",
                    "ts": store::now_ms()
                }),
            );
        }
    }
}

pub struct McpToolSpec {
    pub name: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    pub risk: ToolRisk,
    pub input_schema: Value,
}

pub struct McpToolOutput {
    pub data: Value,
    /// 临时多模态预览图片块（仅传输给调用方 AI 审片，绝不落盘或写入工程 JSON）
    pub images: Vec<(String, String)>, // (mime_type, base64_data)
}

impl McpToolOutput {
    pub(super) fn json(data: Value) -> Self {
        Self {
            data,
            images: Vec::new(),
        }
    }
}


pub async fn dispatch_tool(
    ctx: &McpContext,
    mode: McpAccessMode,
    name: &str,
    args: &Value,
) -> Result<McpToolOutput, String> {
    let spec = all_tool_specs()
        .into_iter()
        .find(|s| s.name == name)
        .ok_or_else(|| format!("未知工具: {name}"))?;

    if !is_tool_allowed(spec.risk, mode) {
        return Err(not_allowed_message(name, spec.risk));
    }

    let wants_async = args
        .get("async")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if wants_async && is_long_running_tool(name) {
        let task_id = ctx.tasks.create(name).await;
        let ctx_bg = ctx.clone();
        let tool_name = name.to_string();
        let mut clean_args = args.clone();
        if let Some(obj) = clean_args.as_object_mut() {
            obj.remove("async");
        }
        let tid = task_id.clone();
        tokio::spawn(async move {
            match dispatch_tool_inner(&ctx_bg, &tool_name, &clean_args, Some(&tid)).await {
                Ok(out) => ctx_bg.tasks.finish_ok(&tid, out.data).await,
                Err(err) => ctx_bg.tasks.finish_err(&tid, err.to_string()).await,
            }
        });
        return Ok(McpToolOutput::json(json!({
            "ok": true,
            "async": true,
            "taskId": task_id,
            "tool": name,
            "status": "running",
            "message": "任务已提交后台异步执行，请调用 tela_get_task_status 轮询（状态枚举：running / succeeded / failed）"
        })));
    }

    dispatch_tool_inner(ctx, name, args, None)
        .await
        .map_err(|e| e.to_string())
}

async fn dispatch_tool_inner(
    ctx: &McpContext,
    name: &str,
    args: &Value,
    task_id: Option<&str>,
) -> AppResult<McpToolOutput> {
    match name {
        "tela_get_system_status" => tool_get_system_status(ctx).await,
        "tela_list_models" => tool_list_models(ctx, args).await,
        "tela_list_model_packs" => tool_list_model_packs(ctx).await,
        "tela_get_config" => tool_get_config(ctx).await,
        "tela_update_config" => tool_update_config(ctx, args).await,
        "tela_engine_control" => tool_engine_control(ctx, args).await,
        "tela_cancel_render" => tool_cancel_render(ctx).await,
        "tela_get_task_status" => tool_get_task_status(ctx, args).await,
        "tela_get_storage_diagnostics" => tool_get_storage_diagnostics(ctx).await,
        "tela_cleanup_caches" => tool_cleanup_caches(ctx, args).await,
        "tela_inspect_media" => tool_inspect_media(ctx, args).await,
        "tela_list_assets" => tool_list_assets(ctx, args).await,
        "tela_capture_video_frame" => tool_capture_video_frame(ctx, args).await,
        "tela_extract_audio" => tool_extract_audio(ctx, args).await,
        "tela_detect_video_scenes" => tool_detect_video_scenes(ctx, args).await,
        "tela_create_refmod" => tool_create_refmod(ctx, args).await,
        "tela_delete_refmod" => tool_delete_refmod(ctx, args).await,
        "tela_history_list" => tool_history_list(ctx, args).await,
        "tela_history_get" => tool_history_get(ctx, args).await,
        "tela_history_delete" => tool_history_delete(ctx, args).await,
        "tela_history_clear_failed" => tool_history_clear_failed(ctx).await,
        "tela_director_list_projects" => tool_director_list_projects(ctx).await,
        "tela_director_get_project" => tool_director_get_project(ctx, args).await,
        "tela_director_create_project" => tool_director_create_project(ctx, args).await,
        "tela_director_duplicate_project" => tool_director_duplicate_project(ctx, args).await,
        "tela_director_export_pack" => tool_director_export_pack(ctx, args).await,
        "tela_director_import_pack" => tool_director_import_pack(ctx, args).await,
        "tela_director_update_project" => tool_director_update_project(ctx, args).await,
        "tela_director_delete_project" => tool_director_delete_project(ctx, args).await,
        "tela_director_manage_assets" => tool_director_manage_assets(ctx, args).await,
        "tela_director_arrange_shots" => tool_director_arrange_shots(ctx, args).await,
        "tela_director_manage_takes" => tool_director_manage_takes(ctx, args).await,
        "tela_director_manage_audio_tracks" => tool_director_manage_audio_tracks(ctx, args).await,
        "tela_director_validate_project" => tool_director_validate_project(ctx, args).await,
        "tela_director_render_shot" => tool_director_render_shot(ctx, args, task_id).await,
        "tela_director_upscale_take" => tool_director_upscale_take(ctx, args).await,
        "tela_director_export_movie" => tool_director_export_movie(ctx, args).await,
        "tela_generate_workshop_image" => tool_generate_workshop_image(ctx, args).await,
        "tela_quick_run_video" => tool_quick_run_video(ctx, args).await,
        "tela_quick_run_image" => tool_quick_run_image(ctx, args).await,
        "tela_quick_upscale_video" => tool_quick_upscale_video(ctx, args).await,
        "tela_list_quick_outputs" => tool_list_quick_outputs(ctx, args).await,
        "tela_quick_delete_output" => tool_quick_delete_output(ctx, args).await,
        "tela_quick_promote_to_project" => tool_quick_promote_to_project(ctx, args).await,
        _ => Err(AppError::msg(format!("未实现工具: {name}"))),
    }
}

