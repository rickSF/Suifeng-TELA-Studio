//! One durable order intent per account and kit. Never retry the paid POST.
use super::{client, identifier, platform_get, Inventory, Result, NETWORK};
use crate::catalog;
use crate::chenyu::{read_response, API};
use reqwest::Client;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use uuid::Uuid;

const NOT_LISTED: &str = "晨羽新版尚未核验上架，已暂停新建。已有实例请先在晨羽开机，再点连接。";
const EXISTING: &str = "已找到相同应用的实例。请在晨羽检查开机状态后再连接，未重复租卡。";
const UNKNOWN: &str =
    "上次下单结果尚未确认，实例可能已计费。请到晨羽控制台核对，软件不会重复下单。";
const CHANGED: &str = "报价、版本或实例状态已变化，请重新连接并确认。";
const STARTING: &str = "晨羽已受理，实例可能正在计费。稍后再点连接即可，若仍未就绪请到控制台查看。";
const ATTEMPTS: usize = 4;

// Keep the requested channel and the resolved artifact. A channel moving to a
// different build invalidates the ticket even if the market still lists the old tag.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Target {
    version: String,
    build: String,
    release: String,
    title: String,
    pod: String,
    tag: String,
}
#[derive(Clone, Debug, PartialEq)]
struct Plan {
    target: Target,
    gpu: String,
    name: String,
    gpu_hour: f64,
    pod_hour: f64,
}
struct Quote {
    account: String,
    ticket: String,
    plan: Plan,
    states: HashSet<(String, String, i64)>,
    at: Instant,
}
pub(in crate::chenyu) struct Created {
    pub(super) choice: String,
    pub(super) pod: String,
    pub(super) build: String,
}
static QUOTE: Mutex<Option<Quote>> = Mutex::new(None);

fn id(s: &str) -> bool {
    (8..=96).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}
