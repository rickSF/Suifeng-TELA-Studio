// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! Tauri 2 桌面端 IPC 命令薄封装（全部透传至 commands::ops）

use tauri::State;

use crate::commands::{
    kit::{KitStatus, PromptOptimizeResponse},
    studio_media::{StudioMediaRequest, StudioMediaResult},
    ops, AppState, BootstrapInfo, CleanupCachesResult, HistoryAssetItem, ImportedMediaResponse,
    LicenseBundle, ProbedAudioInfo, ServerDirListing, StorageDiagnostics,
};
use crate::error::AppResult;
use crate::history::{GenerationHistoryPage, GenerationHistoryQuery, GenerationRecord};
use crate::mcp::server::McpStatus;
use crate::media::ffmpeg::DetectShotsResponse;
use crate::models::{ModelPackInfo, ModelsStorageSummary};
use crate::paths::AppConfig;
use crate::project::types::{DirectorProject, DirectorProjectSummary, DirectorSourceClip};
use crate::quick_lab::{self, QuickImageRequest, QuickOutputItem, QuickVideoRequest};
use crate::tela::client::{RefModInfo, WorkshopImageRequest, WorkshopImageResponse};
use crate::tela::doctor::DoctorReport;
use crate::tela::supervisor::EngineStatus;

