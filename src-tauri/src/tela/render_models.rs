// Resolve only at the transport boundary. The project, retry body, and history
// keep portable names, never host paths (including when switching to a cloud).
use crate::error::{AppError, AppResult};
use crate::paths::{model_roots, resolve_model_file, AppConfig, AppPaths};
use crate::tela::doctor::scan_model_inventory;
use serde_json::Value;

const CHECKPOINT: &[&str] = &["diffusion_models", "unet"];
const UPSCALER: &[&str] = &["upscale_models", "diffusion_models", "SEEDVR2", "unet"];
const VAE: &[&str] = &["vae", "vae_approx"];

struct Resolver<'a> {
    paths: &'a AppPaths,
    cfg: &'a AppConfig,
    needs_cli: bool,
}

impl Resolver<'_> {
    fn file(&mut self, dirs: &[&str], name: &str) -> AppResult<String> {
        let name = name.trim();
        let filename = if name.to_ascii_lowercase().ends_with(".safetensors") {
            name.to_owned()
        } else {
            format!("{name}.safetensors")
        };
        let path = resolve_model_file(self.paths, self.cfg, dirs, &filename).ok_or_else(|| {
            AppError::msg(format!(
                "找不到模型「{name}」，请在模型中心检查本地和 ComfyUI 模型目录"
            ))
        })?;
        // The local HTTP parser accepts only bare identifiers. Flat files
        // under either native root work with those names. A nested adapter
        // or VAE needs the CLI so the engine gets the exact selected file.
        if name.contains(['/', '\\'])
            || !model_roots(self.paths, self.cfg).iter().any(|root| {
                dirs.iter()
                    .any(|d| path.parent().is_some_and(|p| p == root.join(d)))
            })
        {
            self.needs_cli = true;
        }
        Ok(path.to_string_lossy().into_owned())
    }

    fn upscale(&mut self, name: &str, suffix: &str) -> AppResult<String> {
        let low = name.to_ascii_lowercase();
        let relay = low.starts_with("relayvsr");
        let seed = low.starts_with("seedvr2");
        let alias = matches!(
            low.as_str(),
            "relayvsr" | "relayvsr-x2" | "relayvsr-x4" | "seedvr2" | "seedvr2-3b" | "seedvr2-7b"
        );
        let x4 = low.contains("x4");
        let large = low.contains("7b");
        let inv = scan_model_inventory(self.paths, self.cfg);
        let model = if alias {
            inv.upscalers
                .iter()
                .chain(&inv.diffusion_models)
                .filter(|m| {
                    let m = m.to_ascii_lowercase();
                    !m.contains("vae")
                        && !m.contains("fp8")
                        && if relay {
                            m.contains("relayvsr") && !m.contains("flash") && m.contains("x4") == x4
                        } else {
                            m.contains("seedvr2") && m.contains(if large { "7b" } else { "3b" })
                        }
                })
                .min_by_key(|m| !m.to_ascii_lowercase().contains("int8"))
                .ok_or_else(|| AppError::msg(format!("找不到超分模型「{name}」")))?
                .as_str()
        } else {
            name
        };
        let mut spec = self.file(UPSCALER, model)?;
        // Split the portable modifiers before appending absolute Windows paths.
        // Never interpret the drive colon as an option separator.
        let mut explicit = false;
        for part in suffix.split(':').filter(|p| !p.is_empty()) {
            spec.push(':');
            if let Some(vae) = part.strip_prefix("vae=") {
                spec.push_str("vae=");
                spec.push_str(&self.file(VAE, vae)?);
                explicit = true;
            } else {
                spec.push_str(part);
            }
        }
        if !explicit && (relay || seed) {
            let vae = inv
                .vaes
                .iter()
                .find(|m| {
                    let m = m.to_ascii_lowercase();
                    if relay {
                        m.contains("relayvsr")
                            && (m.contains("flash") || m.contains("vae"))
                            && m.contains("x4") == x4
                    } else {
                        (m.contains("seedvr2") && m.contains("vae")) || m.starts_with("ema_vae")
                    }
                })
                .ok_or_else(|| AppError::msg(format!("找不到「{name}」配套的超分 VAE")))?;
            spec.push_str(":vae=");
            spec.push_str(&self.file(VAE, vae)?);
        }
        Ok(spec)
    }

    fn option(&mut self, key: &str, spec: &str) -> AppResult<Option<String>> {
        let dirs: &[&str] = match key {
            "lora" => &["loras"],
            "controlnet" => &["model_patches"],
            "refmod" => &["refmods"],
            "dwd-adapter" => &["loras", "diffusion_models", "unet"],
            "latent-upscaler" => &["latent_upscale_models", "upscale_models", "SEEDVR2"],
            "upscaler" => UPSCALER,
            _ => return Ok(None),
        };
        let spec = spec.trim();
        if matches!(spec, "none" | "off" | "") {
            return Ok(None);
        }
        let (name, suffix) = spec.split_at(spec.find(':').unwrap_or(spec.len()));
        let resolved = if key == "upscaler" {
            self.upscale(name, suffix)?
        } else {
            format!("{}{suffix}", self.file(dirs, name)?)
        };
        Ok(Some(resolved))
    }
}

