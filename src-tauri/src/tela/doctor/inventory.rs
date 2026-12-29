// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! 本地及 ComfyUI 共享模型资产清单扫描、超分器就绪校验与图像模型自动选路

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::paths::{AppConfig, AppPaths};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInventory {
    pub diffusion_models: Vec<String>,
    pub text_encoders: Vec<String>,
    pub vaes: Vec<String>,
    pub loras: Vec<String>,
    pub upscalers: Vec<String>,
    #[serde(default)]
    pub model_patches: Vec<String>,
    pub refmods: Vec<String>,
    pub has_ref2va: bool,
    pub has_fl2va: bool,
    pub has_h3_image: bool,
    pub has_ideogram: bool,
    #[serde(default)]
    pub has_viggle_remake: bool,
    #[serde(default)]
    pub has_viggle_remake_swap: bool,
    #[serde(default)]
    pub has_viggle_remake_edit: bool,
    #[serde(default)]
    pub has_fasth3: bool,
    #[serde(default)]
    pub has_controlnet: bool,
    #[serde(default)]
    pub has_pih3: bool,
    #[serde(default)]
    pub has_pih3_4step: bool,
    #[serde(default)]
    pub has_pih3_2step: bool,
    #[serde(default)]
    pub has_anyflow2: bool,
    #[serde(default)]
    pub has_codecopsd: bool,
    #[serde(default)]
    pub has_latent_upscaler_3d: bool,
    #[serde(default)]
    pub has_taomate_refvsr: bool,
    #[serde(default)]
    pub has_video_vae_fp16: bool,
    pub has_text_encoder: bool,
    pub has_video_vae: bool,
    pub has_audio_vae: bool,
    pub has_image_vae: bool,
    pub has_preview_tae: bool,
    pub has_relayvsr: bool,
    #[serde(default)]
    pub has_relayvsr_x4: bool,
    pub has_seedvr2: bool,
    #[serde(default)]
    pub has_seedvr2_3b: bool,
    #[serde(default)]
    pub has_seedvr2_7b: bool,
    pub default_ref2va: Option<String>,
    pub default_fl2va: Option<String>,
    #[serde(default)]
    pub default_fasth3: Option<String>,
    #[serde(default)]
    pub default_viggle_swap: Option<String>,
    #[serde(default)]
    pub default_viggle_edit: Option<String>,
    #[serde(default)]
    pub default_controlnet: Option<String>,
    #[serde(default)]
    pub default_h3_image: Option<String>,
    #[serde(default)]
    pub default_ideogram: Option<String>,
    pub default_ref2va_turbo: Option<String>,
    pub default_fl2va_turbo: Option<String>,
    #[serde(default)]
    pub default_anyflow2_ref2va: Option<String>,
    #[serde(default)]
    pub default_anyflow2_t2va: Option<String>,
    #[serde(default)]
    pub default_pih3_4step: Option<String>,
    #[serde(default)]
    pub default_pih3_2step: Option<String>,
    #[serde(default)]
    pub default_codecopsd: Option<String>,
    #[serde(default)]
    pub default_latent_upscaler_3d: Option<String>,
    #[serde(default)]
    pub default_taomate_adapter: Option<String>,
    #[serde(default)]
    pub default_taomate_upsampler: Option<String>,
    pub video_ready: bool,
    pub missing_for_video: Vec<String>,
}

