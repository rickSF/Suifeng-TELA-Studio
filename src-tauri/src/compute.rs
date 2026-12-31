// Suifeng TELA Studio • local client for an already-running, private Studio instance.
// The WebView only talks to this process. No remote page gets Tauri permissions.
use crate::paths::AppPaths;
use axum::{
    body::Body,
    extract::{Path, Request, State},
    http::{header, HeaderValue, Method, StatusCode},
    response::Response,
    routing::any,
    Router,
};
use once_cell::sync::Lazy;
use reqwest::{Client, Url};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{sync::Arc, time::Duration};
use tokio::sync::{Mutex, RwLock};
use tower_http::cors::CorsLayer;
use uuid::Uuid;

pub(crate) mod snapshot;

pub const PROTOCOL: &str = "suifeng-studio/1";
const TIMEOUT: Duration = Duration::from_secs(12);
const NETWORK: &str = "无法连接实例。请检查服务地址、证书、实例状态和端口映射。";
const INCOMPATIBLE: &str =
    "需要开启算力接入的随风 Studio 实例。旧镜像、镜像详情页及普通网页版不能连接。";
const EXPIRED: &str = "实例会话已失效，请重新连接。";
pub(crate) const BAD_PASSWORD: &str = "Studio 实例访问密码不正确";
struct Session {
    magi_seen: std::sync::atomic::AtomicBool,
    http: Client,
    endpoint: String,
    key: String,
    cookie: HeaderValue,
    workspace: String,
}
static ACTIVE: Lazy<RwLock<Option<Arc<Session>>>> = Lazy::new(|| RwLock::new(None));
static CHANGE: Mutex<()> = Mutex::const_new(());

