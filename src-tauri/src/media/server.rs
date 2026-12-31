// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! 本地 loopback 流式媒体 HTTP 服务：
//! 完整支持 HTTP 206 Partial Content (Range) 秒拖 MP4，彻底告别 base64 与全量读盘。

use std::collections::HashMap;
use std::io::SeekFrom;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use rand::distributions::Alphanumeric;
use rand::Rng;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, Semaphore};
use tokio_util::io::ReaderStream;
use tower_http::cors::{Any, CorsLayer};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::mcp::access::constant_time_eq_secret;
use crate::paths::{verify_path_within_dir, AppPaths};
use crate::process::silent_tokio_cmd;

const MAX_CONCURRENT_MEDIA_FFMPEG: usize = 3;
const THUMB_TIMEOUT_SECS: u64 = 30;
const COMPAT_PREVIEW_TIMEOUT_SECS: u64 = 300;

struct TempFileGuard {
    path: Option<PathBuf>,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    fn disarm(&mut self) {
        self.path = None;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if let Some(p) = self.path.take() {
            let _ = std::fs::remove_file(p);
        }
    }
}

#[derive(Clone)]
struct MediaServerState {
    root_dir: PathBuf,
    ffmpeg_bin: PathBuf,
    token: String,
    transcode_locks: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
    ffmpeg_sem: Arc<Semaphore>,
}

#[derive(Debug, Clone)]
pub struct LocalMediaServer {
    pub base_url: String,
    pub token: String,
}

#[derive(Deserialize)]
struct MediaQuery {
    token: String,
    path: String,
    #[serde(default)]
    compat: Option<u8>,
    #[serde(default)]
    thumb: Option<u8>,
    #[serde(default)]
    w: Option<u32>,
}

impl LocalMediaServer {
    /// 供无头 WebUI 服务同端口挂载 `/media` 时使用（`base_url` 为空字符串，前端走同源相对路径）
    pub fn from_parts(base_url: String, token: String) -> Self {
        Self { base_url, token }
    }

    /// 构建可复用的 Axum `/media` 子路由（支持 HTTP 206 Range 流式播放与超大视频兼容预览代理）
    pub fn build_router(root_dir: PathBuf, token: String) -> Router {
        let ffmpeg_bin = detect_ffmpeg_bin(&root_dir);
        Self::build_router_with_ffmpeg(root_dir, ffmpeg_bin, token)
    }

    pub fn build_router_with_ffmpeg(
        root_dir: PathBuf,
        ffmpeg_bin: PathBuf,
        token: String,
    ) -> Router {
        let state = Arc::new(MediaServerState {
            root_dir,
            ffmpeg_bin,
            token,
            transcode_locks: Arc::new(Mutex::new(HashMap::new())),
            ffmpeg_sem: Arc::new(Semaphore::new(MAX_CONCURRENT_MEDIA_FFMPEG)),
        });
        let cors = CorsLayer::new()
            .allow_origin(Any)
            .allow_methods(Any)
            .allow_headers(Any);
        Router::new()
            .route("/media", get(serve_media_file))
            .layer(cors)
            .with_state(state)
    }

    pub async fn start(paths: &AppPaths) -> AppResult<Self> {
        let token: String = rand::thread_rng()
            .sample_iter(&Alphanumeric)
            .take(28)
            .map(char::from)
            .collect();

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| AppError::msg(format!("媒体流端口绑定失败: {e}")))?;
        let addr = listener.local_addr()?;
        let base_url = format!("http://127.0.0.1:{}", addr.port());

        let app = Self::build_router_with_ffmpeg(
            paths.root_dir.clone(),
            paths.ffmpeg_bin.clone(),
            token.clone(),
        ).merge(crate::compute::router(addr.to_string(), false));

        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        Ok(Self { base_url, token })
    }

    pub fn media_url(&self, rel_path: &str) -> String {
        let norm = rel_path.trim().replace('\\', "/");
        format!(
            "{}/media?token={}&path={}",
            self.base_url,
            self.token,
            urlencoding::encode(&norm)
        )
    }
}

