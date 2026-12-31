// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
mod model_library;
pub(crate) use model_library::{configured_root, model_roots, resolve_model_file, shared_model_root, visit_model_files};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{AppError, AppResult};

/// 原子落盘写入：先写入同目录唯一临时文件并 `sync_all`，再原子 rename，防止并发覆盖或半写损坏
pub fn atomic_write_bytes(path: &Path, data: &[u8]) -> AppResult<()> {
    atomic_write_bytes_inner(path, data, false)
}

pub fn atomic_write_string(path: &Path, content: &str) -> AppResult<()> {
    atomic_write_bytes_inner(path, content.as_bytes(), false)
}

/// 原子落盘写入敏感文件（Unix 下在 rename 前即设为 `0o600` 权限）
pub fn atomic_write_string_private(path: &Path, content: &str) -> AppResult<()> {
    atomic_write_bytes_inner(path, content.as_bytes(), true)
}

fn atomic_write_bytes_inner(path: &Path, data: &[u8], private_mode: bool) -> AppResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::msg("无效目标写入路径"))?;
    fs::create_dir_all(parent)?;
    let fname = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let uid = &Uuid::new_v4().simple().to_string()[..10];
    let tmp = parent.join(format!(".{fname}.{uid}.tmp"));

    let write_res = (|| -> std::io::Result<()> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        if private_mode {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(AppError::from(e));
    }

    #[cfg(unix)]
    if private_mode {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    let _ = private_mode;

    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(AppError::from(e));
    }
    Ok(())
}

/// 校验路径（或其最深已存在祖先）经 canonicalize 后仍严格位于 `allowed_root` 之内，阻断 `..` 与符号链接逃逸
pub fn verify_path_within_dir(target: &Path, allowed_root: &Path) -> AppResult<()> {
    if target.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(AppError::msg("禁止在目标路径中使用上级目录穿越 (..)"));
    }

    let root_canon = allowed_root
        .canonicalize()
        .map_err(|_| AppError::msg("受控根目录不存在或不可访问"))?;

    if let Ok(meta) = fs::symlink_metadata(target) {
        let canon = target
            .canonicalize()
            .map_err(|_| AppError::msg("目标符号链接无效或越权"))?;
        if !canon.starts_with(&root_canon) {
            return Err(AppError::msg("禁止访问受控目录之外的符号链接路径"));
        }
        let _ = meta;
        return Ok(());
    }

    let mut cur = target.parent();
    while let Some(anc) = cur {
        // 使用 symlink_metadata 而非 exists()，防止跨过指向外部的悬空符号链接目录
        if fs::symlink_metadata(anc).is_ok() {
            let anc_canon = anc
                .canonicalize()
                .map_err(|_| AppError::msg("路径祖先不可访问或包含无效符号链接"))?;
            if !anc_canon.starts_with(&root_canon) {
                return Err(AppError::msg("禁止访问受控目录之外的路径"));
            }
            return Ok(());
        }
        cur = anc.parent();
    }
    Err(AppError::msg("无效目标路径"))
}

fn sanitize_rel_components(rel: &str) -> AppResult<(String, PathBuf)> {
    let raw = rel.trim();
    if raw.is_empty() || raw.contains('\0') || raw.contains(':') {
        return Err(AppError::msg("非法文件路径"));
    }
    let cleaned = raw.replace('\\', "/");
    if cleaned.starts_with('/') {
        return Err(AppError::msg("非法文件路径"));
    }
    let mut norm_parts: Vec<String> = Vec::new();
    let mut rel_buf = PathBuf::new();
    for comp in Path::new(&cleaned).components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.is_empty() || s.contains('\0') {
                    return Err(AppError::msg("非法文件路径"));
                }
                norm_parts.push(s.to_string());
                rel_buf.push(seg);
            }
            Component::CurDir => continue,
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::msg("非法文件路径"));
            }
        }
    }
    if norm_parts.is_empty() {
        return Err(AppError::msg("非法文件路径"));
    }
    Ok((norm_parts.join("/"), rel_buf))
}

#[cfg(windows)]
fn strip_win_verbatim_prefix(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p.to_path_buf()
    }
}

