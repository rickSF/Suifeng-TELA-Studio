//! TELA Studio 标准 MCP Streamable HTTP 服务端生命周期管理
//!
//! 职责拆分：
//! - mod.rs: McpService 启停、端口切换、令牌轮换、访问模式配置与状态汇总
//! - http.rs: Axum /mcp 路由、Origin/CORS/Bearer 鉴权、SSE 保活流与 HTTP 响应封装
//! - `rpc.rs`: JSON-RPC 2.0 方法分发与 MCP 资源读取

mod http;
mod rpc;

#[cfg(test)]
mod tests;

use serde::Serialize;
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex};

use crate::error::{AppError, AppResult};
use crate::paths::{McpConfig, MCP_DEFAULT_PORT};

use crate::mcp::access::{generate_mcp_token, McpAccessMode};
use crate::mcp::tools::{count_tools, McpContext};

pub use http::{build_cloud_mcp_router, build_mcp_router, handle_cloud_mcp_http};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub enabled: bool,
    pub running: bool,
    pub host: String,
    pub port: u16,
    pub token: String,
    pub url: String,
    pub access_mode: String,
    pub error: String,
    pub tool_count: usize,
    pub visible_tool_count: usize,
    /// "local"（桌面独立回环端口） | "cloud_embedded"（云端 WebUI 同端口挂载 /mcp）
    pub transport_mode: String,
}

struct RunningHandle {
    port: u16,
    shutdown_tx: Option<oneshot::Sender<()>>,
    join: tokio::task::JoinHandle<()>,
}

struct EmbeddedConfig {
    port: u16,
    public_base_url: Option<String>,
}

pub struct McpService {
    ctx: McpContext,
    runtime: Mutex<Option<RunningHandle>>,
    last_error: Mutex<String>,
    embedded: Option<EmbeddedConfig>,
}

impl McpService {
    pub fn new(ctx: McpContext) -> Self {
        Self {
            ctx,
            runtime: Mutex::new(None),
            last_error: Mutex::new(String::new()),
            embedded: None,
        }
    }

