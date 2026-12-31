//! 快速创作工作坊（Quick Studio Lab）模块：
//! - `store`: 历史列表持久化、参考素材流式哈希去重暂存、一键转入导演台项目
//! - `video`: 快速视频创作（文生/首尾帧/全能参考 + 滑窗长镜 + Turbo 加速引擎）
//! - `upscale`: 静图与视频超清放大（RelayVSR / SeedVR2 / TaoMate-RefVSR）
//! - `image`: 静帧文生图、参考编辑、一键二次采样精修与两轮串联细化

mod image;
pub(crate) mod store;
mod upscale;
mod video;

#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};

pub use crate::tela::image_exec::{build_image_latent_upscaler_spec, compute_scaled_image_dims};
pub use image::{run_quick_image, run_quick_image_with_source};
pub use store::{delete_history_item, list_history, promote_to_project, stage_quick_input};
pub use upscale::{build_upscaler_spec, run_quick_upscale, run_quick_upscale_with_source};
pub use video::{run_quick_video, run_quick_video_with_source};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickOutputItem {
    pub id: String,
    pub kind: String, // "video" | "image" | "upscale"
    pub prompt: String,
    pub rel_path: String,
    #[serde(default)]
    pub thumb_rel_path: Option<String>,
    #[serde(default)]
    pub source_rel_path: Option<String>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub duration_sec: Option<f64>,
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub seed: Option<i64>,
    #[serde(default)]
    pub wall_ms: Option<f64>,
    pub created_at: i64,
}

/// TELA MiniMax-H3 全能参考各媒介上限（对齐 C++ `stages.h` k_max_guides=16 / k_max_audio_refs=16）
pub const MAX_QUICK_REF_IMAGES: usize = 16;
pub const MAX_QUICK_REF_VIDEOS: usize = 16;
pub const MAX_QUICK_REF_AUDIOS: usize = 16;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickVideoRequest {
    #[serde(default)]
    pub refmod_id: Option<String>,
    #[serde(default)]
    pub refmod_strength: Option<f64>,
    pub prompt: String,
    pub aspect_ratio: String,
    pub duration_sec: f64,
    pub preset: String, // "turbo_draft" | "spectral_fast" | "standard" | "master_vsr"
    pub audio_mode: String, // "generate" | "mute"
    #[serde(default)]
    pub ref_mode: Option<String>, // "none" | "keyframes" | "omni"
    #[serde(default)]
    pub first_frame_path: Option<String>,
    #[serde(default)]
    pub last_frame_path: Option<String>,
    #[serde(default)]
    pub ref_image_paths: Vec<String>,
    #[serde(default)]
    pub ref_video_paths: Vec<String>,
    #[serde(default)]
    pub ref_audio_paths: Vec<String>,
    #[serde(default)]
    pub seed: Option<i64>,
    /// 极速加速引擎："auto" | "anyflow2" | "pih3_4step" | "pih3_2step" | "fasth3"
    #[serde(default)]
    pub turbo_engine: Option<String>,
    /// 潜空间 3D 2x 精修开关（需已安装 minimax_h3_latent_upscaler_3d）
    #[serde(default)]
    pub latent_upscale: Option<bool>,
    /// CodecOPSD 参考视频词元压缩加速开关（仅全能参考带视频且 ≤15s 时生效）
    #[serde(default)]
    pub codec_opsd: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickImageRequest {
    /// "generate" | "edit" | "refine"（refine 对已有图片做 ComfyUI 式二次采样细化）
    pub mode: String,
    pub prompt: String,
    pub aspect_ratio: String,
    #[serde(default = "default_img_mp")]
    pub megapixels: f64,
    #[serde(default)]
    pub source_image_path: Option<String>,
    /// 多图参考路径（支持 Ideogram 4.6 多参考图融合与修图）
    #[serde(default)]
    pub ref_image_paths: Vec<String>,
    #[serde(default)]
    pub snapback: Option<bool>,
    #[serde(default)]
    pub seed: Option<i64>,
    /// 可选指定生图模型："auto" | "h3_image" | "ideogram" 或具体 safetensors 文件名
    #[serde(default)]
    pub model: Option<String>,
    /// 开启二次采样细化（H3-Image 文生图放大走原生潜空间 3D 放大二次采样；Ideogram 4.6 / 原尺寸 / 修图走两轮串联精修）
    #[serde(default)]
    pub second_pass: Option<bool>,
    /// 二次采样目标倍率（1.0 = 原尺寸精修 / 1.5 / 2.0）
    #[serde(default)]
    pub second_pass_scale: Option<f64>,
    /// 二次采样重绘幅度（0.15..=0.75，默认 0.38）
    #[serde(default)]
    pub second_pass_denoise: Option<f64>,
    /// 二次采样步数（H3-Image 默认 4~6，Ideogram 4.6 默认 12）
    #[serde(default)]
    pub second_pass_steps: Option<u32>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickUpscaleOptions {
    /// 目标放大倍率（SeedVR2 支持 1.5 / 2.0 / 3.0 / 4.0；RelayVSR 由权重决定 2x 或 4x）
    #[serde(default)]
    pub scale: Option<f64>,
    /// RelayVSR 细节锐化强度（0.0..=1.0）
    #[serde(default)]
    pub detail: Option<f64>,
    /// RelayVSR 视频刷新间隔帧数（>= 1，仅视频有效）
    #[serde(default)]
    pub interval: Option<u32>,
    /// SeedVR2 色彩校正算法："lab" | "wavelet" | "adain" | "off"
    #[serde(default)]
    pub color_fix: Option<String>,
    /// SeedVR2 纹理细节注入幅度（0.0..=0.5）
    #[serde(default)]
    pub noise: Option<f64>,
    /// SeedVR2 显存分块尺寸（像素，如 512 / 768 / 1024）
    #[serde(default)]
    pub tile: Option<u32>,
    /// SeedVR2 分块重叠像素（如 32 / 64 / 96）
    #[serde(default)]
    pub tile_overlap: Option<u32>,
    /// SeedVR2 视频时序批帧数（自动对齐 4k+1，如 5 / 9 / 13 / 17；仅视频有效）
    #[serde(default)]
    pub batch: Option<u32>,
    /// SeedVR2 视频时序重叠帧数（0..=4；仅视频有效）
    #[serde(default)]
    pub overlap: Option<u32>,
    /// 随机种子（> 0 时固定）
    #[serde(default)]
    pub seed: Option<i64>,
    /// TaoMate-RefVSR 引导精修提示词（仅视频）
    #[serde(default)]
    pub prompt: Option<String>,
    /// TaoMate-RefVSR 精修重绘幅度（0.15..=0.85）
    #[serde(default)]
    pub denoise: Option<f64>,
    /// TaoMate-RefVSR 步数（1 或 2）
    #[serde(default)]
    pub steps: Option<u32>,
}

fn default_img_mp() -> f64 {
    1.0
}
