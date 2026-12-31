//! 分镜补丁应用、导演项目静态预检与 AI 友好工程摘要构造

use std::collections::BTreeSet;

use regex::Regex;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::mcp::tools::helpers::{format_mention_tag, normalize_prompt_alias_mentions};
use crate::paths::AppPaths;
use crate::project::types::{
    DirectorAsset, DirectorMediaRef, DirectorProject, DirectorRemakePin, DirectorSharedAssets,
    DirectorShot, DirectorShotLora,
};
use crate::tela::compiler::{
    snap_minimax_frames, AUTO_WINDOW_TRIGGER_FRAMES, MAX_SHOT_DURATION_SEC,
};

pub(super) fn apply_shot_patch(shot: &mut DirectorShot, patch: &Value, shared: &DirectorSharedAssets) {
    if let Some(title) = patch.get("title").and_then(|v| v.as_str()) {
        let t = title.trim();
        if !t.is_empty() {
            shot.title = t.chars().take(80).collect();
        }
    }
    if let Some(dur) = patch.get("durationSec").and_then(|v| v.as_f64()) {
        shot.duration_sec =
            ((dur.clamp(0.5, MAX_SHOT_DURATION_SEC)) * 100.0).round() / 100.0;
    }
    if let Some(seed_val) = patch.get("seed") {
        if seed_val.is_null() {
            shot.seed = None;
        } else if let Some(s) = seed_val.as_i64() {
            shot.seed = if s >= 0 { Some(s) } else { None };
        }
    }
    if let Some(mode) = patch.get("mode").and_then(|v| v.as_str()) {
        let m = mode.trim().to_ascii_lowercase();
        if matches!(m.as_str(), "t2v" | "i2v" | "fl2v" | "r2v" | "v2v" | "rv2v") {
            shot.mode = m;
        }
    }
    if let Some(sf) = patch.get("startFrame") {
        if sf.is_null() {
            shot.start_frame = None;
        } else if let Some(rel) = sf
            .as_str()
            .or_else(|| sf.get("relPath").and_then(|v| v.as_str()))
        {
            let r = rel.trim();
            if !r.is_empty() {
                shot.start_frame = Some(DirectorMediaRef {
                    rel_path: r.to_string(),
                    original_name: sf
                        .get("originalName")
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
                    width: None,
                    height: None,
                    duration_sec: None,
                });
            }
        }
    }
    if let Some(ef) = patch.get("endFrame") {
        if ef.is_null() {
            shot.end_frame = None;
        } else if let Some(rel) = ef
            .as_str()
            .or_else(|| ef.get("relPath").and_then(|v| v.as_str()))
        {
            let r = rel.trim();
            if !r.is_empty() {
                shot.end_frame = Some(DirectorMediaRef {
                    rel_path: r.to_string(),
                    original_name: ef
                        .get("originalName")
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
                    width: None,
                    height: None,
                    duration_sec: None,
                });
            }
        }
    }
    let parse_shot_refs = |key: &str, kind: &str, shared_list: &[DirectorAsset]| -> Option<Vec<DirectorAsset>> {
        let arr = patch.get(key)?.as_array()?;
        let base_offset = shared_list
            .iter()
            .map(|a| a.slot_index + 1)
            .max()
            .unwrap_or(0);
        let mut next_slot = base_offset;
        let mut out = Vec::with_capacity(arr.len());
        for item in arr {
            let (rel_path, alias_opt, slot_opt, orig_opt, thumb_opt) = if let Some(s) = item.as_str() {
                (s.trim().to_string(), None, None, None, None)
            } else {
                let rel = item
                    .get("relPath")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let al = item
                    .get("alias")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let sl = item
                    .get("slotIndex")
                    .and_then(|v| v.as_u64())
                    .map(|n| n as usize);
                let orig = item
                    .get("originalName")
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
                let th = item
                    .get("thumbRelPath")
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
                (rel, al, sl, orig, th)
            };
            if rel_path.is_empty() {
                continue;
            }
            let slot_index = slot_opt.unwrap_or(next_slot);
            if slot_index >= next_slot {
                next_slot = slot_index + 1;
            }
            let default_alias = match kind {
                "video" => format!("本镜视频{}", slot_index + 1),
                "audio" => format!("本镜音色{}", slot_index + 1),
                _ => format!("本镜图{}", slot_index + 1),
            };
            out.push(DirectorAsset {
                id: item
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| {
                        format!("sref_{}", &Uuid::new_v4().simple().to_string()[..8])
                    }),
                kind: kind.to_string(),
                slot_index,
                alias: alias_opt.unwrap_or(default_alias),
                rel_path,
                original_name: orig_opt,
                thumb_rel_path: thumb_opt,
            });
        }
        Some(out)
    };
    if let Some(refs) = parse_shot_refs("refs", "image", &shared.images) {
        shot.refs = refs;
    }
    if let Some(ref_vids) = parse_shot_refs("refVideos", "video", &shared.videos) {
        shot.ref_videos = ref_vids;
    }
    if let Some(ref_auds) = parse_shot_refs("refAudios", "audio", &shared.audios) {
        shot.ref_audios = ref_auds;
    }
    if let Some(prompt) = patch.get("prompt").and_then(|v| v.as_str()) {
        shot.prompt = normalize_prompt_alias_mentions(prompt, shared, Some(shot));
        // 仅当分镜仍为纯文生 t2v（且非 Viggle Remake / 无损配音 / 首尾帧）并新引用了 <Picture/Video/Audio N> 时自动切为 r2v，
        // 绝不静默覆盖已有的 v2v / rv2v / i2v / fl2v 模式
        if patch.get("mode").is_none()
            && shot.mode == "t2v"
            && !shot.remake_enabled
            && !shot.dub_mode
            && shot.start_frame.is_none()
            && shot.end_frame.is_none()
            && Regex::new(r"(?i)<(Picture|Video|Audio)\s+\d+\s*>")
                .map(|r| r.is_match(&shot.prompt))
                .unwrap_or(false)
        {
            shot.mode = "r2v".to_string();
        }
    }
    if let Some(c) = patch.get("continuityFromPrev").and_then(|v| v.as_bool()) {
        shot.continuity_from_prev = c;
    }
    if let Some(ov) = patch.get("continuityOverlap").and_then(|v| v.as_u64()) {
        shot.continuity_overlap = (ov as u32).clamp(5, 60);
    }
    if let Some(cr) = patch.get("continuityRedraw").and_then(|v| v.as_f64()) {
        shot.continuity_redraw = cr.clamp(0.0, 0.5);
    }
    if let Some(am) = patch.get("audioMode").and_then(|v| v.as_str()) {
        if matches!(am, "generate" | "mute" | "source") {
            shot.audio_mode = am.to_string();
            shot.audio_override = true;
        }
    }
    if let Some(ao) = patch.get("audioOverride").and_then(|v| v.as_bool()) {
        shot.audio_override = ao;
    }
    if let Some(sel) = patch.get("selectedForRun").and_then(|v| v.as_bool()) {
        shot.selected_for_run = sel;
    }
    if let Some(ss) = patch.get("sourceStartSec") {
        shot.source_start_sec = ss.as_f64().map(|v| v.max(0.0));
    }
    if let Some(se) = patch.get("sourceEndSec") {
        shot.source_end_sec = se.as_f64().map(|v| v.max(0.0));
    }
    if let Some(ts) = patch.get("trimStartSec").and_then(|v| v.as_f64()) {
        shot.trim_start_sec = ts.max(0.0);
    }
    if let Some(te) = patch.get("trimEndSec").and_then(|v| v.as_f64()) {
        shot.trim_end_sec = te.max(0.0);
    }
    if let Some(dm) = patch.get("dubMode").and_then(|v| v.as_bool()) {
        shot.dub_mode = dm;
        if dm {
            shot.remake_enabled = false;
        }
    }
    if let Some(re) = patch.get("remakeEnabled").and_then(|v| v.as_bool()) {
        shot.remake_enabled = re;
        if re {
            shot.dub_mode = false;
        }
    }
    if let Some(rm) = patch.get("remakeMode").and_then(|v| v.as_str()) {
        if matches!(rm, "swap" | "edit") {
            shot.remake_mode = rm.to_string();
        }
    }
    if let Some(pins) = patch.get("remakePins").and_then(|v| v.as_array()) {
        shot.remake_pins = pins
            .iter()
            .filter_map(|p| {
                let rel_path = p.get("relPath")?.as_str()?.trim().to_string();
                if rel_path.is_empty() {
                    return None;
                }
                let frame = p
                    .get("frame")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0)
                    .min(736) as u32;
                let id = p
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| {
                        format!("pin_{}", &Uuid::new_v4().simple().to_string()[..8])
                    });
                Some(DirectorRemakePin {
                    id,
                    rel_path,
                    frame,
                })
            })
            .collect();
    }
    if let Some(ctrl) = patch.get("controlRelPath") {
        shot.control_rel_path = ctrl
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
    }
    if let Some(cs) = patch.get("controlStrength").and_then(|v| v.as_f64()) {
        shot.control_strength = cs.clamp(0.05, 2.0);
    }
    if let Some(cst) = patch.get("controlStart").and_then(|v| v.as_f64()) {
        shot.control_start = cst.clamp(0.0, 1.0);
        if shot.control_end < shot.control_start {
            shot.control_end = shot.control_start;
        }
    }
    if let Some(ced) = patch.get("controlEnd").and_then(|v| v.as_f64()) {
        shot.control_end = ced.clamp(shot.control_start, 1.0);
    }
    if let Some(mask) = patch.get("maskRelPath") {
        shot.mask_rel_path = mask
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
    }
    if let Some(mf) = patch.get("maskFeather").and_then(|v| v.as_u64()) {
        shot.mask_feather = (mf as u32).min(256);
    }
    if let Some(mg) = patch.get("maskGrow").and_then(|v| v.as_u64()) {
        shot.mask_grow = (mg as u32).min(128);
    }
    if let Some(md) = patch.get("maskDenoise").and_then(|v| v.as_f64()) {
        shot.mask_denoise = md.clamp(0.05, 1.0);
    }
    if let Some(ff) = patch.get("facefix").and_then(|v| v.as_bool()) {
        shot.facefix = ff;
    }
    if let Some(rm) = patch.get("refmodId") {
        shot.refmod_id = rm
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
    }
    if let Some(rs) = patch.get("refmodStrength").and_then(|v| v.as_f64()) {
        shot.refmod_strength = rs.clamp(0.0, 1.0);
    }
    if let Some(ris) = patch.get("refImageSize").and_then(|v| v.as_str()) {
        let norm = ris.trim().to_ascii_lowercase();
        if matches!(norm.as_str(), "match" | "1024" | "1280" | "1536" | "max") {
            shot.ref_image_size = norm;
        }
    }
    if let Some(loras) = patch.get("loras").and_then(|v| v.as_array()) {
        shot.loras = loras
            .iter()
            .filter_map(|l| {
                let name = l.get("name")?.as_str()?.trim().to_string();
                if name.is_empty() {
                    return None;
                }
                Some(DirectorShotLora {
                    name,
                    strength: l
                        .get("strength")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(1.0)
                        .clamp(-2.0, 2.0),
                    mode: l
                        .get("mode")
                        .and_then(|v| v.as_str())
                        .unwrap_or("fold")
                        .to_string(),
                    active: l.get("active").and_then(|v| v.as_bool()).unwrap_or(true),
                })
            })
            .collect();
    }
}

