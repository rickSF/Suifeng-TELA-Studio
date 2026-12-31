//! 教程配置、Studio 音频状态与本地提示词优化。

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::commands::AppState;
use crate::error::{AppError, AppResult};

const DEFAULT_QUARK_URL: &str = "https://pan.quark.cn/s/8d8d11832367";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KitTutorial {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub desc: String,
    pub url: String,
    #[serde(default)]
    pub tag: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct KitManifest {
    quark_url: Option<String>,
    tutorials: Option<Vec<KitTutorial>>,
    llama_server: Option<String>,
    llm_model: Option<String>,
    llm_mmproj: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KitStatus {
    pub root_dir: String,
    pub quark_url: String,
    pub tutorials: Vec<KitTutorial>,
    pub audio: super::studio_media::AudioStatus,
    pub llama_ready: bool,
    pub h3_guides: bool,
    pub llama_server_path: Option<String>,
    pub llm_model_path: Option<String>,
    pub llm_mmproj_path: Option<String>,
    pub llm_model_name: Option<String>,
    pub llm_dir: String,
    pub model_assets: Vec<model_assets::ModelAsset>,
}

mod image_prompt;
mod magi_prompt;
pub use image_prompt::ImageContext;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptOptimizeResponse {
    pub image_count: usize,
    pub text: String,
    pub model: String,
    pub elapsed_ms: u64,
}

pub fn default_tutorials() -> Vec<KitTutorial> {
    vec![
        KitTutorial {
            id: "feishu".into(),
            title: "Tela 整合包保姆级图文教程".into(),
            desc: "建议收藏：安装、模型下载、快速创作、导演台、常见问题持续更新。".into(),
            url: "https://ncn23j3mkzrg.feishu.cn/wiki/UUW8w5whgiMYSTkBz0DcVuQ2nZd".into(),
            tag: "飞书文档".into(),
        },
        KitTutorial {
            id: "bili-v8".into(),
            title: "Tela V8 整合包保姆级教程".into(),
            desc: "解压即用完整流程 + 详细教程文档配套讲解。".into(),
            url: "https://www.bilibili.com/video/BV1D8SszhEyQ/".into(),
            tag: "B 站视频".into(),
        },
        KitTutorial {
            id: "bili-3g".into(),
            title: "Tela 整合包（最低 3G 显卡可用 + Agent Skills）".into(),
            desc: "低显存显卡上手路径，以及用 Agent 操作整合包的 Skills 用法。".into(),
            url: "https://www.bilibili.com/video/BV1jNC1zUEbT/".into(),
            tag: "B 站视频".into(),
        },
        KitTutorial {
            id: "bili-v6".into(),
            title: "Tela 整合包 V6 版本教程".into(),
            desc: "二采放大、故事板、自动提示词优化 + 最低 3G 显卡可用。".into(),
            url: "https://www.bilibili.com/video/BV1qtUpzAEwn/".into(),
            tag: "B 站视频".into(),
        },
    ]
}

fn load_manifest(root: &Path) -> KitManifest {
    let p = root.join("kit-config.json");
    std::fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str::<KitManifest>(s.trim_start_matches('\u{feff}')).ok())
        .unwrap_or_default()
}

fn resolve_manifest_path(root: &Path, raw: &str) -> PathBuf {
    let s = raw.trim();
    let p = Path::new(s);
    if p.is_absolute() {
        p.to_path_buf()
    } else {
        root.join(s)
    }
}

// Relative paths from portable kit configurations are relative to the kit,
// even if the audio worker or llama.cpp runs in a different directory.
pub(super) fn shared_library(root: &Path, raw: &str) -> Option<PathBuf> {
    let raw = raw.trim().trim_matches('"').trim();
    if raw.is_empty() || raw.eq_ignore_ascii_case("off") {
        return None;
    }
    let path = resolve_manifest_path(root, raw);
    // Keep an offline root in the diagnostic "searched" list. No files
    // become eligible until the library is actually mounted.
    crate::paths::shared_model_root(path.to_str()?).or_else(|| (!path.exists()).then_some(path))
}

fn find_llama_server(root: &Path, manifest: &KitManifest) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(p) = manifest.llama_server.as_deref() {
        candidates.push(resolve_manifest_path(root, p));
    }
    #[cfg(windows)]
    let exe = "llama-server.exe";
    #[cfg(not(windows))]
    let exe = "llama-server";
    candidates.push(root.join("tools").join("llama").join(exe));
    candidates.push(root.join("runtime").join("llama").join(exe));
    candidates.into_iter().find(|p| p.is_file())
}

