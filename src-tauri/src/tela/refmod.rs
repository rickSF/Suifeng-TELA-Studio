//! RefMod 角色固定卡制作、封面缩略图管理与本地安全清理

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::error::{AppError, AppResult};
use crate::media::ffmpeg;
use crate::paths::{AppConfig, AppPaths};
use crate::process::silent_tokio_cmd;
use crate::project::store::now_ms;
use crate::tela::controller::RenderController;
use crate::tela::doctor::{scan_model_inventory, ModelInventory};
use crate::tela::job_object::WinJobObject;
use crate::tela::supervisor::TelaSupervisor;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefModInfo {
    pub name: String,
    #[serde(default)]
    pub thumb_rel_path: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub ref_count: Option<usize>,
    #[serde(default)]
    pub created_at: Option<i64>,
    #[serde(default)]
    pub is_external: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RefModSidecarMeta {
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    ref_count: Option<usize>,
    #[serde(default)]
    created_at: Option<i64>,
}

/// A shared model root is for discovery only. Never follow a junction during edits.
pub(crate) fn writable_refmods(paths: &AppPaths) -> AppResult<PathBuf> {
    let private = paths.root_dir.canonicalize()?.join("models");
    let dir = paths.models_dir.join("refmods");
    let readonly = || AppError::msg("角色卡只能写入本工作区的 models/refmods。请把共享库设在模型中心，保留本地模型目录。");
    if paths.models_dir.canonicalize()? != private || !paths.models_dir.symlink_metadata()?.is_dir() {
        return Err(readonly());
    }
    if dir.symlink_metadata().is_err() {
        fs::create_dir(&dir)?;
    }
    if !dir.symlink_metadata()?.is_dir() || dir.canonicalize()? != private.join("refmods") {
        return Err(readonly());
    }
    Ok(dir)
}

fn sanitize_refmod_name(name: &str) -> AppResult<String> {
    let trimmed = name.trim().trim_end_matches(".safetensors");
    if trimmed.is_empty()
        || trimmed.contains(':') || trimmed.chars().any(char::is_control)
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
    {
        return Err(AppError::msg("角色卡名称非法"));
    }
    Ok(trimmed.to_string())
}

/// 生成安全且防冲突的 RefMod 文件名：
/// - 纯 ASCII 字母/数字/下划线/短横线且含有效字符时直接保留
/// - 含中文或其他非 ASCII 字符时附加原始名称的 SHA256 短哈希后缀，彻底杜绝如「小红」与「小明」均变成 `__` 而互相覆盖
pub(crate) fn build_safe_refmod_filename(raw_name: &str) -> AppResult<String> {
    let trimmed = raw_name.trim().trim_end_matches(".safetensors").trim();
    if trimmed.is_empty() {
        return Err(AppError::msg("请填写角色卡名称"));
    }
    let is_pure_ascii_ident = trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        && trimmed.chars().any(|c| c.is_ascii_alphanumeric());
    if is_pure_ascii_ident {
        return Ok(trimmed.to_string());
    }

    let mut ascii_prefix = String::new();
    let mut prev_under = false;
    for c in trimmed.chars() {
        if c.is_ascii_alphanumeric() || c == '-' {
            ascii_prefix.push(c);
            prev_under = false;
        } else if !prev_under && !ascii_prefix.is_empty() {
            ascii_prefix.push('_');
            prev_under = true;
        }
        if ascii_prefix.len() >= 24 {
            break;
        }
    }
    let ascii_prefix = ascii_prefix.trim_matches('_');

    let mut hasher = Sha256::new();
    hasher.update(trimmed.as_bytes());
    let digest = hex::encode(hasher.finalize());
    let hash8 = &digest[..8];

    if ascii_prefix.is_empty() {
        Ok(format!("refmod_{hash8}"))
    } else {
        Ok(format!("{ascii_prefix}_{hash8}"))
    }
}

fn find_local_refmod_thumb_rel(paths: &AppPaths, safe_name: &str) -> Option<String> {
    let dir = paths.models_dir.join("refmods");
    for ext in ["jpg", "jpeg", "png", "webp"] {
        let p = dir.join(format!("{safe_name}.thumb.{ext}"));
        if p.is_file() {
            if let Some(rel) = paths.to_rel_path(&p) {
                return Some(rel);
            }
        }
    }
    None
}

async fn write_refmod_thumb_from_file(
    paths: &AppPaths,
    safe_name: &str,
    src_abs: &Path,
) -> Option<String> {
    let dir = writable_refmods(paths).ok()?;
    // 清理旧的异扩展名缩略图，避免多份残留
    for ext in ["jpg", "jpeg", "png", "webp"] {
        let old = dir.join(format!("{safe_name}.thumb.{ext}"));
        if old.symlink_metadata().is_ok() {
            fs::remove_file(old).ok()?;
        }
    }
    let out_jpg = dir.join(format!("{safe_name}.thumb.jpg"));
    if ffmpeg::generate_image_thumbnail(paths, src_abs, &out_jpg)
        .await
        .is_ok()
        && out_jpg.is_file()
    {
        return paths.to_rel_path(&out_jpg);
    }
    // FFmpeg 不可用时兜底直接拷贝原图作为缩略图文件（绝不存 base64）
    let ext = src_abs
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .filter(|e| matches!(e.as_str(), "jpg" | "jpeg" | "png" | "webp"))
        .unwrap_or_else(|| "jpg".to_string());
    let fallback = dir.join(format!("{safe_name}.thumb.{ext}"));
    if fs::copy(src_abs, &fallback).is_ok() {
        return paths.to_rel_path(&fallback);
    }
    None
}

/// 列出全部已安装 RefMod 角色固定卡（附带磁盘缩略图相对路径与元信息）
pub fn list_refmod_infos(paths: &AppPaths, cfg: &AppConfig) -> Vec<RefModInfo> {
    let inv = scan_model_inventory(paths, cfg);
    let local_dir = paths.models_dir.join("refmods");
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    for raw in inv.refmods {
        let name = raw.trim_end_matches(".safetensors").to_string();
        if name.is_empty() || !seen.insert(name.clone()) {
            continue;
        }
        let local_st = local_dir.join(format!("{name}.safetensors"));
        let is_external = !local_st.symlink_metadata().is_ok_and(|m|m.is_file()) ||
            paths.root_dir.canonicalize().ok().map(|root| root.join("models/refmods")) != local_dir.canonicalize().ok();
        let thumb_rel_path = find_local_refmod_thumb_rel(paths, &name);

        let meta_path = local_dir.join(format!("{name}.meta.json"));
        let meta = fs::read_to_string(&meta_path)
            .ok()
            .and_then(|s| serde_json::from_str::<RefModSidecarMeta>(&s).ok())
            .unwrap_or_default();

        let fallback_mtime = local_st
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64);

        let effective_desc = meta.display_name.or(meta.description);

        out.push(RefModInfo {
            name,
            thumb_rel_path,
            description: effective_desc,
            ref_count: meta.ref_count,
            created_at: meta.created_at.or(fallback_mtime),
            is_external,
        });
    }
    out
}