#[tauri::command]
pub async fn get_bootstrap_info(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> AppResult<BootstrapInfo> {
    let info = ops::get_bootstrap_info(&state).await?;
    // A report is produced only when the embedded frontend reaches the IPC bridge.
    // Never serialize BootstrapInfo itself: it contains media and MCP credentials.
    if crate::kit_smoke() {
        let kit = ops::get_kit_status(&state).await?;
        let report = serde_json::json!({
            "frontend": true,
            "doctor": &info.doctor,
            "kit": kit,
        });
        std::fs::write(
            state.paths.logs_dir.join("kit-smoke.json"),
            serde_json::to_vec_pretty(&report)?,
        )?;
        app.exit(0);
    }
    Ok(info)
}
#[tauri::command]
pub async fn run_doctor(state: State<'_, AppState>) -> AppResult<DoctorReport> {
    ops::run_doctor(&state).await
}
#[tauri::command]
pub async fn get_config(state: State<'_, AppState>) -> AppResult<AppConfig> {
    ops::get_config(&state).await
}
#[tauri::command]
pub async fn save_config(state: State<'_, AppState>, config: AppConfig) -> AppResult<AppConfig> {
    ops::save_config(&state, config).await
}
#[tauri::command]
pub async fn mcp_get_status(state: State<'_, AppState>) -> AppResult<McpStatus> {
    ops::mcp_get_status(&state).await
}
#[tauri::command]
pub async fn mcp_set_enabled(state: State<'_, AppState>, enabled: bool) -> AppResult<McpStatus> {
    ops::mcp_set_enabled(&state, enabled).await
}
#[tauri::command]
pub async fn mcp_set_port(state: State<'_, AppState>, port: u16) -> AppResult<McpStatus> {
    ops::mcp_set_port(&state, port).await
}
#[tauri::command]
pub async fn mcp_set_access_mode(
    state: State<'_, AppState>,
    access_mode: String,
) -> AppResult<McpStatus> {
    ops::mcp_set_access_mode(&state, access_mode).await
}
#[tauri::command]
pub async fn mcp_regenerate_token(state: State<'_, AppState>) -> AppResult<McpStatus> {
    ops::mcp_regenerate_token(&state).await
}
#[tauri::command]
pub async fn engine_start(state: State<'_, AppState>) -> AppResult<EngineStatus> {
    ops::engine_start(&state).await
}
#[tauri::command]
pub async fn engine_restart(state: State<'_, AppState>) -> AppResult<EngineStatus> {
    ops::engine_restart(&state).await
}
#[tauri::command]
pub async fn engine_stop(state: State<'_, AppState>) -> AppResult<EngineStatus> {
    ops::engine_stop(&state).await
}
#[tauri::command]
pub async fn engine_status(state: State<'_, AppState>) -> AppResult<EngineStatus> {
    ops::engine_status(&state).await
}
#[tauri::command]
pub async fn engine_free_vram(state: State<'_, AppState>) -> AppResult<EngineStatus> {
    ops::engine_free_vram(&state).await
}
#[tauri::command]
pub async fn list_projects(state: State<'_, AppState>) -> AppResult<Vec<DirectorProjectSummary>> {
    ops::list_projects(&state).await
}
#[tauri::command]
pub async fn get_project(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<DirectorProject> {
    ops::get_project(&state, project_id).await
}
#[tauri::command]
pub async fn create_project(
    state: State<'_, AppState>,
    title: Option<String>,
    template: Option<String>,
    aspect_ratio: Option<String>,
) -> AppResult<DirectorProject> {
    ops::create_project(&state, title, template, aspect_ratio).await
}
#[tauri::command]
pub async fn rename_project(
    state: State<'_, AppState>,
    project_id: String,
    title: String,
) -> AppResult<DirectorProjectSummary> {
    ops::rename_project(&state, project_id, title).await
}
#[tauri::command]
pub async fn duplicate_project(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<DirectorProject> {
    ops::duplicate_project(&state, project_id).await
}
#[tauri::command]
pub async fn open_project_folder(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<()> {
    ops::open_project_folder(&state, project_id).await
}
#[tauri::command]
pub async fn save_project(
    state: State<'_, AppState>,
    project: DirectorProject,
) -> AppResult<DirectorProject> {
    ops::save_project(&state, project).await
}
#[tauri::command]
pub async fn delete_project(state: State<'_, AppState>, project_id: String) -> AppResult<()> {
    ops::delete_project(&state, project_id).await
}
#[tauri::command]
pub async fn import_project_media(
    state: State<'_, AppState>,
    project_id: String,
    source_path: String,
    kind: String,
) -> AppResult<ImportedMediaResponse> {
    ops::import_project_media(&state, project_id, source_path, kind).await
}
#[tauri::command]
pub async fn import_project_media_from_rel(
    state: State<'_, AppState>,
    project_id: String,
    source_rel_path: String,
    kind: String,
) -> AppResult<ImportedMediaResponse> {
    ops::import_project_media_from_rel(&state, project_id, source_rel_path, kind).await
}
#[tauri::command]
pub async fn probe_project_audio(
    state: State<'_, AppState>,
    rel_path: String,
) -> AppResult<ProbedAudioInfo> {
    ops::probe_project_audio(&state, rel_path).await
}
#[tauri::command]
pub async fn import_source_clip(
    state: State<'_, AppState>,
    project_id: String,
    source_path: String,
) -> AppResult<DirectorSourceClip> {
    ops::import_source_clip(&state, project_id, source_path).await
}
#[tauri::command]
pub async fn import_source_clip_from_rel(
    state: State<'_, AppState>,
    project_id: String,
    source_rel_path: String,
) -> AppResult<DirectorSourceClip> {
    ops::import_source_clip_from_rel(&state, project_id, source_rel_path).await
}
#[tauri::command]
pub async fn list_history_assets(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> AppResult<Vec<HistoryAssetItem>> {
    ops::list_history_assets(&state, limit).await
}
#[tauri::command]
pub async fn save_shot_mask_png(
    state: State<'_, AppState>,
    project_id: String,
    png_bytes: Vec<u8>,
) -> AppResult<String> {
    ops::save_shot_mask_png(&state, project_id, png_bytes).await
}
#[tauri::command]
pub async fn remove_project_file(
    state: State<'_, AppState>,
    project_id: String,
    rel_path: String,
) -> AppResult<()> {
    ops::remove_project_file(&state, project_id, rel_path).await
}
#[tauri::command]
pub async fn delete_shot_take(
    state: State<'_, AppState>,
    project_id: String,
    shot_id: String,
    take_id: String,
) -> AppResult<DirectorProject> {
    ops::delete_shot_take(&state, project_id, shot_id, take_id).await
}
#[tauri::command]
pub async fn capture_video_frame(
    state: State<'_, AppState>,
    project_id: String,
    video_rel_path: String,
    time_sec: f64,
) -> AppResult<ImportedMediaResponse> {
    ops::capture_video_frame(&state, project_id, video_rel_path, time_sec).await
}
#[tauri::command]
pub async fn extract_video_audio(
    state: State<'_, AppState>,
    project_id: String,
    video_rel_path: String,
) -> AppResult<ImportedMediaResponse> {
    ops::extract_video_audio(&state, project_id, video_rel_path).await
}
#[tauri::command]
pub async fn detect_video_scenes(
    state: State<'_, AppState>,
    video_rel_path: String,
    threshold: Option<f64>,
    min_scene_sec: Option<f64>,
) -> AppResult<DetectShotsResponse> {
    ops::detect_video_scenes(&state, video_rel_path, threshold, min_scene_sec).await
}
#[tauri::command]
pub async fn export_project_movie(
    state: State<'_, AppState>,
    project_id: String,
    out_path: Option<String>,
    scale_mode: Option<String>,
    mute_audio: Option<bool>,
    upscaler: Option<String>,
) -> AppResult<String> {
    ops::export_project_movie(&state, project_id, out_path, scale_mode, mute_audio, upscaler).await
}
#[tauri::command]
pub async fn export_project_pack(
    state: State<'_, AppState>,
    project_id: String,
    out_zip_path: String,
) -> AppResult<String> {
    ops::export_project_pack(&state, project_id, out_zip_path).await
}
#[tauri::command]
pub async fn import_project_pack(
    state: State<'_, AppState>,
    zip_path: String,
) -> AppResult<DirectorProject> {
    ops::import_project_pack(&state, zip_path).await
}
#[tauri::command]
pub async fn run_director_shot(
    state: State<'_, AppState>,
    project_id: String,
    shot_id: String,
    snapshot: Option<DirectorProject>,
) -> AppResult<DirectorProject> {
    if snapshot.is_some() {
        let cfg = state.config.read().await.clone();
        return crate::tela::client::render_director_snapshot(
            &state.events, &state.paths, &state.media_server, &state.supervisor,
            &state.render_ctrl, &cfg, &project_id, &shot_id, "director_shot", snapshot,
        ).await;
    }
    ops::run_director_shot(&state, project_id, shot_id).await
}
#[tauri::command]
pub async fn run_director_batch(
    state: State<'_, AppState>,
    project_id: String,
    shot_ids: Vec<String>,
) -> AppResult<DirectorProject> {
    ops::run_director_batch(&state, project_id, shot_ids).await
}
#[tauri::command]
pub async fn cancel_render_jobs(state: State<'_, AppState>) -> AppResult<()> {
    ops::cancel_render_jobs(&state).await
}
#[tauri::command]
pub async fn upscale_shot_take(
    state: State<'_, AppState>,
    project_id: String,
    shot_id: String,
    take_id: String,
    upscaler: String,
) -> AppResult<DirectorProject> {
    ops::upscale_shot_take(&state, project_id, shot_id, take_id, upscaler).await
}
#[tauri::command]
pub async fn generate_workshop_image(
    state: State<'_, AppState>,
    request: WorkshopImageRequest,
) -> AppResult<WorkshopImageResponse> {
    ops::generate_workshop_image(&state, request).await
}
#[tauri::command]
pub async fn create_refmod(
    state: State<'_, AppState>,
    name: String,
    ref_rel_paths: Vec<String>,
    description: Option<String>,
) -> AppResult<String> {
    ops::create_refmod(&state, name, ref_rel_paths, description).await
}
#[tauri::command]
pub async fn list_refmods(state: State<'_, AppState>) -> AppResult<Vec<String>> {
    ops::list_refmods(&state).await
}
#[tauri::command]
pub async fn list_refmod_infos(state: State<'_, AppState>) -> AppResult<Vec<RefModInfo>> {
    ops::list_refmod_infos(&state).await
}
#[tauri::command]
pub async fn set_refmod_thumb(
    state: State<'_, AppState>,
    name: String,
    source_rel_path: String,
) -> AppResult<RefModInfo> {
    ops::set_refmod_thumb(&state, name, source_rel_path).await
}
#[tauri::command]
pub async fn delete_refmod(state: State<'_, AppState>, name: String) -> AppResult<()> {
    ops::delete_refmod(&state, name).await
}
#[tauri::command]
pub async fn list_model_packs(state: State<'_, AppState>) -> AppResult<Vec<ModelPackInfo>> {
    ops::list_model_packs(&state).await
}
#[tauri::command]
pub async fn download_model_pack(state: State<'_, AppState>, pack_id: String) -> AppResult<()> {
    ops::download_model_pack(&state, pack_id).await
}
#[tauri::command]
pub async fn download_model_file(
    state: State<'_, AppState>,
    pack_id: String,
    file_id: String,
) -> AppResult<()> {
    ops::download_model_file(&state, pack_id, file_id).await
}
#[tauri::command]
pub async fn cancel_model_download(
    state: State<'_, AppState>,
    pack_id: String,
) -> AppResult<()> {
    ops::cancel_model_download(&state, pack_id).await
}
#[tauri::command]
pub async fn delete_model_file(state: State<'_, AppState>, dest_rel: String) -> AppResult<()> {
    ops::delete_model_file(&state, dest_rel).await
}
#[tauri::command]
pub async fn get_models_storage_summary(
    state: State<'_, AppState>,
) -> AppResult<ModelsStorageSummary> {
    ops::get_models_storage_summary(&state).await
}
#[tauri::command]
pub async fn get_storage_diagnostics(
    state: State<'_, AppState>,
) -> AppResult<StorageDiagnostics> {
    ops::get_storage_diagnostics(&state).await
}
#[tauri::command]
pub async fn cleanup_temp_caches(
    state: State<'_, AppState>,
    stop_engine_first: Option<bool>,
) -> AppResult<CleanupCachesResult> {
    ops::cleanup_temp_caches(&state, stop_engine_first).await
}
#[tauri::command]
pub async fn browse_server_dir(
    state: State<'_, AppState>,
    path: Option<String>,
) -> AppResult<ServerDirListing> {
    ops::browse_server_dir(&state, path).await
}
#[tauri::command]
pub async fn read_license_notices(state: State<'_, AppState>) -> AppResult<LicenseBundle> {
    ops::read_license_notices(&state).await
}
#[tauri::command]
pub async fn open_path_in_os(path: String) -> AppResult<()> {
    ops::open_path_in_os(path).await
}
#[tauri::command]
pub async fn reveal_path_in_os(path: String) -> AppResult<()> {
    ops::reveal_path_in_os(path).await
}
#[tauri::command]
pub async fn reveal_project_file(
    state: State<'_, AppState>,
    rel_path: String,
) -> AppResult<()> {
    ops::reveal_project_file(&state, rel_path).await
}
#[tauri::command]
pub async fn list_quick_outputs(state: State<'_, AppState>) -> AppResult<Vec<QuickOutputItem>> {
    ops::list_quick_outputs(&state).await
}
#[tauri::command]
pub async fn delete_quick_output(state: State<'_, AppState>, item_id: String) -> AppResult<()> {
    ops::delete_quick_output(&state, item_id).await
}
#[tauri::command]
pub async fn stage_quick_input(
    state: State<'_, AppState>,
    source_path: String,
) -> AppResult<String> {
    ops::stage_quick_input(&state, source_path).await
}
#[tauri::command]
pub async fn list_generation_history(
    state: State<'_, AppState>,
    query: Option<GenerationHistoryQuery>,
) -> AppResult<GenerationHistoryPage> {
    ops::list_generation_history(&state, query).await
}
#[tauri::command]
pub async fn get_generation_record(
    state: State<'_, AppState>,
    record_id: String,
) -> AppResult<GenerationRecord> {
    ops::get_generation_record(&state, record_id).await
}
#[tauri::command]
pub async fn delete_generation_record(
    state: State<'_, AppState>,
    record_id: String,
    delete_file: Option<bool>,
) -> AppResult<bool> {
    ops::delete_generation_record(&state, record_id, delete_file).await
}

#[tauri::command]
pub async fn delete_generation_records(
    state: State<'_, AppState>,
    record_ids: Vec<String>,
    delete_file: Option<bool>,
) -> AppResult<usize> {
    ops::delete_generation_records(&state, record_ids, delete_file).await
}
#[tauri::command]
pub async fn clear_failed_generation_records(state: State<'_, AppState>) -> AppResult<usize> {
    ops::clear_failed_generation_records(&state).await
}
#[tauri::command]
pub async fn import_local_refmod(state: State<'_, AppState>, path:String,name:String) -> AppResult<String>{
    super::creative::import_local_card(&state.paths,std::path::Path::new(&path),&name)
}
#[tauri::command]
pub async fn run_creative_tool(state: State<'_, AppState>, request: super::CreativeRequest) -> AppResult<serde_json::Value> {
    ops::run_creative_tool(&state, request).await
}
#[tauri::command]
pub async fn quick_run_video(
    state: State<'_, AppState>,
    request: QuickVideoRequest,
) -> AppResult<QuickOutputItem> {
    ops::quick_run_video(&state, request).await
}
#[tauri::command]
pub async fn quick_run_image(
    state: State<'_, AppState>,
    request: QuickImageRequest,
) -> AppResult<QuickOutputItem> {
    ops::quick_run_image(&state, request).await
}
#[tauri::command]
pub async fn quick_upscale_video(
    state: State<'_, AppState>,
    source_path: String,
    upscaler: String,
    prompt: Option<String>,
    denoise: Option<f64>,
    options: Option<quick_lab::QuickUpscaleOptions>,
) -> AppResult<QuickOutputItem> {
    ops::quick_upscale_video(&state, source_path, upscaler, prompt, denoise, options).await
}
#[tauri::command]
pub async fn promote_quick_to_project(
    state: State<'_, AppState>,
    item_id: String,
) -> AppResult<DirectorProject> {
    ops::promote_quick_to_project(&state, item_id).await
}

#[tauri::command]
pub async fn get_kit_status(state: State<'_, AppState>) -> AppResult<KitStatus> {
    ops::get_kit_status(&state).await
}

#[tauri::command]
pub async fn create_mv_project(
    state: State<'_, AppState>,
    request: ops::MvRequest,
) -> AppResult<DirectorProject> {
    ops::create_mv_project(&state, request).await
}

#[tauri::command]
pub async fn list_studio_media(state: State<'_, AppState>) -> AppResult<Vec<StudioMediaResult>> {
    ops::list_studio_media(&state).await
}

#[tauri::command]
pub async fn run_studio_media(state: State<'_, AppState>, request: StudioMediaRequest) -> AppResult<StudioMediaResult> {
    ops::run_studio_media(&state, request).await
}

#[tauri::command]
pub async fn optimize_prompt(
    state: State<'_, AppState>,
    prompt: String,
    action: Option<String>,
    language: Option<String>,
    kind: Option<String>,
    video: Option<ops::VideoContext>,
    image: Option<ops::ImageContext>,
    magi_frame: Option<[u32; 3]>,
) -> AppResult<PromptOptimizeResponse> {
    ops::optimize_prompt(&state, prompt, action, language, kind, video, image, magi_frame).await
}
