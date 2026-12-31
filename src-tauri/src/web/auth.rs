// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! WebUI 会话持久化、媒体令牌管理与 Cookie/Bearer 鉴权中间件

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path as StdPath, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::extract::{ConnectInfo, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use rand::distributions::Alphanumeric;
use rand::Rng;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::mcp::access::{constant_time_eq_secret, verify_bearer_token, McpAccessMode};
use crate::paths::atomic_write_string_private;
use crate::web::WebServerState;

const WEB_SESSION_TTL_SECS: u64 = 7 * 24 * 3600;
const MAX_WEB_SESSIONS: usize = 128;
const LOGIN_WINDOW: Duration = Duration::from_secs(5 * 60);
const LOGIN_MAX_FAILURES_PER_KEY: usize = 10;
const LOGIN_MAX_FAILURES_GLOBAL: usize = 60;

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
    let _ = atomic_write_string_private(&token_path, &token);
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

fn save_persisted_sessions_sync(path: PathBuf, sessions: HashMap<String, u64>) {
    let now = now_epoch_secs();
    let live: HashMap<String, u64> = sessions.into_iter().filter(|(_, exp)| *exp > now).collect();
    if let Ok(json) = serde_json::to_string(&live) {
        let _ = atomic_write_string_private(&path, &json);
    }
}

// Dedicated instances keep sessions in memory only. On other servers, take
// the snapshot inside the serialized writer so an earlier login cannot persist
// stale sessions after a concurrent logout.
async fn persist_sessions(state: &Arc<WebServerState>) {
    if state.instance {
        return;
    }
    static WRITE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let state = Arc::clone(state);
    let _ = tokio::task::spawn_blocking(move || {
        let _guard = WRITE.blocking_lock();
        let snapshot = state.sessions.blocking_read().clone();
        save_persisted_sessions_sync(state.sessions_file.clone(), snapshot);
    }).await;
}

fn is_https_request(state: &WebServerState, headers: &HeaderMap) -> bool {
    if state.public_url_is_https {
        return true;
    }
    headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(|p| p.trim().eq_ignore_ascii_case("https"))
        .unwrap_or(false)
}

fn login_client_key(headers: &HeaderMap, remote: Option<SocketAddr>) -> String {
    if let Some(xff) = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return xff.to_string();
    }
    remote
        .map(|addr| addr.ip().to_string())
        .unwrap_or_else(|| "unknown".to_string())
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
    ConnectInfo(remote_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<LoginRequest>,
) -> Response {
    let Some(expected) = state.web_password.as_deref() else {
        return (StatusCode::OK, Json(json!({ "ok": true }))).into_response();
    };

    let client_key = login_client_key(&headers, Some(remote_addr));
    let now_inst = Instant::now();
    {
        let mut limiter = state.login_failures.lock().await;
        limiter.retain(|_, list| {
            list.retain(|ts| now_inst.saturating_duration_since(*ts) < LOGIN_WINDOW);
            !list.is_empty()
        });
        let per_key = limiter.get(&client_key).map(Vec::len).unwrap_or(0);
        let global_total: usize = limiter.values().map(Vec::len).sum();
        if per_key >= LOGIN_MAX_FAILURES_PER_KEY || global_total >= LOGIN_MAX_FAILURES_GLOBAL {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({ "error": "登录失败次数过多，请 5 分钟后再试" })),
            )
                .into_response();
        }
    }

    if !constant_time_eq_secret(req.password.trim(), expected) {
        let mut limiter = state.login_failures.lock().await;
        if limiter.len() > 1024 {
            limiter.clear();
        }
        limiter.entry(client_key).or_default().push(now_inst);
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "访问密码不正确" })),
        )
            .into_response();
    }

    state.login_failures.lock().await.remove(&client_key);

    let session_token: String = rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(48)
        .map(char::from)
        .collect();
    let now = now_epoch_secs();
    let exp = now.saturating_add(WEB_SESSION_TTL_SECS);
    {
        let mut sessions = state.sessions.write().await;
        sessions.retain(|_, &mut e| e > now);
        while sessions.len() >= MAX_WEB_SESSIONS {
            if let Some(oldest_key) = sessions
                .iter()
                .min_by_key(|(_, &e)| e)
                .map(|(k, _)| k.clone())
            {
                sessions.remove(&oldest_key);
            } else {
                break;
            }
        }
        sessions.insert(hash_session_token(&session_token), exp);
    }
    persist_sessions(&state).await;

    let secure_attr = if is_https_request(&state, &headers) {
        "; Secure"
    } else {
        ""
    };
    let mut resp = (StatusCode::OK, Json(json!({ "ok": true }))).into_response();
    if let Ok(cookie) = HeaderValue::from_str(&format!(
        "tela_session={session_token}; HttpOnly; SameSite=Lax{secure_attr}; Path=/; Max-Age={WEB_SESSION_TTL_SECS}"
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
        let removed = state.sessions.write().await.remove(&hash_session_token(sess)).is_some();
        if removed {
            persist_sessions(&state).await;
        }
    }
    let secure_attr = if is_https_request(&state, &headers) {
        "; Secure"
    } else {
        ""
    };
    let mut resp = (StatusCode::OK, Json(json!({ "ok": true }))).into_response();
    if let Ok(cookie) = HeaderValue::from_str(&format!(
        "tela_session=; HttpOnly; SameSite=Lax{secure_attr}; Path=/; Max-Age=0"
    )) {
        resp.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    resp
}