/// 为已存在的角色固定卡设置/更新封面缩略图（落盘到 models/refmods/<name>.thumb.jpg）
pub async fn set_refmod_thumb(
    paths: &AppPaths,
    cfg: &AppConfig,
    name: &str,
    source_rel_path: &str,
) -> AppResult<RefModInfo> {
    let safe_name = sanitize_refmod_name(name)?;
    let local = writable_refmods(paths)?.join(format!("{safe_name}.safetensors"));
    if !local.symlink_metadata().is_ok_and(|m|m.is_file()) {
        return Err(AppError::msg("只能更换本机角色卡封面，共享卡为只读"));
    }
    let src_abs = paths.resolve_safe_rel_path(source_rel_path)?;
    if !src_abs.is_file() {
        return Err(AppError::msg(format!("封面参考图不存在: {source_rel_path}")));
    }
    let thumb_rel = write_refmod_thumb_from_file(paths, &safe_name, &src_abs)
        .await
        .ok_or_else(|| AppError::msg("生成角色卡封面缩略图失败"))?;

    let mut info = list_refmod_infos(paths, cfg)
        .into_iter()
        .find(|i| i.name == safe_name)
        .unwrap_or(RefModInfo {
            name: safe_name,
            thumb_rel_path: None,
            description: None,
            ref_count: None,
            created_at: None,
            is_external: false,
        });
    info.thumb_rel_path = Some(thumb_rel);
    Ok(info)
}

