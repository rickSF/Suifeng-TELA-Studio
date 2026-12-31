// Suifeng TELA Studio • instance protocol. Only available on explicit opt-in.
use super::{
    auth::{is_web_authorized, unauthorized_response},
    WebServerState,
};
use crate::compute;
use axum::{
    body::Body,
    extract::{Path, Request, State},
    http::{header, HeaderMap, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tokio_util::io::ReaderStream;

pub(super) async fn info(State(s): State<Arc<WebServerState>>, headers: HeaderMap) -> Response {
    let authenticated = is_web_authorized(&s, &headers, false).await;
    let mut value =
        json!({"protocol":compute::PROTOCOL,"authRequired":true,"authenticated":authenticated});
    if authenticated {
        // Set by the release build, not by the remote client's request.
        if let (Some(build), Some(models)) = (option_env!("SUIFENG_BUILD_ID"),option_env!("SUIFENG_MODEL_SET")) {
            value["buildId"] = json!(build);
            value["version"] = json!(env!("CARGO_PKG_VERSION"));
            value["modelSet"] = json!(models);
        }
        value["instanceId"] = json!(hex::encode(Sha256::digest(format!(
            "studio-instance:{}",
            s.media_token
        ))));
        let tasks = s.tasks.read().await;
        let mut recent: Vec<_> = tasks.values().collect();
        recent.sort_by_key(|r| std::cmp::Reverse(r.created_at));
        value["recent"] = Value::Array(
            recent
                .into_iter()
                .take(20)
                .map(|r| {
                    json!({
                        "id":r.task_id,"cmd":r.cmd,"status":r.status,"created":r.created_at
                    })
                })
                .collect(),
        );
    }
    ([(header::CACHE_CONTROL, "no-store")], Json(value)).into_response()
}
pub(super) async fn protect(
    State(s): State<Arc<WebServerState>>,
    req: Request,
    next: Next,
) -> Response {
    if !is_web_authorized(&s, req.headers(), false).await {
        return unauthorized_response();
    }
    next.run(req).await
}
pub(super) async fn output(
    State(s): State<Arc<WebServerState>>,
    Path(id): Path<String>,
) -> Result<Response, StatusCode> {
    let paths = &s.app.paths;
    let missing = StatusCode::NOT_FOUND;
    let r = crate::history::get_record(paths, &id).map_err(|_| missing)?;
    if r.status != "succeeded" {
        return Err(missing);
    }
    let path = tokio::fs::canonicalize(paths.root_dir.join(r.output_rel_path.ok_or(missing)?))
        .await
        .map_err(|_| missing)?;
    let root = tokio::fs::canonicalize(&paths.root_dir)
        .await
        .map_err(|_| missing)?;
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .ok_or(missing)?
        .to_ascii_lowercase();
    if !(path.starts_with(root.join("outputs")) || path.starts_with(root.join("projects")))
        || compute::kind(&ext) != Some(r.media_kind.as_str())
        || !path.is_file()
    {
        return Err(missing);
    }
    let sha = compute::digest(&path).await.map_err(|_| missing)?;
    let f = tokio::fs::File::open(&path).await.map_err(|_| missing)?;
    let len = f.metadata().await.map_err(|_| missing)?.len();
    Response::builder()
        .header(header::CONTENT_LENGTH, len)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CACHE_CONTROL, "no-store")
        .header("x-studio-sha256", sha)
        .header("x-studio-ext", ext)
        .body(Body::from_stream(ReaderStream::new(f)))
        .map_err(|_| missing)
}

// Optional loopback client for headless integration tests. Never mounted on instance servers.
pub(super) async fn local(
    State(s): State<Arc<WebServerState>>,
    headers: HeaderMap,
    Json(data): Json<Value>,
) -> Response {
    let host = super::resolve_listen_addr();
    let base = format!("http://{host}");
    if headers.get(header::HOST).and_then(|v| v.to_str().ok()) != Some(&host)
        || headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) != Some(&base)
        || !is_web_authorized(&s, &headers, false).await
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let action = data["action"].as_str().unwrap_or("");
    match compute::control(&s.app.paths, &base, action, data["payload"].clone()).await {
        Ok(value) => Json(value).into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({"error":error}))).into_response(),
    }
}

pub(super) async fn export_project(
    State(s): State<Arc<WebServerState>>,
    Path(id): Path<String>,
) -> Result<Response, StatusCode> {
    use futures_util::StreamExt;
    let (tmp, sha) = compute::snapshot::export(&s.app.paths, &id)
        .await
        .map_err(|_| StatusCode::BAD_REQUEST)?;
    let f = tokio::fs::File::open(&tmp.0)
        .await
        .map_err(|_| StatusCode::NOT_FOUND)?;
    let len = f.metadata().await.map_err(|_| StatusCode::NOT_FOUND)?.len();
    let stream = ReaderStream::new(f).map(move |chunk| {
        let _keep_file = &tmp;
        chunk
    });
    Response::builder()
        .header(header::CONTENT_LENGTH, len)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CACHE_CONTROL, "no-store")
        .header("x-studio-sha256", sha)
        .body(Body::from_stream(stream))
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}
pub(super) async fn import_project(
    State(s): State<Arc<WebServerState>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Json<Value>, StatusCode> {
    let sha = headers
        .get("x-studio-sha256")
        .and_then(|h| h.to_str().ok())
        .ok_or(StatusCode::BAD_REQUEST)?;
    let id = compute::snapshot::receive(&s.app.paths, body.into_data_stream(), sha)
        .await
        .map_err(|_| StatusCode::BAD_REQUEST)?;
    Ok(Json(json!({"id":id})))
}