fn endpoint(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    let url = Url::parse(raw).map_err(|_| "请输入完整的实例服务地址")?;
    let local =
        url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port().is_some();
    if (!local && url.scheme() != "https")
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
        || raw.contains(['\\', '@'])
        || raw
            .split_once("://")
            .is_none_or(|(_, host)| host.trim_end_matches('/').contains('/'))
    {
        return Err(
            "仅支持实例的 HTTPS 根地址，或 HTTP 本机隧道 127.0.0.1:端口。请移除账号、路径和参数。"
                .into(),
        );
    }
    Ok(url.origin().ascii_serialization())
}
fn check_deployed_build(data:&Value, info:&Value) -> Result<(),String> {
    if data["expectedBuild"].is_null() { return Ok(()) }
    let matches = |v:&str, k:&str| data[v].as_str().is_some_and(|s| !s.is_empty() && info[k]==s);
    if !matches("expectedBuild","buildId") || !matches("expectedModelSet","modelSet") {
        return Err("新实例的程序或模型版本与所选版本不符，已中止连接，未发送工程。请到平台核对计费。".into())
    }
    Ok(())
}
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 96
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
pub(crate) async fn read_json(mut resp: reqwest::Response) -> Result<Value, String> {
    if resp.status() == StatusCode::UNAUTHORIZED {
        return Err(EXPIRED.into());
    }
    if !resp.status().is_success() {
        return Err(INCOMPATIBLE.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|_| NETWORK)? {
        if bytes.len() + chunk.len() > 2_097_152 {
            return Err(INCOMPATIBLE.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| INCOMPATIBLE.into())
}
impl Session {
    fn describe(&self, base: &str) -> Value {
        // The temporary ChenYu origin is native-only. JS uses the local bridge.
        let managed = self.endpoint.ends_with(".chenyu.cn");
        json!({"endpoint":if managed { "" } else { &self.endpoint },
            "provider":managed.then_some("chenyu"),"workspace":self.workspace,
            "base":format!("{base}/compute/{}",self.key)})
    }
    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        self.http
            .request(method, format!("{}{path}", self.endpoint))
            .header(header::COOKIE, self.cookie.clone())
    }
    async fn login(data: &Value) -> Result<Self, String> {
        let endpoint = endpoint(data["endpoint"].as_str().unwrap_or(""))?;
        let password = data["password"].as_str().unwrap_or("").trim();
        if password.is_empty() || password.len() > 1024 {
            return Err("请输入实例的 Studio 访问密码".into());
        }
        let http = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(7))
            .build()
            .map_err(|_| NETWORK)?;
        let url = format!("{endpoint}/api/compute/info");
        let info = read_json(
            http.get(&url)
                .timeout(TIMEOUT)
                .send()
                .await
                .map_err(|_| NETWORK)?,
        )
        .await?;
        if info["protocol"] != PROTOCOL
            || info["authRequired"] != true
            || info["authenticated"] != false
        {
            return Err(INCOMPATIBLE.into());
        }
        let login = http
            .post(format!("{endpoint}/api/auth/login"))
            .json(&json!({"password":password}))
            .timeout(TIMEOUT)
            .send()
            .await
            .map_err(|_| NETWORK)?;
        if login.status() == StatusCode::UNAUTHORIZED {
            return Err(BAD_PASSWORD.into());
        }
        if login.status() != StatusCode::OK {
            return Err(INCOMPATIBLE.into());
        }
        let paired = password.starts_with("sfd1.");
        if paired && (login.headers().get_all(header::SET_COOKIE).iter().count() != 1 ||
            login.headers().get(header::SET_COOKIE).and_then(|h|h.to_str().ok())
            .is_none_or(|s| s.split(';').skip(1).any(|a|a.split('=').next().unwrap_or("").trim().eq_ignore_ascii_case("domain")))){
            return Err(INCOMPATIBLE.into());
        }
        let value = login
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|h| h.to_str().ok())
            .and_then(|s| s.split(';').next())
            .and_then(|s| s.strip_prefix("tela_session="))
            .filter(|s| s.len() == 48 && s.bytes().all(|b| b.is_ascii_alphanumeric()))
            .ok_or(INCOMPATIBLE)?;
        let mut cookie =
            HeaderValue::from_str(&format!("tela_session={value}")).map_err(|_| INCOMPATIBLE)?;
        cookie.set_sensitive(true);
        if paired && read_json(login).await? != json!({"ok":true}) {return Err(INCOMPATIBLE.into());}
        let mut session = Session {
            magi_seen: std::sync::atomic::AtomicBool::new(false),
            http,
            endpoint,
            cookie,
            key: Uuid::new_v4().simple().to_string(),
            workspace: String::new(),
        };
        let check = async {
            let info = read_json(
                session
                    .request(Method::GET, "/api/compute/info")
                    .timeout(TIMEOUT)
                    .send()
                    .await
                    .map_err(|_| NETWORK)?,
            )
            .await?;
            let id = info["instanceId"]
                .as_str()
                .filter(|s| valid_id(s))
                .ok_or(INCOMPATIBLE)?;
            if info["authenticated"] != true || info["protocol"] != PROTOCOL || info["authRequired"] != true
                || (paired && (id.len()!=64 || !id.bytes().all(|b|b.is_ascii_hexdigit() && !b.is_ascii_uppercase()))) {
                return Err(INCOMPATIBLE.to_string());
            }
            check_deployed_build(data,&info)?;
            let boot = read_json(
                session
                    .request(Method::POST, "/api/invoke/get_bootstrap_info")
                    .json(&json!({}))
                    .timeout(Duration::from_secs(30))
                    .send()
                    .await
                    .map_err(|_| NETWORK)?,
            )
            .await?;
            if !boot["paths"].is_object() || !boot["mediaToken"].is_string() {
                return Err(INCOMPATIBLE.into());
            }
            Ok(hex::encode(Sha256::digest(format!(
                "{}\n{id}",
                session.endpoint
            ))))
        }
        .await;
        match check {
            Ok(workspace) => {
                session.workspace = workspace;
                Ok(session)
            }
            Err(e) => {
                session.logout().await;
                Err(e)
            }
        }
    }
    async fn push_project(&self, paths: &AppPaths, id: &str) -> Result<String, String> {
        let (tmp, sha) = snapshot::export(paths, id).await?;
        let f = tokio::fs::File::open(&tmp.0)
            .await
            .map_err(|_| "工程包读取失败")?;
        let len = f.metadata().await.map_err(|_| "工程包读取失败")?.len();
        let resp = self
            .request(Method::POST, "/api/compute/project")
            .header("x-studio-sha256", sha)
            .header(header::CONTENT_LENGTH, len)
            .body(reqwest::Body::wrap_stream(
                tokio_util::io::ReaderStream::new(f),
            ))
            .timeout(Duration::from_secs(3600))
            .send()
            .await
            .map_err(|_| "上传中断，请先检查云端项目列表后再重试")?;
        if !resp.status().is_success() {
            return Err("上传失败，请检查服务、上传限制和实例磁盘空间".into());
        }
        let out = read_json(resp).await?;
        out["id"]
            .as_str()
            .filter(|id| valid_id(id))
            .map(String::from)
            .ok_or(INCOMPATIBLE.into())
    }
    async fn fetch_project(&self, paths: &AppPaths, id: &str) -> Result<String, String> {
        if !valid_id(id) {
            return Err("无效工程编号".into());
        }
        let resp = self
            .request(Method::GET, &format!("/api/compute/project/{id}"))
            .timeout(Duration::from_secs(3600))
            .send()
            .await
            .map_err(|_| NETWORK)?;
        if !resp.status().is_success() {
            return Err("工程导出失败，请检查实例及工程素材是否完整".into());
        }
        let sha = resp
            .headers()
            .get("x-studio-sha256")
            .and_then(|h| h.to_str().ok())
            .ok_or(INCOMPATIBLE)?
            .to_owned();
        snapshot::receive(paths, resp.bytes_stream(), &sha).await
    }
    async fn logout(&self) {
        let _ = self
            .request(Method::POST, "/api/auth/logout")
            .timeout(Duration::from_secs(2))
            .send()
            .await;
    }
}
#[cfg(all(feature="desktop",windows))]
pub(crate) async fn check_idle(key:&Value)->Result<(),String>{
    let s=ACTIVE.read().await.clone().filter(|s| Some(s.key.as_str())==key.as_str()).ok_or(EXPIRED)?;
    if s.magi_seen.load(std::sync::atomic::Ordering::Acquire) {
        let status = read_json(s.request(Method::GET, "/magi2/status")
            .timeout(TIMEOUT).send().await.map_err(|_| NETWORK)?).await?;
        if status["busy"] != false {
            return Err("MAGI-2 任务未完成或状态不明，未关机。".into());
        }
    }
    let state=read_json(s.request(Method::GET,"/api/runtime-state").timeout(TIMEOUT).send().await.map_err(|_|NETWORK)?).await?;
    if !state["activeTasks"].as_array().is_some_and(Vec::is_empty)
        || !["liveJobs", "downloads"].iter().all(|k| state[*k].as_object().is_some_and(serde_json::Map::is_empty))
    {
        return Err("实例还有任务或下载，请完成后再关机。".into());
    }
    let engine=read_json(s.request(Method::POST,"/api/invoke/engine_status").json(&json!({})).timeout(TIMEOUT).send().await.map_err(|_|NETWORK)?).await?;
    if engine["gpuBusy"]!=false || engine["activeJobs"]!=0{return Err("引擎忙碌或状态不明，未关机。".into())}
    Ok(())
}
pub async fn control(
    paths: &AppPaths,
    base: &str,
    action: &str,
    data: Value,
) -> Result<Value, String> {
    if action == "status" {
        return Ok(ACTIVE
            .read()
            .await
            .as_ref()
            .map_or(Value::Null, |s| s.describe(base)));
    }
    let _lock = CHANGE
        .try_lock()
        .map_err(|_| "正在切换或取回作品，请稍候")?;
    let current = ACTIVE.read().await.clone();
    if current.as_ref().map(|c| c.key.as_str()) != data["key"].as_str() {
        return Err("算力已在其他页面切换，请刷新后再操作".into());
    }
    let next = match action {
        "connect" => {
            if let Some(old) = current.as_ref() {
                if endpoint(data["endpoint"].as_str().unwrap_or(""))? != old.endpoint {
                    return Err("请先切回本地，再更换云端实例。".into());
                }
            }
            #[cfg(all(feature="desktop",windows))]
            let data = if let Some(id) = data["expectedBuild"].as_str() {
                let provider=data["expectedProvider"].as_str().unwrap_or("xgc");
                let entry=crate::catalog::read(&paths.data_dir)?.select(provider,id)
                    .map_err(|_|"云端版本状态发生变化。已停止连接，请核对已受理实例和费用。")?;
                let mut verified=data.clone();
                verified["expectedModelSet"]=json!(entry.model_set);
                verified
            } else { data.clone() };
            Some(Arc::new(Session::login(&data).await?))
        },
        "disconnect" => None,
        "pull" => {
            return pull(
                paths,
                current.ok_or(EXPIRED)?,
                data["id"].as_str().unwrap_or(""),
            )
            .await
        }
        _ => return Err("不支持此操作".into()),
    };
    let mut result = next.as_ref().map_or(Value::Null, |s| s.describe(base));
    if let Some(project) = data["projectId"].as_str() {
        let copied = match (&current, &next) {
            (None, Some(s)) => s.push_project(paths, project).await,
            (Some(s), None) => s.fetch_project(paths, project).await,
            _ => Err("请先切回本地再更换实例".into()),
        };
        match copied {
            Ok(id) => {
                result =
                    json!({"projectId":id,"endpoint":next.as_ref().filter(|s| !s.endpoint.ends_with(".chenyu.cn")).map(|s|s.endpoint.as_str())});
            }
            Err(err) => {
                if let Some(s) = next {
                    s.logout().await;
                }
                return Err(err);
            }
        }
    }
    #[cfg(all(feature = "desktop", windows))]
    crate::chenyu::remember(&paths.data_dir, data["chenyuChoice"].as_str()
        .filter(|_| next.as_ref().is_some_and(|s| s.endpoint.ends_with(".chenyu.cn"))));
    *ACTIVE.write().await = next;
    if let Some(prev) = current {
        prev.logout().await;
    }
    Ok(result)
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn compute_control(
    state: tauri::State<'_, crate::commands::AppState>,
    action: String,
    payload: Value,
) -> Result<Value, String> {
    let mut payload = payload;
    if let Some(fields) = payload.as_object_mut() { fields.remove("chenyuChoice"); }
    control(&state.paths, &state.media_server.base_url, &action, payload).await
}

fn magi_route(method: &Method, path: &str) -> bool {
    match *method {
        Method::POST => path == "magi2/render" || path.strip_prefix("magi2/cancel/")
            .is_some_and(|id| id.len()==32 && id.bytes().all(|b|matches!(b,b'0'..=b'9'|b'a'..=b'f'))),
        Method::GET => path == "magi2/status" || path.strip_prefix("magi2/video/")
            .is_some_and(|id| id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))),
        _ => false,
    }
}
fn magi_host(endpoint: &str) -> bool {
    endpoint.strip_prefix("https://").and_then(|h| h.strip_suffix("-80.container.x-gpu.com"))
        .is_some_and(|id| (8..=32).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()))
}
fn allowed(method: &Method, path: &str) -> bool {
    if magi_route(method, path) { return true; }
    match *method {
        Method::POST => {
            path == "api/upload" || path.strip_prefix("api/invoke/").is_some_and(valid_id)
        }
        Method::GET | Method::HEAD => {
            matches!(
                path,
                "media"
                    | "api/events"
                    | "api/auth/status"
                    | "api/compute/info"
                    | "api/runtime-state"
                    | "api/download"
            ) || path.strip_prefix("api/tasks/").is_some_and(valid_id)
        }
        _ => false,
    }
}
#[derive(Clone)]
struct Gate {
    host: String,
    origins: Vec<HeaderValue>,
}
pub fn router(host: String, web: bool) -> Router {
    let origins = if web {
        vec![HeaderValue::from_str(&format!("http://{host}")).expect("loopback address")]
    } else {
        let mut origins = vec![
            HeaderValue::from_static("http://tauri.localhost"),
            HeaderValue::from_static("https://tauri.localhost"),
            HeaderValue::from_static("tauri://localhost"),
        ];
        if cfg!(debug_assertions) {
            origins.push(HeaderValue::from_static("http://127.0.0.1:1420"))
        }
        origins
    };
    let cors = CorsLayer::new()
        .allow_origin(origins.clone())
        .allow_methods([Method::GET, Method::HEAD, Method::POST])
        .allow_headers([header::CONTENT_TYPE, header::RANGE])
        .expose_headers([header::CONTENT_RANGE, header::CONTENT_DISPOSITION]);
    Router::new()
        .route("/compute/{key}/{*path}", any(proxy))
        .layer(cors)
        .with_state(Gate { host, origins })
}
mod magi_body;
use magi_body::magi_body;

