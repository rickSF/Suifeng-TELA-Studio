// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! TELA Studio 无头 WebUI HTTP 服务模块（面向 Linux / 仙宫云 / Docker 容器部署）
//!
//! 职责拆分：
//! - `auth`: 持久化媒体令牌、Cookie/Bearer 会话鉴权与登录/登出接口
//! - `runtime`: 健康检查、SSE 事件流、实时渲染/下载状态追踪与异步任务表
//! - `files`: 流式 multipart 上传与成片/工程包下载
//! - `dispatch`: `/api/invoke/{cmd}` 同步/异步命令路由与宏化参数分发

mod auth;
mod compute;
mod dispatch;
mod files;
mod runtime;

use std::collections::HashMap;
use std::path::{Path as StdPath, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::DefaultBodyLimit;
use axum::routing::{get, post};
use axum::Router;
use tokio::net::TcpListener;
use tokio::sync::{broadcast, RwLock};
use tower_http::services::{ServeDir, ServeFile};

use crate::commands::AppState;
use crate::events::{AppEventMessage, AppEventSink};
use crate::mcp::server::{build_cloud_mcp_router, McpService};
use crate::mcp::tasks::McpTaskRegistry;
use crate::mcp::tools::McpContext;
use crate::media::server::LocalMediaServer;
use crate::models::ModelDownloadManager;
use crate::paths::AppPaths;
use crate::tela::client::RenderController;
use crate::tela::supervisor::TelaSupervisor;

use self::auth::{
    handle_auth_login, handle_auth_logout, handle_auth_status, load_or_create_media_token,
    load_persisted_sessions,
};
use self::dispatch::handle_invoke;
use self::files::{handle_download, handle_upload};
use self::runtime::{
    handle_events, handle_get_task, handle_health, handle_runtime_state,
    spawn_runtime_event_tracker, WebTaskRecord,
};

struct WebServerState {
    app: AppState,
    event_tx: broadcast::Sender<AppEventMessage>,
    media_token: String,
    uploads_dir: PathBuf,
    sessions_file: PathBuf,
    web_password: Option<String>,
    instance: bool,
    /// 持久化会话表：key = sha256(session_token), value = 过期 epoch 秒
    sessions: RwLock<HashMap<String, u64>>,
    tasks: RwLock<HashMap<String, WebTaskRecord>>,
    live_jobs: RwLock<HashMap<String, serde_json::Value>>,
    downloads: RwLock<HashMap<String, serde_json::Value>>,
}

pub async fn run_server() {
    let paths = AppPaths::discover().expect("failed to initialize TELA Studio paths");
    let uploads_dir = paths.uploads_dir();
    let _ = std::fs::create_dir_all(&uploads_dir);
    let swept = paths.sweep_stale_uploads(Duration::from_secs(24 * 3600));
    if swept > 0 {
        eprintln!("[TELA Studio WebUI] Swept {swept} stale temporary upload file(s)");
    }

    let config = Arc::new(RwLock::new(paths.load_config()));
    let supervisor = Arc::new(TelaSupervisor::new(paths.clone()));
    let downloader = Arc::new(ModelDownloadManager::new());
    let render_ctrl = Arc::new(RenderController::new());

    let (event_tx, _) = broadcast::channel::<AppEventMessage>(512);
    let events = AppEventSink::from_broadcast(event_tx.clone());

    let media_token = load_or_create_media_token(&paths.data_dir);
    let sessions_file = paths.data_dir.join("web_sessions.json");

    let media_server = LocalMediaServer::from_parts(String::new(), media_token.clone());

    let listen_addr = resolve_listen_addr();
    let listen_port = listen_addr
        .rsplit(':')
        .next()
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(8188);
    let public_url = std::env::var("TELA_PUBLIC_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mcp_ctx = McpContext {
        app: Some(events.clone()),
        paths: paths.clone(),
        config: config.clone(),
        media_server: Some(media_server.clone()),
        supervisor: supervisor.clone(),
        render_ctrl: render_ctrl.clone(),
        tasks: Arc::new(McpTaskRegistry::new()),
    };
    let mcp_service = Arc::new(McpService::new_embedded(
        mcp_ctx.clone(),
        listen_port,
        public_url,
    ));
    let instance = std::env::var("TELA_COMPUTE_INSTANCE").as_deref() == Ok("1");
    let local_client = !instance
        && std::env::var("TELA_LOCAL_CLIENT").as_deref() == Ok("1")
        && listen_addr
            .parse::<std::net::SocketAddr>()
            .is_ok_and(|a| a.ip() == std::net::Ipv4Addr::LOCALHOST);
    if !instance {
        mcp_service.apply_on_startup().await;
    }

    let web_password = std::env::var("TELA_WEB_PASSWORD")
        .or_else(|_| std::env::var("TELA_WEB_TOKEN"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if instance && web_password.as_ref().is_none_or(|p| p.chars().count() < 16) {
        panic!("Dedicated Studio instance requires a unique TELA_WEB_PASSWORD (min 16 characters)");
    }
    let persisted_sessions = if instance {
        HashMap::new()
    } else {
        load_persisted_sessions(&sessions_file)
    };
    let app_state = AppState {
        paths: paths.clone(),
        config,
        media_server,
        supervisor: supervisor.clone(),
        downloader,
        render_ctrl,
        mcp_service: mcp_service.clone(),
        events,
    };

    let state = Arc::new(WebServerState {
        app: app_state,
        event_tx: event_tx.clone(),
        media_token: media_token.clone(),
        uploads_dir,
        sessions_file,
        instance,
        web_password: web_password.clone(),
        sessions: RwLock::new(persisted_sessions),
        tasks: RwLock::new(HashMap::new()),
        live_jobs: RwLock::new(HashMap::new()),
        downloads: RwLock::new(HashMap::new()),
    });

    spawn_runtime_event_tracker(state.clone());

    let dist_dir = resolve_web_dist_dir(&paths.root_dir);

    let api_router = Router::new()
        .route("/api/auth/status", get(handle_auth_status))
        .route("/api/auth/login", post(handle_auth_login))
        .route("/api/auth/logout", post(handle_auth_logout))
        .route("/api/runtime-state", get(handle_runtime_state))
        .route("/api/tasks/{task_id}", get(handle_get_task))
        .route("/api/events", get(handle_events))
        .route("/api/invoke/{cmd}", post(handle_invoke))
        .route(
            "/api/upload",
            post(handle_upload).layer(DefaultBodyLimit::disable()),
        )
        .with_state(state.clone());

    let mcp_router = if instance {
        Router::new()
    } else {
        build_cloud_mcp_router(mcp_ctx)
    };
    let media_router = LocalMediaServer::build_router_with_ffmpeg(
        paths.root_dir.clone(),
        paths.ffmpeg_bin.clone(),
        media_token,
    );

    let media_router = media_router.merge(
        Router::new()
            .route("/api/download", get(handle_download))
            .with_state(state.clone()),
    );
    let media_router = if instance {
        media_router
            .merge(
                Router::new()
                    .route("/api/health", get(handle_health))
                    .route("/api/compute/output/{id}", get(compute::output))
                    .route("/api/compute/project/{id}", get(compute::export_project))
                    .route("/api/compute/project", post(compute::import_project))
                    .with_state(state.clone()),
            )
            .layer(axum::middleware::from_fn_with_state(
                state.clone(),
                compute::protect,
            ))
            .merge(
                Router::new()
                    .route("/api/compute/info", get(compute::info))
                    .with_state(state.clone()),
            )
    } else {
        media_router.merge(
            Router::new()
                .route("/api/health", get(handle_health))
                .with_state(state.clone()),
        )
    };
    let api_router = if local_client {
        api_router
            .merge(
                Router::new()
                    .route("/api/local-compute", post(compute::local))
                    .with_state(state.clone()),
            )
            .merge(crate::compute::router(listen_addr.clone(), true))
    } else {
        api_router
    };
    let index_html = dist_dir.join("index.html");
    let static_service = ServeDir::new(&dist_dir).fallback(ServeFile::new(&index_html));

    let router = Router::new()
        .merge(api_router)
        .merge(mcp_router)
        .merge(media_router)
        .fallback_service(static_service);

    let listener = TcpListener::bind(&listen_addr)
        .await
        .unwrap_or_else(|e| panic!("failed to bind WebUI server on {listen_addr}: {e}"));

    eprintln!(
        "[TELA Studio WebUI] Listening on http://{listen_addr} | root={} | web={} | auth={} | compute={instance} | local_client={local_client}",
        paths.root_dir.display(),
        dist_dir.display(),
        if web_password.is_some() {
            "enabled"
        } else {
            "open"
        }
    );

    axum::serve(listener, router)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("WebUI server error");

    eprintln!("[TELA Studio WebUI] Shutting down MCP and TELA engine...");
    crate::commands::shutdown_llama().await;
    mcp_service.stop().await;
    supervisor.stop().await;
}

fn resolve_listen_addr() -> String {
    if let Ok(addr) = std::env::var("TELA_WEB_LISTEN") {
        let t = addr.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    let port = std::env::var("PORT")
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok())
        .unwrap_or(8188);
    format!("0.0.0.0:{port}")
}

fn resolve_web_dist_dir(root_dir: &StdPath) -> PathBuf {
    if let Ok(env_dist) = std::env::var("TELA_WEB_DIST") {
        let p = PathBuf::from(env_dist.trim());
        if p.is_dir() {
            return p;
        }
    }
    let web_dir = root_dir.join("web");
    if web_dir.join("index.html").is_file() {
        return web_dir;
    }
    let dist_dir = root_dir.join("dist");
    if dist_dir.join("index.html").is_file() {
        return dist_dir;
    }
    web_dir
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        use tokio::signal::unix::{signal, SignalKind};
        if let Ok(mut sig) = signal(SignalKind::terminate()) {
            sig.recv().await;
        } else {
            std::future::pending::<()>().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
