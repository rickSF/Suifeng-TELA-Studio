//! 画布尺寸、17k+5 帧对齐、采样器约束与模型量化判定规则

/// Viggle Remake 官方推荐 6 步时间节点表（对齐 runtime/tela/presets/viggle-remake.txt）
pub const VIGGLE_REMAKE_KNOTS: &str = "1.0,0.990476,0.965243,0.923077,0.8,0.631579,0.0";

/// Pika H3 Flex 6 步极速官方时间节点表（对齐 runtime/tela/presets/default.txt）
pub const PIKA_FLEX_KNOTS: &str = "1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0";

/// 当 CFG > 1.0 时自动注入的 TELA 稳定引导管线（防止 Flow Matching 早期步范数爆炸导致的彩色条纹乱闪）
pub const DEFAULT_CFG_GUIDANCE: &str = "zero-star,tcfg,norm=1.0";

/// 判断是否为内置 8 步蒸馏的 FastH3-OmniRef 主模型（严禁再叠加第二层 Turbo LoRA）
pub fn is_fasth3_model(model_name: &str) -> bool {
    model_name.to_ascii_lowercase().contains("fasth3")
}

/// 当 CFG > 1.0 且用户未填写负向提示词时自动补齐的默认画质保护负向词（TELA 强制要求 --cfg > 1.0 必传非空 --prompt-neg）
pub const DEFAULT_NEGATIVE_PROMPT: &str =
    "blurry, deformed, distorted, low quality, jitter, flicker, watermark, text, artifacts";

/// 单镜头支持的最大时长（秒），对应 24fps 下 736 帧（30.67s，17k+5 对齐）
pub const MAX_SHOT_DURATION_SEC: f64 = 30.0;
/// MiniMax-H3 单镜最大帧数（17*43 + 5 = 736，约 30.67s @ 24fps）
pub const MAX_MINIMAX_FRAMES: u32 = 736;
/// 超过 15 秒（362 帧 = 17*21 + 5）后自动开启滑窗长镜生成（恒定显存、防止超长单段退化）
pub const AUTO_WINDOW_TRIGGER_FRAMES: u32 = 362;
/// 自动滑窗默认单窗帧数（17*7 + 5 = 124，约 5.17s，兼顾 12GB–24GB 显卡显存与连贯性）
pub const DEFAULT_AUTO_WINDOW_FRAMES: u32 = 124;
/// 自动滑窗默认重叠帧数（17*1 + 5 = 22，约 0.92s，满足 MiniMax-H3 5-token 相位不变量）
pub const DEFAULT_AUTO_WINDOW_OVERLAP: u32 = 22;

/// MiniMax-H3 官方 17k + 5 帧对齐
pub fn snap_minimax_frames(duration_sec: f64, fps: u32) -> u32 {
    let sec = if duration_sec.is_finite() {
        duration_sec.clamp(0.5, MAX_SHOT_DURATION_SEC)
    } else {
        5.0
    };
    let rate = fps.max(1) as f64;
    let n = (sec * rate).round().max(5.0) as u32;
    let rem = (5 + 17 - (n % 17)) % 17;
    (n + rem).min(MAX_MINIMAX_FRAMES)
}

/// 将手动指定的滑窗单窗帧数对齐到 MiniMax-H3 的 17k + 5 网格；若目标总帧数不超过单窗则返回 0（无需滑窗）
pub fn snap_window_frames(raw: u32, total_frames: u32) -> u32 {
    if raw == 0 || total_frames <= 39 || total_frames <= raw {
        return 0;
    }
    let ceiling = total_frames.saturating_sub(17).max(39);
    let clamped = raw.clamp(39, ceiling);
    let k = clamped.saturating_sub(5) / 17;
    let snapped = (k * 17 + 5).max(39);
    if snapped < total_frames {
        snapped
    } else {
        0
    }
}

/// 将滑窗重叠帧数对齐到 17k + 5 网格并严格小于 `window_frames`
pub fn snap_window_overlap(raw: u32, window_frames: u32) -> u32 {
    if window_frames <= 22 {
        return 5;
    }
    let max_ov = window_frames.saturating_sub(17).max(5);
    let clamped = raw.clamp(5, max_ov);
    let k = ((clamped.saturating_sub(5) as f64) / 17.0).round() as u32;
    let snapped = (k * 17 + 5).clamp(5, max_ov);
    if snapped <= max_ov {
        snapped
    } else {
        5
    }
}

/// 判断目标权重或量化配置是否为 4-bit（INT4 / W4A8 / W4A4 / NVFP4），此类权重仅允许 :branch LoRA
pub fn is_4bit_model(model_name: &str, quant_profile: &str) -> bool {
    let m = model_name.to_ascii_lowercase();
    let q = quant_profile.to_ascii_lowercase();
    m.contains("int4")
        || m.contains("w4a8")
        || m.contains("w4a4")
        || m.contains("nvfp4")
        || q == "w4a8"
        || q == "nvfp4"
}

