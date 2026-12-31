// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! DirectorShot -> TELA /v1/videos 请求编译器
//! 负责 17k+5 帧对齐、32 倍数 MP 画布、<Picture/Video/Audio K> 紧凑重排、
//! 模型与 Turbo LoRA 智能选择、以及与 TELA C++ 校验规则 100% 对齐的前置保护。

mod dimensions;
mod mentions;

use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::paths::AppPaths;
use crate::project::types::{DirectorProject, DirectorShot};
use crate::tela::doctor::{is_special_non_style_lora, validate_upscaler_ready, ModelInventory};

pub use dimensions::{
    compute_canvas_dimensions, compute_image_dimensions, is_4bit_model, is_fasth3_model,
    sanitize_sampler, snap_minimax_frames, snap_window_frames, snap_window_overlap,
    AUTO_WINDOW_TRIGGER_FRAMES, DEFAULT_AUTO_WINDOW_FRAMES, DEFAULT_AUTO_WINDOW_OVERLAP,
    DEFAULT_CFG_GUIDANCE, DEFAULT_NEGATIVE_PROMPT, MAX_MINIMAX_FRAMES, MAX_SHOT_DURATION_SEC,
    PIKA_FLEX_KNOTS, VIGGLE_REMAKE_KNOTS,
};
use dimensions::{is_multistep_sampler, supports_liteca_sampler, supports_spectral_sampler};
use mentions::{
    abs_str, apply_ref_image_size_suffix, extract_mentioned_slots, remap_prompt_tags,
    select_and_compact,
};
#[derive(Debug, Clone)]
pub struct CompiledVideoRequest {
    pub body: Value,
    pub model: String,
    pub seed: i64,
    pub frames: u32,
    pub height: u32,
    pub width: u32,
    pub effective_prompt: String,
    pub ref_image_rels: Vec<String>,
    pub ref_video_rels: Vec<String>,
    pub ref_audio_rels: Vec<String>,
}

#[allow(clippy::too_many_arguments)]
/// 将续拍重叠帧数对齐到 MiniMax H3 视频 VAE 的 5 + 17k 网格（5 / 22 / 39 / 56）
pub(crate) fn snap_extend_overlap_frames(raw: u32, max_total_frames: u32) -> u32 {
    let clamped = raw.clamp(5, 60);
    let candidates = [5u32, 22, 39, 56];
    let nearest = candidates
        .iter()
        .copied()
        .min_by_key(|&c| c.abs_diff(clamped))
        .unwrap_or(22);
    // 绝不吞没整个目标片段，确保重叠帧严格小于目标总帧数
    let limit = max_total_frames.saturating_sub(17).max(5);
    if nearest <= limit {
        nearest
    } else {
        candidates
            .iter()
            .rev()
            .copied()
            .find(|&c| c <= limit)
            .unwrap_or(5)
    }
}

// A keyframe instruction describes first_frame / last_frame. Its <Picture 1>
// is not an extra reference to the first image in the project's asset bin.
pub(crate) fn h3_body(text: &str) -> &str {
    if text.starts_with("For the target video, at 0.00 seconds into the target video,") ||
        text.starts_with("How the reference pictures align with the target video") {
        if let Some((_,body))=text.split_once("\n\n"){
            if body.starts_with("integrated_multimodal_description:"){return body}
        }
    }
    text
}

pub(crate) fn align_h3(text:&str,first:bool,last:bool,sec:f64)->String{
    let body=h3_body(text);
    if !body.starts_with("integrated_multimodal_description:"){return text.to_owned()}
    let n = body.matches("[Shot ").count().max(1);
    let instruction=match (first,last){
        (true,true)=>format!("How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot {n}) aligns with the {sec:.2}-second mark of the target video."),
        (true,false)=>"For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.".to_owned(),
        (false,true)=>format!("How the reference pictures align with the target video — <Picture 1> (from [Shot {n}]) aligns with the {sec:.2}-second mark of the target video."),
        _=>return body.to_owned()
    };
    format!("{instruction}\n\n{body}")
}