async fn proxy(
    State(gate): State<Gate>,
    Path((key, path)): Path<(String, String)>,
    req: Request,
) -> Result<Response, StatusCode> {
    let headers = req.headers();
    let method = req.method().clone();
    if headers.get(header::HOST).and_then(|h| h.to_str().ok()) != Some(gate.host.as_str())
        || !allowed(&method, &path)
        || headers
            .get(header::ORIGIN)
            .map_or(method == Method::POST, |o| !gate.origins.contains(o))
    {
        return Err(StatusCode::FORBIDDEN);
    }
    let s = ACTIVE
        .read()
        .await
        .clone()
        .filter(|s| s.key == key)
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let magi = magi_route(&method, &path);
    if magi && (!magi_host(&s.endpoint) || req.uri().query().is_some()) {
        return Err(StatusCode::FORBIDDEN);
    }
    let mut target = format!("/{path}");
    if let Some(query) = req.uri().query() {
        target.push('?');
        target.push_str(query)
    }
    let mut builder = s.request(method.clone(), &target);
    if magi {
        builder = builder.header(header::ORIGIN, &s.endpoint).header("X-Studio-Magi", "1");
    }
    for name in [header::RANGE, header::CONTENT_TYPE, header::CONTENT_LENGTH] {
        if magi && method == Method::POST { break; }
        if let Some(v) = headers.get(&name) {
            builder = builder.header(name, v.clone());
        }
    }
    if magi && method == Method::POST {
        let body = if path.starts_with("magi2/cancel/") {
            let bytes=axum::body::to_bytes(req.into_body(),32).await.map_err(|_| StatusCode::BAD_REQUEST)?;
            if bytes.as_ref()!=b"{}" { return Err(StatusCode::BAD_REQUEST); }
            serde_json::json!({})
        } else { magi_body(req).await? };
        builder = builder.json(&body);
    } else if method == Method::POST {
        builder = builder.body(reqwest::Body::wrap_stream(
            req.into_body().into_data_stream(),
        ));
    }
    let timeout = if path == "api/upload" {
        3600
    } else if method == Method::POST {
        120
    } else {
        30
    };
    let upstream = tokio::time::timeout(Duration::from_secs(timeout), builder.send())
        .await
        .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
        .map_err(|_| StatusCode::BAD_GATEWAY)?;
    if upstream.status().is_redirection() {
        return Err(StatusCode::BAD_GATEWAY);
    }
    if magi && upstream.status().is_success() && upstream.headers()
        .get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok())
        .is_some_and(|t| t.starts_with("application/json")) {
        s.magi_seen.store(true, std::sync::atomic::Ordering::Release);
    }
    let mut resp = Response::builder()
        .status(upstream.status())
        .header("cache-control", "private, no-store")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'; sandbox")
        .header("referrer-policy", "no-referrer");
    for name in [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_DISPOSITION,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
    ] {
        if let Some(v) = upstream.headers().get(&name) {
            resp = resp.header(name, v);
        }
    }
    resp.body(Body::from_stream(upstream.bytes_stream()))
        .map_err(|_| StatusCode::BAD_GATEWAY)
}

