// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
use std::collections::BTreeMap;

use serde_json::json;

use super::mentions::{extract_mentioned_slots, remap_prompt_tags, select_and_compact};
use super::*;
use crate::project::store::build_default_project;
use crate::project::types::DirectorAsset;

fn mock_inventory(ref2va: &str) -> ModelInventory {
    ModelInventory {
        diffusion_models: vec![ref2va.to_string()],
        text_encoders: vec!["qwen3vl_32b_minimax_h3_int8_convrot.safetensors".into()],
        vaes: vec![
            "minimax_h3_video_vae_int8_convrot.safetensors".into(),
            "minimax_h3_audio_vae_fp32.safetensors".into(),
        ],
        loras: vec!["pika_h3_flex_ref2va_v1_bf16.safetensors".into()],
        upscalers: vec![],
        model_patches: vec![],
        refmods: vec![],
        has_ref2va: true,
        has_fl2va: false,
        has_h3_image: false,
        has_ideogram: false,
        has_viggle_remake: true,
        has_viggle_remake_swap: true,
        has_viggle_remake_edit: true,
        has_fasth3: true,
        has_controlnet: true,
        has_pih3: true,
        has_pih3_4step: true,
        has_pih3_2step: true,
        has_anyflow2: true,
        has_codecopsd: true,
        has_latent_upscaler_3d: true,
        has_taomate_refvsr: false,
        has_video_vae_fp16: true,
        has_text_encoder: true,
        has_video_vae: true,
        has_audio_vae: true,
        has_image_vae: false,
        has_preview_tae: false,
        has_relayvsr: false,
        has_relayvsr_x4: false,
        has_seedvr2: false,
        has_seedvr2_3b: false,
        has_seedvr2_7b: false,
        default_ref2va: Some(ref2va.to_string()),
        default_fl2va: None,
        default_fasth3: Some("fasth3_omniref_8step_pruned_int8_convrot.safetensors".into()),
        default_viggle_swap: Some("viggle_remake_swap_pruned_int8_convrot.safetensors".into()),
        default_viggle_edit: Some("viggle_remake_edit_pruned_int8_convrot.safetensors".into()),
        default_controlnet: Some(
            "minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors".into(),
        ),
        default_h3_image: None,
        default_ideogram: None,
        default_ref2va_turbo: Some("pika_h3_flex_ref2va_v1_bf16.safetensors".into()),
        default_fl2va_turbo: None,
        default_anyflow2_ref2va: Some("anyflow2_h3_ref2va_33b_4step_bf16.safetensors".into()),
        default_anyflow2_t2va: Some("anyflow2_h3_t2va_33b_4step_bf16.safetensors".into()),
        default_pih3_4step: Some("pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors".into()),
        default_pih3_2step: Some("pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors".into()),
        default_codecopsd: Some("codecopsd_minimax_h3_ref2va.safetensors".into()),
        default_latent_upscaler_3d: Some(
            "minimax_h3_latent_upscaler_3d_v1_bf16.safetensors".into(),
        ),
        default_taomate_adapter: None,
        default_taomate_upsampler: None,
        video_ready: true,
        missing_for_video: vec![],
    }
}

fn mock_paths() -> AppPaths {
    let tmp = std::env::temp_dir().join("tela_studio_compiler_test");
    AppPaths {
        portable: false,
        root_dir: tmp.clone(),
        models_dir: tmp.join("models"),
        projects_dir: tmp.join("projects"),
        outputs_dir: tmp.join("outputs"),
        data_dir: tmp.join("data"),
        cache_dir: tmp.join("cache"),
        spill_dir: tmp.join("spill"),
        live_preview_dir: tmp.join("preview"),
        logs_dir: tmp.join("logs"),
        config_path: tmp.join("config.json"),
        tela_runtime_dir: tmp.join("runtime"),
        tela_bin: tmp.join("tela.exe"),
        ffmpeg_bin: tmp.join("ffmpeg.exe"),
        ffprobe_bin: tmp.join("ffprobe.exe"),
    }
}

#[test]
fn test_snap_minimax_frames() {
    assert_eq!(snap_minimax_frames(5.0, 24), 124); // 120 -> 17*7+5 = 124
    assert_eq!(snap_minimax_frames(3.0, 24), 73); // 72 -> 17*4+5 = 73
    assert_eq!(snap_minimax_frames(0.5, 24), 22); // 12 -> 17*1+5 = 22
    assert_eq!(snap_minimax_frames(15.0, 24), 362); // 360 -> 17*21+5 = 362
    assert_eq!(snap_minimax_frames(20.0, 24), 481); // 480 -> 17*28+5 = 481
    assert_eq!(snap_minimax_frames(25.0, 24), 600); // 600 -> 17*35+5 = 600
    assert_eq!(snap_minimax_frames(30.0, 24), 736); // 720 -> 17*43+5 = 736
    assert_eq!(snap_minimax_frames(45.0, 24), 736); // clamped to 30s / 736f
    assert_eq!(snap_minimax_frames(30.0, 24) % 17, 5);
}

