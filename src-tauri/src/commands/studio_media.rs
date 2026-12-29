//! Studio-owned voice, subtitle and media assembly jobs. No desktop sidecar or local API.
use super::AppState;
use crate::error::{AppError, AppResult};
use crate::history::{record_generation, GenerationRecord};
use crate::paths::AppPaths;
use crate::process::silent_tokio_cmd;
use crate::project::store::now_ms;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::process::Command;

const CLONE: &str = "audio_models/tts/IndexTTS2.5-GGUF";
const ASR: &str = "audio_models/Qwen3-ASR-1.7B-GGUF";
const ALIGN: &str = "audio_models/Qwen3-ForcedAligner-0.6B-GGUF";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStatus {
    runtime: bool,
    clone: bool,
    asr: bool,
    align: bool,
    ffmpeg: bool,
}

fn runtime(paths: &AppPaths) -> Option<PathBuf> {
    let bin = if cfg!(windows) {
        "audiocpp_cli.exe"
    } else {
        "audiocpp_cli"
    };
    let base = paths.root_dir.join("tools/audio");
    if base.join(bin).is_file() {
        return Some(base.join(bin));
    }
    let mut bins: Vec<_> = fs::read_dir(base)
        .ok()?
        .flatten()
        .map(|e| e.path().join(bin))
        .filter(|p| p.is_file())
        .collect();
    bins.sort();
    bins.pop()
}

fn has_weight(dir: &Path) -> bool {
    fs::read_dir(dir).is_ok_and(|rd| {
        rd.flatten().any(|e| {
            e.path()
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("gguf"))
                && e.metadata().is_ok_and(|m| m.is_file() && m.len() > 0)
        })
    })
}

