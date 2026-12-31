// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! 模型多线程/断点续传下载器（优先 ModelScope 国内高速直链，支持 HF 镜像回退与 SHA256 校验）

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::fs::{self, OpenOptions};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{Mutex, Notify};

use crate::error::{AppError, AppResult};
use crate::events::AppEventSink;
use crate::models::catalog::{build_model_packs, ModelFileSpec, ModelPackInfo};
use crate::models::storage::find_installed_file;
use crate::paths::{AppConfig, AppPaths};

/// 安全最小有效权重体积阈值（拒绝将几 KB 的 HTML 错误页误认为模型文件）
const MIN_VALID_SAFETENSORS_BYTES: u64 = 1024;
/// 下载前预留的最小磁盘缓冲余量（256 MiB）
const DISK_HEADROOM_BYTES: u64 = 256 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgressEvent {
    pub pack_id: String,
    pub file_id: String,
    pub file_label: String,
    pub file_index: usize,
    pub total_files: usize,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub speed_bps: u64,
    pub status: String, // "downloading" | "verifying" | "completed" | "cancelled" | "failed"
    pub message: String,
}

/// 跨包共享文件独占锁守卫：确保 Drop 时必释放并唤醒等待同一 `dest_rel` 的其他下载任务
struct FileDownloadGuard {
    key: String,
    notify: Arc<Notify>,
    active_files: Arc<std::sync::Mutex<HashMap<String, Arc<Notify>>>>,
}

impl Drop for FileDownloadGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.active_files.lock() {
            guard.remove(&self.key);
        }
        self.notify.notify_waiters();
    }
}

pub struct ModelDownloadManager {
    /// 活动下载任务取消标记：key 为 `pack_id`（整包）或 `{pack_id}::{file_id}`（单文件）
    active_cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// 按归一化 `dest_rel` 去重的文件级互斥表，防止跨包共享文件并发写入同一 `.part`
    active_files: Arc<std::sync::Mutex<HashMap<String, Arc<Notify>>>>,
}

impl Default for ModelDownloadManager {
    fn default() -> Self {
        Self::new()
    }
}

impl ModelDownloadManager {
    pub fn new() -> Self {
        Self {
            active_cancels: Mutex::new(HashMap::new()),
            active_files: Arc::new(std::sync::Mutex::new(HashMap::new())),
        }
    }