#[test]
fn test_auto_windowing_for_long_shot_over_15s() {
    let paths = mock_paths();
    let inv = mock_inventory("minimax_h3_ref2va_pruned_int8_convrot.safetensors");
    let mut proj = build_default_project(Some("LongShot".into()), Some("blank"), Some("16:9"));
    proj.shots[0].prompt = "Continuous tracking shot through a neon rainy alley".into();
    proj.shots[0].duration_sec = 25.0;
    proj.pipeline.preset = "standard".into();
    proj.pipeline.use_turbo_lora = false;
    proj.pipeline.steps = 25;
    proj.pipeline.cfg = 5.0;
    proj.pipeline.sampler = "dpmpp_2m".into();
    proj.pipeline.spectral_mode = "on".into();
    proj.pipeline.step_cache = "liteca".into();

    let compiled =
        compile_shot_video_request(&paths, &proj, 0, &inv, "auto", None, None).unwrap();
    assert_eq!(compiled.frames, 600);
    assert_eq!(compiled.body["cfg"], json!(1.0));
    assert!(compiled.body.get("prompt_neg").is_none());
    assert!(compiled.body.get("window_frames").is_none());
    assert!(compiled.body.get("window_overlap").is_none());
    assert!(matches!(
        compiled.body["sampler"].as_str(),
        Some("euler") | Some("lcm")
    ));
    let opts: Vec<String> = serde_json::from_value(compiled.body["options"].clone()).unwrap();
    assert!(opts.iter().any(|o| o == "window-frames=124"));
    assert!(opts.iter().any(|o| o == "window-overlap=22"));
    assert!(opts
        .iter()
        .any(|o| o.starts_with("lora=pika_h3_flex_ref2va_v1_bf16.safetensors:")));
    assert!(!opts.iter().any(|o| o == "lora=none"));
    assert!(!opts.iter().any(|o| o.starts_with("spectral=")));
    assert!(!opts.iter().any(|o| o.starts_with("step-cache=")));
}

#[test]
fn test_auto_windowing_with_start_frame_adds_keyframe_until_zero() {
    let paths = mock_paths();
    std::fs::create_dir_all(paths.projects_dir.join("p1")).unwrap();
    let img = paths.projects_dir.join("p1/start.png");
    std::fs::write(&img, b"fake").unwrap();

    let inv = mock_inventory("minimax_h3_ref2va_pruned_int8_convrot.safetensors");
    let mut proj = build_default_project(Some("LongI2V".into()), Some("blank"), Some("16:9"));
    proj.shots[0].mode = "i2v".into();
    proj.shots[0].prompt = "Slow camera orbit".into();
    proj.shots[0].duration_sec = 20.0;
    proj.shots[0].start_frame = Some(crate::project::types::DirectorMediaRef {
        rel_path: "projects/p1/start.png".into(),
        original_name: Some("start.png".into()),
        width: None,
        height: None,
        duration_sec: None,
    });

    let compiled =
        compile_shot_video_request(&paths, &proj, 0, &inv, "auto", None, None).unwrap();
    assert_eq!(compiled.frames, 481);
    let opts: Vec<String> = serde_json::from_value(compiled.body["options"].clone()).unwrap();
    assert!(opts.iter().any(|o| o == "window-frames=124"));
    assert!(opts.iter().any(|o| o == "window-overlap=22"));
    assert!(opts.iter().any(|o| o == "keyframe-until=0"));

    let _ = std::fs::remove_file(&img);
}

#[test]
fn test_compute_canvas_dimensions() {
    let (w, h) = compute_canvas_dimensions("16:9", 0.45, 864, 480);
    assert_eq!(w % 32, 0);
    assert_eq!(h % 32, 0);
    assert!(w > h);
}

#[test]
fn test_compute_extended_aspect_ratios() {
    for (ratio, expect_landscape) in [
        ("16:9", true),
        ("9:16", false),
        ("4:3", true),
        ("3:4", false),
        ("3:2", true),
        ("2:3", false),
        ("5:4", true),
        ("4:5", false),
        ("21:9", true),
        ("9:21", false),
        ("16:10", true),
    ] {
        let (w, h) = compute_canvas_dimensions(ratio, 0.5, 864, 480);
        assert_eq!(w % 32, 0, "width for {ratio} must be 32-aligned");
        assert_eq!(h % 32, 0, "height for {ratio} must be 32-aligned");
        assert!(w >= 256 && h >= 256, "dims for {ratio} too small: {w}x{h}");
        if expect_landscape {
            assert!(w > h, "expected landscape for {ratio}, got {w}x{h}");
        } else {
            assert!(h > w, "expected portrait for {ratio}, got {w}x{h}");
        }
    }
    let (sq_w, sq_h) = compute_canvas_dimensions("1:1", 0.5, 864, 480);
    assert_eq!(sq_w, sq_h);
    assert_eq!(sq_w % 32, 0);
}

#[test]
fn test_compute_image_dimensions_4k_not_clamped_to_2k() {
    let (w2k, h2k) = compute_image_dimensions("16:9", 2.2, 1024, 1024);
    let (w4k, h4k) = compute_image_dimensions("16:9", 4.0, 1024, 1024);
    let (w16m, h16m) = compute_image_dimensions("1:1", 16.0, 1024, 1024);
    assert_eq!(w4k % 32, 0);
    assert_eq!(h4k % 32, 0);
    assert!(w4k > w2k && h4k > h2k);
    assert!(w4k >= 2560);
    assert_eq!((w16m, h16m), (4000, 4000));
}

