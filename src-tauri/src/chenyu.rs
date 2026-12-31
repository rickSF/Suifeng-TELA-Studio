// Windows only. Discovery, resume and saving a key never submit orders.
mod discovery;
// Do not forward SSH or platform credentials to a WebUI or a Studio instance.
use crate::xgc::vault::Vault;
use reqwest::Client;
use serde_json::{json, Value};
use std::time::Duration;
use tokio::sync::Mutex;
use zeroize::Zeroizing;

const API: &str = "https://www.chenyu.cn/api/open/v2";
const AUTH: &str = "请检查晨羽智云 API Key 和访问权限。";
const NETWORK: &str = "暂时无法获取晨羽智云信息，请稍后再试。";
const TARGET: &str = "Suifeng.TELA.Studio/ChenYu/v1";
static LOCK: Mutex<()> = Mutex::const_new(());

fn normalize(raw: &str) -> Result<Zeroizing<String>, String> {
    let key = raw.trim();
    if !key.starts_with("sk-")
        || !(12..=2048).contains(&key.len())
        || !key.bytes().all(|c| c.is_ascii_graphic())
    {
        return Err(AUTH.into());
    }
    Ok(Zeroizing::new(key.to_string()))
}

// A listed GPU is not a reservation. Return only a display name and an hourly reference price.
fn prices(reply: &Value) -> Result<Vec<Value>, String> {
    if reply["code"] != 0 {
        return Err(AUTH.into());
    }
    let items = reply["data"]["gpu_list"].as_array().ok_or(NETWORK)?;
    let mut rows = Vec::new();
    for item in items {
        if item["status"] != 1 {
            continue;
        }
        let name = item["gpu_name"].as_str().ok_or(NETWORK)?.trim();
        let hour = &item["price"]["hour"];
        let rate = hour
            .as_f64()
            .or_else(|| hour.as_str()?.parse::<f64>().ok())
            .ok_or(NETWORK)?;
        if name.is_empty()
            || name.len() > 96
            || name.contains(char::is_control)
            || !rate.is_finite()
            || rate <= 0.0
        {
            return Err(NETWORK.into());
        }
        rows.push(json!({"name":name,"hour":rate}));
    }
    Ok(rows)
}

fn client() -> Result<Client, String> {
    Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| NETWORK.to_owned())
}
async fn platform_get(http: &Client, key: &str, path: &str) -> Result<Value, String> {
    let response = http
        .get(format!("{API}/{path}"))
        .bearer_auth(key)
        .send()
        .await
        .map_err(|_| NETWORK)?;
    let reply = read_response(response).await?;
    if reply["code"] != 0 {
        return Err(AUTH.into());
    }
    Ok(reply)
}

async fn read_response(mut response: reqwest::Response) -> Result<Value, String> {
    match response.status().as_u16() {
        200 => {}
        401 | 403 => return Err(AUTH.into()),
        429 => return Err("查询过于频繁，请稍后再试。".into()),
        _ => return Err(NETWORK.into()),
    }
    let mut bytes = Zeroizing::new(Vec::new());
    while let Some(part) = response.chunk().await.map_err(|_| NETWORK)? {
        if bytes.len() + part.len() > 4 * 1024 * 1024 {
            return Err(NETWORK.into());
        }
        bytes.extend_from_slice(&part);
    }
    let reply: Value = serde_json::from_slice(&bytes).map_err(|_| NETWORK)?;
    Ok(reply)
}
async fn offers(key: &str) -> Result<Vec<Value>, String> {
    prices(&platform_get(&client()?, key, "gpu/list").await?)
}