pub(super) mod prompt_models;
mod model_assets;

pub async fn get_kit_status(state: &AppState) -> AppResult<KitStatus> {
    let root = &state.paths.root_dir;
    let manifest = load_manifest(root);
    let tutorials = manifest
        .tutorials
        .clone()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(default_tutorials);
    let llama = find_llama_server(root, &manifest);
    let files = prompt_models::discover(state, &manifest).await;
    // Reuse the exact shared root snapshot used to select the prompt pair.
    let shared = files.searched.get(1).and_then(|dir| dir.parent());
    let audio = super::studio_media::status(state, shared).await;
    let model_assets = model_assets::discover(&files, &audio).await?;
    let model = files.model;
    Ok(KitStatus {
        root_dir: root.to_string_lossy().to_string(),
        quark_url: manifest
            .quark_url
            .clone()
            .unwrap_or_else(|| DEFAULT_QUARK_URL.to_string()),
        tutorials,
        audio,
        model_assets,
        h3_guides: super::h3::guides_available(&state.paths.root_dir),
        llama_ready: llama.is_some() && model.is_some(),
        llama_server_path: llama.map(|p| p.to_string_lossy().to_string()),
        llm_model_path: model.as_ref().map(|p| p.to_string_lossy().to_string()),
        llm_mmproj_path: files.projection.as_ref().map(|p| p.to_string_lossy().to_string()),
        llm_model_name: model
            .as_ref()
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().to_string()),
        llm_dir: files.dir.to_string_lossy().to_string(),
    })
}

struct LlamaRuntime {
    child: Option<Child>,
    port: Option<u16>,
    key: Option<String>,
    job: Option<crate::tela::job_object::WinJobObject>,
}

static LLAMA: Lazy<Mutex<LlamaRuntime>> = Lazy::new(|| {
    Mutex::new(LlamaRuntime {
        child: None,
        port: None,
        key: None,
        job: None,
    })
});

fn tail_file(path: &Path, max_bytes: u64) -> String {
    let Ok(mut f) = File::open(path) else {
        return String::new();
    };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(max_bytes);
    let _ = f.seek(SeekFrom::Start(start));
    let mut buf = Vec::new();
    let _ = f.read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).to_string()
}

fn pick_free_port() -> AppResult<u16> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| AppError::msg(format!("分配本地端口失败: {e}")))?;
    let port = listener
        .local_addr()
        .map_err(|e| AppError::msg(format!("读取本地端口失败: {e}")))?
        .port();
    drop(listener);
    Ok(port)
}

