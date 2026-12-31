//! Prompt optimization, H3 image reads and MV planning use the same model selection.
use super::{resolve_manifest_path, AppState, KitManifest};
use std::ffi::OsStr;
use std::io::Read;
use std::path::{Path, PathBuf};

pub(in crate::commands) fn permitted(path: &Path) -> bool {
    let blocked = |p: &Path| {
        p.components()
            .any(|c| c.as_os_str().eq_ignore_ascii_case(OsStr::new("plato_keys")))
    };
    if blocked(path) {
        return false;
    }
    // A broken leaf can be reported as missing, but never read through a
    // directory or file alias into the credential store.
    path.canonicalize().is_ok_and(|p| !blocked(&p))
}

fn text_path(path: &Path) -> bool {
    let encoder = |p: &Path| {
        p.components().any(|c| {
            let part = c.as_os_str();
            ["text_encoders", "clip", "audio_models", "plato_keys"]
                .iter()
                .any(|name| part.eq_ignore_ascii_case(OsStr::new(name)))
        })
    };
    !encoder(path) && path.canonicalize().is_ok_and(|p| !encoder(&p))
}

pub(super) fn readable_gguf(path: &Path) -> Option<u64> {
    // The cloud's deduplicated weights are file symlinks. Follow links only
    // on this read-only path, retaining the original name for shard discovery.
    if !permitted(path) {
        return None;
    }
    let meta = path.metadata().ok()?;
    if !meta.is_file() || meta.len() < 4 {
        return None;
    }
    let mut magic = [0u8; 4];
    std::fs::File::open(path)
        .ok()?
        .read_exact(&mut magic)
        .ok()?;
    (magic == *b"GGUF").then_some(meta.len())
}

#[derive(Clone, Debug)]
pub(super) struct Part<'a> {
    pub prefix: &'a str,
    pub index: u16,
    pub count: u16,
    digits: usize,
    suffix: &'a str,
}

impl Part<'_> {
    pub fn filename(&self, n: u16) -> String {
        format!(
            "{}-{n:0width$}{}",
            self.prefix,
            self.suffix,
            width = self.digits
        )
    }
}

// Use one parser for the model center, audio loaders and llama.cpp. A
// malformed numbered suffix must not be accepted as a complete single file.
pub(super) fn part(path: &Path) -> Option<Part<'_>> {
    let name = path.file_name()?.to_str()?;
    let stem = path.file_stem()?.to_str()?;
    let (head, total) = stem.rsplit_once("-of-")?;
    let (prefix, index) = head.rsplit_once('-')?;
    if !index.bytes().all(|b| b.is_ascii_digit()) || !total.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let index_value = if index.len() <= 5 {
        index.parse().unwrap_or(0)
    } else {
        0
    };
    Some(Part {
        prefix,
        index: index_value,
        count: total.parse().unwrap_or(0),
        digits: index.len().min(5),
        suffix: &name[head.len()..],
    })
}

/// Return the aggregate size of a complete GGUF set, only for its entry point.
/// An isolated later shard must never shadow a working shared model.
pub(in crate::commands) fn gguf_size(path: &Path) -> Option<u64> {
    if !path.extension()?.eq_ignore_ascii_case(OsStr::new("gguf")) {
        return None;
    }
    let Some(set) = part(path) else {
        return readable_gguf(path);
    };
    if set.index != 1 || set.count == 0 || set.prefix.is_empty() {
        return None;
    }
    let mut size = readable_gguf(path)?;
    for n in 2..=set.count {
        size = size.checked_add(readable_gguf(&path.with_file_name(set.filename(n)))?)?;
    }
    Some(size)
}

#[derive(Default)]
struct Folder {
    model: Option<PathBuf>,
    projection: Option<PathBuf>,
}

pub(in crate::commands) fn projector(path: &Path) -> bool {
    path.file_name().is_some_and(|n| {
        n.to_string_lossy()
            .to_ascii_lowercase()
            .starts_with("mmproj")
    })
}

