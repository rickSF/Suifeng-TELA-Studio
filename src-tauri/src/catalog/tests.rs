use super::*;
use ring::signature::{Ed25519KeyPair, KeyPair};
const X1: &str = "00000000-aaaa-4000-8000-000000000001";
const X2: &str = "00000000-aaaa-4000-8000-000000000002";
const C1: &str = "11111111111111111111111111111111";
const C2: &str = "22222222222222222222222222222222";
fn example() -> Manifest {
    let mut doc = builtin().doc;
    doc.serial = 11;
    doc.issued_at = now() - 10;
    doc.expires_at = now() + 3600;
    let x = Entry {
        provider: "xgc".into(),
        id: "v12.4".into(),
        release: "20261230.4".into(),
        channel: "stable".into(),
        recommended: true,
        enabled: true,
        min_client: 120000,
        max_client: 129999,
        protocol: crate::compute::PROTOCOL.into(),
        model_set: "qwen4-35b.27".into(),
        image: X1.into(),
        connect_images: vec![],
        pod_uuid: String::new(),
        pod_tag: String::new(),
        title: String::new(),
    };
    let c = Entry {
        provider: "chenyu".into(),
        title: "随风TELA-Studio".into(),
        image: String::new(),
        pod_uuid: C1.into(),
        pod_tag: "20261230-a".into(),
        ..x.clone()
    };
    doc.entries = vec![x, c];
    doc
}
struct Repo {
    key: Ed25519KeyPair,
    dir: std::path::PathBuf,
}
impl Repo {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("catalog-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let key = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new()).unwrap();
        Self {
            dir,
            key: Ed25519KeyPair::from_pkcs8(key.as_ref()).unwrap(),
        }
    }
    fn signed(&self, d: &Manifest) -> Vec<u8> {
        let data = serde_json::to_vec(d).unwrap();
        serde_json::to_vec(&json!({"payload":STANDARD.encode(&data),"signature":STANDARD.encode(self.key.sign(&data).as_ref())})).unwrap()
    }
    fn sync(&self, online: Option<R<Vec<u8>>>) -> Catalog {
        update_verified(&self.dir, online, |bytes| {
            verify(bytes, self.key.public_key().as_ref())
        })
        .unwrap()
    }
    fn push(&self, d: &Manifest) -> Catalog {
        self.sync(Some(Ok(self.signed(d))))
    }
}
impl Drop for Repo {
    fn drop(&mut self) {
        for f in [CACHE, IMPORT] {
            let _ = std::fs::remove_file(self.dir.join(f));
        }
        let _ = std::fs::remove_dir(&self.dir);
    }
}
#[test]
fn signed_id_rotation_no_rebuild_preserves_explicit_history_and_offline_reuse() {
    let r = Repo::new();
    let mut d = example();
    let first = r.push(&d);
    assert_eq!(first.select("xgc", "auto").unwrap().image, X1);
    assert_eq!(first.select("chenyu", "auto").unwrap().pod_uuid, C1);
    let historical: Vec<_> = d
        .entries
        .iter()
        .map(|e| Entry {
            channel: "history".into(),
            recommended: false,
            ..e.clone()
        })
        .collect();
    d.serial += 1;
    for e in &mut d.entries {
        e.id = "v12.5".into();
        e.release = "20261231.1".into()
    }
    d.entries[0].image = X2.into();
    d.entries[1].pod_uuid = C2.into();
    d.entries[1].pod_tag = "20261231-b".into();
    d.entries.extend(historical);
    let next = r.push(&d);
    assert_eq!(next.select("xgc", "auto").unwrap().image, X2);
    assert_eq!(next.select("chenyu", "auto").unwrap().pod_tag, "20261231-b");
    assert_eq!(next.select("chenyu", "auto").unwrap().pod_uuid, C2);
    let cache = r.sync(Some(Err(OFFLINE.into())));
    assert_eq!(cache.source, "cache");
    assert!(cache.notice.contains(OFFLINE));
    assert_eq!(cache.select("xgc", "v12.4").unwrap().image, X1);
    assert_eq!(cache.select("chenyu", "v12.4").unwrap().pod_uuid, C1);
    d.serial += 1;
    d.entries.truncate(2);
    d.existing_pods.push(C1.into());
    d.existing_xgc.push(X1.into());
    let retired = r.push(&d);
    assert!(retired.known_pod(C1) && retired.can_connect_xgc(X1) && !retired.can_boot_xgc(X1));
    for provider in ["xgc", "chenyu"] {
        assert!(retired.select(provider, "v12.4").is_err())
    }
}
#[test]
fn imports_are_verified_and_conflicts_fail_closed() {
    let r = Repo::new();
    let mut d = example();
    let local = r.dir.join(IMPORT);
    std::fs::write(&local, r.signed(&d)).unwrap();
    assert_eq!(r.sync(None).source, "file");
    let mut err = d.clone();
    err.entries[0].image = X2.into();
    assert!(r.push(&err).select("xgc", "auto").is_err());
    assert!(r.sync(None).select("xgc", "auto").is_err());
    d.serial += 1;
    let online = r.push(&d);
    assert!(online.select("xgc", "auto").is_ok());
    let poison = r.push(&err);
    assert!(poison.blocked && poison.can_connect_xgc(X1));
    assert_eq!(poison.doc.serial, d.serial);
    assert!(r.push(&d).select("chenyu", "auto").is_ok());
    std::fs::write(local, b"broken").unwrap();
    assert!(r.sync(None).blocked);
}
#[test]
fn bad_signatures_size_and_tampering() {
    let r = Repo::new();
    let d = example();
    let payload = r.signed(&d);
    assert!(parse(&payload).is_err()); // Test keys are never production roots.
    let foreign = Repo::new();
    assert!(foreign.sync(Some(Ok(payload.clone()))).blocked);
    let mut v: Value = serde_json::from_slice(&payload).unwrap();
    v["payload"] = json!(STANDARD.encode(b"{}"));
    for raw in [
        serde_json::to_vec(&v).unwrap(),
        vec![0u8; LIMIT + 1],
        b"bad".to_vec(),
    ] {
        assert!(r.sync(Some(Ok(raw))).select("xgc", "auto").is_err())
    }
    assert!(!r.dir.join(CACHE).exists());
}
#[test]
fn v10_wrong_platform_bad_tags_or_ambiguous_targets_never_deploy() {
    let mut d = example();
    assert!(d.validate().is_ok());
    for bad in [C1, "invalid", CFG["reservedXgc"][0].as_str().unwrap()] {
        d.entries[0].image = bad.into();
        assert!(d.validate().is_err())
    }
    let mut d = example();
    d.existing_xgc
        .push(CFG["reservedXgc"][0].as_str().unwrap().into());
    assert!(d.validate().is_err());
    let mut d = example();
    d.entries[1].pod_tag.clear();
    assert!(d.validate().is_err());
    let mut d = example();
    d.entries[1].pod_uuid = X2.into();
    assert!(d.validate().is_err());
    let mut d = example();
    d.entries.push(d.entries[0].clone());
    assert!(d.validate().is_err());
    d.entries[2].id = "v13".into();
    d.entries[2].image = X2.into();
    assert!(d.validate().is_err());
}
#[test]
fn preview_requires_opt_in_and_client_protocol_must_match() {
    let r = Repo::new();
    let mut d = example();
    d.entries[0].channel = "preview".into();
    d.entries[0].recommended = false;
    d.entries[1].min_client = 129000;
    let m = r.push(&d);
    assert!(m.select("xgc", "auto").is_err());
    assert!(m.select("xgc", "v12.4").is_ok());
    assert!(m.select("chenyu", "auto").is_err());
    assert!(m.select("chenyu", "v12.4").is_err());
    d.serial += 1;
    d.entries[0].protocol = "suifeng-studio/2".into();
    d.entries[0].id = "v12.6".into();
    assert!(r.push(&d).select("xgc", "v12.6").is_err());
    assert!(r.push(&d).select("xgc", "v12.4").is_err());
}
#[test]
fn no_public_release_revoked_or_expired_no_fallback() {
    let r = Repo::new();
    assert!(r.sync(None).select("xgc", "auto").is_err());
    let mut d = example();
    d.expires_at = now() - 1;
    assert!(r.push(&d).blocked);
    assert!(!r.dir.join(CACHE).exists());
    std::fs::write(r.dir.join(CACHE), r.signed(&d)).unwrap();
    let cached = r.sync(None);
    assert!(!cached.can_boot_xgc(X1));
    assert!(cached.can_connect_xgc(X1));
    d.serial += 1;
    d.expires_at = now() + 3600;
    for e in &mut d.entries {
        e.recommended = false;
        e.enabled = false
    }
    let revoked = r.push(&d);
    assert!(!revoked.can_connect_xgc(X1));
    assert!(revoked.select("chenyu", "v12.4").is_err());
}
#[test]
fn same_build_new_platform_ids_are_allowed_without_reissuing_the_exe() {
    let r = Repo::new();
    let mut d = example();
    r.push(&d);
    d.serial += 1;
    d.entries[0].image = X2.into();
    d.entries[1].pod_uuid = C2.into();
    d.entries[1].pod_tag = "tag-b".into();
    let catalog = r.push(&d);
    assert_eq!(catalog.select("xgc", "auto").unwrap().image, X2);
    assert_eq!(catalog.select("chenyu", "v12.4").unwrap().pod_tag, "tag-b");
    d.serial += 1;
    d.entries[1].model_set = "unexpected".into();
    assert!(r.push(&d).blocked);
}
#[test]
fn maintainer_signed_import_if_requested() {
    if let Ok(path) = std::env::var("SUIFENG_VERIFY_CATALOG") {
        let r = Repo::new();
        std::fs::copy(path, r.dir.join(IMPORT)).unwrap();
        let c = read(&r.dir).unwrap();
        assert!(c.usable().is_ok() && c.source == "file" && !c.blocked);
        assert_eq!(read(&r.dir).unwrap().doc, c.doc);
    }
}

