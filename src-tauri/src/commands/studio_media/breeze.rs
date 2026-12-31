//! Breeze TTS 2, design-only. The worker is compiled into Studio. Model roots never supply a command.
use super::{
    allowed_model_path, library, silent_tokio_cmd, AppError, AppPaths, AppResult, AppState,
    StudioMediaRequest, StudioMediaResult,
};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::io::AsyncWriteExt;

pub(in crate::commands) const MODEL: &str = "audio_models/tts/breeze-tts-2";
pub(in crate::commands) const REQUIRED: &[(&str, u64)] = &[
    ("config.json", 10_161),
    ("generation_config.json", 251),
    ("model.safetensors.index.json", 109_004),
    ("special_tokens_map.json", 886),
    ("tokenizer_config.json", 1_157_960),
    ("tokenizer.json", 33_386_945),
    ("model-00001-of-00002.safetensors", 4_961_989_890),
    ("model-00002-of-00002.safetensors", 2_004_567_152),
    ("audio_tokenizer/config.json", 2_336),
    ("audio_tokenizer/configuration.json", 76),
    ("audio_tokenizer/model.safetensors", 682_293_092),
    ("audio_tokenizer/preprocessor_config.json", 234),
];

const WORKER: &str = include_str!("../../../../tools/breeze/design.py");
const DEFAULT_SEED: u32 = 42;

fn readable(path: &Path, size: u64) -> bool {
    if !allowed_model_path(path)
        || !path
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() == size)
    {
        return false;
    }
    let mut header = [0; 9];
    if fs::File::open(path)
        .and_then(|mut f| f.read_exact(&mut header))
        .is_err()
    {
        return false;
    }
    if path.extension().is_some_and(|s| s == "safetensors") {
        let length = u64::from_le_bytes(header[..8].try_into().unwrap());
        header[8] == b'{' && (2..=100_000_000).contains(&length) && length < size - 8
    } else {
        header.iter().copied().find(|c| !c.is_ascii_whitespace()) == Some(b'{')
    }
}

fn complete(dir: &Path) -> bool {
    allowed_model_path(dir)
        && REQUIRED
            .iter()
            .all(|(name, size)| readable(&dir.join(name), *size))
}

pub(super) fn resolve(primary: &Path, shared: Option<&Path>) -> Option<PathBuf> {
    shared
        .into_iter()
        .chain([primary])
        .flat_map(|root| super::named_folders(root, MODEL))
        .chain(cfg!(windows).then(|| PathBuf::from("D:/BreezeTTS/weights/breeze-tts-2")))
        .find(|dir| complete(dir))
}

pub(super) struct Runtime {
    root: PathBuf,
    python: PathBuf,
}

fn trusted_file(root: &Path, file: &Path) -> bool {
    file.canonicalize().is_ok_and(|real| {
        real.starts_with(root) && real.metadata().is_ok_and(|m| m.is_file() && m.len() > 0)
    })
}

fn find_runtime(root: &Path, primary: &Path, shared: Option<&Path>) -> Option<Runtime> {
    let real = root.canonicalize().ok()?;
    let models = std::iter::once(primary)
        .chain(shared)
        .filter_map(|p| p.canonicalize().ok())
        .collect::<Vec<_>>();
    // An application may have a linked tools tree. Its protected root must never resolve to the shared library.
    if models.iter().any(|m| real.starts_with(m)) || !allowed_model_path(root) {
        return None;
    }
    for name in [
        "web/tts_engine.py",
        "breeze_infer/runtime.py",
        "breeze_infer/templates.py",
        "models/breeze.py",
        "models/breeze_config.py",
        "models/fast_streaming.py",
        "models/t5gemma2_compat.py",
        "runtime/venv/pyvenv.cfg",
    ] {
        let file = root.join(name);
        if !trusted_file(&real, &file)
            || models
                .iter()
                .any(|m| file.canonicalize().is_ok_and(|p| p.starts_with(m)))
        {
            return None;
        }
    }
    let env = root.join("runtime/venv");
    let python = env.join(if cfg!(windows) {
        "Scripts/python.exe"
    } else {
        "bin/python"
    });
    let exe = python.canonicalize().ok()?;
    // A normal Linux venv has bin/python -> /usr/bin/python3.x. Launch via the venv path.
    let system_python = cfg!(target_os = "linux")
        && exe
            .parent()
            .is_some_and(|dir| dir == Path::new("/usr/bin") || dir == Path::new("/usr/local/bin"))
        && exe
            .file_name()?
            .to_str()?
            .strip_prefix("python3")
            .is_some_and(|v| v.chars().all(|c| c.is_ascii_digit() || c == '.'));
    if !exe.is_file()
        || models.iter().any(|m| exe.starts_with(m))
        || (!exe.starts_with(&real) && !system_python)
    {
        return None;
    }
    let site = if cfg!(windows) {
        env.join("Lib/site-packages")
    } else {
        let lib = env.join("lib");
        if !lib.canonicalize().ok()?.starts_with(&real) {
            return None;
        }
        fs::read_dir(lib)
            .ok()?
            .flatten()
            .find(|e| {
                e.file_name().to_string_lossy().starts_with("python3.")
                    && e.path().join("site-packages").is_dir()
            })?
            .path()
            .join("site-packages")
    };
    for dep in [
        "torch",
        "qwen_tts",
        "transformers",
        "numpy",
        "safetensors",
        "accelerate",
    ] {
        if !trusted_file(&real, &site.join(dep).join("__init__.py")) {
            return None;
        }
    }
    Some(Runtime {
        root: root.to_owned(),
        python,
    })
}