    /// 云端 WebUI 同端口挂载模式：复用 WebUI 主监听端口的 `/mcp` 路由，无需另开回环端口
    pub fn new_embedded(ctx: McpContext, port: u16, public_base_url: Option<String>) -> Self {
        let cleaned = public_base_url
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty());
        Self {
            ctx,
            runtime: Mutex::new(None),
            last_error: Mutex::new(String::new()),
            embedded: Some(EmbeddedConfig {
                port,
                public_base_url: cleaned,
            }),
        }
    }

    /// 确保配置中始终存在有效令牌与合法端口
    pub async fn ensure_config(&self) -> AppResult<McpConfig> {
        let mut cfg = self.ctx.config.write().await;
        let mut dirty = false;
        if cfg.mcp.token.trim().is_empty() {
            cfg.mcp.token = generate_mcp_token();
            dirty = true;
        }
        if cfg.mcp.port < 1024 {
            cfg.mcp.port = MCP_DEFAULT_PORT;
            dirty = true;
        }
        let norm_mode = McpAccessMode::from_str(&cfg.mcp.access_mode).as_str().to_string();
        if cfg.mcp.access_mode != norm_mode {
            cfg.mcp.access_mode = norm_mode;
            dirty = true;
        }
        if dirty {
            self.ctx.paths.save_config(&cfg)?;
        }
        Ok(cfg.mcp.clone())
    }

    pub async fn apply_on_startup(&self) {
        if let Ok(mcp_cfg) = self.ensure_config().await {
            if mcp_cfg.enabled {
                let _ = self.start().await;
            }
        }
    }

    pub async fn start(&self) -> AppResult<McpStatus> {
        let mcp_cfg = self.ensure_config().await?;
        if self.embedded.is_some() {
            *self.last_error.lock().await = String::new();
            return Ok(self.status().await);
        }
        {
            let guard = self.runtime.lock().await;
            if let Some(h) = guard.as_ref() {
                if h.port == mcp_cfg.port && !h.join.is_finished() {
                    return Ok(self.status().await);
                }
            }
        }
        self.stop().await;

        let addr = format!("127.0.0.1:{}", mcp_cfg.port);
        let listener = match TcpListener::bind(&addr).await {
            Ok(l) => l,
            Err(err) => {
                let msg = format!("MCP 服务端口 {} 启动失败: {err}", mcp_cfg.port);
                *self.last_error.lock().await = msg.clone();
                return Err(AppError::msg(msg));
            }
        };

        let bound_port = listener.local_addr()?.port();
        let (tx, rx) = oneshot::channel::<()>();
        let router = build_mcp_router(self.ctx.clone());

        let join = tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async {
                    let _ = rx.await;
                })
                .await;
        });

        *self.last_error.lock().await = String::new();
        *self.runtime.lock().await = Some(RunningHandle {
            port: bound_port,
            shutdown_tx: Some(tx),
            join,
        });

        Ok(self.status().await)
    }

    pub async fn stop(&self) {
        let mut guard = self.runtime.lock().await;
        if let Some(mut handle) = guard.take() {
            if let Some(tx) = handle.shutdown_tx.take() {
                let _ = tx.send(());
            }
            if tokio::time::timeout(std::time::Duration::from_secs(2), &mut handle.join)
                .await
                .is_err()
            {
                handle.join.abort();
                let _ = handle.join.await;
            }
        }
    }

    pub async fn set_enabled(&self, enabled: bool) -> AppResult<McpStatus> {
        let _ = self.ensure_config().await?;
        {
            let mut cfg = self.ctx.config.write().await;
            cfg.mcp.enabled = enabled;
            self.ctx.paths.save_config(&cfg)?;
        }
        if enabled {
            self.start().await
        } else {
            self.stop().await;
            *self.last_error.lock().await = String::new();
            Ok(self.status().await)
        }
    }

    pub async fn set_port(&self, port: u16) -> AppResult<McpStatus> {
        if port < 1024 {
            return Err(AppError::msg("端口需在 1024-65535 之间"));
        }
        if self.embedded.is_some() {
            return Ok(self.status().await);
        }
        let was_enabled = {
            let mut cfg = self.ctx.config.write().await;
            cfg.mcp.port = port;
            self.ctx.paths.save_config(&cfg)?;
            cfg.mcp.enabled
        };
        let is_running = self.runtime.lock().await.is_some();
        if was_enabled || is_running {
            self.stop().await;
            self.start().await
        } else {
            Ok(self.status().await)
        }
    }

    pub async fn set_access_mode(&self, mode: &str) -> AppResult<McpStatus> {
        let parsed = McpAccessMode::parse_strict(mode)
            .ok_or_else(|| AppError::msg(format!("无效的 MCP 访问模式: {mode}（仅支持 read_only / full）")))?;
        let norm = parsed.as_str().to_string();
        {
            let mut cfg = self.ctx.config.write().await;
            cfg.mcp.access_mode = norm;
            self.ctx.paths.save_config(&cfg)?;
        }
        Ok(self.status().await)
    }

    pub async fn regenerate_token(&self) -> AppResult<McpStatus> {
        {
            let mut cfg = self.ctx.config.write().await;
            cfg.mcp.token = generate_mcp_token();
            self.ctx.paths.save_config(&cfg)?;
        }
        Ok(self.status().await)
    }

    pub async fn status(&self) -> McpStatus {
        let mcp_cfg = self.ensure_config().await.unwrap_or_default();
        let mode = McpAccessMode::from_str(&mcp_cfg.access_mode);
        let (tool_count, visible_tool_count) = count_tools(mode);
        let error = self.last_error.lock().await.clone();

        if let Some(emb) = &self.embedded {
            let url = match &emb.public_base_url {
                Some(base) => format!("{base}/mcp"),
                None => "/mcp".to_string(),
            };
            return McpStatus {
                enabled: mcp_cfg.enabled,
                running: mcp_cfg.enabled,
                host: "0.0.0.0".to_string(),
                port: emb.port,
                token: mcp_cfg.token,
                url,
                access_mode: mode.as_str().to_string(),
                error,
                tool_count,
                visible_tool_count,
                transport_mode: "cloud_embedded".to_string(),
            };
        }

        let (running, active_port) = {
            let guard = self.runtime.lock().await;
            match guard.as_ref() {
                Some(h) if !h.join.is_finished() => (true, h.port),
                _ => (false, mcp_cfg.port),
            }
        };

        McpStatus {
            enabled: mcp_cfg.enabled,
            running,
            host: "127.0.0.1".to_string(),
            port: active_port,
            token: mcp_cfg.token,
            url: format!("http://127.0.0.1:{active_port}/mcp"),
            access_mode: mode.as_str().to_string(),
            error,
            tool_count,
            visible_tool_count,
            transport_mode: "local".to_string(),
        }
    }
}