fn pod_id(s: &str) -> bool {
    s.len() == 32
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
fn pins(t: &Target) -> Result<()> {
    if !pod_id(&t.pod)
        || t.tag.len() > 96
        || t.build.len() > 256
        || [&t.title, &t.tag, &t.build, &t.release, &t.version]
            .iter()
            .any(|s| s.is_empty() || s.trim() != s.as_str() || s.chars().any(char::is_control))
    {
        return Err(NOT_LISTED.into());
    }
    Ok(())
}
fn target(dir: &Path, version: &str, inv: &Inventory) -> Result<Target> {
    let manifest = catalog::read(dir)?;
    let entry = manifest.select("chenyu", version)?;
    let t = Target {
        version: version.to_owned(),
        build: entry.id,
        release: entry.release,
        title: entry.title,
        pod: entry.pod_uuid,
        tag: entry.pod_tag,
    };
    pins(&t)?;
    unused(inv, &t.pod, |pod| manifest.known_pod(pod))?;
    Ok(t)
}
fn hour(row: &Value) -> Result<f64> {
    let v = &row["price"]["hour"];
    v.as_f64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|x| x.is_finite() && *x >= 0.)
        .ok_or_else(|| NETWORK.to_owned())
}
fn verify_market(t: &Target, data: &Value) -> Result<f64> {
    pins(t)?;
    let rows = data["pod_list"].as_array().ok_or(NOT_LISTED)?;
    let mut found = rows.iter().filter(|p| p["uuid"] == t.pod);
    let row = found.next().ok_or(NOT_LISTED)?;
    if data["total"].as_u64() != Some(rows.len() as u64)
        || found.next().is_some()
        || row["title"] != t.title
        || !row["pod_tag"].as_array().is_some_and(|tags| {
            tags.iter()
                .filter(|s| s.as_str() == Some(t.tag.as_str()))
                .count()
                == 1
        })
    {
        return Err(NOT_LISTED.into());
    }
    hour(row)
}
fn select_gpu(t: &Target, pod_hour: f64, data: &Value) -> Result<Option<Plan>> {
    pins(t)?;
    let rows = data["gpu_list"].as_array().ok_or(NETWORK)?;
    for name in ["RTX 4090 D", "RTX 4090", "RTX 4080 SUPER"] {
        for row in rows
            .iter()
            .filter(|row| row["status"] == 1 && row["gpu_name"] == name)
        {
            let gpu = row["gpu_uuid"].as_str().filter(|s| id(s)).ok_or(NETWORK)?;
            let gpu_hour = hour(row)?;
            if gpu_hour <= 0.
                || !(gpu_hour + pod_hour).is_finite()
                || rows
                    .iter()
                    .filter(|candidate| candidate["gpu_uuid"] == gpu)
                    .count()
                    != 1
            {
                return Err(NETWORK.into());
            }
            return Ok(Some(Plan {
                target: t.clone(),
                gpu: gpu.to_string(),
                name: name.to_string(),
                gpu_hour,
                pod_hour,
            }));
        }
    }
    Ok(None)
}
async fn quote(http: &Client, key: &str, t: &Target, attempts: usize) -> Result<Option<Plan>> {
    pins(t)?;
    let params =
        reqwest::Url::parse_with_params("https://www.chenyu.cn/", &[("name", t.title.as_str())])
            .map_err(|_| NETWORK)?;
    let path = format!(
        "pod/list?page=1&page_size=100&{}",
        params.query().ok_or(NETWORK)?
    );
    let market = platform_get(http, key, &path).await?;
    let pod_hour = verify_market(t, &market["data"])?;
    for secs in [0, 3, 6, 10].into_iter().take(attempts) {
        tokio::time::sleep(Duration::from_secs(secs)).await;
        let gpu = platform_get(http, key, "gpu/list").await?;
        if let Some(p) = select_gpu(t, pod_hour, &gpu["data"])? {
            return Ok(Some(p));
        }
    }
    Ok(None)
}
fn account(key: &str) -> String {
    hex::encode(Sha256::digest(format!("suifeng:cy:order:{key}")))
}
pub(super) fn guard(dir: &Path, key: &str) -> PathBuf {
    dir.join(format!("chenyu-{}.pending", &account(key)[..24]))
}
fn unused(inv: &Inventory, pod: &str, known: impl Fn(&str) -> bool) -> Result<()> {
    if !inv.running.is_empty()
        || inv
            .states
            .iter()
            .any(|(_, existing, _)| !existing.is_empty() && (existing == pod || known(existing)))
    {
        return Err(EXISTING.into());
    }
    if inv.states.len() != inv.ids.len()
        || inv.states.iter().any(|(_, existing, status)| {
            // An explicitly empty POD identifies non-store instances. Only
            // stopped or unallocated records can be ignored without a WebUI.
            if existing.is_empty() {
                !matches!(*status, 0 | 22)
            } else {
                !pod_id(existing)
            }
        })
    {
        return Err("晨羽实例列表缺少有效应用标识或状态。请在控制台核实，未新建实例。".into());
    }
    Ok(())
}
fn reserve(file: &Path, order: &str) -> Result<()> {
    let mut f = std::fs::File::create_new(file).map_err(|_| UNKNOWN)?;
    f.write_all(order.as_bytes())
        .and_then(|_| f.sync_all())
        .map_err(|_| UNKNOWN.into())
}
// An unrelated running instance never settles a lost acknowledgement. A late
// deployment may clear the guard only if the acknowledged instance and POD match.
fn receipt(uuid: &str, pod: &str) -> String {
    hex::encode(Sha256::digest(format!("suifeng:cy:receipt:{uuid}:{pod}")))
}
fn acknowledge(file: &Path, uuid: &str, t: &Target) -> Result<()> {
    let mut f = std::fs::OpenOptions::new()
        .append(true)
        .open(file)
        .map_err(|_| UNKNOWN)?;
    write!(f, "\n{}\n{}", receipt(uuid, &t.pod), t.build)
        .and_then(|_| f.sync_all())
        .map_err(|_| UNKNOWN.into())
}
pub(super) fn pending_build(file: &Path, instance: &super::Instance) -> Option<String> {
    if !file
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() <= 384)
    {
        return None;
    }
    let text = std::fs::read_to_string(file).ok()?;
    let (_, ack) = text.split_once('\n')?;
    let (expected, build) = ack.split_once('\n')?;
    (expected == receipt(&instance.uuid, instance.pod.as_deref()?)
        && !build.is_empty()
        && build.len() <= 256
        && build.trim() == build
        && !build.chars().any(char::is_control))
    .then(|| build.to_owned())
}
fn body(plan: &Plan, order: &str) -> Value {
    json!({"pod_uuid":plan.target.pod,"pod_tag":plan.target.tag,"gpu_uuid":plan.gpu,"gpu_nums":1,"charging_type":1,"idempotency_key":order})
}
fn authorized(q: &Quote, key: &str, ticket: &str, version: &str) -> bool {
    q.account == account(key)
        && q.ticket == ticket
        && q.plan.target.version == version
        && q.at.elapsed() < Duration::from_secs(120)
}
fn approved(
    q: &Quote,
    key: &str,
    ticket: &str,
    version: &str,
    plan: &Plan,
    inv: &Inventory,
) -> bool {
    authorized(q, key, ticket, version) && q.plan == *plan && q.states == inv.states
}
fn proposal(ticket: &str, plan: &Plan) -> Value {
    json!({"kind":"quote","ticket":ticket,"gpu":plan.name,"tag":plan.target.tag,
        "gpuHour":plan.gpu_hour,"podHour":plan.pod_hour,
        "build":plan.target.build,"release":plan.target.release,"title":plan.target.title})
}