pub fn scan_model_inventory(paths: &AppPaths, cfg: &AppConfig) -> ModelInventory {
    let mut roots = vec![paths.models_dir.clone()];
    if let Some(cm) = cfg
        .comfyui_models_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let p = Path::new(cm).to_path_buf();
        if p.exists() && !roots.contains(&p) {
            roots.push(p);
        }
    }

    let diffusion_models = collect_safetensors(&roots, &["diffusion_models", "unet"]);
    let text_encoders = collect_safetensors(&roots, &["text_encoders", "clip"]);
    let vaes = collect_safetensors(&roots, &["vae", "vae_approx"]);
    let loras = collect_safetensors(&roots, &["loras"]);
    let upscalers = collect_safetensors(&roots, &["upscale_models", "latent_upscale_models"]);
    let model_patches = collect_safetensors(&roots, &["model_patches"]);
    let refmods = collect_safetensors(&roots, &["refmods"]);

    // TELA 搜索超分器时会同时查找 diffusion_models/ 与 upscale_models/
    let upscale_candidates = collect_safetensors(&roots, &["upscale_models", "diffusion_models"]);

    let default_ref2va = pick_best(
        &diffusion_models,
        &["ref2va", "minimax_h3_ref2va", "minimax-h3-ref2va"],
    );
    let default_fl2va = pick_best(
        &diffusion_models,
        &["fl2va", "minimax_h3_fl2va", "minimax-h3-fl2va"],
    );
    let default_fasth3 = pick_best(&diffusion_models, &["fasth3_omniref", "fasth3"]);
    let default_viggle_swap = pick_best(&diffusion_models, &["viggle_remake_swap", "viggle-remake-swap"]);
    let default_viggle_edit = pick_best(&diffusion_models, &["viggle_remake_edit", "viggle-remake-edit"]);
    let default_h3_image = pick_best(
        &diffusion_models,
        &["minimax_h3_image", "minimax-h3-image", "h3-image"],
    );
    let default_ideogram = pick_best(&diffusion_models, &["ideogram_4.6", "ideogram-4.6"]);
    let default_controlnet = pick_best(&model_patches, &["controlnet"]);

    let has_h3_image = default_h3_image.is_some();
    let has_ideogram = default_ideogram.is_some();
    let has_viggle_remake_swap = default_viggle_swap.is_some();
    let has_viggle_remake_edit = default_viggle_edit.is_some();
    let has_viggle_remake = has_viggle_remake_swap
        || has_viggle_remake_edit
        || diffusion_models
            .iter()
            .any(|m| m.to_lowercase().contains("viggle_remake") || m.to_lowercase().contains("viggle-remake"));
    let has_fasth3 = default_fasth3.is_some();
    let has_controlnet = default_controlnet.is_some();

    let all_adapters: Vec<String> = loras
        .iter()
        .chain(diffusion_models.iter())
        .cloned()
        .collect();
    let default_pih3_4step = pick_best(&all_adapters, &["pi_h3_1_5_4step", "pi_h3_4step"]);
    let default_pih3_2step = pick_best(&all_adapters, &["pi_h3_1_5_2step", "pi_h3_2step"]);
    let has_pih3_4step = default_pih3_4step.is_some();
    let has_pih3_2step = default_pih3_2step.is_some();
    let has_pih3 = has_pih3_4step
        || has_pih3_2step
        || all_adapters.iter().any(|m| m.to_lowercase().contains("pi_h3"));

    let default_anyflow2_ref2va = pick_best(&loras, &["anyflow2_h3_ref2va", "anyflow2-h3-ref2va"]);
    let default_anyflow2_t2va = pick_best(&loras, &["anyflow2_h3_t2va", "anyflow2-h3-t2va"]);
    let has_anyflow2 = default_anyflow2_ref2va.is_some() || default_anyflow2_t2va.is_some();

    let default_codecopsd = pick_best(&loras, &["codecopsd_minimax_h3", "codecopsd"]);
    let has_codecopsd = default_codecopsd.is_some();

    let default_latent_upscaler_3d = pick_best(&upscalers, &["minimax_h3_latent_upscaler_3d", "latent_upscaler_3d"]);
    let has_latent_upscaler_3d = default_latent_upscaler_3d.is_some();
    let default_taomate_adapter = pick_best(&loras, &["taomate_refvsr_adapter", "taomate_refvsr"]);
    let default_taomate_upsampler =
        pick_best(&upscalers, &["taomate_refvsr_upsampler", "taomate_refvsr"]);
    let has_taomate_refvsr = default_taomate_adapter.is_some()
        && default_taomate_upsampler.is_some()
        && (default_ref2va.is_some() || default_fl2va.is_some());

    let has_text_encoder = text_encoders
        .iter()
        .any(|m| {
            let name = m.to_ascii_lowercase().replace(['-', '_'], "");
            name.contains("qwen3vl32b") || (name.contains("minimaxh3") && !name.contains("8b"))
        });
    let has_video_vae = vaes
        .iter()
        .any(|m| m.to_lowercase().contains("minimax_h3_video_vae") && m.to_lowercase().contains("int8"));
    let has_video_vae_fp16 = vaes
        .iter()
        .any(|m| m.to_lowercase().contains("minimax_h3_video_vae") && m.to_lowercase().contains("fp16"));
    let has_video_vae_any = vaes
        .iter()
        .any(|m| m.to_lowercase().contains("minimax_h3_video_vae"));
    let has_audio_vae = vaes
        .iter()
        .any(|m| m.to_lowercase().contains("minimax_h3_audio_vae"));
    let has_image_vae = vaes.iter().any(|m| {
        let l = m.to_lowercase();
        l.contains("ostris_h3_image_vae") || l.contains("minimax_h3_image_vae")
    });
    let has_preview_tae = vaes
        .iter()
        .any(|m| m.to_lowercase().contains("taeh3"));

    // RelayVSR x2 / x4 分别需要对应的主权重与配套 Flash VAE，与 TELA C++ resolve_alias/resolve_vae_path 完全对齐
    let has_relayvsr_x2_dit = upscale_candidates.iter().any(|m| {
        let low = m.to_ascii_lowercase();
        low.contains("relayvsr") && !low.contains("vae") && !low.contains("flash") && !low.contains("x4")
    });
    let has_relayvsr_x2_vae = vaes.iter().any(|m| {
        let low = m.to_ascii_lowercase();
        low.contains("relayvsr") && (low.contains("flash") || low.contains("vae")) && !low.contains("x4")
    });
    let has_relayvsr = has_relayvsr_x2_dit && has_relayvsr_x2_vae;

    let has_relayvsr_x4_dit = upscale_candidates.iter().any(|m| {
        let low = m.to_ascii_lowercase();
        low.contains("relayvsr") && low.contains("x4") && !low.contains("vae") && !low.contains("flash")
    });
    let has_relayvsr_x4_vae = vaes.iter().any(|m| {
        let low = m.to_ascii_lowercase();
        low.contains("relayvsr") && low.contains("x4") && (low.contains("flash") || low.contains("vae"))
    });
    let has_relayvsr_x4 = has_relayvsr_x4_dit && has_relayvsr_x4_vae;

    // SeedVR2 需要 TELA 兼容格式（INT8/FP16/BF16，排除 TELA 拒收的 FP8）+ 配套 EMA VAE
    let has_seedvr2_vae = vaes.iter().any(|m| {
        let low = m.to_ascii_lowercase();
        low.contains("seedvr2_ema_vae") || (low.contains("seedvr2") && low.contains("vae")) || low.starts_with("ema_vae")
    });
    let has_seedvr2_3b_dit = upscale_candidates.iter().any(|m| {
        let low = m.to_ascii_lowercase();
        low.contains("seedvr2") && !low.contains("vae") && !low.contains("fp8") && low.contains("3b")
    });
    let has_seedvr2_7b_dit = upscale_candidates.iter().any(|m| {
        let low = m.to_ascii_lowercase();
        low.contains("seedvr2") && !low.contains("vae") && !low.contains("fp8") && low.contains("7b")
    });
    let has_seedvr2_3b = has_seedvr2_3b_dit && has_seedvr2_vae;
    let has_seedvr2_7b = has_seedvr2_7b_dit && has_seedvr2_vae;
    let has_seedvr2 = has_seedvr2_3b || has_seedvr2_7b;

    let default_ref2va_turbo = pick_best(
        &loras,
        &["pika_h3_flex_ref2va", "anyflow2_h3_ref2va"],
    );
    let default_fl2va_turbo = pick_best(
        &loras,
        &["minimax_h3_fl2v_turbo", "anyflow2_h3_t2va"],
    );

    let mut missing = Vec::new();
    if default_ref2va.is_none() && default_fl2va.is_none() {
        missing.push("视频核心主模型（MiniMax-H3 Ref2VA 或 FL2VA）".to_string());
    }
    if !has_text_encoder {
        missing.push("H3 文本编码器（Qwen3-VL 32B）".to_string());
    }
    if !has_video_vae {
        if has_video_vae_any {
            missing.push("视频解码器 INT8（minimax_h3_video_vae_int8_convrot.safetensors）".to_string());
        } else {
            missing.push("视频解码器（MiniMax-H3 Video VAE）".to_string());
        }
    }
    if !has_audio_vae {
        missing.push("原生音频解码器（MiniMax-H3 Audio VAE）".to_string());
    }

    let video_ready = missing.is_empty();

    ModelInventory {
        diffusion_models,
        text_encoders,
        vaes,
        loras,
        upscalers,
        model_patches,
        refmods,
        has_ref2va: default_ref2va.is_some(),
        has_fl2va: default_fl2va.is_some(),
        has_h3_image,
        has_ideogram,
        has_viggle_remake,
        has_viggle_remake_swap,
        has_viggle_remake_edit,
        has_fasth3,
        has_controlnet,
        has_pih3,
        has_pih3_4step,
        has_pih3_2step,
        has_anyflow2,
        has_codecopsd,
        has_latent_upscaler_3d,
        has_taomate_refvsr,
        has_video_vae_fp16,
        has_text_encoder,
        has_video_vae: has_video_vae_any,
        has_audio_vae,
        has_image_vae,
        has_preview_tae,
        has_relayvsr,
        has_relayvsr_x4,
        has_seedvr2,
        has_seedvr2_3b,
        has_seedvr2_7b,
        default_ref2va,
        default_fl2va,
        default_fasth3,
        default_viggle_swap,
        default_viggle_edit,
        default_controlnet,
        default_h3_image,
        default_ideogram,
        default_ref2va_turbo,
        default_fl2va_turbo,
        default_anyflow2_ref2va,
        default_anyflow2_t2va,
        default_pih3_4step,
        default_pih3_2step,
        default_codecopsd,
        default_latent_upscaler_3d,
        default_taomate_adapter,
        default_taomate_upsampler,
        video_ready,
        missing_for_video: missing,
    }
}

