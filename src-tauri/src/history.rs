// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! 全客户端统一生成历史账本（Generation History Ledger）
//!
//! 统一记录所有来源的图片与视频生成记录：
//! - 快速创作（文生视频 / 首尾帧 / 全能参考 / 静帧生图 / 无蒙版修图 / 2x 超清）
//! - 导演台项目（单镜与批量渲染 / 分镜 2x 超清 / 工作坊生图修图 / 影片混音导出）
//! - 外部 MCP 客户端触发的上述任意生成任务
//!
//! 严格遵守零 base64 持久化原则：仅落盘相对路径引用与结构化元数据到 `data/generation_history.json`。

use std::cmp::Reverse;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use crate::events::AppEventSink;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::paths::{atomic_write_string, AppPaths};
use crate::project::store::{self, now_ms};
use crate::quick_lab;

const MAX_HISTORY_RECORDS: usize = 1000;

static HISTORY_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationRecord {
    pub id: String,
    /// 来源类别："quick_lab" | "director_shot" | "director_workshop" | "director_upscale" | "director_export" | "mcp"
    pub source: String,
    pub source_label: String,
    /// 产物媒介："video" | "image"
    pub media_kind: String,
    /// 任务子类型："t2v" | "i2v" | "fl2v" | "r2v" | "v2v" | "rv2v" | "t2i" | "i2i" | "upscale" | "export"
    pub task_kind: String,
    pub task_label: String,
    /// 状态："succeeded" | "failed" | "cancelled"
    pub status: String,
    /// 提交时间戳（毫秒）
    pub submitted_at: i64,
    /// 完成时间戳（毫秒）
    pub finished_at: i64,
    /// 实际生成耗时（毫秒）
    pub duration_ms: i64,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub project_title: Option<String>,
    #[serde(default)]
    pub shot_id: Option<String>,
    #[serde(default)]
    pub shot_title: Option<String>,
    #[serde(default)]
    pub take_id: Option<String>,
    #[serde(default)]
    pub quick_item_id: Option<String>,
    pub prompt: String,
    #[serde(default)]
    pub negative_prompt: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub aspect_ratio: Option<String>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub media_duration_sec: Option<f64>,
    #[serde(default)]
    pub fps: Option<u32>,
    #[serde(default)]
    pub frames: Option<u32>,
    #[serde(default)]
    pub steps: Option<u32>,
    #[serde(default)]
    pub cfg: Option<f64>,
    #[serde(default)]
    pub sampler: Option<String>,
    #[serde(default)]
    pub seed: Option<i64>,
    #[serde(default)]
    pub audio_mode: Option<String>,
    #[serde(default)]
    pub upscaler: Option<String>,
    #[serde(default)]
    pub ref_mode: Option<String>,
    #[serde(default)]
    pub first_frame_rel: Option<String>,
    #[serde(default)]
    pub last_frame_rel: Option<String>,
    #[serde(default)]
    pub ref_image_rels: Vec<String>,
    #[serde(default)]
    pub ref_video_rels: Vec<String>,
    #[serde(default)]
    pub ref_audio_rels: Vec<String>,
    #[serde(default)]
    pub source_rel_path: Option<String>,
    #[serde(default)]
    pub output_rel_path: Option<String>,
    #[serde(default)]
    pub output_abs_path: Option<String>,
    #[serde(default)]
    pub thumb_rel_path: Option<String>,
    #[serde(default)]
    pub file_size_bytes: Option<u64>,
    #[serde(default)]
    pub execution_path: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub extra_params: Value,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationHistoryQuery {
    #[serde(default)]
    pub media_kind: Option<String>, // "all" | "video" | "image"
    #[serde(default)]
    pub source: Option<String>, // "all" | "quick_lab" | "director" | "mcp" | exact
    #[serde(default)]
    pub status: Option<String>, // "all" | "succeeded" | "failed" | "cancelled"
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub search: Option<String>,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub offset: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationHistoryPage {
    pub total: usize,
    pub video_count: usize,
    pub image_count: usize,
    pub succeeded_count: usize,
    pub failed_count: usize,
    pub items: Vec<GenerationRecord>,
}

pub fn new_record_id() -> String {
    format!("gen_{}", &Uuid::new_v4().simple().to_string()[..12])
}

impl GenerationRecord {
    /// 构造带通用标识与状态标签的生成历史记录，其余可选字段通过结构体更新语法 `..GenerationRecord::new(...)` 按需填充。
    pub fn new(
        source: &str,
        media_kind: &str,
        task_kind: &str,
        status: &str,
        submitted_at: i64,
        duration_ms: i64,
        prompt: impl Into<String>,
    ) -> Self {
        Self {
            id: new_record_id(),
            source: source.to_string(),
            source_label: source_label_for(source).into(),
            media_kind: media_kind.to_string(),
            task_kind: task_kind.to_string(),
            task_label: task_label_for(task_kind).into(),
            status: status.to_string(),
            submitted_at,
            finished_at: now_ms(),
            duration_ms,
            prompt: prompt.into(),
            extra_params: Value::Null,
            ..Default::default()
        }
    }

    /// 从 TELA 请求体中提取通用的视频/图像渲染参数字段（宽、高、帧数、步数、CFG、采样器、负面词、音频模式）。
    pub fn apply_request_body(&mut self, body: &Value) {
        self.negative_prompt = body
            .get("prompt_neg")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        if self.width.is_none() {
            self.width = body.get("width").and_then(|v| v.as_u64()).map(|n| n as u32);
        }
        if self.height.is_none() {
            self.height = body.get("height").and_then(|v| v.as_u64()).map(|n| n as u32);
        }
        self.frames = body.get("frames").and_then(|v| v.as_u64()).map(|n| n as u32);
        self.steps = body.get("steps").and_then(|v| v.as_u64()).map(|n| n as u32);
        self.cfg = body.get("cfg").and_then(|v| v.as_f64());
        self.sampler = body
            .get("sampler")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        self.audio_mode = body
            .get("audio")
            .and_then(|v| v.as_str())
            .map(str::to_string);
    }
}

pub fn history_file_path(paths: &AppPaths) -> PathBuf {
    paths.data_dir.join("generation_history.json")
}

pub fn file_size_of_rel(paths: &AppPaths, rel: Option<&str>) -> Option<u64> {
    let r = rel?.trim();
    if r.is_empty() {
        return None;
    }
    let abs = paths.resolve_safe_rel_path(r).ok()?;
    fs::metadata(abs).ok().filter(|m| m.is_file()).map(|m| m.len())
}

pub fn file_size_of_path(path: &Path) -> Option<u64> {
    fs::metadata(path).ok().filter(|m| m.is_file()).map(|m| m.len())
}

pub fn task_label_for(task_kind: &str) -> &'static str {
    match task_kind {
        "facefix" => "脸部修复",
        "inpaint" => "局部重绘",
        "t2v" => "文生视频",
        "i2v" => "图生视频",
        "fl2v" => "首尾帧视频",
        "r2v" => "全能参考视频",
        "v2v" => "视频重绘",
        "rv2v" => "参考视频重绘",
        "dub" => "无损视频配音",
        "t2i" => "文生图",
        "i2i" => "图片编辑",
        "refine" => "二次采样细化",
        "upscale" => "超清放大",
        "export" => "影片混音导出",
        _ => "AI 创作",
    }
}

pub fn source_label_for(source: &str) -> &'static str {
    match source {
        "quick_lab" => "快速创作",
        "director_shot" => "导演台分镜",
        "director_workshop" => "项目工作坊",
        "director_upscale" => "分镜超清",
        "director_export" => "影片导出",
        "mcp" => "MCP 触发",
        _ => "本地创作",
    }
}

