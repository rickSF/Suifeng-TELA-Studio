//! Supplemental model-center inventory. Native visual weights stay in
//! doctor::ModelInventory. Never walk an arbitrary model root or return a
//! resolved credential, mount or absolute filesystem path to a web client.
use super::{prompt_models as prompt, AppError, AppResult};
use crate::commands::studio_media::{
    audio_folders, breeze, named_folders, AudioStatus, ALIGN, ASR, CLONE as INDEX,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

#[cfg(test)]
mod tests;

const DESIGN: &str = "Breeze TTS 2";
type Label = &'static str;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelAsset {
    pub category: Label,
    pub name: String,
    pub kind: Label,
    pub files: Vec<String>,
    pub bytes: u64,
    pub ready: bool,
    /// Exact resolver choice, not an inference based on basename or size.
    pub active: bool,
    pub missing: Vec<String>,
    pub source: Label,
}

impl ModelAsset {
    fn new(category: Label, kind: Label, name: impl Into<String>, source: Label) -> Self {
        Self {
            category,
            kind,
            name: name.into(),
            files: vec![],
            bytes: 0,
            ready: false,
            active: false,
            missing: vec![],
            source,
        }
    }

    fn track(&mut self, rel: String, size: Option<u64>) {
        if let Some(n) = size {
            self.files.push(rel);
            self.bytes = self.bytes.saturating_add(n);
        } else {
            self.missing.push(rel);
        }
    }
}

#[derive(Default)]
struct Assets(BTreeMap<(Label, String), ModelAsset>, [Option<PathBuf>; 2]);

impl Assets {
    // A ready shared copy outranks a partial local download. Otherwise
    // preserve lookup order, including for aliases of the same root.
    fn insert(&mut self, key: &str, mut asset: ModelAsset) {
        asset.ready = !asset.files.is_empty() && asset.missing.is_empty();
        asset.active &= asset.ready;
        let key = (asset.kind, key.to_lowercase());
        if self.0.get(&key).is_some_and(|old| {
            old.active
                || (!asset.active
                    && (old.ready || (!asset.ready && old.files.len() >= asset.files.len())))
        }) {
            return;
        }
        self.0.insert(key, asset);
    }

    fn complete(mut self) -> Vec<ModelAsset> {
        for (cat, kind, name, dir) in [
            ("llm", "llm", "提示词主模型", "llm/*.gguf"),
            ("llm", "projector", "视觉投影", "llm/mmproj*.gguf"),
            ("audio", "tts", "IndexTTS2.5-GGUF", INDEX),
            ("audio", "asr", "Qwen3-ASR-1.7B-GGUF", ASR),
            ("audio", "align", "Qwen3-ForcedAligner-0.6B-GGUF", ALIGN),
            ("audio", "design", DESIGN, breeze::MODEL),
        ] {
            if !self
                .0
                .values()
                .any(|a| a.kind == kind && (kind != "tts" || a.name.eq_ignore_ascii_case(name)))
            {
                let mut entry = ModelAsset::new(cat, kind, name, "local");
                if kind == "design" {
                    entry.missing = breeze::REQUIRED
                        .iter()
                        .map(|(file, _)| format!("{dir}/{file}"))
                        .collect();
                } else {
                    entry.missing.push(if cat == "audio" {
                        format!("{dir}/*.gguf")
                    } else {
                        dir.into()
                    });
                }
                self.insert(dir, entry);
            }
        }
        self.0.into_values().collect()
    }
}

#[derive(Default)]
struct Selection {
    voices: BTreeSet<PathBuf>,
    design: Option<PathBuf>,
    pinned: [Option<PathBuf>; 2],
}

pub(super) async fn discover(
    files: &prompt::PromptModels,
    audio: &AudioStatus,
) -> AppResult<Vec<ModelAsset>> {
    let roots: Vec<PathBuf> = files
        .searched
        .iter()
        .filter_map(|p| p.parent().map(Path::to_owned))
        .collect();
    let selection = Selection {
        voices: audio.clone_models.iter().map(|m| m.dir.clone()).collect(),
        design: audio.design_dir.clone(),
        pinned: [files.model.clone(), files.projection.clone()],
    };
    tokio::task::spawn_blocking(move || {
        #[cfg(windows)]
        let fallback = Some(Path::new("D:/BreezeTTS/weights/breeze-tts-2"));
        #[cfg(not(windows))]
        let fallback = None;
        inventory(&roots, &selection, fallback)
    })
    .await
    .map_err(|_| AppError::msg("模型目录扫描中断，请刷新模型中心。"))
}

