//! Discovery never orders. Only an explicit, quote-bound deploy may create a POD.
//! Keep all hostnames, Studio credentials and platform responses in the native process.
pub(super) mod deploy;
use super::{client, platform_get, AUTH, NETWORK};
use crate::{compute, paths::AppPaths};
use reqwest::{header, Client, Url};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use zeroize::Zeroizing;

const CHANGED: &str = "实例状态或入口已变化，请重新查找。未新建或启动实例。";
const NOT_STUDIO: &str =
    "未找到已就绪的随风 Studio 服务。请检查实例版本和启动状态，待就绪后再点连接。";
const NONE: &str = "没有找到正在运行的晨羽 Studio 实例。请先在晨羽启动随风应用，再点连接。";
const STARTING: &str = "晨羽 Studio 尚未就绪，或临时配对信息已更新。请稍后点「连接晨羽智云」重试，仍失败请检查随风应用版本。";
const DELAYS: [u64; 3] = [0, 2, 4];
const ACCESS: &str = "dev/shm/suifeng-studio/access";
const NO_NOTEBOOK: &str =
    "Studio 已就绪，但晨羽未提供可用的 Jupyter 映射。请在控制台核对该实例的系统服务。";
const PAIR_INVALID: &str = "晨羽配对信息不符合要求，已停止连接。请检查应用版本，不要输入平台密钥。";
const PAIR_NETWORK: &str = "Studio 已就绪，但无法访问晨羽 Jupyter。请检查该实例的系统服务和网络。";
const PAIR_MISSING: &str =
    "Jupyter 未找到本次启动的 Studio 配对文件（404）。请检查镜像启动配置及 Jupyter 工作目录。";
const PAIR_REDIRECT: &str =
    "Jupyter 返回了重定向，未能自动配对。请检查控制台登录状态，不要重复开机。";
type Result<T> = std::result::Result<T, String>;

fn gateway_waiting(status: u16) -> bool {
    matches!(status, 202 | 502..=504)
}

// Only the anonymous probe is expected to be denied. Never follow redirects.
fn check_pair_status(status: u16, authenticated: bool) -> Result<()> {
    match (authenticated, status) {
        (false, 401 | 403) | (true, 200) => Ok(()),
        (true, 401 | 403) => Err(format!("Studio 已就绪，Jupyter 拒绝平台登录凭据（{status}）。请检查镜像认证配置，不要重复开机。")),
        (_, 300..=399) => Err(PAIR_REDIRECT.into()),
        (_, 404) => Err(PAIR_MISSING.into()),
        (_, 500..=599) => Err(PAIR_NETWORK.into()),
        _ => Err(PAIR_INVALID.into()),
    }
}

#[derive(PartialEq)]
struct Notebook {
    origin: String,
    token: Zeroizing<String>,
}

#[derive(PartialEq)]
struct Instance {
    uuid: String,
    pod: Option<String>,
    endpoint: String,
    notebook: Option<Notebook>,
}

fn mapping<'a>(row: &'a Value, title: &str) -> Option<&'a str> {
    let mut rows = row["server_map"]
        .as_array()?
        .iter()
        .filter(|m| m["title"] == title);
    let item = rows.next()?;
    if rows.next().is_some()
        || item["port_type"] != "http"
        || item
            .get("protocol")
            .is_some_and(|protocol| protocol != "tcp")
    {
        return None;
    }
    item["url"].as_str()
}

// Accept the observed platform shape only. Reject even URL-normalized path tricks.
fn origin(raw: &str) -> Option<String> {
    let host = raw.strip_prefix("https://")?;
    let host = host.strip_suffix(":443").unwrap_or(host);
    let (node, region) = host.strip_suffix(".chenyu.cn")?.split_once('.')?;
    let label = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    if !(32..=40).contains(&node.len())
        || !node.bytes().all(label)
        || !(1..=63).contains(&region.len())
        || region.starts_with('-')
        || region.ends_with('-')
        || !region.bytes().all(|b| label(b) || b == b'-')
    {
        return None;
    }
    Some(format!("https://{host}"))
}