// A per-kit, single-use fingerprint, never a key, URL, cookie or login secret.
fn valid_choice(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
pub(crate) fn remember(dir: &std::path::Path, choice: Option<&str>) {
    let file = dir.join("chenyu.resume");
    let _ = std::fs::remove_file(&file);
    if let Some(id) = choice.filter(|id| valid_choice(id)) {
        use std::io::Write;
        if let Ok(mut f) = std::fs::File::create_new(file) {
            let _ = f.write_all(id.as_bytes());
        }
    }
}
fn take_choice(dir: &std::path::Path) -> Option<String> {
    let file = dir.join("chenyu.resume");
    let meta = file.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() != 64 {
        return None;
    }
    let id = std::fs::read_to_string(&file).ok()?;
    std::fs::remove_file(&file).ok()?;
    valid_choice(&id).then_some(id)
}

#[tauri::command]
pub async fn chenyu_control(
    state: tauri::State<'_, crate::commands::AppState>,
    action: String,
    mut payload: Value,
) -> Result<Value, String> {
    let vault = Vault::new(TARGET);
    if action == "status" {
        return Ok(json!({"configured":vault.read()?.is_some()}));
    }
    let _lock = LOCK.try_lock().map_err(|_| "晨羽智云正在查询，请稍候。")?;
    let current = crate::compute::control(
        &state.paths,
        &state.media_server.base_url,
        "status",
        Value::Null,
    )
    .await?;
    match action.as_str() {
        "save" | "clear" if !current.is_null() => Err("请先切回本地再管理晨羽 API Key。".into()),
        "resume" => {
            if !current.is_null() {
                return Ok(Value::Null);
            }
            let Some(id) = take_choice(&state.paths.data_dir) else {
                return Ok(Value::Null);
            };
            let Some(key) = vault.read()? else {
                return Ok(Value::Null);
            };
            discovery::connect(
                &state.paths,
                &state.media_server.base_url,
                &key,
                &json!({"choice":id}),
                true,
            )
            .await
        }
        "connect" | "deploy" => {
            if current["base"].as_str().and_then(|s| s.rsplit('/').next())
                != payload["key"].as_str()
                || (!current.is_null() && current["provider"] != "chenyu")
            {
                return Err("请先切回本地或刷新算力状态。".into());
            }
            let key = vault.read()?.ok_or("请先保存晨羽智云 API Key。")?;
            if action == "deploy" {
                if !current.is_null()
                    || !payload["choice"].is_null()
                    || !payload["password"].is_null()
                {
                    return Err("已有连接，请重新核对算力状态。".into());
                }
                let ticket = payload["ticket"].as_str().ok_or(NETWORK)?;
                let version = payload["version"].as_str().unwrap_or("auto");
                let created =
                    discovery::deploy::submit(&state.paths.data_dir, &key, ticket, version).await?;
                return discovery::connect_created(
                    &state.paths,
                    &state.media_server.base_url,
                    &key,
                    &payload,
                    created,
                )
                .await;
            }
            discovery::connect(
                &state.paths,
                &state.media_server.base_url,
                &key,
                &payload,
                false,
            )
            .await
        }
        "clear" => {
            vault.clear()?;
            remember(&state.paths.data_dir, None);
            Ok(json!({"configured":false}))
        }
        "save" | "prices" => {
            let key = if action == "save" {
                let Some(Value::String(input)) = payload.get_mut("token").map(Value::take) else {
                    return Err(AUTH.into());
                };
                normalize(&Zeroizing::new(input))?
            } else {
                vault.read()?.ok_or(AUTH)?
            };
            if action == "save" {
                let check =
                    platform_get(&client()?, &key, "instance/list?page=1&page_size=1").await?;
                if !check["data"]["total"].is_u64() {
                    return Err(NETWORK.into());
                }
                remember(&state.paths.data_dir, None);
                vault.write(&key)?;
                return Ok(json!({"configured":true}));
            }
            let rows = offers(&key).await?;
            Ok(json!({"configured":true, "rows":rows}))
        }
        _ => Err("不支持的晨羽操作。".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resume_is_single_use_and_cleared_by_switch() {
        let dir = std::env::temp_dir().join(format!("tela-resume-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let id = "b".repeat(64);
        remember(&dir, Some(&id));
        assert_eq!(take_choice(&dir), Some(id.clone()));
        assert_eq!(take_choice(&dir), None);
        remember(&dir, Some(&id));
        remember(&dir, None);
        assert_eq!(take_choice(&dir), None);
        remember(&dir, Some("https://rejected"));
        assert_eq!(take_choice(&dir), None);
        std::fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn allowlisted_fields_only() {
        let data = json!({"code":0,"data":{"gpu_list":[
            {"gpu_name":"4090 D","server_map":"private","status":1,"price":{"hour":"2.38","day":4}},
            {"gpu_name":"unavailable","status":0}] }});
        assert_eq!(
            prices(&data).unwrap(),
            vec![json!({"name":"4090 D","hour":2.38})]
        );
        assert!(prices(&json!({"code":0,"data":{"gpu_list":[]}}))
            .unwrap()
            .is_empty());
        assert!(prices(&json!({"code":0,"data":{"gpu_list":null}})).is_err());
        assert!(prices(&json!({"code":0,"data":{"gpu_list":[{"status":1,"gpu_name":"4090 D","price":{"hour":"NaN"}}]}})).is_err());
        assert_eq!(
            prices(&json!({"code":403,"msg":"private"})).unwrap_err(),
            AUTH
        );
    }
    #[test]
    fn credentials_are_distinct() {
        assert!(normalize("sk-offline-fixture").is_ok());
        assert!(normalize("Bearer whatever").is_err());
        assert!(normalize("sk-test\r\ninjected").is_err());
        assert_ne!(TARGET, "Suifeng.TELA.Studio/XGC/v1");
    }
}
