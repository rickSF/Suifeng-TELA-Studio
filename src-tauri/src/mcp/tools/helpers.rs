//! MCP 工具通用参数提取、远程媒体拉取与 @别名 提示词归一化

use std::cmp::Reverse;
use std::collections::btree_map::Entry;
use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::{Path, PathBuf};

use futures_util::StreamExt;
use regex::Regex;
use serde_json::Value;
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::paths::AppPaths;
use crate::project::types::{DirectorAsset, DirectorSharedAssets, DirectorShot};
use crate::quick_lab;

pub(super) fn req_str(args: &Value, key: &str) -> AppResult<String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| AppError::msg(format!("缺少必填字符串参数: {key}")))
}

pub(super) fn opt_str(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub(super) fn is_http_url(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    low.starts_with("http://") || low.starts_with("https://")
}

/// 判断 IPv4 地址是否属于回环、内网、链路本地（含云元数据 169.254.169.254）、CGNAT 或保留网段
pub(crate) fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_multicast()
        || ip.is_unspecified()
        || (o[0] == 100 && (o[1] & 0b1100_0000) == 64) // CGNAT 100.64.0.0/10
        || (o[0] == 192 && o[1] == 0 && o[2] == 0) // IETF Protocol Assignments
        || (o[0] == 198 && (o[1] == 18 || o[1] == 19)) // Benchmarking 198.18.0.0/15
        || o[0] >= 240 // Reserved / Future use
}

/// 判断 IPv6 地址（含 IPv4-mapped 如 `::ffff:127.0.0.1` / `::ffff:169.254.169.254`）是否禁止 SSRF 访问
pub(crate) fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(v4);
    }
    let segs = ip.segments();
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (segs[0] & 0xfe00) == 0xfc00 // Unique local fc00::/7
        || (segs[0] & 0xffc0) == 0xfe80 // Link-local fe80::/10
        || (segs[0] & 0xffc0) == 0xfec0 // Site-local deprecated fec0::/10
        || (segs[0] == 0x2001 && segs[1] == 0x0db8) // Documentation 2001:db8::/32
}

pub(crate) fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

