use super::*;
use std::fs;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("studio-assets-{}", uuid::Uuid::new_v4())))
    }
    fn put(&self, path: &str, data: &[u8]) -> PathBuf {
        let dest = self.0.join(path);
        fs::create_dir_all(dest.parent().unwrap()).unwrap();
        fs::write(&dest, data).unwrap();
        dest
    }
    fn scan(&self) -> Vec<ModelAsset> {
        inventory(
            &[self.0.join("local"), self.0.join("shared")],
            &Selection::default(),
            None,
        )
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn item<'a>(rows: &'a [ModelAsset], kind: &str) -> &'a ModelAsset {
    let found: Vec<_> = rows.iter().filter(|a| a.kind == kind).collect();
    assert_eq!(found.len(), 1, "{kind}: {found:?}");
    found[0]
}

#[test]
fn six_basics_stay_visible_without_installations() {
    let data = Fixture::new();
    let items = data.scan();
    assert_eq!(items.len(), 6);
    for kind in ["tts", "asr", "align", "design", "llm", "projector"] {
        let row = item(&items, kind);
        assert!(!row.ready && row.bytes == 0 && row.files.is_empty() && !row.missing.is_empty());
    }
}

#[test]
fn active_selection_uses_source_and_subdirectory_not_just_the_basename() {
    let data = Fixture::new();
    for layout in ["local/llm", "shared/llm/Qwen4-35B-A3B"] {
        for part in ["00001", "00002"] {
            data.put(
                &format!("{layout}/Qwen4-35B-A3B-{part}-of-00002.gguf"),
                b"GGUFpart",
            );
        }
        data.put(&format!("{layout}/mmproj-BF16.gguf"), b"GGUFprojector");
    }
    data.put("shared/llm/unrelated/mmproj-BF16.gguf", b"GGUFother");
    let switched = data.0.join("shared/llm/Qwen4-35B-A3B");
    let selected = Selection {
        pinned: [
            Some(switched.join("Qwen4-35B-A3B-00001-of-00002.gguf")),
            Some(switched.join("mmproj-BF16.gguf")),
        ],
        ..Default::default()
    };
    let rows = inventory(
        &[data.0.join("local"), data.0.join("shared")],
        &selected,
        None,
    );
    let text = item(&rows, "llm");
    assert!(text.active && text.ready && text.source == "shared" && text.files.len() == 2);
    assert_eq!(rows.iter().filter(|a| a.active).count(), 2);
    let projection = rows
        .iter()
        .find(|v| v.active && v.kind == "projector")
        .unwrap();
    assert_eq!(projection.source, "shared");
    assert_eq!(projection.files, ["llm/Qwen4-35B-A3B/mmproj-BF16.gguf"]);
    assert!(rows.iter().any(|a| a.kind == "projector"
        && !a.active
        && a.files == ["llm/unrelated/mmproj-BF16.gguf"]));
}

#[test]
fn missing_or_corrupt_shards_cannot_hide_a_complete_shared_copy() {
    let data = Fixture::new();
    data.put("local/llm/Qwen-00002-of-00002.gguf", b"GGUFsecond");
    data.put("shared/llm/Qwen-00001-of-00002.gguf", b"GGUFfirst");
    let rows = data.scan();
    let partial = item(&rows, "llm");
    assert!(!partial.ready);
    assert_eq!(partial.missing, ["llm/Qwen-00001-of-00002.gguf"]);
    data.put("shared/llm/Qwen-00002-of-00002.gguf", b"not a gguf");
    assert!(!item(&data.scan(), "llm").ready);
    data.put("shared/llm/Qwen-00002-of-00002.gguf", b"GGUFsecond");
    let rows = data.scan();
    let model = item(&rows, "llm");
    assert!(model.ready);
    assert_eq!(model.source, "shared");
    assert_eq!(model.files.len(), 2);
    assert_eq!(model.bytes, 19);
    assert!(!item(&rows, "projector").ready);
    data.put("local/llm/Qwen-00001-of-00002.gguf", b"GGUFfirst");
    assert_eq!(item(&data.scan(), "llm").source, "local");
}

#[test]
fn separate_projectors_and_visual_folders_are_not_text_models() {
    let data = Fixture::new();
    for dir in [
        "text_encoders",
        "clip",
        "diffusion_models",
        "loras",
        "upscale_models",
        "vae",
        "vae_approx",
        "latent_upscale_models",
        "model_patches",
        "plato_keys",
        "llm/plato_keys",
        "llm/text_encoders",
        "llm/clip",
        "audio_models/tts/PLATO_KEYS",
    ] {
        data.put(&format!("shared/{dir}/hidden.gguf"), b"GGUFsecret");
        data.put(&format!("shared/{dir}/ignore.safetensors"), b"visual");
    }
    data.put("shared/llm/mmproj-BF16.gguf", b"GGUFprojection");
    data.put("shared/llm/model.gguf.part", b"GGUFtruncated");
    let rows = data.scan();
    assert_eq!(rows.len(), 6);
    assert!(!item(&rows, "llm").ready);
    assert!(item(&rows, "projector").ready);
    assert!(!serde_json::to_string(&rows).unwrap().contains("hidden"));
    data.put("shared/llm/A/main.gguf", b"GGUFfirst");
    data.put("shared/llm/B/main.GGUF", b"GGUFsecond");
    let rows = data.scan();
    assert_eq!(
        rows.iter().filter(|v| v.kind == "llm" && v.ready).count(),
        2
    );
    assert!(rows
        .iter()
        .flat_map(|r| r.files.iter())
        .all(|p| !Path::new(p).is_absolute()));
}

