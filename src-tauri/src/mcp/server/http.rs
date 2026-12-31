//! MCP Streamable HTTP 传输层（本地回环 & 云端同端口 /mcp、CORS/Origin 防护与 SSE 保活）

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::Router;
use futures_util::stream;
use serde_json::{json, Value};

use crate::mcp::access::{
    is_allowed_cloud_origin, is_allowed_loopback_origin, verify_bearer_token, McpAccessMode,
};
use crate::mcp::guides::{
    MCP_DEFAULT_PROTOCOL, MCP_SERVER_NAME, MCP_SERVER_VERSION, MCP_SUPPORTED_PROTOCOLS,
};
use crate::mcp::server::rpc::{handle_jsonrpc_message, jsonrpc_err};
use crate::mcp::tools::{count_tools, is_long_running_tool, list_visible_tools_json, McpContext};

const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_JSONRPC_BATCH_SIZE: usize = 32;

pub fn build_mcp_router(ctx: McpContext) -> Router {
    Router::new()
        .route(
            "/mcp",
            any(handle_mcp_http).layer(DefaultBodyLimit::max(MAX_BODY_BYTES + 1)),
        )
        .fallback(handle_not_found)
        .with_state(Arc::new(ctx))
}

/// 云端 WebUI 主端口直接挂载的 `/mcp` 路由（受 `cfg.mcp.enabled` 动态开关与 Bearer Token 保护）
pub fn build_cloud_mcp_router(ctx: McpContext) -> Router {
    Router::new()
        .route(
            "/mcp",
            any(handle_cloud_mcp_http).layer(DefaultBodyLimit::max(MAX_BODY_BYTES + 1)),
        )
        .with_state(Arc::new(ctx))
}

async fn handle_not_found() -> Response {
    json_response(
        StatusCode::NOT_FOUND,
        &jsonrpc_err(Value::Null, -32601, "Not Found (use /mcp)"),
        None,
        MCP_DEFAULT_PROTOCOL,
    )
}

async fn handle_mcp_http(
    State(ctx): State<Arc<McpContext>>,
    method: axum::http::Method,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    handle_mcp_http_inner(ctx, method, headers, body, false).await
}

pub async fn handle_cloud_mcp_http(
    State(ctx): State<Arc<McpContext>>,
    method: axum::http::Method,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    handle_mcp_http_inner(ctx, method, headers, body, true).await
}