// A quick output or take may already exist when the first ledger entry is written.
// Prefer the detailed record over a synthetic backfill. Never merge by prompt or time.
fn remove_shadow_backfills(items: &mut Vec<GenerationRecord>) {
    let is_backfill = |r: &GenerationRecord| {
        r.extra_params.get("backfilled").and_then(Value::as_bool) == Some(true)
    };
    let key = |r: &GenerationRecord| {
        let path = r.output_rel_path.as_deref()?.trim().replace('\\', "/");
        if r.status != "succeeded" || path.is_empty() {
            return None;
        }
        if let Some(id) = r.quick_item_id.as_deref().filter(|id| !id.is_empty()) {
            return Some((None, id.to_owned(), path));
        }
        let project = r.project_id.as_ref()?;
        let take = r.take_id.as_ref().filter(|id| !id.is_empty())?;
        Some((Some(project.clone()), take.clone(), path))
    };
    let originals: HashSet<_> = items.iter().filter(|r| !is_backfill(r)).filter_map(key).collect();
    items.retain(|r| !is_backfill(r) || !key(r).is_some_and(|k| originals.contains(&k)));
}

fn load_or_seed_records_locked(paths: &AppPaths) -> AppResult<Vec<GenerationRecord>> {
    let p = history_file_path(paths);
    if p.is_file() {
        let raw = fs::read_to_string(&p)?;
        if raw.trim().is_empty() {
            return Ok(Vec::new());
        }
        match serde_json::from_str::<Vec<GenerationRecord>>(&raw) {
            Ok(mut items) => {
                remove_shadow_backfills(&mut items);
                items.sort_by_key(|r| Reverse(r.submitted_at));
                return Ok(items);
            }
            Err(_) => {
                // 备份损坏的账本文件，避免后续写入静默覆写并永久丢失用户历史
                let backup = paths
                    .data_dir
                    .join(format!("generation_history.json.corrupt.{}", now_ms()));
                fs::copy(&p, &backup)?;
                return Ok(Vec::new());
            }
        }
    }

    // 首次启动自动从既有快速创作记录、项目分镜 Take 与导出成片回填，避免升级后历史页空白
    let seeded = backfill_legacy_records(paths);
    if !seeded.is_empty() {
        let _ = save_records_locked(paths, &seeded);
    }
    Ok(seeded)
}

