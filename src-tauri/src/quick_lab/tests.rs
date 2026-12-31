use serde_json::json;

use super::video::apply_quick_video_preset_options;
use super::*;
use crate::tela::compiler::snap_minimax_frames;
use crate::tela::doctor::ModelInventory;

#[test]
fn uploaded_inputs_survive_cleanup_and_reuse() {
    use crate::paths::AppPaths;
    use std::fs;

    let root = std::env::temp_dir().join(format!("tela_stage_{}", uuid::Uuid::new_v4()));
    let paths = AppPaths {
        portable: true,
        root_dir: root.clone(),
        models_dir: root.join("models"),
        projects_dir: root.join("projects"),
        outputs_dir: root.join("outputs"),
        data_dir: root.join("data"),
        cache_dir: root.join("cache"),
        spill_dir: root.join("spill"),
        live_preview_dir: root.join("preview"),
        logs_dir: root.join("logs"),
        config_path: root.join("data/config.json"),
        tela_runtime_dir: root.join("runtime"),
        tela_bin: root.join("runtime/tela"),
        ffmpeg_bin: root.join("ffmpeg"),
        ffprobe_bin: root.join("ffprobe"),
    };
    fs::create_dir_all(paths.uploads_dir()).unwrap();
    let mut stage = store::staged_inputs(&paths);
    for name in ["首帧.png", "尾帧.jpg", "参考.mp4", "声音.wav"] {
        let upload = paths.uploads_dir().join(name);
        fs::write(&upload, name.as_bytes()).unwrap();
        let source = upload.to_str().unwrap();
        let (rel, file) = stage(source).unwrap();
        assert!(rel.starts_with("outputs/quick/inputs/in_"));
        assert_eq!(file, root.join(&rel));
        assert!(!upload.exists());
        assert_eq!(fs::read(&file).unwrap(), name.as_bytes());
        assert_eq!(stage(source).unwrap().1, file);
        assert_eq!(stage(&rel).unwrap().1, file);
    }
    let local = root.join("local.png");
    fs::write(&local, "首帧.png").unwrap();
    let (_, copy) = stage(local.to_str().unwrap()).unwrap();
    assert!(local.is_file() && copy.is_file());
    assert_eq!(fs::read_dir(root.join("outputs/quick/inputs")).unwrap().count(), 4);
    let relative = "data/uploads/ref.png";
    fs::write(root.join(relative), "relative").unwrap();
    let (_, staged) = stage(relative).unwrap();
    assert!(!root.join(relative).exists());
    assert_eq!(fs::read(&staged).unwrap(), b"relative");
    fs::remove_file(staged).unwrap();
    assert!(stage(relative).is_err());
    assert!(stage("data/uploads/missing.png").is_err());
    fs::remove_dir_all(root).unwrap();
}

