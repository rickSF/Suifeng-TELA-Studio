//! 整合包增强层：吸收 TelaDesktop 优势并保持可升级隔离。
//!
//! - `kit-config.json`：教程链接、夸克网盘地址、旧版工具箱/本地 LLM 路径，升级时只改配置；
//! - `get_kit_status`：前端展示教程/工具入口与可用状态；
//! - `launch_legacy_desktop`：从 Studio 一键打开旧版 TelaDesktop（配音/音色克隆/MV 工具箱）；
//! - `optimize_prompt`：复用 models/llm 的本地 GGUF 模型做提示词扩写/润色/中译英，
//!   渲染前自动释放显存，避免 16G 显卡与 TELA 引擎抢显存。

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
    legacy_desktop: Option<String>,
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
    pub legacy_desktop_ready: bool,
    pub legacy_desktop_path: Option<String>,
    pub llama_ready: bool,
    pub llama_server_path: Option<String>,
    pub llm_model_path: Option<String>,
    pub llm_mmproj_path: Option<String>,
    pub llm_model_name: Option<String>,
    pub llm_dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptOptimizeResponse {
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

fn find_legacy_desktop(root: &Path, manifest: &KitManifest) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(p) = manifest.legacy_desktop.as_deref() {
        candidates.push(resolve_manifest_path(root, p));
    }
    candidates.push(root.join("TelaDesktop").join("TelaDesktop.exe"));
    candidates.push(root.join("legacy").join("TelaDesktop.exe"));
    candidates.into_iter().find(|p| p.is_file())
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
    candidates.push(root.join("TelaDesktop").join("data").join("tools").join("llama").join(exe));
    candidates.push(root.join("tools").join("llama").join(exe));
    candidates.push(root.join("runtime").join("llama").join(exe));
    candidates.into_iter().find(|p| p.is_file())
}

fn find_llm_files(
    root: &Path,
    models_dir: &Path,
    manifest: &KitManifest,
) -> (Option<PathBuf>, Option<PathBuf>) {
    let mut model: Option<PathBuf> = None;
    let mut mmproj: Option<PathBuf> = None;
    if let Some(p) = manifest.llm_model.as_deref() {
        let pb = resolve_manifest_path(root, p);
        if pb.is_file() {
            model = Some(pb);
        }
    }
    if let Some(p) = manifest.llm_mmproj.as_deref() {
        let pb = resolve_manifest_path(root, p);
        if pb.is_file() {
            mmproj = Some(pb);
        }
    }
    let llm_dir = models_dir.join("llm");
    if model.is_none() || mmproj.is_none() {
        let mut entries: Vec<(String, u64, PathBuf)> = Vec::new();
        if let Ok(rd) = std::fs::read_dir(&llm_dir) {
            for e in rd.flatten() {
                let p = e.path();
                if !p.is_file() {
                    continue;
                }
                let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
                if !name.to_lowercase().ends_with(".gguf") {
                    continue;
                }
                let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                entries.push((name, size, p));
            }
        }
        if mmproj.is_none() {
            mmproj = entries
                .iter()
                .filter(|(n, _, _)| n.to_lowercase().starts_with("mmproj"))
                .max_by_key(|(_, s, _)| *s)
                .map(|(_, _, p)| p.clone());
        }
        if model.is_none() {
            model = entries
                .iter()
                .filter(|(n, _, _)| !n.to_lowercase().starts_with("mmproj"))
                .max_by(|a, b| {
                    let a_pref = a.0.to_lowercase().contains("qwen3.8") && a.0.to_lowercase().contains("iq3_xs");
                    let b_pref = b.0.to_lowercase().contains("qwen3.8") && b.0.to_lowercase().contains("iq3_xs");
                    a_pref.cmp(&b_pref).then(a.1.cmp(&b.1))
                })
                .map(|(_, _, p)| p.clone());
        }
    }
    (model, mmproj)
}

