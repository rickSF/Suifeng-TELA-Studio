// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};

use chrono::Utc;
use once_cell::sync::Lazy;
use sha2::{Digest, Sha256};
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::error::{AppError, AppResult};
use crate::paths::{atomic_write_string, AppPaths};
use crate::project::types::{
    DirectorAudioTrack, DirectorCanvasConfig, DirectorPipelineConfig, DirectorProject,
    DirectorProjectSummary, DirectorSharedAssets, DirectorShot, DirectorShotTake,
    DirectorSourceTimeline,
};

static PROJECT_LOCKS: Lazy<Mutex<HashMap<String, Arc<Mutex<()>>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

fn project_lock(project_id: &str) -> Arc<Mutex<()>> {
    let mut map = PROJECT_LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    if map.len() > 256 {
        map.retain(|_, v| Arc::strong_count(v) > 1);
    }
    map.entry(project_id.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

pub fn ensure_project_exists(paths: &AppPaths, project_id: &str) -> AppResult<PathBuf> {
    let dir = project_dir(paths, project_id)?;
    if !dir.join("project.json").is_file() {
        return Err(AppError::msg(format!("项目不存在: {project_id}")));
    }
    Ok(dir)
}

pub fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

pub fn validate_project_id(id: &str) -> AppResult<()> {
    if id.is_empty()
        || id.len() > 80
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(AppError::msg("无效的项目 ID"));
    }
    Ok(())
}

pub fn project_dir(paths: &AppPaths, project_id: &str) -> AppResult<PathBuf> {
    validate_project_id(project_id)?;
    Ok(paths.projects_dir.join(project_id))
}

pub fn project_json_path(paths: &AppPaths, project_id: &str) -> AppResult<PathBuf> {
    Ok(project_dir(paths, project_id)?.join("project.json"))
}

pub fn make_default_shot(index: usize, mode: &str, prompt: &str) -> DirectorShot {
    DirectorShot {
        id: format!("shot_{}", &Uuid::new_v4().simple().to_string()[..10]),
        title: format!("分镜 {:02}", index),
        mode: mode.to_string(),
        prompt: prompt.to_string(),
        duration_sec: 5.0,
        trim_start_sec: 0.0,
        trim_end_sec: 0.0,
        seed: None,
        start_frame: None,
        end_frame: None,
        refs: Vec::new(),
        ref_videos: Vec::new(),
        ref_audios: Vec::new(),
        source_start_sec: None,
        source_end_sec: None,
        remake_enabled: false,
        remake_mode: "swap".to_string(),
        remake_pins: Vec::new(),
        control_rel_path: None,
        control_strength: 0.85,
        control_start: 0.0,
        control_end: 1.0,
        continuity_from_prev: index > 1,
        continuity_overlap: 22,
        continuity_redraw: 0.1,
        dub_mode: false,
        mask_rel_path: None,
        mask_feather: 12,
        mask_grow: 0,
        mask_denoise: 0.85,
        facefix: false,
        refmod_id: None,
        refmod_strength: 1.0,
        audio_override: false,
        audio_mode: "generate".to_string(),
        ref_image_size: "match".to_string(),
        loras: Vec::new(),
        selected_for_run: true,
        takes: Vec::new(),
        active_take_id: None,
    }
}

pub fn build_default_project(
    title: Option<String>,
    template: Option<&str>,
    aspect_ratio_override: Option<&str>,
) -> DirectorProject {
    let ts = now_ms();
    let id = format!("proj_{}", &Uuid::new_v4().simple().to_string()[..12]);
    let tpl = template.unwrap_or("comic_r2v");

    let (default_aspect, shots) = match tpl {
        "cinema_fl2v" => (
            "16:9".to_string(),
            vec![
                make_default_shot(1, "fl2v", ""),
                make_default_shot(2, "fl2v", ""),
            ],
        ),
        "vertical_short" => (
            "9:16".to_string(),
            vec![
                make_default_shot(1, "r2v", ""),
                make_default_shot(2, "r2v", ""),
            ],
        ),
        "blank" => ("16:9".to_string(), vec![make_default_shot(1, "t2v", "")]),
        _ => (
            "16:9".to_string(),
            vec![
                make_default_shot(1, "r2v", ""),
                make_default_shot(2, "r2v", ""),
            ],
        ),
    };
    let aspect_ratio = aspect_ratio_override
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or(default_aspect);

    DirectorProject {
        id,
        schema_version: 2,
        title: title
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "未命名影片".to_string()),
        description: String::new(),
        created_at: ts,
        updated_at: ts,
        canvas: DirectorCanvasConfig {
            aspect_ratio,
            megapixels: 0.45,
            custom_width: 864,
            custom_height: 480,
            fps: 24,
            audio_mode: "generate".to_string(),
        },
        pipeline: DirectorPipelineConfig {
            preset: "turbo_draft".to_string(),
            steps: 6,
            cfg: 1.0,
            negative_prompt: String::new(),
            sampler: "lcm".to_string(),
            seed: -1,
            auto_random_seed: true,
            use_turbo_lora: true,
            turbo_strength: 1.0,
            turbo_engine: "auto".to_string(),
            spectral_mode: "off".to_string(),
            step_cache: "off".to_string(),
            upscaler: "none".to_string(),
            latent_upscaler: "none".to_string(),
            codec_opsd: false,
            window_frames: 0,
            window_overlap: 0,
            fl2va_model: None,
            ref2va_model: None,
            fl2va_turbo_lora: None,
            ref2va_turbo_lora: None,
        },
        source_timeline: DirectorSourceTimeline::default(),
        shared: DirectorSharedAssets {
            common_enabled: true,
            common_prompt: String::new(),
            images: Vec::new(),
            videos: Vec::new(),
            audios: Vec::new(),
        },
        run_select_enabled: false,
        shots,
        video_track_muted: false,
        sync_to_audio: false,
        video_track_volume: 1.0,
        audio_tracks: vec![DirectorAudioTrack {
            id: format!("atrk_{}", &Uuid::new_v4().simple().to_string()[..8]),
            name: "音效或配乐轨 1".to_string(),
            role: "sfx".to_string(),
            volume: 1.0,
            muted: false,
            solo: false,
            locked: false,
            clips: Vec::new(),
        }],
    }
}

pub fn summarize_project(p: &DirectorProject) -> DirectorProjectSummary {
    let mut rendered = 0usize;
    let mut total_dur = 0.0f64;
    let mut cover: Option<String> = None;

    for s in &p.shots {
        total_dur += s.duration_sec.max(0.5);
        let active_take = s
            .active_take_id
            .as_deref()
            .and_then(|aid| s.takes.iter().find(|t| t.id == aid))
            .or_else(|| s.takes.first());
        if let Some(take) = active_take {
            rendered += 1;
            if cover.is_none() {
                cover = take.thumb_rel_path.clone();
            }
        }
        if cover.is_none() {
            if let Some(sf) = &s.start_frame {
                cover = Some(sf.rel_path.clone());
            } else if let Some(r) = s.refs.first() {
                cover = Some(r.rel_path.clone());
            }
        }
    }
    if cover.is_none() {
        cover = p.shared.images.first().map(|i| i.rel_path.clone());
    }

    DirectorProjectSummary {
        id: p.id.clone(),
        title: p.title.clone(),
        description: p.description.clone(),
        aspect_ratio: p.canvas.aspect_ratio.clone(),
        shot_count: p.shots.len(),
        rendered_shot_count: rendered,
        total_duration_sec: (total_dur * 100.0).round() / 100.0,
        updated_at: p.updated_at,
        created_at: p.created_at,
        cover_rel_path: cover,
    }
}

