//! 导演项目整片混音导出服务（支持视频无损首尾裁剪、多轨混音与 AI 超清放大后导出，桌面端/WebUI 与 MCP 共用单一实现）

use std::path::PathBuf;
use std::time::Instant;

use serde_json::json;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::events::AppEventSink;
use crate::history::{self, GenerationRecord};
use crate::media::ffmpeg::{self, AudioMixClip, VideoExportClip};
use crate::media::server::LocalMediaServer;
use crate::paths::{AppConfig, AppPaths};
use crate::project::store;
use crate::tela::client::RenderController;
use crate::tela::compiler::compute_canvas_dimensions;
use crate::tela::doctor::{scan_model_inventory, validate_upscaler_ready};
use crate::tela::supervisor::TelaSupervisor;
use crate::tela::video_exec::execute_video_job;

pub struct ExportUpscaleEnv<'a> {
    pub media_server: &'a LocalMediaServer,
    pub supervisor: &'a TelaSupervisor,
    pub controller: &'a RenderController,
    pub cfg: &'a AppConfig,
}

pub struct ExportMovieResult {
    pub output_path: String,
    pub rel_path: Option<String>,
    pub width: u32,
    pub height: u32,
    pub clip_count: usize,
    pub mixed_audio_clip_count: usize,
    pub upscaler: Option<String>,
}