fn snap_thumb_width(raw: u32) -> u32 {
    if raw <= 240 {
        240
    } else if raw <= 480 {
        480
    } else if raw <= 720 {
        720
    } else {
        960
    }
}

fn sanitize_media_rel_path(raw: &str) -> Option<(String, PathBuf)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') || trimmed.contains(':') {
        return None;
    }
    let cleaned = trimmed.replace('\\', "/");
    if cleaned.starts_with('/') {
        return None;
    }
    let mut parts = Vec::new();
    let mut buf = PathBuf::new();
    for comp in Path::new(&cleaned).components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.is_empty() {
                    return None;
                }
                parts.push(s.to_string());
                buf.push(seg);
            }
            Component::CurDir => continue,
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if parts.is_empty() {
        return None;
    }
    Some((parts.join("/"), buf))
}

async fn serve_media_file(
    State(state): State<Arc<MediaServerState>>,
    Query(q): Query<MediaQuery>,
    headers: HeaderMap,
) -> Response {
    if !constant_time_eq_secret(&q.token, &state.token) {
        return (StatusCode::UNAUTHORIZED, "unauthorized").into_response();
    }

    let Some((cleaned, rel_buf)) = sanitize_media_rel_path(&q.path) else {
        return (StatusCode::BAD_REQUEST, "invalid path").into_response();
    };

    // 仅允许读取便携根目录下的 projects / outputs / data/live_preview，以及角色固定卡缩略图（仅限图片扩展名）
    let allowed_sub: Option<&str> = if cleaned.starts_with("projects/") {
        Some("projects")
    } else if cleaned.starts_with("outputs/") {
        Some("outputs")
    } else if cleaned.starts_with("data/live_preview/") {
        Some("data/live_preview")
    } else if cleaned.starts_with("models/refmods/") && is_image_path(Path::new(&cleaned)) {
        Some("models/refmods")
    } else {
        None
    };
    let Some(allowed_sub) = allowed_sub else {
        return (StatusCode::FORBIDDEN, "forbidden path").into_response();
    };

    let full_path = state.root_dir.join(&rel_buf);
    let sub_root = state.root_dir.join(allowed_sub);
    if verify_path_within_dir(&full_path, &sub_root).is_err() {
        return (StatusCode::FORBIDDEN, "forbidden path").into_response();
    }

    // A linked models folder is supported, but a linked workspace media root must
    // never grant access to arbitrary files outside its declared subdirectory.
    if allowed_sub != "models/refmods" && !state.root_dir.canonicalize().ok()
        .zip(full_path.canonicalize().ok())
        .is_some_and(|(root, file)| file.starts_with(root.join(allowed_sub)))
    {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    }
    let orig_meta = match tokio::fs::metadata(&full_path).await {
        Ok(m) if m.is_file() => m,
        _ => return (StatusCode::NOT_FOUND, "not found").into_response(),
    };

    // 1) 当请求 `thumb=1` 时，按需生成并落盘缓存轻量 JPEG 缩略图（图片/视频均支持，零 base64，加速列表加载）
    // 2) 当请求 `compat=1` 且为视频时，生成并缓存浏览器硬件解码兼容的 H.264 High@L5.1 + faststart 预览代理
    //    （解决 4K/8K 如 4096×7168 超出 Chromium H.264 4096px 限制导致的黑屏或不同步；原始高分文件丝毫不动）
    let serve_path = if q.thumb.unwrap_or(0) != 0
        && (is_image_path(&full_path) || is_video_path(&full_path))
    {
        let max_w = snap_thumb_width(q.w.unwrap_or(480));
        ensure_media_thumbnail(&state, &cleaned, &full_path, &orig_meta, max_w)
            .await
            .unwrap_or_else(|| full_path.clone())
    } else if q.compat.unwrap_or(0) != 0 && is_video_path(&full_path) {
        ensure_compat_video_preview(&state, &cleaned, &full_path, &orig_meta)
            .await
            .unwrap_or_else(|| full_path.clone())
    } else {
        full_path.clone()
    };

    let mut file = match File::open(&serve_path).await {
        Ok(f) => f,
        Err(_) => return (StatusCode::NOT_FOUND, "not found").into_response(),
    };
    let meta = match file.metadata().await {
        Ok(m) if m.is_file() => m,
        _ => return (StatusCode::NOT_FOUND, "not found").into_response(),
    };

    let file_size = meta.len();
    let mime = mime_guess::from_path(&serve_path)
        .first_or_octet_stream()
        .essence_str()
        .to_string();

    let cache_ctrl = if cleaned.starts_with("data/live_preview/") {
        "no-store"
    } else {
        "public, max-age=3600"
    };

    if let Some(range_hdr) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some((start, end)) = parse_byte_range(range_hdr, file_size) {
            let chunk_len = end - start + 1;
            if file.seek(SeekFrom::Start(start)).await.is_err() {
                return (StatusCode::INTERNAL_SERVER_ERROR, "seek failed").into_response();
            }
            let stream = ReaderStream::new(file.take(chunk_len));
            let mut resp = Response::new(Body::from_stream(stream));
            *resp.status_mut() = StatusCode::PARTIAL_CONTENT;
            let h = resp.headers_mut();
            if let Ok(v) = HeaderValue::from_str(&mime) {
                h.insert(header::CONTENT_TYPE, v);
            }
            h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
            if let Ok(v) = HeaderValue::from_str(&chunk_len.to_string()) {
                h.insert(header::CONTENT_LENGTH, v);
            }
            if let Ok(v) = HeaderValue::from_str(&format!("bytes {start}-{end}/{file_size}")) {
                h.insert(header::CONTENT_RANGE, v);
            }
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_ctrl));
            return resp;
        }
        let mut resp = (StatusCode::RANGE_NOT_SATISFIABLE, "invalid range").into_response();
        if let Ok(v) = HeaderValue::from_str(&format!("bytes */{file_size}")) {
            resp.headers_mut().insert(header::CONTENT_RANGE, v);
        }
        return resp;
    }

    let stream = ReaderStream::new(file);
    let mut resp = Response::new(Body::from_stream(stream));
    *resp.status_mut() = StatusCode::OK;
    let h = resp.headers_mut();
    if let Ok(v) = HeaderValue::from_str(&mime) {
        h.insert(header::CONTENT_TYPE, v);
    }
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    if let Ok(v) = HeaderValue::from_str(&file_size.to_string()) {
        h.insert(header::CONTENT_LENGTH, v);
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_ctrl));
    resp
}

