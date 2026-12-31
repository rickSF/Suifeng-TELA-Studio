//! 提示词 <Picture/Video/Audio N> 引用提取、紧凑槽位重排与素材路径解析

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use regex::Regex;

use crate::error::{AppError, AppResult};
use crate::paths::AppPaths;
use crate::project::types::DirectorAsset;

/// 提取提示词中所有 <Picture N> / <Video N> / <Audio N> 的 0-based 槽位号
pub(super) fn extract_mentioned_slots(prompt: &str) -> (BTreeSet<usize>, BTreeSet<usize>, BTreeSet<usize>) {
    let re = Regex::new(r"(?i)<(Picture|Video|Audio)\s+(\d+)\s*>").unwrap();
    let mut imgs = BTreeSet::new();
    let mut vids = BTreeSet::new();
    let mut auds = BTreeSet::new();
    for cap in re.captures_iter(prompt) {
        let kind = cap[1].to_ascii_lowercase();
        if let Ok(num) = cap[2].parse::<usize>() {
            if num >= 1 {
                let idx = num - 1;
                match kind.as_str() {
                    "picture" => {
                        imgs.insert(idx);
                    }
                    "video" => {
                        vids.insert(idx);
                    }
                    "audio" => {
                        auds.insert(idx);
                    }
                    _ => {}
                }
            }
        }
    }
    (imgs, vids, auds)
}

/// 将不连续的槽位号按紧凑顺序重新映射（例如仅引用了 Picture 4 时自动重排为 <Picture 1>）
pub(super) fn select_and_compact(
    shared: &[DirectorAsset],
    local: &[DirectorAsset],
    mentioned: &BTreeSet<usize>,
    limit: usize,
) -> (Vec<String>, BTreeMap<usize, usize>) {
    let mut by_slot: BTreeMap<usize, String> = BTreeMap::new();
    let mut cursor = 0usize;
    for a in shared {
        if a.rel_path.trim().is_empty() {
            continue;
        }
        let idx = a.slot_index;
        cursor = cursor.max(idx + 1);
        if mentioned.contains(&idx) {
            by_slot.insert(idx, a.rel_path.clone());
        }
    }
    for a in local {
        if a.rel_path.trim().is_empty() {
            continue;
        }
        let idx = if by_slot.contains_key(&a.slot_index) {
            cursor
        } else {
            a.slot_index
        };
        cursor = cursor.max(idx + 1);
        by_slot.insert(idx, a.rel_path.clone());
    }

    let mut paths = Vec::new();
    let mut remap = BTreeMap::new();
    for (orig_idx, rel) in by_slot.into_iter().take(limit) {
        let new_num = paths.len() + 1;
        remap.insert(orig_idx + 1, new_num);
        paths.push(rel);
    }
    (paths, remap)
}

pub(super) fn remap_prompt_tags(
    prompt: &str,
    img_map: &BTreeMap<usize, usize>,
    vid_map: &BTreeMap<usize, usize>,
    aud_map: &BTreeMap<usize, usize>,
) -> String {
    let re = Regex::new(r"(?i)<(Picture|Video|Audio)\s+(\d+)\s*>").unwrap();
    let mut dropped_any = false;
    let replaced = re.replace_all(prompt, |caps: &regex::Captures| {
        let raw_kind = caps[1].to_ascii_lowercase();
        let old_num: usize = caps[2].parse().unwrap_or(1);
        let mapped = match raw_kind.as_str() {
            "picture" => img_map.get(&old_num).map(|n| format!("<Picture {n}>")),
            "video" => vid_map.get(&old_num).map(|n| format!("<Video {n}>")),
            "audio" => aud_map.get(&old_num).map(|n| format!("<Audio {n}>")),
            _ => Some(caps[0].to_string()),
        };
        match mapped {
            Some(tag) => tag,
            None => {
                // 超出单镜槽位上限或指向已删除素材的悬空标签自动剔除，避免 TELA 引用越界报错
                dropped_any = true;
                String::new()
            }
        }
    });
    if !dropped_any {
        return replaced.into_owned();
    }
    // 剔除悬空标签后按行整理多余空格，保留原有换行结构
    replaced
        .lines()
        .map(|line| {
            let mut out = String::with_capacity(line.len());
            let mut prev_space = false;
            for ch in line.trim().chars() {
                if ch == ' ' || ch == '\t' {
                    if !prev_space {
                        out.push(' ');
                        prev_space = true;
                    }
                } else {
                    out.push(ch);
                    prev_space = false;
                }
            }
            out
        })
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

pub(super) fn apply_ref_image_size_suffix(abs_path: String, ref_image_size: &str) -> String {
    let sz = ref_image_size.trim().to_ascii_lowercase();
    match sz.as_str() {
        "" | "match" => abs_path,
        "max" => format!("{abs_path}:max"),
        "1024" => format!("{abs_path}:1024x1024"),
        "1280" => format!("{abs_path}:1280x1280"),
        "1536" => format!("{abs_path}:1536x1536"),
        other if other.contains('x') || other.ends_with("mp") => format!("{abs_path}:{other}"),
        _ => abs_path,
    }
}

pub(super) fn abs_str(paths: &AppPaths, rel: &str) -> AppResult<String> {
    let p: PathBuf = paths.resolve_safe_rel_path(rel)?;
    if !p.exists() {
        return Err(AppError::msg(format!("引用的素材文件不存在: {rel}")));
    }
    Ok(p.to_string_lossy().to_string())
}