#[test]
fn connect_images_are_optional_unique_and_exclusive_to_xgc() {
    let old = example();
    let bytes = serde_json::to_string(&old).unwrap();
    assert!(!bytes.contains("connectImages"));
    assert_eq!(serde_json::from_str::<Manifest>(&bytes).unwrap(), old);
    let mut good = old.clone();
    good.entries[0].connect_images = vec![X2.into()];
    assert!(good.validate().is_ok());
    assert_eq!(
        serde_json::to_value(&good).unwrap()["entries"][0]["connectImages"],
        json!([X2])
    );
    for value in [
        X1,
        "",
        "not-uuid",
        "00000000-0000-0000-0000-000000000000",
        CFG["reservedXgc"][0].as_str().unwrap(),
        X2,
    ] {
        let mut invalid = good.clone();
        invalid.entries[0].connect_images.push(value.into());
        assert!(invalid.validate().is_err());
    }
    let mut wrong_provider = old;
    wrong_provider.entries[1].connect_images = vec![X2.into()];
    assert!(wrong_provider.validate().is_err());
    let mut retired = good.clone();
    retired.existing_xgc.push(X2.into());
    assert!(retired.validate().is_err());
    let other = Entry {
        id: "v13".into(),
        recommended: false,
        enabled: false,
        image: uuid::Uuid::new_v4().to_string(),
        ..good.entries[0].clone()
    };
    good.entries.push(other);
    assert!(good.validate().is_err());
    good.entries[2].connect_images.clear();
    assert!(good.validate().is_ok());
    good.entries[2].image = X2.into();
    assert!(good.validate().is_err());
}

#[test]
fn connect_only_images_never_enable_generic_connect_boot_or_provisioning() {
    let mut doc = example();
    doc.entries[0].connect_images = vec![X2.into()];
    let mut cat = builtin();
    cat.doc = doc;
    assert!(cat.doc.validate().is_ok());
    let active = cat.select("xgc", "auto").unwrap();
    assert_eq!(active.image, X1);
    assert_eq!(active.connect_images, vec![X2]);
    assert!(!cat.can_connect_xgc(X2));
    assert!(!cat.can_boot_xgc(X2));
    assert!(cat.xgc_boot_entry(X2).is_err());
    assert!(cat.can_connect_xgc(X1) && cat.can_boot_xgc(X1));
    cat.doc.entries[0].enabled = false;
    cat.doc.entries[0].recommended = false;
    assert!(cat.select("xgc", &active.id).is_err());
    cat.doc.entries[0] = active;
    cat.doc.expires_at = now() - 1;
    assert!(cat.select("xgc", "auto").is_err());
}
