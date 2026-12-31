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
use std::net::SocketAddr;
use std::path::{Path as StdPath, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::DefaultBodyLimit;
use axum::routing::{get, post};
use axum::Router;
use tokio::net::TcpListener;
use tokio::sync::{broadcast, Mutex, RwLock};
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
    public_url_is_https: bool,
    /// 持久化会话表：key = sha256(session_token), value = 过期 epoch 秒
    sessions: RwLock<HashMap<String, u64>>,
    /// 登录暴力破解限流窗口：key = 客户端 IP/标识, value = 最近失败时间戳列表
    login_failures: Mutex<HashMap<String, Vec<Instant>>>,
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

    let public_url_is_https = public_url
        .as_deref()
        .map(|u| u.to_ascii_lowercase().starts_with("https://"))
        .unwrap_or(false);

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
        public_url_is_https,
        sessions: RwLock::new(persisted_sessions),
        login_failures: Mutex::new(HashMap::new()),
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
        .route(
            "/api/invoke/{cmd}",
            post(handle_invoke).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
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

    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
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

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{header, StatusCode};
    use serde_json::{json, Value};

    use crate::paths::AppConfig;

    fn make_web_test_paths(tag: &str) -> AppPaths {
        let tmp = std::env::temp_dir().join(format!(
            "tela_web_test_{}_{}",
            tag,
            &uuid::Uuid::new_v4().simple().to_string()[..8]
        ));
        let data_dir = tmp.join("data");
        let paths = AppPaths {
            portable: true,
            root_dir: tmp.clone(),
            models_dir: tmp.join("models"),
            projects_dir: tmp.join("projects"),
            outputs_dir: tmp.join("outputs"),
            cache_dir: data_dir.join("cache"),
            spill_dir: data_dir.join("spill"),
            live_preview_dir: data_dir.join("live_preview"),
            logs_dir: data_dir.join("logs"),
            config_path: data_dir.join("config.json"),
            data_dir,
            tela_runtime_dir: tmp.join("runtime/tela"),
            tela_bin: tmp.join("runtime/tela/bin/tela"),
            ffmpeg_bin: PathBuf::from("ffmpeg"),
            ffprobe_bin: PathBuf::from("ffprobe"),
        };
        paths.ensure_dirs().unwrap();
        std::fs::create_dir_all(paths.uploads_dir()).unwrap();
        paths
    }

    #[tokio::test]
    async fn test_webui_security_guards_auth_dispatch_and_download() {
        let paths = make_web_test_paths("sec");
        let mut cfg = AppConfig {
            custom_tela_bin: Some("/safe/original/tela".to_string()),
            ..Default::default()
        };
        cfg.mcp.token = "mcp_orig_token_123456".to_string();
        cfg.mcp.enabled = true;
        paths.save_config(&cfg).unwrap();

        let config = Arc::new(RwLock::new(cfg));
        let supervisor = Arc::new(TelaSupervisor::new(paths.clone()));
        let downloader = Arc::new(ModelDownloadManager::new());
        let render_ctrl = Arc::new(RenderController::new());
        let (event_tx, _) = broadcast::channel::<AppEventMessage>(64);
        let events = AppEventSink::from_broadcast(event_tx.clone());
        let media_token = "TestMediaToken12345678901234".to_string();
        let media_server = LocalMediaServer::from_parts(String::new(), media_token.clone());

        let mcp_ctx = McpContext {
            app: Some(events.clone()),
            paths: paths.clone(),
            config: config.clone(),
            media_server: Some(media_server.clone()),
            supervisor: supervisor.clone(),
            render_ctrl: render_ctrl.clone(),
            tasks: Arc::new(McpTaskRegistry::new()),
        };
        let mcp_service = Arc::new(McpService::new_embedded(mcp_ctx, 8188, None));

        let state = Arc::new(WebServerState {
            app: AppState {
                paths: paths.clone(),
                config: config.clone(),
                media_server,
                supervisor,
                downloader,
                render_ctrl,
                mcp_service,
                events,
            },
            event_tx,
            media_token: media_token.clone(),
            uploads_dir: paths.uploads_dir(),
            sessions_file: paths.data_dir.join("web_sessions.json"),
            web_password: Some("SecretPass!42".to_string()),
            instance: false,
            public_url_is_https: false,
            sessions: RwLock::new(HashMap::new()),
            login_failures: Mutex::new(HashMap::new()),
            tasks: RwLock::new(HashMap::new()),
            live_jobs: RwLock::new(HashMap::new()),
            downloads: RwLock::new(HashMap::new()),
        });

        let router = Router::new()
            .route("/api/health", get(handle_health))
            .route("/api/auth/login", post(handle_auth_login))
            .route("/api/auth/logout", post(handle_auth_logout))
            .route("/api/upload", post(handle_upload))
            .route(
                "/api/invoke/{cmd}",
                post(handle_invoke).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
            )
            .route("/api/download", get(handle_download))
            .with_state(state.clone());

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        });

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let base = format!("http://127.0.0.1:{port}");

        // 1. /api/health 不得泄露服务端绝对路径 rootDir
        let health: Value = client
            .get(format!("{base}/api/health"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(health.get("rootDir").is_none());

        // 2. HTTPS 代理登录返回 Secure Cookie
        let login_ok = client
            .post(format!("{base}/api/auth/login"))
            .header("X-Forwarded-Proto", "https")
            .json(&json!({ "password": "SecretPass!42" }))
            .send()
            .await
            .unwrap();
        assert_eq!(login_ok.status(), StatusCode::OK);
        let set_cookie = login_ok
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(set_cookie.contains("Secure"));
        assert!(set_cookie.contains("HttpOnly"));
        let cookie = set_cookie.split(';').next().unwrap();

        // Simulate a desktop reconnect against the same in-memory WebUI instance.
        let request_id = uuid::Uuid::new_v4();
        let submit = |cmd: &str| {
            client.post(format!("{base}/api/invoke/{cmd}?async=1&request_id={request_id}"))
                .header(header::COOKIE, cookie)
                .json(&json!({}))
        };
        let (first, retried) = tokio::join!(submit("get_config").send(), submit("get_config").send());
        let expected_id = format!("wt_{}", request_id.simple());
        for response in [first.unwrap(), retried.unwrap()] {
            assert_eq!(response.status(), StatusCode::ACCEPTED);
            let ack: Value = response.json().await.unwrap();
            assert_eq!(ack["taskId"], expected_id);
        }
        assert_eq!(state.tasks.read().await.len(), 1);
        assert_eq!(submit("list_projects").send().await.unwrap().status(), StatusCode::CONFLICT);
        let changed = client.post(format!("{base}/api/invoke/get_config?async=1&request_id={request_id}"))
            .header(header::COOKIE, cookie)
            .json(&json!({"newContent": true})).send().await.unwrap();
        assert_eq!(changed.status(), StatusCode::CONFLICT);
        let guard = state.tasks.read().await;
        assert_eq!(guard.len(), 1);
        let record = serde_json::to_value(&guard[&expected_id]).unwrap();
        assert!(record.get("requestDigest").is_none());
        drop(guard);


        // The desktop verifies one byte count per file, not a cumulative size.
        let upload: Value = client.post(format!("{base}/api/upload"))
            .header(header::COOKIE, cookie)
            .header(header::CONTENT_TYPE, "multipart/form-data; boundary=studio")
            .body(concat!(
                "--studio\r\nContent-Disposition: form-data; name=\"a\"; filename=\"a.wav\"\r\n\r\n123\r\n",
                "--studio\r\nContent-Disposition: form-data; name=\"b\"; filename=\"b.mp4\"\r\n\r\n45678\r\n",
                "--studio--\r\n"
            )).send().await.unwrap().json().await.unwrap();
        assert_eq!(upload["sizes"], json!([3,5]));
        assert_eq!(upload["relPaths"].as_array().unwrap().len(), 2);
        let rejected = client.post(format!("{base}/api/invoke/run_creative_tool"))
            .header(header::COOKIE, cookie)
            .json(&json!({"request":{"kind":"facefix","canvas":"data/config.json"}}))
            .send().await.unwrap();
        assert_eq!(rejected.status(), StatusCode::BAD_REQUEST);
        let logout = client.post(format!("{base}/api/auth/logout"))
            .header(header::COOKIE, cookie)
            .send().await.unwrap();
        assert_eq!(logout.status(), StatusCode::OK);
        assert_eq!(submit("get_config").send().await.unwrap().status(), StatusCode::UNAUTHORIZED);
        assert!(load_persisted_sessions(&state.sessions_file).is_empty());

        // 3. save_config 在 WebUI 中不得覆写 custom_tela_bin 与 mcp 配置，但普通设置可正常更新
        let mut forged_cfg = config.read().await.clone();
        forged_cfg.custom_tela_bin = Some("/bin/sh".to_string());
        forged_cfg.mcp.token = "attacker_token".to_string();
        forged_cfg.vram_budget = "12gb".to_string();
        let save_resp: Value = client
            .post(format!("{base}/api/invoke/save_config"))
            .header("Authorization", "Bearer SecretPass!42")
            .json(&json!({ "config": forged_cfg }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(save_resp["vramBudget"], "12gb");
        assert_eq!(save_resp["customTelaBin"], "/safe/original/tela");
        assert_eq!(save_resp["mcp"]["token"], "mcp_orig_token_123456");

        // 4. open_path_in_os 等 OS 启动器在 WebUI 中必须被禁用
        let open_res = client
            .post(format!("{base}/api/invoke/open_path_in_os"))
            .header("Authorization", "Bearer SecretPass!42")
            .json(&json!({ "path": paths.root_dir.to_string_lossy().to_string() }))
            .send()
            .await
            .unwrap();
        assert_eq!(open_res.status(), StatusCode::BAD_REQUEST);

        // 5. import_project_media 禁止读取 data/config.json
        let create_resp: Value = client
            .post(format!("{base}/api/invoke/create_project"))
            .header("Authorization", "Bearer SecretPass!42")
            .json(&json!({ "title": "测试项目" }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let pid = create_resp["id"].as_str().unwrap().to_string();
        let bad_media = client
            .post(format!("{base}/api/invoke/import_project_media"))
            .header("Authorization", "Bearer SecretPass!42")
            .json(&json!({
                "projectId": pid,
                "sourcePath": paths.config_path.to_string_lossy().to_string(),
                "kind": "image"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(bad_media.status(), StatusCode::BAD_REQUEST);

        // 6. export_project_pack 禁止覆盖 outputs/ 之外路径
        let bad_export = client
            .post(format!("{base}/api/invoke/export_project_pack"))
            .header("Authorization", "Bearer SecretPass!42")
            .json(&json!({
                "projectId": pid,
                "outZipPath": paths.data_dir.join("pwn.zip").to_string_lossy().to_string()
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(bad_export.status(), StatusCode::BAD_REQUEST);

        // 7. /api/download 禁止读取 data/config.json 且错误 token 返回 401
        let bad_dl = client
            .get(format!(
                "{base}/api/download?token={media_token}&path=data/config.json"
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(bad_dl.status(), StatusCode::FORBIDDEN);

        // 8. 连续登录失败触发 429 限流
        for _ in 0..10 {
            let r = client
                .post(format!("{base}/api/auth/login"))
                .header("X-Forwarded-For", "198.51.100.7")
                .json(&json!({ "password": "wrong" }))
                .send()
                .await
                .unwrap();
            assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
        }
        let limited = client
            .post(format!("{base}/api/auth/login"))
            .header("X-Forwarded-For", "198.51.100.7")
            .json(&json!({ "password": "SecretPass!42" }))
            .send()
            .await
            .unwrap();
        assert_eq!(limited.status(), StatusCode::TOO_MANY_REQUESTS);

        server.abort();
        let _ = std::fs::remove_dir_all(&paths.root_dir);
    }
}
