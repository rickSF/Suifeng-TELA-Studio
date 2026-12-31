// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! GPU 推理并发控制器与统一进度推送器
//!
//! - `RenderController` / `RenderRunGuard`：串行独占 GPU，防止桌面端、WebUI 与 MCP 并发冲突
//! - `JobProgressEvent` / `ProgressReporter`：统一推送 `tela://job-progress`，消除 30+ 处重复结构体样板

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, OwnedMutexGuard};

use crate::events::AppEventSink;

/// GPU 推理互斥守卫：确保 WebUI、桌面端与 MCP 的所有渲染/超分/生图/RefMod 串行独占 GPU，
/// 防止并发任务互相覆盖 active_job_id 或在 CLI 回落时误杀正在执行的 tela serve 作业。
pub struct RenderRunGuard {
    _permit: OwnedMutexGuard<()>,
    busy: Arc<AtomicBool>,
    current_label: Arc<std::sync::Mutex<Option<String>>>,
}

impl Drop for RenderRunGuard {
    fn drop(&mut self) {
        self.busy.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = self.current_label.lock() {
            *guard = None;
        }
    }
}

pub struct RenderController {
    gpu_lock: Arc<Mutex<()>>,
    cancelled: AtomicBool,
    active_job_id: Mutex<Option<String>>,
    busy: Arc<AtomicBool>,
    current_label: Arc<std::sync::Mutex<Option<String>>>,
}

impl RenderController {
    pub fn new() -> Self {
        Self {
            gpu_lock: Arc::new(Mutex::new(())),
            cancelled: AtomicBool::new(false),
            active_job_id: Mutex::new(None),
            busy: Arc::new(AtomicBool::new(false)),
            current_label: Arc::new(std::sync::Mutex::new(None)),
        }
    }

    /// 排队获取 GPU 独占锁，拿锁后才重置取消标志与活动任务 ID，避免干扰前一个运行中的任务。
    pub async fn acquire_gpu(&self, label: impl Into<String>) -> RenderRunGuard {
        let permit = self.gpu_lock.clone().lock_owned().await;
        crate::commands::release_before_gpu_work().await;
        self.cancelled.store(false, Ordering::SeqCst);
        *self.active_job_id.lock().await = None;
        self.busy.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.current_label.lock() {
            *guard = Some(label.into());
        }
        RenderRunGuard {
            _permit: permit,
            busy: self.busy.clone(),
            current_label: self.current_label.clone(),
        }
    }

    pub(crate) async fn acquire_prompt(&self) -> OwnedMutexGuard<()> {
        let permit = self.gpu_lock.clone().lock_owned().await;
        // A previous cancelled render must not cancel this prompt's image decoder.
        self.cancelled.store(false, Ordering::SeqCst);
        permit
    }

    pub fn is_busy(&self) -> bool {
        self.busy.load(Ordering::SeqCst)
    }

    pub async fn current_label(&self) -> Option<String> {
        self.current_label.lock().ok().and_then(|g| g.clone())
    }

    pub async fn set_active_job(&self, job_id: Option<String>) {
        *self.active_job_id.lock().await = job_id;
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub async fn cancel(&self) -> Option<String> {
        self.cancelled.store(true, Ordering::SeqCst);
        self.active_job_id.lock().await.clone()
    }
}

impl Default for RenderController {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobProgressEvent {
    pub job_id: String,
    pub project_id: String,
    pub shot_id: String,
    pub shot_title: String,
    /// "queued" | "in_progress" | "saving" | "completed" | "failed" | "cancelled"
    pub status: String,
    pub progress: u32,
    pub phase_label: String,
    pub elapsed_s: f64,
    pub preview_url: Option<String>,
    pub preview_seq: u64,
    pub error: Option<String>,
}

/// 绑定单次任务上下文的进度事件发射器，显著消除重复构造 `JobProgressEvent`。
#[derive(Clone)]
pub struct ProgressReporter<'a> {
    app: Option<&'a AppEventSink>,
    pub job_id: String,
    pub project_id: String,
    pub shot_id: String,
    pub shot_title: String,
}

impl<'a> ProgressReporter<'a> {
    pub fn new(
        app: Option<&'a AppEventSink>,
        job_id: impl Into<String>,
        project_id: impl Into<String>,
        shot_id: impl Into<String>,
        shot_title: impl Into<String>,
    ) -> Self {
        Self {
            app,
            job_id: job_id.into(),
            project_id: project_id.into(),
            shot_id: shot_id.into(),
            shot_title: shot_title.into(),
        }
    }