fn save_records_locked(paths: &AppPaths, records: &[GenerationRecord]) -> AppResult<()> {
    let p = history_file_path(paths);
    let json = serde_json::to_string_pretty(records)?;
    atomic_write_string(&p, &json)
}

fn backfill_legacy_records(paths: &AppPaths) -> Vec<GenerationRecord> {
    let mut records: Vec<GenerationRecord> = Vec::new();
    let mut seen_rel: HashSet<String> = HashSet::new();

    // 1. 回填快速创作历史
    if let Ok(quick_items) = quick_lab::list_history(paths) {
        for q in quick_items {
            let norm = q.rel_path.trim().replace('\\', "/");
            if norm.is_empty() || !seen_rel.insert(norm.clone()) {
                continue;
            }
            let media_kind = if q.kind == "image" { "image" } else { "video" };
            let task_kind = match q.kind.as_str() {
                "image" => {
                    if q.preset.as_deref() == Some("edit") {
                        "i2i"
                    } else {
                        "t2i"
                    }
                }
                "upscale" => "upscale",
                _ => "t2v",
            };
            let duration_ms = q.wall_ms.unwrap_or(0.0).round().max(0.0) as i64;
            let finished_at = q.created_at;
            let submitted_at = (finished_at - duration_ms).max(0);
            let fsize = file_size_of_rel(paths, Some(&norm));
            records.push(GenerationRecord {
                id: format!("gen_q_{}", q.id),
                source: "quick_lab".into(),
                source_label: source_label_for("quick_lab").into(),
                media_kind: media_kind.into(),
                task_kind: task_kind.into(),
                task_label: task_label_for(task_kind).into(),
                status: "succeeded".into(),
                submitted_at,
                finished_at,
                duration_ms,
                project_id: None,
                project_title: None,
                shot_id: None,
                shot_title: None,
                take_id: None,
                quick_item_id: Some(q.id),
                prompt: q.prompt,
                negative_prompt: None,
                model: q.model,
                preset: q.preset,
                aspect_ratio: infer_aspect_ratio(q.width, q.height),
                width: q.width,
                height: q.height,
                media_duration_sec: q.duration_sec,
                fps: if media_kind == "video" { Some(24) } else { None },
                frames: None,
                steps: None,
                cfg: None,
                sampler: None,
                seed: q.seed,
                audio_mode: None,
                upscaler: if task_kind == "upscale" {
                    Some("relayvsr".into())
                } else {
                    None
                },
                ref_mode: None,
                first_frame_rel: None,
                last_frame_rel: None,
                ref_image_rels: Vec::new(),
                ref_video_rels: Vec::new(),
                ref_audio_rels: Vec::new(),
                source_rel_path: q.source_rel_path,
                output_rel_path: Some(norm),
                output_abs_path: None,
                thumb_rel_path: q.thumb_rel_path,
                file_size_bytes: fsize,
                execution_path: None,
                error: None,
                extra_params: json!({ "backfilled": true }),
            });
        }
    }

    // 2. 回填导演台各项目分镜成片 Take
    if let Ok(projects) = store::list_projects(paths) {
        for sum in projects {
            let Ok(proj) = store::get_project(paths, &sum.id) else {
                continue;
            };
            for shot in &proj.shots {
                for take in &shot.takes {
                    let norm = take.rel_path.trim().replace('\\', "/");
                    if norm.is_empty() || !seen_rel.insert(norm.clone()) {
                        continue;
                    }
                    let Ok(abs) = paths.resolve_safe_rel_path(&norm) else {
                        continue;
                    };
                    if !abs.is_file() {
                        continue;
                    }
                    let is_up = take
                        .preset
                        .as_deref()
                        .map(|p| p.starts_with("upscale:"))
                        .unwrap_or(false);
                    let source = if is_up {
                        "director_upscale"
                    } else {
                        "director_shot"
                    };
                    let task_kind = if is_up {
                        "upscale"
                    } else if shot.dub_mode {
                        "dub"
                    } else {
                        shot.mode.as_str()
                    };
                    let duration_ms = take.wall_ms.unwrap_or(0.0).round().max(0.0) as i64;
                    let finished_at = take.created_at;
                    let submitted_at = (finished_at - duration_ms).max(0);
                    records.push(GenerationRecord {
                        id: format!("gen_t_{}", take.id),
                        source: source.into(),
                        source_label: source_label_for(source).into(),
                        media_kind: "video".into(),
                        task_kind: task_kind.into(),
                        task_label: task_label_for(task_kind).into(),
                        status: "succeeded".into(),
                        submitted_at,
                        finished_at,
                        duration_ms,
                        project_id: Some(proj.id.clone()),
                        project_title: Some(proj.title.clone()),
                        shot_id: Some(shot.id.clone()),
                        shot_title: Some(shot.title.clone()),
                        take_id: Some(take.id.clone()),
                        quick_item_id: None,
                        prompt: shot.prompt.clone(),
                        negative_prompt: if proj.pipeline.negative_prompt.trim().is_empty() {
                            None
                        } else {
                            Some(proj.pipeline.negative_prompt.clone())
                        },
                        model: take.model.clone(),
                        preset: take.preset.clone(),
                        aspect_ratio: Some(proj.canvas.aspect_ratio.clone()),
                        width: take.width,
                        height: take.height,
                        media_duration_sec: take.duration_sec.or(Some(shot.duration_sec)),
                        fps: Some(proj.canvas.fps),
                        frames: None,
                        steps: Some(proj.pipeline.steps),
                        cfg: Some(proj.pipeline.cfg),
                        sampler: Some(proj.pipeline.sampler.clone()),
                        seed: take.seed,
                        audio_mode: Some(if shot.audio_override {
                            shot.audio_mode.clone()
                        } else {
                            proj.canvas.audio_mode.clone()
                        }),
                        upscaler: if is_up {
                            take.preset
                                .as_deref()
                                .and_then(|s| s.strip_prefix("upscale:"))
                                .map(str::to_string)
                        } else {
                            None
                        },
                        ref_mode: Some(shot.mode.clone()),
                        first_frame_rel: shot.start_frame.as_ref().map(|m| m.rel_path.clone()),
                        last_frame_rel: shot.end_frame.as_ref().map(|m| m.rel_path.clone()),
                        ref_image_rels: shot.refs.iter().map(|r| r.rel_path.clone()).collect(),
                        ref_video_rels: shot.ref_videos.iter().map(|r| r.rel_path.clone()).collect(),
                        ref_audio_rels: shot.ref_audios.iter().map(|r| r.rel_path.clone()).collect(),
                        source_rel_path: None,
                        output_rel_path: Some(norm),
                        output_abs_path: None,
                        thumb_rel_path: take.thumb_rel_path.clone(),
                        file_size_bytes: file_size_of_path(&abs),
                        execution_path: None,
                        error: None,
                        extra_params: json!({ "backfilled": true }),
                    });
                }
            }
        }
    }

    records.sort_by_key(|r| Reverse(r.submitted_at));
    records.truncate(MAX_HISTORY_RECORDS);
    records
}