fn collect_safetensors(roots: &[std::path::PathBuf], subdirs: &[&str]) -> Vec<String> {
    let mut set = HashSet::new();
    for root in roots {
        for sub in subdirs {
            let dir = root.join(sub);
            if !dir.is_dir() {
                continue;
            }
            walk_safetensors(&dir, 0, &mut set);
        }
    }
    let mut out: Vec<String> = set.into_iter().collect();
    out.sort();
    out
}

fn walk_safetensors(dir: &Path, depth: usize, out: &mut HashSet<String>) {
    if depth > 2 {
        return;
    }
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                walk_safetensors(&p, depth + 1, out);
            } else if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                if name.to_ascii_lowercase().ends_with(".safetensors")
                    && p.metadata().is_ok_and(|m| m.is_file() && m.len() > 0)
                {
                    out.insert(name.to_string());
                }
            }
        }
    }
}

fn pick_best(list: &[String], keywords: &[&str]) -> Option<String> {
    // 优先选 INT8 / INT4 / NVFP4 剪枝量化版
    for kw in keywords {
        if let Some(hit) = list.iter().find(|n| {
            let low = n.to_ascii_lowercase();
            low.contains(kw) && (low.contains("int8") || low.contains("int4") || low.contains("nvfp4"))
        }) {
            return Some(hit.clone());
        }
    }
    for kw in keywords {
        if let Some(hit) = list.iter().find(|n| n.to_ascii_lowercase().contains(kw)) {
            return Some(hit.clone());
        }
    }
    None
}