fn mock_inv() -> ModelInventory {
    ModelInventory {
        diffusion_models: vec![
            "minimax_h3_fl2va_pruned_int8_convrot.safetensors".into(),
            "minimax_h3_ref2va_pruned_int8_convrot.safetensors".into(),
            "fasth3_omniref_8step_pruned_int8_convrot.safetensors".into(),
        ],
        text_encoders: vec!["qwen3vl_32b_minimax_h3_int8_convrot.safetensors".into()],
        vaes: vec![
            "minimax_h3_video_vae_int8_convrot.safetensors".into(),
            "minimax_h3_audio_vae_fp32.safetensors".into(),
        ],
        loras: vec![
            "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors".into(),
            "pika_h3_flex_ref2va_v1_bf16.safetensors".into(),
            "anyflow2_h3_ref2va_33b_4step_bf16.safetensors".into(),
            "anyflow2_h3_t2va_33b_4step_bf16.safetensors".into(),
            "pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors".into(),
            "pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors".into(),
        ],
        upscalers: vec![
            "relayvsr_x2.safetensors".into(),
            "minimax_h3_latent_upscaler_3d_v1_bf16.safetensors".into(),
        ],
        model_patches: vec![],
        refmods: vec![],
        has_ref2va: true,
        has_fl2va: true,
        has_h3_image: false,
        has_ideogram: false,
        has_viggle_remake: false,
        has_viggle_remake_swap: false,
        has_viggle_remake_edit: false,
        has_fasth3: true,
        has_controlnet: false,
        has_pih3: true,
        has_pih3_4step: true,
        has_pih3_2step: true,
        has_anyflow2: true,
        has_codecopsd: true,
        has_latent_upscaler_3d: true,
        has_taomate_refvsr: true,
        has_video_vae_fp16: false,
        has_text_encoder: true,
        has_video_vae: true,
        has_audio_vae: true,
        has_image_vae: false,
        has_preview_tae: false,
        has_relayvsr: true,
        has_relayvsr_x4: false,
        has_seedvr2: false,
        has_seedvr2_3b: false,
        has_seedvr2_7b: false,
        default_ref2va: Some("minimax_h3_ref2va_pruned_int8_convrot.safetensors".into()),
        default_fl2va: Some("minimax_h3_fl2va_pruned_int8_convrot.safetensors".into()),
        default_fasth3: Some("fasth3_omniref_8step_pruned_int8_convrot.safetensors".into()),
        default_viggle_swap: None,
        default_viggle_edit: None,
        default_controlnet: None,
        default_h3_image: None,
        default_ideogram: None,
        default_ref2va_turbo: Some("pika_h3_flex_ref2va_v1_bf16.safetensors".into()),
        default_fl2va_turbo: Some(
            "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors".into(),
        ),
        default_anyflow2_ref2va: Some("anyflow2_h3_ref2va_33b_4step_bf16.safetensors".into()),
        default_anyflow2_t2va: Some("anyflow2_h3_t2va_33b_4step_bf16.safetensors".into()),
        default_pih3_4step: Some("pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors".into()),
        default_pih3_2step: Some("pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors".into()),
        default_codecopsd: Some("codecopsd_minimax_h3_ref2va.safetensors".into()),
        default_latent_upscaler_3d: Some(
            "minimax_h3_latent_upscaler_3d_v1_bf16.safetensors".into(),
        ),
        default_taomate_adapter: Some("taomate_refvsr_adapter.safetensors".into()),
        default_taomate_upsampler: Some("taomate_refvsr_upsampler.safetensors".into()),
        video_ready: true,
        missing_for_video: vec![],
    }
}

#[test]
fn test_quick_video_short_keeps_standard_cfg() {
    let inv = mock_inv();
    let mut body = json!({});
    let up = apply_quick_video_preset_options(
        body.as_object_mut().unwrap(),
        "standard",
        "auto",
        false,
        false,
        snap_minimax_frames(15.0, 24),
        false,
        false,
        false,
        false,
        false,
        &inv,
    )
    .unwrap();
    assert!(up.is_none());
    assert_eq!(body["cfg"], json!(3.5));
    assert_eq!(body["steps"], json!(22));
    assert!(body.get("prompt_neg").is_some());
    let opts: Vec<String> = serde_json::from_value(body["options"].clone()).unwrap();
    assert!(!opts.iter().any(|o| o.starts_with("window-frames=")));
    assert!(opts.iter().any(|o| o.starts_with("guidance=zero-star")));
    assert!(opts.iter().any(|o| o == "shift=12/3"));
}

#[test]
fn test_quick_video_long_30s_master_vsr_enables_windowing_and_keeps_upscaler() {
    let inv = mock_inv();
    let mut body = json!({});
    let frames = snap_minimax_frames(30.0, 24);
    assert_eq!(frames, 736);
    let up = apply_quick_video_preset_options(
        body.as_object_mut().unwrap(),
        "master_vsr",
        "auto",
        false,
        true,
        frames,
        false,
        false,
        false,
        true,
        true,
        &inv,
    )
    .unwrap();
    assert_eq!(up.as_deref(), Some("relayvsr"));
    assert_eq!(body["cfg"], json!(1.0));
    assert_eq!(body["steps"], json!(8));
    assert_eq!(body["sampler"], json!("euler"));
    assert!(body.get("prompt_neg").is_none());
    let opts: Vec<String> = serde_json::from_value(body["options"].clone()).unwrap();
    assert!(opts.iter().any(|o| o == "window-frames=124"));
    assert!(opts.iter().any(|o| o == "window-overlap=22"));
    assert!(opts.iter().any(|o| o == "keyframe-until=0"));
    assert!(opts.iter().any(|o| o == "upscaler=relayvsr"));
    assert!(!opts.iter().any(|o| o == "ref-tokens=codec"));
    assert!(!opts.iter().any(|o| o.starts_with("spectral=")));
    assert!(!opts.iter().any(|o| o.starts_with("step-cache=")));
}

