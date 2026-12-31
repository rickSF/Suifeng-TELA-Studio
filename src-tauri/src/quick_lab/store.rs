//! 快速创作历史持久化、输入素材哈希去重暂存与一键转入导演台项目

use std::cmp::Reverse;
use std::fs;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::paths::AppPaths;
use crate::project::store;
use crate::project::types::{DirectorAsset, DirectorMediaRef, DirectorProject, DirectorShotTake};
use crate::quick_lab::QuickOutputItem;
use crate::tela::compiler::MAX_SHOT_DURATION_SEC;

static QUICK_HISTORY_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn history_lock() -> &'static Mutex<()> {
    QUICK_HISTORY_LOCK.get_or_init(|| Mutex::new(()))
}

pub(super) fn quick_dir(paths: &AppPaths) -> PathBuf {
    paths.outputs_dir.join("quick")
}

fn history_json_path(paths: &AppPaths) -> PathBuf {
    quick_dir(paths).join("history.json")
}

fn list_history_unlocked(paths: &AppPaths) -> AppResult<Vec<QuickOutputItem>> {
    let p = history_json_path(paths);
    if !p.is_file() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&p)?;
    let mut items: Vec<QuickOutputItem> = serde_json::from_str(&raw).unwrap_or_default();
    items.retain(|it| {
        paths
            .resolve_safe_rel_path(&it.rel_path)
            .map(|abs| abs.is_file())
            .unwrap_or(false)
    });
    items.sort_by_key(|item| Reverse(item.created_at));
    Ok(items)
}

pub fn list_history(paths: &AppPaths) -> AppResult<Vec<QuickOutputItem>> {
    let _guard = history_lock().lock().unwrap_or_else(|e| e.into_inner());
    list_history_unlocked(paths)
}