#[test]
fn test_ref_image_size_suffix_formatting() {
    assert_eq!(apply_ref_image_size_suffix("/a.png".into(), "match"), "/a.png");
    assert_eq!(apply_ref_image_size_suffix("/a.png".into(), "max"), "/a.png:max");
    assert_eq!(
        apply_ref_image_size_suffix("/a.png".into(), "1024"),
        "/a.png:1024x1024"
    );
    assert_eq!(
        apply_ref_image_size_suffix("/a.png".into(), "1280"),
        "/a.png:1280x1280"
    );
    assert_eq!(
        apply_ref_image_size_suffix("/a.png".into(), "1536"),
        "/a.png:1536x1536"
    );
}

#[test]
fn test_compact_tag_remap() {
    let shared = vec![
        DirectorAsset {
            id: "a1".into(),
            kind: "image".into(),
            slot_index: 0,
            alias: "背景".into(),
            rel_path: "projects/p1/assets/bg.png".into(),
            original_name: None,
            thumb_rel_path: None,
        },
        DirectorAsset {
            id: "a2".into(),
            kind: "image".into(),
            slot_index: 3,
            alias: "女主".into(),
            rel_path: "projects/p1/assets/girl.png".into(),
            original_name: None,
            thumb_rel_path: None,
        },
    ];
    let prompt = "特写 <Picture 4> 在雨中回头微笑";
    let (mi, mv, ma) = extract_mentioned_slots(prompt);
    let (paths, img_map) = select_and_compact(&shared, &[], &mi, 9);
    assert_eq!(paths, vec!["projects/p1/assets/girl.png"]);
    let remapped = remap_prompt_tags(prompt, &img_map, &BTreeMap::new(), &BTreeMap::new());
    assert_eq!(remapped, "特写 <Picture 1> 在雨中回头微笑");
    assert!(mv.is_empty() && ma.is_empty());
}

#[test]
fn test_cfg_gt_1_auto_injects_prompt_neg_and_lora_none() {
    let paths = mock_paths();
    let inv = mock_inventory("minimax_h3_ref2va_pruned_int8_convrot.safetensors");
    let mut proj = build_default_project(Some("Test".into()), Some("blank"), Some("16:9"));
    proj.shots[0].prompt = "A sunlit cafe street".into();
    proj.pipeline.preset = "standard".into();
    proj.pipeline.use_turbo_lora = false;
    proj.pipeline.steps = 25;
    proj.pipeline.cfg = 5.0;
    proj.pipeline.sampler = "heun".into(); // legacy invalid sampler
    proj.pipeline.spectral_mode = "on".into();
    proj.pipeline.step_cache = "liteca".into(); // spectral + liteca collision must be blocked

    let compiled =
        compile_shot_video_request(&paths, &proj, 0, &inv, "auto", None, None).unwrap();
    assert_eq!(compiled.body["cfg"], json!(5.0));
    assert_eq!(compiled.body["prompt_neg"], json!(DEFAULT_NEGATIVE_PROMPT));
    assert_eq!(compiled.body["sampler"], json!("euler"));
    let opts: Vec<String> = serde_json::from_value(compiled.body["options"].clone()).unwrap();
    assert!(opts.iter().any(|o| o == "lora=none"));
    assert!(opts.iter().any(|o| o == &format!("guidance={DEFAULT_CFG_GUIDANCE}")));
    assert!(opts.iter().any(|o| o == "shift=6/3"));
    assert!(opts.iter().any(|o| o == "spectral=on"));
    assert!(!opts.iter().any(|o| o == "step-cache=liteca"));
}

#[test]
fn test_spectral_suppressed_when_extend_active_and_int4_uses_branch() {
    let paths = mock_paths();
    let inv = mock_inventory("minimax-h3-ref2va-int4.safetensors");
    let mut proj = build_default_project(Some("Test".into()), Some("comic_r2v"), Some("16:9"));
    proj.shots[1].prompt = "Continue camera pan".into();
    proj.shots[1].continuity_from_prev = true;
    proj.pipeline.spectral_mode = "on".into();
    proj.pipeline.use_turbo_lora = true;
    proj.pipeline.preset = "turbo_draft".into();
    proj.shots[1].refmod_id = Some("hero".into());
    proj.shots[1].refmod_strength = 1.8; // out-of-range input should clamp to 1.0

    let compiled = compile_shot_video_request(
        &paths,
        &proj,
        1,
        &inv,
        "w4a8",
        Some("L:/prev.mp4"),
        None,
    )
    .unwrap();
    assert_eq!(compiled.body["cfg"], json!(1.0));
    assert!(compiled.body.get("prompt_neg").is_none());
    let opts: Vec<String> = serde_json::from_value(compiled.body["options"].clone()).unwrap();
    assert!(!opts.iter().any(|o| o.starts_with("spectral=")));
    assert!(opts.iter().any(|o| o.starts_with("extend=")));
    assert!(opts.iter().any(|o| o.ends_with(":branch")));
    assert!(opts.iter().any(|o| o == "refmod=hero:1.00"));
}

