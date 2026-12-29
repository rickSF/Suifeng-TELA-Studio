// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! 本地及 ComfyUI 共享模型查找、安全删除与磁盘占用统计

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::paths::{AppConfig, AppPaths};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsStorageSummary {
    pub local_bytes: u64,
    pub local_file_count: usize,
    pub external_linked: bool,
}


fn nonempty_file(path: &Path) -> bool {
    path.metadata().is_ok_and(|meta| meta.is_file() && meta.len() > 0)
}

fn shared_model_path(root: &Path, target: &Path) -> bool {
    let mut current = Some(target);
    while let Some(p) = current {
        if let Ok(meta) = p.symlink_metadata() {
            if meta.is_symlink() {
                return true;
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return true; // directory junction or another Windows reparse point
                }
            }
        }
        if p == root {
            break;
        }
        current = p.parent();
    }
    false
}

pub(crate) fn find_installed_file(paths: &AppPaths, cfg: &AppConfig, dest_rel: &str) -> Option<(String, bool)> {
    let primary = paths.models_dir.join(dest_rel);
    if nonempty_file(&primary) {
        return Some((primary.to_string_lossy().to_string(), shared_model_path(&paths.models_dir, &primary)));
    }
    if let Some(cm) = cfg
        .comfyui_models_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let root = PathBuf::from(cm);
        let direct = root.join(dest_rel);
        if nonempty_file(&direct) {
            return Some((direct.to_string_lossy().to_string(), true));
        }
        // 也检查同文件名落在 ComfyUI 常见同义子目录下（如 unet / clip / SEEDVR2 / model_patches）
        if let Some(fname) = Path::new(dest_rel).file_name() {
            for alt_sub in [
                "diffusion_models",
                "unet",
                "text_encoders",
                "clip",
                "vae",
                "vae_approx",
                "loras",
                "upscale_models",
                "latent_upscale_models",
                "model_patches",
                "SEEDVR2",
            ] {
                let candidate = root.join(alt_sub).join(fname);
                if nonempty_file(&candidate) {
                    return Some((candidate.to_string_lossy().to_string(), true));
                }
            }
        }
    }
    None
}

/// 安全删除便携 models/ 目录内的单个权重文件（绝不误删外部 ComfyUI 目录文件）
pub fn delete_local_model_file(paths: &AppPaths, dest_rel: &str) -> AppResult<()> {
    let cleaned = dest_rel.trim().replace('\\', "/");
    if cleaned.is_empty() || cleaned.starts_with('/') || cleaned.contains("..") || cleaned.contains(':') {
        return Err(AppError::msg("非法的模型相对路径"));
    }
    let target = paths.models_dir.join(&cleaned);
    if shared_model_path(&paths.models_dir, &target) {
        return Err(AppError::msg("该模型位于共享目录，已禁止从模型中心删除。"));
    }
    if !target.is_file() {
        return Err(AppError::msg("本地模型目录中未找到该文件（外部复用目录文件受保护，不会删除）"));
    }
    std::fs::remove_file(&target)
        .map_err(|e| AppError::msg(format!("删除模型文件失败：{e}")))?;
    // 同时清理可能残留的断点续传分片
    let part = target.with_extension("safetensors.part");
    if part.is_file() {
        let _ = std::fs::remove_file(part);
    }
    Ok(())
}

/// 统计便携 models/ 目录下的已下载权重总占用（跟随符号链接以兼容云端去重链接）
pub fn compute_models_storage(paths: &AppPaths, cfg: &AppConfig) -> ModelsStorageSummary {
    fn walk_dir(dir: &Path, depth: usize, bytes: &mut u64, count: &mut usize) {
        if depth > 3 {
            return;
        }
        if let Ok(rd) = std::fs::read_dir(dir) {
            for entry in rd.flatten() {
                let p = entry.path();
                // 使用 std::fs::metadata 跟随符号链接（云平台常将大模型文件软链至只读去重池）
                let Ok(meta) = std::fs::metadata(&p) else {
                    continue;
                };
                if meta.is_dir() {
                    walk_dir(&p, depth + 1, bytes, count);
                } else if meta.is_file() {
                    if let Some(ext) = p.extension().and_then(|s| s.to_str()) {
                        let low = ext.to_ascii_lowercase();
                        if low == "safetensors" || low == "part" || low == "gguf" || low == "pt" {
                            *bytes += meta.len();
                            if low == "safetensors" {
                                *count += 1;
                            }
                        }
                    }
                }
            }
        }
    }

    let mut local_bytes = 0u64;
    let mut local_file_count = 0usize;
    walk_dir(&paths.models_dir, 0, &mut local_bytes, &mut local_file_count);
    let external_linked = cfg
        .comfyui_models_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && Path::new(s).exists())
        .is_some();

    ModelsStorageSummary {
        local_bytes,
        local_file_count,
        external_linked,
    }
}