/// 一键制作 RefMod 角色固定卡（向后兼容签名；建议在持有 supervisor 时优先调用 `create_refmod_with_supervisor` 以自动释放常驻显存）
pub async fn create_refmod(
    paths: &AppPaths,
    controller: &RenderController,
    cfg: &AppConfig,
    name: &str,
    ref_rel_paths: &[String],
    description: Option<&str>,
) -> AppResult<String> {
    create_refmod_inner(paths, None, controller, cfg, name, ref_rel_paths, description, &[]).await
}

/// 一键制作 RefMod 角色固定卡（自动先停服释放常驻 `tela serve` 显存、绑定 JobObject 与取消轮询）
pub async fn create_refmod_with_supervisor(
    paths: &AppPaths,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    name: &str,
    ref_rel_paths: &[String],
    description: Option<&str>,
) -> AppResult<String> {
    create_refmod_inner(
        paths,
        Some(supervisor),
        controller,
        cfg,
        name,
        ref_rel_paths,
        description, &[],
    )
    .await
}

// RefMod encodes references with H3 codecs. The native command parses
// these paths independently from render/serve. Keep its write root local.
fn refmod_vae_args(paths: &AppPaths, cfg: &AppConfig, inv: &ModelInventory) -> Vec<String> {
    super::engine_models::implicit_args(paths, cfg, inv, "h3", false, false)
        .chunks_exact(2)
        .filter(|p| matches!(p[0].as_str(), "--video-vae" | "--video-vae-decode" | "--audio-vae"))
        .flatten()
        .cloned()
        .collect()
}