fn infer_aspect_ratio(w: Option<u32>, h: Option<u32>) -> Option<String> {
    let (w, h) = (w?, h?);
    if w == 0 || h == 0 {
        return None;
    }
    let ratio = w as f64 / h as f64;
    let label = if (ratio - 16.0 / 9.0).abs() < 0.12 {
        "16:9"
    } else if (ratio - 9.0 / 16.0).abs() < 0.08 {
        "9:16"
    } else if (ratio - 1.0).abs() < 0.08 {
        "1:1"
    } else if (ratio - 4.0 / 3.0).abs() < 0.08 {
        "4:3"
    } else if (ratio - 3.0 / 4.0).abs() < 0.06 {
        "3:4"
    } else if (ratio - 3.0 / 2.0).abs() < 0.08 {
        "3:2"
    } else if (ratio - 2.0 / 3.0).abs() < 0.06 {
        "2:3"
    } else if (ratio - 4.0 / 5.0).abs() < 0.05 {
        "4:5"
    } else if (ratio - 5.0 / 4.0).abs() < 0.07 {
        "5:4"
    } else if (ratio - 21.0 / 9.0).abs() < 0.2 {
        "21:9"
    } else if (ratio - 9.0 / 21.0).abs() < 0.08 {
        "9:21"
    } else {
        return Some(format!("{w}×{h}"));
    };
    Some(label.to_string())
}

