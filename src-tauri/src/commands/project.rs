// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! 导演台项目 CRUD、媒体导入、音视频抽帧/转码、场景切镜、整片导出与素材资产列表命令

use std::cmp::Reverse;
use std::path::PathBuf;

use crate::commands::{AppState, HistoryAssetItem, ImportedMediaResponse, ProbedAudioInfo};
use crate::error::{AppError, AppResult};
use crate::media::ffmpeg::{self, DetectShotsResponse, ProbedVideoInfo};
use crate::project::store;
use crate::project::types::{
    DirectorMediaRef, DirectorProject, DirectorProjectSummary, DirectorSourceClip,
};
use crate::quick_lab;

pub async fn list_projects(state: &AppState) -> AppResult<Vec<DirectorProjectSummary>> {
    store::list_projects(&state.paths)
}

pub async fn get_project(state: &AppState, project_id: String) -> AppResult<DirectorProject> {
    store::get_project(&state.paths, &project_id)
}

pub async fn create_project(
    state: &AppState,
    title: Option<String>,
    template: Option<String>,
    aspect_ratio: Option<String>,
) -> AppResult<DirectorProject> {
    store::create_project(
        &state.paths,
        title,
        template.as_deref(),
        aspect_ratio.as_deref(),
    )
}

pub async fn rename_project(
    state: &AppState,
    project_id: String,
    title: String,
) -> AppResult<DirectorProjectSummary> {
    store::rename_project(&state.paths, &project_id, &title)
}

pub async fn duplicate_project(
    state: &AppState,
    project_id: String,
) -> AppResult<DirectorProject> {
    store::duplicate_project(&state.paths, &project_id)
}

pub async fn open_project_folder(state: &AppState, project_id: String) -> AppResult<()> {
    let dir = store::project_dir(&state.paths, &project_id)?;
    if !dir.exists() {
        return Err(AppError::msg("项目目录不存在"));
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(&dir)
            .spawn()
            .map_err(|e| AppError::msg(format!("打开项目目录失败: {e}")))?;
    }
    Ok(())
}

pub async fn save_project(
    state: &AppState,
    project: DirectorProject,
) -> AppResult<DirectorProject> {
    store::save_editor_project(&state.paths, project)
}

pub async fn delete_project(state: &AppState, project_id: String) -> AppResult<()> {
    store::delete_project(&state.paths, &project_id)
}

pub async fn import_project_media(
    state: &AppState,
    project_id: String,
    source_path: String,
    kind: String,
) -> AppResult<ImportedMediaResponse> {
    let src = PathBuf::from(&source_path);
    let (rel_path, orig_name) =
        store::import_file_into_project(&state.paths, &project_id, &src, "assets")?;
    state.paths.cleanup_uploaded_temp_file(&src);
    let abs = state.paths.resolve_safe_rel_path(&rel_path)?;

    let mut probed: Option<ProbedVideoInfo> = None;
    let mut thumb_rel_path: Option<String> = None;
    let mut audio_peaks: Option<Vec<f32>> = None;

    if kind == "video" {
        probed = ffmpeg::probe_video(&state.paths, &abs).await.ok();
        let proj_dir = store::project_dir(&state.paths, &project_id)?;
        let stem = abs.file_stem().and_then(|s| s.to_str()).unwrap_or("clip");
        let thumb_abs = proj_dir.join("thumbs").join(format!("{stem}.jpg"));
        if ffmpeg::generate_thumbnail(&state.paths, &abs, &thumb_abs)
            .await
            .is_ok()
        {
            thumb_rel_path = state.paths.to_rel_path(&thumb_abs);
        }
    } else if kind == "image" {
        let proj_dir = store::project_dir(&state.paths, &project_id)?;
        let stem = abs.file_stem().and_then(|s| s.to_str()).unwrap_or("img");
        let thumb_abs = proj_dir.join("thumbs").join(format!("{stem}.jpg"));
        if ffmpeg::generate_image_thumbnail(&state.paths, &abs, &thumb_abs)
            .await
            .is_ok()
        {
            thumb_rel_path = state.paths.to_rel_path(&thumb_abs);
        }
    } else if kind == "audio" {
        probed = ffmpeg::probe_video(&state.paths, &abs).await.ok();
        audio_peaks = ffmpeg::extract_audio_peaks(&state.paths, &abs, 240).await.ok();
    }

    let url = state.media_server.media_url(&rel_path);
    let thumb_url = thumb_rel_path
        .as_deref()
        .map(|r| state.media_server.media_url(r));

    Ok(ImportedMediaResponse {
        media: DirectorMediaRef {
            rel_path,
            original_name: Some(orig_name),
            width: probed.as_ref().map(|p| p.width),
            height: probed.as_ref().map(|p| p.height),
            duration_sec: probed.as_ref().map(|p| p.duration_sec),
        },
        url,
        thumb_rel_path,
        thumb_url,
        probed,
        audio_peaks,
    })
}