#[test]
fn test_quick_video_anyflow2_pih3_and_latent_upscale() {
    let inv = mock_inv();
    let mut b1 = json!({});
    apply_quick_video_preset_options(
        b1.as_object_mut().unwrap(),
        "turbo_draft",
        "anyflow2",
        true,
        false,
        124,
        false,
        false,
        false,
        false,
        false,
        &inv,
    )
    .unwrap();
    assert_eq!(b1["steps"], json!(4));
    assert_eq!(b1["sampler"], json!("euler"));
    let o1: Vec<String> = serde_json::from_value(b1["options"].clone()).unwrap();
    assert!(o1.iter().any(|o| o == "shift=12/3"));
    assert!(o1.iter().any(|o| o.contains("anyflow2_h3_t2va")));
    assert!(o1
        .iter()
        .any(|o| o.starts_with("latent-upscaler=minimax_h3_latent_upscaler_3d")));

    let mut b2 = json!({});
    apply_quick_video_preset_options(
        b2.as_object_mut().unwrap(),
        "turbo_draft",
        "pih3_2step",
        false,
        true,
        124,
        true,
        false,
        false,
        false,
        true,
        &inv,
    )
    .unwrap();
    assert_eq!(b2["steps"], json!(2));
    let o2: Vec<String> = serde_json::from_value(b2["options"].clone()).unwrap();
    assert!(o2.iter().any(|o| o.starts_with("dwd-adapter=pi_h3_1_5_2step")));
    assert!(o2.iter().any(|o| o == "lora=none"));
    assert!(!o2.iter().any(|o| o == "ref-tokens=codec"));

    let mut b2c = json!({});
    apply_quick_video_preset_options(
        b2c.as_object_mut().unwrap(),
        "turbo_draft",
        "auto",
        false,
        true,
        124,
        true,
        false,
        false,
        false,
        true,
        &inv,
    )
    .unwrap();
    let o2c: Vec<String> = serde_json::from_value(b2c["options"].clone()).unwrap();
    assert!(o2c.iter().any(|o| o == "ref-tokens=codec"));
    assert!(o2c
        .iter()
        .any(|o| o.contains("codecopsd_minimax_h3_ref2va.safetensors:1.00:ref")));

    let mut b3 = json!({});
    apply_quick_video_preset_options(
        b3.as_object_mut().unwrap(),
        "turbo_draft",
        "pih3_2step",
        false,
        false,
        736,
        true,
        false,
        false,
        false,
        false,
        &inv,
    )
    .unwrap();
    let o3: Vec<String> = serde_json::from_value(b3["options"].clone()).unwrap();
    assert!(!o3.iter().any(|o| o.starts_with("dwd-adapter=")));
    assert!(o3.iter().any(|o| o == "window-frames=124"));
}

