use std::sync::Arc;
use std::time::Duration;

use axum::http::{header, StatusCode};
use serde_json::{json, Value};
use tokio::net::TcpListener;

use super::*;
use crate::mcp::tools::McpContext;
use crate::mcp::tasks::McpTaskRegistry;
use crate::paths::{AppConfig, AppPaths};
use crate::tela::client::RenderController;
use crate::tela::supervisor::TelaSupervisor;
use tokio::sync::RwLock;

fn test_paths(tag: &str) -> AppPaths {
    let tmp = std::env::temp_dir().join(format!(
        "tela_mcp_test_{}_{}",
        tag,
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    ));
    let paths = AppPaths {
        portable: false,
        root_dir: tmp.clone(),
        models_dir: tmp.join("models"),
        projects_dir: tmp.join("projects"),
        outputs_dir: tmp.join("outputs"),
        data_dir: tmp.join("data"),
        cache_dir: tmp.join("data").join("cache"),
        spill_dir: tmp.join("data").join("spill"),
        live_preview_dir: tmp.join("data").join("live_preview"),
        logs_dir: tmp.join("data").join("logs"),
        config_path: tmp.join("data").join("config.json"),
        tela_runtime_dir: tmp.join("runtime"),
        tela_bin: tmp.join("runtime").join("tela.exe"),
        ffmpeg_bin: tmp.join("runtime").join("ffmpeg.exe"),
        ffprobe_bin: tmp.join("runtime").join("ffprobe.exe"),
    };
    paths.ensure_dirs().unwrap();
    paths
}

