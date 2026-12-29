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
use tokio::sync::Mutex;

use crate::error::{AppError, AppResult};
use crate::events::AppEventSink;
use crate::models::catalog::{build_model_packs, ModelFileSpec, ModelPackInfo};
use crate::paths::{AppConfig, AppPaths};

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

pub struct ModelDownloadManager {
    active_cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl ModelDownloadManager {
    pub fn new() -> Self {
        Self {
            active_cancels: Mutex::new(HashMap::new()),
        }
    }

    pub async fn cancel(&self, pack_id: &str) {
        let guard = self.active_cancels.lock().await;
        if let Some(flag) = guard.get(pack_id) {
            flag.store(true, Ordering::SeqCst);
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

        let cancel_flag = Arc::new(AtomicBool::new(false));
        {
            let mut guard = self.active_cancels.lock().await;
            if guard.contains_key(pack_id) {
                return Err(AppError::msg("该模型方案正在下载中"));
            }
            guard.insert(pack_id.to_string(), cancel_flag.clone());
        }

        let res = self
            .run_pack_download(app, paths, cfg, &pack, only_file_id, &cancel_flag)
            .await;

        self.active_cancels.lock().await.remove(pack_id);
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
        let client = reqwest::Client::builder()
            .no_proxy()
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
            let _ = app.emit(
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

        for (idx, file_spec) in pending.iter().enumerate() {
            if cancel_flag.load(Ordering::SeqCst) {
                emit_dl(app, &pack.id, file_spec, idx, total_files, 0, file_spec.bytes, 0, "cancelled", "已取消下载");
                return Ok(());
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
                        emit_dl(app, &pack.id, file_spec, idx, total_files, 0, file_spec.bytes, 0, "cancelled", "已取消下载");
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
                            emit_dl(app, &pack.id, file_spec, idx, total_files, 0, file_spec.bytes, 0, "cancelled", "已取消下载");
                            return Ok(());
                        }
                        Err(e) => {
                            let err_s = e.to_string();
                            last_err = format!("下载重试 ({}/4): {err_s}", attempt + 1);
                            // 401/403/404 属于权限或源缺失，立刻切下一个备用镜像无需原地空等
                            if err_s.contains("HTTP 401")
                                || err_s.contains("HTTP 403")
                                || err_s.contains("HTTP 404")
                            {
                                break;
                            }
                            tokio::time::sleep(Duration::from_secs(2)).await;
                        }
                    }
                }
            }

            if !succeeded {
                emit_dl(app, &pack.id, file_spec, idx, total_files, 0, file_spec.bytes, 0, "failed", &last_err);
                return Err(AppError::msg(format!("下载 {} 失败：{}", file_spec.label, last_err)));
            }

            // SHA256 完整性校验
            if let Some(expected) = &file_spec.sha256 {
                emit_dl(app, &pack.id, file_spec, idx, total_files, file_spec.bytes, file_spec.bytes, 0, "verifying", "正在校验文件完整性 (SHA256)...");
                let actual = compute_sha256(&part).await?;
                if !actual.eq_ignore_ascii_case(expected) {
                    let _ = fs::remove_file(&part).await;
                    let msg = format!("{} 文件校验不一致，已自动清理损坏分片，请重试", file_spec.label);
                    emit_dl(app, &pack.id, file_spec, idx, total_files, 0, file_spec.bytes, 0, "failed", &msg);
                    return Err(AppError::msg(msg));
                }
            }

            if target.exists() {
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

        let _ = app.emit(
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
    if file_spec.bytes > 0 && existing_len == file_spec.bytes {
        return Ok(true);
    }

    let mut req = client.get(url);
    if existing_len > 0 {
        req = req.header("Range", format!("bytes={existing_len}-"));
    }

    let resp = req.send().await?;
    let status = resp.status();
    if !status.is_success() && status.as_u16() != 206 {
        return Err(AppError::msg(format!("HTTP {}", status.as_u16())));
    }

    // 某些镜像忽略 Range 并返回 200 全量，必须清空重下避免文件拼接损坏
    let (mut file, mut downloaded) = if status.as_u16() == 206 && existing_len > 0 {
        let f = OpenOptions::new().append(true).open(part_path).await?;
        (f, existing_len)
    } else {
        let f = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(part_path)
            .await?;
        (f, 0u64)
    };

    let expected_total = if file_spec.bytes > 0 {
        file_spec.bytes
    } else {
        resp.content_length().map(|l| l + downloaded).unwrap_or(0)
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
    let _ = app.emit(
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

async fn compute_sha256(path: &Path) -> AppResult<String> {
    let mut f = fs::File::open(path).await?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 4 * 1024 * 1024];
    loop {
        let n = f.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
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