pub async fn get_kit_status(state: &AppState) -> AppResult<KitStatus> {
    let root = &state.paths.root_dir;
    let manifest = load_manifest(root);
    let tutorials = manifest
        .tutorials
        .clone()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(default_tutorials);
    let legacy = find_legacy_desktop(root, &manifest);
    let llama = find_llama_server(root, &manifest);
    let (model, mmproj) = find_llm_files(root, &state.paths.models_dir, &manifest);
    Ok(KitStatus {
        root_dir: root.to_string_lossy().to_string(),
        quark_url: manifest
            .quark_url
            .clone()
            .unwrap_or_else(|| DEFAULT_QUARK_URL.to_string()),
        tutorials,
        legacy_desktop_ready: legacy.is_some(),
        legacy_desktop_path: legacy.map(|p| p.to_string_lossy().to_string()),
        llama_ready: llama.is_some() && model.is_some(),
        llama_server_path: llama.map(|p| p.to_string_lossy().to_string()),
        llm_model_path: model.as_ref().map(|p| p.to_string_lossy().to_string()),
        llm_mmproj_path: mmproj.as_ref().map(|p| p.to_string_lossy().to_string()),
        llm_model_name: model
            .as_ref()
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().to_string()),
        llm_dir: state.paths.models_dir.join("llm").to_string_lossy().to_string(),
    })
}