pub(super) fn runtime(paths: &AppPaths, shared: Option<&Path>) -> Option<Runtime> {
    let portable = paths.root_dir.join("tools/breeze");
    find_runtime(&portable, &paths.models_dir, shared).or_else(|| {
        if cfg!(windows) {
            find_runtime(Path::new("D:/BreezeTTS"), &paths.models_dir, shared)
        } else {
            None
        }
    })
}

pub(super) fn validate(req: &StudioMediaRequest) -> AppResult<()> {
    if !req.source.trim().is_empty()
        || req.clip_start.is_some()
        || req.clip_end.is_some()
        || !req.voice.reference_text.trim().is_empty()
    {
        return Err(AppError::msg(
            "音色设计仅使用文字描述，请移除参考音频和参考原文，或切换到音色配音。",
        ));
    }
    if !(1..=200).contains(&req.text.trim().chars().count()) || req.text.contains('\0') {
        return Err(AppError::msg(
            "请填写 1 到 200 字的试音台词，建议用一两句自然的对白。",
        ));
    }
    if !(1..=500).contains(&req.instruction.trim().chars().count())
        || req.instruction.contains('\0')
    {
        return Err(AppError::msg("请用 1 到 500 字描述音色、语速和情绪。"));
    }
    Ok(())
}

fn failure(code: Option<i32>) -> AppError {
    AppError::msg(match code {
        Some(11) => "Breeze 模型配置或分片清单与受支持的版本不符，请检查模型目录并恢复原版文件。",
        Some(12) => "音色设计运行时缺少依赖，请修复 tools/breeze 中的专用 Python 环境。",
        Some(13) => {
            "音色设计需要支持 CUDA 的 NVIDIA 显卡，建议显存 16 GB。请检查显卡驱动与运行时。"
        }
        Some(14) => "音色设计显存不足，请释放显存后重试，或切换到显存更大的算力端。",
        Some(15) => "Breeze 加载失败，请核对两份权重分片、音频分词器和专用运行时版本。",
        Some(16) => "试音没有生成有效的人声，请缩短台词并保持音色描述与台词语种一致。",
        Some(17) => "试音文件写入失败，请检查成品输出目录的权限和可用空间。",
        _ => "音色设计进程异常退出，请检查运行时、内存和显存。",
    })
}

pub(super) async fn design(
    state: &AppState,
    req: &StudioMediaRequest,
    dir: &Path,
    result: &mut StudioMediaResult,
) -> AppResult<()> {
    let shared = library(state).await;
    let run = runtime(&state.paths, shared.as_deref()).ok_or_else(|| {
        AppError::msg(
            "音色设计需要独立的 Breeze TTS 2 运行时，请在当前算力端安装 tools/breeze 并重新检测。",
        )
    })?;
    let model = resolve(&state.paths.models_dir, shared.as_deref()).ok_or_else(|| {
        AppError::msg(format!(
            "未找到完整的 Breeze TTS 2，请在模型中心关联共享模型，补齐 {MODEL} 内的两片权重、配置和 audio_tokenizer。"
        ))
    })?;
    let seed = req.seed.unwrap_or(DEFAULT_SEED);
    let packet = serde_json::to_vec(&serde_json::json!({
        "text":req.text.trim(), "instruction":req.instruction.trim(), "seed":seed,
        "model":model, "output":dir.join("voice.wav"),
    }))?;
    if state.supervisor.connection_info().await.is_some() {
        state.supervisor.free_vram().await?;
    }
    if state.render_ctrl.is_cancelled() {
        return Err(AppError::msg("任务已停止"));
    }
    let mut cmd = silent_tokio_cmd(run.python);
    cmd.current_dir(run.root)
        .args(["-I", "-B", "-X", "utf8", "-c", WORKER])
        .env_clear()
        .env(
            "PATH",
            if cfg!(windows) {
                r"C:\Windows\System32;C:\Windows"
            } else {
                "/usr/bin:/bin"
            },
        )
        .env("HF_HUB_OFFLINE", "1")
        .env("TRANSFORMERS_OFFLINE", "1")
        .env("HF_HUB_DISABLE_TELEMETRY", "1")
        .env("TOKENIZERS_PARALLELISM", "false")
        .env("HF_HOME", state.paths.cache_dir.join("breeze/hf"))
        .env("TORCH_HOME", state.paths.cache_dir.join("breeze/torch"))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for key in [
        "SystemRoot",
        "WINDIR",
        "TEMP",
        "TMP",
        "TMPDIR",
        "CUDA_VISIBLE_DEVICES",
        "NVIDIA_VISIBLE_DEVICES",
        "LD_LIBRARY_PATH",
    ] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    configure_worker_cache(&mut cmd, &state.paths.cache_dir);
    let mut child = cmd.spawn().map_err(|_| failure(Some(12)))?;
    let mut stdin = child.stdin.take().ok_or_else(|| failure(Some(12)))?;
    stdin
        .write_all(&packet)
        .await
        .map_err(|_| failure(Some(12)))?;
    drop(stdin);
    let limit = tokio::time::sleep(Duration::from_secs(600));
    tokio::pin!(limit);
    let mut poll = tokio::time::interval(Duration::from_millis(250));
    loop {
        tokio::select! {
            status=child.wait()=> {
                let status=status?;
                if !status.success() {return Err(failure(status.code()));}
                break;
            }
            _=poll.tick()=> if state.render_ctrl.is_cancelled() {
                let _=child.kill().await;
                return Err(AppError::msg("任务已停止"));
            },
            _=&mut limit=> {
                let _=child.kill().await;
                return Err(AppError::msg("音色设计等待超过 10 分钟，已停止。请检查显卡和模型读取速度。"));
            }
        }
    }
    result.file += "voice.wav";
    result.text = req.text.trim().to_owned();
    result.instruction = Some(req.instruction.trim().to_owned());
    result.seed = Some(seed);
    Ok(())
}