fn inventory(roots: &[PathBuf], selected: &Selection, fallback: Option<&Path>) -> Vec<ModelAsset> {
    let mut out = Assets(BTreeMap::new(), selected.pinned.clone());
    for (index, root) in roots.iter().enumerate() {
        let source = if index == 0 { "local" } else { "shared" };
        if !prompt::permitted(root) {
            continue;
        }
        for dir in prompt::llm_folders(&root.join("llm")) {
            let Some(label) = relative(&dir, root) else {
                continue;
            };
            ggufs(&mut out, &dir, &label, source, None, None);
        }
        for (model, kind) in [(ASR, "asr"), (ALIGN, "align")] {
            for dir in named_folders(root, model) {
                if let Some(label) = relative(&dir, root) {
                    ggufs(&mut out, &dir, &label, source, Some((kind, true)), None);
                }
            }
        }
        for folder in audio_folders(root, "audio_models/tts") {
            let Some(label) = relative(&folder, root) else {
                continue;
            };
            let name = label.rsplit('/').next().unwrap_or_default();
            if name.eq_ignore_ascii_case("breeze-tts-2") {
                breeze_weights(&mut out, &folder, &label, source, selected);
                continue;
            }
            let supported =
                name.eq_ignore_ascii_case("IndexTTS2.5-GGUF") || selected.voices.contains(&folder);
            ggufs(
                &mut out,
                &folder,
                &label,
                source,
                Some(("tts", supported)),
                None,
            );
        }
        for (folder, category, kind) in
            [("refmods", "refmod", "refmod"), ("dials", "other", "dial")]
        {
            extras(
                &mut out,
                root,
                &root.join(folder),
                source,
                category,
                kind,
                0,
            );
        }
    }
    // A kit manifest may explicitly point outside models/llm. Include
    // only the approved file set; never enumerate its containing directory.
    for (slot, pin) in selected.pinned.iter().enumerate() {
        let Some(pin) = pin else { continue };
        if out
            .0
            .values()
            .any(|a| a.active && a.kind == if slot == 0 { "llm" } else { "projector" })
        {
            continue;
        }
        let Some(dir) = pin.parent() else { continue };
        let source = if roots.get(1).is_some_and(|r| pin.starts_with(r)) {
            "shared"
        } else {
            "local"
        };
        ggufs(&mut out, dir, "llm", source, None, Some((pin, slot == 1)));
    }
    if let Some(path) = fallback {
        if !out.0.values().any(|a| a.kind == "design" && a.ready) {
            breeze_weights(&mut out, path, "breeze-tts-2", "workbench", selected);
        }
    }
    out.complete()
}

fn relative(path: &Path, root: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let mut parts = Vec::new();
    for part in rel.iter() {
        let component = part.to_str()?;
        if component.is_empty()
            || component.starts_with('.')
            || component.eq_ignore_ascii_case("plato_keys")
            || component.contains(['\\', '/', ':'])
            || component.chars().any(char::is_control)
        {
            return None;
        }
        parts.push(component);
    }
    Some(parts.join("/"))
}

fn size(p: &Path) -> Option<u64> {
    if !prompt::permitted(p) {
        return None;
    }
    let meta = p.metadata().ok()?;
    (meta.is_file() && meta.len() > 0).then_some(meta.len())
}

