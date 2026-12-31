//! Payment consent lives only in memory. A separate on-disk reservation
//! prevents a second order after a crash or uncertain platform response.
use super::*;
use std::time::Instant;
use uuid::Uuid;

pub(super) static QUOTES: Book = Book::new();
pub(super) struct Book(std::sync::Mutex<Option<Offer>>);
struct Offer {
    at: Instant,
    ticket: String,
    context: Value,
    plan: Plan,
}
impl Book {
    #[cfg(test)]
    pub(super) fn test_order_name(&self) -> String {
        text(&self.0.lock().unwrap().as_ref().unwrap().plan.body, "name").to_owned()
    }
    pub(super) const fn new() -> Self {
        Self(std::sync::Mutex::new(None))
    }
    pub(super) fn clear(&self) {
        if let Ok(mut q) = self.0.lock() {
            *q = None
        }
    }
    fn begin(&self, input: &Value, context: &Value) -> R<Option<Offer>> {
        let offer = self.0.lock().map_err(|_| CHANGED)?.take();
        if input["start"].is_null() && input["ticket"].is_null() {
            return Ok(None);
        }
        let offer = offer.ok_or(CHANGED)?;
        if input["start"] != offer.plan.subject
            || input["ticket"] != offer.ticket
            || offer.context != *context
            || offer.at.elapsed() >= Duration::from_secs(120)
        {
            return Err(CHANGED.into());
        }
        Ok(Some(offer))
    }
    fn save(&self, plan: Plan, context: Value) -> R<Decision> {
        let ticket = Uuid::new_v4().simple().to_string();
        let reply = plan.quote(&ticket);
        *self.0.lock().map_err(|_| CHANGED)? = Some(Offer {
            at: Instant::now(),
            ticket,
            plan,
            context,
        });
        Ok(Decision::Quote(reply))
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Pending {
    account: String,
    image: String,
    name: String,
    build: Option<String>,
    before: Option<String>,
}
impl Pending {
    fn reserve(api: &Platform, plan: &Plan, guard: &Path) -> R<Self> {
        use std::io::Write;
        let pending = Self {
            account: api.account(),
            image: plan.build.image.clone(),
            name: text(&plan.body, "name").to_owned(),
            build: plan.prior.is_none().then(|| plan.build.id.clone()),
            before: plan
                .prior
                .as_ref()
                .map(|s| hex::encode(Sha256::digest(s.as_bytes()))),
        };
        let buf = serde_json::to_vec(&pending).map_err(|_| UNKNOWN)?;
        let mut lock = std::fs::File::create_new(guard).map_err(|_| UNKNOWN)?;
        lock.write_all(&buf)
            .and_then(|_| lock.sync_all())
            .map_err(|_| UNKNOWN)?;
        Ok(pending)
    }
    fn matches(&self, api: &Platform, row: &Value) -> bool {
        let Ok(id) = identity(row) else { return false };
        self.account == api.account()
            && self.image == text(row, "image_id")
            && managed(row)
            && match &self.before {
                Some(tag) => *tag == hex::encode(Sha256::digest(id.as_bytes())),
                None => self.name == text(row, "name") && self.build.is_some(),
            }
    }
    fn recover(api: &Platform, row: &Value, guard: &Path) -> Option<Self> {
        // Unknown legacy or corrupt reservations remain blocking for paid operations.
        let rec: Self = serde_json::from_slice(&std::fs::read(guard).ok()?).ok()?;
        rec.matches(api, row).then_some(rec)
    }
}
pub(super) enum Decision {
    Quote(Value),
    Choose(Vec<Value>),
    Ready(Value, Option<String>),
    NoCard,
}
impl Platform {
    fn account(&self) -> String {
        let mut h = Sha256::new();
        h.update(b"xgc-order/v1\0");
        h.update(self.token.as_bytes());
        hex::encode(h.finalize())
    }
    pub(super) fn finish_order(&self, row: &Value, guard: &Path) {
        if Pending::recover(self, row, guard).is_some() {
            let _ = std::fs::remove_file(guard);
        }
    }
    async fn wait_running(&self, mut row: Value) -> R<Value> {
        let original = identity(&row)?;
        for _ in 0..36 {
            if identity(&row)? != original {
                return Err(UNKNOWN.into());
            }
            match text(&row, "status") {
                "running" => return Ok(row),
                "deploying" | "booting" => self.sleep(5).await,
                _ => return Err(UNKNOWN.into()),
            }
            row = self.same_instance(text(&row, "id")).await?;
        }
        Err("实例还在启动，请稍后再连接。请在控制台核对计费状态。".into())
    }
    async fn reconcile(&self, pending: &Pending, ack: Option<&str>) -> R<Decision> {
        let rows = self.list().await.map_err(|_| UNKNOWN)?;
        let mut found = rows.into_iter().filter(|row| pending.matches(self, row));
        let row = found.next().ok_or(UNKNOWN)?;
        if found.next().is_some() || ack.is_some_and(|id| id != text(&row, "id")) {
            return Err(UNKNOWN.into());
        }
        let ready = self.wait_running(row).await?;
        if !pending.matches(self, &ready) {
            return Err(UNKNOWN.into());
        }
        Ok(Decision::Ready(ready, pending.build.clone()))
    }
    pub(super) async fn acquire<C: Policy>(
        &self,
        input: &Value,
        current: &Value,
        guard: &Path,
        book: &Book,
        read: impl Fn() -> R<C>,
    ) -> R<Decision> {
        let version = input["version"].as_str().unwrap_or("auto");
        let choice = input["choice"].as_str().unwrap_or("");
        let context = json!({"account":self.account(),"version":version,"choice":choice,"project":input["projectId"]});
        if !input["existingOnly"].is_null() {
            book.clear();
            if input["existingOnly"] != true
                || !current.is_null()
                || !input["ticket"].is_null()
                || !input["start"].is_null()
                || (!input["choice"].is_null() && !input["choice"].is_string())
                || (!input["version"].is_null() && !input["version"].is_string())
            {
                return Err(CHANGED.into());
            }
            let rows = self.list().await?;
            let catalog = read()?;
            let build = catalog.deploy(version)?;
            if !crate::catalog::is_unreserved_xgc(&build.image) || !catalog.allows(&build.image) {
                return Err(LEGACY.into());
            }
            return self.select_running(rows, build, choice);
        }
        let consent = book.begin(input, &context)?;
        if (!input["choice"].is_null() && !input["choice"].is_string())
            || (!input["version"].is_null() && !input["version"].is_string())
            || (consent.is_some() && !current.is_null())
        {
            return Err(CHANGED.into());
        }
        for attempt in 0..MAX_ATTEMPTS {
            let rows = self.list().await?;
            let catalog = read()?;
            let target = self.target(rows, &catalog, choice, current)?;
            let plan = match target {
                Target::Choose(options) => {
                    if consent.is_some() {
                        return Err(CHANGED.into());
                    }
                    return Ok(Decision::Choose(options));
                }
                Target::Existing(row) if text(&row, "status") != "shutdown" => {
                    if consent.is_some() {
                        return Err(CHANGED.into());
                    }
                    let row = self.wait_running(row).await?;
                    let build = Pending::recover(self, &row, guard).and_then(|p| p.build);
                    return Ok(Decision::Ready(row, build));
                }
                _ if guard.try_exists().map_err(|_| UNKNOWN)? => return Err(UNKNOWN.into()),
                Target::Existing(row) => self.boot_plan(&row, guard, &catalog)?,
                Target::New => {
                    let build = catalog.deploy(version)?;
                    if !valid_image(&build.image) || !catalog.allows(&build.image) {
                        return Err(LEGACY.into());
                    }
                    if consent
                        .as_ref()
                        .is_some_and(|q| q.plan.build != build || q.plan.prior.is_some())
                    {
                        return Err(CHANGED.into());
                    }
                    let name = consent
                        .as_ref()
                        .map(|q| text(&q.plan.body, "name").to_owned())
                        .unwrap_or_else(|| {
                            format!("{NAME}-{}", &Uuid::new_v4().simple().to_string()[..12])
                        });
                    let image = self.call(&format!("image/{}", build.image), None).await?;
                    image_plan(&image, build, &name)?
                }
            };
            let Some(ref approved) = consent else {
                return book.save(plan, context);
            };
            if approved.plan != plan {
                return Err(CHANGED.into());
            }
            // An image lookup may race another deployment or a signed catalog update.
            // Recheck both before each mutation, including explicit no-stock retries.
            let latest = self.list().await?;
            let policy = read()?;
            match self.target(latest, &policy, choice, current)? {
                Target::New
                    if plan.prior.is_none()
                        && policy.deploy(version)? == plan.build
                        && policy.allows(&plan.build.image) => {}
                Target::Existing(row)
                    if plan.prior.is_some() && self.boot_plan(&row, guard, &policy)? == plan => {}
                _ => return Err(CHANGED.into()),
            }
            if approved.at.elapsed() >= Duration::from_secs(120) {
                return Err(CHANGED.into());
            }
            let pending = Pending::reserve(self, &plan, guard)?;
            let path = if plan.prior.is_some() {
                "instance/boot"
            } else {
                "instance/deploy"
            };
            match self.call(path, Some(plan.body)).await {
                Err(e) if e == "no_capacity" => {
                    std::fs::remove_file(guard).map_err(|_| UNKNOWN)?;
                    if attempt + 1 < MAX_ATTEMPTS {
                        self.sleep([3, 6, 10][attempt]).await
                    }
                }
                Err(_) => return self.reconcile(&pending, None).await,
                Ok(data) => {
                    let id = if plan.prior.is_some() {
                        plan.subject.as_str()
                    } else {
                        text(&data, "id")
                    };
                    if !valid_id(id) || (!data["id"].is_null() && data["id"] != id) {
                        return Err(UNKNOWN.into());
                    }
                    return self.reconcile(&pending, Some(id)).await;
                }
            }
        }
        Ok(Decision::NoCard)
    }
}
