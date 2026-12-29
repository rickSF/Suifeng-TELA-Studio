// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_mcp_port")]
    pub port: u16,
    #[serde(default)]
    pub token: String,
    /// "read_only" | "full"
    #[serde(default = "default_mcp_access_mode")]
    pub access_mode: String,
}

pub const MCP_DEFAULT_PORT: u16 = 39528;

fn default_mcp_port() -> u16 {
    MCP_DEFAULT_PORT
}

fn default_mcp_access_mode() -> String {
    "full".to_string()
}

impl Default for McpConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            port: default_mcp_port(),
            token: String::new(),
            access_mode: default_mcp_access_mode(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(default)]
    pub comfyui_models_dir: Option<String>,
    #[serde(default = "default_auto")]
    pub vram_budget: String,
    #[serde(default = "default_auto")]
    pub ram_budget: String,
    #[serde(default = "default_auto")]
    pub quant_profile: String,
    /// Video VAE 解码精度："auto" | "int8" | "fp16"（需已安装 minimax_h3_video_vae_fp16.safetensors）
    #[serde(default = "default_auto")]
    pub video_vae_precision: String,
    #[serde(default = "default_idle_unload")]
    pub idle_unload_seconds: u32,
    #[serde(default = "default_mirror")]
    pub download_mirror: String,
    #[serde(default)]
    pub plato_key: Option<String>,
    #[serde(default)]
    pub onboarding_completed: bool,
    #[serde(default)]
    pub custom_tela_bin: Option<String>,
    #[serde(default)]
    pub mcp: McpConfig,
}

fn default_auto() -> String {
    "auto".to_string()
}

fn default_idle_unload() -> u32 {
    300
}

fn default_mirror() -> String {
    "modelscope".to_string()
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            comfyui_models_dir: None,
            vram_budget: default_auto(),
            ram_budget: default_auto(),
            quant_profile: default_auto(),
            video_vae_precision: default_auto(),
            idle_unload_seconds: default_idle_unload(),
            download_mirror: default_mirror(),
            plato_key: None,
            onboarding_completed: false,
            custom_tela_bin: None,
            mcp: McpConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPathsInfo {
    pub portable: bool,
    pub root_dir: String,
    pub models_dir: String,
    pub projects_dir: String,
    pub outputs_dir: String,
    pub data_dir: String,
    pub tela_bin: String,
    pub tela_runtime_dir: String,
    pub ffmpeg_bin: String,
    pub ffprobe_bin: String,
    pub has_tela_bin: bool,
    pub has_ffmpeg: bool,
}

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub portable: bool,
    pub root_dir: PathBuf,
    pub models_dir: PathBuf,
    pub projects_dir: PathBuf,
    pub outputs_dir: PathBuf,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub spill_dir: PathBuf,
    pub live_preview_dir: PathBuf,
    pub logs_dir: PathBuf,
    pub config_path: PathBuf,
    pub tela_runtime_dir: PathBuf,
    pub tela_bin: PathBuf,
    pub ffmpeg_bin: PathBuf,
    pub ffprobe_bin: PathBuf,
}

#[cfg(windows)]
const TELA_BIN_NAME: &str = "tela.exe";
#[cfg(not(windows))]
const TELA_BIN_NAME: &str = "tela";

#[cfg(windows)]
const FFMPEG_BIN_NAME: &str = "ffmpeg.exe";
#[cfg(not(windows))]
const FFMPEG_BIN_NAME: &str = "ffmpeg";

#[cfg(windows)]
const FFPROBE_BIN_NAME: &str = "ffprobe.exe";
#[cfg(not(windows))]
const FFPROBE_BIN_NAME: &str = "ffprobe";

impl AppPaths {
    pub fn discover() -> AppResult<Self> {
        let exe_path = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("."));
        let exe_dir = exe_path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        let exe_parent = exe_dir.parent().map(Path::to_path_buf);