/// 将导演项目所有已渲染分镜的当前激活 Take（按无损首尾裁剪）与多轨音频合成为最终 MP4；
/// 可选在合片后调用指定 AI 超清放大算法（RelayVSR 2x/4x、SeedVR2 3B/7B）并将原混音音轨无损合流回成片。
#[allow(clippy::too_many_arguments)]
pub async fn export_project_movie(
    app: Option<&AppEventSink>,
    paths: &AppPaths,
    upscale_env: Option<ExportUpscaleEnv<'_>>,
    project_id: &str,
    out_path: Option<String>,
    scale_mode: Option<String>,
    upscaler: Option<String>,
    mute_audio: bool,
    history_source: &str,
) -> AppResult<ExportMovieResult> {
    let submitted_at = store::now_ms();
    let started = Instant::now();
    let project = store::get_project(paths, project_id)?;

    let mut video_clips: Vec<VideoExportClip> = Vec::new();
    let mut max_native_w: u32 = 0;
    let mut max_native_h: u32 = 0;

    for s in &project.shots {
        let active = s
            .active_take_id
            .as_deref()
            .and_then(|aid| s.takes.iter().find(|t| t.id == aid))
            .or_else(|| s.takes.first());
        if let Some(take) = active {
            if let Ok(abs) = paths.resolve_safe_rel_path(&take.rel_path) {
                if abs.is_file() {
                    if let (Some(tw), Some(th)) = (take.width, take.height) {
                        if (tw as u64) * (th as u64)
                            > (max_native_w as u64) * (max_native_h as u64)
                        {
                            max_native_w = tw;
                            max_native_h = th;
                        }
                    }
                    video_clips.push(VideoExportClip {
                        path: abs,
                        trim_start_sec: s.trim_start_sec.max(0.0),
                        trim_end_sec: s.trim_end_sec.max(0.0),
                    });
                }
            }
        }
    }
    if video_clips.is_empty() {
        return Err(AppError::msg("当前项目还没有已渲染的分镜成片"));
    }

    let (base_w, base_h) = compute_canvas_dimensions(
        &project.canvas.aspect_ratio,
        project.canvas.megapixels,
        project.canvas.custom_width,
        project.canvas.custom_height,
    );

    let effective_scale_mode = scale_mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("native")
        .to_string();

    let requested_upscaler = upscaler
        .as_deref()
        .map(str::trim)
        .filter(|s| {
            !s.is_empty()
                && !s.eq_ignore_ascii_case("none")
                && !s.eq_ignore_ascii_case("ffmpeg")
        })
        .map(str::to_string);

    let native_dims = if max_native_w >= 256 && max_native_h >= 256 {
        (max_native_w, max_native_h)
    } else {
        (base_w, base_h)
    };

    // 若指定了 AI 放大算法，先以原生分辨率高质量拼合，再交给 TELA 超清模型放大；
    // 否则按所选档位用 FFmpeg 封装输出。
    let (stitch_w, stitch_h) = if requested_upscaler.is_some() {
        native_dims
    } else {
        compute_export_dimensions(native_dims, (base_w, base_h), &effective_scale_mode)
    };

    let target = match out_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !s.starts_with("__web_auto__"))
    {
        Some(p) => {
            if p.starts_with('-') {
                return Err(AppError::msg("导出路径不能以 '-' 开头"));
            }
            PathBuf::from(p)
        }
        None => {
            let safe_title: String = project
                .title
                .chars()
                .map(|c| {
                    if c.is_alphanumeric() || c == '_' || c == '-' {
                        c
                    } else {
                        '_'
                    }
                })
                .take(30)
                .collect();
            let ts = chrono::Local::now().format("%Y%m%d_%H%M%S");
            paths.outputs_dir.join(format!(
                "{}_{}.mp4",
                if safe_title.is_empty() {
                    "movie"
                } else {
                    &safe_title
                },
                ts
            ))
        }
    };

    let any_solo = project.audio_tracks.iter().any(|t| t.solo);
    let mut extra_audio_clips: Vec<AudioMixClip> = Vec::new();
    if !mute_audio {
        for track in &project.audio_tracks {
            if track.muted || (any_solo && !track.solo) {
                continue;
            }
            let t_vol = track.volume.clamp(0.0, 2.0);
            if t_vol <= 0.001 {
                continue;
            }
            for clip in &track.clips {
                if clip.muted || clip.duration_sec <= 0.05 {
                    continue;
                }
                let eff_vol = (clip.volume * t_vol).clamp(0.0, 2.0);
                if eff_vol <= 0.001 {
                    continue;
                }
                if let Ok(abs) = paths.resolve_safe_rel_path(&clip.rel_path) {
                    if abs.is_file() {
                        extra_audio_clips.push(AudioMixClip {
                            path: abs,
                            start_sec: clip.start_sec.max(0.0),
                            trim_start_sec: clip.trim_start_sec.max(0.0),
                            duration_sec: clip.duration_sec.max(0.05),
                            volume: eff_vol,
                            fade_in_sec: clip.fade_in_sec.max(0.0),
                            fade_out_sec: clip.fade_out_sec.max(0.0),
                        });
                    }
                }
            }
        }
    }

    let mut applied_upscaler: Option<String> = None;

    if let Some(up_req) = requested_upscaler {
        let env = upscale_env
            .ok_or_else(|| AppError::msg("当前导出上下文未挂载推理引擎，无法执行 AI 超清放大"))?;
        let sink = app.ok_or_else(|| AppError::msg("事件通道未就绪，无法执行 AI 超清放大"))?;
        let inv = scan_model_inventory(paths, env.cfg);
        let up_name = validate_upscaler_ready(&inv, &up_req)?;

        let run_tag = &Uuid::new_v4().simple().to_string()[..10];
        let tmp_base = paths.cache_dir.join(format!("export_base_{run_tag}.mp4"));
        let tmp_up = paths.cache_dir.join(format!("export_up_{run_tag}.mp4"));

        let res: AppResult<()> = async {
            ffmpeg::export_movie(
                paths,
                &video_clips,
                stitch_w,
                stitch_h,
                project.canvas.fps,
                mute_audio,
                project.video_track_muted,
                project.video_track_volume,
                &extra_audio_clips,
                &tmp_base,
            )
            .await?;

            let body = json!({
                "videos": [tmp_base.to_string_lossy().to_string()],
                "options": [format!("upscaler={up_name}")],
                "pix_fmt": "yuv420p"
            });

            let _gpu_guard = env
                .controller
                .acquire_gpu(format!("成片超清导出 ({up_name}) · {}", project.title))
                .await;
            execute_video_job(
                sink,
                paths,
                env.media_server,
                env.supervisor,
                env.controller,
                env.cfg,
                project_id,
                "__export__",
                &format!("成片超清导出 · {up_name}"),
                &body,
                &tmp_up,
            )
            .await
            .map_err(|f| f.error)?;

            if mute_audio {
                if let Some(parent) = target.parent() {
                    tokio::fs::create_dir_all(parent).await?;
                }
                if tokio::fs::rename(&tmp_up, &target).await.is_err() {
                    tokio::fs::copy(&tmp_up, &target).await?;
                }
            } else {
                ffmpeg::mux_video_with_audio_from(paths, &tmp_up, &tmp_base, &target).await?;
            }
            Ok(())
        }
        .await;

        let _ = tokio::fs::remove_file(&tmp_base).await;
        let _ = tokio::fs::remove_file(&tmp_up).await;
        res?;
        applied_upscaler = Some(up_name);
    } else {
        ffmpeg::export_movie(
            paths,
            &video_clips,
            stitch_w,
            stitch_h,
            project.canvas.fps,
            mute_audio,
            project.video_track_muted,
            project.video_track_volume,
            &extra_audio_clips,
            &target,
        )
        .await?;
    }

    let probed = ffmpeg::probe_video(paths, &target).await.ok();
    let final_w = probed.as_ref().map(|p| p.width).unwrap_or(stitch_w);
    let final_h = probed.as_ref().map(|p| p.height).unwrap_or(stitch_h);
    let out_rel = paths.to_rel_path(&target);
    let output_path = target.to_string_lossy().to_string();

    let mut rec = GenerationRecord::new(
        history_source,
        "video",
        "export",
        "succeeded",
        submitted_at,
        started.elapsed().as_millis() as i64,
        format!(
            "{}（{} 个分镜合并成片{}）",
            project.title,
            video_clips.len(),
            applied_upscaler
                .as_deref()
                .map(|u| format!(" · {u}"))
                .unwrap_or_default()
        ),
    );
    rec.project_id = Some(project.id.clone());
    rec.project_title = Some(project.title.clone());
    rec.model = Some(
        applied_upscaler
            .clone()
            .unwrap_or_else(|| "FFmpeg 多轨混音封装".into()),
    );
    rec.preset = Some(effective_scale_mode.clone());
    rec.upscaler = applied_upscaler.clone();
    rec.aspect_ratio = Some(project.canvas.aspect_ratio.clone());
    rec.width = Some(final_w);
    rec.height = Some(final_h);
    rec.media_duration_sec = probed.as_ref().map(|p| p.duration_sec);
    rec.fps = Some(project.canvas.fps);
    rec.audio_mode = Some(if mute_audio { "mute" } else { "mix" }.into());
    rec.output_rel_path = out_rel.clone();
    rec.output_abs_path = Some(output_path.clone());
    rec.file_size_bytes = history::file_size_of_path(&target);
    rec.execution_path = Some(
        if applied_upscaler.is_some() {
            "ffmpeg+upscale"
        } else {
            "ffmpeg"
        }
        .into(),
    );
    rec.extra_params = json!({
        "clipCount": video_clips.len(),
        "mixedAudioClipCount": extra_audio_clips.len(),
        "scaleMode": effective_scale_mode,
        "upscaler": applied_upscaler,
        "muteAudio": mute_audio,
    });
    let _ = history::record_generation(app, paths, rec);

    Ok(ExportMovieResult {
        output_path,
        rel_path: out_rel,
        width: final_w,
        height: final_h,
        clip_count: video_clips.len(),
        mixed_audio_clip_count: extra_audio_clips.len(),
        upscaler: applied_upscaler,
    })
}

