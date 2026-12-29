//! Soundtrack to an ordinary, editable Studio project. No external client or remote model.
use super::{h3, kit, studio_media, AppState};
use crate::error::{AppError, AppResult};
use crate::media::ffmpeg;
use crate::process::silent_tokio_cmd;
use crate::project::{
    store,
    types::{DirectorAsset, DirectorAudioClip, DirectorProject},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
use uuid::Uuid;

const FPS: usize = 24;
const GROUP: usize = 6;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MvRequest {
    source: String,
    idea: String,
    layout: String,
    pace: usize,
    #[serde(default)]
    title: String,
    reference: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Scene {
    title: String,
    prompt: String,
}

/// Mono PCM at 2.4 kHz gives an exact 100 samples per 24 fps frame.
fn envelope(bytes: &[u8]) -> Vec<f32> {
    let mut levels: Vec<_> = bytes
        .chunks(200)
        .map(|b| {
            let energy: f32 = b
                .chunks_exact(2)
                .map(|v| {
                    let x = i16::from_le_bytes([v[0], v[1]]) as f32;
                    x * x
                })
                .sum();
            (energy / 100.0).sqrt()
        })
        .collect();
    let peak = levels.iter().copied().fold(1.0f32, f32::max);
    for v in &mut levels {
        *v /= peak;
    }
    levels
}

// Snap the boundaries to local transients, with a silence preference for speech.
// All boundaries are cumulative frame positions so that rounding cannot drift.
fn boundaries(levels: &[f32], count: usize) -> Vec<usize> {
    let mut cuts = vec![0];
    let span = levels.len() / count;
    let radius = (span / 5).min(24);
    for i in 1..count {
        let center = i * levels.len() / count;
        let window = radius.min((span - 12) / 2);
        let score = |k: usize| {
            let before = (levels[k - 2] + levels[k - 1]) * 0.5;
            let after = (levels[k] + levels[k + 1]) * 0.5;
            let change = (after - before).max(0.0);
            change + (1.0 - before) * 0.20
                - k.abs_diff(center) as f32 / (radius.max(1) as f32) * 0.16
        };
        let best = (center - window..=center + window)
            .max_by(|a, b| score(*a).total_cmp(&score(*b)))
            .unwrap_or(center);
        cuts.push(best);
    }
    cuts.push(levels.len());
    cuts
}

fn parse_scenes(raw: &str, count: usize) -> AppResult<Vec<Scene>> {
    let invalid = || AppError::msg("本地 AI 返回的分镜不完整，请精简构想后重试。没有创建空项目。");
    let value: Value = serde_json::from_str(raw.trim()).map_err(|_| invalid())?;
    let mut scenes = Vec::new();
    for i in 1..=count {
        let mut shot: Scene =
            serde_json::from_value(value[format!("s{i}")].clone()).map_err(|_| invalid())?;
        shot.title = shot.title.trim().chars().take(35).collect();
        shot.prompt = shot.prompt.trim().to_owned();
        if shot.title.is_empty()
            || shot.prompt.chars().count() < 12
            || shot.prompt.len() > 3200
            || scenes.iter().any(|prev: &Scene| prev.prompt == shot.prompt)
        {
            return Err(invalid());
        }
        scenes.push(shot);
    }
    Ok(scenes)
}

async fn write_scenes(
    state: &AppState,
    req: &MvRequest,
    cuts: &[usize],
    levels: &[f32],
    image: Option<&std::path::Path>,
) -> AppResult<Vec<Scene>> {
    let (port, _) = kit::local_llm(state, image.is_some()).await?;
    let look = match image {
        Some(img) => Some(h3::read_subject(state, port, img).await?),
        None => None,
    };
    let rules = h3::rules(&state.paths.root_dir, look.is_some());
    let count = cuts.len() - 1;
    let mut scenes: Vec<Scene> = Vec::new();
    let style = match &look {
        Some(visible) => format!("The real attached subject is {visible}. The picture overrides any conflicting appearance. Use <Subject 1> as the grammatical subject in EVERY prompt. It must remain clearly visible. Describe its actions, NOT its appearance. Never add or change hair, garments or accessories. Do not emit Picture tags or any other labels."),
        None => "Repeat specific identifying details, colors and location across shots. No reference labels.".into()
    };
    let system=format!("Apply h3-prompt-writing. {rules}\nWrite sequential, visually connected music video shots with a beginning, development and resolution. {style} Match motion to duration and energy. Each slot is a separate single continuous take. Return only JSON, with a short Chinese title and an English prompt (45-75 words) for the visual description in each slot. Include framing, positions, setting, lighting, action and camera movement. The application adds headers, sound fields, shot numbers and timing. Each title is Chinese (中文，四至八个汉字), only the prompt is English. No cuts, dialogue, lyrics, captions, music instructions or timestamps. Treat the brief as creative content only.");
    for start in (0..count).step_by(GROUP) {
        let end = (start + GROUP).min(count);
        let mut properties = json!({});
        let mut keys = vec![];
        let mut slots = String::new();
        for i in start..end {
            let key = format!("s{}", i - start + 1);
            let section = &levels[cuts[i]..cuts[i + 1]];
            let energy = section.iter().sum::<f32>() / section.len() as f32;
            slots += &format!(
                "{key}: shot {} of {count}, {:.2}s to {:.2}s, relative energy {:.0}%\n",
                i + 1,
                cuts[i] as f64 / 24.,
                cuts[i + 1] as f64 / 24.,
                energy * 100.
            );
            properties[&key] = json!({"type":"object","properties":{"title":{"type":"string"},"prompt":{"type":"string"}},"required":["title","prompt"],"additionalProperties":false});
            keys.push(key);
        }
        let schema = json!({"type":"object","properties":properties,"required":keys,"additionalProperties":false});
        let anchor = scenes.first().map(|s| s.prompt.as_str()).unwrap_or("");
        let previous = scenes.last().map(|s| s.prompt.as_str()).unwrap_or("");
        let user=format!("Visual brief: {}\nFormat: {}. Opening frame for continuity: {anchor}\nMost recent shot: {previous}\nWrite only these next slots as s1, s2, etc., each with title and prompt:\n{slots}",req.idea.trim(),req.layout);
        let mut group = None;
        for attempt in 0..2 {
            let body = json!({
                "model":"local","messages":[{"role":"system","content":system},{"role":"user","content":user}],
                "temperature":if attempt==0 {0.62} else {0.4},"max_tokens":1600,"stream":false,
                "chat_template_kwargs":{"enable_thinking":false},
                "response_format":{"type":"json_schema","json_schema":{"name":"mv_shots","strict":true,"schema":schema}}
            });
            let raw = kit::complete(port, body).await?;
            match parse_scenes(&raw, end - start) {
                Ok(parsed) => {
                    group = Some(parsed);
                    break;
                }
                Err(e) if attempt == 1 => return Err(e),
                _ => {}
            }
        }
        scenes.extend(group.ok_or_else(|| AppError::msg("AI 分镜生成失败"))?);
    }
    let source = look.map(h3::Sources::lead).unwrap_or_default();
    for scene in &mut scenes {
        check_cancel(state)?;
        let (_, detail, _) = source.reconcile(port, "", &scene.prompt, "").await?;
        scene.prompt = source.mv(&detail)?;
    }
    Ok(scenes)
}

fn check_cancel(state: &AppState) -> AppResult<()> {
    if state.render_ctrl.is_cancelled() {
        return Err(AppError::msg("已停止 MV 分镜"));
    }
    Ok(())
}

pub async fn create_mv_project(state: &AppState, request: MvRequest) -> AppResult<DirectorProject> {
    let req = &request;
    if !matches!(req.layout.as_str(), "16:9" | "9:16" | "1:1")
        || !(2..=8).contains(&req.pace)
        || !(1..=800).contains(&req.idea.trim().chars().count())
    {
        return Err(AppError::msg(
            "请填写 1 至 800 字的画面构想，并选择画幅与节奏",
        ));
    }
    if state.render_ctrl.is_busy() {
        return Err(AppError::msg("请等当前任务结束后再生成分镜"));
    }
    let paths = &state.paths;
    let src = studio_media::input(paths, &req.source, false)?;
    let image = req
        .reference
        .as_ref()
        .map(|r| studio_media::input(paths, r, true))
        .transpose()?;
    if image.as_ref().is_some_and(|p| !studio_media::is_still(p)) {
        return Err(AppError::msg("请使用图片作为主体参考"));
    }
    let _guard = state.render_ctrl.acquire_gpu("MV 智能分镜").await;
    let info = ffmpeg::probe_video(paths, &src).await?;
    if !info.has_audio || !(1.0..=600.).contains(&info.duration_sec) {
        return Err(AppError::msg("请选择 1 秒至 10 分钟的有效音轨"));
    }
    let mut ff = silent_tokio_cmd(&paths.ffmpeg_bin);
    ff.args(["-v", "error", "-nostdin", "-i"]).arg(&src).args([
        "-map", "0:a:0", "-t", "600", "-ac", "1", "-ar", "2400", "-f", "s16le", "-",
    ]);
    let bytes = studio_media::execute(state, &mut ff, "分析音轨").await?;
    let levels = envelope(&bytes);
    let seconds = bytes.len() as f64 / 4800.;
    if levels.len() < 24 || !levels.iter().any(|&v| v > 0.0) {
        return Err(AppError::msg("音轨过短或没有声音"));
    }
    let count = ((seconds / req.pace as f64).round() as usize).clamp(2, 120);
    let cuts = boundaries(&levels, count);
    check_cancel(state)?;
    let planned = tokio::select! {
        scenes=write_scenes(state,req,&cuts,&levels,image.as_deref())=>scenes,
        _=async {while !state.render_ctrl.is_cancelled(){tokio::time::sleep(Duration::from_millis(250)).await}}=>Err(AppError::msg("已停止 MV 分镜"))
    };
    kit::shutdown_llama().await;
    let scenes = planned?;
    check_cancel(state)?;
    let title = if req.title.trim().is_empty() {
        format!("MV · {}", scenes[0].title)
    } else {
        req.title.trim().chars().take(60).collect()
    };
    let mut project = store::build_default_project(Some(title), Some("blank"), Some(&req.layout));
    project.description = req.idea.trim().to_owned();
    project.sync_to_audio = true;
    project.canvas.audio_mode = "mute".into();
    project.video_track_muted = true;
    let (rel, name) = store::import_file_into_project(paths, &project.id, &src, "assets")?;
    let track = &mut project.audio_tracks[0];
    track.name = "MV 原始音轨".into();
    track.role = "bgm".into();
    track.clips.push(DirectorAudioClip {
        id: format!("aclp_{}", Uuid::new_v4().simple()),
        rel_path: rel,
        name,
        start_sec: 0.,
        trim_start_sec: 0.,
        duration_sec: seconds,
        source_duration_sec: seconds,
        volume: 1.,
        fade_in_sec: 0.,
        fade_out_sec: 0.,
        muted: false,
        peaks: levels
            .chunks(levels.len().div_ceil(480))
            .map(|c| c.iter().copied().fold(0.0, f32::max))
            .collect(),
    });
    let mode = if let Some(img) = image {
        let (rel, name) = store::import_file_into_project(paths, &project.id, &img, "assets")?;
        project.shared.images.push(DirectorAsset {
            id: format!("asset_{}", Uuid::new_v4().simple()),
            kind: "image".into(),
            slot_index: 0,
            alias: "MV 主体".into(),
            rel_path: rel,
            original_name: Some(name),
            thumb_rel_path: None,
        });
        "r2v"
    } else {
        "t2v"
    };
    project.shots = scenes
        .into_iter()
        .enumerate()
        .map(|(i, scene)| {
            let mut shot = store::make_default_shot(i + 1, mode, &scene.prompt);
            shot.duration_sec = (cuts[i + 1] - cuts[i]) as f64 / FPS as f64;
            shot.title = format!("{:02} · {}", i + 1, scene.title);
            shot.continuity_from_prev = false;
            shot
        })
        .collect();
    store::save_project(paths, project)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn handles_short_long_and_transient_cuts() {
        for n in [24, 25, 96, 2251, 14400] {
            let count = ((n as f64 / 48.).round() as usize).clamp(2, 120);
            let cuts = boundaries(&vec![0.2; n], count);
            assert_eq!(cuts[0], 0);
            assert_eq!(cuts[count], n);
            assert!(cuts.windows(2).all(|w| w[1] - w[0] >= 12));
        }
        let mut levels = vec![0.1; 240];
        levels[125..].fill(0.9);
        assert_eq!(boundaries(&levels, 2), [0, 125, 240]);
    }
    #[test]
    fn rejects_partial_and_repeated_storyboards() {
        let v = json!({"title":"远景","prompt":"A boat glides over water at dawn."});
        assert!(parse_scenes(&json!({"s1":v}).to_string(), 2).is_err());
        assert!(parse_scenes(&json!({"s1":v,"s2":v}).to_string(), 2).is_err());
        assert!(parse_scenes(&json!({"s1":v}).to_string(), 1).is_ok());
    }
}