pub(super) fn text_file(path: &Path) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case(OsStr::new("gguf")))
        && safe_name(path)
        && (text_path(path) || (path.is_symlink() && !path.exists()))
}

// Visit only real category subdirectories. File links to deduplicated GGUF
// weights are still handled by readable_gguf, never as traversal roots.
pub(in crate::commands) fn subdirs(root: &Path) -> Vec<PathBuf> {
    if !permitted(root) {
        return vec![];
    }
    let mut dirs: Vec<_> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir() && !t.is_symlink()))
        .map(|e| e.path())
        .filter(|p| safe_name(p) && permitted(p))
        .collect();
    dirs.sort();
    dirs
}

pub(in crate::commands) fn safe_name(path: &Path) -> bool {
    path.file_name().and_then(OsStr::to_str).is_some_and(|s| {
        !s.starts_with('.')
            && !s.eq_ignore_ascii_case("plato_keys")
            && !s.contains(['\\', '/', ':'])
            && !s.chars().any(char::is_control)
    })
}

pub(super) fn llm_folders(root: &Path) -> Vec<PathBuf> {
    if !text_path(root) {
        return vec![];
    }
    // Keep the old shallow search order ahead of vendor/model subfolders.
    let mut dirs = vec![root.to_path_buf()];
    let mut first = 0;
    for _ in 0..3 {
        let end = dirs.len();
        for i in first..end {
            let children = subdirs(&dirs[i]);
            dirs.extend(children.into_iter().filter(|dir| text_path(dir)));
        }
        first = end;
    }
    dirs
}

fn qwen_family(path: &Path) -> Option<&'static str> {
    let name = path
        .file_name()?
        .to_str()?
        .to_ascii_lowercase()
        .replace('_', "-");
    if name.contains("qwen4") || name.contains("qwen-4") {
        Some("qwen4")
    } else if name.contains("qwen3.8") || name.contains("qwen-3.8") {
        Some("qwen3.8")
    } else if name.contains("qwen3") || name.contains("qwen-3") {
        Some("qwen3")
    } else {
        None
    }
}

fn matches_model(model: &Path, projection: &Path) -> bool {
    match (qwen_family(model), qwen_family(projection)) {
        (Some(a), Some(b)) => a == b,
        _ => true,
    }
}

fn prefer_qwen4(model: &Path, projection: Option<&Path>) -> bool {
    let file = model
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
        .replace('_', "-");
    file.contains("qwen4-35b-a3b") && projection.is_some_and(|p| matches_model(model, p))
}

fn scan(dir: &Path) -> Folder {
    scan_for(dir, None)
}

fn scan_for(dir: &Path, pin: Option<&Path>) -> Folder {
    if !text_path(dir) {
        return Folder::default();
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Folder::default();
    };
    let mut models = Vec::new();
    let mut projections = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if !text_file(&entry.path()) || (pin.is_some() && !projector(&entry.path())) {
            continue;
        }
        let Some(size) = gguf_size(&entry.path()) else {
            continue;
        };
        if projector(&entry.path()) {
            projections.push((size, entry.path()));
        } else {
            // Preserve the kit's preferred quantization, then prefer the larger file.
            let preferred = name.contains("qwen3.8") && name.contains("iq3_xs");
            models.push((preferred, size, entry.path()));
        }
    }
    let select = |model: &Path| {
        projections
            .iter()
            .filter(|(_, p)| matches_model(model, p))
            .max_by_key(|(size, p)| (qwen_family(p).is_some(), *size, p.clone()))
            .map(|(_, p)| p.clone())
    };
    let model = pin.map(Path::to_owned).or_else(|| {
        models
            .into_iter()
            .max_by_key(|(preferred, size, p)| {
                (
                    prefer_qwen4(p, select(p).as_deref()),
                    *preferred,
                    *size,
                    p.clone(),
                )
            })
            .map(|(_, _, p)| p)
    });
    let projection = model.as_deref().and_then(select);
    Folder { model, projection }
}

pub(super) struct PromptModels {
    pub model: Option<PathBuf>,
    pub projection: Option<PathBuf>,
    pub dir: PathBuf,
    pub searched: Vec<PathBuf>,
}