    pub async fn cancel(&self, pack_id: &str) {
        let prefix = format!("{pack_id}::");
        let guard = self.active_cancels.lock().await;
        for (k, flag) in guard.iter() {
            if k == pack_id || k.starts_with(&prefix) {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }

    pub async fn download_pack(
        &self,
        app: &AppEventSink,
        paths: &AppPaths,
        cfg: &AppConfig,
        pack_id: &str,
        recommended_pack_id: &str,
    ) -> AppResult<()> {
        self.download_pack_filtered(app, paths, cfg, pack_id, None, recommended_pack_id)
            .await
    }

    pub async fn download_pack_file(
        &self,
        app: &AppEventSink,
        paths: &AppPaths,
        cfg: &AppConfig,
        pack_id: &str,
        file_id: &str,
        recommended_pack_id: &str,
    ) -> AppResult<()> {
        self.download_pack_filtered(app, paths, cfg, pack_id, Some(file_id), recommended_pack_id)
            .await
    }

    async fn acquire_file_lock(
        &self,
        dest_rel: &str,
        cancel_flag: &AtomicBool,
    ) -> Option<FileDownloadGuard> {
        let key = dest_rel.trim().replace('\\', "/").to_ascii_lowercase();
        loop {
            if cancel_flag.load(Ordering::SeqCst) {
                return None;
            }
            let waiter = {
                let mut guard = self
                    .active_files
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if let Some(existing) = guard.get(&key) {
                    Some(existing.clone())
                } else {
                    let notify = Arc::new(Notify::new());
                    guard.insert(key.clone(), notify.clone());
                    return Some(FileDownloadGuard {
                        key,
                        notify,
                        active_files: self.active_files.clone(),
                    });
                }
            };
            if let Some(notify) = waiter {
                tokio::select! {
                    _ = notify.notified() => {}
                    _ = tokio::time::sleep(Duration::from_millis(250)) => {}
                }
            }
        }
    }

    async fn download_pack_filtered(
        &self,
        app: &AppEventSink,
        paths: &AppPaths,
        cfg: &AppConfig,
        pack_id: &str,
        only_file_id: Option<&str>,
        recommended_pack_id: &str,
    ) -> AppResult<()> {
        let packs = build_model_packs(paths, cfg, recommended_pack_id);
        let pack = packs
            .into_iter()
            .find(|p| p.id == pack_id)
            .ok_or_else(|| AppError::msg("未找到指定的模型方案"))?;

        if let Some(fid) = only_file_id {
            if !pack.files.iter().any(|f| f.id == fid) {
                return Err(AppError::msg("未找到指定的模型文件"));
            }
        }

        let job_key = match only_file_id {
            Some(fid) => format!("{pack_id}::{fid}"),
            None => pack_id.to_string(),
        };
        let cancel_flag = Arc::new(AtomicBool::new(false));
        {
            let mut guard = self.active_cancels.lock().await;
            if has_pack_job_conflict(&guard, pack_id, only_file_id) {
                return Err(AppError::msg("该模型方案或文件正在下载中"));
            }
            guard.insert(job_key.clone(), cancel_flag.clone());
        }

        let res = self
            .run_pack_download(app, paths, cfg, &pack, only_file_id, &cancel_flag)
            .await;

        self.active_cancels.lock().await.remove(&job_key);
        res
    }

    async fn run_pack_download(
        &self,
        app: &AppEventSink,
        paths: &AppPaths,
        cfg: &AppConfig,
        pack: &ModelPackInfo,
        only_file_id: Option<&str>,
        cancel_flag: &AtomicBool,
    ) -> AppResult<()> {
        // 允许系统/环境代理（HTTP_PROXY/HTTPS_PROXY），保障 HuggingFace 等外部下载源可用
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .read_timeout(Duration::from_secs(45))
            .user_agent("TELA-Studio/0.1")
            .build()?;

        let pending: Vec<&ModelFileSpec> = pack
            .files
            .iter()
            .filter(|f| f.should_download(only_file_id))
            .collect();
        let total_files = pending.len();
        if total_files == 0 {
            app.emit(
                "tela://download-progress",
                DownloadProgressEvent {
                    pack_id: pack.id.clone(),
                    file_id: only_file_id.unwrap_or("").to_string(),
                    file_label: pack.title.clone(),
                    file_index: 0,
                    total_files: 0,
                    downloaded_bytes: pack.total_bytes,
                    total_bytes: pack.total_bytes,
                    speed_bps: 0,
                    status: "completed".to_string(),
                    message: "模型已全部就绪".to_string(),
                },
            );
            return Ok(());
        }

        // 下载前磁盘剩余空间预检（扣除已有 .part 分片已占空间）
        fs::create_dir_all(&paths.models_dir).await?;
        let mut remaining_needed: u64 = 0;
        for f in &pending {
            let part = paths
                .models_dir
                .join(&f.dest_rel)
                .with_extension("safetensors.part");
            let existing = fs::metadata(&part).await.map(|m| m.len()).unwrap_or(0);
            remaining_needed = remaining_needed.saturating_add(f.bytes.saturating_sub(existing));
        }
        if remaining_needed > 0 {
            if let Some(avail) = available_disk_bytes(&paths.models_dir) {
                let required = remaining_needed.saturating_add(DISK_HEADROOM_BYTES);
                if avail < required {
                    let need_gb = required as f64 / (1024.0 * 1024.0 * 1024.0);
                    let avail_gb = avail as f64 / (1024.0 * 1024.0 * 1024.0);
                    let msg = format!(
                        "磁盘可用空间不足：当前剩余 {avail_gb:.2} GB，下载所需至少 {need_gb:.2} GB，请清理磁盘或更改模型目录后重试"
                    );
                    if let Some(first) = pending.first() {
                        emit_dl(
                            app,
                            &pack.id,
                            first,
                            0,
                            total_files,
                            0,
                            first.bytes,
                            0,
                            "failed",
                            &msg,
                        );
                    }
                    return Err(AppError::msg(msg));
                }
            }
        }

        for (idx, file_spec) in pending.iter().enumerate() {
            if cancel_flag.load(Ordering::SeqCst) {
                emit_dl(
                    app,
                    &pack.id,
                    file_spec,
                    idx,
                    total_files,
                    0,
                    file_spec.bytes,
                    0,
                    "cancelled",
                    "已取消下载",
                );
                return Ok(());
            }

            let Some(_file_guard) = self.acquire_file_lock(&file_spec.dest_rel, cancel_flag).await else {
                emit_dl(
                    app,
                    &pack.id,
                    file_spec,
                    idx,
                    total_files,
                    0,
                    file_spec.bytes,
                    0,
                    "cancelled",
                    "已取消下载",
                );
                return Ok(());
            };

            // 等待同文件锁释放后复查：若另一并行方案已完成安装，直接复用无需重下
            if find_installed_file(paths, cfg, &file_spec.dest_rel).is_some() {
                emit_dl(
                    app,
                    &pack.id,
                    file_spec,
                    idx,
                    total_files,
                    file_spec.bytes,
                    file_spec.bytes,
                    0,
                    "downloading",
                    &format!("{} 已由并行任务就绪", file_spec.label),
                );
                continue;
            }

            let target = paths.models_dir.join(&file_spec.dest_rel);
            let part = target.with_extension("safetensors.part");
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).await?;
            }

            let urls = build_candidate_urls(file_spec, &cfg.download_mirror);
            let mut last_err = String::from("所有下载源均失败");
            let mut succeeded = false;

            'url_loop: for url in &urls {
                for attempt in 0..4 {
                    if cancel_flag.load(Ordering::SeqCst) {
                        emit_dl(
                            app,
                            &pack.id,
                            file_spec,
                            idx,
                            total_files,
                            0,
                            file_spec.bytes,
                            0,
                            "cancelled",
                            "已取消下载",
                        );
                        return Ok(());
                    }
                    match download_with_resume(
                        &client,
                        url,
                        &part,
                        file_spec,
                        &pack.id,
                        idx,
                        total_files,
                        app,
                        cancel_flag,
                    )
                    .await
                    {
                        Ok(true) => {
                            succeeded = true;
                            break 'url_loop;
                        }
                        Ok(false) => {
                            emit_dl(
                                app,
                                &pack.id,
                                file_spec,
                                idx,
                                total_files,
                                0,
                                file_spec.bytes,
                                0,
                                "cancelled",
                                "已取消下载",
                            );
                            return Ok(());
                        }
                        Err(e) => {
                            let err_s = e.to_string();
                            last_err = err_s.clone();
                            // 401/403/404/非二进制响应属于源缺失或权限受限，立刻切下一个备用镜像无需原地空等
                            if err_s.contains("HTTP 401")
                                || err_s.contains("HTTP 403")
                                || err_s.contains("HTTP 404")
                                || err_s.contains("返回了非模型网页内容")
                            {
                                break;
                            }
                            if attempt < 3 {
                                tokio::time::sleep(Duration::from_secs(2)).await;
                            }
                        }
                    }
                }
            }

            if !succeeded {
                emit_dl(
                    app,
                    &pack.id,
                    file_spec,
                    idx,
                    total_files,
                    0,
                    file_spec.bytes,
                    0,
                    "failed",
                    &last_err,
                );
                return Err(AppError::msg(format!("下载 {} 失败：{}", file_spec.label, last_err)));
            }

            // SHA256 完整性校验（支持取消）
            if let Some(expected) = &file_spec.sha256 {
                emit_dl(
                    app,
                    &pack.id,
                    file_spec,
                    idx,
                    total_files,
                    file_spec.bytes,
                    file_spec.bytes,
                    0,
                    "verifying",
                    "正在校验文件完整性 (SHA256)...",
                );
                let Some(actual) = compute_sha256_cancellable(&part, cancel_flag).await? else {
                    emit_dl(
                        app,
                        &pack.id,
                        file_spec,
                        idx,
                        total_files,
                        0,
                        file_spec.bytes,
                        0,
                        "cancelled",
                        "已取消下载",
                    );
                    return Ok(());
                };
                if !actual.eq_ignore_ascii_case(expected) {
                    let _ = fs::remove_file(&part).await;
                    let msg = format!("{} 文件校验不一致，已自动清理损坏分片，请重试", file_spec.label);
                    emit_dl(
                        app,
                        &pack.id,
                        file_spec,
                        idx,
                        total_files,
                        0,
                        file_spec.bytes,
                        0,
                        "failed",
                        &msg,
                    );
                    return Err(AppError::msg(msg));
                }
            }

            if fs::symlink_metadata(&target).await.is_ok() {
                let _ = fs::remove_file(&target).await;
            }
            fs::rename(&part, &target).await?;
        }

