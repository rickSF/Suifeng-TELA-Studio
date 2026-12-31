//! 统一视频任务执行引擎（导演台分镜渲染 / 分镜超清 / 快捷视频创作 / 快捷视频超清共用）
//!
//! 封装完整的 HTTP `/v1/videos` 提交 → 650ms 轮询 + 实时 TAE 预览 → 取消清理 →
//! ledger-gate / OOM / HTTP-disallowed / 引擎崩溃自动 CLI 回退 → 流式下载 MP4 的状态机。

use std::path::Path;
use std::time::Duration;

use futures_util::StreamExt;
use serde_json::Value;
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::events::AppEventSink;
use crate::media::server::LocalMediaServer;
use crate::paths::{AppConfig, AppPaths};
use crate::tela::cli::{
    extract_tela_error, is_http_option_disallowed, is_ledger_gate_bug, is_vram_oom_error,
    requires_cli_render, run_tela_cli_render, translate_common_error,
};
use crate::tela::controller::{ProgressReporter, RenderController};
use crate::tela::supervisor::{EngineStatus, TelaSupervisor};

const HTTP_CONTROL_TIMEOUT: Duration = Duration::from_secs(15);
const HTTP_CONTENT_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(300);

/// 判定已退出的 `tela serve` 是否因可自动恢复的 OOM 或 shared ledger gate 异常崩溃
/// （同时检查 `last_error` 与最近 20 行 stderr 日志，避免后续通用清理报错覆盖原始根因）
fn should_recover_crashed_server_to_cli(srv_st: &EngineStatus) -> bool {
    if srv_st.running {
        return false;
    }
    if let Some(err) = srv_st.last_error.as_deref() {
        if is_vram_oom_error(err) || is_ledger_gate_bug(err) {
            return true;
        }
    }
    srv_st
        .recent_logs
        .iter()
        .rev()
        .take(20)
        .any(|line| is_vram_oom_error(line) || is_ledger_gate_bug(line))
}

pub struct VideoExecOutcome {
    pub job_id: String,
    pub wall_ms: Option<f64>,
    pub execution_path: &'static str,
    pub last_preview_seq: u64,
}

pub struct VideoExecFailure {
    pub error: AppError,
    pub cancelled: bool,
    pub execution_path: &'static str,
}

fn is_standalone_upscaler_body(body: &Value) -> bool {
    let has_model = body
        .get("model")
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    if has_model {
        return false;
    }
    let has_top_upscaler = body
        .get("upscaler")
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty() && !s.eq_ignore_ascii_case("none") && !s.eq_ignore_ascii_case("off"))
        .unwrap_or(false);
    let has_opt_upscaler = body
        .get("options")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter().filter_map(|x| x.as_str()).any(|s| {
                let low = s.to_ascii_lowercase();
                low.starts_with("upscaler=") && low != "upscaler=none" && low != "upscaler=off"
            })
        })
        .unwrap_or(false);
    has_top_upscaler || has_opt_upscaler
}

#[allow(clippy::too_many_arguments)]
async fn finish_serve_failure(
    reporter: &ProgressReporter<'_>,
    controller: &RenderController,
    preview_file: &Path,
    phase: &str,
    progress: u32,
    elapsed_s: f64,
    last_preview_seq: u64,
    error: AppError,
) -> VideoExecFailure {
    let _ = tokio::fs::remove_file(preview_file).await;
    controller.set_active_job(None).await;
    reporter.failed(phase, progress, elapsed_s, last_preview_seq, error.to_string());
    VideoExecFailure {
        error,
        cancelled: false,
        execution_path: "serve",
    }
}

async fn finish_serve_cancelled(
    reporter: &ProgressReporter<'_>,
    controller: &RenderController,
    preview_file: &Path,
    elapsed_s: f64,
    last_preview_seq: u64,
) -> VideoExecFailure {
    let _ = tokio::fs::remove_file(preview_file).await;
    controller.set_active_job(None).await;
    reporter.cancelled(elapsed_s, last_preview_seq);
    VideoExecFailure {
        error: AppError::msg("已取消当前生成任务"),
        cancelled: true,
        execution_path: "serve",
    }
}