pub fn record_generation(
    app: Option<&AppEventSink>,
    paths: &AppPaths,
    mut record: GenerationRecord,
) -> AppResult<GenerationRecord> {
    if record.id.trim().is_empty() {
        record.id = new_record_id();
    }
    if record.finished_at <= 0 {
        record.finished_at = now_ms();
    }
    if record.submitted_at <= 0 {
        record.submitted_at = (record.finished_at - record.duration_ms.max(0)).max(0);
    }
    if record.duration_ms <= 0 && record.finished_at >= record.submitted_at {
        record.duration_ms = record.finished_at - record.submitted_at;
    }
    if record.file_size_bytes.is_none() {
        record.file_size_bytes = file_size_of_rel(paths, record.output_rel_path.as_deref())
            .or_else(|| {
                record
                    .output_abs_path
                    .as_deref()
                    .and_then(|p| file_size_of_path(Path::new(p)))
            });
    }

    {
        let _guard = HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut items = load_or_seed_records_locked(paths)?;
        items.retain(|x| x.id != record.id);
        items.insert(0, record.clone());
        remove_shadow_backfills(&mut items);
        items.truncate(MAX_HISTORY_RECORDS);
        save_records_locked(paths, &items)?;
    }

    if let Some(handle) = app {
        handle.emit(
            "tela://history-changed",
            json!({
                "recordId": record.id,
                "source": record.source,
                "status": record.status,
                "ts": now_ms()
            }),
        );
    }
    Ok(record)
}

pub fn list_history(
    paths: &AppPaths,
    query: Option<GenerationHistoryQuery>,
) -> AppResult<GenerationHistoryPage> {
    let q = query.unwrap_or_default();
    let all = {
        let _guard = HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        load_or_seed_records_locked(paths)?
    };

    let video_count = all.iter().filter(|r| r.media_kind == "video").count();
    let image_count = all.iter().filter(|r| r.media_kind == "image").count();
    let succeeded_count = all.iter().filter(|r| r.status == "succeeded").count();
    let failed_count = all.iter().filter(|r| r.status == "failed").count();

    let search_low = q
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());

    let filtered: Vec<GenerationRecord> = all
        .into_iter()
        .filter(|r| {
            if let Some(mk) = q.media_kind.as_deref().filter(|s| !s.is_empty() && *s != "all") {
                if r.media_kind != mk {
                    return false;
                }
            }
            if let Some(src) = q.source.as_deref().filter(|s| !s.is_empty() && *s != "all") {
                if src == "director" {
                    if !r.source.starts_with("director_") {
                        return false;
                    }
                } else if r.source != src {
                    return false;
                }
            }
            if let Some(st) = q.status.as_deref().filter(|s| !s.is_empty() && *s != "all") {
                if r.status != st {
                    return false;
                }
            }
            if let Some(pid) = q.project_id.as_deref().filter(|s| !s.is_empty()) {
                if r.project_id.as_deref() != Some(pid) {
                    return false;
                }
            }
            if let Some(kw) = &search_low {
                let hay = format!(
                    "{} {} {} {} {} {} {}",
                    r.prompt,
                    r.negative_prompt.as_deref().unwrap_or(""),
                    r.model.as_deref().unwrap_or(""),
                    r.project_title.as_deref().unwrap_or(""),
                    r.shot_title.as_deref().unwrap_or(""),
                    r.task_label,
                    r.source_label
                )
                .to_ascii_lowercase();
                if !hay.contains(kw) {
                    return false;
                }
            }
            true
        })
        .collect();

    let total = filtered.len();
    let offset = q.offset.unwrap_or(0).min(total);
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    let items = filtered.into_iter().skip(offset).take(limit).collect();

    Ok(GenerationHistoryPage {
        total,
        video_count,
        image_count,
        succeeded_count,
        failed_count,
        items,
    })
}

pub fn get_record(paths: &AppPaths, record_id: &str) -> AppResult<GenerationRecord> {
    let all = {
        let _guard = HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        load_or_seed_records_locked(paths)?
    };
    all.into_iter()
        .find(|r| r.id == record_id)
        .ok_or_else(|| AppError::msg("未找到对应的生成历史记录"))
}

