// Suifeng Studio: privileged Windows-only control plane. No web dispatch.
pub(crate) mod vault;
use crate::compute;
use reqwest::Client;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{path::Path, time::Duration};
use tokio::sync::Mutex;
use vault::Vault;
use zeroize::Zeroizing;
const API: &str = "https://api.xiangongyun.com/open";
mod orders;
mod planning;
use orders::{Decision, QUOTES};
use planning::*;
const NAME: &str = "Suifeng-Studio-v1";
const GPU: &str = "NVIDIA GeForce RTX 4090";
const MAX_ATTEMPTS: usize = 4;
const AUTH: &str = "访问令牌无效或已过期，请在系统设置中更换。";
const NETWORK: &str = "无法确认仙宫云响应，请检查网络后重试。";
const UNKNOWN: &str = "未能确认订单状态。请先在仙宫云控制台核对实例和费用，软件不会重复下单。";
const PAIR: &str =
    "实例尚未提供安全配对服务。请确认镜像版本和启动状态，已开机的 GPU 可能仍在计费。";
const LEGACY: &str = "当前镜像尚未启用一键接入，已停止开机和部署。请等待适配版镜像。";
static OP: Mutex<()> = Mutex::const_new(());
type R<T> = Result<T, String>;
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn valid_id(id: &str) -> bool {
    (8..=32).contains(&id.len())
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
}
fn endpoint(id: &str, port: u16) -> String {
    format!("https://{id}-{port}.container.x-gpu.com")
}
fn trusted_url(raw: &str, id: &str, port: u16) -> bool {
    if !valid_id(id) {
        return false;
    }
    let root = endpoint(id, port);
    let Some(tail) = raw.strip_prefix(&root) else {
        return false;
    };
    let path = tail.strip_prefix(":443").unwrap_or(tail);
    matches!(path, "" | "/")
        || (port == 8888 && matches!(path, "/lab" | "/lab/" | "/tree" | "/tree/"))
}
// The API sometimes repeats the dedicated value on the 8888 root. Match the
// raw suffix exactly, then discard the whole URL. No query goes to the network.
fn pairing_target(row: &Value, platform: &str) -> R<String> {
    let id = text(row, "id");
    let key = text(row, "jupyter_token");
    if !(32..=256).contains(&key.len())
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._~-".contains(&b))
        || key == platform
        || !trusted_url(text(row, "web_url"), id, 80)
    {
        return Err(PAIR.into());
    }
    let raw = text(row, "jupyter_url");
    let root = endpoint(id, 8888);
    if !trusted_url(raw, id, 8888)
        && raw
            .strip_prefix(&root)
            .and_then(|v| v.strip_prefix("/?token="))
            != Some(key)
    {
        return Err(PAIR.into());
    }
    Ok(format!("{root}/suifeng-pair/v1/code"))
}
fn token_from(input: &str) -> R<Zeroizing<String>> {
    let t = input.trim();
    let t = t.strip_prefix("Bearer ").unwrap_or(t).trim();
    if !(12..=2048).contains(&t.len()) || !t.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(AUTH.into());
    }
    Ok(Zeroizing::new(t.to_owned()))
}
fn no_capacity(data: &Value) -> bool {
    let msg = text(data, "msg");
    data["code"] == 1000
        && [
            "可用GPU不足",
            "可用 GPU 不足",
            "GPU库存不足",
            "GPU 库存不足",
            "暂无可用GPU",
            "暂无可用 GPU",
            "没有可用的GPU",
            "没有可用的 GPU",
        ]
        .iter()
        .any(|s| msg.contains(s))
}
fn parse_reply(v: Value) -> R<Value> {
    if matches!(v["code"].as_i64(), Some(401 | 403 | 1002)) {
        return Err(AUTH.into());
    }
    if v["success"] == false || !matches!(v["code"].as_i64(), Some(0 | 200)) {
        if no_capacity(&v) {
            return Err("no_capacity".into());
        }
        return Err("仙宫云未接受请求，请检查账户权限、余额或实例状态。".into());
    }
    Ok(v.get("data").cloned().unwrap_or(Value::Null))
}
fn identity(row: &Value) -> R<String> {
    let id = text(row, "id");
    let created = row["create_timestamp"]
        .as_u64()
        .filter(|n| *n > 0)
        .ok_or(UNKNOWN)?;
    if !valid_id(id)
        || !valid_image(text(row, "image_id"))
        || text(row, "data_center_name") != "浙江一区"
    {
        return Err("实例来源或区域与当前镜像不一致，请在控制台核对。".into());
    }
    Ok(format!("{id}:{created}:{}:浙江一区", text(row, "image_id")))
}
fn gateway_ready(headers: &reqwest::header::HeaderMap, info: &Value) -> bool {
    headers.get_all("x-suifeng-pair").iter().count() == 1
        && headers.get("x-suifeng-pair").is_some_and(|v| v == "1")
        && info["protocol"] == compute::PROTOCOL
        && info["authRequired"] == true
        && info["authenticated"] == false
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Ticket {
    code: String,
    protocol: String,
    audience: String,
    instance_id: String,
    expires_in: u64,
}
fn pair_code(raw: &[u8], id: &str) -> R<Zeroizing<String>> {
    let v: Ticket = serde_json::from_slice(raw).map_err(|_| PAIR)?;
    let code = Zeroizing::new(v.code);
    if v.protocol != "suifeng-pair/1"
        || v.audience != "desktop"
        || v.instance_id != id
        || v.expires_in != 90
        || !code.strip_prefix("sfd1.").is_some_and(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        })
    {
        return Err(PAIR.into());
    }
    Ok(code)
}
struct Platform {
    http: Client,
    token: Zeroizing<String>,
    #[cfg(test)]
    replies: Option<std::sync::Mutex<std::collections::VecDeque<(String, R<Value>)>>>,
}
impl Platform {
    fn isolated_client() -> R<Client> {
        Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| NETWORK.to_string())
    }
    fn new(token: Zeroizing<String>) -> R<Self> {
        Ok(Self {
            http: Self::isolated_client()?,
            token,
            #[cfg(test)]
            replies: None,
        })
    }
    async fn call(&self, path: &str, body: Option<Value>) -> R<Value> {
        #[cfg(test)]
        if let Some(q) = &self.replies {
            let (expected, reply) = q
                .lock()
                .unwrap()
                .pop_front()
                .expect("unexpected platform call");
            assert_eq!(path, expected);
            return reply;
        }
        let url = format!("{API}/{path}");
        let req = if let Some(body) = body {
            self.http.post(url).json(&body)
        } else {
            self.http.get(url)
        };
        let mut resp = req
            .bearer_auth(self.token.as_str())
            .send()
            .await
            .map_err(|_| NETWORK)?;
        if matches!(resp.status().as_u16(), 401 | 403) {
            return Err(AUTH.into());
        }
        if !resp.status().is_success() {
            return Err(NETWORK.into());
        }
        let mut bytes = Zeroizing::new(Vec::new());
        while let Some(chunk) = resp.chunk().await.map_err(|_| NETWORK)? {
            if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
                return Err(NETWORK.into());
            }
            bytes.extend_from_slice(&chunk);
        }
        parse_reply(serde_json::from_slice(&bytes).map_err(|_| NETWORK)?)
    }
    async fn list(&self) -> R<Vec<Value>> {
        inventory(self.call("instances", None).await?)
    }
    // Bind only after a successful Studio login. No account, address or credential
    // is persisted in the portable data folder.
    fn binding(&self, row: &Value) -> R<String> {
        let mut hash = Sha256::new();
        hash.update(b"suifeng-xgc-pair-v1\0");
        hash.update(self.token.as_bytes());
        hash.update([0]);
        hash.update(identity(row)?.as_bytes());
        Ok(hex::encode(hash.finalize()))
    }
    fn is_bound(&self, guard: &Path, row: &Value) -> bool {
        self.binding(row).is_ok_and(|expected| {
            std::fs::read_to_string(guard.with_extension("bound")).is_ok_and(|v| v == expected)
        })
    }
    // Re-read the authenticated list so the identity and both URLs come from one record.
    async fn same_instance(&self, id: &str) -> R<Value> {
        if !valid_id(id) {
            return Err(UNKNOWN.into());
        }
        self.list()
            .await?
            .into_iter()
            .find(|r| text(r, "id") == id)
            .ok_or_else(|| UNKNOWN.into())
    }
    async fn pair(&self, row: &Value) -> R<(String, Zeroizing<String>)> {
        let id = text(row, "id");
        let target = pairing_target(row, &self.token)?;
        let key = text(row, "jupyter_token");
        let mut hdr =
            reqwest::header::HeaderValue::from_str(&format!("token {key}")).map_err(|_| PAIR)?;
        hdr.set_sensitive(true);
        let mut res = Self::isolated_client()?
            .post(target)
            .header(reqwest::header::AUTHORIZATION, hdr)
            .json(&json!({"protocol":"suifeng-pair/1","audience":"desktop","instanceId":id}))
            .send()
            .await
            .map_err(|_| PAIR)?;
        let header = |name: &str| {
            res.headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
        };
        if res.status() != 200
            || !header("content-type")
                .split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json")
            || !header("cache-control")
                .split(',')
                .any(|s| s.trim().eq_ignore_ascii_case("no-store"))
        {
            return Err(PAIR.into());
        }
        let mut data = Zeroizing::new(Vec::new());
        while let Some(chunk) = res.chunk().await.map_err(|_| PAIR)? {
            if data.len() + chunk.len() > 1024 {
                return Err(PAIR.into());
            }
            data.extend_from_slice(&chunk);
        }
        Ok((endpoint(id, 80), pair_code(&data, id)?))
    }
    async fn sleep(&self, seconds: u64) {
        #[cfg(test)]
        if self.replies.is_some() {
            return;
        }
        tokio::time::sleep(Duration::from_secs(seconds)).await;
    }
}
#[tauri::command]
pub async fn xgc_control(
    state: tauri::State<'_, crate::commands::AppState>,
    action: String,
    mut payload: Value,
) -> R<Value> {
    let _lock = OP
        .try_lock()
        .map_err(|_| "正在处理仙宫云请求，请勿重复操作。")?;
    if matches!(action.as_str(), "save" | "clear" | "release") {
        QUOTES.clear()
    }
    let vault = Vault::new("Suifeng.TELA.Studio/XGC/v1");
    let current = compute::control(
        &state.paths,
        &state.media_server.base_url,
        "status",
        Value::Null,
    )
    .await?;
    match action.as_str() {
        "status" => return Ok(json!({"configured":vault.read()?.is_some()})),
        "save" | "clear" if !current.is_null() => {
            return Err("请先切回本地再更换或移除令牌。".into())
        }
        "clear" => {
            vault.clear()?;
            return Ok(json!({"configured":false}));
        }
        "save" => {
            let Some(Value::String(input)) = payload.get_mut("token").map(Value::take) else {
                return Err(AUTH.into());
            };
            let raw = Zeroizing::new(input);
            let api = Platform::new(token_from(&raw)?)?;
            let check = api.call("instances", None).await?;
            if !check["list"].is_array() {
                return Err(NETWORK.into());
            }
            vault.write(&api.token)?;
            return Ok(json!({"configured":true}));
        }
        "connect" | "release" => {}
        _ => return Err("未知操作".into()),
    }
    let token = vault
        .read()?
        .ok_or("请先在系统设置中保存仙宫云访问令牌。")?;
    let api = Platform::new(token)?;
    let data = payload.as_object().ok_or(NETWORK)?;
    let key = data.get("key").cloned().unwrap_or(Value::Null);
    if current["base"].as_str().and_then(|v| v.rsplit('/').next()) != key.as_str() {
        return Err("算力状态已变更，请刷新后重试。".into());
    }
    let guard = state.paths.data_dir.join("xgc.pending");
    if action == "release" {
        let row = api
            .list()
            .await?
            .into_iter()
            .find(|r| current["endpoint"] == endpoint(text(r, "id"), 80))
            .ok_or("没有找到正在使用的实例。")?;
        let id = text(&row, "id");
        if !managed(&row)
            || !crate::catalog::is_unreserved_xgc(text(&row, "image_id"))
            || text(&row, "status") != "running"
            || current["endpoint"] != endpoint(id, 80)
            || !api.is_bound(&guard, &row)
            || payload["confirmed"] != true
        {
            return Err("仅支持释放当前已连接、由随风创建的专属实例。请到控制台核对。".into());
        }
        compute::check_idle(&key).await?;
        api.call("instance/shutdown_release_gpu", Some(json!({"id":id})))
            .await
            .map_err(|_| "释放请求结果未确认，请到控制台核对计费状态。")?;
        for _ in 0..25 {
            api.sleep(3).await;
            let r = api.same_instance(id).await?;
            // gpu_used describes the configured GPU count, including on a retained disk.
            if text(&r, "status") == "shutdown" && r["retain"] == true && api.is_bound(&guard, &r) {
                compute::control(
                    &state.paths,
                    &state.media_server.base_url,
                    "disconnect",
                    json!({"key":key}),
                )
                .await?;
                return Ok(json!({"kind":"released"}));
            }
        }
        return Err("关机仍未确认，请到控制台查看 GPU 和磁盘计费状态。".into());
    }
    let result = api
        .acquire(&payload, &current, &guard, &QUOTES, || {
            crate::catalog::read(&state.paths.data_dir)
        })
        .await?;
    let (row, expected) = match result {
        Decision::Quote(value) => return Ok(value),
        Decision::Choose(options) => return Ok(json!({"kind":"choose","options":options})),
        Decision::NoCard => return Ok(json!({"kind":"noCard","attempts":MAX_ATTEMPTS})),
        Decision::Ready(row, build) => (row, build),
    };
    let existing_only = payload["existingOnly"] == true;
    let verify_source = || -> R<()> {
        let catalog = crate::catalog::read(&state.paths.data_dir)?;
        if existing_only {
            let build = catalog.deploy(expected.as_deref().ok_or(LEGACY)?)?;
            if !build.permits_running(&row) {
                return Err(CHANGED.into());
            }
        } else if !catalog.can_connect_xgc(text(&row, "image_id")) {
            return Err(LEGACY.into());
        }
        Ok(())
    };
    verify_source()?;
    let (url, password, binding) = pair_running(&api, &row, &current).await?;
    if existing_only {
        // Pairing may wait for the gateway. Recheck revocation before login;
        // compute::control also checks authenticated buildId and modelSet.
        verify_source()?;
    }
    let next=compute::control(&state.paths,&state.media_server.base_url,"connect",
        json!({"key":key,"endpoint":url,"password":password.as_str(),"projectId":data.get("projectId"),"expectedBuild":expected,"expectedProvider":"xgc"})).await?;
    if !existing_only {
        api.finish_order(&row, &guard);
        // Failure to persist disables managed restart/release, never repeat login or upload.
        let _ = std::fs::write(guard.with_extension("bound"), binding);
    }
    Ok(json!({"kind":"connected","projectId":next.get("projectId")}))
}