#[test]
fn test_viggle_remake_edit_selects_edit_model_and_official_knots() {
    let paths = mock_paths();
    let inv = mock_inventory("minimax_h3_ref2va_pruned_int8_convrot.safetensors");
    let mut proj = build_default_project(Some("Remake".into()), Some("blank"), Some("16:9"));
    proj.shots[0].mode = "v2v".into();
    proj.shots[0].prompt = "Remove background sign".into();
    proj.shots[0].remake_enabled = true;
    proj.shots[0].remake_mode = "edit".into();
    proj.pipeline.use_turbo_lora = true;

    let compiled = compile_shot_video_request(
        &paths,
        &proj,
        0,
        &inv,
        "int8",
        None,
        Some("L:/src.mp4"),
    )
    .unwrap();
    assert_eq!(
        compiled.model,
        "viggle_remake_edit_pruned_int8_convrot.safetensors"
    );
    assert_eq!(compiled.body["cfg"], json!(1.0));
    assert_eq!(compiled.body["sampler"], json!("euler"));
    assert!(compiled.body.get("steps").is_none());
    let opts: Vec<String> = serde_json::from_value(compiled.body["options"].clone()).unwrap();
    assert!(opts.iter().any(|o| o == "lora=none"));
    assert!(opts.iter().any(|o| o.starts_with("knots=")));
    assert!(opts.iter().any(|o| o == "keyframe-until=0.9"));
}

#[test]
fn test_fasth3_anyflow2_pih3_and_controlnet_compile_safely() {
    let paths = mock_paths();
    let inv = mock_inventory("minimax_h3_ref2va_pruned_int8_convrot.safetensors");

    // 1. FastH3 never double-stacks Turbo LoRA
    let mut proj = build_default_project(Some("FastH3".into()), Some("blank"), Some("16:9"));
    proj.shots[0].prompt = "Neon street".into();
    proj.pipeline.use_turbo_lora = true;
    proj.pipeline.turbo_engine = "fasth3".into();
    let c1 = compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    assert_eq!(c1.model, "fasth3_omniref_8step_pruned_int8_convrot.safetensors");
    assert_eq!(c1.body["steps"], json!(8));
    assert_eq!(c1.body["cfg"], json!(1.0));
    let o1: Vec<String> = serde_json::from_value(c1.body["options"].clone()).unwrap();
    assert!(o1.iter().any(|o| o == "lora=none"));

    // 2. AnyFlow2 4-step sets shift=12/3 + steps=4
    proj.pipeline.turbo_engine = "anyflow2".into();
    let c2 = compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    assert_eq!(c2.body["steps"], json!(4));
    assert_eq!(c2.body["sampler"], json!("euler"));
    let o2: Vec<String> = serde_json::from_value(c2.body["options"].clone()).unwrap();
    assert!(o2.iter().any(|o| o == "shift=12/3"));
    assert!(o2.iter().any(|o| o.contains("anyflow2_h3_")));

    // 3. Pi-H3 4-step DWD uses dwd-adapter + lora=none for <=15s, falls back for 25s windowed
    proj.pipeline.turbo_engine = "pih3_4step".into();
    let c3 = compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    assert_eq!(c3.body["steps"], json!(4));
    let o3: Vec<String> = serde_json::from_value(c3.body["options"].clone()).unwrap();
    assert!(o3.iter().any(|o| o.starts_with("dwd-adapter=pi_h3_1_5_4step")));
    assert!(o3.iter().any(|o| o == "lora=none"));

    proj.shots[0].duration_sec = 25.0;
    let c3_long = compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    let o3l: Vec<String> = serde_json::from_value(c3_long.body["options"].clone()).unwrap();
    assert!(!o3l.iter().any(|o| o.starts_with("dwd-adapter=")));
    assert!(o3l.iter().any(|o| o == "window-frames=124"));

    // 4. ControlNet + Latent 3D（TELA 禁止 ControlNet 与两阶段 :denoise= 组合，应自动降级为纯放大 :x2）
    std::fs::create_dir_all(paths.projects_dir.join("p_cn")).unwrap();
    let cn_img = paths.projects_dir.join("p_cn/depth.png");
    std::fs::write(&cn_img, b"fake").unwrap();
    proj.shots[0].duration_sec = 5.0;
    proj.pipeline.turbo_engine = "auto".into();
    proj.pipeline.latent_upscaler = "h3_3d".into();
    proj.pipeline.spectral_mode = "on".into();
    proj.shots[0].control_rel_path = Some("projects/p_cn/depth.png".into());
    proj.shots[0].control_strength = 0.9;
    let c4 = compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    let o4: Vec<String> = serde_json::from_value(c4.body["options"].clone()).unwrap();
    assert!(o4.iter().any(|o| o.starts_with("controlnet=minimax_h3_fun_controlnet")));
    assert!(o4.iter().any(|o| o.starts_with("control=")));
    assert!(o4.iter().any(|o| o == "latent-upscaler=minimax_h3_latent_upscaler_3d_v1_bf16.safetensors:x2"));
    assert!(!o4.iter().any(|o| o.contains("latent-upscaler=") && o.contains("denoise=")));
    assert!(!o4.iter().any(|o| o.starts_with("spectral=")));

    // ControlNet + DWD + Latent 3D：纯放大 :x2 也不兼容 DWD，应自动跳过 latent-upscaler
    proj.pipeline.turbo_engine = "pih3_4step".into();
    let c4_dwd =
        compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    let o4d: Vec<String> = serde_json::from_value(c4_dwd.body["options"].clone()).unwrap();
    assert!(o4d.iter().any(|o| o.starts_with("dwd-adapter=")));
    assert!(!o4d.iter().any(|o| o.starts_with("latent-upscaler=")));
    let _ = std::fs::remove_file(&cn_img);
}

