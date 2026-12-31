// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! 本地及 ComfyUI 共享模型资产清单扫描、超分器就绪校验与图像模型自动选路

use std::collections::HashSet;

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
    let roots = crate::paths::model_roots(paths, cfg);
    let diffusion_models = collect_safetensors(&roots, &["diffusion_models", "unet"]);
    let text_encoders = collect_safetensors(&roots, &["text_encoders", "clip"]);
    let vaes = collect_safetensors(&roots, &["vae", "vae_approx"]);
    let loras = collect_safetensors(&roots, &["loras"]);
    let upscalers = collect_safetensors(&roots, &["upscale_models", "latent_upscale_models", "SEEDVR2"]);
    let model_patches = collect_safetensors(&roots, &["model_patches"]);
    let refmods = collect_safetensors(&roots, &["refmods"]);

    // TELA 搜索超分器时会同时查找 diffusion_models/、upscale_models/ 与 ComfyUI 常见的 SEEDVR2/
    let upscale_candidates =
        collect_safetensors(&roots, &["upscale_models", "diffusion_models", "unet", "SEEDVR2"]);

    let qp = cfg.quant_profile.as_str();
    let default_ref2va = pick_best_for_quant(
        &diffusion_models,
        &["ref2va", "minimax_h3_ref2va", "minimax-h3-ref2va"],
        qp,
    );
    let default_fl2va = pick_best_for_quant(
        &diffusion_models,
        &["fl2va", "minimax_h3_fl2va", "minimax-h3-fl2va"],
        qp,
    );
    let default_fasth3 = pick_best_for_quant(&diffusion_models, &["fasth3_omniref", "fasth3"], qp);
    let default_viggle_swap =
        pick_best_for_quant(&diffusion_models, &["viggle_remake_swap", "viggle-remake-swap"], qp);
    let default_viggle_edit =
        pick_best_for_quant(&diffusion_models, &["viggle_remake_edit", "viggle-remake-edit"], qp);
    let default_h3_image = pick_best_for_quant(
        &diffusion_models,
        &["minimax_h3_image", "minimax-h3-image", "h3-image"],
        qp,
    );
    let default_ideogram =
        pick_best_for_quant(&diffusion_models, &["ideogram_4.6", "ideogram-4.6"], qp);
    let default_controlnet = pick_best_for_quant(&model_patches, &["controlnet"], qp);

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

    let has_text_encoder = crate::tela::engine_models::h3_encoder(&text_encoders, qp).is_some();
    let has_vae = |role: &str| vaes.iter().any(|name| {
        name.to_ascii_lowercase().trim_end_matches(".safetensors").replace(['-', '_'], "") == role
    });
    let has_video_vae = has_vae("minimaxh3videovaeint8convrot");
    let has_video_vae_fp16 = has_vae("minimaxh3videovaefp16");
    let has_video_vae_any = vaes.iter().any(|m| m.to_lowercase().contains("minimax_h3_video_vae"));
    let has_audio_vae = has_vae("minimaxh3audiovaefp32");
    let has_image_vae = has_vae("ostrish3imagevaefp16") || has_vae("minimaxh3imagevaefp16");
    let has_preview_tae = has_vae("taeh3decoderint8") || has_vae("taeh3");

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
        &["pika_h3_flex_turbo_8step_hd_ref2va", "pika_h3_flex_ref2va", "anyflow2_h3_ref2va"],
    );
    let default_fl2va_turbo = pick_best(
        &loras,
        &["pika_h3_flex_turbo_8step_hd_fl2va", "minimax_h3_fl2v_turbo", "anyflow2_h3_t2va"],
    );

    let mut missing = Vec::new();
    if default_ref2va.is_none() && default_fl2va.is_none() && default_fasth3.is_none() {
        missing.push("视频核心主模型（MiniMax-H3 Ref2VA / FL2VA / FastH3）".to_string());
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
        has_video_vae,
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
            crate::paths::visit_model_files(&dir, |p| {
                if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                    if name.to_ascii_lowercase().ends_with(".safetensors") {
                        set.insert(name.to_string());
                    }
                }
                false
            });
        }
    }
    let mut out: Vec<String> = set.into_iter().collect();
    out.sort();
    out
}

fn is_int8_weight(low: &str) -> bool {
    low.contains("int8")
}

fn is_int4_weight(low: &str) -> bool {
    low.contains("int4") || low.contains("w4a8") || low.contains("w4a4")
}