#[test]
fn test_build_upscaler_spec_respects_tela_engine_whitelists() {
    let (spec_rv_img, label_rv_img) = build_upscaler_spec(
        "relayvsr",
        true,
        &QuickUpscaleOptions {
            detail: Some(0.75),
            interval: Some(8),
            color_fix: Some("lab".into()),
            tile: Some(512),
            seed: Some(42),
            ..Default::default()
        },
    );
    assert_eq!(spec_rv_img, "relayvsr:detail=0.75:seed=42");
    assert_eq!(label_rv_img, "2x");

    let (spec_rv_vid, label_rv_vid) = build_upscaler_spec(
        "relayvsr-x4",
        false,
        &QuickUpscaleOptions {
            detail: Some(0.6),
            interval: Some(8),
            ..Default::default()
        },
    );
    assert_eq!(spec_rv_vid, "relayvsr-x4:detail=0.60:interval=8");
    assert_eq!(label_rv_vid, "4x");

    let (spec_s_img, label_s_img) = build_upscaler_spec(
        "seedvr2-7b",
        true,
        &QuickUpscaleOptions {
            scale: Some(3.0),
            color_fix: Some("wavelet".into()),
            noise: Some(0.06),
            tile: Some(512),
            tile_overlap: Some(64),
            batch: Some(9),
            overlap: Some(2),
            seed: Some(123),
            ..Default::default()
        },
    );
    assert_eq!(
        spec_s_img,
        "seedvr2-7b:x3:color-fix=wavelet:noise=0.06:tile=512:tile-overlap=64:seed=123"
    );
    assert_eq!(label_s_img, "3x");

    let (spec_s_vid, label_s_vid) = build_upscaler_spec(
        "seedvr2",
        false,
        &QuickUpscaleOptions {
            scale: Some(1.5),
            color_fix: Some("lab".into()),
            batch: Some(10),
            overlap: Some(1),
            ..Default::default()
        },
    );
    assert_eq!(spec_s_vid, "seedvr2:x1.5:color-fix=lab:batch=9:overlap=1");
    assert_eq!(label_s_vid, "1.5x");

    // seed == 0 必须保留而非被过滤
    let (spec_seed0, _) = build_upscaler_spec(
        "relayvsr",
        true,
        &QuickUpscaleOptions {
            seed: Some(0),
            ..Default::default()
        },
    );
    assert_eq!(spec_seed0, "relayvsr:seed=0");

    let (spec_s2_seed0, _) = build_upscaler_spec(
        "seedvr2",
        true,
        &QuickUpscaleOptions {
            seed: Some(0),
            ..Default::default()
        },
    );
    assert_eq!(spec_s2_seed0, "seedvr2:seed=0");
}

#[test]
fn test_taomate_lora_mode_uses_branch_on_4bit() {
    use super::upscale::taomate_lora_mode;

    assert_eq!(
        taomate_lora_mode("minimax-h3-ref2va-int4.safetensors", "auto"),
        "branch"
    );
    assert_eq!(
        taomate_lora_mode("minimax_h3_ref2va_pruned_int8_convrot.safetensors", "w4a8"),
        "branch"
    );
    assert_eq!(
        taomate_lora_mode("minimax-h3-ref2va-nvfp4.safetensors", "nvfp4"),
        "branch"
    );
    assert_eq!(
        taomate_lora_mode("minimax_h3_ref2va_pruned_int8_convrot.safetensors", "int8"),
        "fold"
    );
}

