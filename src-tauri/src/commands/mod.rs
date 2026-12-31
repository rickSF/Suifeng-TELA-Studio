// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! 平台无关核心命令层（桌面端 Tauri IPC 与云端 WebUI HTTP 共用同一套业务入口）

mod creative;
pub use creative::CreativeRequest;
mod h3;
mod kit;
mod studio_media;
mod mv;
mod models;
mod project;
mod quick;
mod render;
mod system;

pub(crate) use kit::{release_before_gpu_work, shutdown_llama};

#[cfg(feature = "desktop")]
mod tauri_cmds;

use std::sync::Arc;

use serde::Serialize;
use tokio::sync::RwLock;

use crate::events::AppEventSink;
use crate::mcp::server::McpService;
use crate::media::ffmpeg::ProbedVideoInfo;
use crate::media::server::LocalMediaServer;
use crate::models::ModelDownloadManager;
use crate::paths::{AppConfig, AppPaths, AppPathsInfo};
use crate::project::types::DirectorMediaRef;
use crate::tela::client::RenderController;
use crate::tela::doctor::DoctorReport;
use crate::tela::supervisor::{EngineStatus, TelaSupervisor};

pub(crate) use project::collect_history_assets;
pub(crate) use system::{cleanup_temp_caches_impl, compute_storage_diagnostics};

pub struct AppState {
    pub paths: AppPaths,
    pub config: Arc<RwLock<AppConfig>>,
    pub media_server: LocalMediaServer,
    pub supervisor: Arc<TelaSupervisor>,
    pub downloader: Arc<ModelDownloadManager>,
    pub render_ctrl: Arc<RenderController>,
    pub mcp_service: Arc<McpService>,
    pub events: AppEventSink,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapInfo {
    pub paths: AppPathsInfo,
    pub config: AppConfig,
    pub media_base_url: String,
    pub media_token: String,
    pub doctor: DoctorReport,
    pub engine: EngineStatus,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedMediaResponse {
    pub media: DirectorMediaRef,
    pub url: String,
    pub thumb_rel_path: Option<String>,
    pub thumb_url: Option<String>,
    pub probed: Option<ProbedVideoInfo>,
    pub audio_peaks: Option<Vec<f32>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbedAudioInfo {
    pub duration_sec: f64,
    pub peaks: Vec<f32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryAssetItem {
    pub id: String,
    pub media_type: String, // "image" | "video" | "audio"
    pub rel_path: String,
    pub thumb_rel_path: Option<String>,
    pub filename: String,
    pub source_label: String,
    pub subtitle: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseBundle {
    pub tela_license: String,
    pub third_party_notices: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageDiagnostics {
    pub disk_total_bytes: Option<u64>,
    pub disk_avail_bytes: Option<u64>,
    pub models_bytes: u64,
    pub spill_bytes: u64,
    pub cache_bytes: u64,
    pub preview_bytes: u64,
    pub uploads_bytes: u64,
    pub reclaimable_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupCachesResult {
    pub freed_bytes: u64,
    pub stopped_engine: bool,
    pub skipped_active_spill: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerDirEntry {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerDirListing {
    pub current: String,
    pub parent: Option<String>,
    pub dirs: Vec<ServerDirEntry>,
    pub presets: Vec<ServerDirEntry>,
}


/// 平台无关的核心命令实现（桌面端 Tauri IPC 与云端 WebUI HTTP 共用同一份业务代码）
pub mod ops {
    pub use super::creative::run_creative_tool;
    pub use super::h3::VideoContext;
    pub use super::mv::{create_mv_project, MvRequest};
    pub use super::studio_media::{list_studio_media, run_studio_media, StudioMediaRequest};
    pub use super::kit::{get_kit_status, optimize_prompt, ImageContext};
    pub use super::models::*;
    pub use super::project::*;
    pub use super::quick::*;
    pub use super::render::*;
    pub use super::system::{
        browse_server_dir, cleanup_temp_caches, engine_free_vram, engine_restart, engine_start,
        engine_status, engine_stop, get_bootstrap_info, get_config, get_storage_diagnostics,
        mcp_get_status, mcp_regenerate_token, mcp_set_access_mode, mcp_set_enabled, mcp_set_port,
        open_path_in_os, read_license_notices, reveal_path_in_os, reveal_project_file, run_doctor,
        save_config, save_config_web,
    };
}

#[cfg(feature = "desktop")]
pub use tauri_cmds::*;
