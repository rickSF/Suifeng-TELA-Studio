//! Signed release metadata is data only: no API hosts, commands, or credentials.
//! Every paid plan re-resolves its pin in Rust. The WebView supplies only a build choice.
use base64::{engine::general_purpose::STANDARD, Engine};
use once_cell::sync::Lazy;
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, io::Read, path::Path, time::Duration};

type R<T> = Result<T, String>;
const CACHE: &str = "cloud-catalog.cache.json";
const IMPORT: &str = "cloud-catalog.v1.json";
const LIMIT: usize = 128 * 1024;
const INVALID: &str = "版本清单签名或内容无效，已暂停新建实例。";
const EXPIRED: &str = "版本清单已过期，请刷新。仍可尝试连接已有实例。";
const EMPTY: &str = "尚无已验收的兼容稳定版，请先连接已有实例或稍后刷新。";
const REMOVED: &str = "指定版本已停用或不兼容。请到高级设置重新选择版本。";
const REPLAY: &str = "版本清单序号过旧或内容冲突，已拒绝更新。";
const BLOCKED: &str = "清单校验未通过，已暂停新的计费操作。";
const OFFLINE: &str = "暂时无法获取在线清单。";
static CFG: Lazy<Value> = Lazy::new(|| {
    serde_json::from_str(include_str!("../../src/shared/cloud-release.json"))
        .expect("embedded catalog trust root")
});
static REFRESH: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Entry {
    pub provider: String,
    pub id: String,
    pub release: String,
    pub channel: String,
    pub recommended: bool,
    pub enabled: bool,
    pub min_client: u64,
    pub max_client: u64,
    pub protocol: String,
    pub model_set: String,
    #[serde(default)]
    pub image: String,
    // XGC aliases authorize an explicit connection to a running instance only.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub connect_images: Vec<String>,
    #[serde(default)]
    pub pod_uuid: String,
    #[serde(default)]
    pub pod_tag: String,
    #[serde(default)]
    pub title: String,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    schema: String,
    serial: u64,
    issued_at: i64,
    expires_at: i64,
    #[serde(default)]
    existing_xgc: Vec<String>,
    #[serde(default)]
    existing_pods: Vec<String>,
    entries: Vec<Entry>,
}
pub(crate) struct Catalog {
    doc: Manifest,
    blocked: bool,
    source: &'static str,
    notice: String,
}
fn label(s: &str) -> bool {
    (1..=96).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
pub(crate) fn is_archive(s: &str) -> bool {
    CFG["reservedXgc"]
        .as_array()
        .unwrap()
        .iter()
        .any(|x| x == s)
}
pub(crate) fn is_unreserved_xgc(s: &str) -> bool {
    !is_archive(s) && uuid::Uuid::parse_str(s).is_ok_and(|v| !v.is_nil() && v.to_string() == s)
}
fn pod_id(s: &str) -> bool {
    s.len() == 32
        && s.bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        && !s.bytes().all(|b| b == b'0')
}
impl Entry {
    fn compatible(&self) -> bool {
        self.protocol == crate::compute::PROTOCOL
            && (self.min_client..=self.max_client).contains(&CFG["client"].as_u64().unwrap())
    }
    fn valid(&self) -> bool {
        label(&self.id)
            && self.id != "auto"
            && label(&self.release)
            && label(&self.model_set)
            && self.min_client > 0
            && self.min_client <= self.max_client
            && !self.protocol.is_empty()
            && self.protocol.len() <= 64
            && matches!(self.channel.as_str(), "stable" | "history" | "preview")
            && (!self.recommended || (self.enabled && self.channel == "stable"))
            && match self.provider.as_str() {
                "xgc" => {
                    is_unreserved_xgc(&self.image)
                        && self.connect_images.iter().all(|id| is_unreserved_xgc(id))
                        && self.pod_uuid.is_empty()
                        && self.pod_tag.is_empty()
                        && self.title.is_empty()
                }
                "chenyu" => {
                    self.image.is_empty()
                        && self.connect_images.is_empty()
                        && pod_id(&self.pod_uuid)
                        && self.title == "随风TELA-Studio"
                        && !self.pod_tag.is_empty()
                        && self.pod_tag.len() <= 96
                        && self.pod_tag.trim() == self.pod_tag
                        && !self.pod_tag.chars().any(char::is_control)
                }
                _ => false,
            }
    }
}
impl Manifest {
    fn validate(&self) -> R<()> {
        if self.schema != CFG["schema"]
            || self.serial == 0
            || self.serial > 9_007_199_254_740_991
            || self.issued_at <= 0
            || self.expires_at <= self.issued_at
            || self.expires_at - self.issued_at > 90 * 86400
            || self.entries.len() > 100
            || self.existing_xgc.len() > 100
            || self.existing_pods.len() > 100
            || !self.existing_xgc.iter().all(|s| is_unreserved_xgc(s))
            || !self.existing_pods.iter().all(|s| pod_id(s))
        {
            return Err(INVALID.into());
        }
        let mut ids = HashSet::new();
        let mut resources = HashSet::new();
        let mut defaults = HashSet::new();
        // Aliases must not overlap primary IDs (including disabled builds),
        // retired IDs, or another alias anywhere in this manifest.
        let mut images: HashSet<&String> = self
            .existing_xgc
            .iter()
            .chain(self.entries.iter().map(|e| &e.image))
            .collect();
        for e in &self.entries {
            if !e.valid()
                || !e.connect_images.iter().all(|id| images.insert(id))
                || !ids.insert((&e.provider, &e.id))
                || (e.enabled && !resources.insert((&e.image, &e.pod_uuid, &e.pod_tag)))
                || (e.recommended && e.compatible() && !defaults.insert(&e.provider))
            {
                return Err(INVALID.into());
            }
        }
        Ok(())
    }
}
fn verify(raw: &[u8], public: &[u8]) -> R<Manifest> {
    if raw.len() > LIMIT {
        return Err(INVALID.into());
    }
    let env: Envelope = serde_json::from_slice(raw).map_err(|_| INVALID)?;
    let payload = STANDARD.decode(env.payload).map_err(|_| INVALID)?;
    let sig = STANDARD.decode(env.signature).map_err(|_| INVALID)?;
    UnparsedPublicKey::new(&ED25519, public)
        .verify(&payload, &sig)
        .map_err(|_| INVALID)?;
    let doc: Manifest = serde_json::from_slice(&payload).map_err(|_| INVALID)?;
    doc.validate()?;
    Ok(doc)
}
fn parse(raw: &[u8]) -> R<Manifest> {
    verify(
        raw,
        &STANDARD
            .decode(CFG["publicKey"].as_str().ok_or(INVALID)?)
            .map_err(|_| INVALID)?,
    )
}
fn now() -> i64 {
    chrono::Utc::now().timestamp()
}
impl Catalog {
    fn usable(&self) -> R<()> {
        if self.blocked {
            return Err(BLOCKED.into());
        }
        if self.doc.serial == 0 {
            return Err(EMPTY.into());
        }
        if self.doc.expires_at <= now() || self.doc.issued_at > now() + 300 {
            return Err(EXPIRED.into());
        }
        Ok(())
    }
    pub(crate) fn select(&self, provider: &str, selection: &str) -> R<Entry> {
        self.usable()?;
        self.doc
            .entries
            .iter()
            .find(|e| {
                e.provider == provider
                    && e.compatible()
                    && e.enabled
                    && if selection == "auto" {
                        e.recommended
                    } else {
                        e.id == selection
                    }
            })
            .cloned()
            .ok_or_else(|| {
                if selection == "auto" {
                    EMPTY.into()
                } else {
                    REMOVED.into()
                }
            })
    }
    pub(crate) fn known_pod(&self, pod: &str) -> bool {
        pod_id(pod)
            && (self.doc.existing_pods.iter().any(|p| p == pod)
                || self.doc.entries.iter().any(|e| e.pod_uuid == pod))
    }
    pub(crate) fn can_connect_xgc(&self, image: &str) -> bool {
        is_unreserved_xgc(image)
            && (self.doc.existing_xgc.iter().any(|x| x == image)
                || self
                    .doc
                    .entries
                    .iter()
                    .any(|e| e.image == image && e.enabled && e.compatible()))
    }
    pub(crate) fn can_boot_xgc(&self, image: &str) -> bool {
        self.xgc_boot_entry(image).is_ok()
    }
    pub(crate) fn xgc_boot_entry(&self, image: &str) -> R<Entry> {
        self.usable()?;
        self.doc
            .entries
            .iter()
            .find(|e| e.provider == "xgc" && e.image == image && e.enabled && e.compatible())
            .cloned()
            .ok_or_else(|| "该保留盘仅允许连接，请核实版本后在平台手动开机。".into())
    }
    fn snapshot(&self) -> Value {
        let available = self.usable();
        let mut notice = self.notice.clone();
        if let Err(reason) = &available {
            if !notice.contains(reason) {
                notice.push_str(reason)
            }
        }
        let rows:Vec<_>=self.doc.entries.iter().map(|e|json!({
            "provider":e.provider,"id":e.id,"release":e.release,"channel":e.channel,"recommended":e.recommended,
            "image":e.image,"podTag":e.pod_tag,"compatible":e.compatible(),"enabled":e.enabled && available.is_ok()
        })).collect();
        json!({"notice":notice,"source":self.source,"serial":self.doc.serial,"entries":rows})
    }
}
fn load(dir: &Path, name: &str) -> R<Option<Vec<u8>>> {
    let path = dir.join(name);
    if !path.try_exists().map_err(|_| INVALID)? {
        return Ok(None);
    }
    let meta = std::fs::symlink_metadata(&path).map_err(|_| INVALID)?;
    if !meta.is_file() || meta.len() > LIMIT as u64 {
        return Err(INVALID.into());
    }
    let mut data = Vec::new();
    std::fs::File::open(path)
        .map_err(|_| INVALID)?
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut data)
        .map_err(|_| INVALID)?;
    Ok(Some(data))
}
fn newer(current: &Manifest, next: &Manifest) -> R<bool> {
    if next.issued_at > now() + 300 || next.expires_at <= now() {
        return Err(EXPIRED.into());
    }
    if next.serial < current.serial || (next.serial == current.serial && next != current) {
        return Err(REPLAY.into());
    }
    // A new platform resource may carry the same build, but the build itself
    // cannot silently change its program, protocol or model revision.
    for e in &next.entries {
        if current.entries.iter().any(|old| {
            old.id == e.id
                && old.provider == e.provider
                && (old.release != e.release
                    || old.model_set != e.model_set
                    || old.protocol != e.protocol)
        }) {
            return Err("该构建编号已被复用，请核对版本发布记录。".into());
        }
    }
    Ok(next.serial > current.serial)
}
fn builtin() -> Catalog {
    Catalog {
        doc: Manifest {
            schema: CFG["schema"].as_str().unwrap().to_owned(),
            serial: 0,
            issued_at: 0,
            expires_at: 0,
            existing_xgc: vec![],
            existing_pods: vec![],
            entries: vec![],
        },
        blocked: false,
        source: "builtin",
        notice: String::new(),
    }
}
// The signed cache doubles as the high-water mark. Never replace a verified
// revision with an older or differently signed document of the same serial.
static FILE_LOCK: Lazy<std::sync::Mutex<HashSet<std::path::PathBuf>>> = Lazy::new(Default::default);
fn update(dir: &Path, online: Option<R<Vec<u8>>>) -> R<Catalog> {
    update_verified(dir, online, parse)
}
fn update_verified(
    dir: &Path,
    online: Option<R<Vec<u8>>>,
    parse: impl Fn(&[u8]) -> R<Manifest>,
) -> R<Catalog> {
    let mut invalid = FILE_LOCK.lock().map_err(|_| INVALID)?;
    let mut cat = builtin();
    if let Some(bytes) = load(dir, CACHE)? {
        cat.doc = parse(&bytes)?;
        cat.source = "cache";
    }
    cat.blocked = invalid.contains(dir);
    let mut candidates = vec![("file", load(dir, IMPORT))];
    if let Some(result) = online {
        candidates.push(("online", result.map(Some)))
    }
    for (source, candidate) in candidates {
        let result = (|| -> R<()> {
            let Some(bytes) = candidate? else {
                return Ok(());
            };
            let doc = parse(&bytes)?;
            if source == "file" && doc.serial < cat.doc.serial {
                return Ok(());
            }
            let changed = newer(&cat.doc, &doc)?;
            if changed {
                crate::paths::atomic_write_bytes(&dir.join(CACHE), &bytes)
                    .map_err(|_| "版本清单缓存写入失败。")?;
                cat.doc = doc;
            }
            cat.source = source;
            if changed || source == "online" {
                cat.notice.clear();
                cat.blocked = false;
                invalid.remove(dir);
            }
            Ok(())
        })();
        if let Err(reason) = result {
            if reason != OFFLINE {
                cat.blocked = true;
                invalid.insert(dir.into());
            }
            cat.notice.push_str(&reason);
        }
    }
    Ok(cat)
}
pub(crate) fn read(dir: &Path) -> R<Catalog> {
    update(dir, None)
}
#[cfg(test)]
mod tests;
async fn download() -> R<Vec<u8>> {
    let http = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|_| OFFLINE)?;
    let mut res = http
        .get(CFG["feed"].as_str().ok_or(INVALID)?)
        .send()
        .await
        .map_err(|_| OFFLINE)?;
    if res.status() != reqwest::StatusCode::OK {
        return Err(OFFLINE.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| OFFLINE)? {
        if bytes.len() + chunk.len() > LIMIT {
            return Err(INVALID.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
#[tauri::command]
pub async fn cloud_catalog(
    state: tauri::State<'_, crate::commands::AppState>,
    refresh: bool,
) -> R<Value> {
    let dir = &state.paths.data_dir;
    if !refresh {
        return Ok(read(dir)?.snapshot());
    }
    let _guard = REFRESH.lock().await;
    Ok(update(dir, Some(download().await))?.snapshot())
}