        let completed_label = only_file_id
            .and_then(|fid| pack.files.iter().find(|f| f.id == fid))
            .map(|f| f.label.clone())
            .unwrap_or_else(|| pack.title.clone());
        let completed_bytes = only_file_id
            .and_then(|fid| pack.files.iter().find(|f| f.id == fid))
            .map(|f| f.bytes)
            .unwrap_or(pack.total_bytes);

        app.emit(
            "tela://download-progress",
            DownloadProgressEvent {
                pack_id: pack.id.clone(),
                file_id: only_file_id.unwrap_or("").to_string(),
                file_label: completed_label,
                file_index: total_files,
                total_files,
                downloaded_bytes: completed_bytes,
                total_bytes: completed_bytes,
                speed_bps: 0,
                status: "completed".to_string(),
                message: if only_file_id.is_some() {
                    "模型文件安装完成".to_string()
                } else {
                    "模型方案安装完成".to_string()
                },
            },
        );

        Ok(())
    }
}

/// 判定同一 `pack_id` 下整包与单文件下载任务是否冲突：
/// - 整包进行中时禁止同包再启动整包或任意单文件
/// - 单文件进行中时禁止同包启动整包或同一单文件，但允许同包并行下载其他不同单文件
pub(crate) fn has_pack_job_conflict<V>(
    active_jobs: &HashMap<String, V>,
    pack_id: &str,
    only_file_id: Option<&str>,
) -> bool {
    match only_file_id {
        Some(fid) => {
            let job_key = format!("{pack_id}::{fid}");
            active_jobs.contains_key(&job_key) || active_jobs.contains_key(pack_id)
        }
        None => {
            let prefix = format!("{pack_id}::");
            active_jobs.contains_key(pack_id)
                || active_jobs.keys().any(|k| k.starts_with(&prefix))
        }
    }
}