pub fn status(paths: &AppPaths) -> AudioStatus {
    AudioStatus {
        runtime: runtime(paths).is_some(),
        clone: has_weight(&paths.models_dir.join(CLONE)),
        asr: has_weight(&paths.models_dir.join(ASR)),
        align: has_weight(&paths.models_dir.join(ALIGN)),
        ffmpeg: paths.ffmpeg_bin.is_file() && paths.ffprobe_bin.is_file(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioMediaRequest {
    action: String,
    source: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    clips: Vec<String>,
    #[serde(default)]
    layout: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StudioMediaResult {
    action: String,
    created_at: i64,
    file: String,
    subtitle: Option<String>,
    text: String,
}

pub async fn list_studio_media(state: &AppState) -> AppResult<Vec<StudioMediaResult>> {
    let mut records = vec![];
    let root = state.paths.outputs_dir.join("studio");
    if !root.is_dir() {
        return Ok(records);
    }
    for e in fs::read_dir(root)?.flatten() {
        let path = e.path();
        if !e.file_type().is_ok_and(|ty| ty.is_dir()) {
            continue;
        }
        if let Ok(data) = fs::read(path.join("result.json")) {
            if let Ok(mut entry) = serde_json::from_slice::<StudioMediaResult>(&data) {
                let valid = |rel: &str| {
                    state
                        .paths
                        .resolve_safe_rel_path(rel)
                        .is_ok_and(|p| p.parent() == Some(path.as_path()) && p.is_file())
                };
                if matches!(entry.action.as_str(), "clone" | "asr" | "mv") && valid(&entry.file) {
                    entry.subtitle = entry.subtitle.filter(|s| valid(s));
                    records.push(entry);
                }
            }
        }
    }
    records.sort_by_key(|r| std::cmp::Reverse(r.created_at));
    records.truncate(60);
    Ok(records)
}

const STILL: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp"];
const VIDEO: &[&str] = &["mp4", "mov", "webm", "avi", "mkv"];
const AUDIO: &[&str] = &["mp3", "wav", "flac", "aac", "m4a", "ogg"];

fn input(paths: &AppPaths, rel: &str, visual: bool) -> AppResult<PathBuf> {
    let normalized = rel.replace('\\', "/");
    let path = paths.resolve_safe_rel_path(&normalized)?;
    let extension = ext(&path);
    let valid = VIDEO.contains(&extension.as_str())
        || if visual {
            STILL.contains(&extension.as_str())
        } else {
            AUDIO.contains(&extension.as_str())
        };
    if !valid
        || !path.is_file()
        || !["outputs/", "projects/"]
            .iter()
            .any(|prefix| normalized.starts_with(prefix))
    {
        return Err(AppError::msg("素材缺失或格式不支持，请重新选择"));
    }
    let canonical = path.canonicalize()?;
    if ![&paths.outputs_dir, &paths.projects_dir]
        .iter()
        .any(|base| base.canonicalize().is_ok_and(|d| canonical.starts_with(d)))
    {
        return Err(AppError::msg("请将素材导入 Studio 后使用"));
    }
    Ok(path)
}

fn ext(p: &Path) -> String {
    p.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}

async fn execute(state: &AppState, cmd: &mut Command, label: &str) -> AppResult<Vec<u8>> {
    let task = cmd.kill_on_drop(true).output();
    tokio::pin!(task);
    let mut interval = tokio::time::interval(Duration::from_millis(300));
    loop {
        tokio::select! {
            res=&mut task=>{
                let out=res.map_err(|e|AppError::msg(format!("{label}启动失败，检查整合包依赖。{e}")))?;
                if !out.status.success(){
                    let msg=String::from_utf8_lossy(&out.stderr);
                    let reason=msg.lines().rev().find(|s|!s.trim().is_empty()).unwrap_or("请检查素材和模型是否完整");
                    return Err(AppError::msg(format!("{label}失败，{}",reason.chars().take(240).collect::<String>())));
                }
                return Ok(out.stdout);
            },
            _=interval.tick()=> if state.render_ctrl.is_cancelled(){return Err(AppError::msg("任务已停止"))}
        }
    }
}

fn timestamp(ms: u64) -> String {
    format!(
        "{:02}:{:02}:{:02},{:03}",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

#[derive(Deserialize)]
struct Word {
    start_sample: u64,
    end_sample: u64,
    word: String,
}

// The ASR input is normalized to 16 kHz, including video sources.
fn subtitles(words: &[Word]) -> String {
    let mut out = String::new();
    let (mut start, mut end, mut index) = (0, 0, 1);
    let mut line = String::new();
    for w in words {
        let text = w.word.trim();
        if text.is_empty() || w.end_sample <= w.start_sample {
            continue;
        }
        let a = w.start_sample / 16;
        let b = w.end_sample / 16;
        if !line.is_empty() && (a > end + 650 || b > start + 5000 || line.chars().count() >= 24) {
            out += &format!(
                "{index}\r\n{} --> {}\r\n{line}\r\n\r\n",
                timestamp(start),
                timestamp(end)
            );
            line.clear();
            index += 1;
        }
        if line.is_empty() {
            start = a;
        }
        if line.ends_with(|c: char| c.is_ascii_alphanumeric())
            && text.starts_with(|c: char| c.is_ascii_alphanumeric())
        {
            line.push(' ');
        }
        line.push_str(text);
        end = b.max(a + 1);
    }
    if !line.is_empty() {
        out += &format!(
            "{index}\r\n{} --> {}\r\n{line}\r\n\r\n",
            timestamp(start),
            timestamp(end)
        );
    }
    out
}

async fn voice(
    state: &AppState,
    req: &StudioMediaRequest,
    src: &Path,
    dir: &Path,
    result: &mut StudioMediaResult,
) -> AppResult<()> {
    let paths = &state.paths;
    let cli =
        runtime(paths).ok_or_else(|| AppError::msg("缺少 tools/audio 运行时，请检查整合包"))?;
    let clone = req.action == "clone";
    let model = if clone { CLONE } else { ASR };
    let weight = paths.models_dir.join(model);
    if !has_weight(&weight) {
        return Err(AppError::msg(format!(
            "请从夸克网盘补充 models/{model} 下的 GGUF 模型"
        )));
    }
    let align = paths.models_dir.join(ALIGN);
    let aligned = has_weight(&align);
    let text = req.text.trim();
    if clone && !(1..=1000).contains(&text.chars().count()) {
        return Err(AppError::msg("请输入 1 到 1000 字配音文案"));
    }
    if state.supervisor.connection_info().await.is_some() {
        state.supervisor.free_vram().await?;
    }
    let audio = dir.join("input.wav");
    let mut ff = silent_tokio_cmd(&paths.ffmpeg_bin);
    ff.args(["-v", "error", "-nostdin", "-i"]).arg(src).args([
        "-map",
        "0:a:0",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
    ]);
    if clone {
        ff.args(["-t", "30"]);
    }
    ff.arg(&audio);
    execute(state, &mut ff, "提取声音").await?;
    let mut cmd = silent_tokio_cmd(cli);
    cmd.current_dir(dir)
        .arg("--model")
        .arg(weight)
        .args(["--backend", "cuda"]);
    if clone {
        cmd.args([
            "--task",
            "clon",
            "--family",
            "index_tts2",
            "--voice-ref",
            "input.wav",
            "--text",
            text,
            "--out",
            "voice.wav",
            "--out-format",
            "pcm16",
            "--text-chunk-size",
            "150",
            "--text-chunk-mode",
            "default",
        ]);
        execute(state, &mut cmd, "音色配音").await?;
        result.file += "voice.wav";
        result.text = text.into();
    } else {
        cmd.args([
            "--task",
            "asr",
            "--family",
            "qwen3_asr",
            "--audio",
            "input.wav",
            "--text",
            "",
            "--text-out",
            "transcript.txt",
        ]);
        if aligned {
            cmd.args([
                "--words-out",
                "words.json",
                "--request-option",
                "return_timestamps=true",
                "--request-option",
                "clamp_timestamps_to_audio=true",
                "--session-option",
            ])
            .arg(format!("qwen3_asr.forced_aligner_path={}", align.display()))
            .args([
                "--request-option",
                "audio_chunk_mode=fixed",
                "--request-option",
                "audio_chunk_duration_sec=15",
            ]);
        }
        execute(state, &mut cmd, "语音识别").await?;
        result.text = fs::read_to_string(dir.join("transcript.txt"))?
            .trim_start_matches('\u{feff}')
            .trim()
            .into();
        if result.text.is_empty() {
            return Err(AppError::msg("没有识别到语音，请选择人声清晰的音视频"));
        }
        if aligned {
            if let Ok(words) = fs::read(dir.join("words.json")) {
                if let Ok(tokens) = serde_json::from_slice::<Vec<Word>>(&words) {
                    let srt = subtitles(&tokens);
                    if !srt.is_empty() {
                        fs::write(dir.join("captions.srt"), format!("\u{feff}{srt}"))?;
                        result.subtitle = Some(format!("{}captions.srt", result.file));
                    }
                }
            }
        }
        result.file += "transcript.txt";
    }
    Ok(())
}

async fn assemble(
    state: &AppState,
    req: &StudioMediaRequest,
    src: &Path,
    dir: &Path,
    result: &mut StudioMediaResult,
) -> AppResult<(u32, u32, f64)> {
    let paths = &state.paths;
    if !(1..=32).contains(&req.clips.len()) {
        return Err(AppError::msg("请选择 1 到 32 个画面"));
    }
    let clips: Vec<_> = req
        .clips
        .iter()
        .map(|rel| input(paths, rel, true))
        .collect::<AppResult<_>>()?;
    let (w, h) = match req.layout.as_str() {
        "16:9" => (1280, 720),
        "9:16" => (720, 1280),
        "1:1" => (960, 960),
        _ => return Err(AppError::msg("不支持的画幅")),
    };
    let mut probe = silent_tokio_cmd(&paths.ffprobe_bin);
    probe
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
        ])
        .arg(src);
    let data = execute(state, &mut probe, "读取音轨").await?;
    let secs = String::from_utf8_lossy(&data)
        .trim()
        .parse::<f64>()
        .unwrap_or(0.);
    if !(0.1..=3600.).contains(&secs) {
        return Err(AppError::msg("请选择长度在 0.1 秒到 60 分钟之间的音频"));
    }
    let total = (secs * 24.).ceil() as usize;
    if total < clips.len() {
        return Err(AppError::msg("音轨太短，请减少画面数量"));
    }
    let mut list = String::new();
    for (i, clip) in clips.iter().enumerate() {
        let frames = (i + 1) * total / clips.len() - i * total / clips.len();
        let name = format!("part-{i}.mp4");
        let mut ff = silent_tokio_cmd(&paths.ffmpeg_bin);
        ff.current_dir(dir).args(["-v", "error", "-nostdin"]);
        if STILL.contains(&ext(clip).as_str()) {
            ff.args(["-loop", "1", "-framerate", "24"]);
        } else {
            ff.args(["-stream_loop", "-1"]);
        }
        let filter=format!("fps=24,scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p");
        ff.arg("-i").arg(clip).args([
            "-an",
            "-vf",
            &filter,
            "-frames:v",
            &frames.to_string(),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "18",
            "-threads",
            "4",
            &name,
        ]);
        execute(state, &mut ff, &format!("合成第 {} 个画面", i + 1)).await?;
        list += &format!("file '{name}'\n");
    }
    fs::write(dir.join("parts.txt"), list)?;
    let mut ff = silent_tokio_cmd(&paths.ffmpeg_bin);
    ff.current_dir(dir)
        .args([
            "-v",
            "error",
            "-nostdin",
            "-f",
            "concat",
            "-safe",
            "1",
            "-i",
            "parts.txt",
            "-i",
        ])
        .arg(src)
        .args([
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            "-t",
            &secs.to_string(),
            "mv.mp4",
        ]);
    execute(state, &mut ff, "合成音轨").await?;
    result.file += "mv.mp4";
    result.text = format!("{} 个画面 · {} · {:.1} 秒", clips.len(), req.layout, secs);
    Ok((w, h, secs))
}

pub async fn run_studio_media(
    state: &AppState,
    request: StudioMediaRequest,
) -> AppResult<StudioMediaResult> {
    let label = match request.action.as_str() {
        "clone" => "音色配音",
        "asr" => "语音转字幕",
        "mv" => "MV 合成",
        _ => return Err(AppError::msg("未知音视频操作")),
    };
    let src = input(&state.paths, &request.source, false)?;
    if state.render_ctrl.is_busy() {
        return Err(AppError::msg("请等当前任务完成后再开始"));
    }
    let _guard = state.render_ctrl.acquire_gpu(label).await;
    let start = now_ms();
    let id = uuid::Uuid::new_v4().simple().to_string();
    let base = state.paths.outputs_dir.join("studio");
    fs::create_dir_all(&base)?;
    let dir = base.join(&id);
    fs::create_dir(&dir)?;
    let mut result = StudioMediaResult {
        action: request.action.clone(),
        created_at: start,
        file: format!("outputs/studio/{id}/"),
        subtitle: None,
        text: String::new(),
    };
    let run = async {
        let shape = if request.action == "mv" {
            Some(assemble(state, &request, &src, &dir, &mut result).await?)
        } else {
            voice(state, &request, &src, &dir, &mut result).await?;
            None
        };
        if fs::metadata(state.paths.resolve_safe_rel_path(&result.file)?)?.len() == 0 {
            return Err(AppError::msg("没有生成有效的结果文件"));
        }
        fs::write(dir.join("result.json"), serde_json::to_vec_pretty(&result)?)?;
        if let Some((w, h, secs)) = shape {
            let mut rec = GenerationRecord::new(
                "studio_media",
                "video",
                "mv",
                "succeeded",
                start,
                now_ms() - start,
                &result.text,
            );
            rec.source_label = "配音与 MV".into();
            rec.task_label = "MV 合成".into();
            rec.output_rel_path = Some(result.file.clone());
            rec.width = Some(w);
            rec.height = Some(h);
            rec.media_duration_sec = Some(secs);
            rec.fps = Some(24);
            rec.aspect_ratio = Some(request.layout.clone());
            rec.model = Some("FFmpeg".into());
            record_generation(Some(&state.events), &state.paths, rec)?;
        }
        Ok(result)
    }
    .await;
    // Remove only temporary files from this job, never imported media or models.
    for name in ["parts.txt", "input.wav", "words.json"] {
        let _ = fs::remove_file(dir.join(name));
    }
    for i in 0..request.clips.len().min(32) {
        let _ = fs::remove_file(dir.join(format!("part-{i}.mp4")));
    }
    if run.is_err() && !dir.join("result.json").is_file() {
        for name in ["voice.wav", "transcript.txt", "captions.srt", "mv.mp4"] {
            let _ = fs::remove_file(dir.join(name));
        }
        let _ = fs::remove_dir(&dir);
    }
    run
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn srt_uses_normalized_samples_and_splits_at_pauses() {
        let words = vec![
            Word {
                start_sample: 1600,
                end_sample: 8000,
                word: "早".into(),
            },
            Word {
                start_sample: 8000,
                end_sample: 16000,
                word: "安".into(),
            },
            Word {
                start_sample: 32000,
                end_sample: 40000,
                word: "你好".into(),
            },
        ];
        let s = subtitles(&words);
        assert!(s.contains("00:00:00,100 --> 00:00:01,000\r\n早安"));
        assert!(s.contains("2\r\n00:00:02,000 --> 00:00:02,500\r\n你好"));
        assert!(subtitles(&[]).is_empty());
    }
}
