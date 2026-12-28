//! 快速创作工作坊（视频 / 图像 / 超清 / 转正式项目）与全客户端生成历史账本命令

use crate::commands::AppState;
use crate::error::AppResult;
use crate::history::{self, GenerationHistoryPage, GenerationHistoryQuery, GenerationRecord};
use crate::project::types::DirectorProject;
use crate::quick_lab::{self, QuickImageRequest, QuickOutputItem, QuickVideoRequest};

pub async fn list_quick_outputs(state: &AppState) -> AppResult<Vec<QuickOutputItem>> {
    quick_lab::list_history(&state.paths)
}

pub async fn delete_quick_output(state: &AppState, item_id: String) -> AppResult<()> {
    quick_lab::delete_history_item(&state.paths, &item_id)
}

pub async fn stage_quick_input(state: &AppState, source_path: String) -> AppResult<String> {
    quick_lab::stage_quick_input(&state.paths, &source_path)
}

pub async fn list_generation_history(
    state: &AppState,
    query: Option<GenerationHistoryQuery>,
) -> AppResult<GenerationHistoryPage> {
    history::list_history(&state.paths, query)
}

pub async fn get_generation_record(
    state: &AppState,
    record_id: String,
) -> AppResult<GenerationRecord> {
    history::get_record(&state.paths, &record_id)
}

pub async fn delete_generation_record(
    state: &AppState,
    record_id: String,
    delete_file: Option<bool>,
) -> AppResult<bool> {
    history::delete_record(
        Some(&state.events),
        &state.paths,
        &record_id,
        delete_file.unwrap_or(false),
    )
}

pub async fn delete_generation_records(
    state: &AppState,
    record_ids: Vec<String>,
    delete_file: Option<bool>,
) -> AppResult<usize> {
    history::delete_records(
        Some(&state.events),
        &state.paths,
        &record_ids,
        delete_file.unwrap_or(false),
    )
}

pub async fn clear_failed_generation_records(state: &AppState) -> AppResult<usize> {
    history::clear_failed_records(Some(&state.events), &state.paths)
}

pub async fn quick_run_video(
    state: &AppState,
    request: QuickVideoRequest,
) -> AppResult<QuickOutputItem> {
    crate::commands::release_before_gpu_work().await;
    let cfg = state.config.read().await.clone();
    quick_lab::run_quick_video(
        &state.events,
        &state.paths,
        &state.media_server,
        &state.supervisor,
        &state.render_ctrl,
        &cfg,
        request,
    )
    .await
}

pub async fn quick_run_image(
    state: &AppState,
    request: QuickImageRequest,
) -> AppResult<QuickOutputItem> {
    crate::commands::release_before_gpu_work().await;
    let cfg = state.config.read().await.clone();
    quick_lab::run_quick_image(
        &state.events,
        &state.paths,
        &state.supervisor,
        &state.render_ctrl,
        &cfg,
        request,
    )
    .await
}

pub async fn quick_upscale_video(
    state: &AppState,
    source_path: String,
    upscaler: String,
    prompt: Option<String>,
    denoise: Option<f64>,
    options: Option<quick_lab::QuickUpscaleOptions>,
) -> AppResult<QuickOutputItem> {
    crate::commands::release_before_gpu_work().await;
    let cfg = state.config.read().await.clone();
    let mut opts = options.unwrap_or_default();
    if opts.prompt.is_none() {
        opts.prompt = prompt;
    }
    if opts.denoise.is_none() {
        opts.denoise = denoise;
    }
    quick_lab::run_quick_upscale(
        &state.events,
        &state.paths,
        &state.media_server,
        &state.supervisor,
        &state.render_ctrl,
        &cfg,
        &source_path,
        &upscaler,
        opts,
    )
    .await
}

pub async fn promote_quick_to_project(
    state: &AppState,
    item_id: String,
) -> AppResult<DirectorProject> {
    quick_lab::promote_to_project(&state.paths, &item_id)
}