fn cleanup_record_output_files(paths: &AppPaths, removed: &GenerationRecord) {
    // 仅允许清理 outputs/quick/ 或 outputs/ 下的独立生成产物；项目分镜成片请通过项目轨道删除避免悬空引用
    if let Some(rel) = removed.output_rel_path.as_deref() {
        if rel.starts_with("outputs/") {
            if let Ok(abs) = paths.resolve_safe_rel_path(rel) {
                if abs.is_file() {
                    let _ = fs::remove_file(abs);
                }
            }
        }
    }
    if let Some(tr) = removed.thumb_rel_path.as_deref() {
        if tr.starts_with("outputs/") {
            if let Ok(abs) = paths.resolve_safe_rel_path(tr) {
                if abs.is_file() {
                    let _ = fs::remove_file(abs);
                }
            }
        }
    }
    if let Some(qid) = removed.quick_item_id.as_deref() {
        let _ = quick_lab::delete_history_item(paths, qid);
    }
}

pub fn delete_record(
    app: Option<&AppEventSink>,
    paths: &AppPaths,
    record_id: &str,
    delete_file: bool,
) -> AppResult<bool> {
    let removed = {
        let _guard = HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = load_or_seed_records_locked(paths)?;
        let Some(pos) = all.iter().position(|r| r.id == record_id) else {
            return Ok(false);
        };
        let r = all.remove(pos);
        save_records_locked(paths, &all)?;
        r
    };

    if delete_file {
        cleanup_record_output_files(paths, &removed);
    }

    if let Some(handle) = app {
        handle.emit(
            "tela://history-changed",
            json!({
                "recordId": record_id,
                "deleted": true,
                "ts": now_ms()
            }),
        );
    }
    Ok(true)
}

pub fn delete_records(
    app: Option<&AppEventSink>,
    paths: &AppPaths,
    record_ids: &[String],
    delete_file: bool,
) -> AppResult<usize> {
    let id_set: HashSet<&str> = record_ids
        .iter()
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if id_set.is_empty() {
        return Ok(0);
    }
    let removed_list = {
        let _guard = HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = load_or_seed_records_locked(paths)?;
        let mut kept = Vec::with_capacity(all.len());
        let mut removed_list = Vec::new();
        for rec in all.drain(..) {
            if id_set.contains(rec.id.as_str()) {
                removed_list.push(rec);
            } else {
                kept.push(rec);
            }
        }
        if removed_list.is_empty() {
            return Ok(0);
        }
        save_records_locked(paths, &kept)?;
        removed_list
    };
    let removed_count = removed_list.len();
    if delete_file {
        for rec in &removed_list {
            cleanup_record_output_files(paths, rec);
        }
    }
    if let Some(handle) = app {
        handle.emit(
            "tela://history-changed",
            json!({
                "deletedCount": removed_count,
                "deleted": true,
                "ts": now_ms()
            }),
        );
    }
    Ok(removed_count)
}