/// 解析 HTTP 206 `Content-Range: bytes <start>-<end>/<total|*>` 返回 `(start, Option<total>)`
pub(crate) fn parse_content_range(header: &str) -> Option<(u64, Option<u64>)> {
    let rest = header.trim().strip_prefix("bytes ")?.trim();
    let (range_part, total_part) = rest.split_once('/')?;
    let (start_s, end_s) = range_part.split_once('-')?;
    let start = start_s.trim().parse::<u64>().ok()?;
    let end = end_s.trim().parse::<u64>().ok()?;
    if end < start {
        return None;
    }
    let total = match total_part.trim() {
        "*" => None,
        n => Some(n.parse::<u64>().ok()?),
    };
    if let Some(t) = total {
        if end >= t {
            return None;
        }
    }
    Some((start, total))
}

/// 校验 HTTP 响应内容类型与流结束时的最终下载长度，防止截断流或 HTML 错误页被误判为完整模型
pub(crate) fn validate_downloaded_length(
    downloaded: u64,
    spec_bytes: u64,
    has_sha256: bool,
    remote_total: Option<u64>,
) -> AppResult<()> {
    if downloaded < MIN_VALID_SAFETENSORS_BYTES {
        return Err(AppError::msg(format!(
            "下载内容异常过小（仅 {downloaded} 字节），请检查镜像源"
        )));
    }
    let expected = if has_sha256 && spec_bytes > 0 {
        Some(spec_bytes)
    } else {
        remote_total.or((spec_bytes > 0).then_some(spec_bytes))
    };
    if let Some(exp) = expected {
        if downloaded < exp {
            return Err(AppError::msg(format!(
                "连接提前中断（已接收 {downloaded}/{exp} 字节），正在自动断点续传"
            )));
        }
        if !has_sha256 && spec_bytes > 0 && exp < spec_bytes / 2 {
            return Err(AppError::msg(format!(
                "远端文件体积异常（{exp} 字节，远小于预期 {spec_bytes} 字节），拒绝落盘"
            )));
        }
    }
    Ok(())
}

