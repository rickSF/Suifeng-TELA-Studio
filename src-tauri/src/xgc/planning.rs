//! Reuse compatible instances before considering any billable action.
use super::*;

const EXISTING: &str =
    "账户中已有未能确认兼容性、授权或状态的实例。请到仙宫云控制台核对，未新建实例。";
pub(super) const CHANGED: &str = "报价已失效，或版本、实例、费用条件有变化。请重新连接并核对报价。";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Build {
    pub(super) id: String,
    pub(super) release: String,
    pub(super) image: String,
    pub(super) connect_images: Vec<String>,
    pub(super) model_set: String,
}
impl From<crate::catalog::Entry> for Build {
    fn from(entry: crate::catalog::Entry) -> Self {
        Self {
            id: entry.id,
            release: entry.release,
            image: entry.image,
            connect_images: entry.connect_images,
            model_set: entry.model_set,
        }
    }
}
impl Build {
    pub(super) fn permits_running(&self, row: &Value) -> bool {
        let image = text(row, "image_id");
        text(row, "status") == "running"
            && identity(row).is_ok()
            && crate::catalog::is_unreserved_xgc(image)
            && (self.image == image || self.connect_images.iter().any(|id| id == image))
    }
}
pub(super) trait Policy {
    fn allows(&self, image: &str) -> bool;
    fn deploy(&self, version: &str) -> R<Build>;
    fn boot(&self, image: &str) -> R<Build>;
}
impl Policy for crate::catalog::Catalog {
    fn allows(&self, image: &str) -> bool {
        self.can_connect_xgc(image)
    }
    fn deploy(&self, version: &str) -> R<Build> {
        self.select("xgc", version).map(Into::into)
    }
    fn boot(&self, image: &str) -> R<Build> {
        if !self.can_boot_xgc(image) {
            return Err(LEGACY.into());
        }
        self.xgc_boot_entry(image).map(Into::into)
    }
}
pub(super) fn valid_image(image: &str) -> bool {
    uuid::Uuid::parse_str(image).is_ok_and(|id| !id.is_nil() && id.to_string() == image)
}
pub(super) fn managed(row: &Value) -> bool {
    let name = text(row, "name");
    name == NAME
        || name
            .strip_prefix(NAME)
            .and_then(|s| s.strip_prefix('-'))
            .is_some_and(|tag| {
                tag.len() == 12
                    && tag
                        .bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            })
}
pub(super) fn inventory(data: Value) -> R<Vec<Value>> {
    let list = data["list"].as_array().ok_or(NETWORK)?;
    let mut ids = std::collections::HashSet::new();
    if data["total"].as_u64() != Some(list.len() as u64)
        || list.iter().any(|r| {
            let id = text(r, "id");
            !valid_id(id)
                || !ids.insert(id)
                || text(r, "status").is_empty()
                || (text(r, "status") != "destroyed" && text(r, "image_id").is_empty())
        })
    {
        return Err("实例列表不完整，已停止自动操作。".into());
    }
    Ok(list
        .iter()
        .filter(|r| text(r, "status") != "destroyed")
        .cloned()
        .collect())
}
pub(super) enum Target {
    Choose(Vec<Value>),
    Existing(Value),
    New,
}
impl Platform {
    fn choice(&self, row: &Value) -> R<String> {
        let mut digest = Sha256::new();
        digest.update(b"xgc-choice/v1\0");
        digest.update(self.binding(row)?.as_bytes());
        digest.update(text(row, "status").as_bytes());
        Ok(hex::encode(digest.finalize()))
    }
    // Separate from automatic provisioning: even a single match requires selection.
    pub(super) fn select_running(
        &self,
        rows: Vec<Value>,
        build: Build,
        choice: &str,
    ) -> R<Decision> {
        let mut options = Vec::new();
        for row in rows {
            if !build.permits_running(&row) {
                continue;
            }
            let mut digest = Sha256::new();
            digest.update(b"xgc-running-only/v1\0");
            digest.update(self.choice(&row)?);
            digest.update(
                json!([
                    build.id,
                    build.release,
                    build.model_set,
                    build.image,
                    row["name"],
                    row["gpu_model"],
                    row["gpu_used"]
                ])
                .to_string(),
            );
            let key = hex::encode(digest.finalize());
            if !choice.is_empty() {
                if key == choice {
                    return Ok(Decision::Ready(row, Some(build.id)));
                }
                continue;
            }
            let id = text(&row, "id");
            let label_part = |key: &str| {
                text(&row, key)
                    .chars()
                    .filter(|c| c.is_ascii_alphanumeric() || " .-_()".contains(*c))
                    .take(48)
                    .collect::<String>()
            };
            let name = label_part("name");
            let gpu = label_part("gpu_model");
            let label = format!(
                "{} · {} · 浙江一区 · {}…{}",
                if name.trim().is_empty() {
                    "已开机"
                } else {
                    &name
                },
                gpu,
                &id[..4],
                &id[id.len() - 4..]
            );
            options.push(json!({"choice":key,"label":label}));
        }
        if !choice.is_empty() {
            return Err(CHANGED.into());
        }
        if options.is_empty() {
            return Err(
                "未找到符合所选版本的已开机实例。请核对账号、镜像和区域，未开机或新建。".into(),
            );
        }
        Ok(Decision::Choose(options))
    }
    pub(super) fn target(
        &self,
        rows: Vec<Value>,
        catalog: &impl Policy,
        choice: &str,
        current: &Value,
    ) -> R<Target> {
        // The archived V10 service can coexist, but must never be started,
        // connected, rebound or selected as the V12 image.
        if rows
            .iter()
            .all(|r| crate::catalog::is_archive(text(r, "image_id")))
        {
            return if choice.is_empty() && current.is_null() {
                Ok(Target::New)
            } else {
                Err(CHANGED.into())
            };
        }
        // A foreign or unknown image may be an old disk after a public ID rotation.
        // Never infer that the user wants a second paid instance from a missing match.
        let mut running = Vec::new();
        let mut starting = Vec::new();
        let mut stopped = Vec::new();
        let mut changing = false;
        for row in rows {
            if crate::catalog::is_archive(text(&row, "image_id"))
                || !catalog.allows(text(&row, "image_id"))
                || identity(&row).is_err()
            {
                continue;
            }
            if !current.is_null() && current["endpoint"] != endpoint(text(&row, "id"), 80) {
                continue;
            }
            match text(&row, "status") {
                "running" => running.push(row),
                "booting" | "deploying" => starting.push(row),
                "shutdown" if current.is_null() => stopped.push(row),
                _ => changing = true,
            }
        }
        let mut candidates = if !running.is_empty() {
            running
        } else if !starting.is_empty() {
            starting
        } else if changing || stopped.is_empty() {
            return Err(EXISTING.into());
        } else {
            stopped
        };
        if !choice.is_empty() {
            let row = candidates
                .into_iter()
                .find(|row| self.choice(row).is_ok_and(|c| c == choice))
                .ok_or(CHANGED)?;
            return Ok(Target::Existing(row));
        }
        if candidates.len() == 1 {
            return Ok(Target::Existing(candidates.remove(0)));
        }
        candidates.sort_by(|a, b| text(a, "id").cmp(text(b, "id")));
        let mut options = Vec::new();
        for row in candidates {
            let id = text(&row, "id");
            let status = match text(&row, "status") {
                "running" => "运行中",
                "shutdown" => "已关机",
                _ => "启动中",
            };
            options.push(json!({"choice":self.choice(&row)?,"label":format!("{status} · 浙江一区 · {}…{}",&id[..4],&id[id.len()-4..])}));
        }
        Ok(Target::Choose(options))
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Plan {
    pub(super) subject: String,
    pub(super) build: Build,
    pub(super) prior: Option<String>,
    pub(super) body: Value,
    terms: Value,
}
fn price(v: &Value) -> R<Value> {
    if v.is_null() {
        return Ok(Value::Null);
    }
    let amount = v
        .as_f64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|n| n.is_finite() && *n >= 0.0)
        .ok_or(CHANGED)?;
    Ok(json!(amount))
}
pub(super) fn image_plan(data: &Value, build: Build, name: &str) -> R<Plan> {
    let x = data.get("image").unwrap_or(data);
    let intro = text(x, "introduction");
    // The verified V12 snapshot predates metadata markers. Pin its exact
    // published description and size in addition to the signed catalog ID.
    let verified_snapshot = build.image == "b0ba1b15-e03d-401e-9f2d-90fd953f5e60"
        && build.id == "v1.0.2"
        && build.release == "1.0.2"
        && x["size"].as_u64() == Some(277_131_390_980)
        && hex::encode(Sha256::digest(intro.as_bytes()))
            == "0c2a1fd9ea77b0e6c925dd1191afdd4bd4033ff0bfe0f17a13e440a65249e0e1";
    let marked = intro.matches("[suifeng-studio/").count() == 1
        && intro.matches("[suifeng-pair/").count() == 1
        && intro.contains(&format!("[suifeng-studio/{}]", build.release))
        && intro.contains("[suifeng-pair/1]");
    if build.id.is_empty()
        || build.release.is_empty()
        || !valid_image(&build.image)
        || text(x, "id") != build.image
        || text(x, "status") != "available"
        || x["data_center_id"] != 1
        || x["visibility"] != 1
        || !(marked || verified_snapshot)
    {
        return Err(LEGACY.into());
    }
    let kind = match x["original_owner"].as_bool() {
        Some(true) => "private",
        Some(false) => "community",
        _ => return Err(LEGACY.into()),
    };
    // V13 MAGI-2 was validated on 48 GB. Never silently fall back to a 24 GB card.
    let gpu = if marked && intro.contains("[magi2/48G]") {
        "NVIDIA GeForce RTX 4090 48G"
    } else {
        GPU
    };
    let body = json!({"image":build.image,"image_type":kind,"data_center_id":1,"gpu_model":gpu,"gpu_count":1,
        "name":name,"storage":false,"system_disk_expand":true,"system_disk_expand_size":100});
    let terms = json!({"intro":hex::encode(Sha256::digest(intro.as_bytes())),"imageHour":price(&x["price"])?,
        "size":x["size"],"updated":x["update_timestamp"],"type":x["image_type"]});
    Ok(Plan {
        build,
        body,
        subject: "new".into(),
        prior: None,
        terms,
    })
}
impl Platform {
    pub(super) fn boot_plan(&self, row: &Value, guard: &Path, catalog: &impl Policy) -> R<Plan> {
        let image = text(row, "image_id");
        if !managed(row)
            || !self.is_bound(guard, row)
            || text(row, "status") != "shutdown"
            || row["retain"] != true
            || row["gpu_used"] != 1
            || !matches!(
                text(row, "gpu_model"),
                "RTX 4090"
                    | GPU
                    | "RTX 4090 48G"
                    | "NVIDIA GeForce RTX 4090 48G"
                    | "RTX 4090 D 48G"
                    | "NVIDIA GeForce RTX 4090 D 48G"
            )
        {
            return Err(
                "原机未绑定、未留盘或规格不匹配。请到控制台核对并手动启动，未新建实例。".into(),
            );
        }
        let build = catalog.boot(image)?;
        if build.image != image || !catalog.allows(image) {
            return Err(LEGACY.into());
        }
        let subject = text(row, "id").to_owned();
        let terms = json!({"name":row["name"],"hour":price(&row["price_per_hour"])?,
            "base":price(&row["base_price"])?,"imageHour":price(&row["image_price"])?,
            "retainHour":price(&row["retain_price"])?,"bytes":row["retain_size"],"gpu":row["gpu_model"],
            "disk":row["system_disk_size"],"auto":row["auto_shutdown"],"shutdownAction":row["auto_shutdown_action"]});
        // Original-spec boot on the same retained disk. Never reselect a GPU or expand it.
        Ok(Plan {
            build,
            prior: Some(identity(row)?),
            body: json!({"id":subject}),
            subject,
            terms,
        })
    }
}
impl Plan {
    pub(super) fn quote(&self, ticket: &str) -> Value {
        let gpu = if self.prior.is_none() {
            text(&self.body, "gpu_model")
        } else {
            text(&self.terms, "gpu")
        }
        .trim_start_matches("NVIDIA GeForce ");
        json!({"kind":"quote","subject":self.subject,"ticket":ticket,"build":self.build.id,
            "release":self.build.release,"image":self.build.image,"gpu":gpu,"gpuCount":1,
            "diskExpandGb":if self.prior.is_none(){100}else{0},"hour":self.terms["hour"],
            "imageHour":self.terms["imageHour"],"retainHour":self.terms["retainHour"]})
    }
}