        // 1. 优先检查环境变量 TELA_STUDIO_ROOT，其次检查同级或父级目录（兼容 <root>/bin/tela-studio-web）的便携标记
        let env_root = std::env::var("TELA_STUDIO_ROOT")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);

        let has_portable_marker = |dir: &Path| {
            dir.join("portable.flag").exists()
                || dir
                    .join("runtime")
                    .join("tela")
                    .join("bin")
                    .join(TELA_BIN_NAME)
                    .exists()
        };

        let (is_portable, root_dir) = if let Some(override_root) = env_root {
            let portable = has_portable_marker(&override_root) || true;
            (portable, override_root)
        } else if has_portable_marker(&exe_dir) {
            (true, exe_dir.clone())
        } else if let Some(parent) = exe_parent.as_ref().filter(|p| has_portable_marker(p)) {
            (true, parent.clone())
        } else {
            // 开发模式：落在仓库根目录下 .dev-runtime，绝不污染 C 盘
            let dev_root = find_dev_repo_root(&exe_dir)
                .map(|r| r.join(".dev-runtime"))
                .unwrap_or_else(|| exe_dir.join(".dev-runtime"));
            (false, dev_root)
        };

        // 兼容旧版「随风Tela整合包」布局：引擎在 <root>\bin，ffmpeg 在 <root>\ffmpeg，模型在 <root>\models。
        // 旧用户升级时只需覆盖整合包本体文件，无需迁移或重复下载任何模型。
        let legacy_bundle_layout = root_dir
            .join("bin")
            .join(TELA_BIN_NAME)
            .exists()
            && root_dir.join("bin").join("tela-engine.exe").exists();

        let portable_tela_runtime = root_dir.join("runtime").join("tela");
        let (tela_runtime_dir, tela_bin) = if portable_tela_runtime
            .join("bin")
            .join(TELA_BIN_NAME)
            .exists()
        {
            (
                portable_tela_runtime.clone(),
                portable_tela_runtime.join("bin").join(TELA_BIN_NAME),
            )
        } else if legacy_bundle_layout {
            (root_dir.clone(), root_dir.join("bin").join(TELA_BIN_NAME))
        } else if let Some(dev_tela) = find_dev_tela_runtime() {
            (dev_tela.clone(), dev_tela.join("bin").join(TELA_BIN_NAME))
        } else {
            (
                portable_tela_runtime.clone(),
                portable_tela_runtime.join("bin").join(TELA_BIN_NAME),
            )
        };

        // 模型主目录：优先 TELA_MODELS，便携模式用 <AppRoot>/models；开发模式优先复用 L:\pack\tela\models
        let models_dir = if let Ok(env_models) = std::env::var("TELA_MODELS") {
            if !env_models.trim().is_empty() && Path::new(&env_models).exists() {
                PathBuf::from(env_models)
            } else {
                root_dir.join("models")
            }
        } else if is_portable {
            root_dir.join("models")
        } else if Path::new(r"L:\pack\tela\models").exists() {
            PathBuf::from(r"L:\pack\tela\models")
        } else {
            root_dir.join("models")
        };

        let projects_dir = root_dir.join("projects");
        let outputs_dir = root_dir.join("outputs");
        let data_dir = root_dir.join("data");
        // 旧整合包布局优先复用 <root>\cache（含 spill/live_preview），与旧版清理脚本和用户已有缓存一致
        let cache_dir = if legacy_bundle_layout {
            root_dir.join("cache")
        } else {
            data_dir.join("cache")
        };
        let spill_dir = cache_dir.join("spill");
        let live_preview_dir = cache_dir.join("live_preview");
        let logs_dir = data_dir.join("logs");
        let config_path = data_dir.join("config.json");

        let (ffmpeg_bin, ffprobe_bin) = resolve_ffmpeg_binaries(&root_dir);

        let paths = Self {
            portable: is_portable,
            root_dir,
            models_dir,
            projects_dir,
            outputs_dir,
            data_dir,
            cache_dir,
            spill_dir,
            live_preview_dir,
            logs_dir,
            config_path,
            tela_runtime_dir,
            tela_bin,
            ffmpeg_bin,
            ffprobe_bin,
        };
        paths.ensure_dirs()?;
        Ok(paths)
    }

    pub fn ensure_dirs(&self) -> AppResult<()> {
        for dir in [
            &self.root_dir,
            &self.models_dir,
            &self.projects_dir,
            &self.outputs_dir,
            &self.data_dir,
            &self.cache_dir,
            &self.spill_dir,
            &self.live_preview_dir,
            &self.logs_dir,
        ] {
            fs::create_dir_all(dir)?;
        }
        for sub in [
            "diffusion_models",
            "text_encoders",
            "vae",
            "vae_approx",
            "upscale_models",
            "latent_upscale_models",
            "model_patches",
            "loras",
            "refmods",
            "plato_keys",
            "dials",
        ] {
            let _ = fs::create_dir_all(self.models_dir.join(sub));
        }
        Ok(())
    }

    pub fn load_config(&self) -> AppConfig {
        if let Ok(raw) = fs::read_to_string(&self.config_path) {
            if let Ok(cfg) = serde_json::from_str::<AppConfig>(&raw) {
                return cfg;
            }
        }
        let mut cfg = AppConfig::default();
        // 开发环境首次启动自动关联本机已有 COMFYUI_MODELS，避免重复下载
        if !self.portable {
            if let Ok(cm) = std::env::var("COMFYUI_MODELS") {
                if !cm.trim().is_empty() && cm.to_lowercase() != "off" && Path::new(&cm).exists() {
                    cfg.comfyui_models_dir = Some(cm);
                }
            } else if Path::new(r"L:\ai_models").exists() {
                cfg.comfyui_models_dir = Some(r"L:\ai_models".to_string());
            }
        }
        let _ = self.save_config(&cfg);
        cfg
    }

    pub fn save_config(&self, cfg: &AppConfig) -> AppResult<()> {
        fs::create_dir_all(&self.data_dir)?;
        let text = serde_json::to_string_pretty(cfg)?;
        let tmp = self.config_path.with_extension("json.tmp");
        fs::write(&tmp, text)?;
        fs::rename(&tmp, &self.config_path)?;
        Ok(())
    }

    pub fn effective_tela_bin(&self, cfg: &AppConfig) -> PathBuf {
        if let Some(custom) = &cfg.custom_tela_bin {
            let p = PathBuf::from(custom.trim());
            if p.exists() {
                return p;
            }
        }
        self.tela_bin.clone()
    }

    /// 构造完全隔离的便携子进程环境变量，杜绝 tela 回落到 C:\Users\<user>\.tela 或 .cache
    pub fn build_tela_env(&self, cfg: &AppConfig, api_key: Option<&str>) -> Vec<(String, String)> {
        let mut envs = vec![
            ("TELA_MODELS".to_string(), self.models_dir.to_string_lossy().to_string()),
            ("TELA_CACHE".to_string(), self.cache_dir.to_string_lossy().to_string()),
            ("TELA_SPILL_DIR".to_string(), self.spill_dir.to_string_lossy().to_string()),
            ("TELA_OUTPUT_DIR".to_string(), self.outputs_dir.to_string_lossy().to_string()),
            ("TELA_FFMPEG".to_string(), self.ffmpeg_bin.to_string_lossy().to_string()),
            ("TELA_FFPROBE".to_string(), self.ffprobe_bin.to_string_lossy().to_string()),
            ("HF_HOME".to_string(), "off".to_string()),
            ("HF_HUB_CACHE".to_string(), "off".to_string()),
            ("TELA_OFFLINE".to_string(), "1".to_string()),
        ];

        let comfy_dir = cfg
            .comfyui_models_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && Path::new(s).exists())
            .unwrap_or("off");
        envs.push(("COMFYUI_MODELS".to_string(), comfy_dir.to_string()));

        if let Some(key) = api_key {
            if !key.is_empty() {
                envs.push(("TELA_API_KEY".to_string(), key.to_string()));
            }
        }

        // 将 runtime/tela/bin 与 runtime/ffmpeg 注入子进程 PATH 首位，保证共享库与外部媒体命令优先命中便携版本
        let mut path_entries: Vec<PathBuf> = Vec::new();
        if let Some(tela_bin_dir) = self.effective_tela_bin(cfg).parent() {
            path_entries.push(tela_bin_dir.to_path_buf());
        }
        if let Some(ff_dir) = self.ffmpeg_bin.parent() {
            let p = ff_dir.to_path_buf();
            if !p.as_os_str().is_empty() && !path_entries.contains(&p) {
                path_entries.push(p);
            }
        }
        if let Some(sys_path) = std::env::var_os("PATH") {
            path_entries.extend(std::env::split_paths(&sys_path));
        }
        if let Ok(joined) = std::env::join_paths(&path_entries) {
            envs.push(("PATH".to_string(), joined.to_string_lossy().to_string()));
        }

        #[cfg(unix)]
        {
            let mut ld_entries: Vec<PathBuf> = Vec::new();
            let tela_lib = self.tela_runtime_dir.join("lib");
            if tela_lib.exists() {
                ld_entries.push(tela_lib);
            }
            if let Some(tela_bin_dir) = self.effective_tela_bin(cfg).parent() {
                let p = tela_bin_dir.to_path_buf();
                if !ld_entries.contains(&p) {
                    ld_entries.push(p);
                }
            }
            if let Some(sys_ld) = std::env::var_os("LD_LIBRARY_PATH") {
                ld_entries.extend(std::env::split_paths(&sys_ld));
            }
            if let Ok(joined) = std::env::join_paths(&ld_entries) {
                envs.push((
                    "LD_LIBRARY_PATH".to_string(),
                    joined.to_string_lossy().to_string(),
                ));
            }
        }

        envs
    }

    pub fn info(&self, cfg: &AppConfig) -> AppPathsInfo {
        let tela_bin = self.effective_tela_bin(cfg);
        AppPathsInfo {
            portable: self.portable,
            root_dir: self.root_dir.to_string_lossy().to_string(),
            models_dir: self.models_dir.to_string_lossy().to_string(),
            projects_dir: self.projects_dir.to_string_lossy().to_string(),
            outputs_dir: self.outputs_dir.to_string_lossy().to_string(),
            data_dir: self.data_dir.to_string_lossy().to_string(),
            tela_bin: tela_bin.to_string_lossy().to_string(),
            tela_runtime_dir: self.tela_runtime_dir.to_string_lossy().to_string(),
            ffmpeg_bin: self.ffmpeg_bin.to_string_lossy().to_string(),
            ffprobe_bin: self.ffprobe_bin.to_string_lossy().to_string(),
            has_tela_bin: tela_bin.exists(),
            has_ffmpeg: self.ffmpeg_bin.exists() && self.ffprobe_bin.exists(),
        }
    }

    /// 校验并解析项目内相对路径，防止路径穿越
    pub fn resolve_safe_rel_path(&self, rel: &str) -> AppResult<PathBuf> {
        let cleaned = rel.trim().replace('\\', "/");
        if cleaned.is_empty() || cleaned.starts_with('/') || cleaned.contains("..") || cleaned.contains(':') {
            return Err(AppError::msg("非法文件路径"));
        }
        let target = self.root_dir.join(&cleaned);
        Ok(target)
    }

    pub fn to_rel_path(&self, abs: &Path) -> Option<String> {
        abs.strip_prefix(&self.root_dir)
            .ok()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
    }

    pub fn uploads_dir(&self) -> PathBuf {
        self.data_dir.join("uploads")
    }

    /// 若目标文件位于 WebUI/MCP 上传暂存目录 `data/uploads/` 内，则在导入拷贝完成后立即删除，避免磁盘残留
    pub fn cleanup_uploaded_temp_file(&self, candidate: &Path) {
        let uploads = self.uploads_dir();
        let Ok(uploads_canon) = uploads.canonicalize() else {
            return;
        };
        let Ok(cand_canon) = candidate.canonicalize() else {
            return;
        };
        if cand_canon != uploads_canon && cand_canon.starts_with(&uploads_canon) && cand_canon.is_file() {
            let _ = fs::remove_file(&cand_canon);
        }
    }

    /// 启动时清理超过 `max_age` 的孤儿上传暂存文件
    pub fn sweep_stale_uploads(&self, max_age: std::time::Duration) -> usize {
        let uploads = self.uploads_dir();
        let Ok(rd) = fs::read_dir(&uploads) else {
            return 0;
        };
        let now = std::time::SystemTime::now();
        let mut removed = 0usize;
        for entry in rd.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let expired = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|mt| now.duration_since(mt).ok())
                .map(|age| age >= max_age)
                .unwrap_or(false);
            if expired && fs::remove_file(&p).is_ok() {
                removed += 1;
            }
        }
        removed
    }
}