pub(crate) async fn create_refmod_inner(
    paths: &AppPaths,
    supervisor: Option<&TelaSupervisor>,
    controller: &RenderController,
    cfg: &AppConfig,
    name: &str,
    ref_rel_paths: &[String],
    description: Option<&str>,
    params: &[String],
) -> AppResult<String> {
    let safe_name = build_safe_refmod_filename(name)?;
    if ref_rel_paths.is_empty() {
        return Err(AppError::msg("请至少选择 1 张角色参考图"));
    }

    let tela_bin = paths.effective_tela_bin(cfg);
    if !tela_bin.exists() {
        return Err(AppError::msg(format!("引擎程序缺失: {}", tela_bin.display())));
    }

    let mut abs_refs: Vec<PathBuf> = Vec::with_capacity(ref_rel_paths.len());
    for rel in ref_rel_paths {
        let abs = paths.resolve_safe_rel_path(rel)?;
        if !abs.exists() {
            return Err(AppError::msg(format!("参考图不存在: {rel}")));
        }
        abs_refs.push(abs);
    }

    let _gpu_guard = controller
        .acquire_gpu(format!("制作角色卡 · {safe_name}"))
        .await;

    let dir = writable_refmods(paths)?;
    let inv = scan_model_inventory(paths, cfg);
    let card_file = format!("{safe_name}.safetensors");
    if inv.refmods.iter().any(|n| n.eq_ignore_ascii_case(&card_file))
        || ["safetensors", "meta.json", "thumb.jpg", "thumb.jpeg", "thumb.png", "thumb.webp"].iter()
            .any(|ext| dir.join(format!("{safe_name}.{ext}")).symlink_metadata().is_ok()) {
        return Err(AppError::msg("同名角色卡已存在，请换一个名称，原卡已保留"));
    }
    // 停服释放常驻 tela serve 显存，防止制作角色卡时触发 CUDA OOM
    if let Some(sup) = supervisor {
        sup.stop().await;
        tokio::time::sleep(Duration::from_millis(200)).await;
    }

    let mut cmd = silent_tokio_cmd(&tela_bin);
    cmd.kill_on_drop(true)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .arg("refmod");
    for abs in &abs_refs {
        cmd.arg("--ref").arg(abs);
    }
    cmd.arg("-o").arg(&safe_name);
    cmd.arg("--name").arg(name.trim());
    let clean_desc = description
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(desc) = &clean_desc {
        cmd.arg("--description").arg(desc);
    }
    cmd.args(params).args(refmod_vae_args(paths, cfg, &inv));
    if !cfg.vram_budget.trim().is_empty() && cfg.vram_budget != "auto" {
        cmd.arg("--vram-budget").arg(cfg.vram_budget.trim());
    }
    if !cfg.ram_budget.trim().is_empty() && cfg.ram_budget != "auto" {
        cmd.arg("--ram-budget").arg(cfg.ram_budget.trim());
    }
    for (k, v) in paths.build_tela_env(cfg, None) {
        cmd.env(k, v);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| AppError::msg(format!("启动角色卡制作进程失败: {e}")))?;

    let job_obj = WinJobObject::new();
    if let (Some(jo), Some(pid)) = (&job_obj, child.id()) {
        jo.assign_pid(pid);
    }

    let stderr_task = child.stderr.take().map(|stderr| {
        tokio::spawn(async move {
            let mut reader = BufReader::new(stderr).lines();
            let mut lines = Vec::new();
            while let Ok(Some(line)) = reader.next_line().await {
                let t = line.trim().to_string();
                if !t.is_empty() {
                    if lines.len() >= 64 {
                        lines.remove(0);
                    }
                    lines.push(t);
                }
            }
            lines.join("\n")
        })
    });
    let stdout_task = child.stdout.take().map(|stdout| {
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout).lines();
            while let Ok(Some(_)) = reader.next_line().await {}
        })
    });

    let status = loop {
        if controller.is_cancelled() {
            let _ = child.kill().await;
            let _ = child.wait().await;
            return Err(AppError::msg("已取消制作角色卡"));
        }
        if let Some(st) = child.try_wait()? {
            break st;
        }
        tokio::time::sleep(Duration::from_millis(180)).await;
    };

    let err_text = if let Some(t) = stderr_task {
        t.await.unwrap_or_default()
    } else {
        String::new()
    };
    if let Some(t) = stdout_task {
        let _ = t.await;
    }
    drop(job_obj);

    if !status.success() {
        return Err(AppError::msg(format!(
            "制作角色卡失败: {}",
            if err_text.trim().is_empty() {
                format!("进程异常退出 ({})", status.code().unwrap_or(-1))
            } else {
                err_text.trim().to_string()
            }
        )));
    }

    if !paths.models_dir.join("refmods").join(format!("{safe_name}.safetensors")).metadata().is_ok_and(|m| m.is_file() && m.len()>8) {
        return Err(AppError::msg("引擎退出但未写入角色卡，请检查模型目录和运行日志"));
    }
    // 自动用首张参考图生成封面缩略图并落盘元信息（零 base64）
    if let Some(first_ref) = abs_refs.first() {
        let _ = write_refmod_thumb_from_file(paths, &safe_name, first_ref).await;
    }
    let meta = RefModSidecarMeta {
        display_name: Some(name.trim().to_string()),
        description: clean_desc,
        ref_count: Some(abs_refs.len()),
        created_at: Some(now_ms()),
    };
    let meta_path = paths
        .models_dir
        .join("refmods")
        .join(format!("{safe_name}.meta.json"));
    if let Ok(json_str) = serde_json::to_string_pretty(&meta) {
        let _ = fs::write(meta_path, json_str);
    }

    Ok(safe_name)
}

