//! TELA 0.6.1 searches fixed subdirectories for implicit weights. Use the
//! inventory's names, then resolve them back to real files for both launchers.
use crate::error::{AppError, AppResult};
use crate::paths::{resolve_model_file, AppConfig, AppPaths};
use crate::tela::doctor::ModelInventory;
use std::path::{Path, PathBuf};

pub(super) fn checkpoint(paths: &AppPaths, cfg: &AppConfig, name: &str) -> AppResult<String> {
    let filename = if name.to_ascii_lowercase().ends_with(".safetensors") {
        name.to_owned()
    } else {
        format!("{name}.safetensors")
    };
    resolve_model_file(paths, cfg, &["diffusion_models", "unet"], &filename)
        .map(|p| p.to_string_lossy().into_owned())
        .ok_or_else(|| {
            AppError::msg(format!(
                "找不到主模型「{name}」，请检查本地和 ComfyUI 模型目录"
            ))
        })
}

fn normalized(name: &str) -> String {
    Path::new(name)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
        .replace(['-', '_'], "")
}

const H3_INT8: &str = "qwen3vl32bminimaxh3int8convrot";
const H3_INT4: &str = "qwen3vl32bminimaxh3int4";
const H3_NVFP4: &str = "qwen3vl32bminimaxh3nvfp4awq";

fn select_name(names: &[String], roles: &[&str]) -> Option<String> {
    roles.iter().find_map(|role| {
        names
            .iter()
            .find(|n| n.to_ascii_lowercase().ends_with(".safetensors") && normalized(n) == *role)
            .cloned()
    })
}

// The app's quant profile controls DiT. Keep the engine's default INT8
// encoder whenever available, even on a low-memory DiT profile.
pub(crate) fn h3_encoder(names: &[String], qp: &str) -> Option<String> {
    if qp == "nvfp4" {
        select_name(
            names,
            &[
                H3_INT8,
                H3_NVFP4,
                "qwen3vl32bminimaxh3nvfp4",
                H3_INT4,
                "qwen3vl32bminimaxh3bf16",
            ],
        )
    } else {
        select_name(names, &[H3_INT8, H3_INT4, "qwen3vl32bminimaxh3bf16"])
    }
}

pub(crate) fn ideogram_encoder(names: &[String]) -> Option<String> {
    select_name(names, &["qwen3vl8bint8convrot"])
}

/// Keep intent explicit. In particular, never substitute the 8B model for
/// the 32B one or use an arbitrary file just because it contains "qwen".
pub(super) fn implicit_args(
    paths: &AppPaths,
    cfg: &AppConfig,
    inv: &ModelInventory,
    model: &str,
    fp16: bool,
    serve: bool,
) -> Vec<String> {
    let mut args = Vec::new();
    let mut add = |flag: &str, path: Option<PathBuf>| {
        if let Some(p) = path {
            args.extend([flag.to_owned(), p.to_string_lossy().into_owned()]);
        }
    };
    let lookup = |names: &[String], categories: &[&str], roles: &[&str]| {
        roles.iter().find_map(|role| {
            names
                .iter()
                .filter(|n| normalized(n) == *role)
                .find_map(|n| resolve_model_file(paths, cfg, categories, n))
        })
    };
    let text = |name: Option<String>| {
        name.and_then(|n| resolve_model_file(paths, cfg, &["text_encoders", "clip"], &n))
    };
    let vae = |roles: &[&str]| lookup(&inv.vaes, &["vae", "vae_approx"], roles);
    let family = normalized(model);
    if family.contains("ideogram") {
        add("--text-encoder", text(ideogram_encoder(&inv.text_encoders)));
        add("--vae", vae(&["flux2vae"]));
    } else if ["h3", "fl2va", "ref2va", "viggleremake"]
        .iter()
        .any(|key| family.contains(key))
    {
        add(
            "--text-encoder",
            text(h3_encoder(&inv.text_encoders, &cfg.quant_profile)),
        );
        add(
            "--image-vae",
            vae(&["minimaxh3imagevaefp16", "ostrish3imagevaefp16"]),
        );
        // --video-vae selects only the encoder; MiniMax uses a separate
        // decoder (including when an FP16 decoder is paired with INT8 input).
        let int8 = vae(&["minimaxh3videovaeint8convrot"]);
        let full = vae(&["minimaxh3videovaefp16"]);
        add("--video-vae", int8.clone().or_else(|| full.clone()));
        add(
            "--video-vae-decode",
            if fp16 { full.or(int8) } else { int8.or(full) },
        );
        add("--audio-vae", vae(&["minimaxh3audiovaefp32"]));
        if serve {
            add(
                "--preview",
                lookup(
                    &inv.vaes,
                    &["vae_approx", "vae"],
                    &["taeh3decoderint8", "taeh3"],
                ),
            );
        }
    }
    args
}