fn find_dev_repo_root(start: &Path) -> Option<PathBuf> {
    let mut cur = start.to_path_buf();
    for _ in 0..8 {
        if cur.join("package.json").exists() && cur.join("src-tauri").exists() {
            return Some(cur);
        }
        if !cur.pop() {
            break;
        }
    }
    None
}

fn find_dev_tela_runtime() -> Option<PathBuf> {
    let candidates = [
        PathBuf::from(r"L:\pack\tela\runtime"),
        PathBuf::from(r"D:\pack\tela\runtime"),
        PathBuf::from("/root/tela-studio/runtime/tela"),
        PathBuf::from("/opt/tela"),
    ];
    for c in candidates {
        if c.join("bin").join(TELA_BIN_NAME).exists() {
            return Some(c);
        }
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            if dir.join(TELA_BIN_NAME).exists() {
                return dir.parent().map(Path::to_path_buf).or(Some(dir));
            }
        }
    }
    None
}

fn resolve_ffmpeg_binaries(root_dir: &Path) -> (PathBuf, PathBuf) {
    // 旧版整合包布局：<root>\ffmpeg\ffmpeg.exe（与 TelaDesktop/引擎共用，避免重复）
    let legacy_ff_dir = root_dir.join("ffmpeg");
    let legacy_ff = legacy_ff_dir.join(FFMPEG_BIN_NAME);
    let legacy_fp = legacy_ff_dir.join(FFPROBE_BIN_NAME);
    if legacy_ff.exists() && legacy_fp.exists() {
        return (legacy_ff, legacy_fp);
    }

    let portable_dir = root_dir.join("runtime").join("ffmpeg");
    let p_ff = portable_dir.join(FFMPEG_BIN_NAME);
    let p_fp = portable_dir.join(FFPROBE_BIN_NAME);
    if p_ff.exists() && p_fp.exists() {
        return (p_ff, p_fp);
    }

    // 回退系统已安装的 ffmpeg / ffprobe
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let ff = dir.join(FFMPEG_BIN_NAME);
            let fp = dir.join(FFPROBE_BIN_NAME);
            if ff.exists() && fp.exists() {
                return (ff, fp);
            }
        }
    }

    #[cfg(windows)]
    {
        let c_ff = PathBuf::from(r"C:\ffmpeg\bin\ffmpeg.exe");
        let c_fp = PathBuf::from(r"C:\ffmpeg\bin\ffprobe.exe");
        if c_ff.exists() && c_fp.exists() {
            return (c_ff, c_fp);
        }
    }

    #[cfg(not(windows))]
    {
        let u_ff = PathBuf::from("/usr/bin/ffmpeg");
        let u_fp = PathBuf::from("/usr/bin/ffprobe");
        if u_ff.exists() && u_fp.exists() {
            return (u_ff, u_fp);
        }
    }

    (p_ff, p_fp)
}