pub fn list_projects(paths: &AppPaths) -> AppResult<Vec<DirectorProjectSummary>> {
    fs::create_dir_all(&paths.projects_dir)?;
    let mut items = Vec::new();
    for entry in fs::read_dir(&paths.projects_dir)? {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let p_json = entry.path().join("project.json");
        if !p_json.is_file() {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&p_json) {
            if let Ok(proj) = serde_json::from_str::<DirectorProject>(&raw) {
                items.push(summarize_project(&proj));
            }
        }
    }
    items.sort_by_key(|p| Reverse(p.updated_at));
    Ok(items)
}

fn get_project_locked(paths: &AppPaths, project_id: &str) -> AppResult<DirectorProject> {
    let p_json = project_json_path(paths, project_id)?;
    if !p_json.is_file() {
        return Err(AppError::msg(format!("项目不存在: {project_id}")));
    }
    let raw = fs::read_to_string(&p_json)?;
    let proj: DirectorProject = serde_json::from_str(&raw)?;
    Ok(proj)
}

fn save_project_locked(paths: &AppPaths, mut project: DirectorProject) -> AppResult<DirectorProject> {
    validate_project_id(&project.id)?;
    let dir = project_dir(paths, &project.id)?;
    for sub in ["assets", "takes", "thumbs", "masks", "exports"] {
        fs::create_dir_all(dir.join(sub))?;
    }
    project.updated_at = now_ms();
    let p_json = dir.join("project.json");
    let serialized = serde_json::to_string_pretty(&project)?;
    atomic_write_string(&p_json, &serialized)?;
    Ok(project)
}