    pub fn quick(
        app: Option<&'a AppEventSink>,
        job_id: impl Into<String>,
        shot_title: impl Into<String>,
    ) -> Self {
        Self::new(app, job_id, "quick_lab", "quick_lab", shot_title)
    }

    pub fn with_job_id(&mut self, job_id: impl Into<String>) {
        self.job_id = job_id.into();
    }

    #[allow(clippy::too_many_arguments)]
    pub fn emit_full(
        &self,
        status: &str,
        progress: u32,
        phase_label: impl Into<String>,
        elapsed_s: f64,
        preview_url: Option<String>,
        preview_seq: u64,
        error: Option<String>,
    ) {
        if let Some(sink) = self.app {
            sink.emit(
                "tela://job-progress",
                JobProgressEvent {
                    job_id: self.job_id.clone(),
                    project_id: self.project_id.clone(),
                    shot_id: self.shot_id.clone(),
                    shot_title: self.shot_title.clone(),
                    status: status.to_string(),
                    progress,
                    phase_label: phase_label.into(),
                    elapsed_s,
                    preview_url,
                    preview_seq,
                    error,
                },
            );
        }
    }

    pub fn emit(&self, status: &str, progress: u32, phase_label: impl Into<String>, elapsed_s: f64) {
        self.emit_full(status, progress, phase_label, elapsed_s, None, 0, None);
    }

    pub fn completed(&self, phase_label: impl Into<String>, elapsed_s: f64, preview_seq: u64) {
        self.emit_full("completed", 100, phase_label, elapsed_s, None, preview_seq, None);
    }

    pub fn failed(
        &self,
        phase_label: impl Into<String>,
        progress: u32,
        elapsed_s: f64,
        preview_seq: u64,
        error: impl Into<String>,
    ) {
        self.emit_full(
            "failed",
            progress,
            phase_label,
            elapsed_s,
            None,
            preview_seq,
            Some(error.into()),
        );
    }

    pub fn cancelled(&self, elapsed_s: f64, preview_seq: u64) {
        self.emit_full(
            "cancelled",
            0,
            "已停止生成",
            elapsed_s,
            None,
            preview_seq,
            None,
        );
    }

    pub fn terminal_err(
        &self,
        err_msg: &str,
        fail_label: &str,
        elapsed_s: f64,
        preview_seq: u64,
    ) {
        if err_msg.contains("已取消") {
            self.cancelled(elapsed_s, preview_seq);
        } else {
            self.failed(fail_label, 0, elapsed_s, preview_seq, err_msg.to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::time::Duration;

    #[tokio::test]
    async fn test_render_controller_serializes_concurrent_gpu_runs() {
        let ctrl = Arc::new(RenderController::new());
        let active = Arc::new(AtomicUsize::new(0));
        let max_concurrent = Arc::new(AtomicUsize::new(0));

        let c1 = ctrl.clone();
        let a1 = active.clone();
        let m1 = max_concurrent.clone();
        let t1 = tokio::spawn(async move {
            let _g = c1.acquire_gpu("job-1").await;
            assert!(c1.is_busy());
            assert_eq!(c1.current_label().await.as_deref(), Some("job-1"));
            let cur = a1.fetch_add(1, Ordering::SeqCst) + 1;
            m1.fetch_max(cur, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(60)).await;
            a1.fetch_sub(1, Ordering::SeqCst);
        });

        let c2 = ctrl.clone();
        let a2 = active.clone();
        let m2 = max_concurrent.clone();
        let t2 = tokio::spawn(async move {
            let _g = c2.acquire_gpu("job-2").await;
            let cur = a2.fetch_add(1, Ordering::SeqCst) + 1;
            m2.fetch_max(cur, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(60)).await;
            a2.fetch_sub(1, Ordering::SeqCst);
        });

        t1.await.unwrap();
        t2.await.unwrap();
        assert_eq!(max_concurrent.load(Ordering::SeqCst), 1);
        assert!(!ctrl.is_busy());
        assert_eq!(ctrl.current_label().await, None);
    }
}