fn save_history_unlocked(paths: &AppPaths, items: &[QuickOutputItem]) -> AppResult<()> {
    let dir = quick_dir(paths);
    fs::create_dir_all(&dir)?;
    let p = history_json_path(paths);
    let tmp = dir.join(format!(
        "history.{}.tmp",
        &Uuid::new_v4().simple().to_string()[..10]
    ));
    let payload = serde_json::to_string_pretty(items)?;
    fs::write(&tmp, &payload)?;
    if fs::rename(&tmp, &p).is_err() {
        // Windows 下偶发跨句柄占用导致 rename 失败时退化为原子覆写并清理临时文件
        fs::write(&p, &payload)?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

fn cleanup_item_files_if_unreferenced(
    paths: &AppPaths,
    removed: &QuickOutputItem,
    remaining: &[QuickOutputItem],
) {
    let is_referenced = |rel: &str| {
        remaining.iter().any(|it| {
            it.rel_path == rel
                || it.thumb_rel_path.as_deref() == Some(rel)
                || it.source_rel_path.as_deref() == Some(rel)
        })
    };

    for rel in [Some(removed.rel_path.as_str()), removed.thumb_rel_path.as_deref()]
        .into_iter()
        .flatten()
    {
        if rel.starts_with("outputs/quick/") && !is_referenced(rel) {
            if let Ok(abs) = paths.resolve_safe_rel_path(rel) {
                if abs.is_file() {
                    let _ = fs::remove_file(abs);
                }
            }
        }
    }

    // 仅清理 outputs/quick/sources/ 下的独占源拷贝，绝不误删 outputs/quick/inputs/ 共享去重池或其他记录仍引用的源
    if let Some(src_rel) = removed.source_rel_path.as_deref() {
        if src_rel.starts_with("outputs/quick/sources/") && !is_referenced(src_rel) {
            if let Ok(abs) = paths.resolve_safe_rel_path(src_rel) {
                if abs.is_file() {
                    let _ = fs::remove_file(abs);
                }
            }
        }
    }
}

pub(crate) fn push_history_item(
    paths: &AppPaths,
    item: QuickOutputItem,
) -> AppResult<QuickOutputItem> {
    let _guard = history_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut items = list_history_unlocked(paths)?;
    items.insert(0, item.clone());
    let evicted: Vec<QuickOutputItem> = if items.len() > 120 {
        items.split_off(120)
    } else {
        Vec::new()
    };
    save_history_unlocked(paths, &items)?;
    for old in &evicted {
        cleanup_item_files_if_unreferenced(paths, old, &items);
    }
    Ok(item)
}

pub fn delete_history_item(paths: &AppPaths, item_id: &str) -> AppResult<()> {
    let _guard = history_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut items = list_history_unlocked(paths)?;
    if let Some(pos) = items.iter().position(|x| x.id == item_id) {
        let removed = items.remove(pos);
        cleanup_item_files_if_unreferenced(paths, &removed, &items);
        save_history_unlocked(paths, &items)?;
    }
    Ok(())
}

pub(super) fn resolve_input_path(paths: &AppPaths, path_or_rel: &str) -> AppResult<PathBuf> {
    let trimmed = path_or_rel.trim();
    let direct = PathBuf::from(trimmed);
    if direct.is_file() {
        return Ok(direct);
    }
    let rel = paths.resolve_safe_rel_path(trimmed)?;
    if rel.is_file() {
        return Ok(rel);
    }
    Err(AppError::msg(format!("找不到输入文件: {trimmed}")))
}

/// 一个请求可复用同一份上传（例如首尾帧相同）。暂存会清理上传原件，
/// 因此推理和历史都必须使用暂存后的文件，缓存仅在本次请求内生效。
pub(super) fn staged_inputs(
    paths: &AppPaths,
) -> impl FnMut(&str) -> AppResult<(String, PathBuf)> + '_ {
    let mut staged = std::collections::HashMap::<String, String>::new();
    move |source| {
        let source = source.trim();
        let rel = if let Some(rel) = staged.get(source) {
            rel.clone()
        } else {
            let rel = stage_quick_input(paths, source)?;
            staged.insert(source.to_owned(), rel.clone());
            rel
        };
        let file = paths.resolve_safe_rel_path(&rel)?;
        if !file.is_file() {
            return Err(AppError::msg("暂存的参考素材已失效，请重新选择文件"));
        }
        Ok((rel, file))
    }
}

fn is_under_uploads_rel(norm_rel: &str) -> bool {
    let low = norm_rel.to_ascii_lowercase();
    low == "data/uploads" || low.starts_with("data/uploads/")
}

fn stage_quick_input_inner(
    paths: &AppPaths,
    source_path: &str,
    cleanup_upload_temp: bool,
) -> AppResult<(String, PathBuf)> {
    let trimmed = source_path.trim();
    if trimmed.is_empty() {
        return Err(AppError::msg("未指定输入文件路径"));
    }
    if !trimmed.contains(':') && !trimmed.starts_with('/') {
        let norm = trimmed.replace('\\', "/");
        // data/uploads/ 为临时上传区，绝不短路返回，必须落盘复制到 outputs/quick/inputs/ 防止临时清理后悬空
        if !is_under_uploads_rel(&norm) {
            if let Ok(existing) = paths.resolve_safe_rel_path(&norm) {
                if existing.is_file() {
                    return Ok((norm, existing));
                }
            }
        }
    }
    let src_abs = resolve_input_path(paths, trimmed)?;
    let mut reader = fs::File::open(&src_abs)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 256 * 1024];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    drop(reader);
    let hash_hex = hex::encode(hasher.finalize());
    let short_hash = &hash_hex[..16];

    let ext = src_abs
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| {
            matches!(
                s.as_str(),
                "png"
                    | "jpg"
                    | "jpeg"
                    | "webp"
                    | "bmp"
                    | "mp4"
                    | "mov"
                    | "mkv"
                    | "webm"
                    | "avi"
                    | "wav"
                    | "mp3"
                    | "flac"
                    | "aac"
                    | "m4a"
                    | "ogg"
            )
        })
        .unwrap_or_else(|| "png".to_string());

    let inputs_dir = quick_dir(paths).join("inputs");
    fs::create_dir_all(&inputs_dir)?;
    let dst = inputs_dir.join(format!("in_{short_hash}.{ext}"));
    if !dst.is_file() {
        fs::copy(&src_abs, &dst)?;
    }
    if cleanup_upload_temp {
        paths.cleanup_uploaded_temp_file(&src_abs);
    }
    let rel = paths
        .to_rel_path(&dst)
        .ok_or_else(|| AppError::msg("计算暂存参考素材相对路径失败"))?;
    Ok((rel, dst))
}

/// 将外部选择的参考图片/视频/音频落盘至 `outputs/quick/inputs/` 并按内容哈希流式去重，返回安全相对路径（零 base64）
pub fn stage_quick_input(paths: &AppPaths, source_path: &str) -> AppResult<String> {
    stage_quick_input_inner(paths, source_path, true).map(|(rel, _)| rel)
}

/// 供推理任务内部使用：将输入素材暂存至 `outputs/quick/inputs/` 并返回 `(rel_path, staged_abs)`，
/// 不删除调用方可能仍在 UI 状态中用于重试或复用的 `data/uploads/` 临时文件（由启动巡检与缓存清理统一回收）。
#[cfg(test)]
pub(super) fn stage_quick_input_for_job(
    paths: &AppPaths,
    source_path: &str,
) -> AppResult<(String, PathBuf)> {
    stage_quick_input_inner(paths, source_path, false)
}

