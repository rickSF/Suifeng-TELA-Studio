// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! WebUI 文件流式上传落盘（零 base64）与受控目录附件下载接口

use std::path::{Path as StdPath, PathBuf};
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Multipart, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use tokio::fs::File;
use tokio::io::AsyncWriteExt;
use tokio_util::io::ReaderStream;
use uuid::Uuid;

use crate::mcp::access::constant_time_eq_secret;
use crate::web::auth::{is_web_authorized, unauthorized_response};
use crate::web::WebServerState;

fn max_upload_bytes() -> u64 {
    const DEFAULT_MB: u64 = 2048; // 默认单次请求上限 2 GiB
    let mb = std::env::var("TELA_WEB_MAX_UPLOAD_MB")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(DEFAULT_MB);
    mb.saturating_mul(1024 * 1024)
}

async fn cleanup_partial_uploads(files: &[PathBuf]) {
    for p in files {
        let _ = tokio::fs::remove_file(p).await;
    }
}

/// 流式接收浏览器（或 MCP 客户端）上传文件并直接落盘到 `data/uploads/`，返回服务端路径供后续导入命令复用
pub(super) async fn handle_upload(
    State(state): State<Arc<WebServerState>>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Response {
    if !is_web_authorized(&state, &headers, true).await {
        return unauthorized_response();
    }
    let limit_bytes = max_upload_bytes();
    let mut total_written: u64 = 0;
    let mut created_files: Vec<PathBuf> = Vec::new();
    let mut sizes = Vec::new();
    let mut saved_paths: Vec<String> = Vec::new();
    let mut saved_rel_paths: Vec<String> = Vec::new();
    let _ = tokio::fs::create_dir_all(&state.uploads_dir).await;

    loop {
        let mut field = match multipart.next_field().await {
            Ok(Some(f)) => f,
            Ok(None) => break,
            Err(e) => {
                cleanup_partial_uploads(&created_files).await;
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": format!("上传请求流中断或格式错误: {e}") })),
                )
                    .into_response();
            }
        };

        let orig_name = field
            .file_name()
            .map(sanitize_filename)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "upload.bin".to_string());
        let uid = &Uuid::new_v4().simple().to_string()[..10];
        let dest = state.uploads_dir.join(format!("{uid}_{orig_name}"));

        let mut file = match File::options().write(true).create_new(true).open(&dest).await {
            Ok(f) => f,
            Err(e) => {
                cleanup_partial_uploads(&created_files).await;
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": format!("创建上传临时文件失败: {e}") })),
                )
                    .into_response();
            }
        };
        created_files.push(dest.clone());
        let start = total_written;

        loop {
            match field.chunk().await {
                Ok(Some(chunk)) => {
                    total_written = total_written.saturating_add(chunk.len() as u64);
                    if total_written > limit_bytes {
                        drop(file);
                        cleanup_partial_uploads(&created_files).await;
                        return (
                            StatusCode::PAYLOAD_TOO_LARGE,
                            Json(json!({
                                "error": format!("上传文件体积超过上限（{} MB）", limit_bytes / (1024 * 1024))
                            })),
                        )
                            .into_response();
                    }
                    if let Err(e) = file.write_all(&chunk).await {
                        drop(file);
                        cleanup_partial_uploads(&created_files).await;
                        return (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({ "error": format!("写入上传文件失败: {e}") })),
                        )
                            .into_response();
                    }
                }
                Ok(None) => break,
                Err(e) => {
                    drop(file);
                    cleanup_partial_uploads(&created_files).await;
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(json!({ "error": format!("读取上传数据流中断: {e}") })),
                    )
                        .into_response();
                }
            }
        }
        if let Err(e) = file.flush().await {
            drop(file);
            cleanup_partial_uploads(&created_files).await;
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("刷新上传文件失败: {e}") })),
            )
                .into_response();
        }
        sizes.push(total_written - start);
        saved_paths.push(dest.to_string_lossy().to_string());
        if let Some(rel) = state.app.paths.to_rel_path(&dest) {
            saved_rel_paths.push(rel);
        }
    }

    (
        StatusCode::OK,
        Json(json!({ "paths": saved_paths, "relPaths": saved_rel_paths, "sizes": sizes })),
    )
        .into_response()
}

fn sanitize_filename(raw: &str) -> String {
    let base = StdPath::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '.' | '-' | '_') || !c.is_ascii() {
                c
            } else {
                '_'
            }
        })
        .take(96)
        .collect();
    cleaned.trim_matches('.').to_string()
}

#[derive(Deserialize)]
pub(super) struct DownloadQuery {
    token: String,
    path: String,
}

pub(super) async fn handle_download(
    State(state): State<Arc<WebServerState>>,
    Query(q): Query<DownloadQuery>,
) -> Response {
    if !constant_time_eq_secret(&q.token, &state.media_token) {
        return (StatusCode::UNAUTHORIZED, "unauthorized").into_response();
    }

    let raw = q.path.trim();
    if raw.is_empty() {
        return (StatusCode::BAD_REQUEST, "missing path").into_response();
    }

    let candidate = StdPath::new(raw);
    let full_path = if candidate.is_absolute() {
        let Ok(canon) = candidate.canonicalize() else {
            return (StatusCode::FORBIDDEN, "forbidden path").into_response();
        };
        let in_outputs = state
            .app
            .paths
            .outputs_dir
            .canonicalize()
            .map(|c| canon.starts_with(&c))
            .unwrap_or(false);
        let in_projects = state
            .app
            .paths
            .projects_dir
            .canonicalize()
            .map(|c| canon.starts_with(&c))
            .unwrap_or(false);
        if !in_outputs && !in_projects {
            return (StatusCode::FORBIDDEN, "forbidden path").into_response();
        }
        canon
    } else {
        match state
            .app
            .paths
            .resolve_safe_rel_path_in(raw, &["outputs/", "projects/"])
        {
            Ok(p) => p,
            Err(_) => return (StatusCode::FORBIDDEN, "forbidden path").into_response(),
        }
    };

    let Ok(full_path) = full_path.canonicalize() else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    if !state.app.paths.root_dir.canonicalize().is_ok_and(|root|
        full_path.starts_with(root.join("outputs")) || full_path.starts_with(root.join("projects"))
    ) {
        return (StatusCode::FORBIDDEN, "forbidden path").into_response();
    }
    let file = match File::open(&full_path).await {
        Ok(f) => f,
        Err(_) => return (StatusCode::NOT_FOUND, "not found").into_response(),
    };
    let meta = match file.metadata().await {
        Ok(m) if m.is_file() => m,
        _ => return (StatusCode::NOT_FOUND, "not found").into_response(),
    };

    let fname = full_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("download.bin");
    let mime = mime_guess::from_path(&full_path)
        .first_or_octet_stream()
        .essence_str()
        .to_string();

    let stream = ReaderStream::new(file);
    let mut resp = Response::new(Body::from_stream(stream));
    *resp.status_mut() = StatusCode::OK;
    let h = resp.headers_mut();
    if let Ok(v) = HeaderValue::from_str(&mime) {
        h.insert(header::CONTENT_TYPE, v);
    }
    if let Ok(v) = HeaderValue::from_str(&meta.len().to_string()) {
        h.insert(header::CONTENT_LENGTH, v);
    }
    let encoded_name = urlencoding::encode(fname);
    if let Ok(v) = HeaderValue::from_str(&format!(
        "attachment; filename=\"download\"; filename*=UTF-8''{encoded_name}"
    )) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    resp
}