#[test]
fn test_quick_stage_upload_order_shared_source_delete_and_promote() {
    use super::store::{push_history_item, stage_quick_input_for_job};
    use crate::paths::AppPaths;

    let tmp = std::env::temp_dir().join(format!(
        "tela_quick_test_{}",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    ));
    let paths = AppPaths {
        portable: true,
        root_dir: tmp.clone(),
        models_dir: tmp.join("models"),
        projects_dir: tmp.join("projects"),
        outputs_dir: tmp.join("outputs"),
        data_dir: tmp.join("data"),
        cache_dir: tmp.join("cache"),
        spill_dir: tmp.join("spill"),
        live_preview_dir: tmp.join("live"),
        logs_dir: tmp.join("logs"),
        config_path: tmp.join("config.json"),
        tela_runtime_dir: tmp.join("runtime"),
        tela_bin: tmp.join("tela"),
        ffmpeg_bin: tmp.join("ffmpeg"),
        ffprobe_bin: tmp.join("ffprobe"),
    };
    paths.ensure_dirs().unwrap();
    let uploads = paths.uploads_dir();
    std::fs::create_dir_all(&uploads).unwrap();

    // 1. 相对路径 data/uploads/... 绝不短路返回，且 stage_quick_input_for_job 允许同一上传图作为首尾帧复用
    let up_file = uploads.join("abc_loop.png");
    std::fs::write(&up_file, b"fake-png-bytes").unwrap();
    let (rel1, abs1) = stage_quick_input_for_job(&paths, "data/uploads/abc_loop.png").unwrap();
    let (rel2, abs2) =
        stage_quick_input_for_job(&paths, up_file.to_string_lossy().as_ref()).unwrap();
    assert!(rel1.starts_with("outputs/quick/inputs/"));
    assert_eq!(rel1, rel2);
    assert!(abs1.is_file());
    assert!(abs2.is_file());
    assert!(up_file.is_file(), "job staging must not delete caller upload path prematurely");

    // 显式调用 RPC stage_quick_input 应拷贝并清理临时上传文件
    let rpc_rel = stage_quick_input(&paths, "data/uploads/abc_loop.png").unwrap();
    assert_eq!(rpc_rel, rel1);
    assert!(!up_file.exists());
    assert!(abs1.is_file());

    // 2. promote_to_project 必须独立拷贝 source_rel_path；删除原快速记录不应破坏工程对比原片或共享源
    let vid_dir = paths.outputs_dir.join("quick/videos");
    let src_dir = paths.outputs_dir.join("quick/sources");
    std::fs::create_dir_all(&vid_dir).unwrap();
    std::fs::create_dir_all(&src_dir).unwrap();
    std::fs::write(vid_dir.join("qk_1.mp4"), b"upscaled-1").unwrap();
    std::fs::write(vid_dir.join("qk_2.mp4"), b"upscaled-2").unwrap();
    std::fs::write(src_dir.join("src_shared.mp4"), b"orig-src").unwrap();

    push_history_item(
        &paths,
        QuickOutputItem {
            id: "qk_1".into(),
            kind: "upscale".into(),
            prompt: "2x 超清".into(),
            rel_path: "outputs/quick/videos/qk_1.mp4".into(),
            thumb_rel_path: None,
            source_rel_path: Some("outputs/quick/sources/src_shared.mp4".into()),
            width: Some(1280),
            height: Some(720),
            duration_sec: Some(5.0),
            preset: Some("upscale:relayvsr".into()),
            model: Some("relayvsr".into()),
            seed: Some(0),
            wall_ms: Some(1000.0),
            created_at: 100,
        },
    )
    .unwrap();
    push_history_item(
        &paths,
        QuickOutputItem {
            id: "qk_2".into(),
            kind: "upscale".into(),
            prompt: "4x 超清".into(),
            rel_path: "outputs/quick/videos/qk_2.mp4".into(),
            thumb_rel_path: None,
            source_rel_path: Some("outputs/quick/sources/src_shared.mp4".into()),
            width: Some(1920),
            height: Some(1080),
            duration_sec: Some(5.0),
            preset: Some("upscale:relayvsr-x4".into()),
            model: Some("relayvsr-x4".into()),
            seed: Some(0),
            wall_ms: Some(2000.0),
            created_at: 200,
        },
    )
    .unwrap();

    let proj = promote_to_project(&paths, "qk_1").unwrap();
    let imported_src = proj.shots[0].takes[0]
        .source_rel_path
        .as_deref()
        .expect("promoted take should preserve source_rel_path");
    assert!(
        imported_src.starts_with("projects/"),
        "promoted source must be copied into project, got {imported_src}"
    );
    assert!(paths.resolve_safe_rel_path(imported_src).unwrap().is_file());

    // 删除 qk_1 后，qk_2 仍在引用的 src_shared.mp4 必须保留
    delete_history_item(&paths, "qk_1").unwrap();
    assert!(src_dir.join("src_shared.mp4").is_file());
    // 再删除 qk_2 后，无人引用的 src_shared.mp4 应被清理，且已转入工程的副本依然完好
    delete_history_item(&paths, "qk_2").unwrap();
    assert!(!src_dir.join("src_shared.mp4").exists());
    assert!(paths.resolve_safe_rel_path(imported_src).unwrap().is_file());

    let _ = std::fs::remove_dir_all(&tmp);
}
