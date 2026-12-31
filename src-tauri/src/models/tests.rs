use super::downloader::build_candidate_urls;
use super::*;
use crate::paths::{AppConfig, AppPaths};
use std::collections::HashSet;

#[test]
fn test_model_packs_catalog_integrity() {
    let tmp = std::env::temp_dir().join("tela_studio_catalog_test");
    let _ = std::fs::create_dir_all(&tmp);
    let paths = AppPaths {
        portable: false,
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
        tela_bin: tmp.join("tela.exe"),
        ffmpeg_bin: tmp.join("ffmpeg.exe"),
        ffprobe_bin: tmp.join("ffprobe.exe"),
    };
    let cfg = AppConfig::default();
    let packs = build_model_packs(&paths, &cfg, "video_core_int8");

    assert!(packs.len() >= 18, "expected full TELA catalog, got {}", packs.len());

    let allowed_cats: HashSet<&str> = ["core", "image", "turbo", "upscale", "editing"]
        .into_iter()
        .collect();
    let mut pack_ids = HashSet::new();

    for p in &packs {
        assert!(pack_ids.insert(p.id.clone()), "duplicate pack id: {}", p.id);
        assert!(allowed_cats.contains(p.category.as_str()), "unexpected category: {}", p.category);
        assert!(!p.files.is_empty(), "empty pack: {}", p.id);
        assert!(p.total_bytes > 0, "zero total bytes: {}", p.id);

        let mut file_ids = HashSet::new();
        for f in &p.files {
            assert!(file_ids.insert(f.id.clone()), "duplicate file id {} in {}", f.id, p.id);
            assert!(!f.dest_rel.starts_with('/') && !f.dest_rel.contains(".."));
            assert!(f.dest_rel.ends_with(".safetensors"));
            assert!(f.bytes > 0);
            assert!(!f.hf_repo.is_empty() && !f.hf_path.is_empty());
            assert_ne!(f.hf_repo, "sfumato-ai/RelayVSR", "broken legacy repo must stay removed");
            if let Some(sha) = &f.sha256 {
                assert_eq!(sha.len(), 64, "invalid sha256 length for {}", f.id);
            }
            let urls = build_candidate_urls(f, "modelscope");
            assert!(!urls.is_empty());
        }
    }

    // Verify all key newly added ecosystems exist
    for expected_id in [
        "video_core_int4",
        "video_core_int8",
        "video_fl2va_int8",
        "video_fl2va_int4",
        "video_fasth3_omni",
        "video_core_nvfp4",
        "image_ideogram_int8",
        "image_h3_16mp_int8",
        "image_h3_16mp_int4",
        "image_workshop_ostris",
        "turbo_loras",
        "turbo_anyflow2",
        "turbo_pih3_dwd",
        "turbo_codecopsd",
        "upscale_relayvsr",
        "upscale_relayvsr_x4",
        "upscale_seedvr2_3b",
        "upscale_seedvr2_7b",
        "upscale_latent_2k",
        "edit_viggle_remake_int8",
        "edit_viggle_remake_int4",
        "edit_controlnet_union",
        "edit_video_vae_fp16",
    ] {
        assert!(pack_ids.contains(expected_id), "missing expected pack {expected_id}");
    }
    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn test_compute_models_storage_counts_files_and_symlinks() {
    let tmp = std::env::temp_dir().join(format!(
        "tela_storage_test_{}",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    ));
    let models_dir = tmp.join("models");
    let target_dir = tmp.join("dedup_pool");
    std::fs::create_dir_all(models_dir.join("vae")).unwrap();
    std::fs::create_dir_all(&target_dir).unwrap();

    let real_a = models_dir.join("vae").join("a.safetensors");
    std::fs::write(&real_a, vec![0u8; 4096]).unwrap();

    let pooled = target_dir.join("pooled_blob");
    std::fs::write(&pooled, vec![1u8; 8192]).unwrap();

    let mut expected_bytes = 4096u64;
    let mut expected_count = 1usize;

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&pooled, models_dir.join("vae").join("b.safetensors"))
            .unwrap();
        expected_bytes += 8192;
        expected_count += 1;
    }
    #[cfg(windows)]
    {
        if std::os::windows::fs::symlink_file(
            &pooled,
            models_dir.join("vae").join("b.safetensors"),
        )
        .is_ok()
        {
            expected_bytes += 8192;
            expected_count += 1;
        }
    }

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
    let summary = compute_models_storage(&paths, &AppConfig::default());
    assert_eq!(summary.local_bytes, expected_bytes);
    assert_eq!(summary.local_file_count, expected_count);
    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn test_downloader_content_range_and_length_validation() {
    use super::downloader::{
        is_unexpected_text_content_type, parse_content_range, validate_downloaded_length,
    };

    assert_eq!(
        parse_content_range("bytes 1024-2047/4096"),
        Some((1024, Some(4096)))
    );
    assert_eq!(parse_content_range("bytes 0-99/*"), Some((0, None)));
    assert_eq!(parse_content_range("bytes 500-100/1000"), None);
    assert_eq!(parse_content_range("bytes 0-100/100"), None);
    assert_eq!(parse_content_range("items 0-10/100"), None);

    // 截断流无论是否有 SHA256 都必须拒绝（不可静默当成完整文件落盘）
    assert!(validate_downloaded_length(2_000_000, 9_588_217_306, false, Some(9_588_217_306)).is_err());
    assert!(validate_downloaded_length(2_000_000, 9_588_217_306, false, None).is_err());
    assert!(validate_downloaded_length(500, 10_000, true, Some(10_000)).is_err());
    assert!(validate_downloaded_length(256, 256, false, Some(256)).is_err());
    // 远端异常返回 4KB 错误页（即使 Content-Length 匹配 4KB）且无 SHA256 时，远小于 catalog 体积必须拒收
    assert!(validate_downloaded_length(4096, 9_588_217_306, false, Some(4096)).is_err());
    // 正常完整下载通过
    assert!(validate_downloaded_length(9_588_217_306, 9_588_217_306, false, Some(9_588_217_306)).is_ok());
    assert!(validate_downloaded_length(10_000, 10_000, true, Some(10_000)).is_ok());

    assert!(is_unexpected_text_content_type(Some("text/html; charset=utf-8")));
    assert!(is_unexpected_text_content_type(Some("application/json")));
    assert!(!is_unexpected_text_content_type(Some("application/octet-stream")));
    assert!(!is_unexpected_text_content_type(None));
}

