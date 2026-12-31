//! Studio-owned voice, subtitle and media assembly jobs. No desktop sidecar or local API.
use super::{kit::prompt_models, AppState};
use crate::error::{AppError, AppResult};
use crate::paths::AppPaths;
use crate::process::silent_tokio_cmd;
use crate::project::store::now_ms;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::process::Command;

pub(super) mod breeze;

pub(super) const CLONE: &str = "audio_models/tts/IndexTTS2.5-GGUF";
pub(super) const ASR: &str = "audio_models/Qwen3-ASR-1.7B-GGUF";
pub(super) const ALIGN: &str = "audio_models/Qwen3-ForcedAligner-0.6B-GGUF";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStatus {
    runtime: bool,
    clone: bool,
    pub(super) clone_models: Vec<VoiceModel>,
    pub(super) design: bool,
    pub(super) design_runtime: bool,
    pub(super) design_dir: Option<PathBuf>,
    asr: bool,
    align: bool,
    clone_dir: Option<PathBuf>,
    pub(super) asr_dir: Option<PathBuf>,
    pub(super) align_dir: Option<PathBuf>,
    ffmpeg: bool,
}

fn runtime(paths: &AppPaths) -> Option<PathBuf> {
    let bin = if cfg!(windows) {
        "audiocpp_cli.exe"
    } else {
        "audiocpp_cli"
    };
    let base = paths.root_dir.join("tools/audio");
    if base.join(bin).is_file() {
        return Some(base.join(bin));
    }
    let mut bins: Vec<_> = fs::read_dir(base)
        .ok()?
        .flatten()
        .map(|e| e.path().join(bin))
        .filter(|p| p.is_file())
        .collect();
    bins.sort();
    bins.pop()
}

// The model picker must not enumerate user key storage, including through a link.
fn allowed_model_path(path: &Path) -> bool {
    prompt_models::permitted(path)
}

fn audio_weight(path: &Path) -> bool {
    prompt_models::safe_name(path)
        && !prompt_models::projector(path)
        && prompt_models::gguf_size(path).is_some()
}

fn has_weight(dir: &Path) -> bool {
    allowed_model_path(dir)
        && fs::read_dir(dir).is_ok_and(|rd| rd.flatten().any(|e| audio_weight(&e.path())))
}

// Search only the expected audio category and one vendor level. Keep a
// complete model in one directory, including all GGUF shards and sidecars.
pub(super) fn audio_folders(root: &Path, category: &str) -> Vec<PathBuf> {
    let mut folders = prompt_models::subdirs(&root.join(category));
    for i in 0..folders.len() {
        let children = prompt_models::subdirs(&folders[i]);
        folders.extend(children);
    }
    folders
}

pub(super) fn named_folders(root: &Path, model: &str) -> Vec<PathBuf> {
    let (category, name) = model.rsplit_once('/').expect("audio model category");
    audio_folders(root, category)
        .into_iter()
        .filter(|dir| {
            dir.file_name()
                .is_some_and(|s| s.eq_ignore_ascii_case(std::ffi::OsStr::new(name)))
        })
        .collect()
}

// Empty local folders must not hide working shared weights.
fn resolve_audio(primary: &Path, shared: Option<&Path>, model: &str) -> Option<PathBuf> {
    std::iter::once(primary)
        .chain(shared)
        .flat_map(|root| named_folders(root, model))
        .find(|dir| has_weight(dir))
}

// Inspect only the bounded metadata prefix. Never read tensor payloads to populate a picker.
fn embedded_spec(path: &Path) -> Option<serde_json::Value> {
    use std::io::{BufReader, Read};
    fn number<const N: usize>(r: &mut impl Read) -> Option<[u8; N]> {
        let mut raw = [0; N];
        r.read_exact(&mut raw).ok()?;
        Some(raw)
    }
    fn size(r: &mut impl Read) -> Option<u64> {
        Some(u64::from_le_bytes(number(r)?))
    }
    fn string(r: &mut impl Read, max: u64) -> Option<String> {
        let len = size(r)?;
        if len > max {
            return None;
        }
        let mut bytes = vec![0; len as usize];
        r.read_exact(&mut bytes).ok()?;
        String::from_utf8(bytes).ok()
    }
    fn skip(r: &mut impl Read, len: u64) -> Option<()> {
        if len > 4_194_304 {
            return None;
        }
        (std::io::copy(&mut r.take(len), &mut std::io::sink()).ok()? == len).then_some(())
    }
    let mut r = BufReader::new(fs::File::open(path).ok()?.take(4_194_304));
    if number::<4>(&mut r)? != *b"GGUF" || !matches!(u32::from_le_bytes(number(&mut r)?), 2 | 3) {
        return None;
    }
    let _tensors = size(&mut r)?;
    let count = size(&mut r)?.min(256);
    let mut family = None;
    let mut spec = None;
    for _ in 0..count {
        let key = string(&mut r, 1024)?;
        let kind = u32::from_le_bytes(number(&mut r)?);
        if kind == 8 && key == "audiocpp.model_spec.json" {
            spec = serde_json::from_str::<serde_json::Value>(&string(&mut r, 1_048_576)?).ok();
            if spec.as_ref().and_then(|s| s["family"].as_str()).is_some() || family.is_some() {
                break;
            }
        } else if kind == 8 && key == "audiocpp.model_spec.family" {
            family = Some(string(&mut r, 128)?);
            if spec.is_some() {
                break;
            }
        } else {
            let (element, n) = if kind == 9 {
                (u32::from_le_bytes(number(&mut r)?), size(&mut r)?)
            } else {
                (kind, 1)
            };
            if element == 8 {
                if n > 8192 {
                    return None;
                }
                for _ in 0..n {
                    let len = size(&mut r)?;
                    skip(&mut r, len)?;
                }
            } else {
                let width = match element {
                    0 | 1 | 7 => 1,
                    2 | 3 => 2,
                    4 | 5 | 6 => 4,
                    10..=12 => 8,
                    _ => return None,
                };
                skip(&mut r, n.checked_mul(width)?)?;
            }
        }
    }
    let mut spec = spec.filter(|s| s.is_object())?;
    if spec["family"].is_null() {
        spec["family"] = family?.into();
    }
    Some(spec)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VoiceModel {
    pub(super) id: String,
    pub(super) family: String,
    languages: Vec<String>,
    options: Vec<String>,
    reference_required: bool,
    #[serde(skip)]
    pub(super) dir: PathBuf,
}

impl VoiceModel {
    fn supports(&self, name: &str) -> bool {
        self.options.iter().any(|s| s == name)
    }
    fn from_spec(dir: PathBuf, spec: &serde_json::Value) -> Option<Self> {
        let id = dir.file_name()?.to_str()?.to_owned();
        let family = spec["family"].as_str()?.trim().to_ascii_lowercase();
        if family.is_empty()
            || family.len() > 80
            || !family
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return None;
        }
        let tasks = spec["tasks"].as_array()?;
        if !tasks.iter().any(|t| t == "clone" || t == "clon") {
            return None;
        }
        let mut reference_required = family == "cosyvoice3";
        let mut options = Vec::new();
        if let Some(entries) = spec["options"]["request"].as_array() {
            for entry in entries {
                let Some(key) = entry["name"].as_str() else {
                    continue;
                };
                if key == "reference_text" && entry["required"] == true {
                    reference_required = true;
                }
                if matches!(
                    key,
                    "language"
                        | "emotion_vector"
                        | "emotion_alpha"
                        | "duration_scale"
                        | "seed"
                        | "use_emotion_text"
                        | "emotion_text"
                        | "use_random_emotion"
                        | "reference_text"
                        | "instruct"
                        | "template_name"
                        | "ultimate_clone"
                ) {
                    options.push(key.to_owned());
                }
            }
        }
        let languages = spec["languages"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str())
            .filter(|s| s.len() <= 24 && s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic))
            .map(str::to_owned)
            .collect();
        Some(Self {
            id,
            family,
            languages,
            options,
            reference_required,
            dir,
        })
    }
}