fn notebook(raw: &str, endpoint: &str) -> Option<Notebook> {
    let (base, query) = raw.split_once("/lab?")?;
    let root = origin(base)?;
    if root == endpoint
        || root.split_once('.')?.1 != endpoint.split_once('.')?.1
        || query.contains(['#', '&', '?'])
        || !query.starts_with("token=")
    {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    let token = Zeroizing::new(url.query_pairs().next()?.1.into_owned());
    if !(8..=512).contains(&token.len())
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
    {
        return None;
    }
    Some(Notebook {
        origin: root,
        token,
    })
}

fn identifier(row: &Value) -> Option<&str> {
    row["instance_uuid"].as_str().filter(|s| {
        (8..=96).contains(&s.len())
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    })
}

impl Instance {
    fn parse(row: &Value) -> Option<Self> {
        if row["status"] != 2 {
            return None;
        }
        let uuid = identifier(row)?.to_owned();
        let raw = mapping(row, "WebUI")?;
        let endpoint = origin(raw.strip_suffix('/').unwrap_or(raw))?;
        let notebook = mapping(row, "Jupyter").and_then(|raw| notebook(raw, &endpoint));
        Some(Self {
            uuid,
            pod: row["pod_uuid"].as_str().map(str::to_owned),
            endpoint,
            notebook,
        })
    }
    fn choice(&self) -> String {
        hex::encode(Sha256::digest(format!("{}\n{}", self.uuid, self.endpoint)))
    }
    fn option(&self) -> Value {
        json!({"choice":self.choice(),"label":format!("实例尾号 {}",&self.uuid[self.uuid.len()-6..])})
    }
    async fn verify(&self, http: &Client) -> Result<bool> {
        let res = http
            .get(format!("{}/api/compute/info", self.endpoint))
            .send()
            .await
            .map_err(|_| STARTING)?;
        if gateway_waiting(res.status().as_u16()) {
            return Ok(false);
        }
        if res.status().is_server_error() {
            return Err(STARTING.into());
        }
        let info = small_json(res).await.ok_or(NOT_STUDIO)?;
        if info["protocol"] != compute::PROTOCOL
            || info["authRequired"] != true
            || info["authenticated"] != false
        {
            return Err(NOT_STUDIO.into());
        }
        let health = http
            .get(format!("{}/api/health", self.endpoint))
            .send()
            .await
            .map_err(|_| STARTING)?;
        if gateway_waiting(health.status().as_u16()) {
            return Ok(false);
        }
        if health.status().is_server_error() {
            return Err(STARTING.into());
        }
        if health.status() != 401 {
            return Err(NOT_STUDIO.into());
        }
        Ok(true)
    }
    // Only the product's own, per-boot Studio pairing file, via the owner's
    // authenticated Contents API. No arbitrary paths, kernels or redirects.
    async fn pair(&self, api_key: &str) -> Result<Zeroizing<String>> {
        let nt = self.notebook.as_ref().ok_or(NO_NOTEBOOK)?;
        if nt.token.as_str() == api_key {
            return Err(PAIR_INVALID.into());
        }
        let http = client().map_err(|_| PAIR_NETWORK)?;
        let url = format!("{}/api/contents/{ACCESS}?content=1&format=text", nt.origin);
        let anon = http.get(&url).send().await.map_err(|_| PAIR_NETWORK)?;
        check_pair_status(anon.status().as_u16(), false)?;
        let mut auth = header::HeaderValue::from_str(&format!("token {}", nt.token.as_str()))
            .map_err(|_| PAIR_INVALID)?;
        auth.set_sensitive(true);
        let res = http
            .get(url)
            .header(header::AUTHORIZATION, auth)
            .send()
            .await
            .map_err(|_| PAIR_NETWORK)?;
        check_pair_status(res.status().as_u16(), true)?;
        let pass = access_value(small_json(res).await.ok_or(PAIR_INVALID)?).ok_or(PAIR_INVALID)?;
        if pass.as_str() == api_key || pass.as_str() == nt.token.as_str() {
            return Err(PAIR_INVALID.into());
        }
        Ok(pass)
    }
}

async fn small_json(mut res: reqwest::Response) -> Option<Value> {
    if res.status() != 200
        || !res
            .headers()
            .get(header::CONTENT_TYPE)?
            .to_str()
            .ok()?
            .split(';')
            .next()?
            .trim()
            .eq_ignore_ascii_case("application/json")
    {
        return None;
    }
    let mut bytes = Zeroizing::new(Vec::new());
    while let Some(chunk) = res.chunk().await.ok()? {
        if bytes.len() + chunk.len() > 8192 {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).ok()
}
fn access_value(mut value: Value) -> Option<Zeroizing<String>> {
    if value["type"] != "file" || value["format"] != "text" || value["path"] != ACCESS {
        return None;
    }
    let Value::String(text) = value["content"].take() else {
        return None;
    };
    let raw = Zeroizing::new(text);
    if raw.len() > 2048 {
        return None;
    }
    let key = raw.lines().rev().find(|v| !v.trim().is_empty())?.trim();
    (key.len() == 43
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)))
    .then(|| Zeroizing::new(key.to_string()))
}