#[test]
fn audio_cards_dials_and_breeze_have_disjoint_rows() {
    let data = Fixture::new();
    data.put(&format!("shared/{INDEX}/index.gguf"), b"GGUFindex");
    data.put(&format!("shared/{ASR}/asr.gguf"), b"GGUFasr");
    data.put(&format!("shared/{ALIGN}/align.gguf"), b"GGUFalign");
    data.put(&format!("local/{ALIGN}/mmproj.gguf"), b"GGUFignore");
    data.put("shared/dials/style.safetensors", b"dial");
    data.put("shared/refmods/k.safetensors", b"foo");
    data.put("shared/refmods/k.thumb.jpg", b"jpg");
    data.put("local/refmods/k.safetensors", b"card");
    data.put("shared/refmods/sub/sidecar.meta.json", b"{}");
    data.put("shared/audio_models/tts/breeze-tts-2/config.json", b"{}");
    let rows = data.scan();
    assert_eq!(rows.len(), 8);
    for kind in ["tts", "asr", "align", "dial"] {
        let v = item(&rows, kind);
        assert!(v.ready && v.source == "shared");
    }
    let card = item(&rows, "refmod");
    assert_eq!(card.source, "local");
    assert_eq!(card.files, ["refmods/k.safetensors"]);
    assert_eq!(card.bytes, 4);
    let breeze = item(&rows, "design");
    assert_eq!(breeze.source, "shared");
    assert!(!breeze.ready);
    assert_eq!(breeze.missing.len(), breeze::REQUIRED.len());
}

#[test]
fn only_selected_design_location_and_supported_extra_voices_are_ready() {
    let data = Fixture::new();
    let design = data.0.join("workbench/breeze-tts-2");
    let weights = data.0.join("shared/audio_models/tts/Extra");
    data.put("shared/audio_models/tts/Extra/demo.gguf", b"GGUFdemo");
    let mut selected = Selection::default();
    selected.voices.insert(weights);
    // Incomplete workbench must still list missing members, never create sparse GB tensors.
    data.put("workbench/breeze-tts-2/config.json", b"{}");
    let rows = inventory(
        &[data.0.join("local"), data.0.join("shared")],
        &selected,
        Some(&design),
    );
    assert_eq!(item(&rows, "design").source, "workbench");
    assert!(!item(&rows, "design").ready);
    assert!(rows
        .iter()
        .any(|r| r.kind == "tts" && r.name == "Extra" && r.ready));
    assert!(rows
        .iter()
        .any(|r| r.kind == "tts" && r.name == "IndexTTS2.5-GGUF" && !r.ready));
}

#[test]
fn bad_counts_and_zero_byte_files_are_bounded_and_not_ready() {
    let data = Fixture::new();
    for f in [
        "empty.gguf",
        "broken-00001-of-00000.gguf",
        "huge-00001-of-99999.gguf",
        "orphan-00002-of-65535.gguf",
    ] {
        let weight = data.put(
            &format!("local/llm/{f}"),
            if f == "empty.gguf" { b"" } else { b"GGUFbad" },
        );
        assert_eq!(prompt::gguf_size(&weight), None);
    }
    let items = data.scan();
    assert!(items.iter().all(|v| !v.ready && v.missing.len() <= 32));
}

#[cfg(any(unix, windows))]
#[test]
fn readonly_file_links_keep_names_but_credentials_are_excluded() {
    #[cfg(unix)]
    use std::os::unix::fs::symlink as link;
    #[cfg(windows)]
    use std::os::windows::fs::symlink_file as link;
    let data = Fixture::new();
    let blob = data.put("bucket/opaque-blob", b"GGUFsample");
    let hidden = data.put("shared/plato_keys/no.gguf", b"GGUFmust_not_surface");
    let llm = data.0.join("shared/llm");
    fs::create_dir_all(&llm).unwrap();
    if let Err(error) = link(&blob, llm.join("a.gguf")) {
        #[cfg(windows)]
        if error.raw_os_error() == Some(1314) {
            return;
        }
        panic!("symlink: {error}");
    }
    link(&hidden, llm.join("sensitive.gguf")).unwrap();
    let rows = data.scan();
    let model = item(&rows, "llm");
    assert!(model.ready);
    assert_eq!(model.files, ["llm/a.gguf"]);
    assert_eq!(model.bytes, 10);
    assert!(prompt::gguf_size(&llm.join("sensitive.gguf")).is_none());
    let json = serde_json::to_string(&rows).unwrap();
    assert!(!json.contains("opaque-blob") && !json.contains("sensitive"));
}

#[test]
fn nested_audio_and_llm_paths_match_their_physical_category() {
    let data = Fixture::new();
    for dir in [
        "audio_models/voice/Qwen3-ASR-1.7B-GGUF",
        "audio_models/voice/Qwen3-ForcedAligner-0.6B-GGUF",
        "audio_models/tts/vendor/IndexTTS2.5-GGUF",
        "llm/vendor/qwen",
    ] {
        data.put(&format!("shared/{dir}/model.gguf"), b"GGUFmodel");
    }
    data.put("shared/llm/vendor/qwen/mmproj.gguf", b"GGUFproj");
    data.put(
        "shared/audio_models/plato_keys/Qwen3-ASR-1.7B-GGUF/wrong.gguf",
        b"GGUFwrong",
    );
    data.put(
        "shared/audio_models/tts/vendor/breeze-tts-2/config.json",
        b"{}",
    );
    let rows = data.scan();
    for kind in ["asr", "align", "tts", "llm", "projector"] {
        let row = item(&rows, kind);
        assert!(row.ready && row.source == "shared");
        assert!(data.0.join("shared").join(&row.files[0]).is_file());
    }
    let design = item(&rows, "design");
    assert!(!design.ready && design.source == "shared");
    assert!(design
        .missing
        .iter()
        .all(|p| p.starts_with("audio_models/tts/vendor/breeze-tts-2/")));
}
