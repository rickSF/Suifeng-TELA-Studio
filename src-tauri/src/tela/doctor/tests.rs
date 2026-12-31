
use super::*;

fn empty_inv() -> ModelInventory {
    ModelInventory {
        diffusion_models: vec![],
        text_encoders: vec![],
        vaes: vec![],
        loras: vec![],
        upscalers: vec![],
        model_patches: vec![],
        refmods: vec![],
        has_ref2va: false,
        has_fl2va: false,
        has_h3_image: false,
        has_ideogram: false,
        has_viggle_remake: false,
        has_viggle_remake_swap: false,
        has_viggle_remake_edit: false,
        has_fasth3: false,
        has_controlnet: false,
        has_pih3: false,
        has_pih3_4step: false,
        has_pih3_2step: false,
        has_anyflow2: false,
        has_codecopsd: false,
        has_latent_upscaler_3d: false,
        has_taomate_refvsr: false,
        has_video_vae_fp16: false,
        has_text_encoder: false,
        has_video_vae: false,
        has_audio_vae: false,
        has_image_vae: false,
        has_preview_tae: false,
        has_relayvsr: false,
        has_relayvsr_x4: false,
        has_seedvr2: false,
        has_seedvr2_3b: false,
        has_seedvr2_7b: false,
        default_ref2va: None,
        default_fl2va: None,
        default_fasth3: None,
        default_viggle_swap: None,
        default_viggle_edit: None,
        default_controlnet: None,
        default_h3_image: None,
        default_ideogram: None,
        default_ref2va_turbo: None,
        default_fl2va_turbo: None,
        default_anyflow2_ref2va: None,
        default_anyflow2_t2va: None,
        default_pih3_4step: None,
        default_pih3_2step: None,
        default_codecopsd: None,
        default_latent_upscaler_3d: None,
        default_taomate_adapter: None,
        default_taomate_upsampler: None,
        video_ready: false,
        missing_for_video: vec![],
    }
}

#[test]
fn test_validate_upscaler_ready_rejects_missing_seedvr2_and_accepts_relayvsr() {
    let mut inv = empty_inv();
    inv.upscalers = vec!["relayvsr_x2_lightx2v_int8_convrot.safetensors".into()];
    inv.vaes = vec!["relayvsr_flash_vae_x2_fp32.safetensors".into()];
    inv.has_relayvsr = true;
    inv.has_seedvr2 = false;

    assert_eq!(validate_upscaler_ready(&inv, "relayvsr").unwrap(), "relayvsr");
    assert_eq!(validate_upscaler_ready(&inv, "").unwrap(), "relayvsr");
    let err = validate_upscaler_ready(&inv, "seedvr2").unwrap_err().to_string();
    assert!(err.contains("SeedVR2"));
    assert!(err.contains("RelayVSR 2x"));

    // TaoMate-RefVSR requires adapter + upsampler + video model
    assert!(validate_upscaler_ready(&inv, "taomate_refvsr").is_err());
    inv.has_taomate_refvsr = true;
    assert_eq!(
        validate_upscaler_ready(&inv, "taomate_refvsr").unwrap(),
        "taomate_refvsr"
    );
}

#[test]
fn test_validate_upscaler_ready_rejects_fp8_seedvr2() {
    let mut inv = empty_inv();
    inv.upscalers = vec!["seedvr2_ema_3b_fp8_e4m3fn.safetensors".into()];
    inv.vaes = vec!["seedvr2_ema_vae_fp16.safetensors".into()];
    inv.has_seedvr2 = true; // even if flag were true, matching dit rejects fp8
    let err = validate_upscaler_ready(&inv, "seedvr2").unwrap_err().to_string();
    assert!(err.contains("SeedVR2"));
}

#[test]
fn test_pick_best_image_model_prefers_dedicated_then_ref2va() {
    let mut inv = empty_inv();
    inv.default_ref2va = Some("minimax_h3_ref2va_pruned_int8_convrot.safetensors".into());
    assert_eq!(
        pick_best_image_model(&inv, true).as_deref(),
        Some("minimax_h3_ref2va_pruned_int8_convrot.safetensors")
    );

    inv.diffusion_models
        .push("minimax_h3_image_pruned_int8_convrot.safetensors".into());
    assert_eq!(
        pick_best_image_model(&inv, false).as_deref(),
        Some("minimax_h3_image_pruned_int8_convrot.safetensors")
    );

    inv.diffusion_models
        .push("ideogram_4.6_int8_convrot.safetensors".into());
    assert_eq!(
        pick_best_image_model(&inv, true).as_deref(),
        Some("ideogram_4.6_int8_convrot.safetensors")
    );
}

#[test]
fn test_compute_recommendation_allows_same_cuda_major_minor_compat() {
    // CUDA 13.3 宿主机驱动 + CUDA 13.4 运行时，kernel_image_ok = true 时不应误报驱动偏低
    let rec = compute_recommendation(
        "RTX 4090",
        89,
        true,
        true,
        "",
        13030,
        13040,
        24109,
        49152,
        true,
    );
    assert!(rec.warnings.is_empty(), "unexpected warnings: {:?}", rec.warnings);

    // 跨大版本（CUDA 12.x 驱动运行 CUDA 13.4）必须给出警告
    let old_major = compute_recommendation(
        "RTX 4090",
        89,
        true,
        true,
        "",
        12080,
        13040,
        24109,
        49152,
        true,
    );
    assert!(old_major.warnings.iter().any(|w| w.contains("驱动版本偏低")));

    // 同大版本但内核校验未通过时仍应警告
    let bad_kernel = compute_recommendation(
        "RTX 4090",
        89,
        true,
        false,
        "ptx mismatch",
        13030,
        13040,
        24109,
        49152,
        true,
    );
    assert!(bad_kernel.warnings.iter().any(|w| w.contains("驱动版本偏低")));
}