// Logical shard names are retained even when physical files are read-only
// symlinks to opaque deduplicated blobs. An isolated part 2 is not a model.
fn ggufs(
    out: &mut Assets,
    dir: &Path,
    label: &str,
    source: Label,
    audio: Option<(Label, bool)>,
    pin: Option<(&Path, bool)>,
) {
    if !prompt::permitted(dir) {
        return;
    }
    let mut groups = BTreeSet::new();
    if let Some((file, _)) = pin {
        groups.insert(file.to_owned());
    } else if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if relative(&path, dir).is_none()
                || !path
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case(OsStr::new("gguf")))
            {
                continue;
            }
            if audio.is_some() {
                if prompt::projector(&path) {
                    continue;
                }
            } else if !prompt::text_file(&path) {
                continue;
            }
            if !path.is_file() && !path.is_symlink() {
                continue;
            }
            let first = match prompt::part(&path) {
                Some(set) if set.index >= 1 && set.index <= set.count && !set.prefix.is_empty() => {
                    path.with_file_name(set.filename(1))
                }
                _ => path,
            };
            groups.insert(first);
        }
    }
    for first in groups {
        let Some(file) = relative(&first, dir) else {
            continue;
        };
        let name = first.file_stem().unwrap_or_default().to_string_lossy();
        let part = prompt::part(&first);
        let logical = part.as_ref().map(|a| a.prefix).unwrap_or(&name);
        let mut asset = if let Some((kind, _)) = audio {
            ModelAsset::new(
                "audio",
                kind,
                label.rsplit('/').next().unwrap_or(logical),
                source,
            )
        } else {
            let projection = pin
                .map(|(_, v)| v)
                .unwrap_or_else(|| prompt::projector(&first));
            ModelAsset::new(
                "llm",
                if projection { "projector" } else { "llm" },
                logical,
                source,
            )
        };
        let key = format!("{label}/{file}");
        if asset.category == "llm" {
            let slot = usize::from(asset.kind == "projector");
            asset.active = out.1[slot].as_deref().is_some_and(|selected| {
                selected == first
                    || (cfg!(windows)
                        && selected
                            .to_string_lossy()
                            .replace('\\', "/")
                            .eq_ignore_ascii_case(&first.to_string_lossy().replace('\\', "/")))
            });
        }
        if let Some(set) = part {
            if set.index != 1 || set.prefix.is_empty() || set.count == 0 {
                asset.missing.push(key.clone());
            } else {
                // Limit missing entries from a malformed filename, while
                // still validating large, complete sets used by llama.cpp.
                for n in 1..=set.count {
                    let sibling = set.filename(n);
                    asset.track(
                        format!("{label}/{sibling}"),
                        prompt::readable_gguf(&dir.join(sibling)),
                    );
                    if asset.missing.len() >= 32 {
                        break;
                    }
                }
            }
        } else {
            asset.track(key.clone(), prompt::readable_gguf(&first));
        }
        if let Some((_, false)) = audio {
            asset
                .missing
                .push("当前音频运行时未识别此离线配音模型".into());
        }
        // A bundled/cloud library normally stores Qwen4 directly under
        // llm/, while the workstation keeps it in llm/Qwen4-35B-A3B.
        // Normalize only this known layout, not arbitrary same-named
        // "main.gguf" or "mmproj-BF16.gguf" in unrelated folders.
        let id = if asset.category == "llm"
            && (file.to_ascii_lowercase().starts_with("qwen4-35b-a3b-")
                || (asset.kind == "projector" && label.eq_ignore_ascii_case("llm/Qwen4-35B-A3B")))
        {
            format!("llm/{file}")
        } else {
            key
        };
        out.insert(&id, asset);
    }
}

fn breeze_weights(out: &mut Assets, dir: &Path, label: &str, source: Label, selected: &Selection) {
    if !prompt::permitted(dir) || !dir.is_dir() {
        return;
    }
    let mut asset = ModelAsset::new("audio", "design", DESIGN, source);
    for &(name, expected) in breeze::REQUIRED {
        let label = format!("{label}/{name}");
        asset.track(label, size(&dir.join(name)).filter(|n| *n == expected));
    }
    if asset.missing.is_empty() && selected.design.as_deref() != Some(dir) {
        asset.missing.push("音色设计模型未通过完整性检查".into());
    }
    out.insert(breeze::MODEL, asset);
}

// Same depth as the native RefMod reader. No thumbnail, sidecar, preset,
// token, archive or temporary download can be admitted as a weight.
fn extras(
    out: &mut Assets,
    root: &Path,
    dir: &Path,
    source: Label,
    category: Label,
    kind: Label,
    depth: usize,
) {
    if !prompt::permitted(dir) {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let path = e.path();
        let Some(rel) = relative(&path, root) else {
            continue;
        };
        if e.file_type().is_ok_and(|t| t.is_dir() && !t.is_symlink()) {
            if depth < 2 {
                extras(out, root, &path, source, category, kind, depth + 1);
            }
            continue;
        }
        if !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case(OsStr::new("safetensors")))
        {
            continue;
        }
        let Some(name) = path.file_stem().and_then(|n| n.to_str()) else {
            continue;
        };
        let mut asset = ModelAsset::new(category, kind, name, source);
        asset.track(rel, size(&path));
        out.insert(name, asset);
    }
}