pub async fn probe_project_audio(
    state: &AppState,
    rel_path: String,
) -> AppResult<ProbedAudioInfo> {
    let abs = state.paths.resolve_safe_rel_path(&rel_path)?;
    if !abs.is_file() {
        return Err(AppError::msg("音频文件不存在"));
    }
    let info = ffmpeg::probe_video(&state.paths, &abs).await.ok();
    let peaks = ffmpeg::extract_audio_peaks(&state.paths, &abs, 240)
        .await
        .unwrap_or_default();
    let dur = info
        .map(|i| i.duration_sec)
        .filter(|d| *d > 0.05)
        .unwrap_or(5.0);
    Ok(ProbedAudioInfo {
        duration_sec: dur,
        peaks,
    })
}

pub async fn import_source_clip(
    state: &AppState,
    project_id: String,
    source_path: String,
) -> AppResult<DirectorSourceClip> {
    let src = PathBuf::from(&source_path);
    let (rel_path, orig_name) =
        store::import_file_into_project(&state.paths, &project_id, &src, "assets")?;
    state.paths.cleanup_uploaded_temp_file(&src);
    let abs = state.paths.resolve_safe_rel_path(&rel_path)?;
    let info = ffmpeg::probe_video(&state.paths, &abs).await?;

    Ok(DirectorSourceClip {
        id: format!("clip_{}", &uuid::Uuid::new_v4().simple().to_string()[..10]),
        rel_path,
        original_name: Some(orig_name),
        width: info.width,
        height: info.height,
        fps: info.fps,
        duration_sec: info.duration_sec,
        frame_count: info.frame_count,
        has_audio: info.has_audio,
    })
}

pub async fn save_shot_mask_png(
    state: &AppState,
    project_id: String,
    png_bytes: Vec<u8>,
) -> AppResult<String> {
    if png_bytes.is_empty() {
        return Err(AppError::msg("蒙版图像数据为空"));
    }
    store::save_raw_png_into_project(&state.paths, &project_id, "masks", "mask", &png_bytes)
}

pub async fn remove_project_file(
    state: &AppState,
    project_id: String,
    rel_path: String,
) -> AppResult<()> {
    store::remove_project_rel_file(&state.paths, &project_id, &rel_path);
    Ok(())
}

pub async fn delete_shot_take(
    state: &AppState,
    project_id: String,
    shot_id: String,
    take_id: String,
) -> AppResult<DirectorProject> {
    store::delete_take(&state.paths, &project_id, &shot_id, &take_id)
}

pub async fn capture_video_frame(
    state: &AppState,
    project_id: String,
    video_rel_path: String,
    time_sec: f64,
) -> AppResult<ImportedMediaResponse> {
    let vid_abs = state
        .paths
        .resolve_safe_rel_path_in(&video_rel_path, &["projects/", "outputs/", "data/uploads/"])?;
    let proj_dir = store::ensure_project_exists(&state.paths, &project_id)?;
    let uid = &uuid::Uuid::new_v4().simple().to_string()[..10];
    let out_png = proj_dir.join("assets").join(format!("frame_{uid}.png"));
    ffmpeg::capture_frame(&state.paths, &vid_abs, time_sec, &out_png).await?;

    let rel_path = state
        .paths
        .to_rel_path(&out_png)
        .ok_or_else(|| AppError::msg("无法计算截帧路径"))?;
    let url = state.media_server.media_url(&rel_path);
    Ok(ImportedMediaResponse {
        media: DirectorMediaRef {
            rel_path,
            original_name: Some(format!("截帧_{:.1}s.png", time_sec.max(0.0))),
            width: None,
            height: None,
            duration_sec: None,
        },
        url,
        thumb_rel_path: None,
        thumb_url: None,
        probed: None,
        audio_peaks: None,
    })
}