pub fn get_project(paths: &AppPaths, project_id: &str) -> AppResult<DirectorProject> {
    validate_project_id(project_id)?;
    let lock = project_lock(project_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    get_project_locked(paths, project_id)
}

pub fn save_project(paths: &AppPaths, project: DirectorProject) -> AppResult<DirectorProject> {
    validate_project_id(&project.id)?;
    let lock = project_lock(&project.id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    save_project_locked(paths, project)
}

pub fn create_project(
    paths: &AppPaths,
    title: Option<String>,
    template: Option<&str>,
    aspect_ratio: Option<&str>,
) -> AppResult<DirectorProject> {
    let proj = build_default_project(title, template, aspect_ratio);
    save_project(paths, proj)
}

pub fn rename_project(
    paths: &AppPaths,
    project_id: &str,
    title: &str,
) -> AppResult<DirectorProjectSummary> {
    let clean = title.trim();
    if clean.is_empty() {
        return Err(AppError::msg("项目名称不能为空"));
    }
    validate_project_id(project_id)?;
    let lock = project_lock(project_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut proj = get_project_locked(paths, project_id)?;
    proj.title = clean.to_string();
    let saved = save_project_locked(paths, proj)?;
    Ok(summarize_project(&saved))
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> AppResult<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let ft = entry.file_type()?;
        if ft.is_symlink() {
            continue;
        }
        let p = entry.path();
        let target = dst.join(entry.file_name());
        if ft.is_dir() {
            copy_dir_recursive(&p, &target)?;
        } else if ft.is_file() {
            fs::copy(&p, &target)?;
        }
    }
    Ok(())
}

pub fn duplicate_project(paths: &AppPaths, project_id: &str) -> AppResult<DirectorProject> {
    validate_project_id(project_id)?;
    let lock = project_lock(project_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let src_dir = project_dir(paths, project_id)?;
    let src_json = src_dir.join("project.json");
    if !src_json.is_file() {
        return Err(AppError::msg(format!("项目不存在: {project_id}")));
    }

    let new_id = format!("proj_{}", &Uuid::new_v4().simple().to_string()[..12]);
    let dest_dir = project_dir(paths, &new_id)?;
    copy_dir_recursive(&src_dir, &dest_dir)?;

    let raw = fs::read_to_string(dest_dir.join("project.json"))?;
    let mut proj: DirectorProject = serde_json::from_str(&raw)?;
    rewrite_project_rel_paths(&mut proj, project_id, &new_id);
    let ts = now_ms();
    proj.id = new_id;
    proj.title = format!("{} 副本", proj.title.trim());
    proj.created_at = ts;
    proj.updated_at = ts;
    save_project(paths, proj)
}

pub fn delete_project(paths: &AppPaths, project_id: &str) -> AppResult<()> {
    validate_project_id(project_id)?;
    let lock = project_lock(project_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let dir = project_dir(paths, project_id)?;
    if dir.exists() {
        fs::remove_dir_all(&dir)?;
    }
    Ok(())
}

/// Reserve a fresh directory, then publish project.json only after every input
/// has been copied. A failed import must not expose a partially built project.
pub(crate) fn create_project_with_assets(
    paths: &AppPaths,
    mut project: DirectorProject,
    prepare: impl FnOnce(
        &mut DirectorProject,
        &dyn Fn(&Path) -> AppResult<(String, String)>,
    ) -> AppResult<()>,
) -> AppResult<DirectorProject> {
    let dir = project_dir(paths, &project.id)?;
    let lock = project_lock(&project.id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    fs::create_dir_all(&paths.projects_dir)?;
    fs::create_dir(&dir)?;
    let assets = dir.join("assets");
    let result = prepare(&mut project, &|src| copy_project_file(paths, &assets, src))
        .and_then(|()| save_project_locked(paths, project));
    if result.is_err() && !dir.join("project.json").exists() {
        let _ = fs::remove_dir_all(&dir);
    }
    result
}

/// 将用户选择的本地文件复制落盘到项目 assets 目录，返回相对路径（绝不存 base64）
pub fn import_file_into_project(
    paths: &AppPaths,
    project_id: &str,
    src_path: &Path,
    subdir: &str,
) -> AppResult<(String, String)> {
    let dir = ensure_project_exists(paths, project_id)?.join(subdir);
    copy_project_file(paths, &dir, src_path)
}

fn copy_project_file(paths: &AppPaths, dir: &Path, src_path: &Path) -> AppResult<(String, String)> {
    if !src_path.is_file() {
        return Err(AppError::msg("所选文件不存在"));
    }
    fs::create_dir_all(dir)?;

    let orig_name = src_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("asset")
        .to_string();
    let ext = src_path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| !s.is_empty() && s.len() <= 10 && s.chars().all(|c| c.is_ascii_alphanumeric()))
        .unwrap_or_else(|| "bin".to_string());

    let stem_safe: String = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(28)
        .collect();
    let uid = &Uuid::new_v4().simple().to_string()[..8];
    let file_name = format!(
        "{}_{}.{}",
        if stem_safe.is_empty() { "media" } else { &stem_safe },
        uid,
        ext
    );
    let dest = dir.join(&file_name);
    fs::copy(src_path, &dest)?;

    let rel = paths
        .to_rel_path(&dest)
        .ok_or_else(|| AppError::msg("无法计算素材相对路径"))?;
    Ok((rel, orig_name))
}

/// 将前端画布生成的 PNG 原始字节（Vec<u8>，非 base64 持久化）直接写入 masks/
pub fn save_raw_png_into_project(
    paths: &AppPaths,
    project_id: &str,
    subdir: &str,
    prefix: &str,
    png_bytes: &[u8],
) -> AppResult<String> {
    let dir = ensure_project_exists(paths, project_id)?.join(subdir);
    fs::create_dir_all(&dir)?;
    let uid = &Uuid::new_v4().simple().to_string()[..10];
    let dest = dir.join(format!("{prefix}_{uid}.png"));
    fs::write(&dest, png_bytes)?;
    paths
        .to_rel_path(&dest)
        .ok_or_else(|| AppError::msg("无法计算文件相对路径"))
}

/// 清理单个项目内文件（删除锚点：删除素材/蒙版/Take 时同步删盘）
pub fn remove_project_rel_file(paths: &AppPaths, project_id: &str, rel_path: &str) {
    let prefix = format!("projects/{project_id}/");
    let norm = rel_path.trim().replace('\\', "/");
    if !norm.starts_with(&prefix) {
        return;
    }
    if let Ok(abs) = paths.resolve_safe_rel_path(&norm) {
        if abs.is_file() {
            let _ = fs::remove_file(abs);
        }
    }
}

// The editor may save an older copy while a render finishes in the background.
// Serialize read/modify/write here; take deletion has a separate explicit command.
static EDIT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn merge_completed_takes(edit: &mut DirectorProject, disk: &DirectorProject) {
    for shot in &mut edit.shots {
        let Some(latest) = disk.shots.iter().find(|s| s.id == shot.id) else { continue };
        let mut new = latest.takes.iter()
            .filter(|t| !shot.takes.iter().any(|x| x.id == t.id))
            .cloned().collect::<Vec<_>>();
        if new.is_empty() { continue }
        if shot.active_take_id.is_none() {
            shot.active_take_id = latest.active_take_id.clone();
            shot.trim_start_sec = latest.trim_start_sec;
            shot.trim_end_sec = latest.trim_end_sec;
        }
        new.append(&mut shot.takes);
        shot.takes = new;
    }
}

pub fn save_editor_project(paths: &AppPaths, mut edit: DirectorProject) -> AppResult<DirectorProject> {
    let _lock = EDIT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if project_json_path(paths, &edit.id)?.is_file() {
        let latest = get_project(paths, &edit.id)?;
        merge_completed_takes(&mut edit, &latest);
    }
    save_project(paths, edit)
}

pub fn register_take(
    paths: &AppPaths,
    project_id: &str,
    shot_id: &str,
    take: DirectorShotTake,
) -> AppResult<DirectorProject> {
    validate_project_id(project_id)?;
    let lock = project_lock(project_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut proj = get_project_locked(paths, project_id)?;
    let shot = proj
        .shots
        .iter_mut()
        .find(|s| s.id == shot_id)
        .ok_or_else(|| AppError::msg("找不到目标分镜"))?;
    let tid = take.id.clone();
    let is_upscale = take.compare_kind.as_deref() == Some("upscale")
        || take
            .preset
            .as_deref()
            .map(|p| p.starts_with("upscale:"))
            .unwrap_or(false);
    if !is_upscale {
        shot.trim_start_sec = 0.0;
        shot.trim_end_sec = if proj.sync_to_audio {
            (take.duration_sec.unwrap_or(shot.duration_sec) - shot.duration_sec).max(0.0)
        } else {
            0.0
        };
    }
    shot.takes.insert(0, take);
    shot.active_take_id = Some(tid);
    save_project_locked(paths, proj)
}

pub fn delete_take(
    paths: &AppPaths,
    project_id: &str,
    shot_id: &str,
    take_id: &str,
) -> AppResult<DirectorProject> {
    validate_project_id(project_id)?;
    let lock = project_lock(project_id);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut proj = get_project_locked(paths, project_id)?;
    let removed = {
        let shot = proj
            .shots
            .iter_mut()
            .find(|s| s.id == shot_id)
            .ok_or_else(|| AppError::msg("找不到目标分镜"))?;

        if let Some(pos) = shot.takes.iter().position(|t| t.id == take_id) {
            let r = shot.takes.remove(pos);
            if shot.active_take_id.as_deref() == Some(take_id) {
                shot.active_take_id = shot.takes.first().map(|t| t.id.clone());
            }
            Some(r)
        } else {
            None
        }
    };

    if let Some(removed) = removed {
        let norm_rel = removed.rel_path.trim().replace('\\', "/");
        let rel_still_used = proj.shots.iter().any(|s| {
            s.takes.iter().any(|t| {
                t.rel_path.trim().replace('\\', "/") == norm_rel
                    || t.source_rel_path
                        .as_deref()
                        .map(|p| p.trim().replace('\\', "/") == norm_rel)
                        .unwrap_or(false)
            })
        });
        if !rel_still_used {
            remove_project_rel_file(paths, project_id, &removed.rel_path);
        }
        if let Some(th) = removed.thumb_rel_path {
            let norm_th = th.trim().replace('\\', "/");
            let th_still_used = proj.shots.iter().any(|s| {
                s.takes.iter().any(|t| {
                    t.thumb_rel_path
                        .as_deref()
                        .map(|p| p.trim().replace('\\', "/") == norm_th)
                        .unwrap_or(false)
                })
            });
            if !th_still_used {
                remove_project_rel_file(paths, project_id, &th);
            }
        }
        // 仅当 source_rel_path 是为该 Take 单独保存的源片裁切拷贝（takes/src_*.mp4）且不再被其他地方引用时删盘
        if let Some(src_rel) = removed.source_rel_path {
            let norm = src_rel.trim().replace('\\', "/");
            let slice_prefix = format!("projects/{project_id}/takes/src_");
            if norm.starts_with(&slice_prefix) {
                let still_used = proj.shots.iter().any(|s| {
                    s.takes.iter().any(|t| {
                        t.source_rel_path
                            .as_deref()
                            .map(|p| p.trim().replace('\\', "/") == norm)
                            .unwrap_or(false)
                    })
                });
                if !still_used {
                    remove_project_rel_file(paths, project_id, &norm);
                }
            }
        }
    }
    save_project_locked(paths, proj)
}

/// 遍历并可修改 `DirectorProject` 内所有相对文件路径字段（保证打包/导入/复制零遗漏）
pub fn visit_project_rel_paths_mut<F>(proj: &mut DirectorProject, mut f: F)
where
    F: FnMut(&mut String),
{
    for clip in &mut proj.source_timeline.clips {
        f(&mut clip.rel_path);
    }
    for list in [
        &mut proj.shared.images,
        &mut proj.shared.videos,
        &mut proj.shared.audios,
    ] {
        for asset in list.iter_mut() {
            f(&mut asset.rel_path);
            if let Some(th) = asset.thumb_rel_path.as_mut() {
                f(th);
            }
        }
    }
    for track in &mut proj.audio_tracks {
        for clip in &mut track.clips {
            f(&mut clip.rel_path);
        }
    }
    for shot in &mut proj.shots {
        if let Some(sf) = shot.start_frame.as_mut() {
            f(&mut sf.rel_path);
        }
        if let Some(ef) = shot.end_frame.as_mut() {
            f(&mut ef.rel_path);
        }
        for list in [&mut shot.refs, &mut shot.ref_videos, &mut shot.ref_audios] {
            for asset in list.iter_mut() {
                f(&mut asset.rel_path);
                if let Some(th) = asset.thumb_rel_path.as_mut() {
                    f(th);
                }
            }
        }
        for pin in &mut shot.remake_pins {
            f(&mut pin.rel_path);
        }
        if let Some(ctrl) = shot.control_rel_path.as_mut() {
            f(ctrl);
        }
        if let Some(mask) = shot.mask_rel_path.as_mut() {
            f(mask);
        }
        for take in &mut shot.takes {
            f(&mut take.rel_path);
            if let Some(th) = take.thumb_rel_path.as_mut() {
                f(th);
            }
            if let Some(src) = take.source_rel_path.as_mut() {
                f(src);
            }
        }
    }
}

/// 将项目内所有字段的路径分隔符归一化为 `/`，并将 `projects/<old_id>/` 重写为 `projects/<new_id>/`
pub fn rewrite_project_rel_paths(proj: &mut DirectorProject, old_id: &str, new_id: &str) {
    let old_prefix = format!("projects/{old_id}/");
    let new_prefix = format!("projects/{new_id}/");
    visit_project_rel_paths_mut(proj, |p| {
        let norm = p.trim().replace('\\', "/");
        if let Some(rest) = norm.strip_prefix(&old_prefix) {
            *p = format!("{new_prefix}{rest}");
        } else {
            *p = norm;
        }
    });
}

fn zip_opts_for_path(path: &Path) -> SimpleFileOptions {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let already_compressed = matches!(
        ext.as_str(),
        "mp4"
            | "mov"
            | "mkv"
            | "webm"
            | "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "mp3"
            | "aac"
            | "m4a"
            | "ogg"
            | "zip"
            | "safetensors"
    );
    SimpleFileOptions::default().compression_method(if already_compressed {
        CompressionMethod::Stored
    } else {
        CompressionMethod::Deflated
    })
}

/// 导出 .mmxpack.zip 工程包：
/// 1. 完整打包 project.json 与项目内所有资产/成片/缩略图/蒙版（跳过 *.tmp 临时文件）；
/// 2. 自动收集并内嵌项目中引用的外部相对路径素材（如 outputs/quick/ 或其他项目文件），并改写包内路径为自包含路径；
/// 3. 自动附带分镜引用的本地 RefMod 角色固定卡及封面缩略图（≤256 MB），确保跨机导入零丢图零断链。
pub fn export_project_pack(paths: &AppPaths, project_id: &str, out_zip: &Path) -> AppResult<()> {
    let dir = project_dir(paths, project_id)?;
    if !dir.join("project.json").is_file() {
        return Err(AppError::msg("项目不存在"));
    }
    let mut proj = get_project(paths, project_id)?;
    let own_prefix = format!("projects/{project_id}/");

    // 收集并重写指向项目目录外部的相对路径文件（仅限 projects/ 与 outputs/，严禁打包 data/ 等敏感文件）
    let mut external_bundles: BTreeMap<String, PathBuf> = BTreeMap::new(); // zip_rel -> abs_src
    let mut ext_path_map: BTreeMap<String, String> = BTreeMap::new(); // orig_norm -> bundled_rel
    visit_project_rel_paths_mut(&mut proj, |p| {
        let norm = p.trim().replace('\\', "/");
        if norm.is_empty() {
            return;
        }
        if norm.starts_with(&own_prefix) {
            *p = norm;
            return;
        }
        if let Some(mapped) = ext_path_map.get(&norm) {
            *p = mapped.clone();
            return;
        }
        let Ok(abs) = paths.resolve_safe_rel_path_in(&norm, &["projects/", "outputs/"]) else {
            // 禁止在工程包中携带 data/config.json 等敏感相对路径
            p.clear();
            return;
        };
        if !abs.is_file() {
            *p = norm;
            return;
        }
        let hash = hex::encode(Sha256::digest(norm.as_bytes()));
        let fname = abs
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("asset.bin");
        let safe_fname: String = fname
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let zip_rel = format!("assets/ext_{}_{}", &hash[..10], safe_fname);
        let new_rel = format!("{own_prefix}{zip_rel}");
        external_bundles.insert(zip_rel, abs);
        ext_path_map.insert(norm, new_rel.clone());
        *p = new_rel;
    });

    if let Some(parent) = out_zip.parent() {
        fs::create_dir_all(parent)?;
    }
    let file = File::create(out_zip)?;
    let mut zip = ZipWriter::new(file);
    let mut added_entries: HashSet<String> = HashSet::new();

    // 1. 写入已归一化/自包含的 project.json
    let json_bytes = serde_json::to_string_pretty(&proj)?;
    zip.start_file(
        "project.json",
        SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
    )?;
    zip.write_all(json_bytes.as_bytes())?;
    added_entries.insert("project.json".to_string());

    // 2. 递归打包项目目录内所有有效文件（跳过符号链接、project.json 与 *.tmp）
    fn walk_and_add(
        base: &Path,
        cur: &Path,
        zip: &mut ZipWriter<File>,
        added: &mut HashSet<String>,
    ) -> AppResult<()> {
        for entry in fs::read_dir(cur)? {
            let entry = entry?;
            let ft = entry.file_type()?;
            if ft.is_symlink() {
                continue;
            }
            let p = entry.path();
            let rel = p
                .strip_prefix(base)
                .map_err(|_| AppError::msg("打包路径计算失败"))?
                .to_string_lossy()
                .replace('\\', "/");
            if ft.is_dir() {
                walk_and_add(base, &p, zip, added)?;
            } else if ft.is_file() {
                if rel == "project.json" || rel.ends_with(".tmp") || !added.insert(rel.clone()) {
                    continue;
                }
                zip.start_file(&rel, zip_opts_for_path(&p))?;
                let mut f = File::open(&p)?;
                std::io::copy(&mut f, zip)?;
            }
        }
        Ok(())
    }

    walk_and_add(&dir, &dir, &mut zip, &mut added_entries)?;

    // 3. 写入额外收集的外部引用素材
    for (zip_rel, abs_src) in external_bundles {
        if !added_entries.insert(zip_rel.clone()) {
            continue;
        }
        zip.start_file(&zip_rel, zip_opts_for_path(&abs_src))?;
        let mut f = File::open(&abs_src)?;
        std::io::copy(&mut f, &mut zip)?;
    }

    // 4. 打包分镜引用的本地 RefMod 角色固定卡及配套封面/元信息（单个 ≤256 MB）
    const MAX_REFMOD_PACK_BYTES: u64 = 256 * 1024 * 1024;
    let refmod_ids: BTreeSet<String> = proj
        .shots
        .iter()
        .filter_map(|s| {
            s.refmod_id
                .as_deref()
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(|v| v.trim_end_matches(".safetensors").to_string())
        })
        .collect();
    let local_refmods_dir = paths.models_dir.join("refmods");
    for rm in refmod_ids {
        if rm.contains('/') || rm.contains('\\') || rm.contains("..") {
            continue;
        }
        let st_path = local_refmods_dir.join(format!("{rm}.safetensors"));
        if let Ok(meta) = fs::metadata(&st_path) {
            if meta.is_file() && meta.len() <= MAX_REFMOD_PACK_BYTES {
                let mut candidates = vec![
                    (format!("refmods/{rm}.safetensors"), st_path),
                    (
                        format!("refmods/{rm}.meta.json"),
                        local_refmods_dir.join(format!("{rm}.meta.json")),
                    ),
                ];
                for ext in ["jpg", "jpeg", "png", "webp"] {
                    candidates.push((
                        format!("refmods/{rm}.thumb.{ext}"),
                        local_refmods_dir.join(format!("{rm}.thumb.{ext}")),
                    ));
                }
                for (entry_name, src) in candidates {
                    if src.is_file() && added_entries.insert(entry_name.clone()) {
                        zip.start_file(&entry_name, zip_opts_for_path(&src))?;
                        let mut f = File::open(&src)?;
                        std::io::copy(&mut f, &mut zip)?;
                    }
                }
            }
        }
    }

    zip.finish()?;
    Ok(())
}

const MAX_PROJECT_JSON_BYTES: u64 = 16 * 1024 * 1024;
const MAX_PACK_ENTRIES: usize = 5_000;
const MAX_PACK_TOTAL_BYTES: u64 = 20 * 1024 * 1024 * 1024;
const MAX_REFMOD_IMPORT_BYTES: u64 = 512 * 1024 * 1024;

fn sanitize_zip_entry_path(raw: &str) -> Option<(String, PathBuf)> {
    let norm = raw.replace('\\', "/");
    let trimmed = norm.trim_end_matches('/');
    if trimmed.is_empty() || trimmed.starts_with('/') || trimmed.contains(':') || trimmed.contains('\0') {
        return None;
    }
    let mut parts = Vec::new();
    let mut rel_buf = PathBuf::new();
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.is_empty() || s.contains('\0') {
                    return None;
                }
                parts.push(s.to_string());
                rel_buf.push(seg);
            }
            Component::CurDir => continue,
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if parts.is_empty() {
        return None;
    }
    Some((parts.join("/"), rel_buf))
}

fn is_allowed_refmod_pack_filename(name: &str) -> bool {
    if name.is_empty() || name.contains('/') || name.contains('\\') || name.starts_with('.') {
        return false;
    }
    let low = name.to_ascii_lowercase();
    low.ends_with(".safetensors")
        || low.ends_with(".meta.json")
        || low.ends_with(".thumb.jpg")
        || low.ends_with(".thumb.jpeg")
        || low.ends_with(".thumb.png")
        || low.ends_with(".thumb.webp")
}

fn copy_bounded<R: Read, W: Write>(reader: &mut R, writer: &mut W, max_bytes: u64) -> AppResult<u64> {
    let mut limited = reader.take(max_bytes.saturating_add(1));
    let written = std::io::copy(&mut limited, writer)?;
    if written > max_bytes {
        return Err(AppError::msg("工程包解压内容超过安全大小上限，已中止导入"));
    }
    Ok(written)
}

/// 导入 .mmxpack.zip 工程包，自动分配全新项目 ID、结构化重写全量路径并恢复随包 RefMod 角色卡
pub fn import_project_pack(paths: &AppPaths, zip_path: &Path) -> AppResult<DirectorProject> {
    import_project_pack_with_limits(
        paths,
        zip_path,
        MAX_PROJECT_JSON_BYTES,
        MAX_PACK_ENTRIES,
        MAX_PACK_TOTAL_BYTES,
        MAX_REFMOD_IMPORT_BYTES,
    )
}

fn import_project_pack_with_limits(
    paths: &AppPaths,
    zip_path: &Path,
    max_json_bytes: u64,
    max_entries: usize,
    max_total_bytes: u64,
    max_refmod_bytes: u64,
) -> AppResult<DirectorProject> {
    let file = File::open(zip_path)?;
    let mut archive = ZipArchive::new(file)?;
    if archive.len() > max_entries {
        return Err(AppError::msg(format!(
            "工程包内文件数量过多（超过上限 {max_entries}）"
        )));
    }

    // 1. 先解析并校验 project.json（有界读取），验证通过前绝不向磁盘写入任何文件（含 models/refmods/）
    let mut raw_project_json = String::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        let Some((norm, _)) = sanitize_zip_entry_path(entry.name()) else {
            return Err(AppError::msg(format!(
                "工程包包含非法路径条目: {}",
                entry.name()
            )));
        };
        if norm == "project.json" && !entry.is_dir() {
            let mut buf = Vec::new();
            copy_bounded(&mut entry, &mut buf, max_json_bytes)?;
            raw_project_json =
                String::from_utf8(buf).map_err(|_| AppError::msg("project.json 编码无效"))?;
            break;
        }
    }

    if raw_project_json.is_empty() {
        return Err(AppError::msg("工程包缺少 project.json"));
    }

    let mut proj: DirectorProject = serde_json::from_str(&raw_project_json)?;
    let new_id = format!("proj_{}", &Uuid::new_v4().simple().to_string()[..12]);
    let dest_dir = project_dir(paths, &new_id)?;
    fs::create_dir_all(&dest_dir)?;

    let mut created_refmods: Vec<PathBuf> = Vec::new();
    let extract_res: AppResult<()> = (|| {
        let mut total_written: u64 = raw_project_json.len() as u64;
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i)?;
            let Some((norm, rel_buf)) = sanitize_zip_entry_path(entry.name()) else {
                return Err(AppError::msg(format!(
                    "工程包包含非法路径条目: {}",
                    entry.name()
                )));
            };
            if norm == "project.json" {
                continue;
            }
            // 随包 RefMod 角色固定卡恢复到 models/refmods/（白名单后缀 + 体积上限 + 失败自动回滚）
            if let Some(rm_file) = norm.strip_prefix("refmods/") {
                if !entry.is_dir() {
                    if !is_allowed_refmod_pack_filename(rm_file) {
                        return Err(AppError::msg(format!(
                            "工程包 refmods 目录包含不允许的文件类型: {rm_file}"
                        )));
                    }
                    let rm_dir = crate::tela::refmod::writable_refmods(paths)?;
                    let rm_target = rm_dir.join(rm_file);
                    if !rm_target.exists() {
                        let remaining = max_total_bytes.saturating_sub(total_written);
                        let cap = max_refmod_bytes.min(remaining);
                        let mut out = File::create_new(&rm_target)?;
                        created_refmods.push(rm_target.clone());
                        let n = copy_bounded(&mut entry, &mut out, cap)?;
                        total_written = total_written.saturating_add(n);
                    }
                }
                continue;
            }
            let target = dest_dir.join(&rel_buf);
            if entry.is_dir() {
                fs::create_dir_all(&target)?;
            } else {
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                let remaining = max_total_bytes.saturating_sub(total_written);
                let mut out = File::create(&target)?;
                let n = copy_bounded(&mut entry, &mut out, remaining)?;
                total_written = total_written.saturating_add(n);
            }
        }
        Ok(())
    })();

    if let Err(e) = extract_res {
        let _ = fs::remove_dir_all(&dest_dir);
        for rm in created_refmods {
            let _ = fs::remove_file(rm);
        }
        return Err(e);
    }

    let old_id = proj.id.clone();
    rewrite_project_rel_paths(&mut proj, &old_id, &new_id);
    // 清理未指向本项目目录的不可信路径（防止恶意工程包夹带 data/config.json 或跨项目引用）
    let new_prefix = format!("projects/{new_id}/");
    visit_project_rel_paths_mut(&mut proj, |p| {
        let norm = p.trim().replace('\\', "/");
        if norm.is_empty() {
            return;
        }
        if !norm.starts_with(&new_prefix)
            || paths
                .resolve_safe_rel_path_in(&norm, &[new_prefix.as_str()])
                .is_err()
        {
            p.clear();
        }
    });
    proj.id = new_id;
    save_project(paths, proj)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_project_assets_are_published_together_or_rolled_back() {
        let paths = crate::paths::tests::make_test_paths("new_assets");
        fs::create_dir_all(&paths.root_dir).unwrap();
        let src = paths.root_dir.join("音轨.wav");
        fs::write(&src, b"sample").unwrap();
        let fresh = build_default_project(None, Some("blank"), None);
        let id = fresh.id.clone();
        let dir = project_dir(&paths, &id).unwrap();
        assert!(import_file_into_project(&paths, &id, &src, "assets").is_err());
        let failed = create_project_with_assets(&paths, fresh.clone(), |_, import| {
            import(&src)?;
            assert!(list_projects(&paths)?.is_empty());
            import(&paths.root_dir.join("missing.png"))?;
            Ok(())
        });
        assert!(failed.is_err() && !dir.exists());
        let saved = create_project_with_assets(&paths, fresh.clone(), |p, import| {
            let (rel, _) = import(&src)?;
            p.description = rel;
            Ok(())
        }).unwrap();
        assert!(create_project_with_assets(&paths, fresh, |_, _| Ok(())).is_err());
        assert_eq!(get_project(&paths, &id).unwrap().description, saved.description);
        assert_eq!(fs::read(paths.root_dir.join(saved.description)).unwrap(), b"sample");
        fs::remove_dir_all(&paths.root_dir).unwrap();
    }
    use crate::project::types::{
        DirectorAsset, DirectorAudioClip, DirectorMediaRef, DirectorRemakePin, DirectorShotLora,
        DirectorSourceClip,
    };

    #[test]
    fn queue_editor_preserves_new_take_and_pending_edits() {
        let mut latest = build_default_project(None, None, None);
        let mut edit = latest.clone();
        edit.shots[0].prompt = "edited while rendering".into();
        latest.shots[0].takes.push(DirectorShotTake {
            id: "new".into(), rel_path: "takes/test.mp4".into(), thumb_rel_path: None,
            seed: None, preset: None, model: None, duration_sec: None, width: None,
            height: None, wall_ms: None, created_at: 1, starred: false,
            source_rel_path: None, source_take_id: None, compare_kind: None,
        });
        latest.shots[0].active_take_id = Some("new".into());
        merge_completed_takes(&mut edit, &latest);
        merge_completed_takes(&mut edit, &latest);
        assert_eq!(edit.shots[0].takes.len(), 1);
        assert_eq!(edit.shots[0].active_take_id.as_deref(), Some("new"));
        assert_eq!(edit.shots[0].prompt, "edited while rendering");
    }

    #[test]
    fn test_project_pack_export_import_roundtrip_all_fields_and_external_refs() {
        let tmp_root = std::env::temp_dir().join(format!(
            "tela_pack_test_{}",
            &Uuid::new_v4().simple().to_string()[..10]
        ));
        let data_dir = tmp_root.join("data");
        let paths = AppPaths {
            portable: true,
            root_dir: tmp_root.clone(),
            models_dir: tmp_root.join("models"),
            projects_dir: tmp_root.join("projects"),
            outputs_dir: tmp_root.join("outputs"),
            cache_dir: data_dir.join("cache"),
            spill_dir: data_dir.join("spill"),
            live_preview_dir: data_dir.join("live_preview"),
            logs_dir: data_dir.join("logs"),
            config_path: data_dir.join("config.json"),
            data_dir,
            tela_runtime_dir: tmp_root.join("runtime/tela"),
            tela_bin: tmp_root.join("runtime/tela/bin/tela"),
            ffmpeg_bin: PathBuf::from("ffmpeg"),
            ffprobe_bin: PathBuf::from("ffprobe"),
        };
        fs::create_dir_all(paths.outputs_dir.join("quick/inputs")).unwrap();
        fs::create_dir_all(paths.models_dir.join("refmods")).unwrap();

        let mut proj = create_project(&paths, Some("整包测试工程".into()), Some("comic_r2v"), Some("2:3")).unwrap();
        let pid = proj.id.clone();
        let pdir = project_dir(&paths, &pid).unwrap();

        // 写齐项目内所有资产类型 + 1 份外部引用素材 + 1 份本地 RefMod 角色卡及缩略图
        fs::write(pdir.join("assets/hero.png"), b"hero-png").unwrap();
        fs::write(pdir.join("thumbs/hero.jpg"), b"hero-thumb").unwrap();
        fs::write(pdir.join("assets/ref.mp4"), b"ref-mp4").unwrap();
        fs::write(pdir.join("assets/voice.wav"), b"voice-wav").unwrap();
        fs::write(pdir.join("assets/source.mp4"), b"src-mp4").unwrap();
        fs::write(pdir.join("assets/pin.png"), b"pin-png").unwrap();
        fs::write(pdir.join("assets/ctrl.png"), b"ctrl-png").unwrap();
        fs::write(pdir.join("masks/m1.png"), b"mask-png").unwrap();
        fs::write(pdir.join("takes/t1.mp4"), b"take-mp4").unwrap();
        fs::write(pdir.join("takes/src_t2.mp4"), b"slice-src-mp4").unwrap();
        fs::write(pdir.join("takes/t2.mp4"), b"upscaled-take-mp4").unwrap();
        fs::write(pdir.join("thumbs/t1.jpg"), b"take-thumb").unwrap();
        fs::write(paths.outputs_dir.join("quick/inputs/ext_bg.png"), b"ext-bg-bytes").unwrap();
        fs::write(paths.models_dir.join("refmods/hero_card.safetensors"), b"fake-refmod").unwrap();
        fs::write(paths.models_dir.join("refmods/hero_card.thumb.jpg"), b"fake-refmod-thumb").unwrap();

        proj.description = "完整字段往返验证".into();
        proj.run_select_enabled = true;
        proj.video_track_muted = true;
        proj.video_track_volume = 0.75;
        proj.pipeline.turbo_engine = "anyflow2".into();
        proj.pipeline.latent_upscaler = "h3_3d".into();
        proj.pipeline.codec_opsd = true;
        proj.source_timeline.clips.push(DirectorSourceClip {
            id: "sc1".into(),
            rel_path: format!("projects/{pid}/assets/source.mp4"),
            original_name: Some("source.mp4".into()),
            width: 1280,
            height: 720,
            fps: 24.0,
            duration_sec: 8.5,
            frame_count: 204,
            has_audio: true,
        });
        proj.shared.images.push(DirectorAsset {
            id: "img1".into(),
            kind: "image".into(),
            slot_index: 0,
            alias: "主角".into(),
            rel_path: format!("projects\\{pid}\\assets\\hero.png"), // 刻意带反斜杠测试跨平台归一化
            original_name: Some("hero.png".into()),
            thumb_rel_path: Some(format!("projects/{pid}/thumbs/hero.jpg")),
        });
        proj.shared.videos.push(DirectorAsset {
            id: "vid1".into(),
            kind: "video".into(),
            slot_index: 0,
            alias: "动作参考".into(),
            rel_path: format!("projects/{pid}/assets/ref.mp4"),
            original_name: None,
            thumb_rel_path: None,
        });
        proj.shared.audios.push(DirectorAsset {
            id: "aud1".into(),
            kind: "audio".into(),
            slot_index: 0,
            alias: "人声".into(),
            rel_path: format!("projects/{pid}/assets/voice.wav"),
            original_name: None,
            thumb_rel_path: None,
        });
        proj.audio_tracks[0].clips.push(DirectorAudioClip {
            id: "ac1".into(),
            rel_path: format!("projects/{pid}/assets/voice.wav"),
            name: "旁白".into(),
            start_sec: 1.0,
            trim_start_sec: 0.2,
            duration_sec: 3.0,
            source_duration_sec: 5.0,
            volume: 1.2,
            fade_in_sec: 0.1,
            fade_out_sec: 0.2,
            muted: false,
            peaks: vec![0.1, 0.8, 0.4],
        });

        let s = &mut proj.shots[0];
        s.start_frame = Some(DirectorMediaRef {
            rel_path: "outputs/quick/inputs/ext_bg.png".into(), // 外部路径引用
            original_name: Some("ext_bg.png".into()),
            width: Some(1024),
            height: Some(1024),
            duration_sec: None,
        });
        s.remake_enabled = true;
        s.remake_mode = "edit".into();
        s.remake_pins.push(DirectorRemakePin {
            id: "pin1".into(),
            rel_path: format!("projects/{pid}/assets/pin.png"),
            frame: 24,
        });
        s.control_rel_path = Some(format!("projects/{pid}/assets/ctrl.png"));
        s.control_strength = 0.72;
        s.control_start = 0.1;
        s.control_end = 0.9;
        s.mask_rel_path = Some(format!("projects/{pid}/masks/m1.png"));
        s.facefix = true;
        s.refmod_id = Some("hero_card".into());
        s.refmod_strength = 0.85;
        s.ref_image_size = "1280".into();
        s.loras.push(DirectorShotLora {
            name: "style.safetensors".into(),
            strength: 0.6,
            mode: "branch".into(),
            active: true,
        });
        s.takes.push(DirectorShotTake {
            id: "t1".into(),
            rel_path: format!("projects/{pid}/takes/t1.mp4"),
            thumb_rel_path: Some(format!("projects/{pid}/thumbs/t1.jpg")),
            seed: Some(42),
            preset: Some("standard".into()),
            model: Some("h3".into()),
            duration_sec: Some(5.0),
            width: Some(1280),
            height: Some(720),
            wall_ms: Some(12345.0),
            created_at: 1000,
            starred: true,
            source_rel_path: None,
            source_take_id: None,
            compare_kind: None,
        });
        s.takes.push(DirectorShotTake {
            id: "t2".into(),
            rel_path: format!("projects/{pid}/takes/t2.mp4"),
            thumb_rel_path: None,
            seed: Some(42),
            preset: Some("upscale:relayvsr".into()),
            model: Some("relayvsr".into()),
            duration_sec: Some(5.0),
            width: Some(2560),
            height: Some(1440),
            wall_ms: Some(4567.0),
            created_at: 2000,
            starred: false,
            source_rel_path: Some(format!("projects/{pid}/takes/src_t2.mp4")),
            source_take_id: Some("t1".into()),
            compare_kind: Some("upscale".into()),
        });
        s.active_take_id = Some("t2".into());
        save_project(&paths, proj).unwrap();

        let pack_zip = tmp_root.join("backup.mmxpack.zip");
        export_project_pack(&paths, &pid, &pack_zip).unwrap();

        // 模拟跨机导入：删除原项目、外部原图与本地 RefMod
        delete_project(&paths, &pid).unwrap();
        fs::remove_file(paths.outputs_dir.join("quick/inputs/ext_bg.png")).unwrap();
        fs::remove_file(paths.models_dir.join("refmods/hero_card.safetensors")).unwrap();
        fs::remove_file(paths.models_dir.join("refmods/hero_card.thumb.jpg")).unwrap();

        let imported = import_project_pack(&paths, &pack_zip).unwrap();
        assert_ne!(imported.id, pid);
        let new_prefix = format!("projects/{}/", imported.id);

        assert_eq!(imported.description, "完整字段往返验证");
        assert!(imported.run_select_enabled);
        assert!(imported.video_track_muted);
        assert_eq!(imported.pipeline.turbo_engine, "anyflow2");
        assert_eq!(imported.pipeline.latent_upscaler, "h3_3d");
        assert!(imported.pipeline.codec_opsd);
        assert!(imported.shared.images[0].rel_path.starts_with(&new_prefix));
        assert!(paths
            .resolve_safe_rel_path(&imported.shared.images[0].rel_path)
            .unwrap()
            .is_file());
        let sf = imported.shots[0].start_frame.as_ref().unwrap();
        assert!(sf.rel_path.starts_with(&new_prefix), "外部素材应被打包重写到新项目内");
        assert_eq!(
            fs::read(paths.resolve_safe_rel_path(&sf.rel_path).unwrap()).unwrap(),
            b"ext-bg-bytes"
        );
        assert!(imported.shots[0]
            .control_rel_path
            .as_deref()
            .unwrap()
            .starts_with(&new_prefix));
        assert!(paths
            .resolve_safe_rel_path(imported.shots[0].mask_rel_path.as_deref().unwrap())
            .unwrap()
            .is_file());
        assert!(paths
            .resolve_safe_rel_path(&imported.shots[0].remake_pins[0].rel_path)
            .unwrap()
            .is_file());
        assert!(paths
            .resolve_safe_rel_path(&imported.shots[0].takes[0].rel_path)
            .unwrap()
            .is_file());
        // 验证对比原片路径在导出/导入时正确重写并随包还原，删除 Take 时同步清理独立 src_ 切片而不误删原 Take
        let t2 = &imported.shots[0].takes[1];
        assert_eq!(t2.compare_kind.as_deref(), Some("upscale"));
        assert_eq!(t2.source_take_id.as_deref(), Some("t1"));
        let t2_src = t2.source_rel_path.as_deref().unwrap();
        assert!(t2_src.starts_with(&new_prefix));
        assert!(paths.resolve_safe_rel_path(t2_src).unwrap().is_file());

        let after_del = delete_take(&paths, &imported.id, &imported.shots[0].id, "t2").unwrap();
        assert_eq!(after_del.shots[0].takes.len(), 1);
        assert!(!paths.resolve_safe_rel_path(t2_src).unwrap().exists());
        assert!(paths
            .resolve_safe_rel_path(&after_del.shots[0].takes[0].rel_path)
            .unwrap()
            .is_file());
        assert!(paths
            .resolve_safe_rel_path(&imported.audio_tracks[0].clips[0].rel_path)
            .unwrap()
            .is_file());
        // 随包 RefMod 及其缩略图均应自动还原
        assert!(paths
            .models_dir
            .join("refmods/hero_card.safetensors")
            .is_file());
        assert!(paths
            .models_dir
            .join("refmods/hero_card.thumb.jpg")
            .is_file());

        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn test_import_pack_blocks_zip_slip_zip_bomb_bad_refmod_and_secret_exfiltration() {
        let tmp_root = std::env::temp_dir().join(format!(
            "tela_pack_sec_{}",
            &Uuid::new_v4().simple().to_string()[..10]
        ));
        let data_dir = tmp_root.join("data");
        let paths = AppPaths {
            portable: true,
            root_dir: tmp_root.clone(),
            models_dir: tmp_root.join("models"),
            projects_dir: tmp_root.join("projects"),
            outputs_dir: tmp_root.join("outputs"),
            cache_dir: data_dir.join("cache"),
            spill_dir: data_dir.join("spill"),
            live_preview_dir: data_dir.join("live_preview"),
            logs_dir: data_dir.join("logs"),
            config_path: data_dir.join("config.json"),
            data_dir,
            tela_runtime_dir: tmp_root.join("runtime/tela"),
            tela_bin: tmp_root.join("runtime/tela/bin/tela"),
            ffmpeg_bin: PathBuf::from("ffmpeg"),
            ffprobe_bin: PathBuf::from("ffprobe"),
        };
        paths.ensure_dirs().unwrap();
        fs::write(&paths.config_path, r#"{"mcp":{"token":"secret_tok"}}"#).unwrap();

        // 1. zip-slip 路径穿越必须拒绝，且不能提前落盘 refmods
        let slip_zip = tmp_root.join("slip.zip");
        {
            let f = File::create(&slip_zip).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            zw.start_file("refmods/sneaky.safetensors", opts).unwrap();
            zw.write_all(b"evil").unwrap();
            zw.start_file("../escape.txt", opts).unwrap();
            zw.write_all(b"pwn").unwrap();
            zw.finish().unwrap();
        }
        assert!(import_project_pack(&paths, &slip_zip).is_err());
        assert!(!paths.models_dir.join("refmods/sneaky.safetensors").exists());

        // 2. 不允许的 refmods 扩展名必须拒绝且清理已创建的项目目录
        let mut sample_proj = build_default_project(Some("sec".into()), Some("blank"), None);
        sample_proj.shots[0].start_frame = Some(DirectorMediaRef {
            rel_path: "data/config.json".into(),
            original_name: None,
            width: None,
            height: None,
            duration_sec: None,
        });
        let sample_json = serde_json::to_string(&sample_proj).unwrap();

        let bad_rm_zip = tmp_root.join("bad_rm.zip");
        {
            let f = File::create(&bad_rm_zip).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            zw.start_file("project.json", opts).unwrap();
            zw.write_all(sample_json.as_bytes()).unwrap();
            zw.start_file("refmods/evil.sh", opts).unwrap();
            zw.write_all(b"#!/bin/sh").unwrap();
            zw.finish().unwrap();
        }
        assert!(import_project_pack(&paths, &bad_rm_zip).is_err());
        assert!(!paths.models_dir.join("refmods/evil.sh").exists());

        // 3. zip 炸弹 / 超出体积上限必须拒绝
        let bomb_zip = tmp_root.join("bomb.zip");
        {
            let f = File::create(&bomb_zip).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            zw.start_file("project.json", opts).unwrap();
            zw.write_all(sample_json.as_bytes()).unwrap();
            zw.start_file("assets/big.bin", opts).unwrap();
            zw.write_all(&vec![0u8; 4096]).unwrap();
            zw.finish().unwrap();
        }
        assert!(import_project_pack_with_limits(&paths, &bomb_zip, 1024 * 1024, 100, 1024, 1024).is_err());

        // 4. 恶意工程包夹带 data/config.json 引用，导入时必须剥离，再导出绝不能把 config.json 打入包内
        let secret_zip = tmp_root.join("secret_ref.zip");
        {
            let f = File::create(&secret_zip).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            zw.start_file("project.json", opts).unwrap();
            zw.write_all(sample_json.as_bytes()).unwrap();
            zw.finish().unwrap();
        }
        let imported = import_project_pack(&paths, &secret_zip).unwrap();
        assert_eq!(
            imported.shots[0].start_frame.as_ref().unwrap().rel_path,
            "",
            "untrusted data/config.json rel_path must be stripped on import"
        );

        // 即使直接落盘带 data/config.json 的工程，导出也不得打包 data/ 目录下的敏感文件
        let mut dirty = imported;
        dirty.shots[0].start_frame = Some(DirectorMediaRef {
            rel_path: "data/config.json".into(),
            original_name: None,
            width: None,
            height: None,
            duration_sec: None,
        });
        let dirty = save_project(&paths, dirty).unwrap();
        let re_export = tmp_root.join("re_export.zip");
        export_project_pack(&paths, &dirty.id, &re_export).unwrap();
        let mut check_arc = ZipArchive::new(File::open(&re_export).unwrap()).unwrap();
        for i in 0..check_arc.len() {
            let name = check_arc.by_index(i).unwrap().name().to_string();
            assert!(!name.contains("config.json"), "config.json must never be exported into pack");
        }

        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn test_concurrent_project_saves_are_atomic() {
        let tmp_root = std::env::temp_dir().join(format!(
            "tela_proj_conc_{}",
            &Uuid::new_v4().simple().to_string()[..10]
        ));
        let data_dir = tmp_root.join("data");
        let paths = Arc::new(AppPaths {
            portable: true,
            root_dir: tmp_root.clone(),
            models_dir: tmp_root.join("models"),
            projects_dir: tmp_root.join("projects"),
            outputs_dir: tmp_root.join("outputs"),
            cache_dir: data_dir.join("cache"),
            spill_dir: data_dir.join("spill"),
            live_preview_dir: data_dir.join("live_preview"),
            logs_dir: data_dir.join("logs"),
            config_path: data_dir.join("config.json"),
            data_dir,
            tela_runtime_dir: tmp_root.join("runtime/tela"),
            tela_bin: tmp_root.join("runtime/tela/bin/tela"),
            ffmpeg_bin: PathBuf::from("ffmpeg"),
            ffprobe_bin: PathBuf::from("ffprobe"),
        });
        paths.ensure_dirs().unwrap();
        let proj = create_project(&paths, Some("并发测试".into()), Some("blank"), None).unwrap();
        let pid = proj.id.clone();

        let mut handles = Vec::new();
        for t in 0..6 {
            let p = paths.clone();
            let id = pid.clone();
            handles.push(std::thread::spawn(move || {
                for i in 0..5 {
                    let mut cur = get_project(&p, &id).unwrap();
                    cur.description = format!("t{t}_i{i}");
                    save_project(&p, cur).unwrap();
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        let final_proj = get_project(&paths, &pid).unwrap();
        assert_eq!(final_proj.id, pid);

        let _ = fs::remove_dir_all(&tmp_root);
    }
}
