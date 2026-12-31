// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! TELA Studio 声明式模型套餐目录定义与安装态扫描

use serde::{Deserialize, Serialize};

use crate::models::storage::find_installed_file;
use crate::paths::{AppConfig, AppPaths};
use crate::tela::doctor::{scan_model_inventory, ModelInventory};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelFileSpec {
    pub id: String,
    pub label: String,
    pub dest_rel: String,
    pub bytes: u64,
    pub sha256: Option<String>,
    pub modelscope_url: Option<String>,
    pub hf_repo: String,
    pub hf_path: String,
    #[serde(default = "default_rev")]
    pub hf_rev: String,
    pub installed: bool,
    pub installed_location: Option<String>,
    /// Existing weight for the same role. It is not the exact catalog file.
    #[serde(default)]
    pub reusable_name: Option<String>,
    #[serde(default)]
    pub is_external: bool,
}


fn default_rev() -> String {
    "main".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelPackInfo {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub badge: String,
    pub category: String, // "core" | "turbo" | "upscale" | "image"
    pub min_vram_gb: u32,
    pub total_bytes: u64,
    pub installed_bytes: u64,
    pub installed: bool,
    pub recommended: bool,
    pub files: Vec<ModelFileSpec>,
}


#[allow(clippy::too_many_arguments)]
fn file_spec(
    id: &str,
    label: &str,
    dest_rel: &str,
    bytes: u64,
    sha256: Option<&str>,
    modelscope_url: Option<&str>,
    hf_repo: &str,
    hf_path: &str,
    hf_rev: &str,
) -> ModelFileSpec {
    ModelFileSpec {
        id: id.into(),
        label: label.into(),
        dest_rel: dest_rel.into(),
        bytes,
        sha256: sha256.map(str::to_string),
        modelscope_url: modelscope_url.map(str::to_string),
        hf_repo: hf_repo.into(),
        hf_path: hf_path.into(),
        hf_rev: hf_rev.into(),
        installed: false,
        installed_location: None,
        reusable_name: None,
        is_external: false,
    }
}

impl ModelFileSpec {
    /// Whole packs fill gaps only. A user may still explicitly request a specific precision.
    pub fn should_download(&self, only_file_id: Option<&str>) -> bool {
        !self.installed && match only_file_id {
            Some(id) => self.id == id,
            None => self.reusable_name.is_none(),
        }
    }
}

// Match the same roles used by the quick creation engine. Don't infer that a
// particular quantization, specialized adapter or NVFP4 checkpoint is present.
fn reusable_weight(id: &str, inv: &ModelInventory, qp: &str) -> Option<String> {
    let find = |list: &[String], pattern: &str| {
        list.iter()
            .find(|n| n.to_ascii_lowercase().replace(['-', '_'], "").contains(pattern))
            .cloned()
    };
    match id {
        "ref2va_int4" | "ref2va_int8" => inv.default_ref2va.clone(),
        "fl2va_int4" | "fl2va_int8" => inv.default_fl2va.clone(),
        "qwen3vl_int4" | "qwen3vl_int8" => crate::tela::engine_models::h3_encoder(&inv.text_encoders, qp),
        "vae_video_int8" if inv.has_video_vae => find(&inv.vaes, "minimaxh3videovaeint8"),
        "vae_audio" if inv.has_audio_vae => find(&inv.vaes, "minimaxh3audiovae"),
        "preview_tae" => find(&inv.vaes, "taeh3decoderint8"),
        "h3_image_int4" | "h3_image_int8" => inv.default_h3_image.clone(),
        "ostris_image_vae" if inv.has_image_vae => find(&inv.vaes, "h3imagevae"),
        "ideogram_4_6_int8" => inv.default_ideogram.clone(),
        "qwen3vl_8b_int8" => crate::tela::engine_models::ideogram_encoder(&inv.text_encoders),
        "flux2_vae" => find(&inv.vaes, "flux2vae"),
        _ => None,
    }
}

pub fn build_model_packs(
    paths: &AppPaths,
    cfg: &AppConfig,
    recommended_pack_id: &str,
) -> Vec<ModelPackInfo> {
    let vae_video_int8 = file_spec(
        "vae_video_int8",
        "视频解码器 (Video VAE INT8)",
        "vae/minimax_h3_video_vae_int8_convrot.safetensors",
        2_811_065_184,
        Some("52a2c8c73583c86e4f41cdcce3a6ad0ea562987bc0bf3d60a0cef5f5c8e60c0e"),
        Some("https://www.modelscope.cn/models/Comfy-Org/MiniMax-H3/resolve/master/vae/minimax_h3_video_vae_int8_convrot.safetensors"),
        "Comfy-Org/MiniMax-H3",
        "vae/minimax_h3_video_vae_int8_convrot.safetensors",
        "main",
    );
    let vae_audio = file_spec(
        "vae_audio",
        "原生音轨解码器 (Audio VAE FP32)",
        "vae/minimax_h3_audio_vae_fp32.safetensors",
        605_254_808,
        Some("8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48"),
        Some("https://www.modelscope.cn/models/Comfy-Org/MiniMax-H3/resolve/master/vae/minimax_h3_audio_vae_fp32.safetensors"),
        "Comfy-Org/MiniMax-H3",
        "vae/minimax_h3_audio_vae_fp32.safetensors",
        "main",
    );
    let preview_tae = file_spec(
        "preview_tae",
        "实时预览解码器 (TAEH3 INT8)",
        "vae_approx/taeh3_decoder_int8.safetensors",
        9_902_232,
        Some("47d3537c5185220f9b47f779ab83ef0b5ac38ab0e65aa782aaf83bb46bb826ab"),
        None,
        "sfumato-ai/TAEH3",
        "taeh3_decoder_int8.safetensors",
        "main",
    );
    let ostris_image_vae = file_spec(
        "ostris_image_vae",
        "Ostris 2D 图像解码器 (FP16)",
        "vae/ostris_h3_image_vae_fp16.safetensors",
        1_168_505_512,
        Some("4df6e2d4f36682c1c3c61bb11fcf862467a1ac261033cd520ec9a873d73a029c"),
        Some("https://www.modelscope.cn/models/ostris/ostris_h3_image_vae/resolve/master/ostris_h3_image_vae_fp16.safetensors"),
        "ostris/ostris_h3_image_vae",
        "ostris_h3_image_vae_fp16.safetensors",
        "main",
    );
    let seedvr2_ema_vae = file_spec(
        "seedvr2_ema_vae",
        "SeedVR2 配套 3D EMA VAE (FP16)",
        "vae/seedvr2_ema_vae_fp16.safetensors",
        501_324_814,
        Some("20678548f420d98d26f11442d3528f8b8c94e57ee046ef93dbb7633da8612ca1"),
        Some("https://www.modelscope.cn/models/Comfy-Org/SeedVR2/resolve/master/vae/seedvr2_ema_vae_fp16.safetensors"),
        "Comfy-Org/SeedVR2",
        "vae/seedvr2_ema_vae_fp16.safetensors",
        "main",
    );

    type RawPackEntry<'a> = (&'a str, &'a str, &'a str, &'a str, &'a str, u32, Vec<ModelFileSpec>);
    let raw_packs: Vec<RawPackEntry<'_>> = vec![
        // ==================== 1. 核心视频 (core) ====================
        (
            "video_core_int4",
            "MiniMax-H3 视频核心包（INT4 普适版）",
            "适合 6–16 GB 显卡，体积更小、显存更省，完整支持全能参考、文生/图生视频与原生立体声",
            "8-16G 推荐",
            "core",
            6,
            vec![
                file_spec(
                    "ref2va_int4",
                    "Ref2VA 视频主模型 (INT4)",
                    "diffusion_models/minimax-h3-ref2va-int4.safetensors",
                    11_773_627_872,
                    Some("f058e417066074ff6d523c7ccfc839a5766b7721a78629d539b4881b71acff17"),
                    None,
                    "sfumato-ai/MiniMax-H3-INT4",
                    "dit/minimax-h3-ref2va-int4.safetensors",
                    "8d84e5ea06fcb341efb78478c2f5a947452f34d9",
                ),
                file_spec(
                    "qwen3vl_int4",
                    "Qwen3-VL 32B 文本编码器 (INT4)",
                    "text_encoders/qwen3vl_32b_minimax_h3_int4.safetensors",
                    14_725_124_160,
                    Some("55aa13b2a012ca32f09f1c898e93f66344f3b897559068d11733dabff6ac0a6b"),
                    None,
                    "sfumato-ai/MiniMax-H3-INT4",
                    "text_encoders/qwen3vl_32b_minimax_h3_int4.safetensors",
                    "main",
                ),
                vae_video_int8.clone(),
                vae_audio.clone(),
                preview_tae.clone(),
            ],
        ),
        (
            "video_core_int8",
            "MiniMax-H3 视频核心包（INT8 满血版）",
            "适合 24 GB 显卡（RTX 3090 / 4090 / 5090），支持国内高速源直连，画质与速度双旗舰",
            "24G 旗舰",
            "core",
            16,
            vec![
                file_spec(
                    "ref2va_int8",
                    "Ref2VA 视频主模型 (INT8)",
                    "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
                    20_970_379_616,
                    Some("9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779"),
                    Some("https://www.modelscope.cn/models/Comfy-Org/MiniMax-H3/resolve/master/diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors"),
                    "Comfy-Org/MiniMax-H3",
                    "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors",
                    "main",
                ),
                file_spec(
                    "qwen3vl_int8",
                    "Qwen3-VL 32B 文本编码器 (INT8)",
                    "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
                    27_141_342_152,
                    Some("bc2ced0fbea64757fa9acddccfc0b3f4819d1dcf1da6c124d690d368be283923"),
                    Some("https://www.modelscope.cn/models/Comfy-Org/MiniMax-H3/resolve/master/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors"),
                    "Comfy-Org/MiniMax-H3",
                    "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
                    "main",
                ),
                vae_video_int8.clone(),
                vae_audio.clone(),
                preview_tae.clone(),
            ],
        ),
        (
            "video_fl2va_int8",
            "MiniMax-H3 首尾帧专精主模型（FL2VA INT8）",
            "文生视频、首尾帧过渡与无缝循环专用满血主模型，可配合 LightX2V 8 步加速及 pi-H3 使用",
            "首尾帧 / T2V",
            "core",
            16,
            vec![file_spec(
                "fl2va_int8",
                "FL2VA 首尾帧/文生视频主模型 (INT8)",
                "diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors",
                20_970_379_616,
                Some("e889202c41dafb67b10d67b97f0d8541508036a6090af23425a5c2615d03c47a"),
                Some("https://www.modelscope.cn/models/Comfy-Org/MiniMax-H3/resolve/master/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors"),
                "Comfy-Org/MiniMax-H3",
                "diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors",
                "main",
            )],
        ),
        (
            "video_fl2va_int4",
            "MiniMax-H3 首尾帧轻量主模型（FL2VA INT4）",
            "11.8 GB 轻量化首尾帧/文生视频主模型，适配 6–16 GB 显卡，24 GB 显卡支持 25 秒单次常驻",
            "首尾帧轻量",
            "core",
            6,
            vec![file_spec(
                "fl2va_int4",
                "FL2VA 首尾帧/文生视频主模型 (INT4)",
                "diffusion_models/minimax-h3-fl2va-int4.safetensors",
                11_773_627_872,
                Some("6ec95525090051baf6f2611c8ded5829141aea41534d50f51641f0c3ec36646c"),
                None,
                "sfumato-ai/MiniMax-H3-INT4",
                "dit/minimax-h3-fl2va-int4.safetensors",
                "main",
            )],
        ),
        (
            "video_fasth3_omni",
            "FastH3 Omni 八步一体化视频模型（INT8）",
            "自带 8 步蒸馏与 32-bin 音频头，无需额外加载加速 LoRA 即可直出带声画同步视频",
            "内置 8 步",
            "core",
            16,
            vec![file_spec(
                "fasth3_omni_int8",
                "FastH3 OmniRef 8 步主模型 (INT8)",
                "diffusion_models/fasth3_omniref_8step_pruned_int8_convrot.safetensors",
                22_213_723_064,
                Some("851b2dc9670ed864b7f1e951ac9da047d83b1c04ded9bfcc1a9e5bba0ee33f80"),
                Some("https://www.modelscope.cn/models/FastVideo/FastH3-Omni-Comfy/resolve/master/diffusion_models/fasth3_omniref_8step_pruned_int8_convrot.safetensors"),
                "FastVideo/FastH3-Omni-Comfy",
                "diffusion_models/fasth3_omniref_8step_pruned_int8_convrot.safetensors",
                "main",
            )],
        ),
        (
            "video_core_nvfp4",
            "MiniMax-H3 Blackwell 专属套件（NVFP4）",
            "仅限 RTX 50 系 / PRO 6000（sm_120）显卡，原生硬件 FP4 加速，提速 1.3× 且显存直降 32%",
            "RTX 50 专属",
            "core",
            16,
            vec![
                file_spec(
                    "ref2va_nvfp4",
                    "Ref2VA 视频主模型 (NVFP4)",
                    "diffusion_models/minimax-h3-ref2va-nvfp4.safetensors",
                    12_827_373_912,
                    Some("db35cdde470697d0d542aa3c39a30406b0d8c8229bbd3299efed1308e3e00fba"),
                    None,
                    "sfumato-ai/MiniMax-H3-NVFP4",
                    "dit/minimax-h3-ref2va-nvfp4.safetensors",
                    "main",
                ),
                file_spec(
                    "fl2va_nvfp4",
                    "FL2VA 首尾帧主模型 (NVFP4)",
                    "diffusion_models/minimax-h3-fl2va-nvfp4.safetensors",
                    12_827_373_904,
                    Some("42e5bb5318110444d5883f9912991b3b2befb303e1d29965c0ef4b28e792e931"),
                    None,
                    "sfumato-ai/MiniMax-H3-NVFP4",
                    "dit/minimax-h3-fl2va-nvfp4.safetensors",
                    "main",
                ),
                file_spec(
                    "qwen3vl_nvfp4",
                    "Qwen3-VL 32B 文本编码器 (NVFP4-AWQ)",
                    "text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
                    15_687_142_551,
                    Some("35a88d51044231fe332301d7a62aa81e3f2cba62febeb446e2c1e3e0ef76f2c6"),
                    Some("https://www.modelscope.cn/models/Comfy-Org/MiniMax-H3/resolve/master/text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"),
                    "Comfy-Org/MiniMax-H3",
                    "text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
                    "main",
                ),
                vae_video_int8,
                vae_audio,
                preview_tae,
            ],
        ),
        // ==================== 2. 静帧与修图 (image) ====================
        (
            "image_ideogram_int8",
            "Ideogram 4.6 dev 静帧生图与多图修图套件（INT8）",
            "2 秒直出 1K–2K 海报与精准文字排版，原生支持无蒙版修图（Snapback 锁背景）与多参考换装；推荐通过国内高速源直连",
            "修图 / 排版旗舰",
            "image",
            8,
            vec![
                file_spec(
                    "ideogram_4_6_int8",
                    "Ideogram 4.6 dev 图像主模型 (INT8)",
                    "diffusion_models/ideogram_4.6_int8_convrot.safetensors",
                    9_588_217_306,
                    None,
                    Some("https://www.modelscope.cn/models/ideogram-ai/Ideogram-4.6-dev-Comfy/resolve/master/diffusion_models/ideogram_4.6_int8_convrot.safetensors"),
                    "ideogram-ai/Ideogram-4.6-dev-Comfy",
                    "diffusion_models/ideogram_4.6_int8_convrot.safetensors",
                    "main",
                ),
                file_spec(
                    "qwen3vl_8b_int8",
                    "Qwen3-VL 8B 文本编码器 (INT8)",
                    "text_encoders/qwen3vl_8b_int8_convrot.safetensors",
                    9_350_798_360,
                    None,
                    Some("https://www.modelscope.cn/models/ideogram-ai/Ideogram-4.6-dev-Comfy/resolve/master/text_encoders/qwen3vl_8b_int8_convrot.safetensors"),
                    "ideogram-ai/Ideogram-4.6-dev-Comfy",
                    "text_encoders/qwen3vl_8b_int8_convrot.safetensors",
                    "main",
                ),
                file_spec(
                    "flux2_vae",
                    "Flux.2 32 通道图像解码器 (VAE)",
                    "vae/flux2-vae.safetensors",
                    336_211_292,
                    None,
                    Some("https://www.modelscope.cn/models/ideogram-ai/Ideogram-4.6-dev-Comfy/resolve/master/vae/flux2-vae.safetensors"),
                    "ideogram-ai/Ideogram-4.6-dev-Comfy",
                    "vae/flux2-vae.safetensors",
                    "main",
                ),
            ],
        ),
        (
            "image_h3_16mp_int8",
            "MiniMax-H3-Image 原生 16MP 静帧套件（INT8）",
            "6 步原生直出最高 16.82 MP（3552×4736）超清电影剧照与人物定妆照，适合 24 GB 显卡",
            "16MP 满血",
            "image",
            16,
            vec![
                file_spec(
                    "h3_image_int8",
                    "MiniMax-H3-Image 静帧主模型 (INT8)",
                    "diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors",
                    20_979_314_802,
                    Some("83eb140f1ff95c068f8a6886e6d3f3d0d4ab2e07bb2fe6d2ef992a51146ee622"),
                    Some("https://www.modelscope.cn/models/Comfy-Org/MiniMax-H3-Image/resolve/master/diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors"),
                    "Comfy-Org/MiniMax-H3-Image",
                    "diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors",
                    "main",
                ),
                ostris_image_vae.clone(),
            ],
        ),
        (
            "image_h3_16mp_int4",
            "MiniMax-H3-Image 原生 16MP 静帧轻量套件（INT4）",
            "11.8 GB 轻量化 16MP 静帧主模型，8–16 GB 显卡即可流畅直出 4K 剧照与角色参考图",
            "16MP 轻量",
            "image",
            6,
            vec![
                file_spec(
                    "h3_image_int4",
                    "MiniMax-H3-Image 静帧主模型 (INT4)",
                    "diffusion_models/minimax-h3-image-int4.safetensors",
                    11_778_080_728,
                    Some("6ae05bbf938790fca7642f462135ad0043117403d600f1abb6f8611dbc88415c"),
                    None,
                    "sfumato-ai/MiniMax-H3-INT4",
                    "dit/minimax-h3-image-int4.safetensors",
                    "main",
                ),
                ostris_image_vae.clone(),
            ],
        ),
        (
            "image_workshop_ostris",
            "静帧出图解码器（Ostris 2D Image VAE）",
            "工作坊快速生成角色定妆照、场景底图与高分辨率静帧海报的必备 2D 解码器，可复用已有视频主模型",
            "工作坊必备",
            "image",
            6,
            vec![ostris_image_vae],
        ),
        // ==================== 3. 加速与蒸馏 (turbo) ====================
        (
            "turbo_loras",
            "极速出片基础加速包（Pika 6 步 / LightX2V 8 步）",
            "强烈推荐：将单镜采样步数从 25 步降至 6–8 步，提速 3–4 倍，秒级预览构图与节奏",
            "强烈推荐",
            "turbo",
            6,
            vec![
                file_spec(
                    "pika_ref2va_6step",
                    "Pika Flex Ref2VA 6 步加速 LoRA",
                    "loras/pika_h3_flex_ref2va_v1_bf16.safetensors",
                    1_956_172_304,
                    Some("de3745ceb7d8d5c20898dd8fa3a05f1c0b00089ccd55297b2a8bab95c766b0e0"),
                    Some("https://www.modelscope.cn/models/Comfy-Org/MiniMax-H3/resolve/master/loras/pika_h3_flex_ref2va_v1_bf16.safetensors"),
                    "Comfy-Org/MiniMax-H3",
                    "loras/pika_h3_flex_ref2va_v1_bf16.safetensors",
                    "main",
                ),
                file_spec(
                    "fl2v_turbo_8step",
                    "LightX2V FL2V 首尾帧 8 步加速 LoRA",
                    "loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",
                    1_956_193_000,
                    Some("2339acdf19bfe123f46b971ea35d367a84adb85de43627e1eceafa5a5b2b111e"),
                    Some("https://www.modelscope.cn/models/Comfy-Org/MiniMax-H3/resolve/master/loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors"),
                    "Comfy-Org/MiniMax-H3",
                    "loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",
                    "main",
                ),
            ],
        ),
        (
            "turbo_anyflow2",
            "NVIDIA AnyFlow 2.0 四步极速蒸馏包",
            "Apache-2.0 开源 4 步连续蒸馏 LoRA，比 Pika 6 步再提速 1.65×，支持 4/6/8 步自由切换",
            "4 步极速",
            "turbo",
            6,
            vec![
                file_spec(
                    "anyflow2_ref2va_4step",
                    "AnyFlow 2.0 Ref2VA 4 步 LoRA",
                    "loras/anyflow2_h3_ref2va_33b_4step_bf16.safetensors",
                    2_781_163_424,
                    Some("edd7064a18d9d491be483fae8474800cd3d9a60ef6295c9b2d46493448251262"),
                    None,
                    "sfumato-ai/AnyFlow2-H3-safetensors",
                    "anyflow2_h3_ref2va_33b_4step_bf16.safetensors",
                    "main",
                ),
                file_spec(
                    "anyflow2_t2va_4step",
                    "AnyFlow 2.0 T2VA / FL2VA 4 步 LoRA",
                    "loras/anyflow2_h3_t2va_33b_4step_bf16.safetensors",
                    2_781_163_424,
                    Some("22234786c8abab54e06c4dabfc848ab0815b4b06f298be05184a053f563d5f9e"),
                    None,
                    "sfumato-ai/AnyFlow2-H3-safetensors",
                    "anyflow2_h3_t2va_33b_4step_bf16.safetensors",
                    "main",
                ),
            ],
        ),
        (
            "turbo_pih3_dwd",
            "Stanford pi-H3 1.5 免解码极速包（2 步 / 4 步）",
            "无需 2.4B Video VAE 直接解码像素，2 步秒出草稿、4 步高速成片并生成立体声音轨（搭配 FL2VA INT8）",
            "免 VAE 解码",
            "turbo",
            8,
            vec![
                file_spec(
                    "pih3_1_5_4step_dwd",
                    "pi-H3 1.5 四步 DWD 适配器 (INT8)",
                    "loras/pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors",
                    2_192_176_240,
                    Some("107f17aa1b6e4e228f0fdfd7620090546c6b23fdc6a90d515a33dcfff7b7f3a6"),
                    Some("https://www.modelscope.cn/models/Lakonik/pi-H3/resolve/master/pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors"),
                    "Lakonik/pi-H3",
                    "pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors",
                    "main",
                ),
                file_spec(
                    "pih3_1_5_2step_dwd",
                    "pi-H3 1.5 两步草稿 DWD 适配器 (INT8)",
                    "loras/pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors",
                    2_192_176_240,
                    Some("486ec7a69badeafadc12876c6a45321f83dcbfb55775dd4f222e04657a3a9a5c"),
                    Some("https://www.modelscope.cn/models/Lakonik/pi-H3/resolve/master/pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors"),
                    "Lakonik/pi-H3",
                    "pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors",
                    "main",
                ),
            ],
        ),
        (
            "turbo_codecopsd",
            "CodecOPSD 参考流压缩加速 LoRA",
            "对参考视频执行 H.264 运动矢量剪枝，显著降低多参考视频显存占用并提速约 1.4×",
            "长参考提速",
            "turbo",
            6,
            vec![file_spec(
                "codecopsd_ref2va",
                "CodecOPSD Ref2VA 参考压缩 LoRA",
                "loras/codecopsd_minimax_h3_ref2va.safetensors",
                2_620_463_888,
                Some("6836d3496613f806e2c3bd69b81e267c9f8741a0bb9ef24ad1ea3692ed1b79c8"),
                Some("https://www.modelscope.cn/models/HikariDawn/CodecOPSD-H3-Ref2VA/resolve/master/codecopsd_minimax_h3_ref2va.safetensors"),
                "HikariDawn/CodecOPSD-H3-Ref2VA",
                "codecopsd_minimax_h3_ref2va.safetensors",
                "main",
            )],
        ),
        // ==================== 4. 高清放大 (upscale) ====================
        (
            "upscale_relayvsr",
            "RelayVSR 2x 极速超清增强包",
            "单镜 3 秒完成 2x 高清放大，自动保留原帧率与立体声音轨，最低 3 GB 显存即可稳定运行",
            "2x 极速",
            "upscale",
            4,
            vec![
                file_spec(
                    "relayvsr_x2",
                    "RelayVSR x2 超分主模型 (INT8)",
                    "upscale_models/relayvsr_x2_lightx2v_int8_convrot.safetensors",
                    5_163_295_248,
                    Some("240e75e0c17cf2845d559b25254a230ff7458f81449d7a8c5e7e3fb8275c7b3c"),
                    Some("https://www.modelscope.cn/models/Comfy-Org/RelayVSR/resolve/master/diffusion_models/relayvsr_x2_lightx2v_int8_convrot.safetensors"),
                    "Comfy-Org/RelayVSR",
                    "diffusion_models/relayvsr_x2_lightx2v_int8_convrot.safetensors",
                    "main",
                ),
                file_spec(
                    "relayvsr_vae",
                    "RelayVSR x2 Flash VAE (FP32)",
                    "vae/relayvsr_flash_vae_x2_fp32.safetensors",
                    127_759_464,
                    Some("b5bb0339acb5b52545911ea29a51b4c5b805776a779222b5a14591571f42e21c"),
                    Some("https://www.modelscope.cn/models/Comfy-Org/RelayVSR/resolve/master/vae/relayvsr_flash_vae_x2_fp32.safetensors"),
                    "Comfy-Org/RelayVSR",
                    "vae/relayvsr_flash_vae_x2_fp32.safetensors",
                    "main",
                ),
            ],
        ),
        (
            "upscale_relayvsr_x4",
            "RelayVSR 4x 极速超清增强包",
            "1 步完成 4 倍高清放大（720p 直出近 4K/5K），支持视频与静帧，自动保留原音频与帧率",
            "4x 极速",
            "upscale",
            6,
            vec![
                file_spec(
                    "relayvsr_x4",
                    "RelayVSR x4 超分主模型 (INT8)",
                    "upscale_models/relayvsr_x4_int8_convrot.safetensors",
                    5_164_179_952,
                    Some("21303b3c5f9ab4e1fd3fe00df5dd2e0b343f0cf2e3d269e03a9872000a313a2e"),
                    Some("https://www.modelscope.cn/models/Comfy-Org/RelayVSR/resolve/master/diffusion_models/relayvsr_x4_int8_convrot.safetensors"),
                    "Comfy-Org/RelayVSR",
                    "diffusion_models/relayvsr_x4_int8_convrot.safetensors",
                    "main",
                ),
                file_spec(
                    "relayvsr_vae_x4",
                    "RelayVSR x4 Flash VAE (FP32)",
                    "vae/relayvsr_flash_vae_x4_fp32.safetensors",
                    127_759_784,
                    Some("7b8b8c99275fd5c4501b0589cc7b4c4506456a5df83160ef4e207e147b30f714"),
                    Some("https://www.modelscope.cn/models/Comfy-Org/RelayVSR/resolve/master/vae/relayvsr_flash_vae_x4_fp32.safetensors"),
                    "Comfy-Org/RelayVSR",
                    "vae/relayvsr_flash_vae_x4_fp32.safetensors",
                    "main",
                ),
            ],
        ),
        (
            "upscale_seedvr2_3b",
            "SeedVR2 3B 质感超清增强包（INT8）",
            "3D 时序一致扩散超分，人像皮肤毛孔与画面质感自然不闪烁，预量化 INT8 兼容 4 GB+ 显存",
            "质感 2x",
            "upscale",
            4,
            vec![
                file_spec(
                    "seedvr2_3b_int8",
                    "SeedVR2 3B 超分主模型 (INT8)",
                    "upscale_models/seedvr2_3b_int8_convrot.safetensors",
                    3_458_259_704,
                    Some("c3dec8bcc5916843a8a858572970597462e1f2dc598d6dfd818f6cd40f53a157"),
                    Some("https://www.modelscope.cn/models/Comfy-Org/SeedVR2/resolve/master/diffusion_models/seedvr2_3b_int8_convrot.safetensors"),
                    "Comfy-Org/SeedVR2",
                    "diffusion_models/seedvr2_3b_int8_convrot.safetensors",
                    "main",
                ),
                seedvr2_ema_vae.clone(),
            ],
        ),
        (
            "upscale_seedvr2_7b",
            "SeedVR2 7B Sharp 旗舰细节超清包（INT8）",
            "旗舰级特写镜头锐化与纹理重绘超分，速度比 ComfyUI 快 2×，同时支持视频与 2D 静帧",
            "7B 旗舰",
            "upscale",
            10,
            vec![
                file_spec(
                    "seedvr2_7b_sharp_int8",
                    "SeedVR2 7B Sharp 超分主模型 (INT8)",
                    "upscale_models/seedvr2_7b_sharp_int8_convrot.safetensors",
                    8_334_897_976,
                    Some("db48be2f1cc7e36b01a2aa529810f5d9c6a971edd29be225cf1b0eb18d51c366"),
                    Some("https://www.modelscope.cn/models/Comfy-Org/SeedVR2/resolve/master/diffusion_models/seedvr2_7b_sharp_int8_convrot.safetensors"),
                    "Comfy-Org/SeedVR2",
                    "diffusion_models/seedvr2_7b_sharp_int8_convrot.safetensors",
                    "main",
                ),
                seedvr2_ema_vae,
            ],
        ),
        (
            "upscale_latent_2k",
            "潜空间 2K 精修放大包（Latent 3D & TaoMate-RefVSR）",
            "在潜空间阶段直接升维至 2K 并补充全新高频细节，支持官方 3D 放大器与 TaoMate 参考引导放大",
            "潜空间 2K",
            "upscale",
            12,
            vec![
                file_spec(
                    "h3_latent_upscaler_3d",
                    "MiniMax-H3 3D 潜空间放大器 (BF16)",
                    "latent_upscale_models/minimax_h3_latent_upscaler_3d_v1_bf16.safetensors",
                    690_592_992,
                    Some("4f57821f5837f32f7142b67d815606dbd7550f194e5c769f7d6c3f83b146a5e6"),
                    None,
                    "Comfy-Org/MiniMax-H3",
                    "latent_upscale_models/minimax_h3_latent_upscaler_3d_v1_bf16.safetensors",
                    "main",
                ),
                file_spec(
                    "taomate_refvsr_upsampler",
                    "TaoMate-RefVSR 空间残差放大器",
                    "latent_upscale_models/taomate_refvsr_upsampler.safetensors",
                    1_382_224_896,
                    Some("f7f439ad819d257f2c1615fd7bf2b82872f15ad27d1dfc7d831c711c33660d64"),
                    Some("https://www.modelscope.cn/models/TaoLiveAIGC/TaoMate-RefVSR/resolve/master/upsampler.safetensors"),
                    "TaoLiveAIGC/TaoMate-RefVSR",
                    "upsampler.safetensors",
                    "main",
                ),
                file_spec(
                    "taomate_refvsr_adapter",
                    "TaoMate-RefVSR 配套精修 LoRA",
                    "loras/taomate_refvsr_adapter.safetensors",
                    2_480_974_048,
                    Some("c23399f5b9d848308f9620cbb2f62b711f797b379d649d5b00df3c4061b71f86"),
                    Some("https://www.modelscope.cn/models/TaoLiveAIGC/TaoMate-RefVSR/resolve/master/adapter.safetensors"),
                    "TaoLiveAIGC/TaoMate-RefVSR",
                    "adapter.safetensors",
                    "main",
                ),
            ],
        ),
        // ==================== 5. 视频编辑与控图 (editing) ====================
        (
            "edit_viggle_remake_int8",
            "Viggle Remake 角色替换与视频编辑套件（INT8）",
            "6 步完成三视图人物替换（Swap）与关键帧物体擦除编辑（Edit），24 GB 满血画质，可按需单选下载",
            "换脸 / 擦除",
            "editing",
            16,
            vec![
                file_spec(
                    "viggle_swap_int8",
                    "Viggle Remake 角色替换主模型 (Swap INT8)",
                    "diffusion_models/viggle_remake_swap_pruned_int8_convrot.safetensors",
                    20_970_379_616,
                    Some("7ba8cf79f8f09944f743f99b69d85300a70a4bc9493156cb1fff3a68a9716a47"),
                    Some("https://www.modelscope.cn/models/Viggle/Viggle-Remake/resolve/master/int8/viggle_remake_swap_pruned_int8_convrot.safetensors"),
                    "Viggle/Viggle-Remake",
                    "int8/viggle_remake_swap_pruned_int8_convrot.safetensors",
                    "main",
                ),
                file_spec(
                    "viggle_edit_int8",
                    "Viggle Remake 视频编辑主模型 (Edit INT8)",
                    "diffusion_models/viggle_remake_edit_pruned_int8_convrot.safetensors",
                    20_970_379_616,
                    Some("ff13b0b61d1e0e702e21de6a2bbc284b9e0006a31f3cd047daec303dab6b3155"),
                    Some("https://www.modelscope.cn/models/Viggle/Viggle-Remake/resolve/master/int8/viggle_remake_edit_pruned_int8_convrot.safetensors"),
                    "Viggle/Viggle-Remake",
                    "int8/viggle_remake_edit_pruned_int8_convrot.safetensors",
                    "main",
                ),
            ],
        ),
        (
            "edit_viggle_remake_int4",
            "Viggle Remake 角色替换与视频编辑轻量套件（INT4）",
            "显存直降 9 GB，适合 8–16 GB 显卡流畅运行人物替换与视频擦除，支持按需单下 Swap 或 Edit",
            "轻量换脸",
            "editing",
            6,
            vec![
                file_spec(
                    "viggle_swap_int4",
                    "Viggle Remake 角色替换主模型 (Swap INT4)",
                    "diffusion_models/viggle-remake-swap-int4.safetensors",
                    11_773_627_872,
                    Some("b1a22f70f03cfa7f8f5337f7c1eba2e3d8431f0994aef27c4d0aa9eba35090de"),
                    None,
                    "sfumato-ai/Viggle-Remake-INT4",
                    "dit/viggle-remake-swap-int4.safetensors",
                    "main",
                ),
                file_spec(
                    "viggle_edit_int4",
                    "Viggle Remake 视频编辑主模型 (Edit INT4)",
                    "diffusion_models/viggle-remake-edit-int4.safetensors",
                    11_773_627_872,
                    Some("0b8663f2fd88393a99b092623c345a981cc7efff87405febd55e426e20a6a83f"),
                    None,
                    "sfumato-ai/Viggle-Remake-INT4",
                    "dit/viggle-remake-edit-int4.safetensors",
                    "main",
                ),
            ],
        ),
        (
            "edit_controlnet_union",
            "Fun ControlNet-Union v2 视频控图套件（INT8）",
            "统一支持 Depth 深度、Pose 骨骼姿态与 Canny 线稿精准控制视频构图与动作（需搭配 INT8 主模型）",
            "深度 / 姿态 / 线稿",
            "editing",
            8,
            vec![file_spec(
                "h3_controlnet_union_v2",
                "MiniMax-H3 Fun ControlNet-Union 2.0 (INT8)",
                "model_patches/minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors",
                4_531_220_608,
                Some("890af58bb350f0c2f6c409b1c67ea8f4196654297d037769b72de1e6f504c612"),
                Some("https://www.modelscope.cn/models/Comfy-Org/MiniMax-H3/resolve/master/model_patches/minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors"),
                "Comfy-Org/MiniMax-H3",
                "model_patches/minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors",
                "main",
            )],
        ),
        (
            "edit_video_vae_fp16",
            "MiniMax-H3 高精度视频解码器（Video VAE FP16）",
            "可选无损 FP16 视频解码器，提供极致暗部层次与色彩保真（未安装时自动使用 INT8 解码器）",
            "高精解码",
            "editing",
            8,
            vec![file_spec(
                "vae_video_fp16",
                "MiniMax-H3 Video VAE (原生 FP16)",
                "vae/minimax_h3_video_vae_fp16.safetensors",
                5_207_808_496,
                Some("7c1f131492e7eddacaac9069a61b81bdd39de5cc96561e677c5eab1cdce5e522"),
                Some("https://www.modelscope.cn/models/Comfy-Org/MiniMax-H3/resolve/master/vae/minimax_h3_video_vae_fp16.safetensors"),
                "Comfy-Org/MiniMax-H3",
                "vae/minimax_h3_video_vae_fp16.safetensors",
                "main",
            )],
        ),
    ];

    let inventory = scan_model_inventory(paths, cfg);
    raw_packs
        .into_iter()
        .map(|(id, title, subtitle, badge, cat, min_vram, mut files)| {
            let mut total_bytes = 0u64;
            let mut installed_bytes = 0u64;
            for f in &mut files {
                total_bytes += f.bytes;
                if let Some((loc, is_ext)) = find_installed_file(paths, cfg, &f.dest_rel) {
                    f.installed = true;
                    f.installed_location = Some(loc);
                    f.is_external = is_ext;
                    installed_bytes += f.bytes;
                } else {
                    f.reusable_name = reusable_weight(&f.id, &inventory, &cfg.quant_profile);
                }
            }
            let installed = files.iter().all(|f| f.installed);
            ModelPackInfo {
                id: id.to_string(),
                title: title.to_string(),
                subtitle: subtitle.to_string(),
                badge: badge.to_string(),
                category: cat.to_string(),
                min_vram_gb: min_vram,
                total_bytes,
                installed_bytes,
                installed,
                recommended: (id == recommended_pack_id || id == "turbo_loras")
                    && files.iter().any(|f| f.should_download(None))
                    && !(cat == "core" && inventory.video_ready)
                    && !(id == "turbo_loras" && inventory.default_ref2va_turbo.is_some()),
                files,
            }
        })
        .collect()
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn exact_files_and_reused_weights_have_separate_download_rules() {
        let mut paths = AppPaths::discover().unwrap();
        let root = std::env::temp_dir().join(format!("tela-catalog-{}", uuid::Uuid::new_v4()));
        paths.models_dir = root.join("models");
        let cfg = AppConfig {
            comfyui_models_dir: Some(root.join("shared").to_string_lossy().into_owned()),
            ..Default::default()
        };
        let write = |rel: &str, contents: &[u8]| {
            let file = root.join(rel);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, contents).unwrap();
        };
        write("models/diffusion_models/minimax_h3_hybrid_fl2va_ref2va_b25-49.safetensors", b"hybrid");
        write("models/diffusion_models/minimax_h3_image_pruned_bf16.safetensors", b"image");
        write("shared/clip/qwen3vl_8b_int8_convrot.safetensors", b"ideogram");
        write("models/text_encoders/qwen3vl_32b_minimax_h3_int4.safetensors", b"");
        let packs = build_model_packs(&paths, &cfg, "video_core_int4");
        let core = packs.iter().find(|p| p.id == "video_core_int4").unwrap();
        let main = &core.files[0];
        assert!(!main.installed && !main.should_download(None));
        assert!(main.reusable_name.as_deref().unwrap().contains("hybrid"));
        assert!(main.should_download(Some("ref2va_int4")));
        assert!(!main.should_download(Some("qwen3vl_int4")));
        assert!(core.files[1].should_download(None)); // 8B cannot replace 32B
        write("shared/clip/qwen3vl_32b_minimax_h3_int8_convrot.safetensors", b"32b");
        write("models/vae/minimax_h3_video_vae_int8_convrot.safetensors", b"video");
        write("models/vae/minimax_h3_audio_vae_fp32.safetensors", b"audio");
        write("models/vae/minimax_h3_image_vae_fp16.safetensors", b"image");
        write("models/vae_approx/taeh3_decoder_int8.safetensors", b"preview");
        let packs = build_model_packs(&paths, &cfg, "video_core_int4");
        for id in ["video_core_int4", "video_core_int8", "video_fl2va_int8", "image_h3_16mp_int8"] {
            let pack = packs.iter().find(|p| p.id == id).unwrap();
            assert!(!pack.recommended && !pack.installed);
            assert!(!pack.files.iter().any(|f| f.should_download(None)), "{id}");
        }
        let int8 = packs.iter().find(|p| p.id == "video_core_int8").unwrap();
        assert!(int8.files[1].installed && int8.files[1].is_external);
        assert!(!int8.files[1].should_download(Some("qwen3vl_int8")));
        let ideo = packs.iter().find(|p| p.id == "image_ideogram_int8").unwrap();
        assert!(ideo.files[0].should_download(None));
        fs::remove_dir_all(root).unwrap();
    }
}
