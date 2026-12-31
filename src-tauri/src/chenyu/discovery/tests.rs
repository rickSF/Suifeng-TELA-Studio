use super::*;
fn web() -> String {
    format!("https://{}.east-1.chenyu.cn", "a".repeat(34))
}
fn lab() -> String {
    format!("https://{}.east-1.chenyu.cn", "b".repeat(34))
}
fn row() -> Value {
    json!({"instance_uuid":"example-instance-000001","status":2,"pod_uuid":"pod-one",
        "server_map":[
            {"title":"WebUI","url":web(),"port_type":"http","protocol":"tcp"},
            {"title":"Jupyter","url":format!("{}/lab?token=fixture-abc",lab()),"port_type":"http","protocol":"tcp"},
            {"title":"SSH","ssh_info":{"password":"unrelated"}}]})
}
#[test]
fn running_instance_options_never_expose_secrets() {
    let instance = Instance::parse(&row()).unwrap();
    assert!(instance.notebook.is_some());
    assert_eq!(instance.endpoint, web());
    let safe = instance.option().to_string();
    assert!(safe.contains("000001"));
    for secret in [
        "chenyu.cn",
        "example-instance",
        "fixture-abc",
        "unrelated",
        "pod-one",
    ] {
        assert!(!safe.contains(secret));
    }
}
#[test]
fn only_matching_receipts_and_new_orders_pin_both_provider_and_build() {
    let instance = Instance::parse(&row()).unwrap();
    let created = deploy::Created {
        choice: instance.choice(),
        pod: "pod-one".into(),
        build: "rc4-test".into(),
    };
    let mut data = json!({});
    pin_connection(&mut data, &instance, None, None).unwrap();
    assert_eq!(data, json!({}));
    for (new, pending) in [
        (Some(&created), None),
        (None, Some("rc4-test")),
        (Some(&created), Some("rc4-test")),
    ] {
        let mut data = json!({});
        pin_connection(&mut data, &instance, new, pending).unwrap();
        assert_eq!(
            data,
            json!({"expectedBuild":"rc4-test","expectedProvider":"chenyu"})
        );
    }
    assert!(pin_connection(&mut data, &instance, Some(&created), Some("wrong")).is_err());
    let mut other = Instance::parse(&row()).unwrap();
    other.pod = Some("pod-two".into());
    assert!(pin_connection(&mut data, &other, Some(&created), None).is_err());
    other.pod = instance.pod.clone();
    other.uuid = "other-instance".into();
    assert!(pin_connection(&mut data, &other, Some(&created), None).is_err());
}
#[test]
fn mapping_accepts_absent_protocol_but_not_explicit_invalid_values() {
    let mut item = row();
    for i in [0, 1] {
        item["server_map"][i]
            .as_object_mut()
            .unwrap()
            .remove("protocol");
    }
    assert!(Instance::parse(&item).unwrap() == Instance::parse(&row()).unwrap());
    for invalid in [
        json!("udp"),
        json!("https"),
        json!("TCP"),
        Value::Null,
        json!(0),
    ] {
        let mut bad = item.clone();
        bad["server_map"][0]["protocol"] = invalid.clone();
        assert!(Instance::parse(&bad).is_none());
        let mut bad = item.clone();
        bad["server_map"][1]["protocol"] = invalid;
        assert!(Instance::parse(&bad).unwrap().notebook.is_none());
    }
    item["server_map"][0]["port_type"] = json!("tcp");
    assert!(Instance::parse(&item).is_none());
}
#[test]
fn unrelated_or_ambiguous_routes_are_ignored() {
    for url in [
        web() + "/other/..",
        web() + "?token=abc",
        web() + ":443:443",
        web() + "#frag",
        web() + ".bad",
        web().replace("https", "http"),
        web().replace("://", "://a@"),
    ] {
        let mut item = row();
        item["server_map"][0]["url"] = json!(url);
        assert!(Instance::parse(&item).is_none());
    }
    let mut item = row();
    item["server_map"]
        .as_array_mut()
        .unwrap()
        .push(row()["server_map"][0].clone());
    assert!(Instance::parse(&item).is_none());
    for status in [0, 1, 3, 4, 22, 24] {
        let mut item = row();
        item["status"] = json!(status);
        assert!(Instance::parse(&item).is_none());
    }
}
#[test]
fn notebook_must_be_same_region_separate_host_and_single_token() {
    for raw in [
        web() + "/lab?token=only-fixture",
        lab().replace("east-1", "west") + "/lab?token=only-fixture",
        lab() + "/lab?token=only-fixture&token=b",
        lab() + "/lab?token=x",
        lab() + "/lab?token=only-fixture#bad",
        lab() + "/lab?token=only-fixture%0D",
    ] {
        assert!(notebook(&raw, &web()).is_none());
    }
    let mut old = row();
    old["server_map"].as_array_mut().unwrap().remove(1);
    let r = Instance::parse(&old).unwrap();
    assert!(r.notebook.is_none());
    assert_eq!(DELAYS, [0, 2, 4]);
}
#[test]
fn catalog_requires_all_pages_and_stable_ids() {
    let first = json!({"total":2,"instance_list":[row()]});
    let mut inv = Inventory::default();
    assert!(!inv.add(&first).unwrap());
    let mut next = row();
    next["instance_uuid"] = json!("example-instance-000002");
    assert!(inv.add(&json!({"total":2,"instance_list":[next]})).unwrap());
    assert_eq!(inv.running.len(), 2);
    assert_ne!(inv.running[0].choice(), inv.running[1].choice());
    assert!(inv.add(&first).is_err());
    assert!(Inventory::default()
        .add(&json!({"total":0,"instance_list":null}))
        .unwrap());
    assert!(Inventory::default()
        .add(&json!({"total":1,"instance_list":null}))
        .is_err());
}
#[test]
fn retry_and_resume_never_switch_to_a_different_candidate() {
    let id = Instance::parse(&row()).unwrap().choice();
    let mut second = row();
    second["instance_uuid"] = json!("example-instance-000002");
    let mut inv = Inventory::default();
    inv.add(&json!({"total":2,"instance_list":[row(),second]}))
        .unwrap();
    assert_eq!(
        select(&mut inv, "", false).unwrap().unwrap()["kind"],
        "choose"
    );
    assert_eq!(select(&mut inv, &id, true).unwrap_err(), CHANGED);
    assert_eq!(select(&mut inv, &id, false).unwrap(), None);
    assert_eq!(select(&mut inv, &id, true).unwrap(), None);
    assert_eq!(select(&mut inv, "other", false).unwrap_err(), CHANGED);
    assert_eq!(
        select(&mut Inventory::default(), "", false).unwrap_err(),
        NONE
    );
}
#[test]
fn identity_or_map_changes_require_new_selection() {
    let original = Instance::parse(&row()).unwrap();
    let mut item = row();
    item["pod_uuid"] = json!("other");
    assert!(original != Instance::parse(&item).unwrap());
    item["server_map"][0]["url"] = json!(web().replace(&"a".repeat(34), &"c".repeat(34)));
    assert_ne!(original.choice(), Instance::parse(&item).unwrap().choice());
}
#[test]
fn exact_app_pairing_document_only() {
    let secret = "X".repeat(43);
    let mut value =
        json!({"type":"file","format":"text","path":ACCESS,"content":format!("{}\n",secret)});
    assert!(access_value(value.clone()).is_some());
    value["path"] = json!("other");
    assert!(access_value(value.clone()).is_none());
    value["path"] = json!(ACCESS);
    value["content"] = json!("x".repeat(44));
    assert!(access_value(value.clone()).is_none());
    value["content"] = json!(format!("{}\n{}", "z".repeat(2048), secret));
    assert!(access_value(value).is_none());
}

