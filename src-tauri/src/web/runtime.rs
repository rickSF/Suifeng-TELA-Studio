//! WebUI 运行时健康检查、SSE 事件推送、实时任务状态追踪与异步作业表

use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures_util::stream::Stream;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::{broadcast, RwLock};

use crate::web::auth::{is_web_authorized, unauthorized_response};
use crate::web::WebServerState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WebTaskRecord {
    // In-memory deduplication only. Never send the prompt fingerprint to clients.
    #[serde(skip)]
    pub request_digest: [u8; 32],
    pub task_id: String,
    pub cmd: String,
    pub status: String, // "running" | "succeeded" | "failed"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub created_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<u64>,
}

pub(super) fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

const MAX_RETAINED_WEB_TASKS: usize = 256;

pub(super) async fn prune_old_tasks(tasks: &RwLock<HashMap<String, WebTaskRecord>>) {
    let now = now_epoch_ms();
    let mut guard = tasks.write().await;
    if guard.len() <= 64 {
        return;
    }
    guard.retain(|_, rec| {
        rec.status == "running"
            || rec
                .finished_at
                .map(|t| now.saturating_sub(t) < 15 * 60 * 1000)
                .unwrap_or(true)
    });
    // 若 15 分钟内堆积过多已完成任务，按完成时间从早到晚裁剪，永不淘汰仍在运行的任务
    if guard.len() > MAX_RETAINED_WEB_TASKS {
        let mut finished: Vec<(String, u64)> = guard
            .iter()
            .filter(|(_, rec)| rec.status != "running")
            .map(|(k, rec)| (k.clone(), rec.finished_at.unwrap_or(rec.created_at)))
            .collect();
        finished.sort_by_key(|(_, ts)| *ts);
        let to_drop = guard.len().saturating_sub(MAX_RETAINED_WEB_TASKS);
        for (k, _) in finished.into_iter().take(to_drop) {
            guard.remove(&k);
        }
    }
}

pub(super) fn spawn_runtime_event_tracker(state: Arc<WebServerState>) {
    let mut rx = state.event_tx.subscribe();
    tokio::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(msg) => {
                    if msg.event == "tela://job-progress" {
                        if let Some(shot_id) = msg
                            .payload
                            .get("shotId")
                            .and_then(|v| v.as_str())
                            .map(str::to_string)
                        {
                            let status = msg
                                .payload
                                .get("status")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            if status == "cancelled" {
                                state.live_jobs.write().await.remove(&shot_id);
                            } else {
                                state
                                    .live_jobs
                                    .write()
                                    .await
                                    .insert(shot_id.clone(), msg.payload.clone());
                                if matches!(status, "completed" | "failed") {
                                    let st = state.clone();
                                    let sid = shot_id.clone();
                                    let end_status = status.to_string();
                                    tokio::spawn(async move {
                                        tokio::time::sleep(Duration::from_secs(4)).await;
                                        let mut guard = st.live_jobs.write().await;
                                        if guard
                                            .get(&sid)
                                            .and_then(|v| v.get("status"))
                                            .and_then(|v| v.as_str())
                                            == Some(end_status.as_str())
                                        {
                                            guard.remove(&sid);
                                        }
                                    });
                                }
                            }
                        }
                    } else if msg.event == "tela://download-progress" {
                        if let Some(pack_id) = msg
                            .payload
                            .get("packId")
                            .and_then(|v| v.as_str())
                            .map(str::to_string)
                        {
                            let status = msg
                                .payload
                                .get("status")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            state
                                .downloads
                                .write()
                                .await
                                .insert(pack_id.clone(), msg.payload.clone());
                            if matches!(status, "completed" | "cancelled" | "failed") {
                                let st = state.clone();
                                let pid = pack_id.clone();
                                let end_status = status.to_string();
                                tokio::spawn(async move {
                                    tokio::time::sleep(Duration::from_secs(4)).await;
                                    let mut guard = st.downloads.write().await;
                                    if guard
                                        .get(&pid)
                                        .and_then(|v| v.get("status"))
                                        .and_then(|v| v.as_str())
                                        == Some(end_status.as_str())
                                    {
                                        guard.remove(&pid);
                                    }
                                });
                            }
                        }
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}

pub(super) async fn handle_health(State(state): State<Arc<WebServerState>>) -> impl IntoResponse {
    let engine = state.app.supervisor.status().await;
    let mcp_enabled = state.app.config.read().await.mcp.enabled;
    Json(json!({
        "status": "ok",
        "service": "tela-studio-web",
        "engineRunning": engine.running,
        "engineReady": engine.ready,
        "mcpEnabled": mcp_enabled,
        "authRequired": state.web_password.is_some(),
    }))
}

pub(super) async fn handle_runtime_state(
    State(state): State<Arc<WebServerState>>,
    headers: HeaderMap,
) -> Response {
    if !is_web_authorized(&state, &headers, false).await {
        return unauthorized_response();
    }
    let live_jobs = state.live_jobs.read().await.clone();
    let downloads = state.downloads.read().await.clone();
    let active_tasks: Vec<WebTaskRecord> = state
        .tasks
        .read()
        .await
        .values()
        .filter(|t| t.status == "running")
        .cloned()
        .collect();
    (
        StatusCode::OK,
        Json(json!({
            "liveJobs": live_jobs,
            "downloads": downloads,
            "activeTasks": active_tasks
        })),
    )
        .into_response()
}

pub(super) async fn handle_get_task(
    State(state): State<Arc<WebServerState>>,
    headers: HeaderMap,
    Path(task_id): Path<String>,
) -> Response {
    if !is_web_authorized(&state, &headers, false).await {
        return unauthorized_response();
    }
    let guard = state.tasks.read().await;
    match guard.get(&task_id) {
        Some(rec) => (StatusCode::OK, Json(rec)).into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "任务不存在或已过期" })),
        )
            .into_response(),
    }
}

pub(super) async fn handle_events(
    State(state): State<Arc<WebServerState>>,
    headers: HeaderMap,
) -> Response {
    if !is_web_authorized(&state, &headers, false).await {
        return unauthorized_response();
    }
    let rx = state.event_tx.subscribe();
    let stream: std::pin::Pin<Box<dyn Stream<Item = Result<Event, Infallible>> + Send>> =
        Box::pin(futures_util::stream::unfold(rx, |mut rx| async move {
            loop {
                match rx.recv().await {
                    Ok(msg) => {
                        if let Ok(data) = serde_json::to_string(&msg) {
                            return Some((Ok(Event::default().event("tela").data(data)), rx));
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => return None,
                }
            }
        }));
    Sse::new(stream)
        .keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(15))
                .text("ping"),
        )
        .into_response()
}