pub async fn extract_video_audio(
    state: &AppState,
    project_id: String,
    video_rel_path: String,
) -> AppResult<ImportedMediaResponse> {
    let vid_abs = state
        .paths
        .resolve_safe_rel_path_in(&video_rel_path, &["projects/", "outputs/", "data/uploads/"])?;
    let proj_dir = store::ensure_project_exists(&state.paths, &project_id)?;
    let uid = &uuid::Uuid::new_v4().simple().to_string()[..10];
    let out_wav = proj_dir.join("assets").join(format!("audio_{uid}.wav"));
    ffmpeg::extract_audio(&state.paths, &vid_abs, &out_wav).await?;

    let probed = ffmpeg::probe_video(&state.paths, &out_wav).await.ok();
    let audio_peaks = ffmpeg::extract_audio_peaks(&state.paths, &out_wav, 240).await.ok();

    let rel_path = state
        .paths
        .to_rel_path(&out_wav)
        .ok_or_else(|| AppError::msg("无法计算音轨路径"))?;
    let url = state.media_server.media_url(&rel_path);
    Ok(ImportedMediaResponse {
        media: DirectorMediaRef {
            rel_path,
            original_name: Some("提取音轨.wav".to_string()),
            width: None,
            height: None,
            duration_sec: probed.as_ref().map(|p| p.duration_sec),
        },
        url,
        thumb_rel_path: None,
        thumb_url: None,
        probed,
        audio_peaks,
    })
}

pub async fn detect_video_scenes(
    state: &AppState,
    video_rel_path: String,
    threshold: Option<f64>,
    min_scene_sec: Option<f64>,
) -> AppResult<DetectShotsResponse> {
    let vid_abs = state.paths.resolve_safe_rel_path(&video_rel_path)?;
    ffmpeg::detect_scenes(
        &state.paths,
        &vid_abs,
        threshold.unwrap_or(0.32),
        min_scene_sec.unwrap_or(1.5),
    )
    .await
}


pub async fn export_project_movie(
    state: &AppState,
    project_id: String,
    out_path: Option<String>,
    scale_mode: Option<String>,
    mute_audio: Option<bool>,
    upscaler: Option<String>,
) -> AppResult<String> {
    let cfg = state.config.read().await.clone();
    let res = crate::project::export::export_project_movie(
        Some(&state.events),
        &state.paths,
        Some(crate::project::export::ExportUpscaleEnv {
            media_server: &state.media_server,
            supervisor: &state.supervisor,
            controller: &state.render_ctrl,
            cfg: &cfg,
        }),
        &project_id,
        out_path,
        scale_mode,
        upscaler,
        mute_audio.unwrap_or(false),
        "director_export",
    )
    .await?;
    Ok(res.output_path)
}