pub(crate) async fn validate_remote_url(raw_url: &str) -> AppResult<(reqwest::Url, String, Vec<SocketAddr>)> {
    let parsed = reqwest::Url::parse(raw_url.trim())
        .map_err(|e| AppError::msg(format!("无效远程媒体 URL: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::msg("仅允许使用 http:// 或 https:// 协议拉取远程媒体"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::msg("远程媒体 URL 禁止携带嵌入式账号密码"));
    }
    let host_str = parsed
        .host_str()
        .ok_or_else(|| AppError::msg("远程媒体 URL 缺少主机名"))?
        .trim_matches(|c| c == '[' || c == ']')
        .to_string();
    let low_host = host_str.to_ascii_lowercase();
    if low_host == "localhost"
        || low_host.ends_with(".localhost")
        || low_host.ends_with(".local")
        || low_host.ends_with(".internal")
    {
        return Err(AppError::msg(format!(
            "出于 SSRF 安全限制，禁止访问本地或内网域名: {host_str}"
        )));
    }
    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| AppError::msg("无法解析远程端口"))?;

    if let Ok(literal_ip) = host_str.parse::<IpAddr>() {
        if is_blocked_ip(literal_ip) {
            return Err(AppError::msg(format!(
                "出于 SSRF 安全限制，禁止访问回环、内网或云元数据地址: {literal_ip}"
            )));
        }
        return Ok((parsed, host_str, vec![SocketAddr::new(literal_ip, port)]));
    }

    let resolved: Vec<SocketAddr> = tokio::net::lookup_host((host_str.as_str(), port))
        .await
        .map_err(|e| AppError::msg(format!("解析远程主机 DNS 失败: {e}")))?
        .collect();
    if resolved.is_empty() {
        return Err(AppError::msg("远程主机 DNS 未返回可用地址"));
    }
    for addr in &resolved {
        if is_blocked_ip(addr.ip()) {
            return Err(AppError::msg(format!(
                "出于 SSRF 安全限制，目标域名解析到受限地址（{}），已阻断访问",
                addr.ip()
            )));
        }
    }
    Ok((parsed, host_str, resolved))
}

/// 将远程 HTTP/HTTPS 媒体流式下载落盘至 `data/uploads/`（防 SSRF + 逐跳校验重定向 + 严禁 base64，限 500 MB）
pub(super) async fn download_remote_media_to_uploads(
    paths: &AppPaths,
    url: &str,
    default_ext: &str,
) -> AppResult<PathBuf> {
    const MAX_BYTES: u64 = 500 * 1024 * 1024;
    const MAX_REDIRECTS: usize = 5;

    let mut current_url = url.trim().to_string();
    let mut final_url = current_url.clone();
    let resp = {
        let mut hops = 0usize;
        loop {
            let (parsed, host, addrs) = validate_remote_url(&current_url).await?;
            let client = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .resolve_to_addrs(&host, &addrs)
                .connect_timeout(std::time::Duration::from_secs(20))
                .timeout(std::time::Duration::from_secs(180))
                .user_agent("TELA-Studio-MCP/0.1")
                .build()?;

            let r = client
                .get(parsed.clone())
                .send()
                .await
                .map_err(|e| AppError::msg(format!("下载远程媒体失败: {e}")))?;

            if r.status().is_redirection() {
                if hops >= MAX_REDIRECTS {
                    return Err(AppError::msg("远程媒体重定向次数过多"));
                }
                let loc = r
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| AppError::msg("远程重定向缺少 Location 头"))?;
                let next_url = parsed
                    .join(loc)
                    .map_err(|e| AppError::msg(format!("解析远程重定向地址失败: {e}")))?;
                current_url = next_url.to_string();
                final_url = current_url.clone();
                hops += 1;
                continue;
            }
            break r;
        }
    };

    if !resp.status().is_success() {
        return Err(AppError::msg(format!(
            "下载远程媒体失败: HTTP {}",
            resp.status().as_u16()
        )));
    }
    if let Some(len) = resp.content_length() {
        if len > MAX_BYTES {
            return Err(AppError::msg("远程媒体体积超过 500 MB 上限"));
        }
    }

    let url_path = final_url
        .split('#')
        .next()
        .unwrap_or(&final_url)
        .split('?')
        .next()
        .unwrap_or(&final_url);
    let url_ext = Path::new(url_path)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .filter(|e| e.len() <= 6 && e.chars().all(|c| c.is_ascii_alphanumeric()));
    let ct_ext = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|ct| {
            let main = ct.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
            match main.as_str() {
                "image/png" => Some("png"),
                "image/jpeg" | "image/jpg" => Some("jpg"),
                "image/webp" => Some("webp"),
                "video/mp4" => Some("mp4"),
                "video/quicktime" => Some("mov"),
                "video/webm" => Some("webm"),
                "audio/wav" | "audio/x-wav" => Some("wav"),
                "audio/mpeg" => Some("mp3"),
                "audio/flac" => Some("flac"),
                "audio/ogg" => Some("ogg"),
                _ => None,
            }
        })
        .map(str::to_string);
    let ext = url_ext
        .or(ct_ext)
        .unwrap_or_else(|| default_ext.to_string());

    let uploads = paths.uploads_dir();
    tokio::fs::create_dir_all(&uploads).await?;
    let uid = &Uuid::new_v4().simple().to_string()[..12];
    let dest = uploads.join(format!("mcp_{uid}.{ext}"));

    let mut file = tokio::fs::File::create(&dest).await?;
    let mut stream = resp.bytes_stream();
    let mut written: u64 = 0;
    while let Some(chunk_res) = stream.next().await {
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(e) => {
                let _ = tokio::fs::remove_file(&dest).await;
                return Err(AppError::msg(format!("读取远程媒体流失败: {e}")));
            }
        };
        written += chunk.len() as u64;
        if written > MAX_BYTES {
            let _ = tokio::fs::remove_file(&dest).await;
            return Err(AppError::msg("远程媒体体积超过 500 MB 上限"));
        }
        if let Err(e) = file.write_all(&chunk).await {
            let _ = tokio::fs::remove_file(&dest).await;
            return Err(AppError::msg(format!("写入临时媒体文件失败: {e}")));
        }
    }
    file.flush().await?;
    Ok(dest)
}