// PyTorch calls getpass.getuser() at import time even with an explicit
// cache directory. Windows has no pwd fallback in an empty environment.
fn configure_worker_cache(cmd: &mut tokio::process::Command, cache: &Path) {
    cmd.env("USER", "studio")
        .env("TORCHINDUCTOR_CACHE_DIR", cache.join("breeze/inductor"));
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn isolated_worker_supplies_a_cache_identity_without_inheriting_credentials() {
        let mut cmd = tokio::process::Command::new("python");
        cmd.env_clear();
        let cache = Path::new("cache");
        configure_worker_cache(&mut cmd, cache);
        let vars: std::collections::HashMap<_, _> = cmd.as_std().get_envs()
            .filter_map(|(k,v)| v.map(|s| (k.to_string_lossy(), s.to_os_string())))
            .collect();
        assert_eq!(vars.len(), 2);
        assert_eq!(vars["USER"], "studio");
        assert_eq!(vars["TORCHINDUCTOR_CACHE_DIR"], cache.join("breeze/inductor").as_os_str());
    }

    #[test]
    fn design_has_no_reference_and_preserves_seed_zero() {
        let mut data = json!({"action":"design","text":"早安","instruction":"自然女声","seed":0});
        let request =
            |data: &serde_json::Value| serde_json::from_value::<StudioMediaRequest>(data.clone());
        assert_eq!(request(&data).unwrap().seed, Some(0));
        assert!(validate(&request(&data).unwrap()).is_ok());
        for (field, value) in [
            ("source", json!("outputs/test.wav")),
            ("clipStart", json!(0)),
            ("voice", json!({"referenceText":"sample"})),
            ("instruction", json!("   ")),
            ("text", json!("a".repeat(201))),
            ("instruction", json!("a".repeat(501))),
        ] {
            let mut bad = data.clone();
            bad[field] = value;
            assert!(validate(&request(&bad).unwrap()).is_err());
        }
        data["seed"] = json!(-1);
        assert!(request(&data).is_err());
    }

    #[test]
    fn design_history_is_backward_compatible() {
        let mut old = json!({"action":"clone","createdAt":42,"file":"outputs/studio/old/voice.wav","subtitle":null,"text":"早安"});
        let parsed: StudioMediaResult = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), old);
        old["action"] = json!("design");
        old["instruction"] = json!("自然女声");
        old["seed"] = json!(u32::MAX);
        let parsed: StudioMediaResult = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), old);
    }

    #[test]
    fn missing_tokenizer_or_shard_and_protected_paths_are_rejected() {
        let dir = std::env::temp_dir().join(format!("studio_breeze_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("plato_keys")).unwrap();
        assert!(!allowed_model_path(&dir.join("plato_keys")));
        assert!(!complete(&dir));
        let test = dir.join("sample.safetensors");
        let mut bytes = 2u64.to_le_bytes().to_vec();
        bytes.extend_from_slice(b"{}00");
        fs::write(&test, bytes).unwrap();
        assert!(readable(&test, 12));
        assert!(!readable(&test, 13));
        assert!(REQUIRED
            .iter()
            .any(|(key, _)| *key == "audio_tokenizer/model.safetensors"));
        assert_eq!(
            REQUIRED
                .iter()
                .filter(|(key, _)| key.starts_with("model-"))
                .count(),
            2
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