#[test]
fn test_downloader_pack_job_conflict_rules() {
    use super::downloader::has_pack_job_conflict;
    use std::collections::HashMap;

    // 1. 整包下载进行中时，同包整包或任意单文件都冲突；其他包不冲突
    let mut active: HashMap<String, ()> = HashMap::new();
    active.insert("edit_viggle_remake_int8".into(), ());
    assert!(has_pack_job_conflict(&active, "edit_viggle_remake_int8", None));
    assert!(has_pack_job_conflict(
        &active,
        "edit_viggle_remake_int8",
        Some("viggle_swap_int8")
    ));
    assert!(!has_pack_job_conflict(&active, "video_core_int8", None));

    // 2. 单文件下载进行中时，禁止同包整包及同一单文件，但允许同包其他单文件并行
    active.clear();
    active.insert("edit_viggle_remake_int8::viggle_swap_int8".into(), ());
    assert!(has_pack_job_conflict(&active, "edit_viggle_remake_int8", None));
    assert!(has_pack_job_conflict(
        &active,
        "edit_viggle_remake_int8",
        Some("viggle_swap_int8")
    ));
    assert!(!has_pack_job_conflict(
        &active,
        "edit_viggle_remake_int8",
        Some("viggle_edit_int8")
    ));
}

#[test]
fn test_storage_finds_nested_comfy_models_and_rejects_zero_byte_files() {
    use super::storage::find_installed_file;

    let tmp = std::env::temp_dir().join(format!(
        "tela_storage_nested_{}",
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    ));
    let models_dir = tmp.join("models");
    let comfy_dir = tmp.join("comfy");
    std::fs::create_dir_all(models_dir.join("diffusion_models")).unwrap();
    std::fs::create_dir_all(comfy_dir.join("diffusion_models/MiniMax-H3")).unwrap();
    std::fs::create_dir_all(comfy_dir.join("SEEDVR2/v2")).unwrap();

    // 本地 0 字节损坏文件不应被当作已安装，而应继续查找外部有效副本
    std::fs::write(
        models_dir.join("diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors"),
        b"",
    )
    .unwrap();
    let nested_ref = comfy_dir
        .join("diffusion_models/MiniMax-H3/minimax_h3_ref2va_pruned_int8_convrot.safetensors");
    std::fs::write(&nested_ref, vec![7u8; 2048]).unwrap();
    let nested_seedvr2 = comfy_dir.join("SEEDVR2/v2/seedvr2_3b_int8_convrot.safetensors");
    std::fs::write(&nested_seedvr2, vec![9u8; 2048]).unwrap();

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

    let found_ref = find_installed_file(
        &paths,
        &cfg,
        "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    );
    assert!(found_ref.is_some());
    assert!(found_ref.unwrap().1, "should resolve from external nested ComfyUI dir");

    let found_s2 = find_installed_file(&paths, &cfg, "upscale_models/seedvr2_3b_int8_convrot.safetensors");
    assert!(found_s2.is_some());
    assert!(found_s2.unwrap().1);

    // 确认可以删除本地 0 字节残片
    delete_local_model_file(
        &paths,
        "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    )
    .unwrap();

    let _ = std::fs::remove_dir_all(&tmp);
}