/// 若参数为 `http(s)://` URL，则先流式下载到暂存目录并转为 `outputs/quick/inputs/` 安全相对路径（同时自动回收暂存文件）；
/// 若为本地路径，则强制校验必须位于受控目录（`data/uploads`、`projects`、`outputs`）内。
pub(super) async fn resolve_quick_mcp_input(
    paths: &AppPaths,
    raw: Option<String>,
    default_ext: &str,
) -> AppResult<Option<String>> {
    let Some(val) = raw else {
        return Ok(None);
    };
    if is_http_url(&val) {
        let downloaded = download_remote_media_to_uploads(paths, &val, default_ext).await?;
        let staged = quick_lab::stage_quick_input(paths, &downloaded.to_string_lossy())?;
        paths.cleanup_uploaded_temp_file(&downloaded);
        Ok(Some(staged))
    } else {
        let safe_abs = paths.resolve_server_input_path(&val)?;
        let out = paths
            .to_rel_path(&safe_abs)
            .unwrap_or_else(|| safe_abs.to_string_lossy().to_string());
        Ok(Some(out))
    }
}

pub(super) async fn resolve_quick_mcp_input_list(
    paths: &AppPaths,
    items: Vec<String>,
    default_ext: &str,
) -> AppResult<Vec<String>> {
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if let Some(resolved) = resolve_quick_mcp_input(paths, Some(item), default_ext).await? {
            out.push(resolved);
        }
    }
    Ok(out)
}

pub(super) fn format_mention_tag(kind: &str, slot_index: usize) -> String {
    let prefix = match kind {
        "video" => "Video",
        "audio" => "Audio",
        _ => "Picture",
    };
    format!("<{prefix} {}>", slot_index + 1)
}

pub(super) fn next_slot_index(list: &[DirectorAsset]) -> usize {
    list.iter()
        .map(|a| a.slot_index + 1)
        .max()
        .unwrap_or(0)
}

/// 将提示词中的 `@别名` / `@图1` 自动归一化为 `<Picture N>` / `<Video N>` / `<Audio N>`
pub fn normalize_prompt_alias_mentions(
    prompt: &str,
    shared: &DirectorSharedAssets,
    shot: Option<&DirectorShot>,
) -> String {
    if prompt.is_empty() || (!prompt.contains('@') && !prompt.contains('＠')) {
        return prompt.to_string();
    }
    let mut alias_pairs: Vec<(String, String)> = Vec::new();
    let mut add_group = |kind: &str, cn_prefix: &str, en_prefix: &str, items: &[DirectorAsset]| {
        for a in items {
            if a.rel_path.trim().is_empty() {
                continue;
            }
            let tag = format_mention_tag(kind, a.slot_index);
            let alias = a.alias.trim();
            if !alias.is_empty() {
                alias_pairs.push((alias.to_string(), tag.clone()));
            }
            alias_pairs.push((format!("{cn_prefix}{}", a.slot_index + 1), tag.clone()));
            alias_pairs.push((format!("{en_prefix}{}", a.slot_index + 1), tag.clone()));
        }
    };

    add_group("image", "图", "Picture", &shared.images);
    add_group("video", "视频", "Video", &shared.videos);
    add_group("audio", "音频", "Audio", &shared.audios);
    if let Some(s) = shot {
        add_group("image", "图", "Picture", &s.refs);
        add_group("video", "视频", "Video", &s.ref_videos);
        add_group("audio", "音频", "Audio", &s.ref_audios);
    }

    if alias_pairs.is_empty() {
        return prompt.to_string();
    }
    // 按别名长度降序排序，避免短别名抢匹配长别名前缀
    alias_pairs.sort_by_key(|a| Reverse(a.0.chars().count()));

    let mut lower_map: BTreeMap<String, String> = BTreeMap::new();
    let mut escaped_parts = Vec::new();
    for (k, v) in alias_pairs {
        let low = k.to_lowercase();
        if let Entry::Vacant(e) = lower_map.entry(low) {
            e.insert(v);
            escaped_parts.push(regex::escape(&k));
        }
    }

    // Rust regex 不支持 lookbehind，通过前置边界捕获组保留前导字符
    let pattern = format!(r"(?i)(^|[^A-Za-z0-9._%+-])[@＠]({})", escaped_parts.join("|"));
    let Ok(re) = Regex::new(&pattern) else {
        return prompt.to_string();
    };
    re.replace_all(prompt, |caps: &regex::Captures| {
        let prefix = &caps[1];
        let key = caps[2].to_lowercase();
        match lower_map.get(&key) {
            Some(tag) => format!("{prefix}{tag}"),
            None => caps[0].to_string(),
        }
    })
    .to_string()
}