/// 删除本地 RefMod 角色固定卡及配套缩略图/元信息（仅删除本地 models/refmods/，不动外部共享目录）
pub fn delete_refmod(paths: &AppPaths, name: &str) -> AppResult<()> {
    let trimmed = sanitize_refmod_name(name)?;
    let dir = writable_refmods(paths)?;
    let target = dir.join(format!("{trimmed}.safetensors"));
    if !target.symlink_metadata().is_ok_and(|m|m.is_file()) {
        return Err(AppError::msg(format!(
            "本地未找到角色卡「{trimmed}」（可能位于外部只读模型目录或已删除）"
        )));
    }
    for summary in crate::project::store::list_projects(paths)? {
        let project=crate::project::store::get_project(paths,&summary.id)?;
        if project.shots.iter().any(|s|s.refmod_id.as_deref().is_some_and(|v|v.trim_end_matches(".safetensors").eq_ignore_ascii_case(&trimmed))) {
            return Err(AppError::msg(format!("《{}》仍在使用此角色卡，请先解除挂载",summary.title)));
        }
    }
    fs::remove_file(&target)?;
    for ext in ["jpg", "jpeg", "png", "webp"] {
        let thumb = dir.join(format!("{trimmed}.thumb.{ext}"));
        if thumb.is_file() {
            let _ = fs::remove_file(thumb);
        }
    }
    let meta = dir.join(format!("{trimmed}.meta.json"));
    if meta.is_file() {
        let _ = fs::remove_file(meta);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refmod_uses_nested_shared_codecs_but_writes_only_to_the_workspace() {
        let paths = crate::paths::tests::make_test_paths("refmod_codecs");
        let root = paths.root_dir.join("共享 ComfyUI");
        let dir = root.join("vae").join("MiniMax H3");
        fs::create_dir_all(&dir).unwrap();
        let video = dir.join("minimax_h3_video_vae_int8_convrot.safetensors");
        let audio = dir.join("minimax_h3_audio_vae_fp32.safetensors");
        fs::write(&video, b"video").unwrap();
        fs::write(&audio, b"audio").unwrap();
        fs::write(dir.join("flux2-vae.safetensors"), b"other").unwrap();
        let cfg = AppConfig {
            comfyui_models_dir: Some(root.to_string_lossy().into_owned()),
            ..Default::default()
        };
        let args = refmod_vae_args(&paths, &cfg, &scan_model_inventory(&paths, &cfg));
        assert_eq!(args.len(), 6);
        for (flag, file) in [
            ("--video-vae", &video),
            ("--video-vae-decode", &video),
            ("--audio-vae", &audio),
        ] {
            assert!(args.chunks_exact(2).any(|p| p[0] == flag && Path::new(&p[1]) == file));
        }
        assert_eq!(writable_refmods(&paths).unwrap(), paths.models_dir.join("refmods"));
        assert!(!root.join("refmods").exists());
        fs::remove_dir_all(paths.root_dir).unwrap();
    }

    #[test]
    fn test_build_safe_refmod_filename_prevents_non_ascii_collisions() {
        assert_eq!(build_safe_refmod_filename("hero_01").unwrap(), "hero_01");
        assert_eq!(
            build_safe_refmod_filename("cyber-girl.safetensors").unwrap(),
            "cyber-girl"
        );
        let a = build_safe_refmod_filename("小红").unwrap();
        let b = build_safe_refmod_filename("小明").unwrap();
        assert_ne!(a, b, "distinct Chinese names must not collide into '__'");
        assert!(a.starts_with("refmod_"));
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));

        let mixed = build_safe_refmod_filename("hero 小红").unwrap();
        assert!(mixed.starts_with("hero_"));
        assert_ne!(mixed, build_safe_refmod_filename("hero 小明").unwrap());

        assert!(build_safe_refmod_filename("   ").is_err());
    }
}
