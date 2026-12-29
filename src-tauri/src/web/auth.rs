// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! WebUI 会话持久化、媒体令牌管理与 Cookie/Bearer 鉴权中间件

use std::collections::HashMap;
use std::path::Path as StdPath;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::State;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use rand::distributions::Alphanumeric;
use rand::Rng;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::mcp::access::{verify_bearer_token, McpAccessMode};
use crate::web::WebServerState;

const WEB_SESSION_TTL_SECS: u64 = 7 * 24 * 3600;

fn now_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn hash_session_token(raw: &str) -> String {
    let mut h = Sha256::new();
    h.update(raw.as_bytes());
    hex::encode(h.finalize())
}

/// 加载或创建持久化媒体访问令牌（重启服务后保持稳定，避免已打开页面的媒体流与浏览器缓存失效）
pub(super) fn load_or_create_media_token(data_dir: &StdPath) -> String {
    let token_path = data_dir.join("web_media_token");
    if let Ok(raw) = std::fs::read_to_string(&token_path) {
        let trimmed = raw.trim();
        if trimmed.len() >= 20 && trimmed.chars().all(|c| c.is_ascii_alphanumeric()) {
            return trimmed.to_string();
        }
    }
    let token: String = rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(28)
        .map(char::from)
        .collect();
    let _ = std::fs::create_dir_all(data_dir);
    let _ = std::fs::write(&token_path, &token);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&token_path, std::fs::Permissions::from_mode(0o600));
    }
    token
}

pub(super) fn load_persisted_sessions(path: &StdPath) -> HashMap<String, u64> {
    let now = now_epoch_secs();
    let Ok(raw) = std::fs::read_to_string(path) else {
        return HashMap::new();
    };
    let mut map: HashMap<String, u64> = serde_json::from_str(&raw).unwrap_or_default();
    map.retain(|_, &mut exp| exp > now);
    map
}

fn save_persisted_sessions(path: &StdPath, sessions: &HashMap<String, u64>) {
    let now = now_epoch_secs();
    let live: HashMap<&String, &u64> = sessions.iter().filter(|(_, &exp)| exp > now).collect();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("json.tmp");
    if let Ok(json) = serde_json::to_string(&live) {
        if std::fs::write(&tmp, json).is_ok() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
            }
            let _ = std::fs::rename(&tmp, path);
        }
    }
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn extract_cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == name {
                let val = v.trim();
                if !val.is_empty() {
                    return Some(val);
                }
            }
        }
    }
    None
}

pub(super) async fn is_web_authorized(
    state: &WebServerState,
    headers: &HeaderMap,
    allow_mcp_bearer: bool,
) -> bool {
    let Some(expected_pw) = state.web_password.as_deref() else {
        return true;
    };

    if let Some(sess) = extract_cookie(headers, "tela_session") {
        let hashed = hash_session_token(sess);
        let now = now_epoch_secs();
        if state
            .sessions
            .read()
            .await
            .get(&hashed)
            .copied()
            .map(|exp| exp > now)
            .unwrap_or(false)
        {
            return true;
        }
    }

    if let Some(auth) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if verify_bearer_token(Some(auth), expected_pw) {
            return true;
        }
        if allow_mcp_bearer && !state.instance {
            let cfg = state.app.config.read().await;
            if cfg.mcp.enabled
                && McpAccessMode::from_str(&cfg.mcp.access_mode) == McpAccessMode::Full
                && verify_bearer_token(Some(auth), &cfg.mcp.token)
            {
                return true;
            }
        }
    }

    false
}

pub(super) fn unauthorized_response() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({
            "error": "需要输入访问密码解锁 TELA Studio WebUI",
            "code": "AUTH_REQUIRED"
        })),
    )
        .into_response()
}

pub(super) async fn handle_auth_status(
    State(state): State<Arc<WebServerState>>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let auth_required = state.web_password.is_some();
    let authenticated = is_web_authorized(&state, &headers, false).await;
    Json(json!({
        "authRequired": auth_required,
        "authenticated": authenticated
    }))
}

#[derive(Deserialize)]
pub(super) struct LoginRequest {
    password: String,
}

pub(super) async fn handle_auth_login(
    State(state): State<Arc<WebServerState>>,
    Json(req): Json<LoginRequest>,
) -> Response {
    let Some(expected) = state.web_password.as_deref() else {
        return (StatusCode::OK, Json(json!({ "ok": true }))).into_response();
    };
    if !constant_time_eq(req.password.trim(), expected) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "访问密码不正确" })),
        )
            .into_response();
    }
    let session_token: String = rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(48)
        .map(char::from)
        .collect();
    let exp = now_epoch_secs().saturating_add(WEB_SESSION_TTL_SECS);
    {
        let mut sessions = state.sessions.write().await;
        sessions.insert(hash_session_token(&session_token), exp);
        if !state.instance { save_persisted_sessions(&state.sessions_file, &sessions); }
    }

    let mut resp = (StatusCode::OK, Json(json!({ "ok": true }))).into_response();
    if let Ok(cookie) = HeaderValue::from_str(&format!(
        "tela_session={session_token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={WEB_SESSION_TTL_SECS}"
    )) {
        resp.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    resp
}

pub(super) async fn handle_auth_logout(
    State(state): State<Arc<WebServerState>>,
    headers: HeaderMap,
) -> Response {
    if let Some(sess) = extract_cookie(&headers, "tela_session") {
        let mut sessions = state.sessions.write().await;
        if sessions.remove(&hash_session_token(sess)).is_some() {
            if !state.instance { save_persisted_sessions(&state.sessions_file, &sessions); }
        }
    }
    let mut resp = (StatusCode::OK, Json(json!({ "ok": true }))).into_response();
    resp.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_static("tela_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"),
    );
    resp
}
