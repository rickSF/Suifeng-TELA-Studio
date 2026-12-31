//! Read-only lookup shared by the inventory, download checks and engine launch.
use super::{AppConfig, AppPaths};
use std::collections::{HashSet, VecDeque};
use std::path::{Component, Path, PathBuf};

pub(crate) fn shared_model_root(raw: &str) -> Option<PathBuf> {
    let raw = raw.trim().trim_matches('"').trim();
    if raw.is_empty() || raw.eq_ignore_ascii_case("off") {
        return None;
    }
    let dir = PathBuf::from(raw);
    if !dir.is_dir() || !safe_path(&dir) || !safe_path(&dir.canonicalize().ok()?) {
        return None;
    }
    let nested = dir.join("models");
    // A selected models directory can itself contain a folder called models.
    let looks_like_root = |p: &Path| {
        [
            "diffusion_models",
            "unet",
            "text_encoders",
            "clip",
            "vae",
            "loras",
            "llm",
            "audio_models",
            "upscale_models",
            "refmods",
            "vae_approx",
            "latent_upscale_models",
            "model_patches",
            "SEEDVR2",
        ]
        .iter()
        .any(|n| p.join(n).is_dir())
    };
    let dir = if nested.is_dir() && !looks_like_root(&dir) && looks_like_root(&nested) {
        nested
    } else {
        dir
    };
    std::path::absolute(dir).ok()
}

pub(crate) fn configured_root(paths: &AppPaths, cfg: &AppConfig) -> Option<PathBuf> {
    let raw = cfg
        .comfyui_models_dir
        .as_deref()?
        .trim()
        .trim_matches('"')
        .trim();
    if raw.is_empty() || raw.eq_ignore_ascii_case("off") {
        return None;
    }
    shared_model_root(paths.root_dir.join(raw).to_str()?)
}

fn safe_path(p: &Path) -> bool {
    !p.components()
        .any(|part| part.as_os_str().eq_ignore_ascii_case("plato_keys"))
}
pub(crate) fn model_roots(paths: &AppPaths, cfg: &AppConfig) -> Vec<PathBuf> {
    let mut roots = vec![paths.models_dir.clone()];
    if let Some(dir) = configured_root(paths, cfg) {
        if dir != paths.models_dir {
            roots.push(dir);
        }
    }
    roots
}

fn valid(p: &Path) -> bool {
    safe_path(p)
        && p.metadata().is_ok_and(|m| m.is_file() && m.len() > 0)
        && p.canonicalize().is_ok_and(|real| safe_path(&real))
}

// Breadth first, shortest relative path then stable filename order. Track directory
// targets so junctions to ancestors cannot loop. Keep the original user-facing
// path for child processes (no Windows extended-path prefix).
pub(crate) fn visit_model_files(dir: &Path, mut visit: impl FnMut(&Path) -> bool) {
    let Some(base) = dir.canonicalize().ok() else {
        return;
    };
    if base.parent().is_none()
        || dir
            .parent()
            .and_then(|p| p.canonicalize().ok())
            .is_some_and(|parent| parent.starts_with(&base))
    {
        return;
    }
    let mut seen: HashSet<_> = base.ancestors().skip(1).map(Path::to_owned).collect();
    let max_depth = dir.components().count() + 16;
    let mut dirs = VecDeque::from([dir.to_owned()]);
    while let Some(dir) = dirs.pop_front() {
        let Ok(real) = dir.canonicalize() else {
            continue;
        };
        if dir.components().count() > max_depth
            || !safe_path(&dir)
            || !safe_path(&real)
            || !seen.insert(real)
        {
            continue;
        }
        let Ok(entries) = dir.read_dir() else {
            continue;
        };
        let mut files: Vec<_> = entries.flatten().map(|e| e.path()).collect();
        files.sort_unstable();
        for p in files {
            let Ok(entry) = p.symlink_metadata() else {
                continue;
            };
            let linked = entry.is_symlink();
            let m = if linked {
                let Ok(m) = p.metadata() else { continue };
                m
            } else {
                entry
            };
            if m.is_dir() {
                dirs.push_back(p);
            } else if m.is_file()
                && m.len() > 0
                && safe_path(&p)
                && (!linked || p.canonicalize().is_ok_and(|real| safe_path(&real)))
                && visit(&p)
            {
                return;
            }
        }
    }
}