pub(crate) fn is_unexpected_text_content_type(content_type: Option<&str>) -> bool {
    let Some(ct) = content_type else {
        return false;
    };
    let low = ct.trim().to_ascii_lowercase();
    low.starts_with("text/html") || low.starts_with("application/json") || low.starts_with("text/plain")
}

#[allow(clippy::too_many_arguments)]
async fn download_with_resume(
    client: &reqwest::Client,
    url: &str,
    part_path: &Path,
    file_spec: &ModelFileSpec,
    pack_id: &str,
    idx: usize,
    total_files: usize,
    app: &AppEventSink,
    cancel_flag: &AtomicBool,
) -> AppResult<bool> {
    let mut existing_len = fs::metadata(part_path).await.map(|m| m.len()).unwrap_or(0);
    if file_spec.bytes > 0 && existing_len > file_spec.bytes {
        let _ = fs::remove_file(part_path).await;
        existing_len = 0;
    }
    if file_spec.bytes > 0 && existing_len == file_spec.bytes && existing_len >= MIN_VALID_SAFETENSORS_BYTES {
        return Ok(true);
    }

    let mut req = client.get(url);
    if existing_len > 0 {
        req = req.header("Range", format!("bytes={existing_len}-"));
    }

    let resp = req.send().await?;
    let status = resp.status();

    // HTTP 416 Range Not Satisfiable：说明本地残片超过远端文件长度或远端已更新，清空残片后由外层重试从头拉取
    if status.as_u16() == 416 {
        let _ = fs::remove_file(part_path).await;
        return Err(AppError::msg("HTTP 416（本地断点分片与远端不匹配，已重置准备重下）"));
    }

    if !status.is_success() && status.as_u16() != 206 {
        return Err(AppError::msg(format!("HTTP {}", status.as_u16())));
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok());
    if is_unexpected_text_content_type(content_type) {
        return Err(AppError::msg(format!(
            "下载源返回了非模型网页内容 ({})",
            content_type.unwrap_or("unknown")
        )));
    }

    let content_range = resp
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(parse_content_range);
    let resp_content_len = resp.content_length();

    // 206 必须校验 Content-Range 起始偏移精确等于 existing_len；否则清空重下避免拼接损坏
    let (mut file, mut downloaded, remote_total) = if status.as_u16() == 206 && existing_len > 0 {
        match content_range {
            Some((start, total)) if start == existing_len => {
                let f = OpenOptions::new().append(true).open(part_path).await?;
                let rt = total.or_else(|| resp_content_len.map(|cl| existing_len + cl));
                (f, existing_len, rt)
            }
            Some((0, total)) => {
                let f = OpenOptions::new()
                    .create(true)
                    .write(true)
                    .truncate(true)
                    .open(part_path)
                    .await?;
                let rt = total.or(resp_content_len);
                (f, 0u64, rt)
            }
            _ => {
                let _ = fs::remove_file(part_path).await;
                return Err(AppError::msg(
                    "下载源返回了不匹配的 Content-Range 偏移，已重置分片准备重下",
                ));
            }
        }
    } else {
        // 200 全量返回：清空本地分片从 0 开始写
        let f = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(part_path)
            .await?;
        (f, 0u64, resp_content_len)
    };

    let expected_total = if file_spec.bytes > 0 {
        file_spec.bytes
    } else {
        remote_total.unwrap_or(0)
    };

    let mut stream = resp.bytes_stream();
    let mut last_tick = Instant::now();
    let mut bytes_since_tick = 0u64;

    while let Some(chunk) = stream.next().await {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = file.flush().await;
            return Ok(false);
        }
        let data = chunk?;
        file.write_all(&data).await?;
        downloaded += data.len() as u64;
        bytes_since_tick += data.len() as u64;

        let elapsed = last_tick.elapsed();
        if elapsed >= Duration::from_millis(400) {
            let speed = (bytes_since_tick as f64 / elapsed.as_secs_f64()) as u64;
            emit_dl(
                app,
                pack_id,
                file_spec,
                idx,
                total_files,
                downloaded,
                expected_total,
                speed,
                "downloading",
                &format!("正在下载 {}", file_spec.label),
            );
            last_tick = Instant::now();
            bytes_since_tick = 0;
        }
    }

    file.flush().await?;
    validate_downloaded_length(
        downloaded,
        file_spec.bytes,
        file_spec.sha256.is_some(),
        remote_total,
    )?;

    emit_dl(
        app,
        pack_id,
        file_spec,
        idx,
        total_files,
        downloaded,
        expected_total.max(downloaded),
        0,
        "downloading",
        &format!("{} 下载完成", file_spec.label),
    );
    Ok(true)
}

