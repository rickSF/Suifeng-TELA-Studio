// Opt-in project copies include referenced media only. Never unpack arbitrary
// filenames, metadata files, role weights or unrelated files from a project tree.
use crate::{
    paths::AppPaths,
    project::{store, types::DirectorProject},
};
use axum::body::Bytes;
use futures_util::{Stream, StreamExt};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::File,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

const MAX: u64 = 8 * 1024 * 1024 * 1024;
const MANIFEST: u64 = 16 * 1024 * 1024;
const INVALID: &str = "工程不完整、含不支持的素材或超过 8 GB。请检查后重试，或手动导出工程包。";
const IO: &str = "工程传输失败，请检查实例连接和两端磁盘空间。";
const PREFIX: &str = "projects/transfer/";
pub struct Temp(pub PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
fn temporary(paths: &AppPaths) -> Result<(Temp, File), String> {
    std::fs::create_dir_all(&paths.cache_dir).map_err(|_| IO)?;
    let path = paths
        .cache_dir
        .join(format!("transfer-{}.tmp", Uuid::new_v4()));
    let f = File::options()
        .create_new(true)
        .write(true)
        .open(&path)
        .map_err(|_| IO)?;
    Ok((Temp(path), f))
}
fn media(ext: &str) -> bool {
    super::kind(ext).is_some()
        || matches!(
            ext,
            "wav" | "mp3" | "flac" | "m4a" | "ogg" | "aac" | "opus" | "bmp" | "avi" | "gif"
        )
}
fn pack(paths: AppPaths, id: String) -> Result<Temp, String> {
    let mut project = store::get_project(&paths, &id).map_err(|_| INVALID)?;
    let root = paths.root_dir.canonicalize().map_err(|_| IO)?;
    let mut files = BTreeMap::new();
    let mut total = 0u64;
    let mut bad = false;
    store::visit_project_rel_paths_mut(&mut project, |p| {
        if p.is_empty() || bad {
            return;
        }
        let Some(path) = paths
            .resolve_safe_rel_path(p)
            .ok()
            .and_then(|p| p.canonicalize().ok())
        else {
            bad = true;
            return;
        };
        if !(path.starts_with(root.join("projects")) || path.starts_with(root.join("outputs")))
            || !path.is_file()
        {
            bad = true;
            return;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !media(&ext) {
            bad = true;
            return;
        }
        let len = files.len();
        let name = files.entry(path.clone()).or_insert_with(|| {
            total = total.saturating_add(path.metadata().map(|m| m.len()).unwrap_or(MAX));
            format!("assets/{len}.{ext}")
        });
        *p = format!("{PREFIX}{name}");
    });
    if bad || files.len() > 4096 || total >= MAX {
        return Err(INVALID.into());
    }
    project.id = "transfer".into();
    let json = serde_json::to_vec(&project).map_err(|_| INVALID)?;
    if json.len() as u64 > MANIFEST {
        return Err(INVALID.into());
    }
    let (tmp, file) = temporary(&paths)?;
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored)
        .large_file(true);
    zip.start_file("project.json", opts).map_err(|_| IO)?;
    zip.write_all(&json).map_err(|_| IO)?;
    for (path, name) in files {
        zip.start_file(name, opts).map_err(|_| IO)?;
        std::io::copy(&mut File::open(path).map_err(|_| IO)?, &mut zip).map_err(|_| IO)?;
    }
    let f = zip.finish().map_err(|_| IO)?;
    if f.metadata().map_err(|_| IO)?.len() > MAX {
        return Err(INVALID.into());
    }
    Ok(tmp)
}
pub async fn export(paths: &AppPaths, id: &str) -> Result<(Temp, String), String> {
    let paths = paths.clone();
    let id = id.to_owned();
    let tmp = tokio::task::spawn_blocking(move || pack(paths, id))
        .await
        .map_err(|_| IO)??;
    let sha = super::digest(&tmp.0).await.map_err(|_| IO)?;
    Ok((tmp, sha))
}
fn safe_name(name: &str) -> bool {
    let Some((n, ext)) = name.strip_prefix("assets/").and_then(|x| x.split_once('.')) else {
        return false;
    };
    n.len() <= 4 && !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) && media(ext)
}
fn unpack(paths: &AppPaths, path: &Path) -> Result<String, String> {
    let mut zip = ZipArchive::new(File::open(path).map_err(|_| IO)?).map_err(|_| INVALID)?;
    if zip.len() > 4097 {
        return Err(INVALID.into());
    }
    let mut names = HashSet::new();
    let mut manifest = None;
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).map_err(|_| INVALID)?;
        if f.compression() != zip::CompressionMethod::Stored || f.compressed_size() != f.size() {
            return Err(INVALID.into());
        }
        if f.name() == "project.json" && manifest.is_none() && f.size() <= MANIFEST {
            let mut data = Vec::new();
            f.read_to_end(&mut data).map_err(|_| INVALID)?;
            manifest = Some(serde_json::from_slice::<DirectorProject>(&data).map_err(|_| INVALID)?);
        } else if !safe_name(f.name()) || !names.insert(f.name().to_owned()) {
            return Err(INVALID.into());
        }
    }
    let mut p = manifest.ok_or(INVALID)?;
    let mut refs = HashSet::new();
    store::visit_project_rel_paths_mut(&mut p, |v| {
        if !v.is_empty() {
            refs.insert(v.strip_prefix(PREFIX).unwrap_or("").to_owned());
        }
    });
    if refs != names || p.id != "transfer" {
        return Err(INVALID.into());
    }
    drop(zip);
    Ok(store::import_project_pack(paths, path).map_err(|_| IO)?.id)
}
pub async fn receive<S, E>(paths: &AppPaths, body: S, expected: &str) -> Result<String, String>
where
    S: Stream<Item = Result<Bytes, E>> + Send,
{
    let (tmp, file) = temporary(paths)?;
    let mut file = tokio::fs::File::from_std(file);
    let mut hash = Sha256::new();
    let mut len = 0;
    futures_util::pin_mut!(body);
    while let Some(chunk) = body.next().await {
        let bytes = chunk.map_err(|_| IO)?;
        len += bytes.len() as u64;
        if len > MAX {
            return Err(INVALID.into());
        }
        hash.update(&bytes);
        file.write_all(&bytes).await.map_err(|_| IO)?;
    }
    file.flush().await.map_err(|_| IO)?;
    drop(file);
    if hex::encode(hash.finalize()) != expected {
        return Err("工程校验失败，尚未导入。".into());
    }
    let paths = paths.clone();
    tokio::task::spawn_blocking(move || unpack(&paths, &tmp.0))
        .await
        .map_err(|_| IO)?
}
#[cfg(test)]
mod tests {
    #[test]
    fn only_generated_media_names() {
        for name in ["assets/0.png", "assets/4095.flac", "assets/21.mp4"] {
            assert!(super::safe_name(name))
        }
        for name in [
            "assets/../config.json",
            "assets/x.exe",
            "assets/0.dll",
            "assets/1.png.zip",
            "refmods/1.png",
            "assets/.png",
        ] {
            assert!(!super::safe_name(name))
        }
    }
}
