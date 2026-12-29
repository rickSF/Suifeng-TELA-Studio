// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! 系统引导、环境体检、配置管理、MCP 开关、引擎控制、存储诊断与目录浏览命令

use std::path::PathBuf;

use crate::commands::{
    AppState, BootstrapInfo, CleanupCachesResult, LicenseBundle, ServerDirEntry, ServerDirListing,
    StorageDiagnostics,
};
use crate::error::{AppError, AppResult};
use crate::mcp::server::McpStatus;
use crate::models::compute_models_storage;
use crate::paths::{AppConfig, AppPaths};
use crate::tela::doctor::{self, DoctorReport};
use crate::tela::supervisor::{EngineStatus, TelaSupervisor};

fn dir_size_bytes(dir: &std::path::Path, follow_symlinks: bool) -> u64 {
    fn walk(p: &std::path::Path, depth: usize, follow: bool, total: &mut u64) {
        if depth > 6 {
            return;
        }
        let Ok(rd) = std::fs::read_dir(p) else {
            return;
        };
        for entry in rd.flatten() {
            let ep = entry.path();
            let meta = if follow {
                std::fs::metadata(&ep)
            } else {
                std::fs::symlink_metadata(&ep)
            };
            let Ok(m) = meta else {
                continue;
            };
            if m.is_dir() {
                walk(&ep, depth + 1, follow, total);
            } else if m.is_file() {
                *total += m.len();
            }
        }
    }
    let mut total = 0u64;
    walk(dir, 0, follow_symlinks, &mut total);
    total
}

fn clear_dir_children(dir: &std::path::Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut freed = 0u64;
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_dir() {
            let sz = dir_size_bytes(&p, false);
            if std::fs::remove_dir_all(&p).is_ok() {
                freed += sz;
            }
        } else if p.is_file() {
            let sz = std::fs::symlink_metadata(&p).map(|m| m.len()).unwrap_or(0);
            if std::fs::remove_file(&p).is_ok() {
                freed += sz;
            }
        }
    }
    freed
}

fn query_fs_space(path: &std::path::Path) -> (Option<u64>, Option<u64>) {
    #[cfg(unix)]
    {
        if let Ok(out) = std::process::Command::new("df")
            .args(["-B1", "--output=size,avail"])
            .arg(path)
            .output()
        {
            if out.status.success() {
                let txt = String::from_utf8_lossy(&out.stdout);
                if let Some(line) = txt.lines().nth(1) {
                    let mut parts = line.split_whitespace();
                    let total = parts.next().and_then(|s| s.parse::<u64>().ok());
                    let avail = parts.next().and_then(|s| s.parse::<u64>().ok());
                    return (total, avail);
                }
            }
        }
        (None, None)
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        (None, None)
    }
}

pub(crate) fn compute_storage_diagnostics(
    paths: &AppPaths,
    cfg: &AppConfig,
) -> StorageDiagnostics {
    let models_bytes = compute_models_storage(paths, cfg).local_bytes;
    let spill_bytes = dir_size_bytes(&paths.spill_dir, false);
    let cache_bytes = dir_size_bytes(&paths.cache_dir, false);
    let preview_bytes = dir_size_bytes(&paths.live_preview_dir, false);
    let uploads_bytes = dir_size_bytes(&paths.uploads_dir(), false);
    let (disk_total_bytes, disk_avail_bytes) = query_fs_space(&paths.root_dir);
    StorageDiagnostics {
        disk_total_bytes,
        disk_avail_bytes,
        models_bytes,
        spill_bytes,
        cache_bytes,
        preview_bytes,
        uploads_bytes,
        reclaimable_bytes: spill_bytes + cache_bytes + preview_bytes + uploads_bytes,
    }
}

pub(crate) async fn cleanup_temp_caches_impl(
    paths: &AppPaths,
    supervisor: &TelaSupervisor,
    stop_engine_first: bool,
) -> CleanupCachesResult {
    let mut stopped_engine = false;
    let was_running = supervisor.status().await.running;
    if stop_engine_first && was_running {
        supervisor.stop().await;
        stopped_engine = true;
    }
    let still_running = supervisor.status().await.running;
    let mut freed_bytes = 0u64;
    let mut skipped_active_spill = false;
    if still_running {
        skipped_active_spill = dir_size_bytes(&paths.spill_dir, false) > 0;
    } else {
        freed_bytes += clear_dir_children(&paths.spill_dir);
    }
    freed_bytes += clear_dir_children(&paths.cache_dir);
    freed_bytes += clear_dir_children(&paths.live_preview_dir);
    freed_bytes += clear_dir_children(&paths.uploads_dir());
    CleanupCachesResult {
        freed_bytes,
        stopped_engine,
        skipped_active_spill,
    }
}