pub fn kind(ext: &str) -> Option<&'static str> {
    match ext {
        "mp4" | "webm" | "mov" | "mkv" => Some("video"),
        "png" | "jpg" | "jpeg" | "webp" => Some("image"),
        _ => None,
    }
}
pub async fn digest(file: &std::path::Path) -> std::io::Result<String> {
    use tokio::io::AsyncReadExt;
    let mut hash = Sha256::new();
    let mut f = tokio::fs::File::open(file).await?;
    let mut buf = vec![0; 128 * 1024];
    loop {
        let n = f.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Ok(hex::encode(hash.finalize()))
}
async fn pull(paths: &AppPaths, s: Arc<Session>, id: &str) -> Result<Value, String> {
    use crate::history::{self, GenerationRecord};
    use tokio::{fs, io::AsyncWriteExt};
    const INVALID: &str = "云端成片不完整或格式不支持，未写入历史。";
    const IO: &str = "写入本机失败，请检查输出目录和磁盘空间。";
    if !valid_id(id) {
        return Err(INVALID.into());
    }
    let meta = read_json(
        s.request(Method::POST, "/api/invoke/get_generation_record")
            .json(&json!({"recordId":id}))
            .timeout(TIMEOUT)
            .send()
            .await
            .map_err(|_| NETWORK)?,
    )
    .await?;
    if meta["id"] != id || meta["status"] != "succeeded" {
        return Err(INVALID.into());
    }
    let mut stream = s
        .request(Method::GET, &format!("/api/compute/output/{id}"))
        .timeout(Duration::from_secs(3600))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if stream.status() == StatusCode::UNAUTHORIZED {
        return Err(EXPIRED.into());
    }
    if stream.status() != StatusCode::OK {
        return Err(INVALID.into());
    }
    let length = stream
        .content_length()
        .filter(|n| *n > 0 && *n <= 32 * 1024 * 1024 * 1024)
        .ok_or(INVALID)?;
    let field = |key: &str| {
        stream
            .headers()
            .get(key)
            .and_then(|h| h.to_str().ok())
            .map(String::from)
            .ok_or(INVALID)
    };
    let expected = field("x-studio-sha256")?;
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(INVALID.into());
    }
    let ext = field("x-studio-ext")?;
    let media = kind(&ext).ok_or(INVALID)?;
    if meta["mediaKind"] != media {
        return Err(INVALID.into());
    }
    let local_id = format!(
        "cloud_{}",
        hex::encode(Sha256::digest(format!("{}:{id}:{expected}", s.workspace)))
    );
    let dir = paths.outputs_dir.join("cloud");
    fs::create_dir_all(&dir).await.map_err(|_| IO)?;
    if !fs::canonicalize(&dir)
        .await
        .map_err(|_| IO)?
        .starts_with(fs::canonicalize(&paths.outputs_dir).await.map_err(|_| IO)?)
    {
        return Err(IO.into());
    }
    let rel = format!("outputs/cloud/{local_id}.{ext}");
    let dest = paths.root_dir.join(&rel);
    if dest.exists() {
        if digest(&dest).await.map_err(|_| IO)? != expected {
            return Err("本地已有同名文件且内容不同，已保留原文件。".into());
        }
        if history::get_record(paths, &local_id).is_ok() {
            return Ok(json!({"path":rel,"existing":true}));
        }
    } else {
        let tmp = dir.join(format!(".{}.part", Uuid::new_v4()));
        let mut out = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)
            .await
            .map_err(|_| IO)?;
        let download = async {
            let mut total = 0;
            let mut hash = Sha256::new();
            while let Some(chunk) = stream.chunk().await.map_err(|_| NETWORK)? {
                total += chunk.len() as u64;
                if total > length {
                    return Err(INVALID);
                }
                hash.update(&chunk);
                out.write_all(&chunk).await.map_err(|_| IO)?;
            }
            out.flush().await.map_err(|_| IO)?;
            drop(out);
            if total != length || hex::encode(hash.finalize()) != expected {
                return Err(INVALID);
            }
            let mut cmd = crate::process::silent_tokio_cmd(&paths.ffprobe_bin);
            cmd.kill_on_drop(true)
                .args([
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file",
                    "-format_whitelist",
                    "mov,matroska,webm,image2,png_pipe,jpeg_pipe,webp_pipe",
                    "-select_streams",
                    "v:0",
                    "-show_entries",
                    "stream=width,height",
                    "-of",
                    "json",
                ])
                .arg(&tmp);
            let probe = tokio::time::timeout(Duration::from_secs(30), cmd.output())
                .await
                .map_err(|_| INVALID)?
                .map_err(|_| "未找到本机 FFprobe，无法校验成片。")?;
            let p: Value = serde_json::from_slice(&probe.stdout).map_err(|_| INVALID)?;
            if !probe.status.success()
                || ["width", "height"]
                    .iter()
                    .any(|key| p["streams"][0][key].as_u64().unwrap_or(0) == 0)
            {
                return Err(INVALID);
            }
            fs::rename(&tmp, &dest).await.map_err(|_| IO)?;
            Ok(())
        }
        .await;
        if let Err(err) = download {
            let _ = fs::remove_file(tmp).await;
            return Err(err.into());
        }
    }
    // Never import any server paths, ids, project references or parameter blobs.
    let mut record = GenerationRecord::new(
        "cloud",
        media,
        meta["taskKind"].as_str().unwrap_or("export"),
        "succeeded",
        0,
        0,
        meta["prompt"].as_str().unwrap_or(""),
    );
    record.source_label = "云端取回".into();
    record.id = local_id;
    record.output_rel_path = Some(rel.clone());
    record.file_size_bytes = Some(length);
    record.width = meta["width"].as_u64().and_then(|n| n.try_into().ok());
    record.height = meta["height"].as_u64().and_then(|n| n.try_into().ok());
    record.model = meta["model"].as_str().map(String::from);
    record.media_duration_sec = meta["mediaDurationSec"].as_f64();
    record.seed = meta["seed"].as_i64();
    history::record_generation(None, paths, record)
        .map_err(|_| "文件已取回，写入历史失败，可再次点击修复。")?;
    Ok(json!({"path":rel,"existing":false}))
}