/// 校验指定超分引擎（relayvsr / seedvr2 / seedvr2-7b）及其配套 VAE 是否已就绪，
/// 避免未安装时提交给 `tela serve` 被误报 `missing required string field 'prompt'`。
pub fn validate_upscaler_ready(inv: &ModelInventory, upscaler: &str) -> AppResult<String> {
    let trimmed = upscaler.trim();
    let spec = if trimmed.is_empty() {
        "relayvsr"
    } else {
        trimmed
    };
    let base = spec
        .split(':')
        .next()
        .unwrap_or(spec)
        .trim()
        .to_ascii_lowercase();

    if base == "none" || base == "off" {
        return Err(AppError::msg("请选择一个可用的超清放大引擎"));
    }

    if base == "taomate_refvsr" || base == "taomate-refvsr" {
        if !inv.has_taomate_refvsr {
            return Err(AppError::msg(
                "未检测到完整的 TaoMate-RefVSR 引导超分模型（需同时安装 adapter LoRA、upsampler 权重与 H3 视频主模型），请前往「模型中心」补齐后再试。",
            ));
        }
        return Ok("taomate_refvsr".to_string());
    }

    if base.starts_with("relayvsr") {
        let is_x4 = base.contains("x4");
        if is_x4 {
            if !inv.has_relayvsr_x4 {
                return Err(AppError::msg(
                    "未检测到完整的 RelayVSR 4x 超清模型（需同时安装 x4 主权重与 x4 Flash VAE），请前往「模型中心」下载「RelayVSR 4x 极速超清增强包」后再试。",
                ));
            }
            return Ok(spec.to_string());
        }
        if !inv.has_relayvsr {
            return Err(AppError::msg(
                "未检测到完整的 RelayVSR 2x 超清模型（需同时安装主权重与 Flash VAE），请前往「模型中心」一键下载「RelayVSR 2x 极速超清增强包」后再试。",
            ));
        }
        return Ok(spec.to_string());
    }

    if base.starts_with("seedvr2") {
        let is_7b = base.contains("7b");
        let has_matching_dit = inv
            .upscalers
            .iter()
            .chain(inv.diffusion_models.iter())
            .any(|m| {
                let low = m.to_ascii_lowercase();
                low.contains("seedvr2")
                    && !low.contains("vae")
                    && !low.contains("fp8")
                    && if is_7b { low.contains("7b") } else { low.contains("3b") }
            });
        if !inv.has_seedvr2 || !has_matching_dit {
            let pack_name = if is_7b {
                "SeedVR2 7B Sharp 旗舰细节超清包（INT8）"
            } else {
                "SeedVR2 3B 质感超清增强包（INT8）"
            };
            let fallback_hint = if inv.has_relayvsr {
                "当前已就绪「RelayVSR 2x」，可直接切换为 RelayVSR 2x，或"
            } else {
                "请"
            };
            return Err(AppError::msg(format!(
                "未检测到 TELA 兼容的 SeedVR2 超分权重或配套 EMA VAE（不支持 FP8/GGUF）。{fallback_hint}前往「模型中心 → 高清放大」一键下载「{pack_name}」。"
            )));
        }
        return Ok(spec.to_string());
    }

    // 自定义 safetensors 文件名
    let found = inv
        .upscalers
        .iter()
        .chain(inv.diffusion_models.iter())
        .any(|m| {
            let low = m.to_ascii_lowercase();
            low == base || low == format!("{base}.safetensors")
        });
    if !found {
        return Err(AppError::msg(format!(
            "未找到超分模型「{spec}」，请确认权重已放置在 upscale_models/ 目录中。"
        )));
    }
    Ok(spec.to_string())
}