#[test]
fn cold_start_polls_only_the_selected_existing_instance() {
    let selection = Instance::parse(&row()).unwrap().choice();
    let payload = json!({"choice":selection});
    assert_eq!(
        waiting_choice(&selection, &payload, false, false),
        Some(json!({"kind":"waiting","choice":selection}))
    );
    for (request, resume, created) in [
        (json!({}), true, false),
        (json!({}), false, true),
        (json!({"key":"active"}), false, false),
        (json!({"projectId":"transfer"}), false, false),
    ] {
        assert!(waiting_choice(&selection, &request, resume, created).is_none());
    }
    for invalid in ["", "bad", &"A".repeat(64), &"a".repeat(63)] {
        assert!(waiting_choice(invalid, &payload, false, false).is_none());
    }
    for status in [202, 502, 503, 504] {
        assert!(gateway_waiting(status));
    }
    for status in [200, 302, 401, 403, 404, 429, 500] {
        assert!(!gateway_waiting(status));
    }
}

#[test]
fn jupyter_rejections_stay_distinct_from_cold_start() {
    for status in [401, 403] {
        assert!(check_pair_status(status, false).is_ok());
        let error = check_pair_status(status, true).unwrap_err();
        assert!(error.contains(&status.to_string()));
        assert_ne!(error, STARTING);
    }
    assert!(check_pair_status(200, true).is_ok());
    assert_eq!(check_pair_status(200, false).unwrap_err(), PAIR_INVALID);
    for authenticated in [false, true] {
        for (status, error) in [
            (302, PAIR_REDIRECT),
            (404, PAIR_MISSING),
            (502, PAIR_NETWORK),
        ] {
            assert_eq!(check_pair_status(status, authenticated).unwrap_err(), error);
            assert_ne!(error, STARTING);
        }
    }
}