#[test]
fn test_latent_upscaler_guards_pixel_upscaler_remake_and_facefix() {
    let paths = mock_paths();
    let mut inv = mock_inventory("minimax_h3_ref2va_pruned_int8_convrot.safetensors");
    inv.has_relayvsr = true;

    // 1. 像素超分开启时抑制 latent-upscaler
    let mut proj = build_default_project(Some("Guards".into()), Some("blank"), Some("16:9"));
    proj.shots[0].prompt = "Mountain lake sunrise".into();
    proj.pipeline.latent_upscaler = "h3_3d".into();
    proj.pipeline.upscaler = "relayvsr".into();
    let c1 = compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    let o1: Vec<String> = serde_json::from_value(c1.body["options"].clone()).unwrap();
    assert!(o1.iter().any(|o| o == "upscaler=relayvsr"));
    assert!(!o1.iter().any(|o| o.starts_with("latent-upscaler=")));

    // 2. Viggle Remake 开启时抑制 latent-upscaler
    proj.pipeline.upscaler = "none".into();
    proj.shots[0].mode = "v2v".into();
    proj.shots[0].remake_enabled = true;
    proj.shots[0].remake_mode = "edit".into();
    let c2 = compile_shot_video_request(
        &paths,
        &proj,
        0,
        &inv,
        "int8",
        None,
        Some("L:/src.mp4"),
    )
    .unwrap();
    let o2: Vec<String> = serde_json::from_value(c2.body["options"].clone()).unwrap();
    assert!(!o2.iter().any(|o| o.starts_with("latent-upscaler=")));

    // 3. Mask + Facefix 开启时抑制 latent-upscaler
    std::fs::create_dir_all(paths.projects_dir.join("p_ff")).unwrap();
    let mask = paths.projects_dir.join("p_ff/mask.png");
    std::fs::write(&mask, b"fake").unwrap();
    proj.shots[0].remake_enabled = false;
    proj.shots[0].mask_rel_path = Some("projects/p_ff/mask.png".into());
    proj.shots[0].facefix = true;
    let c3 = compile_shot_video_request(
        &paths,
        &proj,
        0,
        &inv,
        "int8",
        None,
        Some("L:/src.mp4"),
    )
    .unwrap();
    let o3: Vec<String> = serde_json::from_value(c3.body["options"].clone()).unwrap();
    assert!(o3.iter().any(|o| o == "facefix=on"));
    assert!(!o3.iter().any(|o| o.starts_with("latent-upscaler=")));
    let _ = std::fs::remove_file(&mask);
}

#[test]
fn test_dub_mode_and_extend_audio_guards() {
    let paths = mock_paths();
    let mut inv = mock_inventory("minimax_h3_ref2va_pruned_int8_convrot.safetensors");
    inv.has_relayvsr = true;

    // 1. dubMode + remakeEnabled 互斥报错
    let mut proj = build_default_project(Some("Dub".into()), Some("blank"), Some("16:9"));
    proj.shots[0].mode = "v2v".into();
    proj.shots[0].dub_mode = true;
    proj.shots[0].remake_enabled = true;
    assert!(compile_shot_video_request(
        &paths,
        &proj,
        0,
        &inv,
        "int8",
        None,
        Some("L:/src.mp4")
    )
    .is_err());

    // 2. dubMode 强制 audio=generate，并抑制 upscaler / latent-upscaler / mask / dwd-adapter
    std::fs::create_dir_all(paths.projects_dir.join("p_dub")).unwrap();
    let mask = paths.projects_dir.join("p_dub/mask.png");
    std::fs::write(&mask, b"fake").unwrap();
    proj.shots[0].remake_enabled = false;
    proj.shots[0].audio_override = true;
    proj.shots[0].audio_mode = "mute".into();
    proj.shots[0].mask_rel_path = Some("projects/p_dub/mask.png".into());
    proj.shots[0].facefix = true;
    proj.pipeline.upscaler = "relayvsr".into();
    proj.pipeline.latent_upscaler = "h3_3d".into();
    proj.pipeline.use_turbo_lora = true;
    proj.pipeline.turbo_engine = "pih3_4step".into();
    let error=compile_shot_video_request(&paths,&proj,0,&inv,"int8",None,Some("L:/src.mp4"));
    assert!(error.err().unwrap().to_string().contains("人脸精修"));
    proj.shots[0].facefix = false;
    let c_dub = compile_shot_video_request(
        &paths,
        &proj,
        0,
        &inv,
        "int8",
        None,
        Some("L:/src.mp4"),
    )
    .unwrap();
    assert_eq!(c_dub.body["audio"], json!("generate"));
    let o_dub: Vec<String> = serde_json::from_value(c_dub.body["options"].clone()).unwrap();
    assert!(o_dub.iter().any(|o| o == "dub=L:/src.mp4"));
    assert!(!o_dub.iter().any(|o| o.starts_with("upscaler=")));
    assert!(!o_dub.iter().any(|o| o.starts_with("latent-upscaler=")));
    assert!(!o_dub.iter().any(|o| o.starts_with("mask=")));
    assert!(!o_dub.iter().any(|o| o.starts_with("canvas=")));
    assert!(!o_dub.iter().any(|o| o == "facefix=on"));
    assert!(!o_dub.iter().any(|o| o.starts_with("dwd-adapter=")));
    let _ = std::fs::remove_file(&mask);

    // 3. extend + audio=source (forced) 自动转为 audio=generate，且重叠帧自动对齐到 5+17k 网格并附加 :tail:no-audio
    assert_eq!(snap_extend_overlap_frames(5, 124), 5);
    assert_eq!(snap_extend_overlap_frames(12, 124), 5);
    assert_eq!(snap_extend_overlap_frames(21, 124), 22);
    assert_eq!(snap_extend_overlap_frames(22, 124), 22);
    assert_eq!(snap_extend_overlap_frames(38, 124), 39);
    assert_eq!(snap_extend_overlap_frames(55, 124), 56);
    assert_eq!(snap_extend_overlap_frames(56, 39), 22);

    let mut proj2 = build_default_project(Some("Ext".into()), Some("comic_r2v"), Some("16:9"));
    proj2.shots[1].mode = "v2v".into();
    proj2.shots[1].prompt = "Continue walking".into();
    proj2.shots[1].continuity_from_prev = true;
    proj2.shots[1].continuity_overlap = 21; // 兼容旧工程默认值 21 -> 自动对齐 22
    proj2.shots[1].audio_override = true;
    proj2.shots[1].audio_mode = "source".into();
    let c_ext = compile_shot_video_request(
        &paths,
        &proj2,
        1,
        &inv,
        "int8",
        Some("L:/prev.mp4"),
        Some("L:/src.mp4"),
    )
    .unwrap();
    assert_eq!(c_ext.body["audio"], json!("generate"));
    let o_ext: Vec<String> = serde_json::from_value(c_ext.body["options"].clone()).unwrap();
    assert!(
        o_ext.iter().any(|o| o == "extend=L:/prev.mp4:22:tail:no-audio"),
        "unexpected extend options: {o_ext:?}"
    );
}