pub(super) async fn discover(state: &AppState, manifest: &KitManifest) -> PromptModels {
    // The model center can change or unlink the shared root while Studio stays open.
    let shared = state.config.read().await.comfyui_models_dir.clone();
    resolve(
        &state.paths.root_dir,
        &state.paths.models_dir,
        shared.as_deref(),
        manifest,
    )
}

fn resolve(
    root: &Path,
    primary: &Path,
    shared: Option<&str>,
    manifest: &KitManifest,
) -> PromptModels {
    let configured = |name: &Option<String>| {
        name.as_deref()
            .map(|p| resolve_manifest_path(root, p))
            .filter(|p| text_path(p) && gguf_size(p).is_some())
    };
    let pinned = configured(&manifest.llm_model).filter(|p| !projector(p));
    let mut projection = configured(&manifest.llm_mmproj);
    let mut searched = vec![primary.join("llm")];
    if let Some(path) = shared.and_then(|raw| super::shared_library(root, raw)) {
        let dir = path.join("llm");
        if dir != searched[0] {
            searched.push(dir);
        }
    }
    // Never attach an unrelated projector from a different model library.
    // An explicit pair in kit-config.json can still span directories.
    if let Some(path) = pinned {
        let dir = path.parent().unwrap_or(&searched[0]).to_owned();
        if !projection
            .as_deref()
            .is_some_and(|p| matches_model(&path, p))
        {
            projection = scan_for(&dir, Some(&path)).projection;
        }
        return PromptModels {
            model: Some(path),
            projection,
            dir,
            searched,
        };
    }
    for root in &searched {
        // Prefer the complete Qwen4 kit within this library. A partial set
        // must not displace the current text + vision pair in llm/.
        let mut first = None;
        for dir in llm_folders(root) {
            let folder = scan(&dir);
            if let Some(model) = folder.model {
                let selected = projection
                    .clone()
                    .filter(|p| p.parent() == model.parent() && matches_model(&model, p))
                    .or(folder.projection);
                let prefer = prefer_qwen4(&model, selected.as_deref());
                if first.is_none() || prefer {
                    first = Some(PromptModels {
                        model: Some(model),
                        projection: selected,
                        dir,
                        searched: searched.clone(),
                    });
                }
                if prefer {
                    break;
                }
            }
        }
        if let Some(found) = first {
            return found;
        }
    }
    PromptModels {
        model: None,
        projection: None,
        dir: searched[0].clone(),
        searched,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    struct Lab(PathBuf);
    impl Lab {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!("tela-llm-{}", uuid::Uuid::new_v4())))
        }
        fn write(&self, name: &str, bytes: &[u8]) -> PathBuf {
            let p = self.0.join(name);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            if bytes.is_empty() {
                fs::write(&p, bytes).unwrap();
            } else {
                fs::write(&p, [b"GGUF".as_slice(), bytes].concat()).unwrap();
            }
            p
        }
        fn find(&self, shared: Option<&str>, manifest: KitManifest) -> PromptModels {
            resolve(&self.0, &self.0.join("models"), shared, &manifest)
        }
    }
    impl Drop for Lab {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    #[test]
    fn qwen4_upgrade_requires_the_whole_kit_and_does_not_override_a_pin() {
        let lab = Lab::new();
        let old = lab.write("shared/llm/Qwen3.8-27B-IQ3_XS.gguf", b"text");
        let vision = lab.write("shared/llm/mmproj-Qwen3.8-27B.gguf", b"projection");
        let first = lab.write(
            "shared/llm/Qwen4-35B-A3B/Qwen4-35B-A3B-00001-of-00002.gguf",
            b"a",
        );
        let lookup = || lab.find(Some("shared"), KitManifest::default());
        assert_eq!(lookup().model.as_ref(), Some(&old));
        lab.write(
            "shared/llm/Qwen4-35B-A3B/Qwen4-35B-A3B-00002-of-00002.gguf",
            b"b",
        );
        lab.write(
            "shared/llm/Qwen4-35B-A3B/mmproj-Qwen3.8-27B.gguf",
            b"wrong version",
        );
        assert_eq!(lookup().model.as_ref(), Some(&old));
        let pinned = lab.find(
            Some("shared"),
            KitManifest {
                llm_model: Some(first.to_string_lossy().into_owned()),
                ..Default::default()
            },
        );
        assert_eq!(pinned.model.as_ref(), Some(&first));
        assert!(pinned.projection.is_none());
        let correct = lab.write("shared/llm/Qwen4-35B-A3B/mmproj-BF16.gguf", b"ok");
        assert_eq!(lookup().model, Some(first));
        assert_eq!(lookup().projection, Some(correct));
        let pinned = lab.find(
            Some("shared"),
            KitManifest {
                llm_model: Some(old.to_string_lossy().into_owned()),
                ..Default::default()
            },
        );
        assert_eq!(pinned.model, Some(old));
        assert_eq!(pinned.projection, Some(vision));
    }
    #[test]
    fn shared_prompt_pair_tracks_link_change_and_unlink() {
        let lab = Lab::new();
        let m = lab.write("共享 库/llm/Qwen3.8-27B-IQ3_XS.GGUF", b"m");
        let p = lab.write("共享 库/llm/mmproj-Qwen.gguf", b"p");
        lab.write("共享 库/llm/other.gguf", b"larger model");
        let path = lab.0.join("共享 库");
        let linked = lab.find(path.to_str(), KitManifest::default());
        assert_eq!(linked.dir, path.join("llm"));
        assert_eq!(linked.model, Some(m));
        assert_eq!(linked.projection, Some(p));
        let m2 = lab.write("second/llm/text.gguf", b"x");
        let changed = lab.find(Some(" second "), KitManifest::default());
        assert_eq!(changed.model, Some(m2));
        assert_eq!(changed.projection, None);
        assert!(lab.find(None, KitManifest::default()).model.is_none());
    }
    #[test]
    fn quoted_comfyui_root_resolves_nested_vision_pair_and_ignores_foreign_projection() {
        let lab = Lab::new();
        let model = lab.write(
            "Comfy UI/models/llm/vendor/Qwen4-35B-A3B/Qwen4-35B-A3B.gguf",
            b"text",
        );
        let projector = lab.write(
            "Comfy UI/models/llm/vendor/Qwen4-35B-A3B/mmproj-BF16.gguf",
            b"vision",
        );
        lab.write(
            "Comfy UI/models/llm/vendor/other/mmproj-BF16.gguf",
            b"wrong",
        );
        lab.write(
            "Comfy UI/models/llm/vendor/plato_keys/hidden.gguf",
            b"hidden",
        );
        lab.write("Comfy UI/models/llm/vendor/clip/not-llm.gguf", b"encoder");
        let found = lab.find(
            Some(r#" "Comfy UI" "#),
            KitManifest {
                llm_mmproj: Some("Comfy UI/models/llm/vendor/other/mmproj-BF16.gguf".into()),
                ..Default::default()
            },
        );
        assert_eq!(found.model, Some(model));
        assert_eq!(found.projection, Some(projector));
        assert_eq!(found.searched[1], lab.0.join("Comfy UI/models/llm"));
        assert_eq!(llm_folders(&found.searched[1]).len(), 4);
        assert!(lab
            .find(Some(r#""off""#), KitManifest::default())
            .model
            .is_none());
    }

    #[test]
    fn prefer_local_without_mixing_unrelated_projectors() {
        let lab = Lab::new();
        let local = lab.write("models/llm/local.gguf", b"local");
        lab.write("shared/llm/Qwen3.8-IQ3_XS.gguf", b"shared");
        lab.write("shared/llm/mmproj-shared.gguf", b"p");
        let files = lab.find(Some("shared"), KitManifest::default());
        assert_eq!(files.model, Some(local));
        assert_eq!(files.projection, None);
    }
    #[test]
    fn manifest_paths_override_folder_search() {
        let lab = Lab::new();
        lab.write("models/llm/default.gguf", b"local");
        let pinned = lab.write("custom/m.gguf", b"model");
        let projection = lab.write("elsewhere/mmproj.gguf", b"projector");
        let files = lab.find(
            Some("shared"),
            KitManifest {
                llm_model: Some("custom/m.gguf".into()),
                llm_mmproj: Some(projection.to_string_lossy().into_owned()),
                ..KitManifest::default()
            },
        );
        assert_eq!(files.model, Some(pinned));
        assert_eq!(files.projection, Some(projection));
        assert_eq!(files.dir, lab.0.join("custom"));
    }
    #[test]
    fn partial_and_empty_files_never_count_as_models() {
        let lab = Lab::new();
        lab.write("models/llm/empty.gguf", b"");
        lab.write("models/llm/other.gguf.part", b"half");
        lab.write("models/llm/mmproj-old.gguf", b"orphan");
        let none = lab.find(Some("unmounted"), KitManifest::default());
        assert!(none.model.is_none() && none.projection.is_none());
        assert_eq!(none.searched.len(), 2);
        let shared = lab.write("shared/llm/m.gguf", b"ok");
        let files = lab.find(Some("shared"), KitManifest::default());
        assert_eq!(files.model, Some(shared));
        assert!(files.projection.is_none());
    }

    #[test]
    fn only_complete_sets_starting_with_shard_one_can_win() {
        let lab = Lab::new();
        let fallback = lab.write("shared/llm/available.gguf", b"ok");
        let second = lab.write("models/llm/Qwen-00002-of-00003.gguf", b"bigger");
        let third = lab.write("models/llm/Qwen-00003-of-00003.gguf", b"part3");
        let hardware = |pin| {
            lab.find(
                Some("shared"),
                KitManifest {
                    llm_model: pin,
                    ..KitManifest::default()
                },
            )
        };
        assert_eq!(
            hardware(Some(second.to_string_lossy().into_owned())).model,
            Some(fallback.clone())
        );
        let first = lab.write("models/llm/Qwen-00001-of-00003.gguf", b"1");
        assert_eq!(hardware(None).model, Some(first.clone()));
        assert_eq!(gguf_size(&first), Some(5 + 10 + 9));
        assert_eq!(gguf_size(&second), None);
        fs::write(&third, b"HTML error message").unwrap();
        assert_eq!(
            hardware(Some(first.to_string_lossy().into_owned())).model,
            Some(fallback.clone())
        );
        fs::remove_file(&second).unwrap();
        assert_eq!(hardware(None).model, Some(fallback));
    }

    #[test]
    #[cfg(any(unix, windows))]
    fn linked_parts_and_projection_keep_logical_names() {
        #[cfg(unix)]
        use std::os::unix::fs::symlink as link;
        #[cfg(windows)]
        use std::os::windows::fs::symlink_file as link;
        let lab = Lab::new();
        let blob = lab.write("dedup/opaque-object", b"part");
        let dir = lab.0.join("models/llm");
        fs::create_dir_all(&dir).unwrap();
        let first = dir.join("Qwen4-35B-A3B-UD-IQ3_XXS-00001-of-00002.gguf");
        let second = dir.join("Qwen4-35B-A3B-UD-IQ3_XXS-00002-of-00002.gguf");
        let projection = dir.join("mmproj-BF16.gguf");
        if let Err(e) = link(&blob, &first) {
            #[cfg(windows)]
            if e.raw_os_error() == Some(1314) {
                return; // Creating symlinks requires developer mode or privilege.
            }
            panic!("Cannot create test symlink: {e}");
        }
        assert!(scan(&dir).model.is_none());
        link(&blob, &second).unwrap();
        link(&blob, &projection).unwrap();
        let found = lab.find(None, KitManifest::default());
        assert_eq!(found.model, Some(first));
        assert_eq!(found.projection, Some(projection));
        fs::remove_file(blob).unwrap();
        let broken = lab.find(None, KitManifest::default());
        assert!(broken.model.is_none() && broken.projection.is_none());
    }
}