pub(super) fn is_image_file_path(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .map(|e| {
            matches!(
                e.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "bmp"
            )
        })
        .unwrap_or(false)
}

fn is_image_rel_path(rel: &str) -> bool {
    is_image_file_path(Path::new(rel.trim()))
}

/// 一键将快速创作结果转为正式导演项目，无缝衔接多镜精剪与续拍
pub fn promote_to_project(paths: &AppPaths, item_id: &str) -> AppResult<DirectorProject> {
    let items = list_history(paths)?;
    let item = items
        .into_iter()
        .find(|x| x.id == item_id)
        .ok_or_else(|| AppError::msg("未找到对应的快速创作记录"))?;

    let src_abs = paths.resolve_safe_rel_path(&item.rel_path)?;
    if !src_abs.is_file() {
        return Err(AppError::msg("源文件已不存在"));
    }

    let title_snippet: String = item.prompt.chars().take(16).collect();
    let title = if title_snippet.trim().is_empty() {
        "来自快速创作的项目".to_string()
    } else {
        title_snippet.trim().to_string()
    };

    let aspect = match (item.width, item.height) {
        (Some(w), Some(h)) if h > w => "9:16",
        (Some(w), Some(h)) if w == h => "1:1",
        _ => "16:9",
    };

    let mut proj = store::create_project(paths, Some(title), Some("blank"), Some(aspect))?;

    if item.kind == "image" || is_image_rel_path(&item.rel_path) {
        let (rel_asset, orig_name) =
            store::import_file_into_project(paths, &proj.id, Path::new(&src_abs), "assets")?;
        proj.shared.images.push(DirectorAsset {
            id: format!("asset_{}", &Uuid::new_v4().simple().to_string()[..8]),
            kind: "image".into(),
            slot_index: 0,
            alias: "快速创作图".into(),
            rel_path: rel_asset.clone(),
            original_name: Some(orig_name.clone()),
            thumb_rel_path: None,
        });
        if let Some(shot) = proj.shots.first_mut() {
            shot.mode = "i2v".into();
            shot.prompt = item.prompt.clone();
            shot.start_frame = Some(DirectorMediaRef {
                rel_path: rel_asset,
                original_name: Some(orig_name),
                width: item.width,
                height: item.height,
                duration_sec: None,
            });
        }
    } else {
        let (rel_take, _) =
            store::import_file_into_project(paths, &proj.id, Path::new(&src_abs), "takes")?;
        let thumb_rel = item.thumb_rel_path.as_deref().and_then(|tr| {
            paths.resolve_safe_rel_path(tr).ok().and_then(|abs| {
                store::import_file_into_project(paths, &proj.id, &abs, "thumbs")
                    .ok()
                    .map(|(r, _)| r)
            })
        });
        // 将对比原片独立拷贝导入新工程，防止后续删除快速创作历史记录时破坏导演台的前后对比视图
        let imported_source_rel = item.source_rel_path.as_deref().and_then(|sr| {
            paths.resolve_safe_rel_path(sr).ok().and_then(|abs| {
                if !abs.is_file() {
                    return None;
                }
                store::import_file_into_project(paths, &proj.id, &abs, "assets")
                    .ok()
                    .map(|(r, _)| r)
            })
        });
        let take_id = format!("take_{}", &Uuid::new_v4().simple().to_string()[..10]);
        if let Some(shot) = proj.shots.first_mut() {
            shot.prompt = item.prompt.clone();
            shot.duration_sec = item
                .duration_sec
                .unwrap_or(5.0)
                .clamp(1.0, MAX_SHOT_DURATION_SEC);
            shot.takes.push(DirectorShotTake {
                id: take_id.clone(),
                rel_path: rel_take,
                thumb_rel_path: thumb_rel,
                seed: item.seed,
                preset: item.preset,
                model: item.model,
                duration_sec: item.duration_sec,
                width: item.width,
                height: item.height,
                wall_ms: item.wall_ms,
                created_at: item.created_at,
                starred: true,
                source_rel_path: imported_source_rel.clone(),
                source_take_id: None,
                compare_kind: if item.kind == "upscale" {
                    Some("upscale".into())
                } else if imported_source_rel.is_some() {
                    Some("repaint".into())
                } else {
                    None
                },
            });
            shot.active_take_id = Some(take_id);
        }
        proj.shots.push(store::make_default_shot(2, "r2v", ""));
    }

    store::save_project(paths, proj)
}