fn is_nvfp4_weight(low: &str) -> bool {
    low.contains("nvfp4")
}

/// 按目标量化档位优选权重（避免按 ASCII 排序时 `-int4`/`-nvfp4` 因 `-` < `_` 错误压过 `_int8`）
pub(crate) fn pick_best_for_quant(
    list: &[String],
    keywords: &[&str],
    quant_profile: &str,
) -> Option<String> {
    let q = quant_profile.trim().to_ascii_lowercase();
    for kw in keywords {
        let matches: Vec<&String> = list
            .iter()
            .filter(|n| n.to_ascii_lowercase().contains(kw))
            .collect();
        if matches.is_empty() {
            continue;
        }
        let find_tier = |pred: fn(&str) -> bool| -> Option<String> {
            matches
                .iter()
                .find(|n| pred(&n.to_ascii_lowercase()))
                .map(|s| (*s).clone())
        };
        let picked = match q.as_str() {
            "nvfp4" => find_tier(is_nvfp4_weight)
                .or_else(|| find_tier(is_int8_weight))
                .or_else(|| find_tier(is_int4_weight))
                .or_else(|| Some(matches[0].clone())),
            "w4a8" | "int4" => find_tier(is_int4_weight)
                .or_else(|| find_tier(is_int8_weight))
                .or_else(|| find_tier(|l| !is_nvfp4_weight(l)))
                .or_else(|| Some(matches[0].clone())),
            "int8" => find_tier(is_int8_weight)
                .or_else(|| find_tier(|l| !is_int4_weight(l) && !is_nvfp4_weight(l)))
                .or_else(|| find_tier(is_int4_weight))
                .or_else(|| Some(matches[0].clone())),
            _ => find_tier(is_int8_weight)
                .or_else(|| find_tier(is_int4_weight))
                .or_else(|| find_tier(|l| !is_nvfp4_weight(l)))
                .or_else(|| Some(matches[0].clone())),
        };
        if picked.is_some() {
            return picked;
        }
    }
    None
}

fn pick_best(list: &[String], keywords: &[&str]) -> Option<String> {
    pick_best_for_quant(list, keywords, "auto")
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

/// 严格解析用户显式指定的图像模型：若指定 `"ideogram"` / `"h3_image"` 但本地未安装，明确报错而非静默回落其他模型
pub fn resolve_image_model_strict(
    inv: &ModelInventory,
    requested: Option<&str>,
    is_edit: bool,
) -> AppResult<String> {
    if let Some(raw) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        let low = raw.to_ascii_lowercase();
        if low != "auto" {
            if let Some(exact) = inv
                .diffusion_models
                .iter()
                .find(|m| m.eq_ignore_ascii_case(raw))
            {
                return Ok(exact.clone());
            }
            if low.ends_with(".safetensors") {
                return Ok(raw.to_string());
            }
            if low == "ideogram" || low.contains("ideogram") {
                return inv
                    .default_ideogram
                    .clone()
                    .or_else(|| pick_best(&inv.diffusion_models, &["ideogram_4.6", "ideogram-4.6"]))
                    .ok_or_else(|| {
                        AppError::msg(
                            "未检测到 Ideogram 4.6 图像模型，请先前往「模型中心」安装或切换为「自动」",
                        )
                    });
            }
            if low == "h3_image" || low == "h3-image" || low.contains("h3_image") {
                return inv
                    .default_h3_image
                    .clone()
                    .or_else(|| {
                        pick_best(
                            &inv.diffusion_models,
                            &["minimax_h3_image", "minimax-h3-image", "h3-image"],
                        )
                    })
                    .ok_or_else(|| {
                        AppError::msg(
                            "未检测到 MiniMax-H3-Image 静帧模型，请先前往「模型中心」安装或切换为「自动」",
                        )
                    });
            }
            return Ok(raw.to_string());
        }
    }
    pick_best_image_model(inv, is_edit)
        .ok_or_else(|| AppError::msg("未找到可用的生图/视频主模型，请先在「模型中心」安装核心权重"))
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
            if let Some(exact) = inv
                .diffusion_models
                .iter()
                .find(|m| m.eq_ignore_ascii_case(raw))
            {
                return Some(exact.clone());
            }
            if low.ends_with(".safetensors") {
                return Some(raw.to_string());
            }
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