pub async fn launch_legacy_desktop(state: &AppState) -> AppResult<()> {
    let root = &state.paths.root_dir;
    let manifest = load_manifest(root);
    let exe = find_legacy_desktop(root, &manifest).ok_or_else(|| {
        AppError::msg(
            "未找到旧版工具箱（TelaDesktop）。请确认整合包根目录存在 TelaDesktop\\TelaDesktop.exe，或从夸克网盘下载完整整合包。",
        )
    })?;
    // 释放本地 LLM 占用的显存，再交给旧版工具箱启动。
    let _guard = state.render_ctrl.acquire_gpu("启动旧版工具箱").await;
    if state.supervisor.connection_info().await.is_some() {
        state.supervisor.free_vram().await?;
    }

    let legacy_dir = exe.parent().unwrap_or(root);
    #[cfg(windows)]
    {
        let setup = legacy_dir.join("portable-setup.ps1");
        if setup.is_file() {
            let result = crate::process::silent_tokio_cmd("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
                .arg(setup).arg("-Root").arg(root)
                .env("TELA_MODELS", &state.paths.models_dir)
                .output().await.map_err(|e| AppError::msg(format!("无法初始化旧版工具箱：{e}")))?;
            if result.status.code() == Some(10) {
                return Err(AppError::msg("旧版工具箱已在运行，请切换至已打开的窗口。"));
            }
            if !result.status.success() {
                return Err(AppError::msg(format!("旧版便携配置初始化失败：{}", String::from_utf8_lossy(&result.stderr))));
            }
        }
    }
    let mut cmd = Command::new(&exe);
    cmd.current_dir(legacy_dir);
    cmd.env("TELA_DATA_DIR", root.join("TelaDesktop").join("data"));
    cmd.env("TELA_ENGINE_DIR", root.join("bin"));
    cmd.env("TELA_MODELS", &state.paths.models_dir);
    cmd.env("TELA_CACHE", root.join("cache"));
    cmd.env("TELA_SPILL_DIR", root.join("cache").join("spill"));
    cmd.env("TELA_OUTPUT_DIR", root.join("output"));
    cmd.env("COMFYUI_MODELS", "off");
    let mut path_entries: Vec<PathBuf> = vec![legacy_dir.to_path_buf(), root.join("ffmpeg")];
    if let Some(p) = std::env::var_os("PATH") {
        path_entries.extend(std::env::split_paths(&p));
    }
    if let Ok(joined) = std::env::join_paths(&path_entries) {
        cmd.env("PATH", joined);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.stdout(Stdio::null()).stderr(Stdio::null());
    cmd.spawn()
        .map_err(|e| AppError::msg(format!("启动旧版工具箱失败: {e}")))?;
    Ok(())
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
        .arg("4096")
        .arg("--parallel")
        .arg("1")
        .arg("-ngl")
        .arg("99")
        .arg("--host")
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
        "image" => "这是 H3 静帧图像提示词：请写清主体、构图/机位、光线、镜头、材质与画面细节，追求真实摄影或电影质感。",
        _ => "这是 TELA H3 视频提示词：请写清主体、动作、场景、运镜、光线、情绪与镜头节奏；如原提示词包含 @image1/@video1/@audio1 等引用标记，必须原样保留，不要新增或删除引用。",
    };
    format!(
        "你是一名专业 AI 视觉提示词工程师，正在优化用户输入。{kind_hint}\n\
任务：{action_desc}\n\
输出语言：{target_lang}。\n\
要求：\n\
1. 只输出优化后的最终提示词正文，不要解释、不要标题、不要 Markdown 代码块。\n\
2. 保留原提示词的核心意图与已有约束，不要擅自改变人物数量、服装、色系或敏感设定。\n\
3. 用自然、具体、可执行的描述扩写细节；避免空泛堆砌形容词和重复词。\n\
4. 长度控制在 120-320 个英文单词（或等量中文 200-500 字以内）。",
        action_desc = match action {
            "polish" => "润色：在不改变原意的前提下让描述更准确、更有画面感，结构更清晰。",
            "translate" => "翻译并优化：把中文描述转成自然、地道的英文视觉提示词，可补充合理细节但不能改变原意。",
            _ => "扩写：在保留原意的基础上补充构图、光线、材质、镜头、氛围和细节。",
        }
    )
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

pub async fn optimize_prompt(
    state: &AppState,
    prompt: String,
    action: Option<String>,
    language: Option<String>,
    kind: Option<String>,
) -> AppResult<PromptOptimizeResponse> {
    let prompt = prompt.trim().to_string();
    if prompt.is_empty() {
        return Err(AppError::msg("请先输入原始提示词"));
    }
    let root = state.paths.root_dir.clone();
    let manifest = load_manifest(&root);
    let server = find_llama_server(&root, &manifest).ok_or_else(|| {
        AppError::msg(
            "未找到本地提示词模型运行时（llama-server.exe）。请从夸克网盘下载完整整合包，或在「使用教程」中查看下载地址。",
        )
    })?;
    let (model, mmproj) = find_llm_files(&root, &state.paths.models_dir, &manifest);
    let model = model.ok_or_else(|| {
        AppError::msg(format!(
            "未找到本地提示词模型：请将 GGUF 模型放到 {}（也从夸克网盘 tela整合包/models/llm 下载）。",
            state.paths.models_dir.join("llm").display()
        ))
    })?;

    let action = action.unwrap_or_else(|| "expand".to_string());
    let language = language.unwrap_or_else(|| "en".to_string());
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
        "ideogram" => "ideogram",
        "image" => "image",
        _ => "video",
    };

    if state.render_ctrl.is_busy() {
        return Err(AppError::msg("正在生成，请在任务结束后再优化提示词。"));
    }
    let _guard = state.render_ctrl.acquire_prompt().await;
    if state.supervisor.connection_info().await.is_some() {
        state.supervisor.free_vram().await?;
    }
    // 输入只有文本，默认无需加载视觉投影模型，避免浪费显存或配错 GGUF。
    let explicit_mmproj = manifest.llm_mmproj.as_ref().and(mmproj.as_deref());
    let port = ensure_llama_started(&root, &server, &model, explicit_mmproj).await?;
    let started = Instant::now();
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| AppError::msg(format!("初始化 HTTP 客户端失败: {e}")))?;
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
    let resp = client
        .post(format!("http://127.0.0.1:{port}/v1/chat/completions"))
        .json(&body)
        .send()
        .await
        .map_err(|e| AppError::msg(format!("调用本地提示词模型失败: {e}")))?;
    if !resp.status().is_success() {
        let status = resp.status();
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
    let text = clean_llm_output(raw);
    if text.is_empty() {
        return Err(AppError::msg("提示词模型返回为空，请重试或换一个操作"));
    }
    Ok(PromptOptimizeResponse {
        text,
        model: model
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default(),
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

/// 渲染/启动引擎前释放本地提示词模型显存（对齐 TelaDesktop 的 unloadBeforeRender）。
pub async fn release_before_gpu_work() {
    stop_llama().await;
}

pub async fn shutdown_llama() {
    stop_llama().await;
}