pub async fn get_bootstrap_info(state: &AppState) -> AppResult<BootstrapInfo> {
    let cfg = state.config.read().await.clone();
    let doc = doctor::run_doctor_cached(&state.paths, &cfg).await?;
    let engine = state.supervisor.status_with_controller(&state.render_ctrl).await;
    Ok(BootstrapInfo {
        paths: state.paths.info(&cfg),
        config: cfg,
        media_base_url: state.media_server.base_url.clone(),
        media_token: state.media_server.token.clone(),
        doctor: doc,
        engine,
    })
}

pub async fn run_doctor(state: &AppState) -> AppResult<DoctorReport> {
    let cfg = state.config.read().await.clone();
    doctor::run_doctor(&state.paths, &cfg).await
}

pub async fn get_config(state: &AppState) -> AppResult<AppConfig> {
    Ok(state.config.read().await.clone())
}

pub async fn save_config(state: &AppState, mut config: AppConfig) -> AppResult<AppConfig> {
    {
        let current = state.config.read().await;
        if config.mcp.token.trim().is_empty() && !current.mcp.token.trim().is_empty() {
            config.mcp = current.mcp.clone();
        }
    }
    state.paths.save_config(&config)?;
    *state.config.write().await = config.clone();
    Ok(config)
}

pub async fn mcp_get_status(state: &AppState) -> AppResult<McpStatus> {
    Ok(state.mcp_service.status().await)
}

pub async fn mcp_set_enabled(state: &AppState, enabled: bool) -> AppResult<McpStatus> {
    state.mcp_service.set_enabled(enabled).await
}

pub async fn mcp_set_port(state: &AppState, port: u16) -> AppResult<McpStatus> {
    state.mcp_service.set_port(port).await
}

pub async fn mcp_set_access_mode(state: &AppState, access_mode: String) -> AppResult<McpStatus> {
    state.mcp_service.set_access_mode(&access_mode).await
}

pub async fn mcp_regenerate_token(state: &AppState) -> AppResult<McpStatus> {
    state.mcp_service.regenerate_token().await
}

pub async fn engine_start(state: &AppState) -> AppResult<EngineStatus> {
    let _guard = state.render_ctrl.acquire_gpu("启动推理引擎").await;
    let cfg = state.config.read().await.clone();
    state.supervisor.ensure_started(&cfg).await?;
    drop(_guard);
    Ok(state.supervisor.status_with_controller(&state.render_ctrl).await)
}

pub async fn engine_restart(state: &AppState) -> AppResult<EngineStatus> {
    let _guard = state.render_ctrl.acquire_gpu("启动推理引擎").await;
    let cfg = state.config.read().await.clone();
    state.supervisor.restart(&cfg).await?;
    drop(_guard);
    Ok(state.supervisor.status_with_controller(&state.render_ctrl).await)
}

pub async fn engine_stop(state: &AppState) -> AppResult<EngineStatus> {
    state.supervisor.stop().await;
    Ok(state.supervisor.status_with_controller(&state.render_ctrl).await)
}

pub async fn engine_status(state: &AppState) -> AppResult<EngineStatus> {
    Ok(state.supervisor.status_with_controller(&state.render_ctrl).await)
}

pub async fn engine_free_vram(state: &AppState) -> AppResult<EngineStatus> {
    let _ = state.supervisor.free_vram().await?;
    Ok(state.supervisor.status_with_controller(&state.render_ctrl).await)
}


pub async fn get_storage_diagnostics(state: &AppState) -> AppResult<StorageDiagnostics> {
    let cfg = state.config.read().await.clone();
    Ok(compute_storage_diagnostics(&state.paths, &cfg))
}

pub async fn cleanup_temp_caches(
    state: &AppState,
    stop_engine_first: Option<bool>,
) -> AppResult<CleanupCachesResult> {
    Ok(cleanup_temp_caches_impl(
        &state.paths,
        &state.supervisor,
        stop_engine_first.unwrap_or(false),
    )
    .await)
}