async fn pair_running(
    api: &Platform,
    row: &Value,
    current: &Value,
) -> R<(String, Zeroizing<String>, String)> {
    let id = text(row, "id");
    if text(row, "status") != "running" {
        return Err(PAIR.into());
    }
    pairing_target(row, &api.token)?;
    if !current.is_null() && current["endpoint"] != endpoint(id, 80) {
        return Err("当前实例与账号不匹配，请先切回本地。".into());
    }
    // Wait for the signed-in service to finish booting. No retry of mutations or uploads.
    let root = endpoint(id, 80);
    let studio = Platform::isolated_client()?;
    let mut ready = false;
    for attempt in 0..10 {
        if attempt > 0 {
            api.sleep(3).await
        }
        if let Ok(r) = studio.get(format!("{root}/api/compute/info")).send().await {
            if r.status() == 200 {
                let headers = r.headers().clone();
                let info = compute::read_json(r).await.map_err(|_| PAIR)?;
                if !gateway_ready(&headers, &info) {
                    return Err(PAIR.into());
                }
                ready = true;
                break;
            }
        }
    }
    if !ready {
        return Err(PAIR.into());
    }
    let health = studio
        .get(format!("{root}/api/health"))
        .send()
        .await
        .map_err(|_| PAIR)?;
    if health.status() != 401 {
        return Err(PAIR.into());
    }
    let fresh = api.same_instance(id).await?;
    if identity(&fresh)? != identity(row)? || text(&fresh, "status") != "running" {
        return Err(UNKNOWN.into());
    }
    let binding = api.binding(&fresh)?;
    let (url, password) = api.pair(&fresh).await?;
    Ok((url, password, binding))
}
#[cfg(test)]
mod tests;