#[test]
fn test_pick_best_for_quant_respects_profile_and_avoids_ascii_bias() {
    use super::inventory::pick_best_for_quant;

    // 模拟按字典序排列的模型列表：'-' (45) < '_' (95)，因此 int4/nvfp4 排在 int8 之前
    let models = vec![
        "minimax-h3-ref2va-int4.safetensors".to_string(),
        "minimax-h3-ref2va-nvfp4.safetensors".to_string(),
        "minimax_h3_ref2va_pruned_int8_convrot.safetensors".to_string(),
    ];
    let kws = ["ref2va", "minimax_h3_ref2va", "minimax-h3-ref2va"];

    assert_eq!(
        pick_best_for_quant(&models, &kws, "int8").as_deref(),
        Some("minimax_h3_ref2va_pruned_int8_convrot.safetensors")
    );
    assert_eq!(
        pick_best_for_quant(&models, &kws, "auto").as_deref(),
        Some("minimax_h3_ref2va_pruned_int8_convrot.safetensors")
    );
    assert_eq!(
        pick_best_for_quant(&models, &kws, "w4a8").as_deref(),
        Some("minimax-h3-ref2va-int4.safetensors")
    );
    assert_eq!(
        pick_best_for_quant(&models, &kws, "nvfp4").as_deref(),
        Some("minimax-h3-ref2va-nvfp4.safetensors")
    );

    // 非 Blackwell 模式下，即使只有 nvfp4 + int8 也绝不能误选 nvfp4
    let nvfp4_and_int8 = vec![
        "minimax-h3-ref2va-nvfp4.safetensors".to_string(),
        "minimax_h3_ref2va_pruned_int8_convrot.safetensors".to_string(),
    ];
    assert_eq!(
        pick_best_for_quant(&nvfp4_and_int8, &kws, "auto").as_deref(),
        Some("minimax_h3_ref2va_pruned_int8_convrot.safetensors")
    );
    assert_eq!(
        pick_best_for_quant(&nvfp4_and_int8, &kws, "w4a8").as_deref(),
        Some("minimax_h3_ref2va_pruned_int8_convrot.safetensors")
    );
}

#[test]
fn test_scan_model_inventory_seedvr2_subdir_symlinks_0byte_and_fasth3_ready() {
    let tmp = std::env::temp_dir().join(format!(
        "tela_inv_test_{}",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    ));
    let models_dir = tmp.join("models");
    let comfy_dir = tmp.join("comfy_models");
    std::fs::create_dir_all(models_dir.join("diffusion_models/sub")).unwrap();
    std::fs::create_dir_all(models_dir.join("text_encoders")).unwrap();
    std::fs::create_dir_all(models_dir.join("vae")).unwrap();
    std::fs::create_dir_all(comfy_dir.join("SEEDVR2")).unwrap();

    // 仅安装 FastH3 + 编码器/VAE（无 Ref2VA/FL2VA），应视为 video_ready
    std::fs::write(
        models_dir.join("diffusion_models/sub/fasth3_omniref_8step_pruned_int8_convrot.safetensors"),
        vec![1u8; 64],
    )
    .unwrap();
    // 0 字节损坏权重应被忽略
    std::fs::write(
        models_dir.join("diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors"),
        b"",
    )
    .unwrap();
    std::fs::write(
        models_dir.join("text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors"),
        vec![1u8; 64],
    )
    .unwrap();
    std::fs::write(
        models_dir.join("vae/minimax_h3_video_vae_int8_convrot.safetensors"),
        vec![1u8; 64],
    )
    .unwrap();
    std::fs::write(
        models_dir.join("vae/minimax_h3_audio_vae_fp32.safetensors"),
        vec![1u8; 64],
    )
    .unwrap();
    // ComfyUI SEEDVR2 目录中的 SeedVR2 3B + EMA VAE
    std::fs::write(
        comfy_dir.join("SEEDVR2/seedvr2_3b_int8_convrot.safetensors"),
        vec![1u8; 64],
    )
    .unwrap();
    std::fs::write(
        models_dir.join("vae/seedvr2_ema_vae_fp16.safetensors"),
        vec![1u8; 64],
    )
    .unwrap();

    let paths = AppPaths {
        portable: true,
        root_dir: tmp.clone(),
        models_dir,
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
    let cfg = AppConfig {
        comfyui_models_dir: Some(comfy_dir.to_string_lossy().to_string()),
        ..AppConfig::default()
    };

    let inv = scan_model_inventory(&paths, &cfg);
    assert!(!inv.has_ref2va, "0-byte ref2va must be rejected");
    assert!(inv.has_fasth3);
    assert!(inv.video_ready, "FastH3 + encoders/VAEs should satisfy video_ready");
    assert!(inv.has_seedvr2_3b, "SEEDVR2/ subdir in ComfyUI should be detected");
    assert_eq!(validate_upscaler_ready(&inv, "seedvr2").unwrap(), "seedvr2");

    // 显式指定未安装的图像模型应返回明确错误而非静默回落
    assert!(resolve_image_model_strict(&inv, Some("ideogram"), false).is_err());
    assert!(resolve_image_model_strict(&inv, Some("h3_image"), false).is_err());

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn explicit_image_weight_precedes_family_default() {
    let mut inv = empty_inv();
    inv.default_ideogram = Some("ideogram_4.6_int8.safetensors".into());
    let selected = "ideogram_4.6_other.safetensors";
    inv.diffusion_models.push(selected.to_owned());
    assert_eq!(resolve_image_model_strict(&inv, Some(selected), false).unwrap(), selected);
    assert_eq!(resolve_image_model(&inv, Some(selected), false).as_deref(), Some(selected));
}