fn offline_cloners(data: &[u8]) -> Option<Vec<String>> {
    let info: serde_json::Value = serde_json::from_slice(data).ok()?;
    let loaders = info["loaders"].as_object()?;
    Some(
        loaders
            .iter()
            .filter_map(|(name, loader)| {
                let modes = loader["tasks"]["clon"].as_array()?;
                modes.iter().any(|m| m == "offline").then(|| name.clone())
            })
            .collect(),
    )
}

// The Windows client and cloud services may ship different audio.cpp builds.
// Query capabilities once per process without loading models or probing the GPU.
async fn supported_voices(cli: &Path) -> &'static [String] {
    static FAMILIES: tokio::sync::OnceCell<Vec<String>> = tokio::sync::OnceCell::const_new();
    FAMILIES
        .get_or_init(|| async {
            let mut cmd = silent_tokio_cmd(cli);
            cmd.args(["--list-loaders", "--json"]);
            if let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(4), cmd.output()).await {
                if out.status.success() {
                    if let Some(names) = offline_cloners(&out.stdout) {
                        return names;
                    }
                }
            }
            // Older bundled engines predate --list-loaders and support IndexTTS.
            vec!["index_tts2".into()]
        })
        .await
}

fn discover_voices(
    primary: &Path,
    shared: Option<&Path>,
    runtime: Option<&Path>,
    families: &[String],
) -> Vec<VoiceModel> {
    let mut voices: Vec<VoiceModel> = vec![];
    // Keep the original IndexTTS2.5 flow for old exports without embedded metadata.
    let index_spec = runtime
        .and_then(Path::parent)
        .map(|p| p.join("model_specs/index_tts2.json"))
        .filter(|p| p.metadata().is_ok_and(|m| m.len() <= 1_048_576))
        .and_then(|p| fs::read(p).ok())
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .filter(|s| s["family"] == "index_tts2")
        .unwrap_or_else(|| serde_json::json!({"family":"index_tts2","tasks":["clone"]}));
    for root in std::iter::once(primary).chain(shared) {
        for dir in audio_folders(root, "audio_models/tts") {
            let Some(id) = dir.file_name().and_then(|s| s.to_str()) else { continue };
            if id.eq_ignore_ascii_case("breeze-tts-2")
                || voices.iter().any(|v| v.id.eq_ignore_ascii_case(id))
            {
                continue;
            }
            let Ok(files) = fs::read_dir(&dir) else {
                continue;
            };
            let Some(file) = files
                .flatten()
                .filter(|e| audio_weight(&e.path()))
                .min_by_key(|e| {
                    let name = e.file_name().to_string_lossy().to_ascii_lowercase();
                    (!name.contains("q8_0"), !name.contains("f16"), name)
                })
            else {
                continue;
            };
            let spec = embedded_spec(&file.path());
            let Some(spec) = spec.as_ref().or_else(|| {
                id.eq_ignore_ascii_case("IndexTTS2.5-GGUF")
                    .then_some(&index_spec)
            }) else {
                continue;
            };
            if let Some(model) =
                VoiceModel::from_spec(dir, spec).filter(|m| families.contains(&m.family))
            {
                voices.push(model);
            }
        }
    }
    voices.sort_by_key(|m| {
        (
            !m.id.eq_ignore_ascii_case("IndexTTS2.5-GGUF"),
            m.id.to_ascii_lowercase(),
        )
    });
    voices
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct VoiceOptions {
    model: String,
    reference_text: String,
    language: String,
    emotion_text: String,
    emotion_vector: Option<[f64; 8]>,
    emotion_alpha: Option<f64>,
    duration_scale: Option<f64>,
    seed: Option<u32>,
    random_emotion: bool,
    style: String,
}

fn clip_window(start: Option<f64>, end: Option<f64>, duration: f64) -> AppResult<(f64, f64)> {
    let start = start.unwrap_or(0.);
    let stop = end.unwrap_or((start + 30.).min(duration));
    if !start.is_finite()
        || !stop.is_finite()
        || start < 0.
        || stop <= start
        || stop - start > 30.0001
    {
        return Err(AppError::msg(
            "参考区间的结束时间必须晚于开始时间，最长 30 秒",
        ));
    }
    if !duration.is_finite() || duration <= 0. || start >= duration || stop > duration + 0.1 {
        return Err(AppError::msg("参考区间超出素材时长，请重新选择起止时间"));
    }
    Ok((start, stop.min(duration) - start))
}

fn clone_args(model: &VoiceModel, voice: &VoiceOptions, text: &str) -> AppResult<Vec<String>> {
    let transcript = voice.reference_text.trim();
    let emotion = voice.emotion_text.trim();
    let style = voice.style.trim();
    if [text, transcript, emotion, style]
        .iter()
        .any(|s| s.contains('\0'))
        || transcript.chars().count() > 1000
        || emotion.chars().count() > 200
        || style.chars().count() > 200
    {
        return Err(AppError::msg(
            "参考原文最多 1000 字，情绪或风格说明最多 200 字，不能包含空字符",
        ));
    }
    if model.reference_required && transcript.is_empty() {
        return Err(AppError::msg(
            "此音色模型需要参考人声对应的文字，请填写所选区间的原文",
        ));
    }
    let mut args = vec![
        "--task".to_owned(),
        "clon".into(),
        "--family".into(),
        model.family.clone(),
        "--voice-ref".into(),
        "input.wav".into(),
    ];
    if !transcript.is_empty() {
        args.extend(["--reference-text".into(), transcript.into()]);
    }
    if !voice.language.is_empty() && voice.language != "auto" {
        if !model.supports("language") || !model.languages.contains(&voice.language) {
            return Err(AppError::msg("当前配音模型不支持所选语言，请改为自动"));
        }
        args.extend(["--language".into(), voice.language.clone()]);
    }
    let option = |args: &mut Vec<String>, key: &str, value: String| -> AppResult<()> {
        if !model.supports(key) {
            return Err(AppError::msg(
                "当前配音模型未声明此情绪或风格参数，请切回默认模式",
            ));
        }
        args.extend(["--request-option".into(), format!("{key}={value}")]);
        Ok(())
    };
    if let Some(vector) = &voice.emotion_vector {
        let sum = vector.iter().sum::<f64>();
        if !emotion.is_empty()
            || vector
                .iter()
                .any(|v| !v.is_finite() || !(0.0..=1.0).contains(v))
            || sum <= 0.0
            || sum > 1.000001
        {
            return Err(AppError::msg(
                "情绪描述与情绪向量只能选一种，八项强度总和应大于 0 且不超过 1",
            ));
        }
        let values = vector
            .iter()
            .map(f64::to_string)
            .collect::<Vec<_>>()
            .join(",");
        option(&mut args, "emotion_vector", format!("[{values}]"))?;
    } else if !emotion.is_empty() {
        if model.supports("use_emotion_text") {
            option(&mut args, "use_emotion_text", "true".into())?;
        }
        option(&mut args, "emotion_text", emotion.into())?;
    }
    if let Some(alpha) = voice.emotion_alpha {
        if !(0.0..=1.0).contains(&alpha) {
            return Err(AppError::msg("情绪强度应在 0 到 1 之间"));
        }
        option(&mut args, "emotion_alpha", alpha.to_string())?;
    }
    if voice.random_emotion {
        option(&mut args, "use_random_emotion", "true".into())?;
    }
    if let Some(scale) = voice.duration_scale {
        if !(0.5..=2.0).contains(&scale) {
            return Err(AppError::msg("配音时长倍率应在 0.5 到 2 之间"));
        }
        option(&mut args, "duration_scale", scale.to_string())?;
    }
    if let Some(seed) = voice.seed {
        if !model.supports("seed") {
            return Err(AppError::msg(
                "所选模型没有提供配音随机种子，请清空种子后重试",
            ));
        }
        args.extend(["--seed".into(), seed.to_string()]);
    }
    let mut effective_text = text.to_owned();
    if model.family == "voxcpm2" {
        args.extend([
            "--session-option".into(),
            "voxcpm2.audiovae_encoder_sample_capacity=512000".into(),
        ]);
    }
    if !style.is_empty() {
        if model.family == "cosyvoice3" && model.supports("instruct") {
            if style.contains("<|endofprompt|>") {
                return Err(AppError::msg("风格说明请直接填写自然语言"));
            }
            args.extend(["--request-option".into(), "template_name=instruct".into()]);
            option(
                &mut args,
                "instruct",
                format!("You are a helpful assistant. {style}<|endofprompt|>"),
            )?;
        } else if model.family == "voxcpm2"
            && (model.supports("reference_text") || model.supports("ultimate_clone"))
        {
            if style.chars().count() > 100 {
                return Err(AppError::msg("VoxCPM2 风格说明最多 100 字"));
            }
            let style = style.trim_matches(['(', ')', '（', '）', ' ']);
            if !style.is_empty() {
                effective_text = format!("({style}) {text}");
            }
        } else {
            return Err(AppError::msg("当前模型不支持风格说明，请清空后重试"));
        }
    }
    args.extend(["--text".into(), effective_text]);
    args.extend(
        [
            "--out",
            "voice.wav",
            "--out-format",
            "pcm16",
            "--text-chunk-size",
            "150",
            "--text-chunk-mode",
            "default",
        ]
        .map(str::to_owned),
    );
    Ok(args)
}

async fn library(state: &AppState) -> Option<PathBuf> {
    let configured = state.config.read().await.comfyui_models_dir.clone()?;
    super::kit::shared_library(&state.paths.root_dir, &configured)
}

pub async fn status(state: &AppState, shared: Option<&Path>) -> AudioStatus {
    let paths = &state.paths;
    let find = |model| resolve_audio(&paths.models_dir, shared, model);
    let cli = runtime(paths);
    let clone_models = if let Some(bin) = cli.as_deref() {
        let families = supported_voices(bin).await;
        discover_voices(&paths.models_dir, shared, Some(bin), families)
    } else {
        Vec::new()
    };
    let clone_dir = clone_models.first().map(|v| v.dir.clone());
    let asr_dir = find(ASR);
    let align_dir = find(ALIGN);
    let design_dir = breeze::resolve(&paths.models_dir, shared);
    AudioStatus {
        runtime: cli.is_some(),
        clone: clone_dir.is_some(),
        clone_models,
        design: design_dir.is_some(),
        design_runtime: breeze::runtime(paths, shared).is_some(),
        design_dir,
        asr: asr_dir.is_some(),
        align: align_dir.is_some(),
        clone_dir,
        asr_dir,
        align_dir,
        ffmpeg: paths.ffmpeg_bin.is_file() && paths.ffprobe_bin.is_file(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioMediaRequest {
    action: String,
    #[serde(default)]
    source: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    instruction: String,
    #[serde(default)]
    seed: Option<u32>,
    #[serde(default)]
    clip_start: Option<f64>,
    #[serde(default)]
    clip_end: Option<f64>,
    #[serde(default)]
    voice: VoiceOptions,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StudioMediaResult {
    action: String,
    created_at: i64,
    file: String,
    subtitle: Option<String>,
    text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    instruction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    seed: Option<u32>,
}

pub async fn list_studio_media(state: &AppState) -> AppResult<Vec<StudioMediaResult>> {
    let mut records = vec![];
    let root = state.paths.outputs_dir.join("studio");
    if !root.is_dir() {
        return Ok(records);
    }
    for e in fs::read_dir(root)?.flatten() {
        let path = e.path();
        if !e.file_type().is_ok_and(|ty| ty.is_dir()) {
            continue;
        }
        let meta = path.join("result.json");
        if !meta.symlink_metadata().is_ok_and(|m| m.is_file()) {
            continue;
        }
        if let Ok(data) = fs::read(meta) {
            if let Ok(mut entry) = serde_json::from_slice::<StudioMediaResult>(&data) {
                let valid = |rel: &str| {
                    state
                        .paths
                        .resolve_safe_rel_path(rel)
                        .is_ok_and(|p| p.parent() == Some(path.as_path())
                            && p.symlink_metadata().is_ok_and(|m| m.is_file()))
                };
                let file = Path::new(&entry.file);
                let matches_type = match entry.action.as_str() {
                    "clone" | "design" => file.ends_with("voice.wav"),
                    "asr" => file.ends_with("transcript.txt"),
                    "mv" => file.extension().and_then(|s| s.to_str())
                        .is_some_and(|e| ["mp4", "mkv", "mov", "webm", "avi"].iter().any(|ext| e.eq_ignore_ascii_case(ext))),
                    _ => false,
                };
                if matches_type && valid(&entry.file) {
                    entry.subtitle = entry.subtitle.filter(|s| Path::new(s).ends_with("captions.srt") && valid(s));
                    records.push(entry);
                }
            }
        }
    }
    records.sort_by_key(|r| std::cmp::Reverse(r.created_at));
    records.truncate(60);
    Ok(records)
}

const STILL: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp"];
const VIDEO: &[&str] = &["mp4", "mov", "webm", "avi", "mkv"];
const AUDIO: &[&str] = &["mp3", "wav", "flac", "aac", "m4a", "ogg"];

pub(super) fn input(paths: &AppPaths, rel: &str, visual: bool) -> AppResult<PathBuf> {
    let normalized = rel.replace('\\', "/");
    let path = paths.resolve_safe_rel_path(&normalized)?;
    let extension = ext(&path);
    let valid = VIDEO.contains(&extension.as_str())
        || if visual {
            STILL.contains(&extension.as_str())
        } else {
            AUDIO.contains(&extension.as_str())
        };
    if !valid
        || !path.is_file()
        || !["outputs/", "projects/"]
            .iter()
            .any(|prefix| normalized.starts_with(prefix))
    {
        return Err(AppError::msg("素材缺失或格式不支持，请重新选择"));
    }
    let canonical = path.canonicalize()?;
    if ![&paths.outputs_dir, &paths.projects_dir]
        .iter()
        .any(|base| base.canonicalize().is_ok_and(|d| canonical.starts_with(d)))
    {
        return Err(AppError::msg("请将素材导入 Studio 后使用"));
    }
    Ok(path)
}

pub(super) fn is_still(path: &Path) -> bool {
    STILL.contains(&ext(path).as_str())
}

fn ext(p: &Path) -> String {
    p.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}

pub(super) async fn execute(
    state: &AppState,
    cmd: &mut Command,
    label: &str,
) -> AppResult<Vec<u8>> {
    let task = cmd.kill_on_drop(true).output();
    tokio::pin!(task);
    let mut interval = tokio::time::interval(Duration::from_millis(300));
    loop {
        tokio::select! {
            res=&mut task=>{
                let out=res.map_err(|e|AppError::msg(format!("{label}启动失败，检查整合包依赖。{e}")))?;
                if !out.status.success(){
                    let msg=String::from_utf8_lossy(&out.stderr);
                    let reason=msg.lines().rev().find(|s|!s.trim().is_empty()).unwrap_or("请检查素材和模型是否完整");
                    return Err(AppError::msg(format!("{label}失败，{}",reason.chars().take(240).collect::<String>())));
                }
                return Ok(out.stdout);
            },
            _=interval.tick()=> if state.render_ctrl.is_cancelled(){return Err(AppError::msg("任务已停止"))}
        }
    }
}

fn timestamp(ms: u64) -> String {
    format!(
        "{:02}:{:02}:{:02},{:03}",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

#[derive(Deserialize)]
struct Word {
    start_sample: u64,
    end_sample: u64,
    word: String,
}

// The native CLI and the Chenyu wrapper write an array. The XGC wrapper
// preserves the source sample rate alongside word_timestamps.
fn parse_word_timestamps(data: &[u8]) -> Option<Vec<Word>> {
    #[derive(Deserialize)]
    struct TimedWords {
        sample_rate: f64,
        word_timestamps: Vec<Word>,
    }
    let data = data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(data);
    if data.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
        return serde_json::from_slice(data).ok();
    }
    let TimedWords { sample_rate, mut word_timestamps } = serde_json::from_slice(data).ok()?;
    if !(1.0..=768_000.0).contains(&sample_rate) || sample_rate.fract() != 0.0 {
        return None;
    }
    if sample_rate != 16_000.0 {
        let rate = sample_rate as u128;
        let normalize = |n: u64| u64::try_from((u128::from(n) * 16_000 + rate / 2) / rate).ok();
        for word in &mut word_timestamps {
            word.start_sample = normalize(word.start_sample)?;
            word.end_sample = normalize(word.end_sample)?;
        }
    }
    Some(word_timestamps)
}

// The ASR input is normalized to 16 kHz, including video sources.
fn subtitles(words: &[Word]) -> String {
    let mut out = String::new();
    let (mut start, mut end, mut index) = (0, 0, 1);
    let mut line = String::new();
    for w in words {
        let text = w.word.trim();
        if text.is_empty() || w.end_sample <= w.start_sample {
            continue;
        }
        let a = w.start_sample / 16;
        let b = w.end_sample / 16;
        if !line.is_empty() && (a > end + 650 || b > start + 5000 || line.chars().count() >= 24) {
            out += &format!(
                "{index}\r\n{} --> {}\r\n{line}\r\n\r\n",
                timestamp(start),
                timestamp(end)
            );
            line.clear();
            index += 1;
        }
        if line.is_empty() {
            start = a;
        }
        if line.ends_with(|c: char| c.is_ascii_alphanumeric())
            && text.starts_with(|c: char| c.is_ascii_alphanumeric())
        {
            line.push(' ');
        }
        line.push_str(text);
        end = b.max(a + 1);
    }
    if !line.is_empty() {
        out += &format!(
            "{index}\r\n{} --> {}\r\n{line}\r\n\r\n",
            timestamp(start),
            timestamp(end)
        );
    }
    out
}

async fn voice(
    state: &AppState,
    req: &StudioMediaRequest,
    src: &Path,
    dir: &Path,
    result: &mut StudioMediaResult,
) -> AppResult<()> {
    let paths = &state.paths;
    let cli =
        runtime(paths).ok_or_else(|| AppError::msg("缺少 tools/audio 运行时，请检查整合包"))?;
    let clone = req.action == "clone";
    let shared = library(state).await;
    let text = req.text.trim();
    if clone && !(1..=1000).contains(&text.chars().count()) {
        return Err(AppError::msg("请输入 1 到 1000 字配音文案"));
    }
    let (weight, args) = if clone {
        let families = supported_voices(&cli).await;
        let voices = discover_voices(&paths.models_dir, shared.as_deref(), Some(&cli), families);
        let model = voices.iter().find(|v| {
            if req.voice.model.is_empty() { v.id.eq_ignore_ascii_case("IndexTTS2.5-GGUF") } else { v.id == req.voice.model }
        }).ok_or_else(|| AppError::msg(format!("未找到所选配音模型。请在模型中心关联共享模型库，确认 {CLONE} 或已选声音模型的全部 GGUF 分片可读，再重新检测。")))?;
        (
            model.dir.clone(),
            Some(clone_args(model, &req.voice, text)?),
        )
    } else {
        let weight = resolve_audio(&paths.models_dir, shared.as_deref(), ASR).ok_or_else(|| {
            AppError::msg(format!(
                "未找到语音识别模型，请检查共享模型库的 {ASR} 目录，补齐全部 GGUF 分片并重新检测。"
            ))
        })?;
        (weight, None)
    };
    let clip = if clone || req.clip_start.is_some() || req.clip_end.is_some() {
        let info = crate::media::ffmpeg::probe_video(paths, src).await?;
        if !info.has_audio {
            return Err(AppError::msg(
                "所选素材不含音轨，请选择带有人声的音频或视频",
            ));
        }
        Some(clip_window(
            req.clip_start,
            req.clip_end,
            info.duration_sec,
        )?)
    } else {
        None
    };
    let align = resolve_audio(&paths.models_dir, shared.as_deref(), ALIGN);
    if state.supervisor.connection_info().await.is_some() {
        state.supervisor.free_vram().await?;
    }
    let audio = dir.join("input.wav");
    let mut ff = silent_tokio_cmd(&paths.ffmpeg_bin);
    ff.args(["-v", "error", "-nostdin"]);
    if let Some((start, _)) = clip {
        ff.arg("-ss").arg(format!("{start:.6}"));
    }
    ff.arg("-i").arg(src).args([
        "-map",
        "0:a:0",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
    ]);
    if let Some((_, length)) = clip {
        ff.arg("-t").arg(format!("{length:.6}"));
    }
    ff.arg(&audio);
    execute(state, &mut ff, "提取声音").await?;
    let mut cmd = silent_tokio_cmd(cli);
    cmd.current_dir(dir)
        .arg("--model")
        .arg(weight)
        .args(["--backend", "cuda"]);
    if let Some(args) = args {
        cmd.args(args);
        execute(state, &mut cmd, "音色配音").await?;
        result.file += "voice.wav";
        result.text = text.into();
    } else {
        cmd.args([
            "--task",
            "asr",
            "--family",
            "qwen3_asr",
            "--audio",
            "input.wav",
            "--text",
            "",
            "--text-out",
            "transcript.txt",
        ]);
        if let Some(align) = &align {
            cmd.args([
                "--words-out",
                "words.json",
                "--request-option",
                "return_timestamps=true",
                "--request-option",
                "clamp_timestamps_to_audio=true",
                "--session-option",
            ])
            .arg(format!("qwen3_asr.forced_aligner_path={}", align.display()))
            .args([
                "--request-option",
                "audio_chunk_mode=fixed",
                "--request-option",
                "audio_chunk_duration_sec=15",
            ]);
        }
        execute(state, &mut cmd, "语音识别").await?;
        result.text = fs::read_to_string(dir.join("transcript.txt"))?
            .trim_start_matches('\u{feff}')
            .trim()
            .into();
        if result.text.is_empty() {
            return Err(AppError::msg("没有识别到语音，请选择人声清晰的音视频"));
        }
        if align.is_some() {
            if let Ok(words) = fs::read(dir.join("words.json")) {
                if let Some(tokens) = parse_word_timestamps(&words) {
                    let srt = subtitles(&tokens);
                    if !srt.is_empty() {
                        fs::write(dir.join("captions.srt"), format!("\u{feff}{srt}"))?;
                        result.subtitle = Some(format!("{}captions.srt", result.file));
                    }
                }
            }
        }
        result.file += "transcript.txt";
    }
    Ok(())
}

pub async fn run_studio_media(
    state: &AppState,
    request: StudioMediaRequest,
) -> AppResult<StudioMediaResult> {
    let label = match request.action.as_str() {
        "clone" => "音色配音",
        "design" => "音色设计",
        "asr" => "语音转字幕",
        _ => return Err(AppError::msg("未知音视频操作")),
    };
    let src = if request.action == "design" {
        breeze::validate(&request)?;
        None
    } else {
        Some(input(&state.paths, &request.source, false)?)
    };
    if state.render_ctrl.is_busy() {
        return Err(AppError::msg("请等当前任务完成后再开始"));
    }
    let _guard = state.render_ctrl.acquire_gpu(label).await;
    let start = now_ms();
    let id = uuid::Uuid::new_v4().simple().to_string();
    let base = state.paths.outputs_dir.join("studio");
    fs::create_dir_all(&base)?;
    let dir = base.join(&id);
    fs::create_dir(&dir)?;
    let mut result = StudioMediaResult {
        action: request.action.clone(),
        created_at: start,
        file: format!("outputs/studio/{id}/"),
        subtitle: None,
        text: String::new(),
        instruction: None,
        seed: None,
    };
    let run = async {
        if let Some(src) = src.as_deref() {
            voice(state, &request, src, &dir, &mut result).await?;
        } else {
            breeze::design(state, &request, &dir, &mut result).await?;
        }
        if fs::metadata(state.paths.resolve_safe_rel_path(&result.file)?)?.len() == 0 {
            return Err(AppError::msg("没有生成有效的结果文件"));
        }
        fs::write(dir.join("result.json"), serde_json::to_vec_pretty(&result)?)?;
        Ok(result)
    }
    .await;
    // Remove only temporary files from this job, never imported media or models.
    for name in ["input.wav", "words.json"] {
        let _ = fs::remove_file(dir.join(name));
    }
    if run.is_err() && !dir.join("result.json").is_file() {
        for name in ["voice.wav", "transcript.txt", "captions.srt"] {
            let _ = fs::remove_file(dir.join(name));
        }
        let _ = fs::remove_dir(&dir);
    }
    run
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_word_formats_produce_matching_subtitles() {
        let native = br#"[{"word":"Hello","start_sample":4000,"end_sample":24000}]"#;
        let wrapped = br#"{"sample_rate":16000.0,"word_timestamps":[
            {"word":"Hello","start_sample":4000,"end_sample":24000}
        ]}"#;
        let resampled = br#"{"sample_rate":48000,"word_timestamps":[
            {"word":"Hello","start_sample":12000,"end_sample":72000}
        ]}"#;
        for data in [native.as_slice(), wrapped.as_slice(), resampled.as_slice()] {
            let words = parse_word_timestamps(data).unwrap();
            assert_eq!(subtitles(&words), "1\r\n00:00:00,250 --> 00:00:01,500\r\nHello\r\n\r\n");
        }
    }

    #[test]
    fn malformed_or_empty_word_data_does_not_create_subtitles() {
        for data in [
            r#"{"sample_rate":0,"word_timestamps":[]}"#,
            r#"{"sample_rate":16000,"word_timestamps":"invalid"}"#,
            r#"{"sample_rate":1,"word_timestamps":[{"word":"x","start_sample":0,"end_sample":18446744073709551615}]}"#,
            r#"[{"word":"x","start_sample":0}]"#,
        ] {
            assert!(parse_word_timestamps(data.as_bytes()).is_none());
        }
        let empty = br#"{"sample_rate":16000,"word_timestamps":[]}"#;
        assert!(subtitles(&parse_word_timestamps(empty).unwrap()).is_empty());
    }

    #[test]
    fn srt_uses_normalized_samples_and_splits_at_pauses() {
        let words = vec![
            Word {
                start_sample: 1600,
                end_sample: 8000,
                word: "早".into(),
            },
            Word {
                start_sample: 8000,
                end_sample: 16000,
                word: "安".into(),
            },
            Word {
                start_sample: 32000,
                end_sample: 40000,
                word: "你好".into(),
            },
        ];
        let s = subtitles(&words);
        assert!(s.contains("00:00:00,100 --> 00:00:01,000\r\n早安"));
        assert!(s.contains("2\r\n00:00:02,000 --> 00:00:02,500\r\n你好"));
        assert!(subtitles(&[]).is_empty());
    }
}

#[cfg(test)]
mod audio_library_tests {
    use super::*;

    fn fixture_spec(dir: &Path, spec: &serde_json::Value) {
        fs::create_dir_all(dir).unwrap();
        let mut bytes = b"GGUF".to_vec();
        bytes.extend(3u32.to_le_bytes());
        bytes.extend(0u64.to_le_bytes());
        bytes.extend(2u64.to_le_bytes());
        for (key, value) in [
            ("general.name", "fixture".to_owned()),
            ("audiocpp.model_spec.json", spec.to_string()),
        ] {
            bytes.extend((key.len() as u64).to_le_bytes());
            bytes.extend(key.as_bytes());
            bytes.extend(8u32.to_le_bytes());
            bytes.extend((value.len() as u64).to_le_bytes());
            bytes.extend(value.as_bytes());
        }
        fs::write(dir.join("model.gguf"), bytes).unwrap();
    }

    #[test]
    fn clone_picker_requires_supported_loader_task_and_readable_weights() {
        let root = std::env::temp_dir().join(format!("tela_tts_test_{}", uuid::Uuid::new_v4()));
        let local = root.join("local");
        let shared = root.join("shared");
        let families = offline_cloners(
            br#"{"loaders":{
            "index_tts2":{"tasks":{"clon":["offline"]}},
            "cosyvoice3":{"tasks":{"tts":["offline"],"clon":["offline"]}},
            "other":{"tasks":{"clon":["streaming"]}},
            "asr":{"tasks":{"asr":["offline"]}}
        }}"#,
        )
        .unwrap();
        assert_eq!(families.len(), 2);
        let tts = shared.join("audio_models/tts");
        fs::create_dir_all(local.join(CLONE)).unwrap();
        fs::write(local.join(CLONE).join("broken.gguf"), b"").unwrap();
        fs::create_dir_all(shared.join(CLONE)).unwrap();
        fs::write(shared.join(CLONE).join("old.gguf"), b"GGUFtest").unwrap();
        for (name, family, task) in [
            ("Cosy 中文", "cosyvoice3", "clone"),
            ("Streaming", "other", "clone"),
            ("TTS only", "index_tts2", "tts"),
            ("No loader", "unknown", "clone"),
        ] {
            fixture_spec(
                &tts.join(name),
                &serde_json::json!({"family":family,"tasks":[task]}),
            );
        }
        let voices = discover_voices(&local, Some(&shared), None, &families);
        assert_eq!(voices.len(), 2);
        assert_eq!(voices[0].dir, shared.join(CLONE));
        assert_eq!(voices[1].id, "Cosy 中文");
        assert!(voices[1].reference_required);
        assert!(clone_args(&voices[1], &VoiceOptions::default(), "test").is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn voice_legacy_payload_and_reference_window_are_bounded() {
        let old: StudioMediaRequest =
            serde_json::from_str(r#"{"action":"clone","source":"outputs/a.mp4","text":"hello"}"#)
                .unwrap();
        assert!(old.voice.model.is_empty());
        assert_eq!(
            clip_window(old.clip_start, old.clip_end, 50.).unwrap(),
            (0., 30.)
        );
        assert_eq!(clip_window(Some(38.), None, 50.).unwrap(), (38., 12.));
        assert_eq!(clip_window(Some(2.5), Some(4.), 12.).unwrap(), (2.5, 1.5));
        for (a, b) in [
            (-1., 3.),
            (0., 31.),
            (3., 3.),
            (5., 2.),
            (45., 52.),
            (f64::NAN, 12.),
        ] {
            assert!(clip_window(Some(a), Some(b), 50.).is_err());
        }
    }

    #[test]
    fn voice_emotion_modes_are_exclusive_and_limited_to_model_options() {
        let model = VoiceModel::from_spec(
            PathBuf::from("Index"),
            &serde_json::json!({
                "family":"index_tts2","tasks":["clone"],"languages":["zh"],
                "options":{"request":[{"name":"language"},{"name":"use_emotion_text"},
                    {"name":"emotion_text"},{"name":"emotion_vector"},{"name":"emotion_alpha"},
                    {"name":"duration_scale"},{"name":"seed"}]}
            }),
        )
        .unwrap();
        let mut voice: VoiceOptions = serde_json::from_str(
            r#"{"model":"Index","language":"zh","emotionText":"轻松","emotionAlpha":0.7}"#,
        )
        .unwrap();
        let args = clone_args(&model, &voice, "你好").unwrap();
        for arg in [
            "use_emotion_text=true",
            "emotion_text=轻松",
            "emotion_alpha=0.7",
            "--language",
            "zh",
        ] {
            assert!(args.iter().any(|v| v == arg));
        }
        voice.emotion_vector = Some([0.5, 0., 0., 0., 0., 0., 0., 0.5]);
        assert!(clone_args(&model, &voice, "你好").is_err());
        voice.emotion_text.clear();
        let args = clone_args(&model, &voice, "你好").unwrap();
        assert!(args
            .iter()
            .any(|v| v == "emotion_vector=[0.5,0,0,0,0,0,0,0.5]"));
        voice.emotion_vector = Some([0.5; 8]);
        assert!(clone_args(&model, &voice, "你好").is_err());
        voice.emotion_vector = None;
        voice.random_emotion = true;
        assert!(clone_args(&model, &voice, "你好").is_err());
        voice.random_emotion = false;
        voice.seed = Some(0);
        voice.duration_scale = Some(1.25);
        let args = clone_args(&model, &voice, "你好").unwrap();
        assert!(args.iter().any(|v| v == "duration_scale=1.25"));
        assert!(args.windows(2).any(|v| v == ["--seed", "0"]));
        voice.duration_scale = Some(2.1);
        assert!(clone_args(&model, &voice, "你好").is_err());
        voice.duration_scale = None;
        voice.language = "unknown".to_owned();
        assert!(clone_args(&model, &voice, "你好").is_err());
    }

    #[test]
    fn reference_text_and_style_use_family_specific_flags() {
        let model = |family| {
            VoiceModel::from_spec(
                PathBuf::from("Model"),
                &serde_json::json!({
                    "family": family,"tasks":["clone"],"options":{"request":[
                        {"name":"instruct"},{"name":"reference_text","required":true}]}
                }),
            )
            .unwrap()
        };
        let voice = VoiceOptions {
            reference_text: "早安".into(),
            style: "缓慢".into(),
            ..Default::default()
        };
        let args = clone_args(&model("cosyvoice3"), &voice, "你好").unwrap();
        assert!(args.iter().any(|s| s == "template_name=instruct"));
        assert!(args
            .iter()
            .any(|s| s == "instruct=You are a helpful assistant. 缓慢<|endofprompt|>"));
        assert!(!args.iter().any(|s| s.contains("voxcpm2.")));
        let args = clone_args(&model("voxcpm2"), &voice, "你好").unwrap();
        assert!(args.iter().any(|s| s == "(缓慢) 你好"));
        assert!(args
            .iter()
            .any(|s| s == "voxcpm2.audiovae_encoder_sample_capacity=512000"));
        assert!(clone_args(&model("f5_tts"), &voice, "你好").is_err());
    }

    #[test]
    fn nested_comfyui_audio_uses_the_same_directories_for_detection_and_loading() {
        let root = std::env::temp_dir().join(format!("tela_nested_{}", uuid::Uuid::new_v4()));
        let local = root.join("local");
        let shared = root.join("Comfy UI/models");
        for model in [ASR, ALIGN, CLONE] {
            let (category, name) = model.rsplit_once('/').unwrap();
            let model_dir = shared.join(category).join("供应商").join(name);
            fs::create_dir_all(&model_dir).unwrap();
            fs::write(model_dir.join("audio.gguf"), b"GGUFmodel").unwrap();
            fs::create_dir_all(local.join(model)).unwrap();
            fs::write(local.join(model).join(".partial.gguf"), b"GGUFhidden").unwrap();
            let linked = super::super::kit::shared_library(&root, r#" "Comfy UI" "#).unwrap();
            assert_eq!(linked, shared);
            assert_eq!(resolve_audio(&local, Some(&linked), model), Some(model_dir));
            assert!(resolve_audio(&local, None, model).is_none());
        }
        let voices = discover_voices(&local, Some(&shared), None, &["index_tts2".into()]);
        assert_eq!(voices.len(), 1);
        assert_eq!(voices[0].dir, shared.join("audio_models/tts/供应商/IndexTTS2.5-GGUF"));
        let design = shared.join("audio_models/tts/供应商/breeze-tts-2");
        fs::create_dir_all(&design).unwrap();
        assert_eq!(named_folders(&shared, breeze::MODEL), vec![design]);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn audio_models_use_independent_roots_and_ignore_empty_weights() {
        let root = std::env::temp_dir().join(format!("tela_audio_test_{}", uuid::Uuid::new_v4()));
        let local = root.join("local");
        let shared = root.join("共享 模型库");
        for model in [CLONE, ASR, ALIGN] {
            fs::create_dir_all(local.join(model)).unwrap();
            fs::create_dir_all(shared.join(model)).unwrap();
            fs::write(local.join(model).join("partial.gguf"), b"").unwrap();
            fs::write(shared.join(model).join("model.GGUF"), b"GGUFtest").unwrap();
            assert_eq!(resolve_audio(&local, None, model), None);
            assert_eq!(
                resolve_audio(&local, Some(&shared), model),
                Some(shared.join(model))
            );
        }
        fs::write(local.join(ASR).join("local.gguf"), b"GGUFtest").unwrap();
        assert_eq!(
            resolve_audio(&local, Some(&shared), ASR),
            Some(local.join(ASR))
        );
        assert_eq!(
            resolve_audio(&local, Some(&shared), ALIGN),
            Some(shared.join(ALIGN))
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn incomplete_audio_shards_and_projectors_do_not_hide_a_shared_library() {
        let root = std::env::temp_dir().join(format!("tela_audio_parts_{}", uuid::Uuid::new_v4()));
        let local = root.join("local");
        let shared = root.join("shared");
        for model in [CLONE, ASR, ALIGN] {
            let dir = local.join(model);
            fs::create_dir_all(&dir).unwrap();
            fs::create_dir_all(shared.join(model)).unwrap();
            fs::write(dir.join("mmproj.gguf"), b"GGUFprojection").unwrap();
            fs::write(dir.join("invalid.gguf"), b"<html>").unwrap();
            fs::write(dir.join("model-00002-of-00002.gguf"), b"GGUF2").unwrap();
            fs::write(shared.join(model).join("full.gguf"), b"GGUFfull").unwrap();
            assert_eq!(resolve_audio(&local, None, model), None);
            assert_eq!(
                resolve_audio(&local, Some(&shared), model),
                Some(shared.join(model))
            );
            fs::write(dir.join("model-00001-of-00002.gguf"), b"GGUF1").unwrap();
            assert_eq!(resolve_audio(&local, Some(&shared), model), Some(dir));
        }
        fs::remove_dir_all(root).unwrap();
    }
}