#[test]
fn test_per_shot_seed_priority_and_global_plus_shot_mentions() {
    let paths = mock_paths();
    let inv = mock_inventory("minimax_h3_ref2va_pruned_int8_convrot.safetensors");
    std::fs::create_dir_all(paths.projects_dir.join("p_glob/assets")).unwrap();
    let mut created_files = Vec::new();
    let mut shared_imgs = Vec::new();
    for idx in 0..12usize {
        let rel = format!("projects/p_glob/assets/img_{idx}.png");
        let abs = paths.root_dir.join(&rel);
        std::fs::write(&abs, b"fake").unwrap();
        created_files.push(abs);
        shared_imgs.push(DirectorAsset {
            id: format!("g_{idx}"),
            kind: "image".into(),
            slot_index: idx,
            alias: format!("图{}", idx + 1),
            rel_path: rel,
            original_name: None,
            thumb_rel_path: None,
        });
    }

    let mut proj = build_default_project(Some("GlobalMentions".into()), Some("blank"), Some("16:9"));
    proj.shared.common_enabled = true;
    // 全局引用 Picture 2、Picture 5；分镜引用 Picture 5（重复）与 Picture 10；其余 9 张未引用不应传入
    proj.shared.common_prompt = "保持 <Picture 2> 与 <Picture 5> 统一电影光影".into();
    proj.shared.images = shared_imgs;
    proj.shots[0].mode = "r2v".into();
    proj.shots[0].prompt = "<Picture 5> 走向 <Picture 10>".into();
    proj.pipeline.auto_random_seed = false;
    proj.pipeline.seed = 1001;
    proj.shots[0].seed = Some(7777);

    let c1 = compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    // 1. 本镜独立种子优先于工程全局种子
    assert_eq!(c1.seed, 7777);
    assert_eq!(c1.body["seed"], json!(7777));
    // 2. 仅传入全局+本镜引用的 3 张资产并紧凑重排为 <Picture 1..3>
    assert_eq!(
        c1.ref_image_rels,
        vec![
            "projects/p_glob/assets/img_1.png",
            "projects/p_glob/assets/img_4.png",
            "projects/p_glob/assets/img_9.png",
        ]
    );
    assert_eq!(
        c1.effective_prompt,
        "保持 <Picture 1> 与 <Picture 2> 统一电影光影\n<Picture 2> 走向 <Picture 3>"
    );

    // 3. 停用全局前缀时，仅分镜自身引用的 Picture 5 与 Picture 10 生效
    proj.shared.common_enabled = false;
    proj.shots[0].seed = None; // 留空则回落工程全局种子 1001
    let c2 = compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    assert_eq!(c2.seed, 1001);
    assert_eq!(
        c2.ref_image_rels,
        vec![
            "projects/p_glob/assets/img_4.png",
            "projects/p_glob/assets/img_9.png",
        ]
    );
    assert_eq!(c2.effective_prompt, "<Picture 1> 走向 <Picture 2>");

    // 4. 全局 + 分镜合计引用超过 9 张时严格截断在模型上限 9 张，且超限悬空标签被自动清理
    proj.shared.common_enabled = true;
    proj.shared.common_prompt = "<Picture 1> <Picture 2> <Picture 3> <Picture 4> <Picture 5>".into();
    proj.shots[0].prompt =
        "<Picture 6> <Picture 7> <Picture 8> <Picture 9> <Picture 10> <Picture 11>".into();
    let c3 = compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    assert_eq!(c3.ref_image_rels.len(), 9);
    assert!(!c3.effective_prompt.contains("<Picture 10>"));
    assert!(!c3.effective_prompt.contains("<Picture 11>"));

    for f in created_files {
        let _ = std::fs::remove_file(f);
    }
}