pub fn build_project_diagnostics(
    paths: &AppPaths,
    proj: &DirectorProject,
    filter_shot_ids: Option<&[String]>,
    check_files: bool,
    quant_profile: Option<&str>,
) -> Value {
    let fps = proj.canvas.fps.max(1);
    let tag_re = Regex::new(r"(?i)<(Picture|Video|Audio)\s+(\d+)\s*>").unwrap();
    let at_re = Regex::new(r"(^|[^A-Za-z0-9._%+-])[@＠]([A-Za-z0-9_\u4e00-\u9fff-]{1,24})").unwrap();
    let d_re = Regex::new(r"(?i)<d>(?:\s*\[[^\]]+\]\s*)?([^<]+)</d>").unwrap();

    let shared_img_slots: BTreeSet<usize> = proj.shared.images.iter().map(|a| a.slot_index).collect();
    let shared_vid_slots: BTreeSet<usize> = proj.shared.videos.iter().map(|a| a.slot_index).collect();
    let shared_aud_slots: BTreeSet<usize> = proj.shared.audios.iter().map(|a| a.slot_index).collect();

    let mut shot_reports = Vec::new();
    let mut error_count = 0usize;
    let mut warning_count = 0usize;
    let mut total_frames = 0u32;

    for (idx, shot) in proj.shots.iter().enumerate() {
        if let Some(ids) = filter_shot_ids {
            if !ids.is_empty() && !ids.iter().any(|x| x == &shot.id) {
                continue;
            }
        }
        let aligned_frames = snap_minimax_frames(shot.duration_sec, fps);
        let actual_dur = ((aligned_frames as f64 / fps as f64) * 100.0).round() / 100.0;
        total_frames += aligned_frames;

        let mut errors: Vec<String> = Vec::new();
        let mut warnings: Vec<String> = Vec::new();

        if shot.prompt.trim().is_empty()
            && proj.shared.common_prompt.trim().is_empty()
            && !shot.dub_mode
        {
            errors.push("提示词为空，无法渲染".to_string());
        }

        let local_img_slots: BTreeSet<usize> = shot.refs.iter().map(|a| a.slot_index).collect();
        let local_vid_slots: BTreeSet<usize> = shot.ref_videos.iter().map(|a| a.slot_index).collect();
        let local_aud_slots: BTreeSet<usize> = shot.ref_audios.iter().map(|a| a.slot_index).collect();

        let combined_prompt =
            if proj.shared.common_enabled && !proj.shared.common_prompt.trim().is_empty() {
                format!("{}\n{}", proj.shared.common_prompt.trim(), shot.prompt.trim())
            } else {
                shot.prompt.trim().to_string()
            };

        let mut used_img_slots = BTreeSet::new();
        let mut used_vid_slots = BTreeSet::new();
        let mut used_aud_slots = BTreeSet::new();
        for cap in tag_re.captures_iter(&combined_prompt) {
            let kind = cap[1].to_ascii_lowercase();
            let num: usize = cap[2].parse().unwrap_or(0);
            if num == 0 {
                continue;
            }
            let slot_idx = num - 1;
            match kind.as_str() {
                "picture" => {
                    used_img_slots.insert(slot_idx);
                    if !shared_img_slots.contains(&slot_idx) && !local_img_slots.contains(&slot_idx) {
                        warnings.push(format!("提示词引用了 <Picture {num}>，但该槽位不存在对应图片"));
                    }
                }
                "video" => {
                    used_vid_slots.insert(slot_idx);
                    if !shared_vid_slots.contains(&slot_idx) && !local_vid_slots.contains(&slot_idx) {
                        warnings.push(format!("提示词引用了 <Video {num}>，但该槽位不存在对应视频"));
                    }
                }
                "audio" => {
                    used_aud_slots.insert(slot_idx);
                    if !shared_aud_slots.contains(&slot_idx) && !local_aud_slots.contains(&slot_idx) {
                        warnings.push(format!("提示词引用了 <Audio {num}>，但该槽位不存在对应音频"));
                    }
                }
                _ => {}
            }
        }
        let eff_img_cnt = used_img_slots
            .iter()
            .filter(|s| shared_img_slots.contains(s))
            .copied()
            .chain(local_img_slots.iter().copied())
            .collect::<BTreeSet<_>>()
            .len();
        let eff_vid_cnt = used_vid_slots
            .iter()
            .filter(|s| shared_vid_slots.contains(s))
            .copied()
            .chain(local_vid_slots.iter().copied())
            .collect::<BTreeSet<_>>()
            .len();
        let eff_aud_cnt = used_aud_slots
            .iter()
            .filter(|s| shared_aud_slots.contains(s))
            .copied()
            .chain(local_aud_slots.iter().copied())
            .collect::<BTreeSet<_>>()
            .len();
        if eff_img_cnt > 9 {
            warnings.push(format!("全局 + 本镜合计引用了 {eff_img_cnt} 张图片，超出上限 9 张（多余将被截断）"));
        }
        if eff_vid_cnt > 3 {
            warnings.push(format!("全局 + 本镜合计引用了 {eff_vid_cnt} 段视频，超出上限 3 段（多余将被截断）"));
        }
        if eff_aud_cnt > 3 {
            warnings.push(format!("全局 + 本镜合计引用了 {eff_aud_cnt} 段音频，超出上限 3 段（多余将被截断）"));
        }

        let mut unresolved_ats = Vec::new();
        for cap in at_re.captures_iter(&combined_prompt) {
            let tok = format!("@{}", &cap[2]);
            if !unresolved_ats.contains(&tok) {
                unresolved_ats.push(tok);
            }
        }
        if !unresolved_ats.is_empty() {
            warnings.push(format!(
                "提示词中仍有未匹配到资产别名的 @ 引用: {}",
                unresolved_ats.join(", ")
            ));
        }

        if check_files {
            if let Some(sf) = &shot.start_frame {
                if !paths
                    .resolve_safe_rel_path(&sf.rel_path)
                    .map(|p| p.is_file())
                    .unwrap_or(false)
                {
                    errors.push(format!("首帧文件不存在: {}", sf.rel_path));
                }
            }
            if let Some(ef) = &shot.end_frame {
                if !paths
                    .resolve_safe_rel_path(&ef.rel_path)
                    .map(|p| p.is_file())
                    .unwrap_or(false)
                {
                    errors.push(format!("尾帧文件不存在: {}", ef.rel_path));
                }
            }
            for a in proj.shared.images.iter().filter(|a| used_img_slots.contains(&a.slot_index)) {
                if !paths
                    .resolve_safe_rel_path(&a.rel_path)
                    .map(|p| p.is_file())
                    .unwrap_or(false)
                {
                    errors.push(format!("引用图片「{}」磁盘文件缺失: {}", a.alias, a.rel_path));
                }
            }
            for a in proj.shared.videos.iter().filter(|a| used_vid_slots.contains(&a.slot_index)) {
                if !paths
                    .resolve_safe_rel_path(&a.rel_path)
                    .map(|p| p.is_file())
                    .unwrap_or(false)
                {
                    errors.push(format!("引用视频「{}」磁盘文件缺失: {}", a.alias, a.rel_path));
                }
            }
            for a in proj.shared.audios.iter().filter(|a| used_aud_slots.contains(&a.slot_index)) {
                if !paths
                    .resolve_safe_rel_path(&a.rel_path)
                    .map(|p| p.is_file())
                    .unwrap_or(false)
                {
                    errors.push(format!("引用音频「{}」磁盘文件缺失: {}", a.alias, a.rel_path));
                }
            }
            for (label, list) in [
                ("本镜参考图", &shot.refs),
                ("本镜参考视频", &shot.ref_videos),
                ("本镜参考音频", &shot.ref_audios),
            ] {
                for a in list {
                    if !paths
                        .resolve_safe_rel_path(&a.rel_path)
                        .map(|p| p.is_file())
                        .unwrap_or(false)
                    {
                        errors.push(format!("{label}「{}」磁盘文件缺失: {}", a.alias, a.rel_path));
                    }
                }
            }
            if shot.remake_enabled
                || shot.dub_mode
                || matches!(shot.mode.as_str(), "v2v" | "rv2v")
            {
                for clip in &proj.source_timeline.clips {
                    if !paths
                        .resolve_safe_rel_path(&clip.rel_path)
                        .map(|p| p.is_file())
                        .unwrap_or(false)
                    {
                        errors.push(format!("源视频文件缺失: {}", clip.rel_path));
                    }
                }
            }
            if let Some(rm) = shot
                .refmod_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let clean_rm = rm.trim_end_matches(".safetensors");
                let rm_path = paths
                    .models_dir
                    .join("refmods")
                    .join(format!("{clean_rm}.safetensors"));
                if clean_rm.contains('/')
                    || clean_rm.contains('\\')
                    || clean_rm.contains("..")
                    || !rm_path.is_file()
                {
                    errors.push(format!("RefMod 角色固定卡文件缺失: {clean_rm}"));
                }
            }
            if let Some(ctrl) = shot
                .control_rel_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if !paths
                    .resolve_safe_rel_path(ctrl)
                    .map(|p| p.is_file())
                    .unwrap_or(false)
                {
                    errors.push(format!("ControlNet 控制素材不存在: {ctrl}"));
                }
            }
            if let Some(mask) = shot
                .mask_rel_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if !paths
                    .resolve_safe_rel_path(mask)
                    .map(|p| p.is_file())
                    .unwrap_or(false)
                {
                    errors.push(format!("局部重绘蒙版文件不存在: {mask}"));
                }
            }
            for pin in &shot.remake_pins {
                if !paths
                    .resolve_safe_rel_path(&pin.rel_path)
                    .map(|p| p.is_file())
                    .unwrap_or(false)
                {
                    errors.push(format!("Viggle Remake 定锚图不存在: {}", pin.rel_path));
                }
            }
        }

        // 检查新增高级模型与互斥约束（ControlNet / Viggle Remake / Dub / Latent 3D / Extend）
        let has_control = shot
            .control_rel_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some();
        let has_mask = shot
            .mask_rel_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_some();
        let has_source_or_ref_video = !proj.source_timeline.clips.is_empty()
            || !proj.shared.videos.is_empty()
            || !shot.ref_videos.is_empty();
        let eff_audio = if shot.audio_override {
            shot.audio_mode.as_str()
        } else {
            proj.canvas.audio_mode.as_str()
        };

        if shot.dub_mode && shot.remake_enabled {
            errors.push("无损配音 (dubMode) 与 Viggle Remake (remakeEnabled) 互斥，不能同时开启".to_string());
        }
        if has_control {
            if aligned_frames > AUTO_WINDOW_TRIGGER_FRAMES || proj.pipeline.window_frames > 0 {
                errors.push("ControlNet 结构控制暂不支持超过 15 秒或开启滑窗的长镜".to_string());
            }
            if shot.dub_mode || has_mask {
                errors.push("ControlNet 结构控制暂不支持与无损配音或局部蒙版同时开启".to_string());
            }
            if matches!(quant_profile, Some("w4a8") | Some("nvfp4")) {
                errors.push("ControlNet 结构控制仅支持 INT8 / BF16，当前量化档位为 4-bit".to_string());
            }
        }
        if shot.remake_enabled {
            if !has_source_or_ref_video {
                errors.push("Viggle Remake 需要先通过 set_source_video 导入源视频或提供参考视频".to_string());
            }
            let is_edit = shot.remake_mode.eq_ignore_ascii_case("edit");
            let has_any_img_or_refmod = !used_img_slots.is_empty()
                || !shot.remake_pins.is_empty()
                || shot
                    .refmod_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .is_some();
            if !is_edit && !has_any_img_or_refmod {
                warnings.push("Viggle Remake Swap 模式建议在提示词中引用角色图、添加定锚图 (remakePins) 或指定 refmodId".to_string());
            }
        }
        if shot.dub_mode {
            if !has_source_or_ref_video {
                errors.push("无损配音 (dubMode) 需要先通过 set_source_video 导入源视频".to_string());
            }
            if eff_audio == "mute" || eff_audio == "source" {
                warnings.push("无损配音模式将自动强制切换为 AI 配音 (--audio generate)".to_string());
            }
            if proj.pipeline.upscaler != "none" || proj.pipeline.latent_upscaler != "none" || has_mask {
                warnings.push("无损配音模式将自动跳过超分与局部蒙版以符合引擎约束".to_string());
            }
        }
        if proj.pipeline.latent_upscaler == "h3_3d" {
            if proj.pipeline.upscaler != "none" {
                warnings.push("潜空间 3D 超分不能与像素超分 (RelayVSR/SeedVR2) 同时生效，渲染时将优先像素超分并跳过潜空间超分".to_string());
            } else if shot.remake_enabled || (has_mask && shot.facefix) || shot.continuity_from_prev {
                warnings.push("潜空间 3D 超分不兼容 Remake / 人脸精修 / 顺延续拍，该镜将自动跳过潜空间超分".to_string());
            } else if has_control {
                warnings.push("ControlNet 模式下潜空间 3D 超分将自动使用纯放大 (:x2) 模式以兼容引擎".to_string());
            }
        }
        if shot.continuity_from_prev && eff_audio == "source" {
            warnings.push("顺延续拍 (--extend) 不兼容保留原声 (--audio forced)，渲染时将自动切换为 AI 配音".to_string());
        }

        // 检查 <d> 中文对白语速
        let spoken_chars: usize = d_re
            .captures_iter(&shot.prompt)
            .map(|c| {
                c[1].chars()
                    .filter(|ch| ('\u{4e00}'..='\u{9fff}').contains(ch))
                    .count()
            })
            .sum();
        let max_comfort = ((actual_dur * 7.5).round() as usize).max(12);
        if spoken_chars > max_comfort {
            warnings.push(format!(
                "本镜对白约 {spoken_chars} 字，在 {actual_dur:.1}s 内语速偏快（建议 ≤ {} 字）",
                (actual_dur * 5.5).round() as usize
            ));
        }

        error_count += errors.len();
        warning_count += warnings.len();

        shot_reports.push(json!({
            "shotNumber": idx + 1,
            "id": shot.id,
            "title": shot.title,
            "mode": shot.mode,
            "durationSec": shot.duration_sec,
            "alignedFrames": aligned_frames,
            "actualDurationSec": actual_dur,
            "continuityFromPrev": shot.continuity_from_prev,
            "valid": errors.is_empty(),
            "errors": errors,
            "warnings": warnings,
        }));
    }

    json!({
        "ok": error_count == 0,
        "errorCount": error_count,
        "warningCount": warning_count,
        "totalAlignedFrames": total_frames,
        "totalActualDurationSec": ((total_frames as f64 / fps as f64) * 100.0).round() / 100.0,
        "shots": shot_reports
    })
}