async fn handle_mcp_http_inner(
    ctx: Arc<McpContext>,
    method: axum::http::Method,
    headers: HeaderMap,
    body: Bytes,
    cloud_mode: bool,
) -> Response {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let origin_ok = if cloud_mode {
        let req_host = headers
            .get("x-forwarded-host")
            .or_else(|| headers.get(header::HOST))
            .and_then(|v| v.to_str().ok());
        is_allowed_cloud_origin(origin.as_deref(), req_host)
    } else {
        is_allowed_loopback_origin(origin.as_deref())
    };

    if !origin_ok {
        return json_response(
            StatusCode::FORBIDDEN,
            &jsonrpc_err(Value::Null, -32000, "Forbidden Origin"),
            None,
            MCP_DEFAULT_PROTOCOL,
        );
    }

    if method == axum::http::Method::OPTIONS {
        let mut resp = StatusCode::NO_CONTENT.into_response();
        apply_cors_headers(resp.headers_mut(), origin.as_deref(), MCP_DEFAULT_PROTOCOL);
        return resp;
    }

    let (enabled, expected_token, access_mode) = {
        let cfg = ctx.config.read().await;
        (
            cfg.mcp.enabled,
            cfg.mcp.token.clone(),
            McpAccessMode::from_str(&cfg.mcp.access_mode),
        )
    };

    if cloud_mode && !enabled {
        return json_response(
            StatusCode::SERVICE_UNAVAILABLE,
            &jsonrpc_err(
                Value::Null,
                -32000,
                "MCP 服务当前未开启：请在 TELA Studio「系统设置 → MCP 服务」打开开关",
            ),
            origin.as_deref(),
            MCP_DEFAULT_PROTOCOL,
        );
    }

    let auth_header = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok());
    if !verify_bearer_token(auth_header, &expected_token) {
        return json_response(
            StatusCode::UNAUTHORIZED,
            &jsonrpc_err(
                Value::Null,
                -32000,
                "无效令牌：请在 TELA Studio「系统设置 → MCP 服务」中复制正确令牌",
            ),
            origin.as_deref(),
            MCP_DEFAULT_PROTOCOL,
        );
    }

    let req_proto = headers
        .get("mcp-protocol-version")
        .and_then(|v| v.to_str().ok())
        .filter(|v| MCP_SUPPORTED_PROTOCOLS.contains(v))
        .unwrap_or(MCP_DEFAULT_PROTOCOL);

    if method == axum::http::Method::GET {
        let (total, visible) = count_tools(access_mode);
        let discovery = json!({
            "name": MCP_SERVER_NAME,
            "version": MCP_SERVER_VERSION,
            "protocolVersion": req_proto,
            "transport": "streamable-http",
            "endpoint": "/mcp",
            "accessMode": access_mode.as_str(),
            "toolCount": total,
            "visibleToolCount": visible,
            "tools": list_visible_tools_json(access_mode),
        });
        return json_response(StatusCode::OK, &discovery, origin.as_deref(), req_proto);
    }

    if method == axum::http::Method::DELETE {
        let mut resp = StatusCode::NO_CONTENT.into_response();
        apply_cors_headers(resp.headers_mut(), origin.as_deref(), req_proto);
        return resp;
    }

    if method != axum::http::Method::POST {
        return json_response(
            StatusCode::METHOD_NOT_ALLOWED,
            &jsonrpc_err(Value::Null, -32600, "Method Not Allowed"),
            origin.as_deref(),
            req_proto,
        );
    }

    if body.len() > MAX_BODY_BYTES {
        return json_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            &jsonrpc_err(Value::Null, -32600, "Request body exceeds 4MB limit"),
            origin.as_deref(),
            req_proto,
        );
    }

    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(err) => {
            return json_response(
                StatusCode::BAD_REQUEST,
                &jsonrpc_err(Value::Null, -32700, &format!("Parse error: {err}")),
                origin.as_deref(),
                req_proto,
            );
        }
    };

    if let Some(batch) = parsed.as_array() {
        if batch.is_empty() {
            return json_response(
                StatusCode::BAD_REQUEST,
                &jsonrpc_err(Value::Null, -32600, "Invalid Request: empty JSON-RPC batch"),
                origin.as_deref(),
                req_proto,
            );
        }
        if batch.len() > MAX_JSONRPC_BATCH_SIZE {
            return json_response(
                StatusCode::BAD_REQUEST,
                &jsonrpc_err(
                    Value::Null,
                    -32600,
                    &format!("Invalid Request: JSON-RPC batch exceeds limit ({MAX_JSONRPC_BATCH_SIZE})"),
                ),
                origin.as_deref(),
                req_proto,
            );
        }
        let mut out_list = Vec::new();
        let mut negotiated_proto = req_proto.to_string();
        for item in batch {
            if let Some((resp_val, proto_opt)) =
                handle_jsonrpc_message(&ctx, access_mode, item).await
            {
                if let Some(p) = proto_opt {
                    negotiated_proto = p;
                }
                out_list.push(resp_val);
            }
        }
        if out_list.is_empty() {
            let mut resp = StatusCode::ACCEPTED.into_response();
            apply_cors_headers(resp.headers_mut(), origin.as_deref(), &negotiated_proto);
            return resp;
        }
        return json_response(
            StatusCode::OK,
            &Value::Array(out_list),
            origin.as_deref(),
            &negotiated_proto,
        );
    }

    // 云端防反代 504 保活：若客户端声明接受 text/event-stream 且同步调用耗时 GPU/FFmpeg 工具，
    // 按 MCP Streamable HTTP 规范返回 SSE 流并每 15s 发送 keepalive 注释帧，执行完毕后推送最终 JSON-RPC 响应。
    let accepts_sse = headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_ascii_lowercase().contains("text/event-stream"))
        .unwrap_or(false);
    let is_sync_long_tool_call = parsed
        .as_object()
        .filter(|obj| obj.get("method").and_then(|v| v.as_str()) == Some("tools/call"))
        .and_then(|obj| obj.get("params"))
        .and_then(|p| p.as_object())
        .map(|p| {
            let name = p
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let wants_async = p
                .get("arguments")
                .and_then(|a| a.get("async"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            !wants_async && is_long_running_tool(name)
        })
        .unwrap_or(false);

    if accepts_sse && is_sync_long_tool_call {
        let ctx_sse = ctx.clone();
        let msg_sse = parsed;
        let stream = stream::once(async move {
            let payload = match handle_jsonrpc_message(&ctx_sse, access_mode, &msg_sse).await {
                Some((resp_val, _)) => {
                    serde_json::to_string(&resp_val).unwrap_or_else(|_| "{}".to_string())
                }
                None => "{}".to_string(),
            };
            Ok::<Event, Infallible>(Event::default().event("message").data(payload))
        });
        let sse = Sse::new(stream).keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(15))
                .text("keepalive"),
        );
        let mut resp = sse.into_response();
        apply_cors_headers(resp.headers_mut(), origin.as_deref(), req_proto);
        resp.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-cache"),
        );
        resp.headers_mut()
            .insert("x-accel-buffering", HeaderValue::from_static("no"));
        return resp;
    }

    match handle_jsonrpc_message(&ctx, access_mode, &parsed).await {
        Some((resp_val, proto_opt)) => {
            let proto = proto_opt.as_deref().unwrap_or(req_proto);
            json_response(StatusCode::OK, &resp_val, origin.as_deref(), proto)
        }
        None => {
            let mut resp = StatusCode::ACCEPTED.into_response();
            apply_cors_headers(resp.headers_mut(), origin.as_deref(), req_proto);
            resp
        }
    }
}


fn apply_cors_headers(headers: &mut HeaderMap, origin: Option<&str>, protocol: &str) {
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, DELETE, OPTIONS"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static(
            "Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version",
        ),
    );
    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Mcp-Session-Id, MCP-Protocol-Version"),
    );
    if let Ok(v) = HeaderValue::from_str(protocol) {
        headers.insert("mcp-protocol-version", v);
    }
    if let Some(orig) = origin {
        if let Ok(v) = HeaderValue::from_str(orig) {
            headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, v);
            headers.insert(header::VARY, HeaderValue::from_static("Origin"));
        }
    }
}

fn json_response(status: StatusCode, body: &Value, origin: Option<&str>, protocol: &str) -> Response {
    let payload = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let mut resp = Response::new(axum::body::Body::from(payload));
    *resp.status_mut() = status;
    let h = resp.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    apply_cors_headers(h, origin, protocol);
    resp
}

