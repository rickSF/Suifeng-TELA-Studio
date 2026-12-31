// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
#![recursion_limit = "256"]

#[cfg(feature="desktop")]
mod magi_drop;
pub mod commands;
pub mod compute;
#[cfg(all(feature="desktop", windows))]
mod catalog;
#[cfg(all(feature="desktop",windows))]
mod xgc;
#[cfg(all(feature="desktop", windows))]
mod chenyu;
pub mod error;
pub mod events;
pub mod history;
pub mod mcp;
pub mod media;
pub mod models;
pub mod paths;
pub mod process;
pub mod project;
pub mod quick_lab;
pub mod tela;
#[cfg(feature = "web")]
pub mod web;

#[cfg(feature = "desktop")]
pub(crate) fn kit_smoke() -> bool {
    std::env::args_os().any(|arg| arg == "--kit-smoke")
}

#[cfg(feature = "desktop")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use std::sync::Arc;
    use tauri::Manager;
    use tokio::sync::RwLock;

    use crate::commands::AppState;
    use crate::events::AppEventSink;
    use crate::mcp::server::McpService;
    use crate::mcp::tasks::McpTaskRegistry;
    use crate::mcp::tools::McpContext;
    use crate::media::server::LocalMediaServer;
    use crate::models::manager::ModelDownloadManager;
    use crate::paths::AppPaths;
    use crate::tela::client::RenderController;
    use crate::tela::supervisor::TelaSupervisor;

    let paths = AppPaths::discover().expect("failed to initialize portable paths");
    let config = Arc::new(RwLock::new(paths.load_config()));
    let supervisor = Arc::new(TelaSupervisor::new(paths.clone()));
    let downloader = Arc::new(ModelDownloadManager::new());
    let render_ctrl = Arc::new(RenderController::new());

    let supervisor_for_exit = supervisor.clone();
    let mcp_for_exit: Arc<RwLock<Option<Arc<McpService>>>> = Arc::new(RwLock::new(None));
    let mcp_holder_setup = mcp_for_exit.clone();

    let mut context = tauri::generate_context!();
    if kit_smoke() {
        for window in &mut context.config_mut().app.windows {
            window.visible = false;
            window.focus = false;
            window.skip_taskbar = true;
        }
    }
    let builder = tauri::Builder::default()
        .on_window_event(magi_drop::remember)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let media_server = tauri::async_runtime::block_on(LocalMediaServer::start(&paths))
                .expect("failed to start local media range server");
            let events = AppEventSink::from_tauri(app.handle().clone());

            let mcp_ctx = McpContext {
                app: Some(events.clone()),
                paths: paths.clone(),
                config: config.clone(),
                media_server: Some(media_server.clone()),
                supervisor: supervisor.clone(),
                render_ctrl: render_ctrl.clone(),
                tasks: Arc::new(McpTaskRegistry::new()),
            };
            let mcp_service = Arc::new(McpService::new(mcp_ctx));
            if kit_smoke() {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(45)).await;
                    handle.exit(2);
                });
            } else {
                tauri::async_runtime::block_on(mcp_service.apply_on_startup());
            }
            tauri::async_runtime::block_on(async {
                *mcp_holder_setup.write().await = Some(mcp_service.clone());
            });

            app.manage(AppState {
                paths: paths.clone(),
                config: config.clone(),
                media_server,
                supervisor: supervisor.clone(),
                downloader: downloader.clone(),
                render_ctrl: render_ctrl.clone(),
                mcp_service,
                events,
            });
            Ok(())
        })
        ;
    macro_rules! handlers {
        ($($extra:path,)*) => {tauri::generate_handler![magi_drop::take_magi_drop,
            $($extra,)*
            compute::compute_control,
            commands::get_bootstrap_info,
            commands::run_doctor,
            commands::get_config,
            commands::save_config,
            commands::mcp_get_status,
            commands::mcp_set_enabled,
            commands::mcp_set_port,
            commands::mcp_set_access_mode,
            commands::mcp_regenerate_token,
            commands::engine_start,
            commands::engine_restart,
            commands::engine_stop,
            commands::engine_status,
            commands::engine_free_vram,
            commands::list_projects,
            commands::get_project,
            commands::create_project,
            commands::rename_project,
            commands::duplicate_project,
            commands::open_project_folder,
            commands::save_project,
            commands::delete_project,
            commands::import_project_media,
            commands::import_project_media_from_rel,
            commands::probe_project_audio,
            commands::import_source_clip,
            commands::import_source_clip_from_rel,
            commands::list_history_assets,
            commands::save_shot_mask_png,
            commands::remove_project_file,
            commands::delete_shot_take,
            commands::capture_video_frame,
            commands::extract_video_audio,
            commands::detect_video_scenes,
            commands::export_project_movie,
            commands::export_project_pack,
            commands::import_project_pack,
            commands::run_director_shot,
            commands::run_director_batch,
            commands::cancel_render_jobs,
            commands::upscale_shot_take,
            commands::generate_workshop_image,
            commands::create_refmod,
            commands::list_refmods,
            commands::list_refmod_infos,
            commands::set_refmod_thumb,
            commands::delete_refmod,
            commands::list_model_packs,
            commands::download_model_pack,
            commands::download_model_file,
            commands::cancel_model_download,
            commands::delete_model_file,
            commands::get_models_storage_summary,
            commands::get_storage_diagnostics,
            commands::cleanup_temp_caches,
            commands::browse_server_dir,
            commands::read_license_notices,
            commands::open_path_in_os,
            commands::reveal_path_in_os,
            commands::reveal_project_file,
            commands::list_quick_outputs,
            commands::delete_quick_output,
            commands::stage_quick_input,
            commands::import_local_refmod,
            commands::run_creative_tool,
            commands::quick_run_video,
            commands::quick_run_image,
            commands::quick_upscale_video,
            commands::promote_quick_to_project,
            commands::list_generation_history,
            commands::get_generation_record,
            commands::delete_generation_record,
            commands::delete_generation_records,
            commands::clear_failed_generation_records,
            commands::get_kit_status,
            commands::create_mv_project,
            commands::list_studio_media,
            commands::run_studio_media,
            commands::optimize_prompt,
        ]}; }
    #[cfg(windows)]
    let builder=builder.invoke_handler(handlers![xgc::xgc_control, chenyu::chenyu_control, catalog::cloud_catalog,]);
    #[cfg(not(windows))]
    let builder=builder.invoke_handler(handlers![]);
    builder.build(context)
        .expect("error while building TELA Studio")
        .run(move |_app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                tauri::async_runtime::block_on(async {
                    if let Some(mcp) = mcp_for_exit.read().await.clone() {
                        mcp.stop().await;
                    }
                    commands::shutdown_llama().await;
                    supervisor_for_exit.stop().await;
                });
            }
        });
}