pub fn clear_failed_records(app: Option<&AppEventSink>, paths: &AppPaths) -> AppResult<usize> {
    let removed = {
        let _guard = HISTORY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = load_or_seed_records_locked(paths)?;
        let before = all.len();
        all.retain(|r| r.status != "failed" && r.status != "cancelled");
        let removed = before.saturating_sub(all.len());
        if removed > 0 {
            save_records_locked(paths, &all)?;
        }
        removed
    };
    if removed > 0 {
        if let Some(handle) = app {
            handle.emit(
                "tela://history-changed",
                json!({ "clearedFailed": removed, "ts": now_ms() }),
            );
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_paths(tag: &str) -> AppPaths {
        let tmp = std::env::temp_dir().join(format!(
            "tela_hist_test_{}_{}",
            tag,
            &Uuid::new_v4().simple().to_string()[..8]
        ));
        let paths = AppPaths {
            portable: false,
            root_dir: tmp.clone(),
            models_dir: tmp.join("models"),
            projects_dir: tmp.join("projects"),
            outputs_dir: tmp.join("outputs"),
            data_dir: tmp.join("data"),
            cache_dir: tmp.join("data").join("cache"),
            spill_dir: tmp.join("data").join("spill"),
            live_preview_dir: tmp.join("data").join("live_preview"),
            logs_dir: tmp.join("data").join("logs"),
            config_path: tmp.join("data").join("config.json"),
            tela_runtime_dir: tmp.join("runtime"),
            tela_bin: tmp.join("runtime").join("tela.exe"),
            ffmpeg_bin: tmp.join("runtime").join("ffmpeg.exe"),
            ffprobe_bin: tmp.join("runtime").join("ffprobe.exe"),
        };
        paths.ensure_dirs().unwrap();
        paths
    }

    #[test]
    fn first_quick_output_is_not_duplicated_by_backfill() {
        let paths = temp_paths("first_quick");
        let rel = "outputs/quick/videos/qk_test.mp4";
        let out = paths.resolve_safe_rel_path(rel).unwrap();
        fs::create_dir_all(out.parent().unwrap()).unwrap();
        fs::write(&out, b"video").unwrap();
        fs::write(paths.outputs_dir.join("quick/history.json"), json!([{
            "id": "qk_test", "kind": "video", "prompt": "same", "relPath": rel, "createdAt": 3000
        }]).to_string()).unwrap();
        let mut r = GenerationRecord::new("quick_lab", "video", "t2v", "succeeded", 1000, 2000, "same");
        r.output_rel_path = Some(rel.into());
        r.quick_item_id = Some("qk_test".into());
        r.sampler = Some("lcm".into());
        let saved = record_generation(None, &paths, r.clone()).unwrap();
        let page = list_history(&paths, None).unwrap();
        assert_eq!((page.total, page.video_count), (1, 1));
        assert_eq!(page.items[0].id, saved.id);

        // Simulate an old ledger with a newer-looking backfill and a genuine second render.
        let mut backfill = backfill_legacy_records(&paths).pop().unwrap();
        backfill.submitted_at = 4000;
        backfill.output_rel_path = Some(rel.replace('/', "\\"));
        let mut other = r.clone();
        other.id = new_record_id();
        other.quick_item_id = Some("qk_other".into());
        other.output_rel_path = Some("outputs/quick/videos/qk_other.mp4".into());
        save_records_locked(&paths, &[backfill.clone(), other, r]).unwrap();
        let page = list_history(&paths, None).unwrap();
        assert_eq!((page.total, page.video_count), (2, 2));
        assert_eq!(get_record(&paths, &saved.id).unwrap().sampler.as_deref(), Some("lcm"));
        assert!(!delete_record(None, &paths, &backfill.id, true).unwrap());
        assert_eq!(fs::read(&out).unwrap(), b"video");
        fs::remove_dir_all(&paths.root_dir).unwrap();
    }

    #[test]
    fn test_record_filter_get_delete_roundtrip() {
        let paths = temp_paths("crud");
        let rec1 = record_generation(
            None,
            &paths,
            GenerationRecord {
                id: String::new(),
                source: "quick_lab".into(),
                source_label: "快速创作".into(),
                media_kind: "video".into(),
                task_kind: "r2v".into(),
                task_label: "全能参考视频".into(),
                status: "succeeded".into(),
                submitted_at: 1000,
                finished_at: 26000,
                duration_ms: 25000,
                project_id: None,
                project_title: None,
                shot_id: None,
                shot_title: None,
                take_id: None,
                quick_item_id: Some("qk_1".into()),
                prompt: "雨夜东京霓虹街头".into(),
                negative_prompt: Some("blurry".into()),
                model: Some("minimax_h3_ref2va".into()),
                preset: Some("turbo_draft".into()),
                aspect_ratio: Some("16:9".into()),
                width: Some(864),
                height: Some(480),
                media_duration_sec: Some(5.0),
                fps: Some(24),
                frames: Some(124),
                steps: Some(6),
                cfg: Some(1.0),
                sampler: Some("lcm".into()),
                seed: Some(42),
                audio_mode: Some("generate".into()),
                upscaler: None,
                ref_mode: Some("omni".into()),
                first_frame_rel: None,
                last_frame_rel: None,
                ref_image_rels: vec!["outputs/quick/inputs/a.png".into()],
                ref_video_rels: vec![],
                ref_audio_rels: vec![],
                source_rel_path: None,
                output_rel_path: Some("outputs/quick/videos/qk_1.mp4".into()),
                output_abs_path: None,
                thumb_rel_path: None,
                file_size_bytes: None,
                execution_path: Some("cli_fallback".into()),
                error: None,
                extra_params: json!({ "vramBudget": "14gb" }),
            },
        )
        .unwrap();

        let _rec2 = record_generation(
            None,
            &paths,
            GenerationRecord {
                id: String::new(),
                source: "director_workshop".into(),
                source_label: "项目工作坊".into(),
                media_kind: "image".into(),
                task_kind: "t2i".into(),
                task_label: "文生静帧".into(),
                status: "failed".into(),
                submitted_at: 2000,
                finished_at: 3500,
                duration_ms: 1500,
                project_id: Some("proj_1".into()),
                project_title: Some("短片A".into()),
                shot_id: None,
                shot_title: None,
                take_id: None,
                quick_item_id: None,
                prompt: "咖啡馆少女肖像".into(),
                negative_prompt: None,
                model: Some("minimax_h3_image".into()),
                preset: Some("generate".into()),
                aspect_ratio: Some("1:1".into()),
                width: Some(1024),
                height: Some(1024),
                media_duration_sec: None,
                fps: None,
                frames: Some(1),
                steps: None,
                cfg: None,
                sampler: None,
                seed: Some(7),
                audio_mode: None,
                upscaler: None,
                ref_mode: None,
                first_frame_rel: None,
                last_frame_rel: None,
                ref_image_rels: vec![],
                ref_video_rels: vec![],
                ref_audio_rels: vec![],
                source_rel_path: None,
                output_rel_path: None,
                output_abs_path: None,
                thumb_rel_path: None,
                file_size_bytes: None,
                execution_path: Some("serve".into()),
                error: Some("显存不足".into()),
                extra_params: json!({}),
            },
        )
        .unwrap();

        let page = list_history(&paths, None).unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.video_count, 1);
        assert_eq!(page.image_count, 1);
        assert_eq!(page.succeeded_count, 1);
        assert_eq!(page.failed_count, 1);

        let only_vid = list_history(
            &paths,
            Some(GenerationHistoryQuery {
                media_kind: Some("video".into()),
                search: Some("霓虹".into()),
                ..Default::default()
            }),
        )
        .unwrap();
        assert_eq!(only_vid.total, 1);
        assert_eq!(only_vid.items[0].id, rec1.id);

        let fetched = get_record(&paths, &rec1.id).unwrap();
        assert_eq!(fetched.duration_ms, 25000);

        let cleared = clear_failed_records(None, &paths).unwrap();
        assert_eq!(cleared, 1);

        let deleted = delete_record(None, &paths, &rec1.id, false).unwrap();
        assert!(deleted);
        assert_eq!(list_history(&paths, None).unwrap().total, 0);

        // 批量多选删除测试
        let b1 = record_generation(
            None,
            &paths,
            GenerationRecord::new("quick_lab", "image", "t2i", "succeeded", 1000, 500, "p1"),
        )
        .unwrap();
        let b2 = record_generation(
            None,
            &paths,
            GenerationRecord::new("quick_lab", "image", "t2i", "succeeded", 2000, 500, "p2"),
        )
        .unwrap();
        let b3 = record_generation(
            None,
            &paths,
            GenerationRecord::new("quick_lab", "video", "t2v", "succeeded", 3000, 500, "p3"),
        )
        .unwrap();
        let removed = delete_records(None, &paths, &[b1.id.clone(), b3.id.clone()], false).unwrap();
        assert_eq!(removed, 2);
        let remain = list_history(&paths, None).unwrap();
        assert_eq!(remain.total, 1);
        assert_eq!(remain.items[0].id, b2.id);

        let _ = fs::remove_dir_all(&paths.root_dir);
    }

    #[test]
    fn test_concurrent_history_writes_and_corrupt_backup() {
        use std::sync::Arc;

        let paths = Arc::new(temp_paths("concurrent"));
        let mut handles = Vec::new();
        for t in 0..8 {
            let p = paths.clone();
            handles.push(std::thread::spawn(move || {
                for i in 0..5 {
                    let rec = GenerationRecord::new(
                        "quick_lab",
                        "video",
                        "t2v",
                        "succeeded",
                        (t * 100 + i) as i64,
                        200,
                        format!("thread {t} item {i}"),
                    );
                    record_generation(None, &p, rec).unwrap();
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        let page = list_history(&paths, None).unwrap();
        assert_eq!(page.total, 40, "all concurrent history writes must be preserved");

        // 模拟损坏 JSON，确认备份保留而非静默覆写丢失
        fs::write(history_file_path(&paths), "{corrupt json").unwrap();
        let rec_after = record_generation(
            None,
            &paths,
            GenerationRecord::new("quick_lab", "image", "t2i", "succeeded", 9999, 100, "after"),
        )
        .unwrap();
        assert_eq!(list_history(&paths, None).unwrap().total, 1);
        assert_eq!(list_history(&paths, None).unwrap().items[0].id, rec_after.id);
        let has_corrupt_backup = fs::read_dir(&paths.data_dir)
            .unwrap()
            .flatten()
            .any(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("generation_history.json.corrupt.")
            });
        assert!(has_corrupt_backup, "corrupt history file must be backed up");

        let _ = fs::remove_dir_all(&paths.root_dir);
    }
}