/// 判断 loras/ 内的特殊适配器（DWD / CodecOPSD / TaoMate），避免被误当普通 :fold 风格 LoRA 挂载
pub fn is_special_non_style_lora(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    low.contains("dwd_adapter")
        || low.contains("pi_h3")
        || low.contains("codecopsd")
        || low.contains("taomate_refvsr")
}

/// 为静帧生图 / 修图解析可用的已安装主模型（支持用户显式指定 "auto" | "h3_image" | "ideogram" 或具体文件名）
pub fn resolve_image_model(
    inv: &ModelInventory,
    requested: Option<&str>,
    is_edit: bool,
) -> Option<String> {
    if let Some(raw) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        let low = raw.to_ascii_lowercase();
        if low != "auto" {
            if low == "ideogram" || low.contains("ideogram") {
                if let Some(m) = inv
                    .default_ideogram
                    .clone()
                    .or_else(|| pick_best(&inv.diffusion_models, &["ideogram_4.6", "ideogram-4.6"]))
                {
                    return Some(m);
                }
            } else if low == "h3_image" || low == "h3-image" || low.contains("h3_image") {
                if let Some(m) = inv.default_h3_image.clone().or_else(|| {
                    pick_best(
                        &inv.diffusion_models,
                        &["minimax_h3_image", "minimax-h3-image", "h3-image"],
                    )
                }) {
                    return Some(m);
                }
            } else if let Some(exact) = inv
                .diffusion_models
                .iter()
                .find(|m| m.eq_ignore_ascii_case(raw))
            {
                return Some(exact.clone());
            } else {
                return Some(raw.to_string());
            }
        }
    }
    pick_best_image_model(inv, is_edit)
}

/// 为静帧生图 / 修图解析可用的已安装主模型（确保 CLI 回退时必传 `--checkpoint`，绝不回落到不存在的 default.txt）
pub fn pick_best_image_model(inv: &ModelInventory, is_edit: bool) -> Option<String> {
    if is_edit {
        if let Some(ideo) = inv
            .default_ideogram
            .clone()
            .or_else(|| pick_best(&inv.diffusion_models, &["ideogram_4.6", "ideogram-4.6"]))
        {
            return Some(ideo);
        }
    }
    if let Some(h3_img) = inv.default_h3_image.clone().or_else(|| {
        pick_best(
            &inv.diffusion_models,
            &["minimax_h3_image", "minimax-h3-image", "h3-image"],
        )
    }) {
        return Some(h3_img);
    }
    if let Some(ideo) = inv
        .default_ideogram
        .clone()
        .or_else(|| pick_best(&inv.diffusion_models, &["ideogram_4.6", "ideogram-4.6"]))
    {
        return Some(ideo);
    }
    inv.default_ref2va
        .clone()
        .or_else(|| inv.default_fl2va.clone())
}