#[test]
fn h3_mv_binds_the_picture_once_without_a_global_prefix_and_detects_deletion() {
    let paths = mock_paths();
    let inv = mock_inventory("minimax_h3_ref2va_pruned_int8_convrot.safetensors");
    let mut p = build_default_project(Some("MV".into()), Some("blank"), Some("16:9"));
    let rel = "projects/p_h3/lead.png";
    let file = paths.root_dir.join(rel);
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, b"test").unwrap();
    p.shared.images.push(DirectorAsset {
        id: "lead".into(), kind: "image".into(), slot_index: 0, alias: "MV 主体".into(),
        rel_path: rel.into(), original_name: None, thumb_rel_path: None,
    });
    p.shared.common_prompt = "Keep the subject in <Picture 1> consistent throughout this shot.".into();
    p.shots[0].mode = "r2v".into();
    p.shots[0].prompt = "subject_definitions:\n<Subject 1> from <Picture 1>\n\ndetailed_description:\n[Shot 1] <Subject 1> walks.".into();
    for enabled in [true, false] {
        p.shared.common_enabled = enabled;
        let c = compile_shot_video_request(&paths, &p, 0, &inv, "int8", None, None).unwrap();
        assert_eq!(c.effective_prompt, p.shots[0].prompt);
        assert_eq!(c.body["prompt"], c.effective_prompt);
        assert_eq!(c.ref_image_rels, [rel]);
        assert_eq!(c.body["images"].as_array().unwrap().len(), 1);
    }
    p.shared.images.clear();
    assert!(compile_shot_video_request(&paths, &p, 0, &inv, "int8", None, None).is_err());
    std::fs::remove_file(file).unwrap();
}

#[test]
fn h3_frame_instructions_do_not_bind_unrelated_assets_or_keep_stale_times() {
    let base = "integrated_multimodal_description: [Shot 1] Sunrise.";
    let first = align_h3(base, true, false, 5.0);
    assert!(first.contains("<Picture 1>"));
    assert_eq!(h3_body(&first), base);
    let last = align_h3(&first, false, true, 5.25);
    assert!(last.contains("5.25-second mark"));
    let both = align_h3(&last, true, true, 7.50);
    assert!(both.contains("Picture 2 (from Shot 1)") && both.contains("7.50-second mark"));
    assert!(!both.contains("5.25"));
    assert_eq!(align_h3(&both, false, false, 7.50), base);
    assert_eq!(align_h3("custom", true, true, 2.), "custom");
}

#[test]
fn test_v2v_source_video_offsets_video_mentions_and_enforces_cap() {
    let paths = mock_paths();
    let inv = mock_inventory("minimax_h3_ref2va_pruned_int8_convrot.safetensors");
    std::fs::create_dir_all(paths.projects_dir.join("p_v2v/assets")).unwrap();
    let mut created = Vec::new();
    let mut shared_vids = Vec::new();
    for idx in 0..3usize {
        let rel = format!("projects/p_v2v/assets/vid_{idx}.mp4");
        let abs = paths.root_dir.join(&rel);
        std::fs::write(&abs, b"fake").unwrap();
        created.push(abs);
        shared_vids.push(DirectorAsset {
            id: format!("v_{idx}"),
            kind: "video".into(),
            slot_index: idx,
            alias: format!("参考视频{}", idx + 1),
            rel_path: rel,
            original_name: None,
            thumb_rel_path: None,
        });
    }

    let mut proj = build_default_project(Some("V2VOffset".into()), Some("blank"), Some("16:9"));
    proj.shared.videos = shared_vids;
    proj.shots[0].mode = "v2v".into();
    proj.shots[0].prompt = "参考 <Video 1> 动作与 <Video 2> 运镜，忽略 <Video 3>".into();

    let compiled = compile_shot_video_request(
        &paths,
        &proj,
        0,
        &inv,
        "int8",
        None,
        Some("L:/timeline_src.mp4"),
    )
    .unwrap();

    // videos[0] 是源视频，videos[1..=2] 是前 2 个参考视频，总数严格 <= 3
    let vids: Vec<String> = serde_json::from_value(compiled.body["videos"].clone()).unwrap();
    assert_eq!(vids.len(), 3);
    assert_eq!(vids[0], "L:/timeline_src.mp4");
    assert!(vids[1].ends_with("vid_0.mp4"));
    assert!(vids[2].ends_with("vid_1.mp4"));
    // 提示词内 <Video 1> -> <Video 2>，<Video 2> -> <Video 3>，超限的 <Video 3> 被剔除
    assert!(compiled.effective_prompt.contains("<Video 2>"));
    assert!(compiled.effective_prompt.contains("<Video 3>"));
    assert!(!compiled.effective_prompt.contains("<Video 1>"));
    assert!(!compiled.effective_prompt.contains("<Video 4>"));

    for f in created {
        let _ = std::fs::remove_file(f);
    }
}