fn kill_child(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

async fn stop_llama() {
    let mut guard = LLAMA.lock().await;
    if let Some(mut child) = guard.child.take() {
        kill_child(&mut child);
    }
    guard.port = None;
    guard.key = None;
    guard.job = None;
}

async fn ensure_llama_started(
    root: &Path,
    server: &Path,
    model: &Path,
    mmproj: Option<&Path>,
) -> AppResult<u16> {
    let key = format!(
        "{}|{}|{}",
        server.display(),
        model.display(),
        mmproj.map(|p| p.display().to_string()).unwrap_or_default()
    );
    let mut guard = LLAMA.lock().await;
    if let (Some(port), Some(k)) = (guard.port, guard.key.clone()) {
        if k == key {
            if let Some(child) = guard.child.as_mut() {
                if child.try_wait().ok().flatten().is_none() {
                    return Ok(port);
                }
            }
        }
    }
    if let Some(mut child) = guard.child.take() {
        kill_child(&mut child);
    }
    guard.port = None;
    guard.key = None;
    guard.job = None;

    let port = pick_free_port()?;
    let log_dir = root.join("data").join("logs");
    let _ = std::fs::create_dir_all(&log_dir);
    let log_path = log_dir.join(format!("kit-llama-{port}.log"));
    let log_file = File::create(&log_path)
        .map_err(|e| AppError::msg(format!("创建 llama 日志失败: {e}")))?;
    let log_err = log_file
        .try_clone()
        .map_err(|e| AppError::msg(format!("克隆 llama 日志句柄失败: {e}")))?;

    let mut cmd = Command::new(server);
    cmd.current_dir(server.parent().unwrap_or(root));
    cmd.arg("-m")
        .arg(model)
        .arg("-c")
        .arg(if mmproj.is_some() { "8192" } else { "4096" })
        .arg("--parallel")
        .arg("1")
        .arg("-ngl");
    // The 35B GGUF shards together exceed a 24 GiB card. Allow llama.cpp
    // to choose the layer split using free memory at launch, including mmproj.
    if model.file_name().and_then(|v| v.to_str()).is_some_and(|v| v.starts_with("Qwen4-35B-")) {
        cmd.args(["auto", "--fit", "on", "--fit-target", "2048", "--no-warmup"]);
    } else {
        cmd.arg("99");
    }
    cmd.arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .arg("--no-webui")
        .arg("--no-reasoning-preserve");
    if let Some(mm) = mmproj {
        cmd.arg("--mmproj").arg(mm);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_err));
    let mut child = cmd
        .spawn()
        .map_err(|e| AppError::msg(format!("启动本地提示词模型失败: {e}")))?;

    let job = crate::tela::job_object::WinJobObject::new();
    if let Some(j) = &job { j.assign_pid(child.id()); }
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|e| AppError::msg(format!("初始化 HTTP 客户端失败: {e}")))?;
    let health = format!("http://127.0.0.1:{port}/health");
    let deadline = Instant::now() + Duration::from_secs(150);
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            let tail = tail_file(&log_path, 4000);
            return Err(AppError::msg(format!(
                "本地提示词模型启动失败（退出码 {status}）。\n{}",
                tail.trim()
            )));
        }
        if Instant::now() > deadline {
            kill_child(&mut child);
            let tail = tail_file(&log_path, 4000);
            return Err(AppError::msg(format!(
                "本地提示词模型加载超时（150 秒）。\n{}",
                tail.trim()
            )));
        }
        if let Ok(resp) = client.get(&health).send().await {
            if resp.status().is_success() {
                guard.child = Some(child);
                guard.port = Some(port);
                guard.key = Some(key);
                guard.job = job;
                return Ok(port);
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

fn build_system_prompt(kind: &str, action: &str, language: &str) -> String {
    let target_lang = if action == "translate" || language == "en" {
        "English"
    } else {
        "简体中文"
    };
    let kind_hint = match kind {
        "ideogram" => "这是 Ideogram 4.6 图像提示词：擅长海报/排版/文字设计/插画，请明确主体、构图、配色、材质、印刷/插画风格与画面内文字（如需画面文字，用双引号写清）。",
        _ => "这是 H3 静帧图像提示词：请写清主体、构图/机位、光线、镜头、材质与画面细节，追求真实摄影或电影质感。",
    };
    format!(
        "你是一名专业 AI 视觉提示词工程师，正在优化用户输入。{kind_hint}\n\
任务：{action_desc}\n\
输出语言：{target_lang}。\n\
要求：\n\
1. 只输出优化后的最终提示词正文，不要解释、不要标题、不要 Markdown 代码块。\n\
2. 保留原提示词的核心意图与已有约束，不要擅自改变人物数量、服装、色系或敏感设定。\n\
3. 用自然、具体、可执行的描述扩写细节；避免空泛堆砌形容词和重复词。\n\
4. 仅按用户选定的{target_lang}输出描述，画面中指定的原文和对白保留原语种。短指令可简短回答，不增添未要求的人物或情节。",
        action_desc = match action {
            "polish" => "润色：在不改变原意的前提下让描述更准确、更有画面感，结构更清晰。",
            "translate" => "翻译并优化：把中文描述转成自然、地道的英文视觉提示词，可补充合理细节但不能改变原意。",
            _ => "扩写：在保留原意的基础上补充构图、光线、材质、镜头、氛围和细节。",
        }
    )
}

fn image_language_ok(text: &str, chinese: bool) -> bool {
    static LITERALS: once_cell::sync::Lazy<regex::Regex> = once_cell::sync::Lazy::new(|| {
        regex::Regex::new(r#"(?is)<d>.*?</d>|“[^”]*”|"[^"]*"|「[^」]*」|<[^>]+>"#).unwrap()
    });
    let prose = LITERALS.replace_all(text, "");
    let han = prose.chars().filter(|ch| ('\u{3400}'..='\u{9fff}').contains(ch)).count();
    let latin = prose.chars().filter(|ch| ch.is_ascii_alphabetic()).count();
    if chinese { han > 0 && latin <= 12 * han + 24 } else { latin > 0 && han == 0 }
}

async fn ensure_image_language(
    port: u16, text: String, action: &str, language: &str,
) -> AppResult<String> {
    let zh = action != "translate" && language == "zh";
    if image_language_ok(&text, zh) {
        return Ok(text);
    }
    // Correct only the already grounded description. No second interpretation of the input.
    let lang = if zh { "简体中文" } else { "English" };
    let instruction = format!("只将以下图像提示词的叙述改写成{lang}，保留人物数量、物体位置、颜色、编辑范围、引号内文字和对白。不要添加细节、标题或说明，仅返回 JSON 的 prompt 字段。");
    let fixed = super::h3::structured(
        port, &instruction, serde_json::json!(text), &["prompt".into()], 1100,
    ).await?;
    let result = clean_llm_output(fixed["prompt"].as_str().unwrap_or_default());
    if !image_language_ok(&result, zh) {
        return Err(AppError::msg("优化结果没有使用所选语言，已保留原文。请重试或切换输出语言。"));
    }
    Ok(result)
}

#[test]
fn image_language_preserves_literal_text_and_checks_description() {
    assert!(!image_language_ok("A white boat with a sign reading “一帆风顺”", true));
    assert!(image_language_ok("A white boat with a sign reading “一帆风顺”", false));
    assert!(image_language_ok("白色小船停在写有「HELLO」的码头旁。", true));
    assert!(!image_language_ok("白色小船停在写有「HELLO」的码头旁。", false));
}

fn clean_llm_output(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if let Some(start) = s.find("```") {
        if let Some(end) = s.rfind("```") {
            if end > start + 3 {
                let inner = &s[start + 3..end];
                let inner = inner.strip_prefix("text").or_else(|| inner.strip_prefix("markdown")).unwrap_or(inner);
                s = inner.trim().to_string();
            }
        }
    }
    // 去掉部分模型偏爱的标题前缀
    for prefix in [
        "优化后的提示词：",
        "优化后的提示词:",
        "最终提示词：",
        "最终提示词:",
        "提示词：",
        "提示词:",
        "Prompt:",
        "Optimized prompt:",
    ] {
        if s.starts_with(prefix) {
            s = s[prefix.len()..].trim().to_string();
        }
    }
    s.trim().to_string()
}

/// Called while holding the prompt or GPU lock.
pub(super) async fn local_llm(state: &AppState, vision: bool) -> AppResult<(u16, PathBuf)> {
    let root = state.paths.root_dir.clone();
    let manifest = load_manifest(&root);
    let server = find_llama_server(&root, &manifest).ok_or_else(|| {
        AppError::msg(
            "未找到本地提示词模型运行时（llama-server.exe）。请从夸克网盘下载完整整合包，或在「使用教程」中查看下载地址。",
        )
    })?;
    let files = prompt_models::discover(state, &manifest).await;
    let model = files.model.ok_or_else(|| {
        let dirs = files.searched.iter().map(|p| p.display().to_string()).collect::<Vec<_>>().join("\n");
        AppError::msg(format!(
            "未找到提示词 GGUF 主模型。请在「模型中心 → 零复制共享模型目录」关联包含 llm 子目录的模型库，或将主模型放入包内 models/llm。\n已检查以下目录\n{dirs}"
        ))
    })?;
    let projection = if vision {
        Some(files.projection.as_deref().ok_or_else(|| AppError::msg(format!(
            "未找到读图模型。请将与当前 GGUF 主模型匹配的 mmproj 文件放入同一目录后重试。\n{}",
            files.dir.display()
        )))?)
    } else {
        None
    };
    if state.supervisor.connection_info().await.is_some() {
        state.supervisor.free_vram().await?;
    }
    // A text-only server cannot inspect images. Restart it when switching modes.
    let port = ensure_llama_started(&root, &server, &model, projection).await?;
    Ok((port, model))
}

pub(super) async fn complete(port: u16, body: serde_json::Value) -> AppResult<String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| AppError::msg(format!("初始化 HTTP 客户端失败: {e}")))?;
    let resp = client
        .post(format!("http://127.0.0.1:{port}/v1/chat/completions"))
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::msg(format!("调用本地提示词模型失败: {e}")))?;
    if !resp.status().is_success() {
        let status = resp.status();
        // Multimodal errors can echo the data URL. Never surface input pixels.
        if body["messages"][1]["content"].as_array().is_some_and(|items|
            items.iter().any(|v| v["type"] == "image_url")) {
            return Err(AppError::msg(format!("本地视觉模型无法处理图片（{status}）。请检查 GGUF 与 mmproj 是否匹配，或减少图片和文字后重试。")));
        }
        let text = resp.text().await.unwrap_or_default();
        return Err(AppError::msg(format!(
            "本地提示词模型返回错误 {status}: {}",
            text.chars().take(500).collect::<String>()
        )));
    }
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| AppError::msg(format!("解析提示词模型响应失败: {e}")))?;
    let raw = val["choices"][0]["message"]["content"]
        .as_str()
        .ok_or_else(|| AppError::msg("提示词模型未返回有效文本"))?;
    Ok(raw.to_owned())
}