fn enrich_assets_json(kind: &str, items: &[DirectorAsset]) -> Vec<Value> {
    items
        .iter()
        .map(|a| {
            json!({
                "id": a.id,
                "kind": a.kind,
                "slotIndex": a.slot_index,
                "alias": a.alias,
                "mentionTag": format_mention_tag(kind, a.slot_index),
                "aliasTag": format!("@{}", a.alias),
                "relPath": a.rel_path,
                "originalName": a.original_name,
            })
        })
        .collect()
}

pub fn summarize_project_for_agent(
    paths: &AppPaths,
    proj: &DirectorProject,
    compact: bool,
    include_diag: bool,
) -> Value {
    let fps = proj.canvas.fps.max(1);
    let mut t_cursor = 0.0f64;
    let mut total_frames = 0u32;
    let mut shots_out = Vec::new();

    for (idx, s) in proj.shots.iter().enumerate() {
        let dur = s.duration_sec.max(0.5);
        let aligned_frames = snap_minimax_frames(dur, fps);
        let actual_dur = ((aligned_frames as f64 / fps as f64) * 100.0).round() / 100.0;
        total_frames += aligned_frames;

        let active_take = s
            .active_take_id
            .as_deref()
            .and_then(|aid| s.takes.iter().find(|t| t.id == aid))
            .or_else(|| s.takes.first());

        if compact {
            shots_out.push(json!({
                "shotNumber": idx + 1,
                "id": s.id,
                "title": s.title,
                "mode": s.mode,
                "startSec": (t_cursor * 100.0).round() / 100.0,
                "endSec": ((t_cursor + dur) * 100.0).round() / 100.0,
                "durationSec": dur,
                "alignedFrames": aligned_frames,
                "continuityFromPrev": s.continuity_from_prev,
                "remakeEnabled": s.remake_enabled,
                "dubMode": s.dub_mode,
                "hasControlnet": s.control_rel_path.as_deref().map(|v| !v.trim().is_empty()).unwrap_or(false),
                "selectedForRun": s.selected_for_run,
                "rendered": active_take.is_some(),
                "takeCount": s.takes.len(),
                "activeTakeRelPath": active_take.map(|t| t.rel_path.clone()),
            }));
        } else {
            shots_out.push(json!({
                "index": idx,
                "shotNumber": idx + 1,
                "id": s.id,
                "title": s.title,
                "mode": s.mode,
                "startSec": (t_cursor * 100.0).round() / 100.0,
                "endSec": ((t_cursor + dur) * 100.0).round() / 100.0,
                "durationSec": dur,
                "alignedFrames": aligned_frames,
                "actualDurationSec": actual_dur,
                "prompt": s.prompt,
                "startFrame": s.start_frame,
                "endFrame": s.end_frame,
                "refs": enrich_assets_json("image", &s.refs),
                "refVideos": enrich_assets_json("video", &s.ref_videos),
                "refAudios": enrich_assets_json("audio", &s.ref_audios),
                "sourceStartSec": s.source_start_sec,
                "sourceEndSec": s.source_end_sec,
                "remakeEnabled": s.remake_enabled,
                "remakeMode": s.remake_mode,
                "remakePins": s.remake_pins,
                "controlRelPath": s.control_rel_path,
                "controlStrength": s.control_strength,
                "controlStart": s.control_start,
                "controlEnd": s.control_end,
                "continuityFromPrev": s.continuity_from_prev,
                "continuityOverlap": s.continuity_overlap,
                "continuityRedraw": s.continuity_redraw,
                "dubMode": s.dub_mode,
                "maskRelPath": s.mask_rel_path,
                "maskFeather": s.mask_feather,
                "maskGrow": s.mask_grow,
                "maskDenoise": s.mask_denoise,
                "facefix": s.facefix,
                "refmodId": s.refmod_id,
                "refmodStrength": s.refmod_strength,
                "refImageSize": s.ref_image_size,
                "loras": s.loras,
                "audioOverride": s.audio_override,
                "audioMode": if s.audio_override { &s.audio_mode } else { &proj.canvas.audio_mode },
                "selectedForRun": s.selected_for_run,
                "rendered": active_take.is_some(),
                "takeCount": s.takes.len(),
                "activeTake": active_take,
            }));
        }
        t_cursor += dur;
    }

    let shared_json = json!({
        "commonEnabled": proj.shared.common_enabled,
        "commonPrompt": proj.shared.common_prompt,
        "images": enrich_assets_json("image", &proj.shared.images),
        "videos": enrich_assets_json("video", &proj.shared.videos),
        "audios": enrich_assets_json("audio", &proj.shared.audios),
    });

    let mut out = if compact {
        json!({
            "id": proj.id,
            "title": proj.title,
            "aspectRatio": proj.canvas.aspect_ratio,
            "fps": fps,
            "preset": proj.pipeline.preset,
            "shared": shared_json,
            "sourceClipCount": proj.source_timeline.clips.len(),
            "totalDurationSec": (t_cursor * 100.0).round() / 100.0,
            "totalAlignedFrames": total_frames,
            "shotCount": shots_out.len(),
            "audioTrackCount": proj.audio_tracks.len(),
            "shots": shots_out,
        })
    } else {
        json!({
            "id": proj.id,
            "title": proj.title,
            "description": proj.description,
            "canvas": proj.canvas,
            "pipeline": proj.pipeline,
            "shared": shared_json,
            "sourceTimeline": proj.source_timeline,
            "videoTrackMuted": proj.video_track_muted,
            "videoTrackVolume": proj.video_track_volume,
            "audioTracks": proj.audio_tracks,
            "totalDurationSec": (t_cursor * 100.0).round() / 100.0,
            "totalAlignedFrames": total_frames,
            "shotCount": shots_out.len(),
            "shots": shots_out,
        })
    };

    if include_diag {
        let diag = build_project_diagnostics(paths, proj, None, false, None);
        out.as_object_mut()
            .unwrap()
            .insert("diagnostics".to_string(), diag);
    }
    out
}