#[cfg(not(windows))]
fn strip_win_verbatim_prefix(p: &Path) -> PathBuf {
    p.to_path_buf()
}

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
        // Legacy shared roots are read-only. Only bootstrap private portable storage.
        if self.models_dir != self.root_dir.join("models") || self.models_dir.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
            return Ok(());
        }
        fs::create_dir_all(&self.models_dir)?;
        if self.models_dir.canonicalize()? != self.root_dir.canonicalize()?.join("models") {
            return Ok(());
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
        let text = serde_json::to_string_pretty(cfg)?;
        atomic_write_string(&self.config_path, &text)?;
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

        let comfy_dir = configured_root(self, cfg)
            .map(|dir| dir.to_string_lossy().into_owned())
            .unwrap_or_else(|| "off".to_string());
        envs.push(("COMFYUI_MODELS".to_string(), comfy_dir));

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

    /// 校验并解析项目内相对路径，防止路径穿越与符号链接逃逸
    pub fn resolve_safe_rel_path(&self, rel: &str) -> AppResult<PathBuf> {
        let (_norm, rel_buf) = sanitize_rel_components(rel)?;
        let target = self.root_dir.join(&rel_buf);
        verify_path_within_dir(&target, &self.root_dir)?;
        Ok(target)
    }

    /// 校验相对路径位于指定受控子目录前缀内，且 canonicalize 后未通过符号链接逃逸该子目录
    pub fn resolve_safe_rel_path_in(&self, rel: &str, allowed_prefixes: &[&str]) -> AppResult<PathBuf> {
        let (norm, rel_buf) = sanitize_rel_components(rel)?;
        let matched = allowed_prefixes
            .iter()
            .find(|prefix| norm.starts_with(**prefix))
            .ok_or_else(|| AppError::msg("路径不在允许访问的受控目录内"))?;
        let target = self.root_dir.join(&rel_buf);
        let sub_root = self.root_dir.join(matched.trim_end_matches('/'));
        if sub_root.exists() {
            verify_path_within_dir(&target, &sub_root)?;
        } else {
            verify_path_within_dir(&target, &self.root_dir)?;
        }
        Ok(target)
    }

    /// 校验 WebUI / MCP 远程输入文件路径：仅允许读取 `data/uploads/`、`projects/`、`outputs/` 内的真实文件，
    /// 严禁读取系统文件、`data/config.json`、`data/web_*` 或通过符号链接逃逸受控目录。
    pub fn resolve_server_input_path(&self, raw: &str) -> AppResult<PathBuf> {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.contains('\0') {
            return Err(AppError::msg("输入文件路径不能为空"));
        }

        let allowed_roots = [
            self.uploads_dir(),
            self.projects_dir.clone(),
            self.outputs_dir.clone(),
        ];

        let candidate = Path::new(trimmed);
        let target = if candidate.is_absolute() {
            let canon = candidate
                .canonicalize()
                .map_err(|_| AppError::msg("目标文件不存在或不可访问"))?;
            if !canon.is_file() {
                return Err(AppError::msg("目标路径不是有效文件"));
            }
            let in_allowed = allowed_roots.iter().any(|root| {
                root.canonicalize()
                    .map(|rc| canon.starts_with(&rc))
                    .unwrap_or(false)
            });
            if !in_allowed {
                return Err(AppError::msg(
                    "无权访问受控目录之外的服务器路径（仅允许 data/uploads、projects、outputs 内文件）",
                ));
            }
            strip_win_verbatim_prefix(&canon)
        } else {
            let abs = self.resolve_safe_rel_path_in(
                trimmed,
                &["data/uploads/", "projects/", "outputs/"],
            )?;
            if !abs.is_file() {
                return Err(AppError::msg("目标文件不存在"));
            }
            abs
        };

        Ok(target)
    }

    /// 校验 WebUI / MCP 导出输出文件路径：仅允许写入 `outputs/` 目录内，阻止覆盖敏感文件或 FFmpeg 参数注入
    pub fn resolve_server_output_path(&self, raw: &str) -> AppResult<PathBuf> {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.contains('\0') {
            return Err(AppError::msg("导出路径不能为空"));
        }
        if trimmed.starts_with('-') {
            return Err(AppError::msg("导出路径不能以 '-' 开头"));
        }
        let low = trimmed.to_ascii_lowercase();
        if low.starts_with("http://")
            || low.starts_with("https://")
            || low.starts_with("file:")
            || low.starts_with("concat:")
            || low.starts_with("pipe:")
        {
            return Err(AppError::msg("非法导出协议路径"));
        }

        fs::create_dir_all(&self.outputs_dir)?;
        let candidate = Path::new(trimmed);
        let target = if candidate.is_absolute() {
            if candidate
                .components()
                .any(|c| matches!(c, Component::ParentDir))
            {
                return Err(AppError::msg("导出绝对路径禁止包含上级目录穿越 (..)"));
            }
            if let Ok(meta) = fs::symlink_metadata(candidate) {
                if meta.file_type().is_symlink() {
                    return Err(AppError::msg("禁止向符号链接路径导出文件"));
                }
            }
            verify_path_within_dir(candidate, &self.outputs_dir)?;
            candidate.to_path_buf()
        } else {
            let (norm, rel_buf) = sanitize_rel_components(trimmed)?;
            let sub = if let Some(rest) = norm.strip_prefix("outputs/") {
                if rest.is_empty() {
                    return Err(AppError::msg("导出文件名不能为空"));
                }
                PathBuf::from(rest)
            } else {
                rel_buf
            };
            let dest = self.outputs_dir.join(sub);
            if let Ok(meta) = fs::symlink_metadata(&dest) {
                if meta.file_type().is_symlink() {
                    return Err(AppError::msg("禁止向符号链接路径导出文件"));
                }
            }
            verify_path_within_dir(&dest, &self.outputs_dir)?;
            dest
        };
        Ok(target)
    }

    pub fn to_rel_path(&self, abs: &Path) -> Option<String> {
        if let Ok(rel) = abs.strip_prefix(&self.root_dir) {
            return Some(rel.to_string_lossy().replace('\\', "/"));
        }
        let root_canon = self.root_dir.canonicalize().ok()?;
        let abs_canon = abs.canonicalize().ok()?;
        abs_canon
            .strip_prefix(&root_canon)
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

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn shared_root_is_not_bootstrapped_or_edited() {
        let mut paths = make_test_paths("private_cards");
        let work = paths.root_dir.clone();
        let models = paths.models_dir.clone();
        paths.ensure_dirs().unwrap();
        assert!(crate::tela::refmod::writable_refmods(&paths).is_ok());
        paths.models_dir = work.join("external-library");
        fs::create_dir(&paths.models_dir).unwrap();
        paths.ensure_dirs().unwrap();
        assert!(crate::tela::refmod::writable_refmods(&paths).is_err());
        assert!(!paths.models_dir.join("refmods").exists());
        paths.models_dir = models;
        fs::remove_dir_all(work).unwrap();
    }

    pub(crate) fn make_test_paths(tag: &str) -> AppPaths {
        let tmp = std::env::temp_dir().join(format!(
            "tela_paths_test_{}_{}",
            tag,
            &Uuid::new_v4().simple().to_string()[..8]
        ));
        let data_dir = tmp.join("data");
        let paths = AppPaths {
            portable: true,
            root_dir: tmp.clone(),
            models_dir: tmp.join("models"),
            projects_dir: tmp.join("projects"),
            outputs_dir: tmp.join("outputs"),
            cache_dir: data_dir.join("cache"),
            spill_dir: data_dir.join("spill"),
            live_preview_dir: data_dir.join("live_preview"),
            logs_dir: data_dir.join("logs"),
            config_path: data_dir.join("config.json"),
            data_dir,
            tela_runtime_dir: tmp.join("runtime/tela"),
            tela_bin: tmp.join("runtime/tela/bin/tela"),
            ffmpeg_bin: PathBuf::from("ffmpeg"),
            ffprobe_bin: PathBuf::from("ffprobe"),
        };
        paths.ensure_dirs().unwrap();
        fs::create_dir_all(paths.uploads_dir()).unwrap();
        paths
    }

    #[test]
    fn test_resolve_safe_rel_path_blocks_traversal_and_allows_double_dots_in_filename() {
        let paths = make_test_paths("rel");
        assert!(paths.resolve_safe_rel_path("../secret.txt").is_err());
        assert!(paths.resolve_safe_rel_path("projects/../../etc/passwd").is_err());
        assert!(paths.resolve_safe_rel_path("/etc/passwd").is_err());
        assert!(paths.resolve_safe_rel_path("C:\\Windows\\win.ini").is_err());
        assert!(paths.resolve_safe_rel_path("projects/p1/a\0b.png").is_err());

        // 文件名自身包含连续点号（非 `..` 路径段）应合法放行
        let ok = paths.resolve_safe_rel_path("projects/p1/shot..01.mp4").unwrap();
        assert!(ok.ends_with(Path::new("projects").join("p1").join("shot..01.mp4")));

        let _ = fs::remove_dir_all(&paths.root_dir);
    }

    #[test]
    fn test_server_input_and_output_path_restrictions() {
        let paths = make_test_paths("srv_io");
        fs::write(&paths.config_path, "{}").unwrap();
        let web_sess = paths.data_dir.join("web_sessions.json");
        fs::write(&web_sess, "{}").unwrap();
        let up_file = paths.uploads_dir().join("u1.png");
        fs::write(&up_file, b"png").unwrap();
        let out_file = paths.outputs_dir.join("clip.mp4");
        fs::write(&out_file, b"mp4").unwrap();

        // 允许 uploads / outputs 内文件
        assert!(paths.resolve_server_input_path(&up_file.to_string_lossy()).is_ok());
        assert!(paths.resolve_server_input_path("data/uploads/u1.png").is_ok());
        assert!(paths.resolve_server_input_path("outputs/clip.mp4").is_ok());

        // 严禁读取 data/config.json、data/web_* 及外部路径
        assert!(paths.resolve_server_input_path("data/config.json").is_err());
        assert!(paths.resolve_server_input_path(&paths.config_path.to_string_lossy()).is_err());
        assert!(paths.resolve_server_input_path(&web_sess.to_string_lossy()).is_err());

        // 导出路径仅限 outputs/
        assert!(paths.resolve_server_output_path("movie.mp4").is_ok());
        assert!(paths.resolve_server_output_path("outputs/sub/movie.mp4").is_ok());
        assert!(paths
            .resolve_server_output_path(&paths.outputs_dir.join("final.mp4").to_string_lossy())
            .is_ok());
        assert!(paths
            .resolve_server_output_path(&paths.config_path.to_string_lossy())
            .is_err());
        assert!(paths.resolve_server_output_path("../escape.mp4").is_err());
        // 绝对路径中借不存在子目录夹带 `..` 逃逸 outputs/ 必须被阻断
        let abs_dotdot_escape = paths
            .outputs_dir
            .join("nonexistent")
            .join("..")
            .join("..")
            .join("data")
            .join("pwn.zip");
        assert!(paths
            .resolve_server_output_path(&abs_dotdot_escape.to_string_lossy())
            .is_err());
        assert!(verify_path_within_dir(&abs_dotdot_escape, &paths.outputs_dir).is_err());
        assert!(paths.resolve_server_output_path("-f").is_err());
        assert!(paths.resolve_server_output_path("http://127.0.0.1/x").is_err());

        let _ = fs::remove_dir_all(&paths.root_dir);
    }

    #[test]
    fn test_resolve_safe_rel_path_rejects_symlink_escape() {
        let paths = make_test_paths("symlink");
        let outside = std::env::temp_dir().join(format!(
            "tela_outside_{}.txt",
            &Uuid::new_v4().simple().to_string()[..8]
        ));
        fs::write(&outside, b"secret").unwrap();
        let link_path = paths.outputs_dir.join("escape_link.txt");

        #[cfg(unix)]
        let created = std::os::unix::fs::symlink(&outside, &link_path).is_ok();
        #[cfg(windows)]
        let created = std::os::windows::fs::symlink_file(&outside, &link_path).is_ok();

        if created {
            assert!(paths.resolve_safe_rel_path("outputs/escape_link.txt").is_err());
            assert!(paths
                .resolve_safe_rel_path_in("outputs/escape_link.txt", &["outputs/"])
                .is_err());
            assert!(paths
                .resolve_server_input_path(&link_path.to_string_lossy())
                .is_err());
            assert!(paths
                .resolve_server_output_path(&link_path.to_string_lossy())
                .is_err());
        }

        let _ = fs::remove_file(&outside);
        let _ = fs::remove_dir_all(&paths.root_dir);
    }
}