/// 提交并执行单个视频推理/超清作业，将成品 MP4 写入 `out_mp4`。
///
/// 失败或取消时保证推送终止态进度事件并清理临时预览帧、活动任务标记与残留输出文件，
/// 调用方只需在 `Err(f)` 中补写自身上下文对应的历史账本记录。
#[allow(clippy::too_many_arguments)]
pub async fn execute_video_job(
    app: &AppEventSink,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    project_id: &str,
    shot_id: &str,
    shot_title: &str,
    body: &Value,
    out_mp4: &Path,
) -> Result<VideoExecOutcome, VideoExecFailure> {
    let http = supervisor.http();
    let mut use_cli_fallback = requires_cli_render(body);
    let mut job_id = format!("cli_{}", &Uuid::new_v4().simple().to_string()[..10]);
    let mut final_wall_ms: Option<f64> = None;
    let mut port: u16 = 0;
    let mut api_key = String::new();
    let mut reporter = ProgressReporter::new(Some(app), &job_id, project_id, shot_id, shot_title);
    let dummy_preview = paths.live_preview_dir.join(format!("{job_id}.png"));

    let resolved_body = if use_cli_fallback {
        None
    } else {
        match crate::tela::client::http_render_body(paths, cfg, body) {
            Ok(payload) => payload,
            Err(error) => {
                reporter.with_job_id("");
                return Err(finish_serve_failure(
                    &reporter, controller, &dummy_preview, "模型检查失败", 0, 0.0, 0, error,
                ).await);
            }
        }
    };
    use_cli_fallback = resolved_body.is_none();
    if !use_cli_fallback {
        match supervisor.ensure_started_for_video(cfg, body.get("model").and_then(Value::as_str)).await {
            Ok((p, k)) => {
                port = p;
                api_key = k;
            }
            Err(error) => {
                // 仅安装超分权重而未安装主模型时，允许独立超分任务自动走 CLI 直连
                if is_standalone_upscaler_body(body) {
                    use_cli_fallback = true;
                } else {
                    reporter.with_job_id("");
                    return Err(
                        finish_serve_failure(&reporter, controller, &dummy_preview, "引擎启动失败", 0, 0.0, 0, error)
                            .await,
                    );
                }
            }
        }
    }

    if let Some(payload) = resolved_body.filter(|_| !use_cli_fallback) {
        let payload_bytes = match serde_json::to_vec(&payload) {
            Ok(b) => b,
            Err(e) => {
                reporter.with_job_id("");
                return Err(
                    finish_serve_failure(&reporter, controller, &dummy_preview, "提交失败", 0, 0.0, 0, AppError::from(e))
                        .await,
                );
            }
        };
        let submit_url = format!("http://127.0.0.1:{port}/v1/videos");

        let resp = match http
            .post(&submit_url)
            .timeout(HTTP_CONTROL_TIMEOUT)
            .header("Authorization", format!("Bearer {api_key}"))
            .header("Content-Type", "application/json")
            .header("Content-Length", payload_bytes.len().to_string())
            .body(payload_bytes)
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                reporter.with_job_id("");
                return Err(
                    finish_serve_failure(
                        &reporter,
                        controller,
                        &dummy_preview,
                        "提交失败",
                        0,
                        0.0,
                        0,
                        AppError::msg(format!("连接本地推理引擎失败: {e}")),
                    )
                    .await,
                );
            }
        };

        let status = resp.status();
        let resp_text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            if is_http_option_disallowed(&resp_text)
                || is_ledger_gate_bug(&resp_text)
                || is_vram_oom_error(&resp_text)
            {
                use_cli_fallback = true;
            } else {
                let friendly = extract_tela_error(&resp_text);
                reporter.with_job_id("");
                return Err(
                    finish_serve_failure(
                        &reporter,
                        controller,
                        &dummy_preview,
                        "提交失败",
                        0,
                        0.0,
                        0,
                        AppError::msg(friendly),
                    )
                    .await,
                );
            }
        } else {
            let created: Value = match serde_json::from_str(&resp_text) {
                Ok(v) => v,
                Err(e) => {
                    reporter.with_job_id("");
                    return Err(
                        finish_serve_failure(&reporter, controller, &dummy_preview, "提交失败", 0, 0.0, 0, AppError::from(e))
                            .await,
                    );
                }
            };
            let Some(created_id) = created.get("id").and_then(|v| v.as_str()) else {
                reporter.with_job_id("");
                return Err(
                    finish_serve_failure(
                        &reporter,
                        controller,
                        &dummy_preview,
                        "提交失败",
                        0,
                        0.0,
                        0,
                        AppError::msg("引擎未返回有效任务 ID"),
                    )
                    .await,
                );
            };
            job_id = created_id.to_string();
            reporter.with_job_id(&job_id);
            controller.set_active_job(Some(job_id.clone())).await;
            reporter.emit("queued", 1, "已进入队列，正在准备权重...", 0.0);
        }
    }

    let preview_file = paths.live_preview_dir.join(format!("{job_id}.png"));
    let mut last_preview_seq: u64 = 0;

    if !use_cli_fallback {
        let status_url = format!("http://127.0.0.1:{port}/v1/videos/{job_id}");
        let preview_endpoint = format!("http://127.0.0.1:{port}/v1/videos/{job_id}/preview");
        let preview_rel = format!("data/live_preview/{job_id}.png");
        let mut last_progress: u32 = 1;
        let mut last_elapsed_s: f64 = 0.0;

        loop {
            tokio::time::sleep(Duration::from_millis(650)).await;
            if controller.is_cancelled() {
                let _ = http
                    .delete(&status_url)
                    .timeout(HTTP_CONTROL_TIMEOUT)
                    .header("Authorization", format!("Bearer {api_key}"))
                    .send()
                    .await;
                return Err(
                    finish_serve_cancelled(&reporter, controller, &preview_file, last_elapsed_s, last_preview_seq)
                        .await,
                );
            }

            let poll = match http
                .get(&status_url)
                .timeout(HTTP_CONTROL_TIMEOUT)
                .header("Authorization", format!("Bearer {api_key}"))
                .send()
                .await
            {
                Ok(p) => p,
                Err(e) => {
                    if controller.is_cancelled() {
                        return Err(
                            finish_serve_cancelled(
                                &reporter,
                                controller,
                                &preview_file,
                                last_elapsed_s,
                                last_preview_seq,
                            )
                            .await,
                        );
                    }
                    // 检查引擎是否因 OOM / ledger gate 崩溃退出，若是则无缝切换 CLI 降档重试
                    let srv_st = supervisor.status().await;
                    let srv_err = srv_st.last_error.as_deref().unwrap_or("");
                    if should_recover_crashed_server_to_cli(&srv_st) {
                        let _ = tokio::fs::remove_file(&preview_file).await;
                        use_cli_fallback = true;
                        final_wall_ms = None;
                        break;
                    }
                    let msg = if !srv_st.running && !srv_err.is_empty() {
                        translate_common_error(srv_err)
                    } else {
                        format!("查询推理引擎状态连接中断: {e}")
                    };
                    return Err(
                        finish_serve_failure(
                            &reporter,
                            controller,
                            &preview_file,
                            "生成中断",
                            last_progress,
                            last_elapsed_s,
                            last_preview_seq,
                            AppError::msg(msg),
                        )
                        .await,
                    );
                }
            };

            if !poll.status().is_success() {
                if controller.is_cancelled() {
                    return Err(
                        finish_serve_cancelled(
                            &reporter,
                            controller,
                            &preview_file,
                            last_elapsed_s,
                            last_preview_seq,
                        )
                        .await,
                    );
                }
                let code = poll.status().as_u16();
                let body_txt = poll.text().await.unwrap_or_default();
                let friendly = if body_txt.trim().is_empty() {
                    format!("查询生成进度失败（HTTP {code}），请检查引擎状态")
                } else {
                    extract_tela_error(&body_txt)
                };
                return Err(
                    finish_serve_failure(
                        &reporter,
                        controller,
                        &preview_file,
                        "生成失败",
                        last_progress,
                        last_elapsed_s,
                        last_preview_seq,
                        AppError::msg(friendly),
                    )
                    .await,
                );
            }

            let info: Value = match poll.json().await {
                Ok(v) => v,
                Err(e) => {
                    return Err(
                        finish_serve_failure(
                            &reporter,
                            controller,
                            &preview_file,
                            "生成失败",
                            last_progress,
                            last_elapsed_s,
                            last_preview_seq,
                            AppError::from(e),
                        )
                        .await,
                    );
                }
            };
            let st = info
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("in_progress");
            let progress = info.get("progress").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let elapsed_s = info.get("elapsed_s").and_then(|v| v.as_f64()).unwrap_or(0.0);
            last_progress = progress;
            last_elapsed_s = elapsed_s;

            let preview_avail = info
                .get("preview_available")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let preview_seq = info.get("preview_seq").and_then(|v| v.as_u64()).unwrap_or(0);

            let mut preview_url: Option<String> = None;
            if preview_avail && preview_seq > last_preview_seq && st == "in_progress" {
                if let Ok(p_resp) = http
                    .get(&preview_endpoint)
                    .timeout(HTTP_CONTROL_TIMEOUT)
                    .header("Authorization", format!("Bearer {api_key}"))
                    .send()
                    .await
                {
                    if p_resp.status().is_success() {
                        if let Ok(bytes) = p_resp.bytes().await {
                            if tokio::fs::write(&preview_file, &bytes).await.is_ok() {
                                last_preview_seq = preview_seq;
                                preview_url = Some(format!(
                                    "{}&seq={}",
                                    media_server.media_url(&preview_rel),
                                    preview_seq
                                ));
                            }
                        }
                    }
                }
            } else if last_preview_seq > 0 && st == "in_progress" {
                preview_url = Some(format!(
                    "{}&seq={}",
                    media_server.media_url(&preview_rel),
                    last_preview_seq
                ));
            }

            if st == "cancelled" || st == "canceled" {
                return Err(
                    finish_serve_cancelled(&reporter, controller, &preview_file, elapsed_s, last_preview_seq)
                        .await,
                );
            }

            if st == "failed" {
                let err_msg = info
                    .pointer("/error/message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("生成失败")
                    .to_string();
                let _ = tokio::fs::remove_file(&preview_file).await;
                let _ = http
                    .delete(&status_url)
                    .timeout(HTTP_CONTROL_TIMEOUT)
                    .header("Authorization", format!("Bearer {api_key}"))
                    .send()
                    .await;

                if controller.is_cancelled() {
                    return Err(
                        finish_serve_cancelled(&reporter, controller, &preview_file, elapsed_s, last_preview_seq)
                            .await,
                    );
                }

                if is_ledger_gate_bug(&err_msg) || is_vram_oom_error(&err_msg) {
                    use_cli_fallback = true;
                    final_wall_ms = None;
                    break;
                }

                let friendly = translate_common_error(&err_msg);
                return Err(
                    finish_serve_failure(
                        &reporter,
                        controller,
                        &preview_file,
                        "生成失败",
                        progress,
                        elapsed_s,
                        last_preview_seq,
                        AppError::msg(friendly),
                    )
                    .await,
                );
            }

            if st == "completed" {
                final_wall_ms = info.pointer("/tela/wall_ms").and_then(|v| v.as_f64());
                break;
            }

            let phase_label = if st == "queued" {
                "队列等待中...".to_string()
            } else if progress < 12 {
                "文本与素材编码中...".to_string()
            } else if progress < 92 {
                format!("视频与原生音频生成中 ({progress}%)")
            } else {
                "正在解码并封装成片...".to_string()
            };

            reporter.emit_full(
                st,
                progress,
                phase_label,
                elapsed_s,
                preview_url,
                last_preview_seq,
                None,
            );
        }
    }

    let _ = tokio::fs::remove_file(&preview_file).await;

    let resolved_wall_ms = if use_cli_fallback {
        controller.set_active_job(None).await;
        match run_tela_cli_render(
            Some(app),
            paths,
            supervisor,
            Some(controller),
            cfg,
            body,
            out_mp4,
            false,
            &job_id,
            project_id,
            shot_id,
            shot_title,
        )
        .await
        {
            Ok(wall_ms) => {
                controller.set_active_job(None).await;
                Some(wall_ms)
            }
            Err(err) => {
                let _ = tokio::fs::remove_file(out_mp4).await;
                controller.set_active_job(None).await;
                let msg = err.to_string();
                let cancelled = msg.contains("已取消");
                reporter.terminal_err(&msg, "生成失败", 0.0, 0);
                return Err(VideoExecFailure {
                    error: err,
                    cancelled,
                    execution_path: "cli_fallback",
                });
            }
        }
    } else {
        reporter.emit_full(
            "saving",
            98,
            "保存成片并生成缩略图...",
            final_wall_ms.unwrap_or(0.0) / 1000.0,
            None,
            last_preview_seq,
            None,
        );

        let content_url = format!("http://127.0.0.1:{port}/v1/videos/{job_id}/content");
        let dl = match http
            .get(&content_url)
            .timeout(HTTP_CONTENT_DOWNLOAD_TIMEOUT)
            .header("Authorization", format!("Bearer {api_key}"))
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                return Err(
                    finish_serve_failure(
                        &reporter,
                        controller,
                        &preview_file,
                        "下载失败",
                        98,
                        final_wall_ms.unwrap_or(0.0) / 1000.0,
                        last_preview_seq,
                        AppError::from(e),
                    )
                    .await,
                );
            }
        };
        if !dl.status().is_success() {
            return Err(
                finish_serve_failure(
                    &reporter,
                    controller,
                    &preview_file,
                    "下载失败",
                    98,
                    final_wall_ms.unwrap_or(0.0) / 1000.0,
                    last_preview_seq,
                    AppError::msg("下载生成视频失败"),
                )
                .await,
            );
        }

        let write_res: AppResult<()> = async {
            let mut file = tokio::fs::File::create(out_mp4).await?;
            let mut stream = dl.bytes_stream();
            while let Some(chunk) = stream.next().await {
                if controller.is_cancelled() {
                    return Err(AppError::msg("已取消当前生成任务"));
                }
                let data = chunk?;
                file.write_all(&data).await?;
            }
            file.flush().await?;
            Ok(())
        }
        .await;
        if let Err(err) = write_res {
            let _ = tokio::fs::remove_file(out_mp4).await;
            let del_url = format!("http://127.0.0.1:{port}/v1/videos/{job_id}");
            let _ = http
                .delete(&del_url)
                .timeout(HTTP_CONTROL_TIMEOUT)
                .header("Authorization", format!("Bearer {api_key}"))
                .send()
                .await;
            if controller.is_cancelled() || err.to_string().contains("已取消") {
                return Err(
                    finish_serve_cancelled(
                        &reporter,
                        controller,
                        &preview_file,
                        final_wall_ms.unwrap_or(0.0) / 1000.0,
                        last_preview_seq,
                    )
                    .await,
                );
            }
            return Err(
                finish_serve_failure(
                    &reporter,
                    controller,
                    &preview_file,
                    "保存失败",
                    98,
                    final_wall_ms.unwrap_or(0.0) / 1000.0,
                    last_preview_seq,
                    err,
                )
                .await,
            );
        }

        let del_url = format!("http://127.0.0.1:{port}/v1/videos/{job_id}");
        let _ = http
            .delete(&del_url)
            .timeout(HTTP_CONTROL_TIMEOUT)
            .header("Authorization", format!("Bearer {api_key}"))
            .send()
            .await;
        controller.set_active_job(None).await;
        final_wall_ms
    };

    Ok(VideoExecOutcome {
        job_id,
        wall_ms: resolved_wall_ms,
        execution_path: if use_cli_fallback {
            "cli_fallback"
        } else {
            "serve"
        },
        last_preview_seq,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_status(running: bool, last_error: Option<&str>, logs: &[&str]) -> EngineStatus {
        EngineStatus {
            running,
            ready: false,
            port: 0,
            vram_loaded: false,
            vram_free_mb: 0,
            vram_used_mb: 0,
            vram_total_mb: 0,
            gpu_util_pct: None,
            gpu_busy: false,
            current_task: None,
            gpu_name: String::new(),
            active_jobs: 0,
            queued_jobs: 0,
            default_model: String::new(),
            last_error: last_error.map(str::to_string),
            recent_logs: logs.iter().map(|s| (*s).to_string()).collect(),
        }
    }

    #[test]
    fn test_should_recover_crashed_server_checks_last_error_and_recent_logs() {
        // 后续通用 error 覆盖 last_error，但 recent_logs 仍保留 OOM / ledger gate 根因
        let st_oom = mock_status(
            false,
            Some("error: worker shutting down"),
            &[
                "cudaErrorMemoryAllocation: lower --vram-budget (e.g. 10gb)",
                "error: worker shutting down",
            ],
        );
        assert!(should_recover_crashed_server_to_cli(&st_oom));

        let st_ledger = mock_status(
            false,
            None,
            &["fatal: cannot upgrade shared ledger gate"],
        );
        assert!(should_recover_crashed_server_to_cli(&st_ledger));

        // 引擎仍在运行或非 OOM/ledger 崩溃不应触发恢复
        let st_running = mock_status(true, Some("out of memory"), &["out of memory"]);
        assert!(!should_recover_crashed_server_to_cli(&st_running));

        let st_other = mock_status(false, Some("error: invalid prompt"), &["error: invalid prompt"]);
        assert!(!should_recover_crashed_server_to_cli(&st_other));
    }
}