fn parse_byte_range(range: &str, file_size: u64) -> Option<(u64, u64)> {
    if file_size == 0 {
        return None;
    }
    let spec = range.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (s_part, e_part) = spec.split_once('-')?;
    if s_part.is_empty() {
        let suffix: u64 = e_part.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = file_size.saturating_sub(suffix);
        return Some((start, file_size - 1));
    }
    let start: u64 = s_part.parse().ok()?;
    if start >= file_size {
        return None;
    }
    let end = if e_part.is_empty() {
        file_size - 1
    } else {
        e_part.parse::<u64>().ok()?.min(file_size - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

fn detect_ffmpeg_bin(root_dir: &Path) -> PathBuf {
    if let Ok(env_bin) = std::env::var("TELA_FFMPEG") {
        let p = PathBuf::from(env_bin.trim());
        if p.is_file() {
            return p;
        }
    }
    #[cfg(windows)]
    {
        let bundled = root_dir.join("runtime").join("ffmpeg").join("ffmpeg.exe");
        if bundled.is_file() {
            return bundled;
        }
        PathBuf::from("ffmpeg.exe")
    }
    #[cfg(not(windows))]
    {
        let bundled = root_dir.join("runtime").join("ffmpeg").join("ffmpeg");
        if bundled.is_file() {
            return bundled;
        }
        let sys = PathBuf::from("/usr/bin/ffmpeg");
        if sys.is_file() {
            return sys;
        }
        PathBuf::from("ffmpeg")
    }
}

fn is_video_path(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("mp4" | "mov" | "mkv" | "webm" | "avi" | "m4v")
    )
}

fn is_image_path(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("png" | "jpg" | "jpeg" | "webp" | "bmp")
    )
}

/// 按内容标识（相对路径 + 体积 + 修改时间 + 目标宽度）按需生成并落盘缓存轻量 JPEG 缩略图（零 base64）
async fn ensure_media_thumbnail(
    state: &MediaServerState,
    rel_path: &str,
    src_path: &Path,
    meta: &std::fs::Metadata,
    max_w: u32,
) -> Option<PathBuf> {
    let is_vid = is_video_path(src_path);
    // 已足够轻量的原图（≤ 36 KB）无需再转码，直接返回以降低首次延迟
    if !is_vid && meta.len() <= 36 * 1024 {
        return Some(src_path.to_path_buf());
    }

    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hasher = Sha256::new();
    hasher.update(b"thumb:");
    hasher.update(rel_path.as_bytes());
    hasher.update(b":");
    hasher.update(meta.len().to_le_bytes());
    hasher.update(mtime.to_le_bytes());
    hasher.update(max_w.to_le_bytes());
    let hash_hex = hex::encode(hasher.finalize());
    let key = &hash_hex[..16];

    let cache_dir = state.root_dir.join("data").join("cache").join("thumbs");
    let dst_path = cache_dir.join(format!("th_{key}_{max_w}.jpg"));
    if dst_path.is_file() {
        return Some(dst_path);
    }

    let lock_key = format!("th:{key}:{max_w}");
    let file_lock = {
        let mut map = state.transcode_locks.lock().await;
        if map.len() > 256 {
            map.retain(|_, v| Arc::strong_count(v) > 1);
        }
        map.entry(lock_key.clone())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    };
    let result = {
        let _guard = file_lock.lock().await;
        if dst_path.is_file() {
            Some(dst_path.clone())
        } else if tokio::fs::create_dir_all(&cache_dir).await.is_err() {
            None
        } else {
            let _sem_permit = state.ffmpeg_sem.acquire().await.ok()?;
            if dst_path.is_file() {
                Some(dst_path.clone())
            } else {
                let attempt_id = &Uuid::new_v4().simple().to_string()[..8];
                let tmp_path = cache_dir.join(format!("th_{key}_{max_w}.{attempt_id}.tmp.jpg"));
                let mut tmp_guard = TempFileGuard::new(tmp_path.clone());
                let scale_vf = format!(
                    "scale='min({max_w},iw)':'min({max_w},ih)':force_original_aspect_ratio=decrease"
                );

                let run_once = |seek_sec: Option<&str>| {
                    let mut cmd = silent_tokio_cmd(&state.ffmpeg_bin);
                    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
                    if let Some(ss) = seek_sec {
                        cmd.args(["-ss", ss]);
                    }
                    cmd.arg("-i")
                        .arg(src_path)
                        .args(["-frames:v", "1", "-vf", &scale_vf, "-q:v", "4"])
                        .arg(&tmp_path);
                    cmd
                };

                let timeout_dur = Duration::from_secs(THUMB_TIMEOUT_SECS);
                let ok = if is_vid {
                    let first = tokio::time::timeout(timeout_dur, run_once(Some("0.15")).status())
                        .await
                        .ok()
                        .and_then(Result::ok)
                        .map(|s| s.success())
                        .unwrap_or(false);
                    if first && tmp_path.is_file() {
                        true
                    } else {
                        let _ = tokio::fs::remove_file(&tmp_path).await;
                        tokio::time::timeout(timeout_dur, run_once(None).status())
                            .await
                            .ok()
                            .and_then(Result::ok)
                            .map(|s| s.success())
                            .unwrap_or(false)
                            && tmp_path.is_file()
                    }
                } else {
                    tokio::time::timeout(timeout_dur, run_once(None).status())
                        .await
                        .ok()
                        .and_then(Result::ok)
                        .map(|s| s.success())
                        .unwrap_or(false)
                        && tmp_path.is_file()
                };

                if ok && tokio::fs::rename(&tmp_path, &dst_path).await.is_ok() {
                    tmp_guard.disarm();
                    Some(dst_path)
                } else {
                    None
                }
            }
        }
    };

    {
        let mut map = state.transcode_locks.lock().await;
        if map
            .get(&lock_key)
            .map(|v| Arc::strong_count(v) <= 2)
            .unwrap_or(false)
        {
            map.remove(&lock_key);
        }
    }
    result
}

/// 按内容标识（相对路径 + 体积 + 修改时间）将超分 4K/8K 视频流式转码为浏览器 100% 兼容预览件（落盘缓存，零 base64）
async fn ensure_compat_video_preview(
    state: &MediaServerState,
    rel_path: &str,
    src_path: &Path,
    meta: &std::fs::Metadata,
) -> Option<PathBuf> {
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hasher = Sha256::new();
    hasher.update(rel_path.as_bytes());
    hasher.update(b":");
    hasher.update(meta.len().to_le_bytes());
    hasher.update(mtime.to_le_bytes());
    let hash_hex = hex::encode(hasher.finalize());
    let key = &hash_hex[..16];

    let cache_dir = state.root_dir.join("data").join("cache").join("web_preview");
    let dst_path = cache_dir.join(format!("pv_{key}.mp4"));
    if dst_path.is_file() {
        return Some(dst_path);
    }

    let lock_key = format!("pv:{key}");
    let file_lock = {
        let mut map = state.transcode_locks.lock().await;
        if map.len() > 256 {
            map.retain(|_, v| Arc::strong_count(v) > 1);
        }
        map.entry(lock_key.clone())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    };
    let result = {
        let _guard = file_lock.lock().await;
        if dst_path.is_file() {
            Some(dst_path.clone())
        } else if tokio::fs::create_dir_all(&cache_dir).await.is_err() {
            None
        } else {
            let _sem_permit = state.ffmpeg_sem.acquire().await.ok()?;
            if dst_path.is_file() {
                Some(dst_path.clone())
            } else {
                let attempt_id = &Uuid::new_v4().simple().to_string()[..8];
                let tmp_path = cache_dir.join(format!("pv_{key}.{attempt_id}.tmp.mp4"));
                let mut tmp_guard = TempFileGuard::new(tmp_path.clone());
                let mut cmd = silent_tokio_cmd(&state.ffmpeg_bin);
                cmd.args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
                    .arg(src_path)
                    .args([
                        "-map",
                        "0:v:0",
                        "-map",
                        "0:a:0?",
                        "-vf",
                        "scale='min(2560,iw)':'min(2560,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
                        "-c:v",
                        "libx264",
                        "-preset",
                        "veryfast",
                        "-crf",
                        "18",
                        "-profile:v",
                        "high",
                        "-level:v",
                        "5.1",
                        "-pix_fmt",
                        "yuv420p",
                        "-movflags",
                        "+faststart",
                        "-c:a",
                        "aac",
                        "-b:a",
                        "192k",
                    ])
                    .arg(&tmp_path);

                let status = tokio::time::timeout(
                    Duration::from_secs(COMPAT_PREVIEW_TIMEOUT_SECS),
                    cmd.status(),
                )
                .await
                .ok()
                .and_then(Result::ok);

                if status.map(|s| s.success()).unwrap_or(false)
                    && tmp_path.is_file()
                    && tokio::fs::rename(&tmp_path, &dst_path).await.is_ok()
                {
                    tmp_guard.disarm();
                    Some(dst_path)
                } else {
                    None
                }
            }
        }
    };

    {
        let mut map = state.transcode_locks.lock().await;
        if map
            .get(&lock_key)
            .map(|v| Arc::strong_count(v) <= 2)
            .unwrap_or(false)
        {
            map.remove(&lock_key);
        }
    }
    result
}
