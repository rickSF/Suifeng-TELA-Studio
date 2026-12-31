use super::*;
use crate::project::types::{DirectorAsset, DirectorSharedAssets};


#[test]
fn test_normalize_alias_mentions_prefers_longest_and_skips_email() {
    let shared = DirectorSharedAssets {
        common_enabled: true,
        common_prompt: String::new(),
        images: vec![
            DirectorAsset {
                id: "a1".into(),
                kind: "image".into(),
                slot_index: 0,
                alias: "小猫".into(),
                rel_path: "projects/p/assets/cat.png".into(),
                original_name: None,
                thumb_rel_path: None,
            },
            DirectorAsset {
                id: "a2".into(),
                kind: "image".into(),
                slot_index: 2,
                alias: "小猫侦探".into(),
                rel_path: "projects/p/assets/detective.png".into(),
                original_name: None,
                thumb_rel_path: None,
            },
        ],
        videos: vec![],
        audios: vec![],
    };

    let out = normalize_prompt_alias_mentions(
        "@小猫侦探 和 @小猫 一起查看 test@小猫.com 与 @图1",
        &shared,
        None,
    );
    assert_eq!(out, "<Picture 3> 和 <Picture 1> 一起查看 test@小猫.com 与 <Picture 1>");
}

#[test]
fn test_all_mcp_specs_schema_consistency_and_uniqueness() {
    use std::collections::HashSet;

    let specs = all_tool_specs();
    assert!(specs.len() >= 44, "expected >= 44 MCP tools, got {}", specs.len());
    let mut names = HashSet::new();
    for spec in &specs {
        assert!(
            names.insert(spec.name),
            "duplicate MCP tool name: {}",
            spec.name
        );
        let schema = &spec.input_schema;
        assert_eq!(
            schema.get("type").and_then(|v| v.as_str()),
            Some("object"),
            "tool {} inputSchema must be object",
            spec.name
        );
        let props = schema
            .get("properties")
            .and_then(|v| v.as_object())
            .unwrap_or_else(|| panic!("tool {} missing properties object", spec.name));
        if let Some(req) = schema.get("required").and_then(|v| v.as_array()) {
            for r in req {
                let key = r.as_str().expect("required item must be string");
                assert!(
                    props.contains_key(key),
                    "tool {} required field '{}' missing from properties",
                    spec.name,
                    key
                );
            }
        }
    }
    // 抽检关键新增工具与对齐字段
    let quick_img = specs.iter().find(|s| s.name == "tela_quick_run_image").unwrap();
    assert!(
        quick_img.input_schema.get("required").is_none(),
        "tela_quick_run_image prompt should be optional for mode=refine"
    );
    let arrange = specs.iter().find(|s| s.name == "tela_director_arrange_shots").unwrap();
    let shot_props = arrange.input_schema["properties"]["shot"]["properties"]
        .as_object()
        .unwrap();
    assert!(shot_props.contains_key("refs"));
    assert!(shot_props.contains_key("refVideos"));
    assert!(shot_props.contains_key("refAudios"));
    assert!(names.contains("tela_director_export_pack"));
    assert!(names.contains("tela_director_import_pack"));
    assert!(names.contains("tela_history_clear_failed"));
}

#[tokio::test]
async fn test_ssrf_ip_and_url_blocking() {
    use std::net::IpAddr;
    use super::helpers::{is_blocked_ip, validate_remote_url};

    for blocked in [
        "127.0.0.1",
        "127.0.1.1",
        "10.0.0.1",
        "172.16.0.1",
        "192.168.1.1",
        "169.254.169.254",
        "100.64.0.1",
        "0.0.0.0",
        "::1",
        "::",
        "fc00::1",
        "fe80::1",
        "::ffff:127.0.0.1",
        "::ffff:169.254.169.254",
    ] {
        let ip: IpAddr = blocked.parse().unwrap();
        assert!(is_blocked_ip(ip), "IP {blocked} must be blocked");
    }

    for allowed in ["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:2800:220:1::248"] {
        let ip: IpAddr = allowed.parse().unwrap();
        assert!(!is_blocked_ip(ip), "public IP {allowed} must be allowed");
    }

    for bad_url in [
        "http://169.254.169.254/latest/meta-data/",
        "http://127.0.0.1:8188/api/health",
        "http://[::1]:8188/",
        "http://localhost:8188/mcp",
        "http://user:pass@1.1.1.1/a.png",
        "file:///etc/passwd",
        "http://10.0.0.5/secret",
    ] {
        assert!(
            validate_remote_url(bad_url).await.is_err(),
            "URL {bad_url} must be rejected by SSRF guard"
        );
    }
}

#[test]
fn test_apply_shot_patch_preserves_v2v_and_rv2v_mode_on_prompt_edit() {
    use super::diagnostics::apply_shot_patch;

    let shared = DirectorSharedAssets {
        common_enabled: true,
        common_prompt: String::new(),
        images: vec![DirectorAsset {
            id: "a1".into(),
            kind: "image".into(),
            slot_index: 0,
            alias: "主角".into(),
            rel_path: "projects/p/assets/hero.png".into(),
            original_name: None,
            thumb_rel_path: None,
        }],
        videos: vec![],
        audios: vec![],
    };

    // v2v / rv2v 分镜仅更新 prompt 且含 @主角，不得被静默覆写为 r2v
    let mut v2v_shot = store::make_default_shot(1, "v2v", "");
    apply_shot_patch(&mut v2v_shot, &json!({ "prompt": "@主角 跳舞" }), &shared);
    assert_eq!(v2v_shot.mode, "v2v");
    assert_eq!(v2v_shot.prompt, "<Picture 1> 跳舞");

    let mut rv2v_shot = store::make_default_shot(2, "rv2v", "");
    apply_shot_patch(&mut rv2v_shot, &json!({ "prompt": "@主角 奔跑" }), &shared);
    assert_eq!(rv2v_shot.mode, "rv2v");

    // 纯 t2v 分镜引用了 @主角 时仍应自动切为 r2v
    let mut t2v_shot = store::make_default_shot(3, "t2v", "");
    apply_shot_patch(&mut t2v_shot, &json!({ "prompt": "@主角 登场" }), &shared);
    assert_eq!(t2v_shot.mode, "r2v");
}
