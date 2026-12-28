//! 导演台分镜渲染、批量渲染、取消作业、Take 超清、工作坊生图与 RefMod 角色卡命令

use crate::commands::AppState;
use crate::error::AppResult;
use crate::project::store;
use crate::project::types::DirectorProject;
use crate::tela::client::{self, WorkshopImageRequest, WorkshopImageResponse};

pub async fn run_director_shot(
    state: &AppState,
    project_id: String,
    shot_id: String,
) -> AppResult<DirectorProject> {
    crate::commands::release_before_gpu_work().await;
    let cfg = state.config.read().await.clone();
    client::render_director_shot(
        &state.events,
        &state.paths,
        &state.media_server,
        &state.supervisor,
        &state.render_ctrl,
        &cfg,
        &project_id,
        &shot_id,
    )
    .await
}

pub async fn run_director_batch(
    state: &AppState,
    project_id: String,
    shot_ids: Vec<String>,
) -> AppResult<DirectorProject> {
    crate::commands::release_before_gpu_work().await;
    let cfg = state.config.read().await.clone();
    let mut latest = store::get_project(&state.paths, &project_id)?;
    for (idx, sid) in shot_ids.into_iter().enumerate() {
        if idx > 0 && state.render_ctrl.is_cancelled() {
            break;
        }
        latest = client::render_director_shot(
            &state.events,
            &state.paths,
            &state.media_server,
            &state.supervisor,
            &state.render_ctrl,
            &cfg,
            &project_id,
            &sid,
        )
        .await?;
    }
    Ok(latest)
}

pub async fn cancel_render_jobs(state: &AppState) -> AppResult<()> {
    if let Some(job_id) = state.render_ctrl.cancel().await {
        if let Some((port, api_key)) = state.supervisor.connection_info().await {
            let url = format!("http://127.0.0.1:{port}/v1/videos/{job_id}");
            let _ = state
                .supervisor
                .http()
                .delete(&url)
                .header("Authorization", format!("Bearer {api_key}"))
                .send()
                .await;
        }
    }
    Ok(())
}

pub async fn upscale_shot_take(
    state: &AppState,
    project_id: String,
    shot_id: String,
    take_id: String,
    upscaler: String,
) -> AppResult<DirectorProject> {
    crate::commands::release_before_gpu_work().await;
    let cfg = state.config.read().await.clone();
    client::upscale_shot_take(
        &state.events,
        &state.paths,
        &state.media_server,
        &state.supervisor,
        &state.render_ctrl,
        &cfg,
        &project_id,
        &shot_id,
        &take_id,
        &upscaler,
    )
    .await
}

pub async fn generate_workshop_image(
    state: &AppState,
    request: WorkshopImageRequest,
) -> AppResult<WorkshopImageResponse> {
    crate::commands::release_before_gpu_work().await;
    let cfg = state.config.read().await.clone();
    client::generate_workshop_image(
        Some(&state.events),
        &state.paths,
        &state.media_server,
        &state.supervisor,
        &state.render_ctrl,
        &cfg,
        request,
    )
    .await
}

pub async fn create_refmod(
    state: &AppState,
    name: String,
    ref_rel_paths: Vec<String>,
    description: Option<String>,
) -> AppResult<String> {
    let cfg = state.config.read().await.clone();
    client::create_refmod(
        &state.paths,
        &state.render_ctrl,
        &cfg,
        &name,
        &ref_rel_paths,
        description.as_deref(),
    )
    .await
}

pub async fn list_refmods(state: &AppState) -> AppResult<Vec<String>> {
    let cfg = state.config.read().await.clone();
    state.supervisor.list_refmods(&cfg).await
}

pub async fn list_refmod_infos(state: &AppState) -> AppResult<Vec<client::RefModInfo>> {
    let cfg = state.config.read().await.clone();
    Ok(client::list_refmod_infos(&state.paths, &cfg))
}

pub async fn set_refmod_thumb(
    state: &AppState,
    name: String,
    source_rel_path: String,
) -> AppResult<client::RefModInfo> {
    let cfg = state.config.read().await.clone();
    client::set_refmod_thumb(&state.paths, &cfg, &name, &source_rel_path).await
}

pub async fn delete_refmod(state: &AppState, name: String) -> AppResult<()> {
    client::delete_refmod(&state.paths, &name)
}