fn relative(value: &str) -> bool {
    !value.is_empty()
        && !value.contains([':', '\0'])
        && !value.starts_with('/')
        && Path::new(value)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

/// The request supplies a filename or relative path, never a new search root.
/// A qualified selection must not silently fall back to a different sibling.
pub(crate) fn resolve_model_file(
    paths: &AppPaths,
    cfg: &AppConfig,
    categories: &[&str],
    name: &str,
) -> Option<PathBuf> {
    let clean = name.trim().replace('\\', "/");
    if !relative(&clean) || categories.iter().any(|c| !relative(c)) {
        return None;
    }
    let rel = Path::new(&clean);
    let (cats, rel) = categories
        .iter()
        .find_map(|c| {
            rel.strip_prefix(c)
                .ok()
                .filter(|p| !p.as_os_str().is_empty())
                .map(|p| (std::slice::from_ref(c), p))
        })
        .unwrap_or((categories, rel));
    for root in model_roots(paths, cfg) {
        for sub in cats {
            let dir = root.join(sub);
            let direct = dir.join(rel);
            if valid(&direct) {
                return Some(direct);
            }
            if rel.components().count() > 1 {
                continue;
            }
            let mut found = None;
            visit_model_files(&dir, |p| {
                if p.file_name()
                    .is_some_and(|s| s.eq_ignore_ascii_case(rel.as_os_str()))
                {
                    found = Some(p.to_owned());
                    true
                } else {
                    false
                }
            });
            if found.is_some() {
                return found;
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::tests::make_test_paths;
    use std::fs;

    #[test]
    fn relative_root_rejects_unrelated_weights_and_private_subtrees() {
        let paths = make_test_paths("root_filter");
        let cfg = AppConfig {
            comfyui_models_dir: Some("shared".into()),
            ..Default::default()
        };
        for dir in ["shared/clip/plato_keys", "shared/vae", "shared/clip/normal"] {
            let sub = paths.root_dir.join(dir);
            fs::create_dir_all(&sub).unwrap();
            fs::write(sub.join("wrong.safetensors"), b"test").unwrap();
        }
        let cats = ["text_encoders", "clip"];
        let ok = paths.root_dir.join("shared/clip/normal/wrong.safetensors");
        assert_eq!(
            resolve_model_file(&paths, &cfg, &cats, "wrong.safetensors"),
            Some(ok.clone())
        );
        fs::remove_file(ok).unwrap();
        assert!(resolve_model_file(&paths, &cfg, &cats, "wrong.safetensors").is_none());
        assert!(resolve_model_file(&paths, &cfg, &cats, "plato_keys/wrong.safetensors").is_none());
        fs::remove_dir_all(paths.root_dir).unwrap();
    }

    #[test]
    fn shared_nested_deterministic_read_only_and_switchable() {
        let paths = make_test_paths("shared_lookup");
        let parent = paths.root_dir.join("中文 ComfyUI");
        let root = parent.join("models");
        let mut cfg = AppConfig {
            comfyui_models_dir: Some(format!(" \"{}\" ", parent.display())),
            ..Default::default()
        };
        let cats = ["text_encoders", "clip"];
        let file = "qwen3vl_32b_minimax_h3_int8_convrot.safetensors";
        let local = paths.models_dir.join(cats[0]).join(file);
        fs::create_dir_all(local.parent().unwrap()).unwrap();
        fs::write(&local, []).unwrap();
        for sub in ["clip/B", "clip/A", "clip/重复/多层/模型/分组"] {
            fs::create_dir_all(root.join(sub)).unwrap();
            fs::write(root.join(sub).join(file), b"test").unwrap();
        }
        let lookup = |c: &AppConfig, n: &str| resolve_model_file(&paths, c, &cats, n);
        assert_eq!(lookup(&cfg, file), Some(root.join("clip/A").join(file)));
        assert_eq!(
            lookup(&cfg, &format!(r"clip\B\{file}")),
            Some(root.join("clip/B").join(file))
        );
        assert!(lookup(&cfg, &format!("missing/{file}")).is_none());
        for invalid in ["../test", "/tmp/file", "C:\\bad", "clip/../../test", ""] {
            assert!(lookup(&cfg, invalid).is_none());
        }
        fs::write(&local, b"local").unwrap();
        assert_eq!(lookup(&cfg, file), Some(local.clone()));
        fs::remove_file(&local).unwrap();
        cfg.comfyui_models_dir = None;
        assert!(lookup(&cfg, file).is_none());
        assert!(root.join("clip/B").join(file).exists());
        fs::remove_dir_all(paths.root_dir).unwrap();
    }
}