pub(crate) fn resolve_render_models(
    paths: &AppPaths,
    cfg: &AppConfig,
    body: &mut Value,
) -> AppResult<()> {
    let mut lookup = Resolver {
        paths,
        cfg,
        needs_cli: false,
    };
    if let Some(Value::String(name)) = body.get_mut("model") {
        if !name.trim().is_empty() {
            *name = lookup.file(CHECKPOINT, name)?;
        }
    }
    resolve_options(&mut lookup, body)
}

// The supervisor starts serve with the resolved --checkpoint. Repeating that
// absolute path as HTTP "model" is rejected even with --allow-local-paths.
// None requests the direct CLI path before starting or submitting a job.
pub(crate) fn http_render_body(
    paths: &AppPaths,
    cfg: &AppConfig,
    body: &Value,
) -> AppResult<Option<Value>> {
    let mut payload = body.clone();
    if let Some(obj) = payload.as_object_mut() {
        obj.remove("model");
    }
    let mut lookup = Resolver {
        paths,
        cfg,
        needs_cli: false,
    };
    resolve_options(&mut lookup, &mut payload.clone())?;
    Ok((!lookup.needs_cli).then_some(payload))
}

fn resolve_options(lookup: &mut Resolver<'_>, body: &mut Value) -> AppResult<()> {
    if let Some(Value::String(spec)) = body.get_mut("upscaler") {
        if let Some(resolved) = lookup.option("upscaler", spec)? {
            *spec = resolved;
        }
    }
    if let Some(opts) = body.get_mut("options").and_then(Value::as_array_mut) {
        for opt in opts {
            if let Value::String(raw) = opt {
                if let Some((key, spec)) = raw.split_once('=') {
                    if let Some(resolved) = lookup.option(key, spec)? {
                        *raw = format!("{key}={resolved}");
                    }
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::tests::make_test_paths;
    use serde_json::json;
    use std::{fs, path::Path};

    fn weight(root: &Path, name: &str) -> String {
        let path = root.join(name.replace('/', std::path::MAIN_SEPARATOR_STR));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"fixture").unwrap();
        path.to_str().unwrap().to_owned()
    }

    #[test]
    fn resolve_director_and_quick_models_at_transport_only() {
        let paths = make_test_paths("render_names");
        let shared = paths.root_dir.join("中文 ComfyUI").join("models");
        let cfg = AppConfig {
            comfyui_models_dir: Some(shared.display().to_string()),
            ..Default::default()
        };
        let ckpt = weight(&shared, "unet/H3/minimax_h3_ref2va.safetensors");
        let lora = weight(&shared, "loras/自设/风格 A.safetensors");
        let patch = weight(&shared, "model_patches/H3/cn.safetensors");
        let card = weight(&shared, "refmods/角色/hero.safetensors");
        let latent = weight(&shared, "latent_upscale_models/3D/latent.safetensors");
        let dwd = weight(&shared, "diffusion_models/H3/dwd.safetensors");
        let original = json!({
            "model":"minimax_h3_ref2va.safetensors",
            "prompt":"lora=none",
            "options":["lora=none","lora=风格 A.safetensors:0.55:branch","controlnet=cn.safetensors:1.00:0.00:0.50",
                "refmod=hero:0.42","latent-upscaler=latent.safetensors:x2:denoise=0.5","dwd-adapter=dwd.safetensors",
                "canvas=E:/input file.png"]
        });
        assert!(http_render_body(&paths, &cfg, &original).unwrap().is_none());
        weight(&shared, "loras/flat.safetensors");
        let flat = json!({"model":"minimax_h3_ref2va.safetensors","options":["lora=flat.safetensors:0.40:fold"],"preview":"auto"});
        let http = http_render_body(&paths, &cfg, &flat).unwrap().unwrap();
        assert!(http.get("model").is_none());
        assert_eq!(http["options"], flat["options"]);
        assert_eq!(http["preview"], "auto");
        let mut payload = original.clone();
        resolve_render_models(&paths, &cfg, &mut payload).unwrap();
        assert_eq!(payload["model"], ckpt);
        assert_eq!(payload["prompt"], original["prompt"]);
        assert_eq!(
            payload["options"],
            json!([
                "lora=none",
                format!("lora={lora}:0.55:branch"),
                format!("controlnet={patch}:1.00:0.00:0.50"),
                format!("refmod={card}:0.42"),
                format!("latent-upscaler={latent}:x2:denoise=0.5"),
                format!("dwd-adapter={dwd}"),
                "canvas=E:/input file.png"
            ])
        );
        let args = crate::tela::cli::build_cli_render_args(
            &payload,
            &cfg,
            Path::new("out.mp4"),
            false,
            None,
            None,
            None,
        );
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--checkpoint" && w[1] == ckpt));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--refmod" && w[1] == format!("{card}:0.42")));
        assert!(args
            .windows(2)
            .any(|w| w[0] == "--lora" && w[1] == format!("{lora}:0.55:branch")));
        assert_eq!(original["options"][3], "refmod=hero:0.42");
        assert!(
            resolve_render_models(&paths, &AppConfig::default(), &mut original.clone()).is_err()
        );
        for model in [
            "../minimax_h3_ref2va.safetensors",
            "/forbidden.safetensors",
            ckpt.as_str(),
        ] {
            assert!(resolve_render_models(&paths, &cfg, &mut json!({"model":model})).is_err());
        }
        fs::remove_dir_all(paths.root_dir).unwrap();
    }

    #[test]
    fn paired_upscalers_keep_variant_vae_and_modifiers() {
        let paths = make_test_paths("render_scale");
        let shared = paths.root_dir.join("shared");
        let cfg = AppConfig {
            comfyui_models_dir: Some(shared.display().to_string()),
            ..Default::default()
        };
        let seed_vae = weight(&shared, "vae/seed/seedvr2_ema_vae_fp16.safetensors");
        let a = weight(&shared, "upscale_models/relay/relayvsr_x2.safetensors");
        let b = weight(&shared, "diffusion_models/relay/relayvsr_x4.safetensors");
        let c = weight(&shared, "SEEDVR2/sub/seedvr2_3b_int8.safetensors");
        let d = weight(&shared, "upscale_models/sub/seedvr2_7b_int8.safetensors");
        weight(&shared, "upscale_models/sub/seedvr2_7b_fp8.safetensors");
        let av = weight(&shared, "vae/relay/relayvsr_flash_vae_x2.safetensors");
        let bv = weight(&shared, "vae/relay/relayvsr_flash_vae_x4.safetensors");
        for (alias, main, vae, params) in [
            ("relayvsr", &a, &av, ":detail=0.33:seed=42"),
            ("relayvsr-x4", &b, &bv, ":interval=2"),
            ("seedvr2", &c, &seed_vae, ":x2:color-fix=lab"),
            ("seedvr2-7b", &d, &seed_vae, ":x3:tile=512"),
        ] {
            let spec = format!("{alias}{params}");
            let expected = format!("{main}{params}:vae={vae}");
            let mut image = json!({"upscaler":spec});
            resolve_render_models(&paths, &cfg, &mut image).unwrap();
            assert_eq!(image["upscaler"], expected);
            let mut video = json!({"options":[format!("upscaler={spec}")]});
            assert!(http_render_body(&paths, &cfg, &video).unwrap().is_none());
            resolve_render_models(&paths, &cfg, &mut video).unwrap();
            assert_eq!(video["options"][0], format!("upscaler={expected}"));
        }
        fs::remove_file(bv).unwrap();
        assert!(
            resolve_render_models(&paths, &cfg, &mut json!({"upscaler":"relayvsr-x4"})).is_err()
        );
        fs::remove_dir_all(paths.root_dir).unwrap();
    }
}