#[test]
fn test_manual_windowing_snapping_suppression_and_style_lora_cfg_fallback() {
    let paths = mock_paths();
    let inv = mock_inventory("minimax_h3_ref2va_pruned_int8_convrot.safetensors");
    let mut proj = build_default_project(Some("ManualWin".into()), Some("blank"), Some("16:9"));
    proj.shots[0].prompt = "Long scenic dolly shot".into();
    proj.shots[0].duration_sec = 20.0; // 481 frames
    proj.pipeline.preset = "standard".into();
    proj.pipeline.use_turbo_lora = false;
    proj.pipeline.cfg = 5.0;
    proj.pipeline.window_frames = 120; // 非 17k+5 -> 应自动对齐为 107
    proj.pipeline.window_overlap = 20; // 非 17k+5 -> 应自动对齐为 22
    // 挂载风格 LoRA（非 Turbo）：滑窗强制 CFG=1 时仍必须自动补装 Turbo LoRA
    proj.shots[0].loras.push(crate::project::types::DirectorShotLora {
        name: "cinematic_style.safetensors".into(),
        strength: 0.7,
        mode: "fold".into(),
        active: true,
    });

    let c1 = compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    let o1: Vec<String> = serde_json::from_value(c1.body["options"].clone()).unwrap();
    assert!(o1.iter().any(|o| o == "window-frames=107"), "opts: {o1:?}");
    assert!(o1.iter().any(|o| o == "window-overlap=22"), "opts: {o1:?}");
    assert!(
        o1.iter().any(|o| o.contains("pika_h3_flex_ref2va")),
        "style LoRA must not suppress CFG-1 turbo LoRA fallback: {o1:?}"
    );
    assert!(o1.iter().any(|o| o.contains("cinematic_style.safetensors")));

    // 短镜（frames <= window_frames）不应触发滑窗
    proj.shots[0].duration_sec = 3.0; // 73 frames <= 120
    let c_short = compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    let o_short: Vec<String> = serde_json::from_value(c_short.body["options"].clone()).unwrap();
    assert!(!o_short.iter().any(|o| o.starts_with("window-frames=")));

    // dub_mode 开启时即使配置了手动滑窗，也必须抑制 window-frames；且无源视频时必须明确报错
    proj.shots[0].duration_sec = 20.0;
    proj.shots[0].dub_mode = true;
    assert!(compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).is_err());
    let c_dub = compile_shot_video_request(
        &paths,
        &proj,
        0,
        &inv,
        "int8",
        None,
        Some("L:/src.mp4"),
    )
    .unwrap();
    let o_dub: Vec<String> = serde_json::from_value(c_dub.body["options"].clone()).unwrap();
    assert!(!o_dub.iter().any(|o| o.starts_with("window-frames=")));

    // Viggle Remake 开启时忽略分镜风格 LoRA，保持 lora=none
    proj.shots[0].dub_mode = false;
    proj.shots[0].mode = "v2v".into();
    proj.shots[0].remake_enabled = true;
    proj.shots[0].remake_mode = "edit".into();
    let c_remake = compile_shot_video_request(
        &paths,
        &proj,
        0,
        &inv,
        "int8",
        None,
        Some("L:/src.mp4"),
    )
    .unwrap();
    let o_remake: Vec<String> = serde_json::from_value(c_remake.body["options"].clone()).unwrap();
    assert!(o_remake.iter().any(|o| o == "lora=none"));
    assert!(!o_remake.iter().any(|o| o.contains("cinematic_style")));
    assert!(!o_remake.iter().any(|o| o.starts_with("window-frames=")));
}

#[test]
fn test_custom_steps_preserved_for_anyflow2_and_missing_mask_canvas_or_latent_errors() {
    let paths = mock_paths();
    let mut inv = mock_inventory("minimax_h3_ref2va_pruned_int8_convrot.safetensors");
    let mut proj = build_default_project(Some("CustomAnyflow".into()), Some("blank"), Some("16:9"));
    proj.shots[0].prompt = "Golden hour ocean waves".into();
    proj.pipeline.preset = "custom".into();
    proj.pipeline.use_turbo_lora = true;
    proj.pipeline.turbo_engine = "anyflow2".into();
    proj.pipeline.steps = 8;
    proj.pipeline.sampler = "euler".into();

    let c = compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    assert_eq!(c.body["steps"], json!(8));

    // seed == 0 必须保留而非替换成随机种子
    proj.shots[0].seed = Some(0);
    let c_seed0 = compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).unwrap();
    assert_eq!(c_seed0.seed, 0);
    assert_eq!(c_seed0.body["seed"], json!(0));

    // 开启蒙版但缺少底图时必须返回清晰错误
    proj.shots[0].mask_rel_path = Some("projects/p/mask.png".into());
    assert!(compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).is_err());

    // 开启潜空间 3D 放大但权重未安装时必须返回清晰错误
    proj.shots[0].mask_rel_path = None;
    proj.pipeline.latent_upscaler = "h3_3d".into();
    inv.default_latent_upscaler_3d = None;
    assert!(compile_shot_video_request(&paths, &proj, 0, &inv, "int8", None, None).is_err());
}
