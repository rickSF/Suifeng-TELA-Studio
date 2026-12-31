use super::*;
use std::collections::VecDeque;
fn fixture(steps: Vec<(&str, R<Value>)>) -> Platform {
    let mut p = Platform::new(Zeroizing::new(String::from("fixture"))).unwrap();
    p.replies = Some(std::sync::Mutex::new(
        steps
            .into_iter()
            .map(|(k, v)| (k.into(), v))
            .collect::<VecDeque<_>>(),
    ));
    p
}
fn empty() -> R<Value> {
    Ok(json!({"list":[],"total":0}))
}
fn row(s: &str) -> Value {
    json!({"image_id":IMAGE,"id":"abc123def","name":NAME,"status":s,"gpu_model":"RTX 4090","gpu_used":1,"retain":true,"create_timestamp":1234567,"data_center_name":"浙江一区"})
}
fn one(s: &str) -> R<Value> {
    Ok(json!({"list":[row(s)],"total":1}))
}
fn plan() -> R<Value> {
    Ok(
        json!({"id":IMAGE,"introduction":format!("[suifeng-pair/1] [suifeng-studio/{}]",build().release),"data_center_id":1,"status":"available","visibility":1,"original_owner":false}),
    )
}
fn guard() -> std::path::PathBuf {
    std::env::temp_dir().join(format!("xgc-{}.pending", uuid::Uuid::new_v4()))
}
#[test]
fn archived_v10_is_never_reused_even_if_named_like_studio() {
    let p = fixture(vec![]);
    let mut archived = row("running");
    archived["image_id"] = json!("f06bf1e8-1e08-4884-9f83-acecd07893c0");
    assert!(matches!(
        p.target(vec![archived.clone()], &Example, "", &Value::Null),
        Ok(Target::New)
    ));
    assert!(
        matches!(p.target(vec![archived,row("running")],&Example,"",&Value::Null),Ok(Target::Existing(r)) if r["image_id"]==IMAGE)
    );
}
#[test]
fn limits() {
    assert!(!no_capacity(&json!({"code":1000,"msg":"余额不足"})));
    assert!(no_capacity(&json!({"code":1000,"msg":"可用 GPU 不足"})));
    assert!(parse_reply(json!({"code":1002,"msg":"private-error"})).unwrap_err() == AUTH);
    assert!(inventory(json!({"list":[],"total":1})).is_err());
    assert!(inventory(json!({"list":[row("shutdown"),row("running")],"total":2})).is_err());
    assert!(image_plan(&json!({"id":IMAGE,"introduction":"old"}), build(), NAME).is_err());
    let mut value = plan().unwrap();
    for (field, bad) in [
        ("visibility", json!(2)),
        ("id", json!("other")),
        ("status", json!("saving")),
        ("introduction", json!("[suifeng-pair/1]")),
    ] {
        let mut rejected = value.clone();
        rejected[field] = bad;
        assert!(image_plan(&rejected, build(), NAME).is_err());
    }
    assert_eq!(
        image_plan(&value, build(), NAME).unwrap().body["image_type"],
        "community"
    );
    value["original_owner"] = json!(true);
    let body = image_plan(&value, build(), NAME).unwrap().body;
    assert_eq!(body["image_type"], "private");
    assert_eq!(body["system_disk_expand_size"], 100);
    assert!(token_from("short").is_err());
    assert!(token_from("abcd12345678\r\nabc").is_err());
}
#[test]
fn trusted_origins_and_codes() {
    let id = "abc123def";
    let root = endpoint(id, 8888);
    assert!(trusted_url(&format!("{root}:443/lab"), id, 8888));
    assert!(!trusted_url(&format!("{root}/lab?foo=bar"), id, 8888));
    assert!(!trusted_url(&format!("{root}/lab/../lab"), id, 8888));
    for url in [
        format!("{root}.example.org"),
        format!("{root}@example.org"),
        root.replace("https", "http"),
        root.replace(id, "another"),
        root.replace("8888", "80"),
    ] {
        assert!(!trusted_url(&url, id, 8888))
    }
    let mut v = json!({"code":format!("sfd1.{}","a".repeat(64)),"instanceId":id,"audience":"desktop","expiresIn":90,"protocol":"suifeng-pair/1"});
    let encode = |d: &Value| serde_json::to_vec(d).unwrap();
    assert!(pair_code(&encode(&v), id).is_ok());
    assert!(pair_code(&encode(&v), "mismatch").is_err());
    let duplicate = v.to_string().replacen("{", r#"{"audience":"desktop","#, 1);
    assert!(pair_code(duplicate.as_bytes(), id).is_err());
    v["expiresIn"] = json!(91);
    assert!(pair_code(&encode(&v), id).is_err())
}
struct Example;
const IMAGE: &str = "00000000-aaaa-4000-8000-000000000001";
const NEXT: &str = "00000000-aaaa-4000-8000-000000000002";
fn build() -> Build {
    Build {
        id: "rc-4".into(),
        release: "20261230.4".into(),
        image: IMAGE.into(),
        connect_images: vec![],
        model_set: "models-4".into(),
    }
}
impl Policy for Example {
    fn allows(&self, id: &str) -> bool {
        id == IMAGE || id == NEXT
    }
    fn deploy(&self, version: &str) -> R<Build> {
        match version {
            "auto" | "rc-4" => Ok(build()),
            "rc-3" => Ok(Build {
                id: "rc-3".into(),
                release: "20261230.3".into(),
                image: NEXT.into(),
                connect_images: vec![],
                model_set: "models-3".into(),
            }),
            _ => Err(LEGACY.into()),
        }
    }
    fn boot(&self, im: &str) -> R<Build> {
        if im == IMAGE {
            Ok(build())
        } else {
            Err(LEGACY.into())
        }
    }
}
fn approval(decision: Decision) -> Value {
    let Decision::Quote(v) = decision else {
        panic!("quote required")
    };
    json!({"start":v["subject"],"ticket":v["ticket"]})
}
async fn run(p: &Platform, file: &Path, b: &orders::Book, data: Value) -> R<Decision> {
    p.acquire(&data, &Value::Null, file, b, || Ok(Example))
        .await
}
#[tokio::test]
async fn no_card_stops_at_four() {
    let image = format!("image/{IMAGE}");
    let mut steps = vec![("instances", empty()), (image.as_str(), plan())];
    for _ in 0..4 {
        steps.extend([
            ("instances", empty()),
            (image.as_str(), plan()),
            ("instances", empty()),
            ("instance/deploy", Err("no_capacity".into())),
        ]);
    }
    let p = fixture(steps);
    let file = guard();
    let b = orders::Book::new();
    let ticket = approval(run(&p, &file, &b, json!({})).await.unwrap());
    assert!(matches!(
        run(&p, &file, &b, ticket.clone()).await,
        Ok(Decision::NoCard)
    ));
    assert!(!file.exists());
    assert!(run(&p, &file, &b, ticket).await.is_err());
    assert!(p.replies.unwrap().into_inner().unwrap().is_empty());
}
#[tokio::test]
async fn card_available_later() {
    let path = format!("image/{IMAGE}");
    let p = fixture(vec![
        ("instances", empty()),
        (&path, plan()),
        ("instances", empty()),
        (&path, plan()),
        ("instances", empty()),
        ("instance/deploy", Err("no_capacity".into())),
        ("instances", empty()),
        (&path, plan()),
        ("instances", empty()),
        ("instance/deploy", Ok(json!({"id":"abc123def"}))),
    ]);
    let f = guard();
    let b = orders::Book::new();
    let ticket = approval(run(&p, &f, &b, json!({})).await.unwrap());
    let pending_name = b.test_order_name();
    for state in ["deploying", "running"] {
        let mut list = one(state).unwrap();
        list["list"][0]["name"] = json!(pending_name);
        p.replies
            .as_ref()
            .unwrap()
            .lock()
            .unwrap()
            .push_back(("instances".into(), Ok(list)))
    }
    let Ok(Decision::Ready(row, build)) = run(&p, &f, &b, ticket).await else {
        panic!("not recovered")
    };
    assert_eq!(build.unwrap(), "rc-4");
    assert!(f.exists());
    p.finish_order(&row, &f);
    assert!(!f.exists())
}
#[tokio::test]
async fn lost_ack_checked_before_any_new_order() {
    let path = format!("image/{IMAGE}");
    let p = fixture(vec![
        ("instances", empty()),
        (&path, plan()),
        ("instances", empty()),
        (&path, plan()),
        ("instances", empty()),
        ("instance/deploy", Err(NETWORK.into())),
        ("instances", empty()),
        ("instances", empty()),
    ]);
    let f = guard();
    let b = orders::Book::new();
    let ticket = approval(run(&p, &f, &b, json!({})).await.unwrap());
    let name = b.test_order_name();
    assert!(matches!(run(&p,&f,&b,ticket).await,Err(e) if e==UNKNOWN));
    assert!(matches!(run(&p,&f,&b,json!({})).await,Err(e) if e==UNKNOWN));
    assert!(f.exists());
    let mut list = one("running").unwrap();
    list["list"][0]["name"] = json!(name);
    p.replies
        .as_ref()
        .unwrap()
        .lock()
        .unwrap()
        .push_back(("instances".into(), Ok(list)));
    let Ok(Decision::Ready(row, build)) = run(&p, &f, &b, json!({})).await else {
        panic!("late order")
    };
    assert_eq!(build.unwrap(), "rc-4");
    p.finish_order(&row, &f);
    assert!(!f.exists())
}
#[tokio::test]
async fn reuse_and_explicit_start() {
    let p = fixture(vec![
        ("instances", one("running")),
        ("instances", one("shutdown")),
        ("instances", one("shutdown")),
        ("instances", one("shutdown")),
        ("instance/boot", Ok(Value::Null)),
        ("instances", one("running")),
    ]);
    let f = guard();
    let b = orders::Book::new();
    assert!(matches!(
        run(&p, &f, &b, json!({"version":"retired"})).await,
        Ok(Decision::Ready(_, None))
    ));
    std::fs::write(
        f.with_extension("bound"),
        p.binding(&row("running")).unwrap(),
    )
    .unwrap();
    let ticket = approval(run(&p, &f, &b, json!({})).await.unwrap());
    assert_eq!(ticket["start"], "abc123def");
    let Ok(Decision::Ready(row, None)) = run(&p, &f, &b, ticket).await else {
        panic!("boot")
    };
    p.finish_order(&row, &f);
    assert!(!f.exists());
    std::fs::remove_file(f.with_extension("bound")).unwrap();
}
#[tokio::test]
async fn changed_version_and_price_require_new_consent() {
    let path = format!("image/{IMAGE}");
    let mut changed = plan().unwrap();
    changed["price"] = json!(1);
    let p = fixture(vec![
        ("instances", empty()),
        (&path, plan()),
        ("instances", empty()),
        (&path, plan()),
        ("instances", empty()),
        (&path, Ok(changed)),
    ]);
    let f = guard();
    let b = orders::Book::new();
    let mut ticket = approval(run(&p, &f, &b, json!({})).await.unwrap());
    ticket["version"] = json!("rc-3");
    assert!(run(&p, &f, &b, ticket).await.is_err());
    let ticket = approval(run(&p, &f, &b, json!({})).await.unwrap());
    assert!(run(&p, &f, &b, ticket).await.is_err());
    assert!(!f.exists())
}
#[tokio::test]
async fn pinned_version_and_multiple_disks() {
    let path = format!("image/{NEXT}");
    let mut metadata = plan().unwrap();
    metadata["id"] = json!(NEXT);
    metadata["introduction"] = json!("[suifeng-pair/1] [suifeng-studio/20261230.3]");
    let mut other = row("running");
    other["id"] = json!("zyx987654");
    other["image_id"] = json!(NEXT);
    let rows = json!({"list":[other,row("running")],"total":2});
    let p = fixture(vec![
        ("instances", empty()),
        (&path, Ok(metadata)),
        ("instances", Ok(rows.clone())),
        ("instances", Ok(rows)),
    ]);
    let f = guard();
    let b = orders::Book::new();
    let Ok(Decision::Quote(q)) = run(&p, &f, &b, json!({"version":"rc-3"})).await else {
        panic!("no quote")
    };
    assert_eq!(q["image"], NEXT);
    let Ok(Decision::Choose(options)) = run(&p, &f, &b, json!({})).await else {
        panic!("options")
    };
    assert_eq!(options.len(), 2);
    let Ok(Decision::Ready(selected, None)) =
        run(&p, &f, &b, json!({"choice":options[1]["choice"]})).await
    else {
        panic!("no selection")
    };
    assert_eq!(selected["id"], "zyx987654");
}

#[test]
fn incomplete_inventory_and_legacy_service_stop_before_pairing() {
    let mut unrelated = row("running");
    unrelated["name"] = json!("other");
    unrelated["image_id"] = json!("other");
    assert!(inventory(json!({"list":[unrelated.clone(),unrelated],"total":2})).is_err());
    let mut broken = row("running");
    broken["image_id"] = Value::Null;
    assert!(inventory(json!({"list":[broken],"total":1})).is_err());
    let mut headers = reqwest::header::HeaderMap::new();
    let info = json!({"protocol":compute::PROTOCOL,"authRequired":true,"authenticated":false});
    assert!(!gateway_ready(&headers, &info));
    headers.insert("x-suifeng-pair", "1".parse().unwrap());
    assert!(gateway_ready(&headers, &info));
    assert!(!gateway_ready(&headers, &json!({"authRequired":false})));
}
#[tokio::test]
async fn old_disk_never_boots_by_name() {
    let p = fixture(vec![
        ("instances", one("shutdown")),
        ("instances", one("shutdown")),
    ]);
    let f = guard();
    assert!(run(&p, &f, &orders::Book::new(), json!({})).await.is_err());
    let mut old = row("running");
    old["create_timestamp"] = json!(19);
    std::fs::write(f.with_extension("bound"), p.binding(&old).unwrap()).unwrap();
    assert!(run(&p, &f, &orders::Book::new(), json!({})).await.is_err());
    std::fs::remove_file(f.with_extension("bound")).unwrap();
}
#[test]
fn jupyter_root_with_one_matching_token_is_discarded() {
    let mut record = row("running");
    let id = "abc123def";
    let service = endpoint(id, 80);
    let root = endpoint(id, 8888);
    let token = "a".repeat(48);
    record["web_url"] = json!(service);
    record["jupyter_token"] = json!(token);
    let exact = format!("{root}/?token={token}");
    for valid in [exact.clone(), root.clone(), format!("{root}:443/tree/")] {
        record["jupyter_url"] = json!(valid);
        assert_eq!(
            pairing_target(&record, "test").unwrap(),
            format!("{root}/suifeng-pair/v1/code")
        );
    }
    for invalid in [
        format!("{exact}&token={token}"),
        format!("{exact}&other"),
        format!("{exact}#"),
        format!("{exact} "),
        format!("{exact}?"),
        format!("{root}/?token=%61{}", &token[1..]),
        format!("{root}/?token={token}x"),
        format!("{root}/lab?token={token}"),
        format!("{root}:443/?token={token}"),
        exact.replace(id, "different1"),
        exact.replace("8888", "80"),
        exact.replace("https:", "http:"),
        exact.replace("token=", "Token="),
    ] {
        record["jupyter_url"] = json!(invalid);
        assert!(pairing_target(&record, "test").is_err());
    }
    record["jupyter_url"] = json!(exact);
    assert!(pairing_target(&record, &token).is_err());
    record["web_url"] = json!(format!("{service}/?token={token}"));
    assert!(pairing_target(&record, "test").is_err());
    record["web_url"] = json!(service);
    record["jupyter_token"] = Value::Null;
    assert!(pairing_target(&record, "test").is_err());
}

#[test]
fn verified_snapshot_catalog_and_deploy_plan() {
    let Some(root) = std::env::var_os("SUIFENG_XGC_QA") else {
        return;
    };
    let root = Path::new(&root);
    let mut data: Value =
        serde_json::from_slice(&std::fs::read(root.join("../public-xgc/image.json")).unwrap())
            .unwrap();
    for kind in ["public", "internal"] {
        let dir = root.join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        std::fs::copy(
            root.join(format!("{kind}.signed.json")),
            dir.join("cloud-catalog.v1.json"),
        )
        .unwrap();
        let cat = crate::catalog::read(&dir).unwrap();
        let selected: Build = cat.select("xgc", "auto").unwrap().into();
        assert!(cat.can_connect_xgc(&selected.image));
        assert!(cat.can_boot_xgc(&selected.image));
        assert_eq!(selected.image, data["id"].as_str().unwrap());
        for (owner, expected) in [(true, "private"), (false, "community")] {
            data["original_owner"] = json!(owner);
            let plan = image_plan(&data, selected.clone(), NAME).unwrap();
            assert_eq!(plan.body["image_type"], expected);
        }
        for (key, value) in [
            ("size", json!(0)),
            ("introduction", json!("V12")),
            ("visibility", json!(0)),
            ("status", json!("disabled")),
            ("data_center_id", json!(2)),
        ] {
            let mut bad = data.clone();
            bad[key] = value;
            assert!(image_plan(&bad, selected.clone(), NAME).is_err());
        }
        let mut other = selected;
        other.image = IMAGE.to_string();
        let mut bad = data.clone();
        bad["id"] = json!(IMAGE);
        assert!(image_plan(&bad, other, NAME).is_err());
        println!("verified {kind} catalog, both owner modes and rejection cases");
    }
}

#[tokio::test]
async fn running_only_requires_explicit_choice_and_verifies_selected_build() {
    let mut live = row("running");
    live["name"] = json!("test-48");
    live["gpu_model"] = json!("RTX 4090 48G");
    let rows = json!({"list":[live],"total":1});
    let mut changed = rows.clone();
    changed["list"][0]["create_timestamp"] = json!(999999);
    let p = fixture(vec![
        ("instances", Ok(rows.clone())),
        ("instances", Ok(rows.clone())),
        ("instances", Ok(changed)),
        ("instances", Ok(rows)),
    ]);
    let file = guard();
    let book = orders::Book::new();
    let Ok(Decision::Choose(options)) = run(&p, &file, &book, json!({"existingOnly":true})).await
    else {
        panic!("selection required")
    };
    assert_eq!(options.len(), 1);
    assert!(text(&options[0], "label").contains("test-48"));
    assert!(text(&options[0], "label").contains("48G"));
    let request = json!({"existingOnly":true,"choice":options[0]["choice"]});
    assert!(
        matches!(run(&p,&file,&book,request.clone()).await,Ok(Decision::Ready(r,Some(id))) if r==live && id==build().id)
    );
    assert!(run(&p, &file, &book, request.clone()).await.is_err());
    assert!(run(&p, &file, &book, json!({"choice":request["choice"]}))
        .await
        .is_err());
    assert!(!file.exists());
}

#[tokio::test]
async fn running_only_cannot_provision_or_recover_a_paid_order() {
    let f = guard();
    let b = orders::Book::new();
    let p = fixture(vec![
        ("instances", empty()),
        ("instances", one("shutdown")),
        ("instances", one("booting")),
        ("instances", one("running")),
    ]);
    for input in [
        json!({"existingOnly":true,"ticket":"unexpected"}),
        json!({"existingOnly":true,"start":"unexpected"}),
        json!({"existingOnly":"true"}),
        json!({"existingOnly":true}),
        json!({"existingOnly":true}),
        json!({"existingOnly":true}),
        json!({"existingOnly":true,"version":"rc-3"}),
    ] {
        assert!(run(&p, &f, &b, input).await.is_err());
    }
    assert!(p.replies.as_ref().unwrap().lock().unwrap().is_empty());
    assert!(!f.exists());
}

#[test]
fn private_alias_is_scoped_to_the_selected_build_and_running_status() {
    let p = fixture(vec![]);
    let mut alias = row("running");
    alias["image_id"] = json!(NEXT);
    let mut pinned = build();
    assert!(!pinned.permits_running(&alias));
    pinned.connect_images.push(NEXT.into());
    assert!(pinned.permits_running(&alias));
    assert!(pinned.permits_running(&row("running")));
    let Ok(Decision::Choose(options)) = p.select_running(vec![alias.clone()], pinned.clone(), "")
    else {
        panic!("alias unavailable")
    };
    let token = text(&options[0], "choice");
    let selected = p.select_running(vec![alias.clone()], pinned.clone(), token);
    assert!(matches!(selected,Ok(Decision::Ready(r,Some(id))) if r==alias && id==pinned.id));
    for status in ["shutdown", "booting", "deploying", "destroyed"] {
        let mut other = alias.clone();
        other["status"] = json!(status);
        assert!(p
            .select_running(vec![other], pinned.clone(), token)
            .is_err());
    }
    let mut changed = pinned.clone();
    changed.model_set = "different".into();
    assert!(p
        .select_running(vec![alias.clone()], changed, token)
        .is_err());
    assert!(p
        .select_running(vec![alias.clone()], build(), token)
        .is_err());
    let mut legacy = alias;
    legacy["image_id"] = json!("f06bf1e8-1e08-4884-9f83-acecd07893c0");
    pinned
        .connect_images
        .push(text(&legacy, "image_id").to_string());
    assert!(!pinned.permits_running(&legacy));
    let plan = image_plan(&plan().unwrap(), pinned, NAME).unwrap();
    assert_eq!(plan.body["image"], IMAGE);
}

#[test]
fn magi_capacity_and_quote_match() {
    let mut data = plan().unwrap();
    let plain = image_plan(&data, build(), NAME).unwrap();
    assert_eq!(plain.body["gpu_model"], GPU);
    data["introduction"] = json!(format!("{} [magi2/48G]", text(&data, "introduction")));
    let full = image_plan(&data, build(), NAME).unwrap();
    assert_eq!(full.body["gpu_model"], "NVIDIA GeForce RTX 4090 48G");
    assert_eq!(full.quote("fixture")["gpu"], "RTX 4090 48G");
}