pub fn compile_shot_video_request(
    paths: &AppPaths,
    project: &DirectorProject,
    shot_index: usize,
    inv: &ModelInventory,
    quant_profile: &str,
    prev_take_abs_path: Option<&str>,
    source_video_abs_path: Option<&str>,
) -> AppResult<CompiledVideoRequest> {
    let shot: &DirectorShot = project
        .shots
        .get(shot_index)
        .ok_or_else(|| AppError::msg("目标分镜索引越界"))?;

    let body = h3_body(shot.prompt.trim());
    let common = project.shared.common_prompt.trim();
    let structured = body.starts_with("subject_definitions:") || body.starts_with("integrated_multimodal_description:");
    let raw_prompt = if !project.shared.common_enabled || common.is_empty()
        || (structured && common == "Keep the subject in <Picture 1> consistent throughout this shot." && body.contains("<Picture 1>")) {
        body.to_owned()
    } else if structured {
        // Keep the first line and field order intact when a style prefix is enabled.
        body.replacen("[Shot 1] ", &format!("[Shot 1] {common} "), 1)
    } else {
        format!("{common}\n{body}").trim().to_owned()
    };

    if raw_prompt.is_empty() && !shot.dub_mode {
        return Err(AppError::msg("请先填写该分镜的画面描述提示词"));
    }

    let has_source_vid =
        source_video_abs_path.is_some() && (shot.mode == "v2v" || shot.mode == "rv2v");
    let (m_imgs, m_vids, m_auds) = extract_mentioned_slots(&raw_prompt);
    let (img_rels, img_map) = select_and_compact(&project.shared.images, &shot.refs, &m_imgs, 9);
    let vid_limit = if has_source_vid { 2 } else { 3 };
    let (vid_rels, mut vid_map) =
        select_and_compact(&project.shared.videos, &shot.ref_videos, &m_vids, vid_limit);
    // v2v / rv2v 模式下源视频将占据 videos[0] (<Video 1>)，其余参考视频槽位统一顺移 +1，避免引用错位与超过 3 段上限
    if has_source_vid {
        for v in vid_map.values_mut() {
            *v += 1;
        }
    }
    let (aud_rels, aud_map) =
        select_and_compact(&project.shared.audios, &shot.ref_audios, &m_auds, 3);

    if structured && (m_imgs.iter().any(|i| !img_map.contains_key(&(i+1)))
        || m_vids.iter().any(|i| !vid_map.contains_key(&(i+1)))
        || m_auds.iter().any(|i| !aud_map.contains_key(&(i+1)))) {
        return Err(AppError::msg("H3 提示词的引用已失效，请重新绑定参考素材后再生成"));
    }
    let final_prompt = remap_prompt_tags(&raw_prompt, &img_map, &vid_map, &aud_map);

    let mut abs_images: Vec<String> = Vec::new();
    for rel in &img_rels {
        let p = abs_str(paths, rel)?;
        abs_images.push(apply_ref_image_size_suffix(p, &shot.ref_image_size));
    }
    let mut abs_videos: Vec<String> = Vec::new();
    if has_source_vid {
        if let Some(sv) = source_video_abs_path {
            abs_videos.push(sv.to_string());
        }
    }
    for rel in &vid_rels {
        abs_videos.push(abs_str(paths, rel)?);
    }
    let mut abs_audios: Vec<String> = Vec::new();
    for rel in &aud_rels {
        abs_audios.push(abs_str(paths, rel)?);
    }

    // 处理 Viggle Remake 的关键帧定锚图：
    // TELA --pins 接受逗号分隔的帧序号（与 images 数组一一对应，未锚定图片填 "none"）
    let mut pin_indices: Vec<String> = Vec::new();
    if shot.remake_enabled && !shot.remake_pins.is_empty() {
        for _ in 0..abs_images.len() {
            pin_indices.push("none".to_string());
        }
        for pin in &shot.remake_pins {
            abs_images.push(abs_str(paths, &pin.rel_path)?);
            pin_indices.push(pin.frame.to_string());
        }
    }

    if shot.dub_mode && shot.remake_enabled {
        return Err(AppError::msg(
            "无损配音模式与人物换装/视频编辑重制不能同时开启，请仅启用其中一项",
        ));
    }

    let dub_src = if shot.dub_mode {
        source_video_abs_path
            .map(str::to_string)
            .or_else(|| abs_videos.first().cloned())
    } else {
        None
    };
    if shot.dub_mode && dub_src.is_none() {
        return Err(AppError::msg(
            "无损配音模式需要先在「视频重绘」中导入源视频或挂载至少 1 段参考视频",
        ));
    }
    let has_dub = dub_src.is_some();

    let has_refmod = shot
        .refmod_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_some();

    let is_remake_edit = shot.remake_enabled && shot.remake_mode.eq_ignore_ascii_case("edit");
    if shot.remake_enabled {
        if abs_videos.len() != 1 {
            return Err(AppError::msg(
                "人物换装/重制模式需要且仅能提供 1 段源视频（请先在「视频重绘」中导入源视频）",
            ));
        }
        if !is_remake_edit && abs_images.is_empty() && !has_refmod {
            return Err(AppError::msg(
                "人物替换（Swap）模式至少需要 1 张角色参考图、定锚图或角色固定卡（若为视频编辑擦除，请切换为「视频编辑 Edit」模式）",
            ));
        }
    }

    let wants_fasth3 = project.pipeline.use_turbo_lora
        && project.pipeline.turbo_engine == "fasth3"
        && !shot.remake_enabled
        && shot.mode != "i2v"
        && shot.mode != "fl2v"
        && inv.default_fasth3.is_some();

    let needs_ref2va = shot.mode == "r2v"
        || shot.mode == "v2v"
        || shot.mode == "rv2v"
        || !abs_images.is_empty()
        || !abs_videos.is_empty()
        || !abs_audios.is_empty()
        || shot.remake_enabled
        || shot.dub_mode
        || has_refmod
        || wants_fasth3
        || (shot.continuity_from_prev && prev_take_abs_path.is_some());

    let model = if shot.remake_enabled {
        // Viggle Remake 优先匹配专用权重：edit 模式优先 viggle_remake_edit，swap 模式优先 viggle_remake_swap
        if is_remake_edit {
            inv.default_viggle_edit
                .clone()
                .or_else(|| inv.default_viggle_swap.clone())
                .or_else(|| inv.default_ref2va.clone())
        } else {
            inv.default_viggle_swap
                .clone()
                .or_else(|| inv.default_ref2va.clone())
        }
    } else if wants_fasth3 {
        inv.default_fasth3
            .clone()
            .or_else(|| inv.default_ref2va.clone())
    } else if needs_ref2va {
        project
            .pipeline
            .ref2va_model
            .clone()
            .filter(|s| !s.is_empty())
            .or_else(|| inv.default_ref2va.clone())
            .or_else(|| inv.default_fl2va.clone())
    } else {
        project
            .pipeline
            .fl2va_model
            .clone()
            .filter(|s| !s.is_empty())
            .or_else(|| inv.default_fl2va.clone())
            .or_else(|| inv.default_ref2va.clone())
    }
    .ok_or_else(|| AppError::msg("未找到可用的 MiniMax-H3 视频主模型"))?;

    let is_fasth3 = is_fasth3_model(&model);
    let is_ref2va_model = model.to_ascii_lowercase().contains("ref2va") || is_fasth3;
    let use_branch_lora = is_4bit_model(&model, quant_profile);

    let (width, height) = compute_canvas_dimensions(
        &project.canvas.aspect_ratio,
        project.canvas.megapixels,
        project.canvas.custom_width,
        project.canvas.custom_height,
    );
    let frames = snap_minimax_frames(shot.duration_sec, project.canvas.fps);
    let final_prompt = align_h3(&final_prompt,
        matches!(shot.mode.as_str(),"i2v"|"fl2v") && shot.start_frame.is_some(),
        shot.mode=="fl2v" && shot.end_frame.is_some(), frames as f64 / project.canvas.fps.max(1) as f64);

    let seed = if let Some(s) = shot.seed.filter(|&v| v >= 0) {
        s
    } else if project.pipeline.auto_random_seed || project.pipeline.seed < 0 {
        rand::random::<u32>() as i64 % 2_000_000_000 + 1
    } else {
        project.pipeline.seed
    };

    let mut body = json!({
        "model": model,
        "prompt": final_prompt,
        "width": width,
        "height": height,
        "frames": frames,
        "seed": seed,
        "preview": "auto",
        "pix_fmt": "yuv420p"
    });

    let obj = body.as_object_mut().unwrap();

    // 音频模式：TELA 对 --audio forced 严格校验（多条独立音频或无源音轨时会拒收）
    let eff_audio = if shot.audio_override {
        shot.audio_mode.as_str()
    } else {
        project.canvas.audio_mode.as_str()
    };
    let can_force_audio = shot.remake_enabled
        || (!abs_videos.is_empty() && abs_audios.len() <= 1)
        || (abs_videos.is_empty() && abs_audios.len() == 1);
    let tela_audio = match eff_audio {
        "mute" => "none",
        "source" if can_force_audio => "forced",
        _ => "generate",
    };
    obj.insert("audio".into(), json!(tela_audio));

    // 首尾帧
    let mut has_first_or_last_frame = false;
    if shot.mode == "i2v" || shot.mode == "fl2v" {
        if let Some(sf) = &shot.start_frame {
            obj.insert("first_frame".into(), json!(abs_str(paths, &sf.rel_path)?));
            has_first_or_last_frame = true;
        }
    }
    if shot.mode == "fl2v" {
        if let Some(ef) = &shot.end_frame {
            obj.insert("last_frame".into(), json!(abs_str(paths, &ef.rel_path)?));
            has_first_or_last_frame = true;
        }
    }

    if !abs_images.is_empty() {
        obj.insert("images".into(), json!(abs_images));
    }
    if !abs_videos.is_empty() {
        obj.insert("videos".into(), json!(abs_videos));
    }
    if !abs_audios.is_empty() {
        obj.insert("audios".into(), json!(abs_audios));
    }

    // Viggle Remake
    if shot.remake_enabled {
        obj.insert("remake".into(), json!(true));
        if !pin_indices.is_empty() {
            obj.insert("pins".into(), json!(pin_indices.join(",")));
        }
    }

    // 组装 TELA 原生 options 数组
    let mut options: Vec<String> = Vec::new();
    let mut effective_steps = project.pipeline.steps;
    let mut effective_sampler = sanitize_sampler(&project.pipeline.sampler);
    let mut applied_any_lora = false;
    let mut applied_turbo_lora = false;
    let mut applied_dwd_adapter = false;
    let mut use_explicit_knots = false;
    let mut has_shift_opt = false;
    let mut has_spark_opt = false;

    // 局部重绘蒙版与人脸修复（TELA --mask 必须配套 --canvas，且不可与 --dub 同时开启）
    if shot.facefix && (has_dub || has_first_or_last_frame || shot.remake_enabled
        || shot.mask_rel_path.as_deref().is_none_or(|s|s.trim().is_empty())) {
        return Err(AppError::msg("人脸精修需要蒙版。请移除首尾帧、定锚，关闭换装和仅配音，或关闭人脸精修后再生成"));
    }
    let mut has_mask = false;
    let mut has_facefix = false;
    if !has_dub {
        if let Some(mask_rel) = shot
            .mask_rel_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let canvas_abs: Option<String> = if let Some(sf) = &shot.start_frame {
                abs_str(paths, &sf.rel_path).ok()
            } else if let Some(sv) = source_video_abs_path {
                Some(sv.to_string())
            } else {
                shot.active_take_id
                    .as_deref()
                    .and_then(|aid| shot.takes.iter().find(|t| t.id == aid))
                    .or_else(|| shot.takes.first())
                    .and_then(|t| abs_str(paths, &t.rel_path).ok())
            };

            let canvas_path = canvas_abs.ok_or_else(|| {
                AppError::msg("局部蒙版重绘需要先设置首帧图、导入源视频或先生成一版基础成片作为底图")
            })?;
            let mask_abs = abs_str(paths, mask_rel)?;
            let mut mask_spec = mask_abs;
            if shot.mask_grow > 0 {
                mask_spec.push_str(&format!(":grow={}", shot.mask_grow.min(128)));
            }
            if shot.mask_feather > 0 {
                mask_spec.push_str(&format!(":feather={}", shot.mask_feather.min(256)));
            }
            options.push(format!("canvas={canvas_path}"));
            options.push(format!("mask={mask_spec}"));
            options.push(format!("denoise={:.2}", shot.mask_denoise.clamp(0.05, 1.0)));
            // TELA 要求 --facefix 不得与 --remake / --first-frame / --last-frame / --pins / --dub 同时开启
            if shot.facefix && !shot.remake_enabled && !has_first_or_last_frame {
                options.push("facefix=on".to_string());
                has_facefix = true;
            }
            has_mask = true;
        }
    }

    // 无损 AI 配音：映射原生 --dub（强制 audio=generate，禁用超分/蒙版/续拍/DWD）
    if let Some(src) = &dub_src {
        options.push(format!("dub={src}"));
        obj.insert("audio".into(), json!("generate"));
    }

    // 顺延续写：映射原生 --extend（不得与 --dub / --mask 同时使用；且 TELA 禁止 --extend 与 --audio forced 组合）
    // TELA v0.6.1 锁定音画续写要求严格 39+51k 帧且会复播上镜尾音，导演分镜跨镜续拍统一对齐到 5+17k 视频网格并追加 :no-audio，
    // 既保证视觉画面无缝承接（5/22/39/56 帧均有效，且兼容 >15s 滑窗长镜），又让本镜原生生成独立干净对白/音效。
    let mut has_extend = false;
    if shot.continuity_from_prev && !has_dub && !has_mask {
        if let Some(prev_mp4) = prev_take_abs_path {
            let ov = snap_extend_overlap_frames(shot.continuity_overlap, frames);
            options.push(format!("extend={prev_mp4}:{ov}:tail:no-audio"));
            if shot.continuity_redraw > 0.0 && !has_facefix {
                options.push(format!(
                    "prefix-noise-aug={:.3}",
                    shot.continuity_redraw.clamp(0.0, 0.5)
                ));
            }
            if obj.get("audio").and_then(|v| v.as_str()) == Some("forced") {
                obj.insert("audio".into(), json!("generate"));
            }
            has_extend = true;
        }
    }

    // ControlNet-Union v2 结构控制前置检测（与 windowing / dub / mask / 4-bit 互斥）
    let mut has_controlnet = false;
    if let Some(ctrl_rel) = shot
        .control_rel_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if use_branch_lora {
            return Err(AppError::msg(
                "ControlNet 结构控制仅支持 INT8 / BF16 主模型，不支持 4-bit 量化权重",
            ));
        }
        if has_dub || has_mask {
            return Err(AppError::msg(
                "ControlNet 结构控制暂不支持与局部蒙版或无损配音同时开启",
            ));
        }
        if frames > AUTO_WINDOW_TRIGGER_FRAMES || project.pipeline.window_frames > 0 {
            return Err(AppError::msg(
                "ControlNet 结构控制暂不支持超过 15 秒的滑窗长镜，请将本镜时长控制在 15 秒以内并关闭滑窗",
            ));
        }
        let cn_file = inv.default_controlnet.clone().ok_or_else(|| {
            AppError::msg("未检测到 ControlNet-Union v2 权重，请先在「模型中心」安装后再试")
        })?;
        let ctrl_abs = abs_str(paths, ctrl_rel)?;
        let strength = shot.control_strength.clamp(0.05, 2.0);
        let start = shot.control_start.clamp(0.0, 1.0);
        let end = shot.control_end.clamp(start, 1.0);
        options.push(format!(
            "controlnet={cn_file}:{strength:.2}:{start:.2}:{end:.2}"
        ));
        options.push(format!("control={ctrl_abs}"));
        has_controlnet = true;
    }

    // 超长镜自动滑窗：单镜超过 15s（362 帧）且未手动指定单窗帧数时，自动开启滑窗长镜（恒定显存）；
    // 手动滑窗同样遵守 dub / mask / controlnet / remake 互斥，并按 17k+5 网格对齐，且仅当总帧数超过单窗时生效。
    let windowing_allowed = !has_dub && !has_mask && !has_controlnet && !shot.remake_enabled;
    let auto_windowing =
        project.pipeline.window_frames == 0 && frames > AUTO_WINDOW_TRIGGER_FRAMES && windowing_allowed;
    let effective_window_frames = if project.pipeline.window_frames > 0 && windowing_allowed {
        snap_window_frames(project.pipeline.window_frames, frames)
    } else if auto_windowing {
        DEFAULT_AUTO_WINDOW_FRAMES
    } else {
        0
    };
    let effective_window_overlap = if effective_window_frames > 0 {
        let raw_ov = if project.pipeline.window_overlap > 0 {
            project.pipeline.window_overlap
        } else {
            DEFAULT_AUTO_WINDOW_OVERLAP
        };
        snap_window_overlap(raw_ov, effective_window_frames)
    } else {
        0
    };
    let has_windowing = effective_window_frames > 0;

    // 极速加速策略与特殊模型调度：
    // 1) Viggle Remake 严格遵循官方 viggle-remake.txt 配方（lora=none + 6 步 knots + euler + cfg=1.0）
    // 2) FastH3-OmniRef-8step 已内置 8 步蒸馏（严禁再叠 Turbo LoRA，自动 8 步 + euler + cfg=1.0）
    // 3) π-H3 1.5 DWD Adapter（4步/2步）：经 dwd-adapter= 挂载（不兼容滑窗/dub 时自动回落标准 Turbo LoRA）
    // 4) AnyFlow 2.0（4步）：steps=4 + euler + shift=12/3 + spark=on
    // 5) 默认 Turbo LoRA（Pika Flex 6步 / FL2V 8步）
    if shot.remake_enabled {
        effective_sampler = "euler";
        effective_steps = 0; // 由官方 knots 精确控制 6 步日程
        use_explicit_knots = true;
        options.push(format!("knots={VIGGLE_REMAKE_KNOTS}"));
        options.push("spark=on".to_string());
        has_spark_opt = true;
        if !has_windowing {
            options.push("keyframe-until=0.9".to_string());
        }
    } else if is_fasth3 {
        if project.pipeline.preset == "turbo_draft" {
            effective_steps = 8;
            effective_sampler = "euler";
        } else {
            effective_steps = effective_steps.clamp(2, 20);
        }
    } else if project.pipeline.use_turbo_lora {
        let engine = project.pipeline.turbo_engine.as_str();
        let can_use_dwd = !has_windowing && !has_dub && !shot.remake_enabled;
        if can_use_dwd && (engine == "pih3_4step" || engine == "pih3_2step") {
            let dwd_file = if engine == "pih3_2step" {
                inv.default_pih3_2step
                    .clone()
                    .or_else(|| inv.default_pih3_4step.clone())
            } else {
                inv.default_pih3_4step
                    .clone()
                    .or_else(|| inv.default_pih3_2step.clone())
            };
            if let Some(dwd) = dwd_file {
                let is_2step = dwd.to_ascii_lowercase().contains("2step");
                effective_steps = if is_2step { 2 } else { 4 };
                effective_sampler = "euler";
                options.push(format!("dwd-adapter={dwd}"));
                applied_dwd_adapter = true;
            }
        }

        if !applied_dwd_adapter {
            let turbo_lora = if engine == "anyflow2" {
                if is_ref2va_model {
                    inv.default_anyflow2_ref2va
                        .clone()
                        .or_else(|| inv.default_anyflow2_t2va.clone())
                        .or_else(|| inv.default_ref2va_turbo.clone())
                } else {
                    inv.default_anyflow2_t2va
                        .clone()
                        .or_else(|| inv.default_anyflow2_ref2va.clone())
                        .or_else(|| inv.default_fl2va_turbo.clone())
                }
            } else if is_ref2va_model {
                project
                    .pipeline
                    .ref2va_turbo_lora
                    .clone()
                    .filter(|s| !s.is_empty())
                    .or_else(|| inv.default_ref2va_turbo.clone())
            } else {
                project
                    .pipeline
                    .fl2va_turbo_lora
                    .clone()
                    .filter(|s| !s.is_empty())
                    .or_else(|| inv.default_fl2va_turbo.clone())
            };
            if let Some(lora_name) = turbo_lora {
                let low_lora = lora_name.to_ascii_lowercase();
                if low_lora.contains("anyflow2") {
                    if project.pipeline.preset == "turbo_draft" {
                        effective_steps = 4;
                        effective_sampler = "euler";
                    } else {
                        effective_steps = effective_steps.clamp(2, 20);
                    }
                    options.push("shift=12/3".to_string());
                    options.push("spark=on".to_string());
                    has_shift_opt = true;
                    has_spark_opt = true;
                } else if project.pipeline.preset == "turbo_draft" {
                    if low_lora.contains("8step") {
                        effective_steps = 8;
                        effective_sampler = "euler";
                    } else if low_lora.contains("pika_h3_flex") {
                        // 对齐官方 runtime/tela/presets/default.txt：Pika Flex 使用官方 6 步 knots + spark=on
                        effective_sampler = "lcm";
                        if !has_windowing {
                            effective_steps = 0;
                            use_explicit_knots = true;
                            options.push(format!("knots={PIKA_FLEX_KNOTS}"));
                            options.push("spark=on".to_string());
                            has_spark_opt = true;
                        } else {
                            effective_steps = 6;
                        }
                    }
                }
                let strength = project.pipeline.turbo_strength.clamp(0.1, 2.0);
                let mode = if use_branch_lora { "branch" } else { "fold" };
                options.push(format!("lora={lora_name}:{strength:.2}:{mode}"));
                applied_any_lora = true;
                applied_turbo_lora = true;
            }
        }
    }

    // 用户自定义分镜风格 LoRA（自动过滤 DWD/CodecOPSD/TaoMate 特殊适配器；Viggle Remake 强制保持 lora=none）
    if !applied_dwd_adapter && !shot.remake_enabled {
        for l in &shot.loras {
            if l.active && !l.name.trim().is_empty() && !is_special_non_style_lora(&l.name) {
                let mode = if use_branch_lora || l.mode == "branch" {
                    "branch"
                } else {
                    "fold"
                };
                options.push(format!(
                    "lora={}:{:.2}:{}",
                    l.name.trim(),
                    l.strength.clamp(-2.0, 2.0),
                    mode
                ));
                applied_any_lora = true;
            }
        }
    }

    // CodecOPSD 参考视频加速（仅在存在参考视频、Ref2VA 模型且无 ControlNet/滑窗/DWD/配音冲突时启用）
    if project.pipeline.codec_opsd
        && is_ref2va_model
        && !abs_videos.is_empty()
        && !has_controlnet
        && !has_windowing
        && !applied_dwd_adapter
        && !shot.remake_enabled
        && !has_dub
    {
        if let Some(codec_lora) = &inv.default_codecopsd {
            options.push(format!("lora={codec_lora}:1.00:ref"));
            options.push("ref-tokens=codec".to_string());
            applied_any_lora = true;
        }
    }

    // 关闭 Turbo LoRA 且无附加 LoRA 时显式传 lora=none，防止服务端 default.txt 的 LoRA 意外叠加
    if !applied_any_lora {
        options.push("lora=none".to_string());
    }

    // 滑窗长镜模式强制 CFG=1.0；若原配置依赖 CFG>1.0 且未启用蒸馏 Turbo LoRA（即使存在风格 LoRA），自动补装对应的 CFG-Free 蒸馏 Turbo LoRA
    if has_windowing
        && !applied_turbo_lora
        && !applied_dwd_adapter
        && !is_fasth3
        && !shot.remake_enabled
        && project.pipeline.cfg > 1.0
    {
        let fallback_turbo = if is_ref2va_model {
            project
                .pipeline
                .ref2va_turbo_lora
                .clone()
                .filter(|s| !s.is_empty())
                .or_else(|| inv.default_ref2va_turbo.clone())
        } else {
            project
                .pipeline
                .fl2va_turbo_lora
                .clone()
                .filter(|s| !s.is_empty())
                .or_else(|| inv.default_fl2va_turbo.clone())
        };
        if let Some(lora_name) = fallback_turbo {
            options.retain(|o| o != "lora=none");
            let low_lora = lora_name.to_ascii_lowercase();
            if low_lora.contains("anyflow2") {
                effective_steps = 4;
                effective_sampler = "euler";
                options.push("shift=12/3".to_string());
                options.push("spark=on".to_string());
                has_shift_opt = true;
                has_spark_opt = true;
            } else if low_lora.contains("8step") {
                effective_steps = 8;
                effective_sampler = "euler";
            } else if low_lora.contains("pika_h3_flex") {
                effective_steps = 6;
                effective_sampler = "lcm";
            } else {
                effective_steps = effective_steps.clamp(6, 16);
                effective_sampler = "euler";
            }
            let strength = project.pipeline.turbo_strength.clamp(0.1, 2.0);
            let mode = if use_branch_lora { "branch" } else { "fold" };
            options.push(format!("lora={lora_name}:{strength:.2}:{mode}"));
        }
    }

    // CFG 与负向提示词：
    // 1) Turbo LoRA / DWD / FastH3 / Viggle Remake / 滑窗模式强制 cfg=1.0
    // 2) cfg > 1.0 时：
    //    - TELA 强制要求非空 prompt_neg，留空自动注入默认画质保护负向词
    //    - 自动注入官方稳定引导 `guidance=zero-star,tcfg,norm=1.0` 与匹配 shift（防止高 CFG 范数爆炸产生彩色横条纹乱闪）
    let effective_cfg = if project.pipeline.use_turbo_lora
        || has_windowing
        || is_fasth3
        || shot.remake_enabled
        || applied_dwd_adapter
    {
        1.0
    } else if project.pipeline.cfg > 1.0 {
        project.pipeline.cfg.clamp(1.0, 12.0)
    } else {
        1.0
    };
    obj.insert("cfg".into(), json!(effective_cfg));
    if effective_cfg > 1.0 {
        let neg = project.pipeline.negative_prompt.trim();
        let final_neg = if neg.is_empty() {
            DEFAULT_NEGATIVE_PROMPT
        } else {
            neg
        };
        obj.insert("prompt_neg".into(), json!(final_neg));
        if !has_windowing {
            options.push(format!("guidance={DEFAULT_CFG_GUIDANCE}"));
        }
        if !has_shift_opt {
            options.push(if effective_cfg >= 4.0 {
                "shift=6/3".to_string()
            } else {
                "shift=12/3".to_string()
            });
        }
        if !has_spark_opt {
            options.push("spark=on".to_string());
        }
    } else if !has_shift_opt && !use_explicit_knots && !applied_dwd_adapter {
        options.push("shift=12/3".to_string());
    }

    // 多窗长视频：通过 TELA 原生 options 传递 window-frames/window-overlap（同时兼容 tela serve 与 CLI），
    // 禁用多步采样器避免窗口融合冲突，首尾帧场景自动附加 keyframe-until=0 避免 pack_windows 拒收
    if has_windowing {
        if is_multistep_sampler(effective_sampler) {
            effective_sampler = "euler";
        }
        options.push(format!("window-frames={effective_window_frames}"));
        if effective_window_overlap > 0 {
            options.push(format!("window-overlap={effective_window_overlap}"));
        }
        if has_first_or_last_frame {
            options.push("keyframe-until=0".to_string());
        }
    }

    // 光谱追踪加速：TELA 禁止与 extend / dub / remake / mask / window_frames / controlnet / dwd 组合
    let spectral_requested =
        project.pipeline.spectral_mode == "on" || project.pipeline.spectral_mode == "speed";
    let can_use_spectral = spectral_requested
        && !has_windowing
        && !has_extend
        && !has_dub
        && !has_mask
        && !shot.remake_enabled
        && !has_controlnet
        && !applied_dwd_adapter;
    if can_use_spectral {
        if !supports_spectral_sampler(effective_sampler) {
            effective_sampler = "euler";
        }
        options.push(format!("spectral={}", project.pipeline.spectral_mode));
    }

    if !use_explicit_knots && effective_steps > 0 {
        obj.insert("steps".into(), json!(effective_steps));
    }
    obj.insert("sampler".into(), json!(effective_sampler));

    // 步数缓存：liteca 需确定性 ODE 采样器且 >= 10 步；
    // 实测同时开启 spectral（中途 DCT 变分辨率）+ liteca（固定形态多项式外推）会导致参考条件漂移与画面黄化崩坏，故互斥保护。
    if !has_windowing
        && !has_controlnet
        && !applied_dwd_adapter
        && project.pipeline.step_cache != "off"
        && !project.pipeline.step_cache.is_empty()
    {
        let cache = project.pipeline.step_cache.as_str();
        let allow_cache = match cache {
            "liteca" => {
                !can_use_spectral
                    && effective_steps >= 10
                    && supports_liteca_sampler(effective_sampler)
            }
            "tea" => effective_steps >= 6 && effective_sampler != "res_2s",
            _ => false,
        };
        if allow_cache {
            options.push(format!("step-cache={cache}"));
        }
    }

    // 角色固定卡：--refmod（TELA 严格要求 strength 在 [0, 1] 区间）
    if let Some(rm) = shot
        .refmod_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        options.push(format!(
            "refmod={rm}:{:.2}",
            shot.refmod_strength.clamp(0.0, 1.0)
        ));
    }

    // 联动像素超分器：RelayVSR 2x/4x / SeedVR2 3B/7B（TELA 禁止与 --dub 或 --latent-upscaler 同时开启）
    let has_pixel_upscaler =
        !has_dub && project.pipeline.upscaler != "none" && !project.pipeline.upscaler.is_empty();

    // 潜空间 3D 2x 精修：TELA --latent-upscaler
    // 严格遵守 TELA 互斥规则：
    // 1) 不得与像素 --upscaler / --remake / --facefix / --dub / --extend 同时开启
    // 2) 与 --controlnet 同时开启时禁止两阶段精修 (:denoise=)，仅允许纯放大 (:x2)
    // 3) 纯放大 (:x2) 不得与 --dwd-adapter 同时开启
    if project.pipeline.latent_upscaler == "h3_3d"
        && !has_pixel_upscaler
        && !shot.remake_enabled
        && !has_facefix
        && !has_dub
        && !has_extend
    {
        let lu = inv.default_latent_upscaler_3d.as_deref().ok_or_else(|| {
            AppError::msg(
                "未检测到 MiniMax-H3 3D 潜空间放大器权重，请先前往「模型中心」安装或关闭潜空间放大",
            )
        })?;
        if has_controlnet {
            if !applied_dwd_adapter {
                options.push(format!("latent-upscaler={lu}:x2"));
            }
        } else {
            options.push(format!("latent-upscaler={lu}:x2:denoise=0.5"));
        }
    }

    if has_pixel_upscaler {
        let valid_up = validate_upscaler_ready(inv, &project.pipeline.upscaler)?;
        options.push(format!("upscaler={valid_up}"));
    }

    if !options.is_empty() {
        obj.insert("options".into(), json!(options));
    }

    Ok(CompiledVideoRequest {
        body,
        model,
        seed,
        frames,
        width,
        height,
        effective_prompt: final_prompt,
        ref_image_rels: img_rels,
        ref_video_rels: vid_rels,
        ref_audio_rels: aud_rels,
    })
}


#[cfg(test)]
mod tests;