#[allow(clippy::too_many_arguments)]
fn emit_dl(
    app: &AppEventSink,
    pack_id: &str,
    spec: &ModelFileSpec,
    idx: usize,
    total_files: usize,
    downloaded: u64,
    total: u64,
    speed: u64,
    status: &str,
    msg: &str,
) {
    app.emit(
        "tela://download-progress",
        DownloadProgressEvent {
            pack_id: pack_id.to_string(),
            file_id: spec.id.clone(),
            file_label: spec.label.clone(),
            file_index: idx + 1,
            total_files,
            downloaded_bytes: downloaded,
            total_bytes: total,
            speed_bps: speed,
            status: status.to_string(),
            message: msg.to_string(),
        },
    );
}

async fn compute_sha256_cancellable(path: &Path, cancel_flag: &AtomicBool) -> AppResult<Option<String>> {
    let mut f = fs::File::open(path).await?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 4 * 1024 * 1024];
    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let n = f.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(Some(hex::encode(hasher.finalize())))
}

/// 跨平台查询目录所在分区的剩余可用空间（字节）
fn available_disk_bytes(dir: &Path) -> Option<u64> {
    let mut probe = dir;
    while !probe.exists() {
        probe = probe.parent()?;
    }

    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        extern "system" {
            fn GetDiskFreeSpaceExW(
                lp_directory_name: *const u16,
                lp_free_bytes_available_to_caller: *mut u64,
                lp_total_number_of_bytes: *mut u64,
                lp_total_number_of_free_bytes: *mut u64,
            ) -> i32;
        }
        let wide: Vec<u16> = probe
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut avail = 0u64;
        let mut total = 0u64;
        let mut free = 0u64;
        let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, &mut total, &mut free) };
        if ok != 0 {
            Some(avail)
        } else {
            None
        }
    }

    #[cfg(unix)]
    {
        let out = std::process::Command::new("df")
            .args(["-Pk"])
            .arg(probe)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let txt = String::from_utf8_lossy(&out.stdout);
        let line = txt.lines().nth(1)?;
        let cols: Vec<&str> = line.split_whitespace().collect();
        // POSIX df -Pk 列序：Filesystem 1024-blocks Used Available Capacity Mounted
        let avail_kb = cols.get(3)?.parse::<u64>().ok()?;
        avail_kb.checked_mul(1024)
    }

    #[cfg(not(any(windows, unix)))]
    {
        let _ = probe;
        None
    }
}

pub(crate) fn build_candidate_urls(spec: &ModelFileSpec, mirror: &str) -> Vec<String> {
    let mut urls = Vec::new();
    let custom_hf = std::env::var("TELA_HF_MIRROR")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .map(|base| format!("{base}/{}/resolve/{}/{}", spec.hf_repo, spec.hf_rev, spec.hf_path));
    let hf_mirror = format!(
        "https://hf-mirror.com/{}/resolve/{}/{}",
        spec.hf_repo, spec.hf_rev, spec.hf_path
    );
    let hf_origin = format!(
        "https://huggingface.co/{}/resolve/{}/{}",
        spec.hf_repo, spec.hf_rev, spec.hf_path
    );

    match mirror {
        "hf-mirror" => {
            if let Some(c) = custom_hf {
                urls.push(c);
            }
            urls.push(hf_mirror);
            if let Some(ms) = &spec.modelscope_url {
                urls.push(ms.clone());
            }
            urls.push(hf_origin);
        }
        "huggingface" => {
            urls.push(hf_origin);
            if let Some(c) = custom_hf {
                urls.push(c);
            }
            urls.push(hf_mirror);
            if let Some(ms) = &spec.modelscope_url {
                urls.push(ms.clone());
            }
        }
        _ => {
            if let Some(ms) = &spec.modelscope_url {
                urls.push(ms.clone());
            }
            if let Some(c) = custom_hf {
                urls.push(c);
            }
            urls.push(hf_mirror);
            urls.push(hf_origin);
        }
    }
    urls
}