pub async fn optimize_prompt(
    state: &AppState,
    prompt: String,
    action: Option<String>,
    language: Option<String>,
    kind: Option<String>,
    video: Option<super::h3::VideoContext>,
    image: Option<ImageContext>,
    magi_frame: Option<[u32; 3]>,
) -> AppResult<PromptOptimizeResponse> {
    let prompt = prompt.trim().to_string();
    if prompt.is_empty() {
        return Err(AppError::msg("请先输入原始提示词"));
    }
    let action = action.unwrap_or_else(|| "expand".to_string());
    let language = language.unwrap_or_else(|| "zh".to_string());
    let kind = kind.unwrap_or_else(|| "video".to_string());
    let action = match action.to_lowercase().as_str() {
        "polish" => "polish",
        "translate" => "translate",
        _ => "expand",
    };
    let language = if language.to_lowercase().starts_with('z') || language.contains("zh") {
        "zh"
    } else {
        "en"
    };
    let kind = match kind.to_lowercase().as_str() {
        "magi2" => "magi2",
        "ideogram" => "ideogram",
        "image" => "image",
        _ => "video",
    };

    if state.render_ctrl.is_busy() {
        return Err(AppError::msg("正在生成，请在任务结束后再优化提示词。"));
    }
    let _guard = state.render_ctrl.acquire_prompt().await;
    if kind == "magi2" {
        if video.is_some() || image.is_some() {
            return Err(AppError::msg("当前 MAGI-2 仅支持文生视频。"));
        }
        return magi_prompt::optimize(state, &prompt, language, magi_frame.unwrap_or([896,512,2])).await;
    }
    if let Some(ctx) = image {
        if video.is_some() {
            return Err(AppError::msg("请只提交当前任务使用的参考素材。"));
        }
        if ctx.validate(kind)? {
            return image_prompt::optimize(state, ctx, &prompt, kind, action, language).await;
        }
    }
    if kind == "video" {
        return super::h3::optimize(state, &prompt, video.unwrap_or_default(), action, language).await;
    }
    if video.is_some() {
        return Err(AppError::msg("图片优化收到不匹配的视频素材，请重新选择图片。"));
    }
    let (port,model) = local_llm(state, false).await?;
    let started = Instant::now();
    let sys = build_system_prompt(kind, action, language);
    let body = serde_json::json!({
        "model": "local",
        "messages": [
            { "role": "system", "content": sys },
            { "role": "user", "content": prompt }
        ],
        "temperature": 0.65,
        "top_p": 0.9,
        "max_tokens": 1100,
        "stream": false,
        "chat_template_kwargs": { "enable_thinking": false }
    });
    let raw = complete(port, body).await?;
    let text = clean_llm_output(&raw);
    if text.is_empty() {
        return Err(AppError::msg("提示词模型返回为空，请重试或换一个操作"));
    }
    let text = ensure_image_language(port, text, action, language).await?;
    Ok(PromptOptimizeResponse {
        image_count: 0,
        text,
        model: model
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default(),
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// 渲染/启动引擎前释放本地提示词模型显存。
pub async fn release_before_gpu_work() {
    stop_llama().await;
}

pub async fn shutdown_llama() {
    stop_llama().await;
}