pub async fn browse_server_dir(
    state: &AppState,
    path: Option<String>,
) -> AppResult<ServerDirListing> {
    let mut presets: Vec<ServerDirEntry> = Vec::new();
    let candidate_presets: Vec<(&str, PathBuf)> = vec![
        ("工作根目录", state.paths.root_dir.clone()),
        ("本地模型目录", state.paths.models_dir.clone()),
        ("云盘 /root/cloud", PathBuf::from("/root/cloud")),
        ("云盘模型 /root/cloud/models", PathBuf::from("/root/cloud/models")),
        ("共享空间 /root", PathBuf::from("/root")),
    ];
    for (label, p) in candidate_presets {
        if p.is_dir() {
            presets.push(ServerDirEntry {
                name: label.to_string(),
                path: p.to_string_lossy().to_string(),
            });
        }
    }

    let target = path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            if PathBuf::from("/root/cloud").is_dir() {
                PathBuf::from("/root/cloud")
            } else {
                state.paths.root_dir.clone()
            }
        });

    if !target.is_dir() {
        return Err(AppError::msg(format!("目录不存在: {}", target.display())));
    }

    let canon = target.canonicalize().unwrap_or(target);
    let parent = canon
        .parent()
        .filter(|p| *p != canon.as_path())
        .map(|p| p.to_string_lossy().to_string());

    let mut dirs: Vec<ServerDirEntry> = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&canon) {
        for entry in rd.flatten() {
            let ep = entry.path();
            let Ok(meta) = std::fs::metadata(&ep) else {
                continue;
            };
            if !meta.is_dir() {
                continue;
            }
            let Some(name) = ep.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            dirs.push(ServerDirEntry {
                name: name.to_string(),
                path: ep.to_string_lossy().to_string(),
            });
        }
    }
    dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    dirs.truncate(200);

    Ok(ServerDirListing {
        current: canon.to_string_lossy().to_string(),
        parent,
        dirs,
        presets,
    })
}

pub async fn read_license_notices(state: &AppState) -> AppResult<LicenseBundle> {
    let tela_lic = std::fs::read_to_string(state.paths.tela_runtime_dir.join("LICENSE"))
        .unwrap_or_else(|_| "Sfumato AI — Tela (Business Source License 1.1)".to_string());
    let notices = std::fs::read_to_string(
        state
            .paths
            .tela_runtime_dir
            .join("THIRD_PARTY_NOTICES.txt"),
    )
    .unwrap_or_else(|_| {
        "包含 NVIDIA CUDA Runtime、FFmpeg (LGPL-2.1)、Qwen2 Tokenizer (Apache-2.0)。".to_string()
    });
    Ok(LicenseBundle {
        tela_license: tela_lic,
        third_party_notices: notices,
    })
}

pub async fn open_path_in_os(path: String) -> AppResult<()> {
    let p = PathBuf::from(path.trim());
    if !p.exists() {
        return Err(AppError::msg("目标路径不存在"));
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(&p)
            .spawn()
            .map_err(|e| AppError::msg(format!("打开目录失败: {e}")))?;
    }
    Ok(())
}

fn reveal_target(path: PathBuf) -> AppResult<PathBuf> {
    if !path.exists() {
        return Err(AppError::msg("目标文件不存在"));
    }
    // Use native separators even for history paths stored as outputs/quick/...
    Ok(std::path::absolute(path)?.components().collect())
}

fn reveal_file(path: PathBuf) -> AppResult<()> {
    let target = reveal_target(path)?;
    #[cfg(all(windows, feature = "desktop"))]
    {
        // The opener calls SHOpenFolderAndSelectItems without parsing /select, arguments.
        if tauri_plugin_opener::reveal_item_in_dir(&target).is_err() {
            let dir = target.parent().ok_or_else(|| AppError::msg("找不到所在文件夹"))?;
            std::process::Command::new("explorer.exe")
                .arg(dir)
                .spawn()
                .map_err(|e| AppError::msg(format!("打开所在文件夹失败: {e}")))?;
        }
    }
    #[cfg(not(all(windows, feature = "desktop")))]
    let _ = target;
    Ok(())
}

pub async fn reveal_path_in_os(path: String) -> AppResult<()> {
    reveal_file(PathBuf::from(path.trim()))
}

pub async fn reveal_project_file(state: &AppState, rel_path: String) -> AppResult<()> {
    reveal_file(state.paths.resolve_safe_rel_path(&rel_path)?)
}

#[cfg(test)]
mod reveal_tests {
    use super::*;

    #[test]
    fn mixed_output_separators_and_spaces_resolve_to_native_file() {
        let base = std::env::temp_dir().join(format!("随风, Studio {}", uuid::Uuid::new_v4()));
        let videos = base.join("outputs").join("quick").join("videos");
        std::fs::create_dir_all(&videos).unwrap();
        let file = videos.join("qk_test.mp4");
        std::fs::write(&file, b"video").unwrap();
        let found = reveal_target(base.join("outputs/quick/videos/qk_test.mp4")).unwrap();
        assert_eq!(found.as_os_str(), file.as_os_str());
        assert!(reveal_target(videos.join("absent.mp4")).is_err());
        std::fs::remove_dir_all(base).unwrap();
    }
}