pub async fn export_project_pack(
    state: &AppState,
    project_id: String,
    out_zip_path: String,
) -> AppResult<String> {
    let trimmed = out_zip_path.trim();
    let dest = if trimmed.is_empty() || trimmed.starts_with("__web_auto__") {
        let proj = store::get_project(&state.paths, &project_id)?;
        let safe_title: String = proj
            .title
            .chars()
            .map(|c| {
                if c.is_alphanumeric() || c == '_' || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .take(30)
            .collect();
        let ts = chrono::Local::now().format("%Y%m%d_%H%M%S");
        state.paths.outputs_dir.join(format!(
            "{}_{}.mmxpack.zip",
            if safe_title.is_empty() {
                "project"
            } else {
                &safe_title
            },
            ts
        ))
    } else {
        PathBuf::from(trimmed)
    };
    store::export_project_pack(&state.paths, &project_id, &dest)?;
    Ok(dest.to_string_lossy().to_string())
}

pub async fn import_project_pack(
    state: &AppState,
    zip_path: String,
) -> AppResult<DirectorProject> {
    let p = PathBuf::from(zip_path);
    let res = store::import_project_pack(&state.paths, &p);
    state.paths.cleanup_uploaded_temp_file(&p);
    res
}


pub async fn list_history_assets(
    state: &AppState,
    limit: Option<usize>,
) -> AppResult<Vec<HistoryAssetItem>> {
    Ok(collect_history_assets(&state.paths, limit.unwrap_or(200)))
}

/// 统一收集全客户端历史素材（快速创作产物、项目分镜/剧组资产/工作坊图/截帧/提取音轨、历史上传目录与导出成片）
pub(crate) fn collect_history_assets(
    paths: &crate::paths::AppPaths,
    limit: usize,
) -> Vec<HistoryAssetItem> {
    use std::collections::HashSet;

    let max_items = limit.clamp(10, 500);
    let mut items: Vec<HistoryAssetItem> = Vec::new();
    let mut seen_rel: HashSet<String> = HashSet::new();

    let classify_media_ext = |path: &std::path::Path| -> Option<&'static str> {
        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        match ext.as_str() {
            "png" | "jpg" | "jpeg" | "webp" | "bmp" => Some("image"),
            "mp4" | "mov" | "mkv" | "webm" | "avi" => Some("video"),
            "wav" | "mp3" | "flac" | "aac" | "m4a" | "ogg" => Some("audio"),
            _ => None,
        }
    };

    let file_mtime_ms = |entry: &std::fs::DirEntry, fallback: i64| -> i64 {
        entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(fallback)
    };

    let mut push_if_exists = |rel: String,
                              thumb: Option<String>,
                              media_type: &str,
                              filename: String,
                              source_label: &str,
                              subtitle: Option<String>,
                              created_at: i64| {
        let norm = rel.trim().replace('\\', "/");
        if norm.is_empty() || seen_rel.contains(&norm) {
            return;
        }
        let Ok(abs) = paths.resolve_safe_rel_path(&norm) else {
            return;
        };
        if !abs.is_file() {
            return;
        }
        seen_rel.insert(norm.clone());
        let valid_thumb = thumb.and_then(|t| {
            let tn = t.trim().replace('\\', "/");
            paths
                .resolve_safe_rel_path(&tn)
                .ok()
                .filter(|p| p.is_file())
                .map(|_| tn)
        });
        items.push(HistoryAssetItem {
            id: format!("hist_{}", &uuid::Uuid::new_v4().simple().to_string()[..10]),
            media_type: media_type.to_string(),
            rel_path: norm,
            thumb_rel_path: valid_thumb,
            filename,
            source_label: source_label.to_string(),
            subtitle,
            created_at,
        });
    };

    if let Ok(quick_items) = quick_lab::list_history(paths) {
        for q in quick_items {
            let is_img = q.kind == "image"
                || matches!(
                    std::path::Path::new(&q.rel_path)
                        .extension()
                        .and_then(|s| s.to_str())
                        .map(|s| s.to_ascii_lowercase())
                        .as_deref(),
                    Some("png" | "jpg" | "jpeg" | "webp" | "bmp")
                );
            let mtype = if is_img { "image" } else { "video" };
            let src_label = match q.kind.as_str() {
                "image" => "快速静帧",
                "upscale" => "超清放大",
                _ => "快速视频",
            };
            let fname = if q.prompt.trim().is_empty() {
                q.rel_path
                    .rsplit('/')
                    .next()
                    .unwrap_or("quick_output")
                    .to_string()
            } else {
                q.prompt.chars().take(28).collect()
            };
            push_if_exists(
                q.rel_path,
                q.thumb_rel_path,
                mtype,
                fname,
                src_label,
                q.model,
                q.created_at,
            );
        }
    }

    if let Ok(summaries) = store::list_projects(paths) {
        for sum in summaries {
            let Ok(proj) = store::get_project(paths, &sum.id) else {
                continue;
            };
            for shot in &proj.shots {
                for take in &shot.takes {
                    let fname = format!("{} · {}", proj.title, shot.title);
                    push_if_exists(
                        take.rel_path.clone(),
                        take.thumb_rel_path.clone(),
                        "video",
                        fname,
                        "分镜成片",
                        take.preset.clone(),
                        take.created_at,
                    );
                }
            }
            for img in &proj.shared.images {
                push_if_exists(
                    img.rel_path.clone(),
                    None,
                    "image",
                    img.alias.clone().if_empty_or(|| {
                        img.original_name
                            .clone()
                            .unwrap_or_else(|| "项目图片".into())
                    }),
                    "剧组图片",
                    Some(proj.title.clone()),
                    proj.updated_at,
                );
            }
            for vid in &proj.shared.videos {
                push_if_exists(
                    vid.rel_path.clone(),
                    vid.thumb_rel_path.clone(),
                    "video",
                    vid.alias.clone().if_empty_or(|| {
                        vid.original_name
                            .clone()
                            .unwrap_or_else(|| "项目视频".into())
                    }),
                    "剧组视频",
                    Some(proj.title.clone()),
                    proj.updated_at,
                );
            }
            for aud in &proj.shared.audios {
                push_if_exists(
                    aud.rel_path.clone(),
                    None,
                    "audio",
                    aud.alias.clone().if_empty_or(|| {
                        aud.original_name
                            .clone()
                            .unwrap_or_else(|| "项目音频".into())
                    }),
                    "剧组音频",
                    Some(proj.title.clone()),
                    proj.updated_at,
                );
            }
            if let Ok(pdir) = store::project_dir(paths, &proj.id) {
                let assets_dir = pdir.join("assets");
                if let Ok(entries) = std::fs::read_dir(&assets_dir) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        if !p.is_file() {
                            continue;
                        }
                        let Some(name) = p.file_name().and_then(|s| s.to_str()) else {
                            continue;
                        };
                        let lower = name.to_ascii_lowercase();
                        let (mtype, label) =
                            if lower.starts_with("workshop_") && lower.ends_with(".png") {
                                ("image", "工作坊生图")
                            } else if lower.starts_with("frame_") && lower.ends_with(".png") {
                                ("image", "视频截帧")
                            } else if lower.starts_with("audio_")
                                && (lower.ends_with(".wav") || lower.ends_with(".mp3"))
                            {
                                ("audio", "提取音轨")
                            } else if lower.starts_with("mask_") {
                                continue;
                            } else if let Some(kind) = classify_media_ext(&p) {
                                (kind, "历史上传")
                            } else {
                                continue;
                            };
                        let mtime = file_mtime_ms(&entry, proj.updated_at);
                        if let Some(rel) = paths.to_rel_path(&p) {
                            push_if_exists(
                                rel,
                                None,
                                mtype,
                                name.to_string(),
                                label,
                                Some(proj.title.clone()),
                                mtime,
                            );
                        }
                    }
                }
            }
        }
    }

    // 扫描快速创作历史上传暂存目录（outputs/quick/inputs & outputs/quick/sources），支持所有参考图入口一键复用历史上传素材
    let quick_root = paths.outputs_dir.join("quick");
    for (sub_dir, src_label, sub_hint) in [
        ("inputs", "历史上传", "快捷创作上传"),
        ("sources", "历史上传", "参考原素材"),
        ("cloud", "云端取回", "已校验的云端作品"),
    ] {
        let base = if sub_dir == "cloud" { &paths.outputs_dir } else { &quick_root };
        if let Ok(entries) = std::fs::read_dir(base.join(sub_dir)) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_file() {
                    continue;
                }
                let Some(mtype) = classify_media_ext(&p) else {
                    continue;
                };
                let name = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("upload")
                    .to_string();
                if sub_dir == "sources" && name.starts_with("pass1_") {
                    continue;
                }
                let mtime = file_mtime_ms(&entry, 0);
                if let Some(rel) = paths.to_rel_path(&p) {
                    push_if_exists(
                        rel,
                        None,
                        mtype,
                        name,
                        src_label,
                        Some(sub_hint.to_string()),
                        mtime,
                    );
                }
            }
        }
    }

    if let Ok(entries) = std::fs::read_dir(&paths.outputs_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let Some(ext) = p.extension().and_then(|s| s.to_str()) else {
                continue;
            };
            if !ext.eq_ignore_ascii_case("mp4") && !ext.eq_ignore_ascii_case("mov") {
                continue;
            }
            let name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("export.mp4")
                .to_string();
            let mtime = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            if let Some(rel) = paths.to_rel_path(&p) {
                push_if_exists(rel, None, "video", name, "导出成片", None, mtime);
            }
        }
    }

    items.sort_by_key(|i| Reverse(i.created_at));
    items.truncate(max_items);
    items
}