#[derive(Default)]
struct Inventory {
    total: Option<u64>,
    ids: HashSet<String>,
    // Missing order metadata must not prevent a manual connection, but cannot prove
    // that a second rental is safe. Include stopped and transitioning instances.
    states: HashSet<(String, String, i64)>,
    running: Vec<Instance>,
}
impl Inventory {
    fn add(&mut self, data: &Value) -> Result<bool> {
        let total = data["total"].as_u64().ok_or(NETWORK)?;
        if total > 1000 || self.total.replace(total).is_some_and(|n| total != n) {
            return Err(CHANGED.into());
        }
        if total == 0 && data.get("instance_list").is_some_and(Value::is_null) {
            return Ok(true);
        }
        let rows = data["instance_list"].as_array().ok_or(NETWORK)?;
        if rows.is_empty() && total != 0 {
            return Err(CHANGED.into());
        }
        for row in rows {
            let id = identifier(row).ok_or(CHANGED)?;
            if !self.ids.insert(id.to_string()) || self.ids.len() as u64 > total {
                return Err(CHANGED.into());
            }
            if let (Some(pod), Some(status)) = (row["pod_uuid"].as_str(), row["status"].as_i64()) {
                self.states.insert((id.to_owned(), pod.to_owned(), status));
            }
            if let Some(instance) = Instance::parse(row) {
                self.running.push(instance);
            }
        }
        Ok(self.ids.len() as u64 == total)
    }
    async fn load(http: &Client, key: &str) -> Result<Self> {
        let mut inventory = Self::default();
        for page in 1..=10 {
            let reply = platform_get(
                http,
                key,
                &format!("instance/list?page={page}&page_size=100"),
            )
            .await?;
            if inventory.add(&reply["data"])? {
                return Ok(inventory);
            }
        }
        Err(CHANGED.into())
    }
}

// Existing V12 store installations can boot before WebUI has a URL. This
// identifier only selects an already-owned row. It never authorizes a rental.
const V12_STORE: &str = "1960d997e24e44399108af8f70464e93";
fn boot_choice(id: &str) -> String {
    hex::encode(Sha256::digest(format!("cy:boot:{V12_STORE}:{id}")))
}
impl Inventory {
    fn starting(&self, selection: &str) -> Result<Option<String>> {
        if selection.is_empty() && !self.running.is_empty() {
            return Ok(None);
        }
        let mut pending = self
            .states
            .iter()
            .filter(|(id, pod, status)| {
                pod == V12_STORE
                    && (matches!(status, 0 | 1 | 24 | 27)
                        || (*status == 2 && !self.running.iter().any(|r| r.uuid == *id)))
            })
            .map(|(id, _, _)| boot_choice(id))
            .filter(|v| selection.is_empty() || v == selection);
        let first = pending.next();
        if pending.next().is_some() {
            return Err("多台晨羽实例正在启动，请等服务就绪后选择实例。".into());
        }
        Ok(first)
    }
    fn resolve_boot(&self, selection: &str) -> Option<String> {
        self.running
            .iter()
            .find(|r| r.pod.as_deref() == Some(V12_STORE) && boot_choice(&r.uuid) == selection)
            .map(Instance::choice)
    }
}

enum Discovery {
    Choose(Value),
    Waiting,
    Ready(Instance, Zeroizing<String>),
}

fn select(inventory: &mut Inventory, selection: &str, resume: bool) -> Result<Option<Value>> {
    if resume && (selection.is_empty() || inventory.running.len() != 1) {
        return Err(CHANGED.into());
    }
    if !selection.is_empty() {
        inventory.running.retain(|r| r.choice() == selection);
        if inventory.running.len() != 1 {
            return Err(CHANGED.into());
        }
    }
    match inventory.running.len() {
        0 if inventory.ids.is_empty() => Err(NONE.into()),
        0 => Err(STARTING.into()),
        1 => Ok(None),
        _ => Ok(Some(
            json!({"kind":"choose","options":inventory.running.iter().map(Instance::option).collect::<Vec<_>>()}),
        )),
    }
}

async fn discover(
    http: &Client,
    key: &str,
    selection: &mut String,
    resume: bool,
) -> Result<Discovery> {
    let mut inventory = Inventory::load(http, key).await?;
    if !resume {
        if let Some(pending) = inventory.starting(selection)? {
            *selection = pending;
            return Ok(Discovery::Waiting);
        }
    }
    let resolved = if resume {
        None
    } else {
        inventory.resolve_boot(selection)
    };
    let requested = resolved.as_deref().unwrap_or(selection);
    if let Some(options) = select(&mut inventory, requested, resume)? {
        return Ok(Discovery::Choose(options));
    }
    let instance = inventory.running.pop().ok_or(CHANGED)?;
    if resolved.is_none() {
        *selection = instance.choice();
    }
    let info = platform_get(
        http,
        key,
        &format!("instance/info?instance_uuid={}", instance.uuid),
    )
    .await?;
    if Instance::parse(&info["data"]).as_ref() != Some(&instance) {
        return Err(CHANGED.into());
    }
    if !instance.verify(&client()?).await? {
        return Ok(Discovery::Waiting);
    }
    *selection = instance.choice();
    let password = instance.pair(key).await?;
    Ok(Discovery::Ready(instance, password))
}