pub(in crate::chenyu) async fn offer(
    http: &Client,
    dir: &Path,
    key: &str,
    version: &str,
) -> Result<Option<Value>> {
    *QUOTE.lock().map_err(|_| CHANGED)? = None;
    let inv = Inventory::load(http, key).await?;
    let file = guard(dir, key);
    if !inv.running.is_empty() || inv.starting("")?.is_some() {
        // An existing WebUI is only a discovery candidate. Normal pairing still verifies its identity.
        return Ok(None);
    }
    if file.try_exists().map_err(|_| UNKNOWN)? {
        return Err(UNKNOWN.into());
    }
    let t = target(dir, version, &inv)?;
    let Some(plan) = quote(http, key, &t, ATTEMPTS).await? else {
        return Ok(Some(json!({"kind":"noCard","attempts":ATTEMPTS})));
    };
    let ticket = Uuid::new_v4().to_string();
    let result = proposal(&ticket, &plan);
    *QUOTE.lock().map_err(|_| CHANGED)? = Some(Quote {
        account: account(key),
        ticket,
        plan,
        states: inv.states,
        at: Instant::now(),
    });
    Ok(Some(result))
}

pub(in crate::chenyu) async fn submit(
    dir: &Path,
    key: &str,
    ticket: &str,
    version: &str,
) -> Result<Created> {
    let q = QUOTE.lock().map_err(|_| CHANGED)?.take().ok_or(CHANGED)?;
    if !authorized(&q, key, ticket, version) {
        return Err(CHANGED.into());
    }
    let http = client()?;
    let plan = quote(&http, key, &q.plan.target, 1).await?.ok_or(CHANGED)?;
    let inventory = Inventory::load(&http, key).await?;
    // Re-read the signed catalog after the final network read, before reserving.
    if target(dir, version, &inventory)? != plan.target
        || !approved(&q, key, ticket, version, &plan, &inventory)
    {
        return Err(CHANGED.into());
    }
    let file = guard(dir, key);
    // Persist intent before I/O. Even a crash between send and receipt blocks a new order.
    reserve(&file, ticket)?;
    let res = http
        .post(format!("{API}/instance/create_by_pod"))
        .bearer_auth(key)
        .json(&body(&plan, ticket))
        .send()
        .await
        .map_err(|_| UNKNOWN)?;
    let reply = read_response(res).await.map_err(|_| UNKNOWN)?;
    if reply["code"] != 0 {
        return Err(UNKNOWN.into());
    }
    let instance = identifier(&reply["data"]).ok_or(UNKNOWN)?;
    if inventory.ids.contains(instance) {
        return Err(UNKNOWN.into());
    }
    acknowledge(&file, instance, &plan.target)?;
    for _ in 0..20 {
        tokio::time::sleep(Duration::from_secs(3)).await;
        let inv = Inventory::load(&http, key).await.map_err(|_| STARTING)?;
        if let Some(r) = inv.running.iter().find(|r| r.uuid == instance) {
            if r.pod.as_deref() != Some(plan.target.pod.as_str()) {
                return Err(UNKNOWN.into());
            }
            return Ok(Created {
                choice: r.choice(),
                pod: plan.target.pod,
                build: plan.target.build,
            });
        }
    }
    Err(STARTING.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    const POD: &str = "aa0123456789abcdef0123456789abcd";
    const OLD: &str = "bb0123456789abcdef0123456789abcd";
    fn t() -> Target {
        Target {
            version: "auto".into(),
            build: "v12-rc4".into(),
            release: "V12".into(),
            title: "随风TELA-Studio".into(),
            pod: POD.into(),
            tag: "v12.1".into(),
        }
    }
    fn gpu() -> Value {
        json!({"gpu_list":[{"gpu_name":"RTX 4090 D","gpu_uuid":"gpu-12345","status":1,"price":{"hour":"2.38"}}]})
    }
    #[test]
    fn refuse_wrong_source_and_missing_price() {
        let ok = json!({"total":1,"pod_list":[{"uuid":POD,"title":"随风TELA-Studio","pod_tag":["v12.1"],"price":{"hour":0}}]});
        assert_eq!(verify_market(&t(), &ok).unwrap(), 0.);
        for bad in [
            "",
            "base-image",
            "12345678-1234-1234-1234-123456789012",
            &POD.to_uppercase(),
        ] {
            assert!(pins(&Target {
                pod: bad.into(),
                ..t()
            })
            .is_err());
        }
        for bad in ["", " trailing", "v12.1\n", "v\t12"] {
            assert!(pins(&Target {
                tag: bad.into(),
                ..t()
            })
            .is_err());
        }
        for (key, v) in [
            ("uuid", json!("base-image")),
            ("title", json!("同名仿制")),
            ("pod_tag", json!(["v10"])),
            ("pod_tag", json!(["v12.1", "v12.1"])),
            ("price", Value::Null),
        ] {
            let mut r = ok.clone();
            r["pod_list"][0][key] = v;
            assert!(verify_market(&t(), &r).is_err());
        }
        let mut row = gpu();
        row["gpu_list"][0]["status"] = json!(0);
        assert!(select_gpu(&t(), 0., &row).unwrap().is_none());
        let mut duplicate = gpu();
        duplicate["gpu_list"]
            .as_array_mut()
            .unwrap()
            .push(gpu()["gpu_list"][0].clone());
        assert!(select_gpu(&t(), 0., &duplicate).is_err());
    }
    #[test]
    fn selected_pod_title_and_tag_are_dynamic_and_only_safe_fields_are_quoted() {
        let legacy = Target {
            version: "legacy".into(),
            build: "v11-build".into(),
            release: "V11".into(),
            title: "旧版 Studio".into(),
            pod: OLD.into(),
            tag: "v11.1".into(),
        };
        let market = json!({"total":2,"pod_list":[
            {"uuid":POD,"title":"随风TELA-Studio","pod_tag":["v12.1"],"price":{"hour":0}},
            {"uuid":OLD,"title":"旧版 Studio","pod_tag":["v11.0","v11.1"],"price":{"hour":"0.3"}}]});
        let cost = verify_market(&legacy, &market).unwrap();
        assert_eq!(cost, 0.3);
        let plan = select_gpu(&legacy, cost, &gpu()).unwrap().unwrap();
        assert_eq!(
            proposal("ticket", &plan),
            json!({"kind":"quote","ticket":"ticket","gpu":"RTX 4090 D",
            "tag":"v11.1","gpuHour":2.38,"podHour":0.3,"build":"v11-build","release":"V11","title":"旧版 Studio"})
        );
        assert_eq!(body(&plan, "order")["pod_uuid"], OLD);
        assert_eq!(body(&plan, "order")["pod_tag"], "v11.1");
        let mut incomplete = market.clone();
        incomplete["total"] = json!(3);
        assert!(verify_market(&legacy, &incomplete).is_err());
        let mut ambiguous = market.clone();
        ambiguous["pod_list"][0] = market["pod_list"][1].clone();
        assert!(verify_market(&legacy, &ambiguous).is_err());
    }
    #[test]
    fn price_and_account_must_match() {
        let plan = select_gpu(&t(), 0., &gpu()).unwrap().unwrap();
        let mut q = Quote {
            account: account("example"),
            ticket: "id".into(),
            plan: plan.clone(),
            states: HashSet::new(),
            at: Instant::now(),
        };
        let mut inv = Inventory::default();
        assert!(approved(&q, "example", "id", "auto", &plan, &inv));
        assert!(!authorized(&q, "other", "id", "auto"));
        assert!(!authorized(&q, "example", "another", "auto"));
        assert!(!authorized(&q, "example", "id", "v12-rc4"));
        for target in [
            Target {
                build: "v12-rc5".into(),
                ..t()
            },
            Target {
                release: "V11".into(),
                ..t()
            },
            Target {
                pod: OLD.into(),
                ..t()
            },
            Target {
                tag: "v12.2".into(),
                ..t()
            },
            Target {
                title: "other".into(),
                ..t()
            },
        ] {
            let new = Plan {
                target,
                ..plan.clone()
            };
            assert!(!approved(&q, "example", "id", "auto", &new, &inv));
        }
        for new in [
            Plan {
                gpu_hour: 2.39,
                ..plan.clone()
            },
            Plan {
                pod_hour: 0.1,
                ..plan.clone()
            },
            Plan {
                gpu: "gpu-other".into(),
                ..plan.clone()
            },
        ] {
            assert!(!approved(&q, "example", "id", "auto", &new, &inv));
        }
        inv.add(&json!({"total":1,"instance_list":[{"instance_uuid":"example-id","status":22,"pod_uuid":OLD}]})).unwrap();
        assert!(!approved(&q, "example", "id", "auto", &plan, &inv));
        q.at -= Duration::from_secs(120);
        assert!(!authorized(&q, "example", "id", "auto"));
        let order = body(&plan, "order");
        assert_eq!(order["pod_tag"], "v12.1");
        assert_eq!(order["gpu_nums"], 1);
        assert_eq!(order["charging_type"], 1);
        assert_eq!(order["idempotency_key"], "order");
        assert!(order.get("image_uuid").is_none());
    }
    #[test]
    fn retained_pod_and_earlier_releases_block_a_second_order() {
        for status in [0, 1, 2, 21, 22, 24] {
            let mut inv = Inventory::default();
            inv.add(&json!({"total":1,"instance_list":[{"instance_uuid":"example-id","status":status,"pod_uuid":OLD}]})).unwrap();
            assert!(unused(&inv, OLD, |_| false).is_err());
            assert!(unused(&inv, POD, |pod| pod == OLD).is_err());
            assert!(unused(&inv, POD, |_| false).is_ok());
        }
        for invalid in [Value::Null, json!(1), json!("invalid-pod")] {
            let mut inv = Inventory::default();
            inv.add(&json!({"total":1,"instance_list":[{"instance_uuid":"example-id","status":22,"pod_uuid":invalid}]})).unwrap();
            assert!(unused(&inv, POD, |_| false).is_err());
        }
        for status in [0, 1, 2, 21, 22, 24] {
            let mut inv = Inventory::default();
            inv.add(&json!({"total":1,"instance_list":[{"instance_uuid":"private-id","status":status,"pod_uuid":""}]})).unwrap();
            assert_eq!(
                unused(&inv, POD, |_| false).is_ok(),
                matches!(status, 0 | 22)
            );
        }
    }
    #[test]
    fn lost_ack_and_unrelated_webui_cannot_clear_order_intent() {
        let mut inv = Inventory::default();
        inv.add(&json!({"total":1,"instance_list":[{"instance_uuid":"example-id","status":2,"pod_uuid":POD,
             "server_map":[{"title":"WebUI","url":format!("https://{}.east-1.chenyu.cn","a".repeat(34)),"port_type":"http","protocol":"tcp"}]}]})).unwrap();
        assert!(unused(&inv, OLD, |_| false).is_err());
        let file = std::env::temp_dir().join(Uuid::new_v4().to_string());
        reserve(&file, "order").unwrap();
        assert!(pending_build(&file, &inv.running[0]).is_none());
        assert!(reserve(&file, "next").is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "order");
        acknowledge(
            &file,
            "actual-id",
            &Target {
                pod: OLD.into(),
                ..t()
            },
        )
        .unwrap();
        assert!(pending_build(&file, &inv.running[0]).is_none());
        inv.running[0].uuid = "actual-id".into();
        assert!(pending_build(&file, &inv.running[0]).is_none());
        inv.running[0].pod = Some(OLD.into());
        assert_eq!(pending_build(&file, &inv.running[0]), Some(t().build));
        assert!(reserve(&file, "next").is_err());
        std::fs::remove_file(file).unwrap();
    }
}