/// 根据源原生尺寸、画布基准尺寸和导出缩放档位计算等比偶像素输出分辨率（正确区分横屏与竖屏 4K 上限）
pub fn compute_export_dimensions(
    native_dims: (u32, u32),
    base_dims: (u32, u32),
    scale_mode: &str,
) -> (u32, u32) {
    let (base_w, base_h) = base_dims;
    match scale_mode {
        "canvas" => (base_w, base_h),
        "2x" | "upscale" => {
            let w = native_dims.0.max(2) as f64;
            let h = native_dims.1.max(2) as f64;
            let (max_w, max_h) = if w >= h {
                (3840.0, 2160.0)
            } else {
                (2160.0, 3840.0)
            };
            let factor = 2.0f64.min(max_w / w).min(max_h / h);
            let out_w = ((((w * factor).round() as u32) / 2) * 2).max(256);
            let out_h = ((((h * factor).round() as u32) / 2) * 2).max(256);
            (out_w, out_h)
        }
        "1080p" => {
            let ratio = base_w as f64 / base_h.max(1) as f64;
            if ratio >= 1.0 {
                ((((1080.0 * ratio).round() as u32) / 2) * 2, 1080)
            } else {
                (1080, (((1080.0 / ratio).round() as u32) / 2) * 2)
            }
        }
        _ => native_dims,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_compute_export_dimensions_preserves_portrait_2x_aspect_ratio() {
        // 竖屏 9:16 1080x1920 -> 2x 应保持 9:16 输出 2160x3840，而不是截成 2160x2160
        assert_eq!(
            compute_export_dimensions((1080, 1920), (1080, 1920), "2x"),
            (2160, 3840)
        );
        // 竖屏 720x1280 -> 2x 应输出 1440x2560
        assert_eq!(
            compute_export_dimensions((720, 1280), (720, 1280), "2x"),
            (1440, 2560)
        );
        // 超高竖屏 1440x2560 -> 统一缩放因子 1.5 -> 2160x3840，比例无畸变
        assert_eq!(
            compute_export_dimensions((1440, 2560), (1440, 2560), "2x"),
            (2160, 3840)
        );
        // 横屏 1920x1080 -> 2x -> 3840x2160
        assert_eq!(
            compute_export_dimensions((1920, 1080), (1920, 1080), "2x"),
            (3840, 2160)
        );
        // 正方形 1536x1536 -> 等比缩放至 2160x2160
        assert_eq!(
            compute_export_dimensions((1536, 1536), (1536, 1536), "2x"),
            (2160, 2160)
        );
    }
}