pub async fn import_project_media_from_rel(
    state: &AppState,
    project_id: String,
    source_rel_path: String,
    kind: String,
) -> AppResult<ImportedMediaResponse> {
    let abs_src = state.paths.resolve_safe_rel_path_in(
        &source_rel_path,
        &["projects/", "outputs/", "data/uploads/"],
    )?;
    if !abs_src.is_file() {
        return Err(AppError::msg("目标历史文件不存在"));
    }
    import_project_media(
        state,
        project_id,
        abs_src.to_string_lossy().to_string(),
        kind,
    )
    .await
}

pub async fn import_source_clip_from_rel(
    state: &AppState,
    project_id: String,
    source_rel_path: String,
) -> AppResult<DirectorSourceClip> {
    let abs_src = state.paths.resolve_safe_rel_path_in(
        &source_rel_path,
        &["projects/", "outputs/", "data/uploads/"],
    )?;
    if !abs_src.is_file() {
        return Err(AppError::msg("目标历史视频不存在"));
    }
    import_source_clip(state, project_id, abs_src.to_string_lossy().to_string()).await
}


trait StrEmptyFallback {
    fn if_empty_or(self, f: impl FnOnce() -> String) -> String;
}

impl StrEmptyFallback for String {
    fn if_empty_or(self, f: impl FnOnce() -> String) -> String {
        if self.trim().is_empty() {
            f()
        } else {
            self
        }
    }
}