#[tokio::test]
async fn test_mcp_http_e2e_auth_handshake_tools_and_access_mode() {
    let paths = test_paths("e2e");
    let mut cfg = AppConfig::default();
    cfg.mcp.token = "mcp_test_secret_token_123".to_string();
    cfg.mcp.access_mode = "full".to_string();
    let config = Arc::new(RwLock::new(cfg));

    let ctx = McpContext {
        app: None,
        paths: paths.clone(),
        config: config.clone(),
        media_server: None,
        supervisor: Arc::new(TelaSupervisor::new(paths.clone())),
        render_ctrl: Arc::new(RenderController::new()),
        tasks: Arc::new(McpTaskRegistry::new()),
    };

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (tx, rx) = oneshot::channel();
    let router = build_mcp_router(ctx);
    let server_task = tokio::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async {
                let _ = rx.await;
            })
            .await;
    });

    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let url = format!("http://127.0.0.1:{port}/mcp");

    // 1. 无令牌请求应返回 401
    let unauth = client
        .post(&url)
        .json(&json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // 2. initialize 握手成功并返回指令与协议版本
    let init_resp: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name":"test","version":"1.0"} }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(init_resp["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(init_resp["result"]["serverInfo"]["name"], "TELA Studio");

    // 3. full 模式列出全部工具并成功创建/编排/预检工程
    let list_full: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .header("MCP-Protocol-Version", "2025-06-18")
        .json(&json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let full_tools = list_full["result"]["tools"].as_array().unwrap();
    let full_count = full_tools.len();
    assert!(full_count >= 41, "expected >= 41 MCP tools, got {full_count}");
    let tool_names: Vec<&str> = full_tools
        .iter()
        .filter_map(|t| t.get("name").and_then(|v| v.as_str()))
        .collect();
    for required in [
        "tela_get_task_status",
        "tela_get_storage_diagnostics",
        "tela_cleanup_caches",
        "tela_quick_run_image",
        "tela_quick_upscale_video",
        "tela_quick_promote_to_project",
        "tela_history_list",
        "tela_history_get",
        "tela_list_assets",
        "tela_list_model_packs",
        "tela_get_config",
        "tela_update_config",
        "tela_director_manage_audio_tracks",
        "tela_director_manage_takes",
        "tela_detect_video_scenes",
        "tela_create_refmod",
        "tela_delete_refmod",
    ] {
        assert!(
            tool_names.contains(&required),
            "missing expected MCP tool: {required}"
        );
    }

    let created: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .header("MCP-Protocol-Version", "2025-06-18")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "tela_director_create_project",
                "arguments": {
                    "title": "MCP 测试短片",
                    "aspectRatio": "16:9",
                    "commonPrompt": "电影写实光影",
                    "shots": [{ "title": "开场", "prompt": "雨夜街景慢推镜头", "durationSec": 5 }]
                }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(created["result"]["isError"], false);
    let project_id = created["result"]["structuredContent"]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // 4. 零成本预检通过
    let validated: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .header("MCP-Protocol-Version", "2025-06-18")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "tela_director_validate_project",
                "arguments": { "projectId": project_id }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(validated["result"]["structuredContent"]["ok"], true);

    // 4b. 验证配置新字段（auto + videoVaePrecision）、model_patches 分类、高级分镜字段与源视频管理
    let upd_cfg: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 41,
            "method": "tools/call",
            "params": {
                "name": "tela_update_config",
                "arguments": { "quantProfile": "auto", "videoVaePrecision": "fp16" }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(upd_cfg["result"]["isError"], false);
    assert_eq!(upd_cfg["result"]["structuredContent"]["config"]["quantProfile"], "auto");
    assert_eq!(upd_cfg["result"]["structuredContent"]["config"]["videoVaePrecision"], "fp16");

    let patches_res: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 42,
            "method": "tools/call",
            "params": {
                "name": "tela_list_models",
                "arguments": { "category": "model_patches" }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(patches_res["result"]["isError"], false);
    assert!(patches_res["result"]["structuredContent"]["modelPatches"].is_array());

    let fake_src = paths.uploads_dir().join("src_clip.mp4");
    std::fs::create_dir_all(paths.uploads_dir()).unwrap();
    std::fs::write(&fake_src, b"fake_mp4").unwrap();
    let set_src: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 43,
            "method": "tools/call",
            "params": {
                "name": "tela_director_manage_assets",
                "arguments": {
                    "projectId": project_id,
                    "action": "set_source_video",
                    "localPath": fake_src.to_string_lossy().to_string()
                }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(set_src["result"]["isError"], false);
    assert!(set_src["result"]["structuredContent"]["sourceClip"]["relPath"].is_string());

    let arrange_adv: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 44,
            "method": "tools/call",
            "params": {
                "name": "tela_director_arrange_shots",
                "arguments": {
                    "projectId": project_id,
                    "action": "update",
                    "shotIndex": 0,
                    "compact": false,
                    "shot": {
                        "mode": "v2v",
                        "durationSec": 20,
                        "remakeEnabled": true,
                        "remakeMode": "edit",
                        "sourceStartSec": 1.0,
                        "sourceEndSec": 6.0,
                        "controlRelPath": "projects/missing/depth.png",
                        "controlStart": 0.1,
                        "controlEnd": 0.8,
                        "refImageSize": "1280",
                        "continuityRedraw": 0.15
                    }
                }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(arrange_adv["result"]["isError"], false);
    let shot0 = &arrange_adv["result"]["structuredContent"]["shots"][0];
    assert_eq!(shot0["remakeEnabled"], true);
    assert_eq!(shot0["remakeMode"], "edit");
    assert_eq!(shot0["controlStart"], 0.1);
    assert_eq!(shot0["controlEnd"], 0.8);
    assert_eq!(shot0["refImageSize"], "1280");
    assert_eq!(shot0["sourceStartSec"], 1.0);
    assert_eq!(
        arrange_adv["result"]["structuredContent"]["sourceTimeline"]["clips"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    // ControlNet > 15s 且文件缺失应在 validate_project 中报错
    let val_err: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 45,
            "method": "tools/call",
            "params": {
                "name": "tela_director_validate_project",
                "arguments": { "projectId": project_id }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(val_err["result"]["structuredContent"]["ok"], false);
    assert!(val_err["result"]["structuredContent"]["errorCount"].as_u64().unwrap() >= 2);

    // 4c. 验证 async=true 后台异步任务提交与 tela_get_task_status 轮询，以及 Accept: text/event-stream SSE 响应
    let async_submit: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 46,
            "method": "tools/call",
            "params": {
                "name": "tela_director_export_movie",
                "arguments": { "projectId": project_id, "async": true }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(async_submit["result"]["structuredContent"]["async"], true);
    let task_id = async_submit["result"]["structuredContent"]["taskId"]
        .as_str()
        .unwrap()
        .to_string();
    tokio::time::sleep(Duration::from_millis(80)).await;
    let task_status: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 47,
            "method": "tools/call",
            "params": {
                "name": "tela_get_task_status",
                "arguments": { "taskId": task_id }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(task_status["result"]["isError"], false);
    assert_eq!(task_status["result"]["structuredContent"]["task"]["status"], "failed");

    let sse_resp = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .header("Accept", "application/json, text/event-stream")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 48,
            "method": "tools/call",
            "params": {
                "name": "tela_director_export_movie",
                "arguments": { "projectId": project_id }
            }
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(sse_resp.status(), StatusCode::OK);
    let ct = sse_resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(ct.contains("text/event-stream"), "expected SSE content-type, got {ct}");
    let sse_text = sse_resp.text().await.unwrap();
    assert!(sse_text.contains("event: message"));
    assert!(sse_text.contains("\"jsonrpc\":\"2.0\""));

    // 4d. 验证存储诊断与缓存清理工具
    let storage_diag: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 49,
            "method": "tools/call",
            "params": {
                "name": "tela_get_storage_diagnostics",
                "arguments": {}
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(storage_diag["result"]["isError"], false);
    assert!(storage_diag["result"]["structuredContent"]["reclaimableBytes"].is_number());

    // 5. 切换为 read_only 模式后立即生效：仅保留只读工具并拒绝写入工具
    config.write().await.mcp.access_mode = "read_only".to_string();
    let list_ro: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .header("MCP-Protocol-Version", "2025-06-18")
        .json(&json!({"jsonrpc":"2.0","id":5,"method":"tools/list","params":{}}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let ro_count = list_ro["result"]["tools"].as_array().unwrap().len();
    assert!(ro_count < full_count && ro_count >= 5);

    let blocked_write: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .header("MCP-Protocol-Version", "2025-06-18")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {
                "name": "tela_director_delete_project",
                "arguments": { "projectId": project_id }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(blocked_write["result"]["isError"], true);

    // 6. 读取内置导演提示词指南资源与 Prompt 模板
    let guide_res: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .header("MCP-Protocol-Version", "2025-06-18")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "resources/read",
            "params": { "uri": "tela://director/prompt-guide" }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(guide_res["result"]["contents"][0]["text"]
        .as_str()
        .unwrap()
        .contains("画外音旁白，画面中人物嘴唇全程闭合"));

    for (req_id, uri, needle) in [
        (71, "tela://director/prompt-guide-ref2va-en", "subject_definitions:"),
        (72, "tela://director/prompt-guide-base-en", "integrated_multimodal_description:"),
    ] {
        let extra: Value = client
            .post(&url)
            .header("Authorization", "Bearer mcp_test_secret_token_123")
            .header("MCP-Protocol-Version", "2025-06-18")
            .json(&json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "method": "resources/read",
                "params": { "uri": uri }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(
            extra["result"]["contents"][0]["text"]
                .as_str()
                .unwrap()
                .contains(needle),
            "resource {uri} missing {needle}"
        );
    }

    // 7. 验证新增只读工具与生成历史 / 模型套餐资源
    for (req_id, tool_name) in [
        (8, "tela_history_list"),
        (9, "tela_list_assets"),
        (10, "tela_list_model_packs"),
        (11, "tela_get_config"),
    ] {
        let res: Value = client
            .post(&url)
            .header("Authorization", "Bearer mcp_test_secret_token_123")
            .header("MCP-Protocol-Version", "2025-06-18")
            .json(&json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "method": "tools/call",
                "params": { "name": tool_name, "arguments": {} }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(res["result"]["isError"], false, "tool {tool_name} failed");
    }

    let hist_res: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .header("MCP-Protocol-Version", "2025-06-18")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 12,
            "method": "resources/read",
            "params": { "uri": "tela://history/recent" }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(hist_res["result"]["contents"][0]["text"].is_string());

    // 8. 验证安全加固：tela_get_config 不泄露 platoKey、非法路径被拒、reorder 保留未列分镜顺序
    config.write().await.mcp.access_mode = "full".to_string();
    config.write().await.plato_key = Some("sk_secret_plato_123".to_string());
    let cfg_res: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 80,
            "method": "tools/call",
            "params": { "name": "tela_get_config", "arguments": {} }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(cfg_res["result"]["structuredContent"].get("platoKey").is_none());
    assert_eq!(cfg_res["result"]["structuredContent"]["hasPlatoKey"], true);

    // 非法 localPath（data/config.json）与越权 outZipPath 必须被拒绝
    std::fs::write(&paths.config_path, "{}").unwrap();
    let bad_import: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 81,
            "method": "tools/call",
            "params": {
                "name": "tela_director_manage_assets",
                "arguments": {
                    "projectId": project_id,
                    "action": "add",
                    "localPath": paths.config_path.to_string_lossy().to_string()
                }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bad_import["result"]["isError"], true);

    let bad_export: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 82,
            "method": "tools/call",
            "params": {
                "name": "tela_director_export_pack",
                "arguments": {
                    "projectId": project_id,
                    "outZipPath": paths.data_dir.join("overwrite.zip").to_string_lossy().to_string()
                }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bad_export["result"]["isError"], true);

    // 部分 reorder 必须保持未列出分镜的原始顺序，而非按 ID 字典序重排
    let replaced: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 83,
            "method": "tools/call",
            "params": {
                "name": "tela_director_arrange_shots",
                "arguments": {
                    "projectId": project_id,
                    "action": "replace_all",
                    "compact": false,
                    "shots": [
                        { "title": "镜A", "prompt": "p1" },
                        { "title": "镜B", "prompt": "p2" },
                        { "title": "镜C", "prompt": "p3" },
                        { "title": "镜D", "prompt": "p4" }
                    ]
                }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let shots_arr = replaced["result"]["structuredContent"]["shots"].as_array().unwrap();
    let id_c = shots_arr[2]["id"].as_str().unwrap().to_string();
    let id_a = shots_arr[0]["id"].as_str().unwrap().to_string();
    let id_b = shots_arr[1]["id"].as_str().unwrap().to_string();
    let id_d = shots_arr[3]["id"].as_str().unwrap().to_string();
    let reordered: Value = client
        .post(&url)
        .header("Authorization", "Bearer mcp_test_secret_token_123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 84,
            "method": "tools/call",
            "params": {
                "name": "tela_director_arrange_shots",
                "arguments": {
                    "projectId": project_id,
                    "action": "reorder",
                    "compact": true,
                    "orderShotIds": [id_c]
                }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let new_order: Vec<&str> = reordered["result"]["structuredContent"]["shots"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_str().unwrap())
        .collect();
    assert_eq!(new_order, vec![id_c.as_str(), id_a.as_str(), id_b.as_str(), id_d.as_str()]);

    let _ = tx.send(());
    let _ = server_task.await;
    let _ = std::fs::remove_dir_all(&paths.root_dir);
}

#[tokio::test]
async fn test_cloud_mcp_router_enabled_gate_and_origin() {
    let paths = test_paths("cloud");
    let mut cfg = AppConfig::default();
    cfg.mcp.enabled = false;
    cfg.mcp.token = "mcp_cloud_token_999".to_string();
    cfg.mcp.access_mode = "read_only".to_string();
    let config = Arc::new(RwLock::new(cfg));

    let ctx = McpContext {
        app: None,
        paths: paths.clone(),
        config: config.clone(),
        media_server: None,
        supervisor: Arc::new(TelaSupervisor::new(paths.clone())),
        render_ctrl: Arc::new(RenderController::new()),
        tasks: Arc::new(McpTaskRegistry::new()),
    };

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (tx, rx) = oneshot::channel();
    let router = build_cloud_mcp_router(ctx);
    let server_task = tokio::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async {
                let _ = rx.await;
            })
            .await;
    });

    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let url = format!("http://127.0.0.1:{port}/mcp");

    // 1. MCP 关闭时应返回 503
    let disabled = client
        .post(&url)
        .header("Authorization", "Bearer mcp_cloud_token_999")
        .json(&json!({"jsonrpc":"2.0","id":1,"method":"ping"}))
        .send()
        .await
        .unwrap();
    assert_eq!(disabled.status(), StatusCode::SERVICE_UNAVAILABLE);

    // 2. 开启 MCP 后，允许无 Origin 及同源云端域名
    config.write().await.mcp.enabled = true;
    let ok_resp = client
        .post(&url)
        .header("Authorization", "Bearer mcp_cloud_token_999")
        .header("X-Forwarded-Host", "demo-8188.container.x-gpu.com")
        .header("Origin", "https://demo-8188.container.x-gpu.com")
        .json(&json!({"jsonrpc":"2.0","id":2,"method":"ping"}))
        .send()
        .await
        .unwrap();
    assert_eq!(ok_resp.status(), StatusCode::OK);

    // 3. 第三方跨站 Origin 应被拒绝 (403)
    let evil_resp = client
        .post(&url)
        .header("Authorization", "Bearer mcp_cloud_token_999")
        .header("X-Forwarded-Host", "demo-8188.container.x-gpu.com")
        .header("Origin", "https://evil.example.com")
        .json(&json!({"jsonrpc":"2.0","id":3,"method":"ping"}))
        .send()
        .await
        .unwrap();
    assert_eq!(evil_resp.status(), StatusCode::FORBIDDEN);

    let _ = tx.send(());
    let _ = server_task.await;
    let _ = std::fs::remove_dir_all(&paths.root_dir);
}