// Preserve explicit native overrides such as image-vae=off. CLI preview is
// disabled deliberately; a path is accepted on serve startup, not over HTTP.
pub(super) fn append_defaults(args: &mut Vec<String>, defaults: &[String]) {
    for pair in defaults.chunks_exact(2) {
        if !args.iter().any(|arg| arg.eq_ignore_ascii_case(&pair[0])) {
            args.extend_from_slice(pair);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::tests::make_test_paths;
    use crate::tela::doctor::scan_model_inventory;
    use std::fs;

    fn value<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
        args.windows(2)
            .find(|p| p[0] == flag)
            .map(|p| p[1].as_str())
    }

    #[test]
    fn encoders_require_a_known_family_and_use_supported_quantization() {
        let mut names = vec![
            "qwen3vl_8b_int8_convrot.safetensors".to_owned(),
            "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors".to_owned(),
            "qwen3vl_32b_minimax_h3_int8_convrot.safetensors.bak".to_owned(),
            "qwen3vl_32b_minimax_h3_unknown.safetensors".to_owned(),
        ];
        assert_eq!(ideogram_encoder(&names).as_ref(), Some(&names[0]));
        assert!(h3_encoder(&names, "auto").is_none());
        assert_eq!(h3_encoder(&names, "nvfp4").as_ref(), Some(&names[1]));
        names.push("Qwen3-VL_32B_MiniMax-H3_INT4.safetensors".into());
        assert_eq!(h3_encoder(&names, "auto").as_ref(), Some(&names[4]));
        names.push("qwen3vl_32b_minimax_h3_int8_convrot.safetensors".into());
        assert_eq!(h3_encoder(&names, "w4a8").as_ref(), Some(&names[5]));
    }

    #[test]
    fn nested_shared_paths_h3_ideogram_and_cli_overrides() {
        let paths = make_test_paths("implicit");
        let root = paths.root_dir.join("共享 ComfyUI");
        let cfg = AppConfig {
            comfyui_models_dir: Some(root.to_string_lossy().into_owned()),
            ..Default::default()
        };
        let write = |file: &str| {
            let path = root.join(file.replace('/', std::path::MAIN_SEPARATOR_STR));
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, b"x").unwrap();
            path.to_string_lossy().into_owned()
        };
        let h3 = "minimax_h3_hybrid_fl2va_ref2va_b25-49.safetensors";
        let ckpt = write(&format!("unet/视频/{h3}"));
        let small = write("clip/test/qwen3vl_8b_int8_convrot.safetensors");
        let flux = write("vae/绘图/flux2-vae.safetensors");
        let before = scan_model_inventory(&paths, &cfg);
        assert_eq!(checkpoint(&paths, &cfg, h3).unwrap(), ckpt);
        assert!(checkpoint(&paths, &cfg, &ckpt).is_err());
        assert!(checkpoint(&paths, &cfg, "../untrusted.safetensors").is_err());
        assert!(implicit_args(&paths, &cfg, &before, &ckpt, false, true).is_empty());
        let encoder = write("clip/分组/MiniMax/qwen3vl_32b_minimax_h3_int8_convrot.safetensors");
        let video = write("vae/视频/minimax_h3_video_vae_int8_convrot.safetensors");
        let fp16 = write("vae/视频/minimax_h3_video_vae_fp16.safetensors");
        let image = write("vae/图片/ostris_h3_image_vae_fp16.safetensors");
        let audio = write("vae/音频/minimax_h3_audio_vae_fp32.safetensors");
        let preview = write("vae_approx/预览/taeh3_decoder_int8.safetensors");
        let inv = scan_model_inventory(&paths, &cfg);
        let serve = implicit_args(&paths, &cfg, &inv, &ckpt, true, true);
        for (flag, expected) in [
            ("--text-encoder", encoder),
            ("--image-vae", image),
            ("--video-vae", video.clone()),
            ("--video-vae-decode", fp16),
            ("--audio-vae", audio),
            ("--preview", preview),
        ] {
            assert_eq!(value(&serve, flag), Some(expected.as_str()));
        }
        let cli = implicit_args(&paths, &cfg, &inv, &ckpt, false, false);
        assert_eq!(value(&cli, "--video-vae-decode"), Some(video.as_str()));
        assert!(!cli.iter().any(|arg| arg == "--preview"));
        let mut args = vec!["--image-vae".to_owned(), "off".to_owned()];
        append_defaults(&mut args, &cli);
        assert_eq!(args.len(), cli.len());
        assert_eq!(value(&args, "--image-vae"), Some("off"));
        let ideogram = implicit_args(
            &paths,
            &cfg,
            &inv,
            "ideogram_4.6_int8_convrot.safetensors",
            false,
            true,
        );
        assert_eq!(
            ideogram,
            vec!["--text-encoder".to_owned(), small, "--vae".to_owned(), flux]
        );
        assert!(implicit_args(&paths, &cfg, &inv, "relayvsr.safetensors", false, true).is_empty());
        fs::remove_dir_all(paths.root_dir).unwrap();
    }
}