#[tokio::test]
async fn missing_or_unsafe_notebook_never_requests_credentials() {
    let mut data = row();
    let instance = Instance::parse(&data).unwrap();
    assert_eq!(
        instance.pair("fixture-abc").await.unwrap_err(),
        PAIR_INVALID
    );
    data["server_map"].as_array_mut().unwrap().remove(1);
    let instance = Instance::parse(&data).unwrap();
    assert_eq!(instance.pair("unrelated").await.unwrap_err(), NO_NOTEBOOK);
}
#[test]
fn boot_identity_survives_mapping_but_never_follows_another_machine() {
    let mut inv = Inventory::default();
    let mut item = row();
    item["pod_uuid"] = json!(V12_STORE);
    item["status"] = json!(1);
    item["server_map"] = json!([]);
    inv.add(&json!({"total":1,"instance_list":[item]})).unwrap();
    let wait = inv.starting("").unwrap().unwrap();
    assert!(super::super::valid_choice(&wait));
    assert_eq!(inv.starting(&wait).unwrap().as_ref(), Some(&wait));
    assert!(inv.starting("other").unwrap().is_none());
    let mut ready = row();
    ready["pod_uuid"] = json!(V12_STORE);
    let mut run = Inventory::default();
    run.add(&json!({"total":1,"instance_list":[ready]}))
        .unwrap();
    assert_eq!(run.resolve_boot(&wait), Some(run.running[0].choice()));
    run.running[0].uuid.push('x');
    assert!(run.resolve_boot(&wait).is_none());
    assert_eq!(select(&mut run, &wait, false).unwrap_err(), CHANGED);
}
#[test]
fn never_auto_select_ambiguous_boot_or_unrelated_or_stopped_instances() {
    let mut i = Inventory::default();
    for (id, pod, st) in [("a", "other", 1), ("b", V12_STORE, 22)] {
        i.states.insert((id.into(), pod.into(), st));
    }
    assert_eq!(i.starting("").unwrap(), None);
    for (id, st) in [("first", 24), ("second", 1)] {
        i.states.insert((id.into(), V12_STORE.to_string(), st));
    }
    assert!(i.starting("").is_err());
    assert_eq!(
        i.starting(&boot_choice("first")).unwrap(),
        Some(boot_choice("first"))
    );
}

#[test]
fn wait_for_webui_after_status_changes_to_running() {
    for status in [0, 1, 24, 27, 2] {
        let mut inv = Inventory::default();
        let mut item = row();
        item["pod_uuid"] = json!(V12_STORE);
        item["status"] = json!(status);
        item["server_map"] = json!([]);
        let expected = boot_choice(identifier(&item).unwrap());
        inv.add(&json!({"total":1,"instance_list":[item]})).unwrap();
        assert_eq!(inv.starting("").unwrap(), Some(expected.clone()));
        assert_eq!(inv.starting(&expected).unwrap(), Some(expected));
    }
}