/// 归一化采样器名称，确保 100% 落在 TELA 支持的 10 个采样器集合内
pub fn sanitize_sampler(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "lcm" => "lcm",
        "euler" => "euler",
        "piflow" => "piflow",
        "res_2s" => "res_2s",
        "euler_ancestral" => "euler_ancestral",
        "res_multistep" => "res_multistep",
        "dpmpp_2m" | "dpm++_2m" => "dpmpp_2m",
        "dpmpp_2m_sde" | "dpm++_2m_sde" => "dpmpp_2m_sde",
        "er_sde" => "er_sde",
        "dpmpp_3m_sde" | "dpm++_3m_sde" => "dpmpp_3m_sde",
        _ => "euler",
    }
}

pub(super) fn is_multistep_sampler(s: &str) -> bool {
    matches!(
        s,
        "res_multistep" | "dpmpp_2m" | "dpmpp_2m_sde" | "er_sde" | "dpmpp_3m_sde"
    )
}

pub(super) fn supports_spectral_sampler(s: &str) -> bool {
    matches!(s, "lcm" | "euler" | "piflow" | "res_multistep" | "dpmpp_2m")
}

pub(super) fn supports_liteca_sampler(s: &str) -> bool {
    matches!(s, "euler" | "res_multistep" | "dpmpp_2m")
}

/// 32 倍数 MP 视频画布尺寸计算（视频安全上限 2.5 MP）
pub fn compute_canvas_dimensions(
    aspect_ratio: &str,
    megapixels: f64,
    custom_w: u32,
    custom_h: u32,
) -> (u32, u32) {
    compute_dimensions_with_cap(aspect_ratio, megapixels, 0.2, 2.5, custom_w, custom_h)
}

/// 32 倍数 MP 静帧画布尺寸计算（支持 1K / 2K / 4K / 8MP / 16MP 原生 H3-Image 最高 16.0 MP）
pub fn compute_image_dimensions(
    aspect_ratio: &str,
    megapixels: f64,
    custom_w: u32,
    custom_h: u32,
) -> (u32, u32) {
    compute_dimensions_with_cap(aspect_ratio, megapixels, 0.5, 16.0, custom_w, custom_h)
}

fn compute_dimensions_with_cap(
    aspect_ratio: &str,
    megapixels: f64,
    min_mp: f64,
    max_mp: f64,
    custom_w: u32,
    custom_h: u32,
) -> (u32, u32) {
    let ratio: Option<(f64, f64)> = match aspect_ratio {
        "16:9" => Some((16.0, 9.0)),
        "9:16" => Some((9.0, 16.0)),
        "1:1" => Some((1.0, 1.0)),
        "4:3" => Some((4.0, 3.0)),
        "3:4" => Some((3.0, 4.0)),
        "3:2" => Some((3.0, 2.0)),
        "2:3" => Some((2.0, 3.0)),
        "4:5" => Some((4.0, 5.0)),
        "5:4" => Some((5.0, 4.0)),
        "21:9" => Some((21.0, 9.0)),
        "9:21" => Some((9.0, 21.0)),
        other => other.split_once(':').and_then(|(a, b)| {
            let rw = a.trim().parse::<f64>().ok()?;
            let rh = b.trim().parse::<f64>().ok()?;
            if rw > 0.0 && rh > 0.0 && (rw / rh) <= 6.0 && (rh / rw) <= 6.0 {
                Some((rw, rh))
            } else {
                None
            }
        }),
    };
    if let Some((rw, rh)) = ratio {
        let mp = if megapixels.is_finite() {
            megapixels.clamp(min_mp, max_mp)
        } else {
            min_mp
        };
        let scale = ((mp * 1_000_000.0) / (rw * rh)).sqrt();
        let w = (((rw * scale) / 32.0).round() as u32 * 32).max(256);
        let h = (((rh * scale) / 32.0).round() as u32 * 32).max(256);
        (w, h)
    } else {
        let mut w = ((custom_w.max(256) as f64 / 32.0).round() as u32 * 32).max(256);
        let mut h = ((custom_h.max(256) as f64 / 32.0).round() as u32 * 32).max(256);
        let mp = (w as f64 * h as f64) / 1_000_000.0;
        if mp > max_mp {
            let factor = (max_mp / mp).sqrt();
            w = (((w as f64 * factor) / 32.0).floor() as u32 * 32).max(256);
            h = (((h as f64 * factor) / 32.0).floor() as u32 * 32).max(256);
        }
        (w, h)
    }
}