#[cfg(test)]
mod tests {
    #[test]
    fn new_instance_must_report_selected_build_and_model_revision() {
        let request=serde_json::json!({"expectedBuild":"r4","expectedModelSet":"qwen4"});
        let ok=serde_json::json!({"buildId":"r4","modelSet":"qwen4"});
        assert!(super::check_deployed_build(&request,&ok).is_ok());
        for wrong in [serde_json::json!({}),serde_json::json!({"buildId":"r3","modelSet":"qwen4"}),
                      serde_json::json!({"buildId":"r4","modelSet":"qwen3"})] {
            assert!(super::check_deployed_build(&request,&wrong).is_err());
        }
        assert!(super::check_deployed_build(&serde_json::json!({}), &serde_json::json!({})).is_ok());
    }
    use super::*;
    #[test]
    fn service_roots_only() {
        for bad in [
            "http://site.test",
            "http://localhost:8188",
            "https://a:b@site.test",
            "https://site.test?key=1",
            "https://site.test/#h",
            "https://site.test/my/path",
            "file:///file",
            "https://site.test/admin/..",
        ] {
            assert!(endpoint(bad).is_err(), "{bad}");
        }
        assert_eq!(
            endpoint("https://instance.test/").unwrap(),
            "https://instance.test"
        );
        assert_eq!(
            endpoint("http://127.0.0.1:8188").unwrap(),
            "http://127.0.0.1:8188"
        );
    }
    #[test]
    fn private_routes_are_not_relayed() {
        for path in [
            "mcp",
            "api/auth/login",
            "api/auth/logout",
            "api/local-compute",
            "api/invoke/../upload",
            "//other",
            "api/tasks/../../x",
        ] {
            assert!(!allowed(&Method::GET, path) && !allowed(&Method::POST, path));
        }
        assert!(allowed(&Method::POST, "api/invoke/quick_run_video"));
        assert!(!allowed(&Method::GET, "api/invoke/quick_run_video"));
        assert!(allowed(&Method::GET, "api/tasks/wt_ab12"));
        assert!(kind("exe").is_none());
    }
}

#[cfg(test)]
#[test]
fn magi_bridge_scope() {
    assert!(magi_host("https://abc123def-80.container.x-gpu.com"));
    for bad in ["https://bad.xyz-80.container.x-gpu.com", "https://abc123def-80.container.x-gpu.com.example.org", "http://abc123def-80.container.x-gpu.com"] {
        assert!(!magi_host(bad));
    }
    assert!(allowed(&Method::POST, "magi2/render"));
    assert!(allowed(&Method::GET, "magi2/status"));
    assert!(allowed(&Method::GET, "magi2/video/0123456789abcdef0123456789abcdef"));
    assert!(!allowed(&Method::GET, "magi2/render"));
    for p in ["magi2/", "magi2/video/foo", "magi2/video/../api", "magi2/video/0123456789abcdef0123456789abcdef/"] {
        assert!(!allowed(&Method::GET, p));
        assert!(!allowed(&Method::POST, p));
    }
}
