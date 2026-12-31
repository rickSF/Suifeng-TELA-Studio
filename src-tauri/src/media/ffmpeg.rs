//! 便携 FFmpeg / FFprobe 封装（零 Python，全程无黑窗执行）

use std::path::{Path, PathBuf};

use regex::Regex;
use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::error::{AppError, AppResult};
use crate::paths::AppPaths;
use crate::process::silent_tokio_cmd;

fn silent_cmd(bin: &Path) -> Command {
    silent_tokio_cmd(bin)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbedVideoInfo {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub duration_sec: f64,
    pub frame_count: u32,
    pub has_audio: bool,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedShotSegment {
    pub index: usize,
    pub start_sec: f64,
    pub end_sec: f64,
    pub duration_sec: f64,
    pub start_frame: u32,
    pub end_frame: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectShotsResponse {
    pub engine: String,
    pub total_duration_sec: f64,
    pub total_frames: u32,
    pub fps: f64,
    pub cut_times_sec: Vec<f64>,
    pub segments: Vec<DetectedShotSegment>,
}

pub async fn probe_video(paths: &AppPaths, file_path: &Path) -> AppResult<ProbedVideoInfo> {
    if !paths.ffprobe_bin.exists() {
        return Err(AppError::msg(format!(
            "未找到 ffprobe，请检查路径：{}",
            paths.ffprobe_bin.display()
        )));
    }
    let out = silent_cmd(&paths.ffprobe_bin)
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_streams",
            "-show_format",
        ])
        .arg(file_path)
        .output()
        .await?;

    if !out.status.success() {
        return Err(AppError::msg(format!(
            "解析视频信息失败: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }

    let val: serde_json::Value = serde_json::from_slice(&out.stdout)?;
    let streams = val
        .get("streams")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut width = 0u32;
    let mut height = 0u32;
    let mut fps = 24.0f64;
    let mut duration_sec = val
        .pointer("/format/duration")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    let mut nb_frames = 0u32;
    let mut has_audio = false;

    for st in &streams {
        let codec_type = st.get("codec_type").and_then(|v| v.as_str()).unwrap_or("");
        if codec_type == "video" && width == 0 {
            width = st.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            height = st.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            if let Some(rate) = st
                .get("avg_frame_rate")
                .or_else(|| st.get("r_frame_rate"))
                .and_then(|v| v.as_str())
            {
                if let Some(parsed) = parse_rate(rate) {
                    fps = parsed;
                }
            }
            if duration_sec <= 0.0 {
                if let Some(d) = st
                    .get("duration")
                    .and_then(|v| v.as_str())
                    .and_then(|s| s.parse::<f64>().ok())
                {
                    duration_sec = d;
                }
            }
            if let Some(nf) = st
                .get("nb_frames")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<u32>().ok())
            {
                nb_frames = nf;
            }
        } else if codec_type == "audio" {
            has_audio = true;
            if duration_sec <= 0.0 {
                if let Some(d) = st
                    .get("duration")
                    .and_then(|v| v.as_str())
                    .and_then(|s| s.parse::<f64>().ok())
                {
                    duration_sec = d;
                }
            }
        }
    }

    let frame_count = if nb_frames > 0 {
        nb_frames
    } else if duration_sec > 0.0 {
        (duration_sec * fps).round().max(1.0) as u32
    } else {
        0
    };
    let size = tokio::fs::metadata(file_path).await.map(|m| m.len()).unwrap_or(0);

    Ok(ProbedVideoInfo {
        width,
        height,
        fps: (fps * 100.0).round() / 100.0,
        duration_sec: (duration_sec * 1000.0).round() / 1000.0,
        frame_count,
        has_audio,
        size,
    })
}

fn parse_rate(s: &str) -> Option<f64> {
    if let Some((a, b)) = s.split_once('/') {
        let num: f64 = a.trim().parse().ok()?;
        let den: f64 = b.trim().parse().ok()?;
        if den > 0.0 && num > 0.0 {
            return Some(num / den);
        }
        return None;
    }
    let v: f64 = s.trim().parse().ok()?;
    if v > 0.0 {
        Some(v)
    } else {
        None
    }
}

pub async fn generate_thumbnail(paths: &AppPaths, video_path: &Path, out_path: &Path) -> AppResult<()> {
    if let Some(parent) = out_path.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let out = silent_cmd(&paths.ffmpeg_bin)
        .args(["-y", "-ss", "0.15", "-i"])
        .arg(video_path)
        .args(["-frames:v", "1", "-vf", "scale='min(480,iw)':-2", "-q:v", "3"])
        .arg(out_path)
        .output()
        .await?;

    if !out.status.success() || !out_path.exists() {
        // 兜底：取第 0 秒第一帧（极短视频）
        let fallback = silent_cmd(&paths.ffmpeg_bin)
            .args(["-y", "-i"])
            .arg(video_path)
            .args(["-frames:v", "1", "-vf", "scale='min(480,iw)':-2", "-q:v", "3"])
            .arg(out_path)
            .output()
            .await?;
        if !fallback.status.success() {
            return Err(AppError::msg("生成视频缩略图失败"));
        }
    }
    Ok(())
}

/// 为静态图片生成轻量 JPEG 缩略图（最大边 480px，落盘文件引用，严禁 base64）
pub async fn generate_image_thumbnail(
    paths: &AppPaths,
    image_path: &Path,
    out_path: &Path,
) -> AppResult<()> {
    if let Some(parent) = out_path.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let out = silent_cmd(&paths.ffmpeg_bin)
        .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(image_path)
        .args([
            "-frames:v",
            "1",
            "-vf",
            "scale='min(480,iw)':'min(480,ih)':force_original_aspect_ratio=decrease",
            "-q:v",
            "4",
        ])
        .arg(out_path)
        .output()
        .await?;
    if !out.status.success() || !out_path.exists() {
        return Err(AppError::msg("生成图片缩略图失败"));
    }
    Ok(())
}

pub async fn capture_frame(
    paths: &AppPaths,
    video_path: &Path,
    time_sec: f64,
    out_png: &Path,
) -> AppResult<()> {
    if let Some(parent) = out_png.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let ts = format!("{:.3}", time_sec.max(0.0));
    let out = silent_cmd(&paths.ffmpeg_bin)
        .args(["-y", "-ss", &ts, "-i"])
        .arg(video_path)
        .args(["-frames:v", "1"])
        .arg(out_png)
        .output()
        .await?;
    if !out.status.success() || !out_png.exists() {
        return Err(AppError::msg(format!(
            "截取视频帧失败: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(())
}

pub async fn extract_audio(paths: &AppPaths, video_path: &Path, out_wav: &Path) -> AppResult<()> {
    if let Some(parent) = out_wav.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let out = silent_cmd(&paths.ffmpeg_bin)
        .args(["-y", "-i"])
        .arg(video_path)
        .args(["-vn", "-acodec", "pcm_s16le", "-ar", "44100", "-ac", "2"])
        .arg(out_wav)
        .output()
        .await?;
    if !out.status.success() || !out_wav.exists() {
        return Err(AppError::msg("提取音频失败：源视频可能不包含音轨"));
    }
    Ok(())
}

pub async fn slice_video(
    paths: &AppPaths,
    video_path: &Path,
    start_sec: f64,
    end_sec: f64,
    out_mp4: &Path,
) -> AppResult<()> {
    if let Some(parent) = out_mp4.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let start = start_sec.max(0.0);
    let dur = (end_sec - start).max(0.2);
    let out = silent_cmd(&paths.ffmpeg_bin)
        .args([
            "-y",
            "-ss",
            &format!("{start:.3}"),
            "-i",
        ])
        .arg(video_path)
        .args([
            "-t",
            &format!("{dur:.3}"),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "16",
            "-preset",
            "fast",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
        ])
        .arg(out_mp4)
        .output()
        .await?;
    if !out.status.success() || !out_mp4.exists() {
        return Err(AppError::msg(format!(
            "视频切片失败: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(())
}

pub async fn detect_scenes(
    paths: &AppPaths,
    video_path: &Path,
    threshold: f64,
    min_scene_sec: f64,
) -> AppResult<DetectShotsResponse> {
    let info = probe_video(paths, video_path).await?;
    let thr = threshold.clamp(0.1, 0.9);
    let min_sec = min_scene_sec.clamp(0.4, 30.0);
    let filter = format!("select='gt(scene,{thr:.3})',showinfo");

    let out = silent_cmd(&paths.ffmpeg_bin)
        .args(["-i"])
        .arg(video_path)
        .args(["-vf", &filter, "-f", "null", "-"])
        .output()
        .await?;

    if !out.status.success() {
        return Err(AppError::msg(format!(
            "场景切镜检测失败: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }

    let stderr = String::from_utf8_lossy(&out.stderr);
    let re = Regex::new(r"pts_time:([0-9]+(?:\.[0-9]+)?)").unwrap();
    let mut cuts: Vec<f64> = Vec::new();
    let mut last_cut = 0.0f64;

    for cap in re.captures_iter(&stderr) {
        if let Ok(t) = cap[1].parse::<f64>() {
            if t - last_cut >= min_sec && info.duration_sec - t >= min_sec * 0.6 {
                cuts.push((t * 1000.0).round() / 1000.0);
                last_cut = t;
            }
        }
    }

    let mut bounds = vec![0.0];
    bounds.extend(cuts.iter().copied());
    bounds.push(info.duration_sec.max(0.5));

    let fps = info.fps.max(1.0);
    let mut segments = Vec::new();
    for (idx, w) in bounds.windows(2).enumerate() {
        let s = w[0];
        let e = w[1];
        if e - s < 0.1 {
            continue;
        }
        segments.push(DetectedShotSegment {
            index: idx,
            start_sec: (s * 1000.0).round() / 1000.0,
            end_sec: (e * 1000.0).round() / 1000.0,
            duration_sec: ((e - s) * 1000.0).round() / 1000.0,
            start_frame: (s * fps).round() as u32,
            end_frame: (e * fps).round() as u32,
        });
    }

    Ok(DetectShotsResponse {
        engine: "ffmpeg".to_string(),
        total_duration_sec: info.duration_sec,
        total_frames: info.frame_count,
        fps: info.fps,
        cut_times_sec: cuts,
        segments,
    })
}

/// 提取音频归一化波形包络（仅用于时间轴可视化，纯数字数组，无 base64）
pub async fn extract_audio_peaks(
    paths: &AppPaths,
    audio_path: &Path,
    buckets: usize,
) -> AppResult<Vec<f32>> {
    if !paths.ffmpeg_bin.exists() {
        return Ok(Vec::new());
    }
    let out = silent_cmd(&paths.ffmpeg_bin)
        .args(["-v", "error", "-i"])
        .arg(audio_path)
        .args(["-vn", "-ac", "1", "-ar", "2000", "-f", "f32le", "-"])
        .output()
        .await?;

    if !out.status.success() || out.stdout.len() < 4 {
        return Ok(Vec::new());
    }

    let sample_count = out.stdout.len() / 4;
    let target_buckets = buckets.clamp(32, 480).min(sample_count.max(1));
    let mut peak_buf = vec![0.0f32; target_buckets];
    let mut sq_sum = vec![0.0f64; target_buckets];
    let mut counts = vec![0u32; target_buckets];

    for i in 0..sample_count {
        let base = i * 4;
        let sample = f32::from_le_bytes([
            out.stdout[base],
            out.stdout[base + 1],
            out.stdout[base + 2],
            out.stdout[base + 3],
        ]);
        if !sample.is_finite() {
            continue;
        }
        let b = (i * target_buckets) / sample_count;
        let mag = sample.abs();
        if mag > peak_buf[b] {
            peak_buf[b] = mag;
        }
        sq_sum[b] += (mag as f64) * (mag as f64);
        counts[b] += 1;
    }

    let mut blended = vec![0.0f32; target_buckets];
    for b in 0..target_buckets {
        let rms = if counts[b] > 0 {
            (sq_sum[b] / counts[b] as f64).sqrt() as f32
        } else {
            0.0
        };
        blended[b] = peak_buf[b] * 0.62 + rms * 0.38;
    }

    let max_peak = blended.iter().copied().fold(0.0f32, f32::max).max(0.02);
    let normalized = blended
        .into_iter()
        .map(|v| {
            let norm = (v / max_peak).clamp(0.0, 1.0).powf(0.82).clamp(0.04, 1.0);
            (norm * 1000.0).round() / 1000.0
        })
        .collect();
    Ok(normalized)
}

#[derive(Debug, Clone)]
pub struct VideoExportClip {
    pub path: PathBuf,
    pub trim_start_sec: f64,
    pub trim_end_sec: f64,
}

#[derive(Debug, Clone)]
pub struct AudioMixClip {
    pub path: PathBuf,
    pub start_sec: f64,
    pub trim_start_sec: f64,
    pub duration_sec: f64,
    pub volume: f64,
    pub fade_in_sec: f64,
    pub fade_out_sec: f64,
}

/// 构造多轨音画合并的 FFmpeg filter_complex（纯函数，支持视频片段无损首尾裁剪与多轨音频混音）
#[allow(clippy::too_many_arguments)]
pub fn build_export_filter_complex(
    video_infos: &[ProbedVideoInfo],
    video_trims: &[(f64, f64)],
    target_w: u32,
    target_h: u32,
    fps: u32,
    mute_audio: bool,
    video_track_muted: bool,
    video_track_volume: f64,
    audio_clips: &[AudioMixClip],
) -> String {
    let w = (target_w.max(256) / 2) * 2;
    let h = (target_h.max(256) / 2) * 2;
    let rate = fps.clamp(12, 60);
    let v_vol = video_track_volume.clamp(0.0, 2.0);
    let has_extra_audio = !mute_audio && !audio_clips.is_empty();

    let mut filters = Vec::new();
    let mut concat_inputs = String::new();

    for (i, info) in video_infos.iter().enumerate() {
        let raw_dur = info.duration_sec.max(0.2);
        let (raw_t_start, raw_t_end) = video_trims.get(i).copied().unwrap_or((0.0, 0.0));
        let trim_start = raw_t_start.clamp(0.0, (raw_dur - 0.1).max(0.0));
        let trim_end = raw_t_end.clamp(0.0, (raw_dur - trim_start - 0.1).max(0.0));
        let eff_dur = (raw_dur - trim_start - trim_end).max(0.1);
        let has_trim = trim_start > 0.005 || trim_end > 0.005;

        if has_trim {
            filters.push(format!(
                "[{i}:v]trim=start={trim_start:.3}:duration={eff_dur:.3},setpts=PTS-STARTPTS,scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black,fps={rate},format=yuv420p,setsar=1[v{i}]"
            ));
        } else {
            filters.push(format!(
                "[{i}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black,fps={rate},format=yuv420p,setsar=1[v{i}]"
            ));
        }
        if mute_audio {
            concat_inputs.push_str(&format!("[v{i}]"));
        } else {
            if info.has_audio && !video_track_muted && v_vol > 0.001 {
                let mut achain = if has_trim {
                    format!(
                        "[{i}:a]atrim=start={trim_start:.3}:duration={eff_dur:.3},asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo"
                    )
                } else {
                    format!(
                        "[{i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo"
                    )
                };
                if (v_vol - 1.0).abs() > 0.005 {
                    achain.push_str(&format!(",volume={v_vol:.3}"));
                }
                achain.push_str(&format!("[a{i}]"));
                filters.push(achain);
            } else {
                filters.push(format!(
                    "anullsrc=channel_layout=stereo:sample_rate=44100:duration={eff_dur:.3}[a{i}]"
                ));
            }
            concat_inputs.push_str(&format!("[v{i}][a{i}]"));
        }
    }

    if mute_audio {
        filters.push(format!(
            "{concat_inputs}concat=n={}:v=1:a=0[vout]",
            video_infos.len()
        ));
    } else if !has_extra_audio {
        filters.push(format!(
            "{concat_inputs}concat=n={}:v=1:a=1[vout][aout]",
            video_infos.len()
        ));
    } else {
        filters.push(format!(
            "{concat_inputs}concat=n={}:v=1:a=1[vout][vaudio]",
            video_infos.len()
        ));

        let mut mix_labels = String::from("[vaudio]");
        let base_idx = video_infos.len();

        for (j, ac) in audio_clips.iter().enumerate() {
            let in_idx = base_idx + j;
            let trim_start = ac.trim_start_sec.max(0.0);
            let dur = ac.duration_sec.max(0.05);
            let vol = ac.volume.clamp(0.0, 2.0);
            let fade_in = ac.fade_in_sec.clamp(0.0, dur);
            let fade_out = ac.fade_out_sec.clamp(0.0, (dur - fade_in).max(0.0));
            let delay_ms = (ac.start_sec.max(0.0) * 1000.0).round() as u64;

            let mut chain = format!(
                "[{in_idx}:a]atrim=start={trim_start:.3}:duration={dur:.3},asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo"
            );
            if (vol - 1.0).abs() > 0.005 {
                chain.push_str(&format!(",volume={vol:.3}"));
            }
            if fade_in > 0.01 {
                chain.push_str(&format!(",afade=t=in:st=0:d={fade_in:.3}"));
            }
            if fade_out > 0.01 {
                let fade_out_start = (dur - fade_out).max(0.0);
                chain.push_str(&format!(
                    ",afade=t=out:st={fade_out_start:.3}:d={fade_out:.3}"
                ));
            }
            if delay_ms > 0 {
                chain.push_str(&format!(",adelay={delay_ms}:all=1"));
            }
            chain.push_str(&format!("[ex{j}]"));
            filters.push(chain);
            mix_labels.push_str(&format!("[ex{j}]"));
        }

        let total_inputs = 1 + audio_clips.len();
        filters.push(format!(
            "{mix_labels}amix=inputs={total_inputs}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.98[aout]"
        ));
    }

    filters.join(";")
}

/// 将多段分镜视频（支持无损首尾裁剪）与独立音频轨（音效 / 旁白 / 背景音乐）混音合并为最终成片 MP4
#[allow(clippy::too_many_arguments)]
pub async fn export_movie(
    paths: &AppPaths,
    clips: &[VideoExportClip],
    target_w: u32,
    target_h: u32,
    fps: u32,
    mute_audio: bool,
    video_track_muted: bool,
    video_track_volume: f64,
    audio_clips: &[AudioMixClip],
    out_mp4: &Path,
) -> AppResult<()> {
    if clips.is_empty() {
        return Err(AppError::msg("没有可导出的已渲染分镜"));
    }
    if let Some(parent) = out_mp4.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }

    let mut infos = Vec::with_capacity(clips.len());
    let mut trims = Vec::with_capacity(clips.len());
    for c in clips {
        infos.push(probe_video(paths, &c.path).await?);
        trims.push((c.trim_start_sec, c.trim_end_sec));
    }

    let mut cmd = silent_cmd(&paths.ffmpeg_bin);
    cmd.arg("-y");
    for c in clips {
        cmd.arg("-i").arg(&c.path);
    }
    if !mute_audio {
        for ac in audio_clips {
            cmd.arg("-i").arg(&ac.path);
        }
    }

    let filter_complex = build_export_filter_complex(
        &infos,
        &trims,
        target_w,
        target_h,
        fps,
        mute_audio,
        video_track_muted,
        video_track_volume,
        audio_clips,
    );

    cmd.args(["-filter_complex", &filter_complex, "-map", "[vout]"]);
    if !mute_audio {
        cmd.args(["-map", "[aout]"]);
    }
    cmd.args([
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "16",
        "-preset",
        "medium",
    ]);
    if !mute_audio {
        cmd.args(["-c:a", "aac", "-b:a", "192k"]);
    }
    let out = cmd
        .args(["-movflags", "+faststart"])
        .arg(out_mp4)
        .output()
        .await?;

    if !out.status.success() || !out_mp4.exists() {
        return Err(AppError::msg(format!(
            "合并导出成片失败: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(())
}

/// 将超清放大后的无损视频流与原混音成片的立体声音轨零损耗快速合流（-c copy）
pub async fn mux_video_with_audio_from(
    paths: &AppPaths,
    video_src: &Path,
    audio_src: &Path,
    out_mp4: &Path,
) -> AppResult<()> {
    if let Some(parent) = out_mp4.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let out = silent_cmd(&paths.ffmpeg_bin)
        .args(["-y", "-v", "error", "-i"])
        .arg(video_src)
        .arg("-i")
        .arg(audio_src)
        .args([
            "-map",
            "0:v:0",
            "-map",
            "1:a:0?",
            "-c:v",
            "copy",
            "-c:a",
            "copy",
            "-shortest",
            "-movflags",
            "+faststart",
        ])
        .arg(out_mp4)
        .output()
        .await?;

    if !out.status.success() || !out_mp4.exists() {
        return Err(AppError::msg(format!(
            "超清音画合流失败: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_video_info(dur: f64, has_audio: bool) -> ProbedVideoInfo {
        ProbedVideoInfo {
            width: 864,
            height: 480,
            fps: 24.0,
            duration_sec: dur,
            frame_count: (dur * 24.0) as u32,
            has_audio,
            size: 1024,
        }
    }

    #[test]
    fn test_export_filter_multitrack_mix() {
        let vids = vec![sample_video_info(5.0, true), sample_video_info(4.0, false)];
        let extra = vec![
            AudioMixClip {
                path: PathBuf::from("sfx.wav"),
                start_sec: 1.5,
                trim_start_sec: 0.2,
                duration_sec: 2.0,
                volume: 0.85,
                fade_in_sec: 0.1,
                fade_out_sec: 0.3,
            },
            AudioMixClip {
                path: PathBuf::from("bgm.mp3"),
                start_sec: 0.0,
                trim_start_sec: 0.0,
                duration_sec: 9.0,
                volume: 0.4,
                fade_in_sec: 0.5,
                fade_out_sec: 1.0,
            },
        ];

        let fc = build_export_filter_complex(&vids, &[], 1280, 720, 24, false, false, 1.0, &extra);
        assert!(fc.contains("concat=n=2:v=1:a=1[vout][vaudio]"));
        assert!(fc.contains("[2:a]atrim=start=0.200:duration=2.000"));
        assert!(fc.contains("adelay=1500:all=1[ex0]"));
        assert!(fc.contains("afade=t=in:st=0:d=0.500,afade=t=out:st=8.000:d=1.000[ex1]"));
        assert!(fc.contains("[vaudio][ex0][ex1]amix=inputs=3:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.98[aout]"));
    }

    #[test]
    fn test_export_filter_trimmed_video_clips() {
        let vids = vec![sample_video_info(5.0, true), sample_video_info(6.0, false)];
        let trims = vec![(0.8, 1.2), (1.5, 0.5)];
        let fc = build_export_filter_complex(&vids, &trims, 1280, 720, 24, false, false, 1.0, &[]);
        assert!(fc.contains("[0:v]trim=start=0.800:duration=3.000,setpts=PTS-STARTPTS,scale=1280:720"));
        assert!(fc.contains("[0:a]atrim=start=0.800:duration=3.000,asetpts=PTS-STARTPTS,aresample=44100"));
        assert!(fc.contains("[1:v]trim=start=1.500:duration=4.000,setpts=PTS-STARTPTS,scale=1280:720"));
        assert!(fc.contains("anullsrc=channel_layout=stereo:sample_rate=44100:duration=4.000[a1]"));
    }

    #[test]
    fn test_export_filter_muted_video_with_voiceover() {
        let vids = vec![sample_video_info(6.0, true)];
        let extra = vec![AudioMixClip {
            path: PathBuf::from("voice.wav"),
            start_sec: 0.5,
            trim_start_sec: 0.0,
            duration_sec: 5.0,
            volume: 1.2,
            fade_in_sec: 0.0,
            fade_out_sec: 0.0,
        }];
        let fc = build_export_filter_complex(&vids, &[], 1920, 1080, 24, false, true, 1.0, &extra);
        assert!(fc.contains("anullsrc=channel_layout=stereo:sample_rate=44100:duration=6.000[a0]"));
        assert!(fc.contains("[1:a]atrim=start=0.000:duration=5.000"));
        assert!(fc.contains("volume=1.200,adelay=500:all=1[ex0]"));
    }
}