pub(super) async fn connect(
    paths: &AppPaths,
    base: &str,
    key: &str,
    payload: &Value,
    resume: bool,
) -> Result<Value> {
    connect_inner(paths, base, key, payload, resume, None).await
}

pub(super) async fn connect_created(
    paths: &AppPaths,
    base: &str,
    key: &str,
    payload: &Value,
    created: deploy::Created,
) -> Result<Value> {
    connect_inner(paths, base, key, payload, false, Some(created)).await.map_err(|error| {
        if error == CHANGED || error == NONE || error == STARTING || error == NETWORK {
            "晨羽已受理，可能正在计费。请在控制台确认状态，稍后点「连接晨羽智云」重试，不会重复下单。".to_string()
        } else { error }
    })
}

fn pin_connection(
    data: &mut Value,
    instance: &Instance,
    created: Option<&deploy::Created>,
    pending: Option<&str>,
) -> Result<()> {
    let expected = if let Some(order) = created {
        if instance.pod.as_deref() != Some(order.pod.as_str())
            || instance.choice() != order.choice
            || pending.is_some_and(|build| build != order.build)
        {
            return Err("晨羽已受理，应用来源发生变化。请到控制台核对计费和版本。".into());
        }
        Some(order.build.as_str())
    } else {
        // A start can outlive the polling window or the desktop process.
        pending
    };
    if let Some(build) = expected {
        data["expectedBuild"] = Value::String(build.to_owned());
        data["expectedProvider"] = Value::String("chenyu".into());
    }
    Ok(())
}

fn waiting_choice(selection: &str, payload: &Value, resume: bool, created: bool) -> Option<Value> {
    (!resume
        && !created
        && payload["key"].is_null()
        && payload["projectId"].is_null()
        && super::valid_choice(selection))
    .then(|| json!({"kind":"waiting","choice":selection}))
}

async fn connect_inner(
    paths: &AppPaths,
    base: &str,
    key: &str,
    payload: &Value,
    resume: bool,
    created: Option<deploy::Created>,
) -> Result<Value> {
    use tokio::time::{timeout_at, Duration, Instant};
    if !payload["password"].is_null() || (resume && !payload["projectId"].is_null()) {
        return Err(AUTH.into());
    }
    let http = client()?;
    let mut selection = match &created {
        Some(order) => order.choice.clone(),
        None => payload["choice"].as_str().unwrap_or_default().to_owned(),
    };
    if !resume && created.is_none() && selection.is_empty() && payload["key"].is_null() {
        let version = payload["version"].as_str().unwrap_or("auto");
        if let Some(quote) = deploy::offer(&http, &paths.data_dir, key, version).await? {
            return Ok(quote);
        }
    }
    let deadline = Instant::now() + Duration::from_secs(if resume { 12 } else { 36 });
    let mut rejected = Vec::<Zeroizing<String>>::new();
    for delay in DELAYS {
        // Limit read-only discovery, never cancel an in-flight project copy.
        let ready = timeout_at(deadline, async {
            tokio::time::sleep(Duration::from_secs(delay)).await;
            discover(&http, key, &mut selection, resume).await
        })
        .await
        .map_err(|_| STARTING)?;
        let (instance, password) = match ready {
            Ok(Discovery::Choose(options)) => return Ok(options),
            Ok(Discovery::Waiting) => {
                if let Some(waiting) =
                    waiting_choice(&selection, payload, resume, created.is_some())
                {
                    return Ok(waiting);
                }
                continue;
            }
            Ok(Discovery::Ready(instance, pass)) => (instance, pass),
            Err(e) if e == STARTING || e == NETWORK => continue,
            Err(e) => return Err(e),
        };
        if rejected.contains(&password) {
            continue;
        }
        let mut data = json!({"endpoint":instance.endpoint,"password":password.as_str(),
            "key":payload["key"],"projectId":payload["projectId"],"chenyuChoice":selection});
        let guard = deploy::guard(&paths.data_dir, key);
        let pending = deploy::pending_build(&guard, &instance);
        pin_connection(&mut data, &instance, created.as_ref(), pending.as_deref())?;
        match compute::control(paths, base, "connect", data).await {
            Ok(next) => {
                if pending.is_some() {
                    let _ = std::fs::remove_file(guard);
                }
                return Ok(json!({"kind":"connected","projectId":next.get("projectId")}));
            }
            // Only a 401 at login can be retried. Never replay a project transfer.
            Err(e) if e == compute::BAD_PASSWORD => rejected.push(password),
            Err(e) => return Err(e),
        }
    }
    Err(STARTING.into())
}

#[cfg(test)]
mod tests;
