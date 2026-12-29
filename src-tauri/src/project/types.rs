// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorMediaRef {
    /// 相对于便携根目录的路径（例如 projects/<id>/assets/xxx.png），严禁 base64
    pub rel_path: String,
    #[serde(default)]
    pub original_name: Option<String>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub duration_sec: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorAsset {
    pub id: String,
    pub kind: String, // "image" | "video" | "audio"
    pub slot_index: usize,
    pub alias: String,
    pub rel_path: String,
    #[serde(default)]
    pub original_name: Option<String>,
    #[serde(default)]
    pub thumb_rel_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorShotLora {
    pub name: String,
    pub strength: f64,
    #[serde(default = "default_lora_mode")]
    pub mode: String, // "fold" | "branch"
    pub active: bool,
}

fn default_lora_mode() -> String {
    "fold".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorSourceClip {
    pub id: String,
    pub rel_path: String,
    #[serde(default)]
    pub original_name: Option<String>,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub duration_sec: f64,
    pub frame_count: u32,
    #[serde(default)]
    pub has_audio: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorSourceTimeline {
    #[serde(default)]
    pub clips: Vec<DirectorSourceClip>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorRemakePin {
    pub id: String,
    pub rel_path: String,
    pub frame: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorShotTake {
    pub id: String,
    pub rel_path: String,
    #[serde(default)]
    pub thumb_rel_path: Option<String>,
    #[serde(default)]
    pub seed: Option<i64>,
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub duration_sec: Option<f64>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub wall_ms: Option<f64>,
    pub created_at: i64,
    #[serde(default)]
    pub starred: bool,
    /// 对比原片相对路径（超清放大=原Take，视频重绘/蒙版/ControlNet=原视频或控制参考），纯文生/图生为 None
    #[serde(default)]
    pub source_rel_path: Option<String>,
    /// 若源自本镜的某个历史 Take（如超清放大或基于已有 Take 的局部蒙版重绘），记录其 take_id
    #[serde(default)]
    pub source_take_id: Option<String>,
    /// 对比类型："upscale" | "repaint" | "remake" | "mask" | "controlnet"
    #[serde(default)]
    pub compare_kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorShot {
    pub id: String,
    pub title: String,
    pub mode: String, // "t2v" | "i2v" | "fl2v" | "r2v" | "v2v" | "rv2v"
    pub prompt: String,
    pub duration_sec: f64,
    /// 时间轴无损入点裁剪（从当前激活成片开头裁掉的秒数，默认 0）
    #[serde(default)]
    pub trim_start_sec: f64,
    /// 时间轴无损出点裁剪（从当前激活成片结尾裁掉的秒数，默认 0）
    #[serde(default)]
    pub trim_end_sec: f64,
    /// 可选：本镜独立随机种子；留空（None 或 <0）则跟随工程全局设置（默认始终随机）
    #[serde(default)]
    pub seed: Option<i64>,
    #[serde(default)]
    pub start_frame: Option<DirectorMediaRef>,
    #[serde(default)]
    pub end_frame: Option<DirectorMediaRef>,
    #[serde(default)]
    pub refs: Vec<DirectorAsset>,
    #[serde(default)]
    pub ref_videos: Vec<DirectorAsset>,
    #[serde(default)]
    pub ref_audios: Vec<DirectorAsset>,
    #[serde(default)]
    pub source_start_sec: Option<f64>,
    #[serde(default)]
    pub source_end_sec: Option<f64>,
    #[serde(default)]
    pub remake_enabled: bool,
    /// Viggle Remake 子模式："swap"（人物替换，默认）| "edit"（视频编辑/擦除）
    #[serde(default = "default_remake_mode")]
    pub remake_mode: String,
    #[serde(default)]
    pub remake_pins: Vec<DirectorRemakePin>,
    /// TELA 原生：ControlNet-Union v2 结构控制参考（深度/线稿/姿态图或视频相对路径）
    #[serde(default)]
    pub control_rel_path: Option<String>,
    #[serde(default = "default_control_strength")]
    pub control_strength: f64,
    #[serde(default)]
    pub control_start: f64,
    #[serde(default = "default_one")]
    pub control_end: f64,
    /// TELA 原生：基于上一镜成片进行 --extend 顺延续写
    #[serde(default)]
    pub continuity_from_prev: bool,
    #[serde(default = "default_overlap")]
    pub continuity_overlap: u32,
    #[serde(default = "default_redraw")]
    pub continuity_redraw: f64,
    /// TELA 原生：保留源视频画面无损 AI 配音 (--dub)
    #[serde(default)]
    pub dub_mode: bool,
    /// TELA 原生：局部重绘蒙版（RGB 黑白 PNG 相对路径）
    #[serde(default)]
    pub mask_rel_path: Option<String>,
    #[serde(default = "default_mask_feather")]
    pub mask_feather: u32,
    #[serde(default)]
    pub mask_grow: u32,
    #[serde(default = "default_mask_denoise")]
    pub mask_denoise: f64,
    #[serde(default)]
    pub facefix: bool,
    /// TELA 原生：角色固定卡 RefMod
    #[serde(default)]
    pub refmod_id: Option<String>,
    #[serde(default = "default_one")]
    pub refmod_strength: f64,
    #[serde(default)]
    pub audio_override: bool,
    #[serde(default = "default_audio_mode")]
    pub audio_mode: String, // "generate" | "source" | "mute"
    #[serde(default = "default_ref_size")]
    pub ref_image_size: String, // "match" | "1024" | "1280" | "1536" | "max"
    #[serde(default)]
    pub loras: Vec<DirectorShotLora>,
    #[serde(default = "default_true")]
    pub selected_for_run: bool,
    #[serde(default)]
    pub takes: Vec<DirectorShotTake>,
    #[serde(default)]
    pub active_take_id: Option<String>,
}

fn default_remake_mode() -> String {
    "swap".to_string()
}
fn default_control_strength() -> f64 {
    0.85
}
fn default_overlap() -> u32 {
    22
}
fn default_redraw() -> f64 {
    0.1
}
fn default_mask_feather() -> u32 {
    12
}
fn default_mask_denoise() -> f64 {
    0.85
}
fn default_one() -> f64 {
    1.0
}
fn default_audio_mode() -> String {
    "generate".to_string()
}
fn default_ref_size() -> String {
    "match".to_string()
}
fn default_true() -> bool {
    true
}
fn default_audio_role() -> String {
    "sfx".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorAudioClip {
    pub id: String,
    /// 相对于便携根目录的路径（例如 projects/<id>/assets/xxx.mp3），严禁 base64
    pub rel_path: String,
    pub name: String,
    /// 在时间轴上的起始位置（秒）
    pub start_sec: f64,
    /// 源音频内部裁切起点（秒）
    #[serde(default)]
    pub trim_start_sec: f64,
    /// 片段在时间轴上播放时长（秒）
    pub duration_sec: f64,
    /// 源音频总时长（秒）
    pub source_duration_sec: f64,
    /// 片段音量增益 0.0 ~ 2.0
    #[serde(default = "default_one")]
    pub volume: f64,
    #[serde(default)]
    pub fade_in_sec: f64,
    #[serde(default)]
    pub fade_out_sec: f64,
    #[serde(default)]
    pub muted: bool,
    /// 归一化波形包络（仅用于时间轴可视化，纯数值数组）
    #[serde(default)]
    pub peaks: Vec<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorAudioTrack {
    pub id: String,
    pub name: String,
    /// "sfx" | "voice" | "bgm"
    #[serde(default = "default_audio_role")]
    pub role: String,
    #[serde(default = "default_one")]
    pub volume: f64,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub solo: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub clips: Vec<DirectorAudioClip>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorCanvasConfig {
    pub aspect_ratio: String,
    pub megapixels: f64,
    pub custom_width: u32,
    pub custom_height: u32,
    pub fps: u32,
    pub audio_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorPipelineConfig {
    pub preset: String, // "turbo_draft" | "standard" | "spectral_fast" | "master_vsr"
    pub steps: u32,
    pub cfg: f64,
    #[serde(default)]
    pub negative_prompt: String,
    pub sampler: String,
    pub seed: i64,
    pub auto_random_seed: bool,
    pub use_turbo_lora: bool,
    pub turbo_strength: f64,
    /// 极速蒸馏加速引擎："auto" | "anyflow2" | "pih3_4step" | "pih3_2step" | "fasth3"
    #[serde(default = "default_auto_str")]
    pub turbo_engine: String,
    /// TELA 原生光谱加速 (--spectral off|on|speed)
    #[serde(default = "default_off")]
    pub spectral_mode: String,
    /// TELA 步数缓存 (--step-cache off|liteca|tea)
    #[serde(default = "default_off")]
    pub step_cache: String,
    /// TELA 像素超分器 ("none" | "relayvsr" | "relayvsr-x4" | "seedvr2" | "seedvr2-7b")
    #[serde(default = "default_none")]
    pub upscaler: String,
    /// TELA 潜空间 3D 2x 精修 ("none" | "h3_3d")
    #[serde(default = "default_none")]
    pub latent_upscaler: String,
    /// TELA CodecOPSD 参考视频加速（需安装 codecopsd_minimax_h3_ref2va）
    #[serde(default)]
    pub codec_opsd: bool,
    #[serde(default)]
    pub window_frames: u32,
    #[serde(default)]
    pub window_overlap: u32,
    #[serde(default)]
    pub fl2va_model: Option<String>,
    #[serde(default)]
    pub ref2va_model: Option<String>,
    #[serde(default)]
    pub fl2va_turbo_lora: Option<String>,
    #[serde(default)]
    pub ref2va_turbo_lora: Option<String>,
}

fn default_auto_str() -> String {
    "auto".to_string()
}
fn default_off() -> String {
    "off".to_string()
}
fn default_none() -> String {
    "none".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorSharedAssets {
    #[serde(default = "default_true")]
    pub common_enabled: bool,
    #[serde(default)]
    pub common_prompt: String,
    #[serde(default)]
    pub images: Vec<DirectorAsset>,
    #[serde(default)]
    pub videos: Vec<DirectorAsset>,
    #[serde(default)]
    pub audios: Vec<DirectorAsset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorProject {
    pub id: String,
    pub schema_version: u32,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub canvas: DirectorCanvasConfig,
    pub pipeline: DirectorPipelineConfig,
    #[serde(default)]
    pub source_timeline: DirectorSourceTimeline,
    #[serde(default)]
    pub shared: DirectorSharedAssets,
    #[serde(default)]
    pub run_select_enabled: bool,
    pub shots: Vec<DirectorShot>,
    /// 主视频轨声音静音开关（多轨配音/配乐时可一键关闭画面自带音轨）
    #[serde(default)]
    pub video_track_muted: bool,
    /// Preserve planned cut points when the renderer rounds each shot up to 17k+5 frames.
    #[serde(default)]
    pub sync_to_audio: bool,
    /// 主视频轨音量倍率 (0.0 ~ 2.0)
    #[serde(default = "default_one")]
    pub video_track_volume: f64,
    /// 多轨独立音频（音效 / 旁白 / 背景音乐）
    #[serde(default)]
    pub audio_tracks: Vec<DirectorAudioTrack>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorProjectSummary {
    pub id: String,
    pub title: String,
    pub description: String,
    pub aspect_ratio: String,
    pub shot_count: usize,
    pub rendered_shot_count: usize,
    pub total_duration_sec: f64,
    pub updated_at: i64,
    pub created_at: i64,
    pub cover_rel_path: Option<String>,
}
