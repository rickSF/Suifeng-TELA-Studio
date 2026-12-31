//! Creative tools share the Studio controller, workspace, history and cancellation.
use super::AppState;
use crate::error::{AppError, AppResult};
use crate::events::AppEventSink;
use crate::history::{self, GenerationRecord};
use crate::media::ffmpeg;
use crate::paths::AppPaths;
use crate::project::store::now_ms;
use crate::quick_lab::{store::push_history_item, QuickOutputItem};
use crate::tela::controller::{ProgressReporter, RenderController};
use crate::tela::{cli, doctor::scan_model_inventory, refmod};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

// The CLI only publishes in_progress. Finish exactly this creative job on every exit,
// including errors while probing, saving or indexing an otherwise successful render.
struct CreativeProgress<'a> {
    reporter: ProgressReporter<'a>,
    controller: &'a RenderController,
    start: std::time::Instant,
    saved: bool,
}

impl<'a> CreativeProgress<'a> {
    fn new(events: &'a AppEventSink, controller: &'a RenderController, id: &str, title: &str) -> Self {
        Self {
            reporter: ProgressReporter::new(Some(events), id, "quick", id, title),
            controller,
            start: std::time::Instant::now(),
            saved: false,
        }
    }
}

impl Drop for CreativeProgress<'_> {
    fn drop(&mut self) {
        let elapsed = self.start.elapsed().as_secs_f64();
        if self.saved {
            self.reporter.completed("创作完成", elapsed, 0);
        } else if self.controller.is_cancelled() {
            self.reporter.cancelled(elapsed, 0);
        } else {
            self.reporter.failed("创作失败", 0, elapsed, 0, "请在任务队列中查看错误详情");
        }
    }
}

#[derive(Debug, Deserialize, Default)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct CreativeRequest {
    pub kind: String,
    pub canvas: Option<String>,
    pub mask: Option<String>,
    pub refs: Vec<String>,
    pub prompt: String,
    pub source_card: String,
    pub name: String,
    pub description: String,
    pub dtype: String,
    pub concept: String,
    pub retention: Option<f64>,
    pub frames: Option<u32>,
    pub max_seconds: Option<f64>,
    pub size: Option<f64>,
    pub denoise: Option<f64>,
    pub grow: Option<u32>,
    pub feather: Option<u32>,
    pub invert: bool,
    pub steps: Option<u32>,
    pub seed: Option<i64>,
    pub png: Option<String>,
}
fn invalid(s: &str) -> AppError {
    AppError::msg(s.to_owned())
}
fn input(paths: &AppPaths, rel: &str) -> AppResult<PathBuf> {
    let path = paths.resolve_safe_rel_path_in(rel, &["projects/", "outputs/"])?;
    if !path.metadata().is_ok_and(|m| m.is_file() && m.len() > 0)
        || !matches!(
            ext(&path).as_str(),
            "png" | "jpg" | "jpeg" | "webp" | "bmp" | "mp4" | "mov" | "mkv" | "webm" | "avi"
        )
    {
        return Err(invalid("请选择已暂存的图片或视频，原文件可能已失效"));
    }
    Ok(path)
}
fn ext(p: &Path) -> String {
    p.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}
fn is_movie(p: &Path) -> bool {
    matches!(ext(p).as_str(), "mp4" | "mov" | "mkv" | "webm" | "avi")
}
fn save_mask(paths: &AppPaths, txt: &str) -> AppResult<Value> {
    use base64::Engine;
    if txt.len() > 12 * 1024 * 1024 {
        return Err(invalid("蒙版文件过大，请降低分辨率"));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(txt)
        .map_err(|_| invalid("蒙版编码无效"))?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") || bytes.len() < 45 {
        return Err(invalid("请使用有效的 PNG 蒙版"));
    }
    let rel = format!("outputs/quick/inputs/mask_{}.png", Uuid::new_v4().simple());
    let file = paths.resolve_safe_rel_path_in(&rel, &["outputs/"])?;
    fs::create_dir_all(file.parent().unwrap())?;
    fs::write(file, bytes)?;
    Ok(json!({"relPath":rel}))
}
fn card_args(r: &CreativeRequest) -> AppResult<Vec<String>> {
    if r.name.trim().is_empty()
        || r.name.chars().count() > 64
        || r.refs.is_empty()
        || r.refs.len() > 16
        || r.description.chars().count() > 1000
    {
        return Err(invalid(
            "请填写 1 至 64 字的卡名、选择 1 至 16 份素材，说明最多 1000 字",
        ));
    }
    let dtype = if r.dtype.is_empty() { "f16" } else { &r.dtype };
    if !matches!(dtype, "f16" | "bf16" | "f32") {
        return Err(invalid("角色卡精度无效"));
    }
    let retention = r.retention.unwrap_or(0.8);
    if !(0.0..=1.).contains(&retention) {
        return Err(invalid("保留度应在 0 至 1 之间"));
    }
    let mut args = vec![
        "--retention".to_string(),
        retention.to_string(),
        "--dtype".to_string(),
        dtype.to_string(),
    ];
    if !r.concept.is_empty() {
        if r.concept.chars().count() > 100
            || r.concept.starts_with('-')
            || r.concept.chars().any(char::is_control)
        {
            return Err(invalid("请填写简短概念名称"));
        }
        args.extend(["--concept".into(), r.concept.clone()]);
    }
    if let Some(n) = r.frames {
        if !(1..=361).contains(&n) {
            return Err(invalid("采样帧数范围 1 至 361"));
        }
        args.extend(["--frames".into(), n.to_string()]);
    }
    if let Some(n) = r.max_seconds {
        if !(0.1..=30.).contains(&n) {
            return Err(invalid("参考时长应在 0.1 至 30 秒内"));
        }
        args.extend(["--max-seconds".into(), n.to_string()]);
    }
    if let Some(n) = r.size {
        if !(0.1..=4.).contains(&n) {
            return Err(invalid("参考分辨率应在 0.1 至 4 MP 内"));
        }
        args.extend(["--size".into(), format!("{n}mp")]);
    }
    Ok(args)
}

fn render_options(r: &CreativeRequest, canvas: &Path, mask: &Path) -> AppResult<Vec<String>> {
    let (grow, blur, d) = (
        r.grow.unwrap_or(0),
        r.feather.unwrap_or(0),
        r.denoise.unwrap_or(0.65),
    );
    if grow > 128 || blur > 256 || !(0.05..=1.).contains(&d) {
        return Err(invalid("蒙版扩张或羽化过大，重绘强度需在 0.05 至 1 之间"));
    }
    let mut spec = mask.to_string_lossy().into_owned();
    if r.invert {
        spec.push_str(":invert");
    }
    if grow > 0 {
        spec.push_str(&format!(":grow={grow}"));
    }
    if blur > 0 {
        spec.push_str(&format!(":feather={blur}"));
    }
    let mut options = vec![
        format!("canvas={}", canvas.display()),
        format!("mask={spec}"),
        format!("denoise={d:.3}"),
    ];
    if r.kind == "facefix" {
        options.push("facefix=on".into());
    }
    Ok(options)
}

pub async fn run_creative_tool(state: &AppState, request: CreativeRequest) -> AppResult<Value> {
    let r = &request;
    let paths = &state.paths;
    let cfg = state.config.read().await.clone();
    if r.kind == "rename" {
        return rename_card(paths, &r.source_card, &r.name);
    }
    if r.kind == "mask" {
        return save_mask(paths, r.png.as_deref().unwrap_or(""));
    }
    let mask = r.mask.as_deref().map(|s| input(paths, s)).transpose()?;
    if r.kind == "refmod" {
        let mut args = card_args(r)?;
        for rel in &r.refs {
            input(paths, rel)?;
        }
        if let Some(m) = mask {
            args.extend(["--mask".into(), m.display().to_string()]);
        }
        let name = refmod::create_refmod_inner(
            paths,
            Some(&state.supervisor),
            &state.render_ctrl,
            &cfg,
            &r.name,
            &r.refs,
            Some(&r.description),
            &args,
        )
        .await?;
        return Ok(json!({"cardName":name}));
    }
    if !matches!(r.kind.as_str(), "facefix" | "inpaint" | "dub") {
        return Err(invalid("未知的创作工具"));
    }
    let dub = r.kind == "dub";
    let src = r
        .canvas
        .as_deref()
        .ok_or_else(|| invalid("请选择原图或原片"))?;
    let canvas = input(paths, src)?;
    let movie = is_movie(&canvas);
    if dub && (!movie || mask.is_some()) {
        return Err(invalid("重新配音只支持无蒙版的原视频"));
    }
    let steps = r.steps.unwrap_or(12);
    if !(1..=60).contains(&steps) || r.prompt.trim().is_empty() || r.prompt.len() > 24000 {
        return Err(invalid("请填写提示词，步数范围 1 至 60"));
    }
    let info = ffmpeg::probe_video(paths, &canvas).await?;
    if info.width == 0
        || info.height == 0
        || info.width > 8192
        || info.height > 8192
        || (movie && (info.duration_sec > 30.1 || info.duration_sec <= 0.))
    {
        return Err(invalid(
            "需要有效图片或 30 秒内视频，长片请在导演台分镜处理",
        ));
    }
    let options = if dub {
        vec![format!("dub={}", canvas.display())]
    } else {
        let m = mask.ok_or_else(|| invalid("请先绘制或导入蒙版，白色区域将被重绘"))?;
        let mi = ffmpeg::probe_video(paths, &m).await?;
        if info.width != mi.width || info.height != mi.height {
            return Err(invalid("蒙版和原片宽高不同，请按原尺寸绘制或导入"));
        }
        if is_movie(&m)
            && (!movie
                || ext(&m) != "mp4"
                || mi.frame_count != info.frame_count
                || (mi.fps - info.fps).abs() > 0.01)
        {
            return Err(invalid("动态蒙版须为与视频帧数及帧率一致的 MP4"));
        }
        render_options(r, &canvas, &m)?
    };
    let inv = scan_model_inventory(paths, &cfg);
    let model = if movie {
        inv.default_ref2va.or(inv.default_fl2va)
    } else {
        inv.default_h3_image.or(inv.default_ref2va)
    }
    .ok_or_else(|| invalid("请在模型中心关联 H3 图像或视频权重后重试"))?;
    let seed = r
        .seed
        .filter(|s| *s >= 0)
        .unwrap_or_else(|| (rand::random::<u32>() % 2_000_000_000) as i64);
    let title = history::task_label_for(&r.kind);
    let mut body = json!({"model":model,"prompt":r.prompt.trim(),"seed":seed,"steps":steps,
        "options":options,"audio":if dub{"generate"}else{"none"}});
    if !movie {
        body["frames"] = json!(1);
    }
    let kind = if movie { "video" } else { "image" };
    let id = format!("qk_{}", Uuid::new_v4().simple());
    let rel = format!(
        "outputs/quick/{kind}s/{id}.{}",
        if movie { "mp4" } else { "png" }
    );
    let dst = paths.resolve_safe_rel_path_in(&rel, &["outputs/"])?;
    fs::create_dir_all(dst.parent().unwrap())?;
    fs::create_dir_all(&paths.cache_dir)?;
    let _gpu = state.render_ctrl.acquire_gpu(title).await;
    // Drop before releasing the controller so the next job cannot reset cancellation.
    let mut progress = CreativeProgress::new(&state.events, &state.render_ctrl, &id, title);
    let start = now_ms();
    let result = cli::run_tela_cli_render(
        Some(&state.events),
        paths,
        &state.supervisor,
        Some(&state.render_ctrl),
        &cfg,
        &body,
        &dst,
        !movie,
        &id,
        "quick",
        &id,
        title,
    )
    .await;
    let end = now_ms();
    let mut rec = GenerationRecord::new(
        "quick",
        kind,
        &r.kind,
        "succeeded",
        start,
        end - start,
        r.prompt.trim(),
    );
    rec.source_rel_path = Some(src.into());
    rec.seed = Some(seed);
    rec.model = Some(model.clone());
    rec.apply_request_body(&body);
    rec.execution_path = Some("cli".to_owned());
    rec.extra_params = json!({"tool":r.kind,"mask":r.mask,"grow":r.grow,"feather":r.feather,"denoise":r.denoise,"invert":r.invert});
    if let Err(e) = result {
        rec.status = if state.render_ctrl.is_cancelled() {
            "cancelled"
        } else {
            "failed"
        }
        .into();
        rec.error = Some(e.to_string());
        let _ = history::record_generation(Some(&state.events), paths, rec);
        return Err(e);
    }
    let meta = ffmpeg::probe_video(paths, &dst).await?;
    if meta.width == 0 || meta.height == 0 {
        return Err(invalid("输出无法读取，原素材已保留"));
    }
    let thumb = paths
        .outputs_dir
        .join("quick/thumbs")
        .join(format!("{id}.jpg"));
    fs::create_dir_all(thumb.parent().unwrap())?;
    let made = if movie {
        ffmpeg::generate_thumbnail(paths, &dst, &thumb).await
    } else {
        ffmpeg::generate_image_thumbnail(paths, &dst, &thumb).await
    };
    let thumb_rel = made.ok().and_then(|_| paths.to_rel_path(&thumb));
    let item = push_history_item(
        paths,
        QuickOutputItem {
            id: id.clone(),
            kind: kind.into(),
            prompt: r.prompt.clone(),
            rel_path: rel.clone(),
            thumb_rel_path: thumb_rel.clone(),
            source_rel_path: Some(src.into()),
            width: Some(meta.width),
            height: Some(meta.height),
            duration_sec: movie.then_some(meta.duration_sec),
            preset: Some(r.kind.clone()),
            model: Some(model),
            seed: Some(seed),
            wall_ms: Some((end - start) as f64),
            created_at: end,
        },
    )?;
    rec.quick_item_id = Some(id);
    rec.output_rel_path = Some(rel);
    rec.thumb_rel_path = thumb_rel;
    rec.width = Some(meta.width);
    rec.height = Some(meta.height);
    rec.frames = Some(if movie { meta.frame_count } else { 1 });
    if movie {
        rec.fps = Some(meta.fps.round() as u32);
        rec.media_duration_sec = Some(meta.duration_sec);
    }
    rec.file_size_bytes = history::file_size_of_path(&dst);
    history::record_generation(Some(&state.events), paths, rec)?;
    let value = serde_json::to_value(item)?;
    progress.saved = true;
    Ok(value)
}

fn local_card_path(paths: &AppPaths, key: &str) -> AppResult<PathBuf> {
    if key.is_empty()
        || key.contains("..")
        || key.chars().any(|c| c.is_control() || "/\\:".contains(c))
    {
        return Err(invalid("角色卡文件名无效"));
    }
    let dir = refmod::writable_refmods(paths)?;
    Ok(dir.join(format!("{key}.safetensors")))
}

fn rename_card(paths: &AppPaths, key: &str, name: &str) -> AppResult<Value> {
    let target = local_card_path(paths, key)?;
    if !target.symlink_metadata()?.file_type().is_file()
        || name.trim().is_empty()
        || name.chars().count() > 64
    {
        return Err(invalid("请输入本地角色卡显示名，最多 64 字"));
    }
    let side = target.with_extension("meta.json");
    let mut m: Value = if side.try_exists()? {
        if !side.symlink_metadata()?.is_file() {
            return Err(invalid("角色卡说明不能是链接"));
        }
        serde_json::from_slice(&fs::read(&side)?)?
    } else {
        json!({})
    };
    let obj = m
        .as_object_mut()
        .ok_or_else(|| invalid("元数据格式异常，保留原文件"))?;
    obj.insert("displayName".into(), json!(name.trim()));
    crate::paths::atomic_write_string(&side, &serde_json::to_string_pretty(&m)?)?;
    Ok(json!({"cardName":key}))
}

#[cfg(any(feature = "desktop", test))]
fn validate_card(bytes: &[u8]) -> AppResult<()> {
    let bad = || invalid("文件不是可读的 RefMod 卡，需选择含 latent 张量的 safetensors");
    let n = u64::from_le_bytes(bytes.get(..8).ok_or_else(bad)?.try_into().unwrap()) as usize;
    if n == 0 || n > 4 * 1024 * 1024 || n + 8 >= bytes.len() {
        return Err(bad());
    }
    let header: Value = serde_json::from_slice(&bytes[8..8 + n]).map_err(|_| bad())?;
    let mut ranges = Vec::new();
    for (key, t) in header.as_object().ok_or_else(bad)? {
        if key == "__metadata__" {
            continue;
        }
        if !key.starts_with("latent") {
            return Err(bad());
        }
        let step = match t["dtype"].as_str() {
            Some("F16" | "BF16") => 2u64,
            Some("F32") => 4u64,
            _ => return Err(bad()),
        };
        let shape = t["shape"].as_array().ok_or_else(bad)?;
        if shape.len() != 5 || shape[0].as_u64() != Some(1) || shape[1].as_u64() != Some(24) {
            return Err(bad());
        }
        let len = shape
            .iter()
            .try_fold(step, |x, y| x.checked_mul(y.as_u64()?))
            .ok_or_else(bad)?;
        let left = t["data_offsets"][0].as_u64().ok_or_else(bad)?;
        let right = t["data_offsets"][1].as_u64().ok_or_else(bad)?;
        if len == 0 || left.checked_add(len) != Some(right) {
            return Err(bad());
        }
        ranges.push((left, right));
    }
    ranges.sort();
    let mut end = 0;
    for (a, b) in ranges {
        if a != end {
            return Err(bad());
        }
        end = b;
    }
    if end != (bytes.len() - n - 8) as u64 {
        return Err(bad());
    }
    Ok(())
}
#[cfg(feature = "desktop")]
pub(super) fn import_local_card(paths: &AppPaths, path: &Path, name: &str) -> AppResult<String> {
    use std::io::{Read, Write};
    if ext(path) != "safetensors"
        || !path.is_absolute()
        || path.to_string_lossy().starts_with(r"\\")
        || !path.symlink_metadata()?.is_file()
    {
        return Err(invalid("请选择本机 .safetensors 文件"));
    }
    let mut data = Vec::new();
    fs::File::open(path)?
        .take(256 * 1024 * 1024 + 1)
        .read_to_end(&mut data)?;
    if data.len() > 256 * 1024 * 1024 {
        return Err(invalid("单卡超过 256 MB，请使用模型中心的共享库"));
    }
    validate_card(&data)?;
    let key = refmod::build_safe_refmod_filename(name)?;
    let dest = local_card_path(paths, &key)?;
    if dest.with_extension("meta.json").symlink_metadata().is_ok()
        || refmod::list_refmod_infos(paths, &paths.load_config()).iter().any(|c| c.name.eq_ignore_ascii_case(&key)) {
        return Err(invalid("工作区或共享模型库已有同名卡，请更换名称"));
    }
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&dest)
        .map_err(|_| invalid("卡名已存在或目录不可写，未覆盖原卡"))?;
    if let Err(e) = file.write_all(&data).and_then(|_| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(dest);
        return Err(e.into());
    }
    drop(file);
    if let Err(e) = rename_card(paths, &key, name) {
        let _ = fs::remove_file(&dest);
        return Err(e);
    }
    Ok(key)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn creative_terminal_events_are_scoped_and_emitted_once() {
        let (tx, mut rx) = tokio::sync::broadcast::channel(8);
        let events = AppEventSink::from_broadcast(tx);
        let ctrl = RenderController::new();
        let other_ctrl = RenderController::new();
        let other = CreativeProgress::new(&events, &other_ctrl, "qk_other", "other");
        for (id, saved, cancel, status) in [
            ("qk_ok", true, false, "completed"),
            ("qk_error", false, false, "failed"),
            ("qk_cancel", false, true, "cancelled"),
            ("qk_late", true, true, "completed"),
        ] {
            let mut progress = CreativeProgress::new(&events, &ctrl, id, "tool");
            progress.saved = saved;
            if cancel {
                ctrl.cancel().await;
            }
            drop(progress);
            let event = rx.try_recv().unwrap();
            assert_eq!(event.event, "tela://job-progress");
            assert_eq!(event.payload["projectId"], "quick");
            assert_eq!(event.payload["shotId"], id);
            assert_eq!(event.payload["jobId"], id);
            assert_eq!(event.payload["status"], status);
            assert!(rx.is_empty());
        }
        drop(other);
        let event = rx.try_recv().unwrap();
        assert_eq!(event.payload["jobId"], "qk_other");
        assert_eq!(event.payload["status"], "failed");
        assert!(rx.is_empty());
    }

    #[test]
    fn tool_history_preserves_audio_without_saving_absolute_options() {
        let mut rec = GenerationRecord::new("quick", "video", "dub", "succeeded", 0, 0, "wind");
        let body = json!({"audio":"generate","steps":12,"options":["dub=/private/test.mp4"]});
        rec.apply_request_body(&body);
        assert_eq!(rec.audio_mode.as_deref(), Some("generate"));
        assert_eq!(rec.steps, Some(12));
        assert!(!serde_json::to_string(&rec).unwrap().contains("/private"));
    }

    #[test]
    fn face_only_requested() {
        let mut r = CreativeRequest {
            kind: "facefix".into(),
            ..Default::default()
        };
        let run =
            |v: &CreativeRequest| render_options(v, Path::new("base.png"), Path::new("patch.png"));
        let x = run(&r).unwrap();
        assert!(x.iter().any(|k| k == "facefix=on"));
        r.kind = "inpaint".into();
        assert!(!run(&r).unwrap().iter().any(|k| k.starts_with("facefix=")));
        r.grow = Some(129);
        assert!(run(&r).is_err());
    }
    #[test]
    fn card_limits_and_no_raw_flags() {
        let mut r = CreativeRequest {
            name: "小松".into(),
            refs: vec!["a.png".into()],
            retention: Some(0.74),
            ..Default::default()
        };
        assert!(card_args(&r).unwrap().contains(&"0.74".to_string()));
        r.dtype = "--ref".into();
        assert!(card_args(&r).is_err());
        r.dtype = "bf16".into();
        r.retention = Some(1.2);
        assert!(card_args(&r).is_err());
    }
    #[test]
    #[cfg(feature = "desktop")]
    fn import_keeps_original_and_rejects_duplicate_names() {
        let paths=crate::paths::tests::make_test_paths("refmod_import");
        paths.ensure_dirs().unwrap();
        let file=paths.root_dir.join("input.safetensors");
        let hd=serde_json::to_vec(&json!({"latent":{"dtype":"F16","shape":[1,24,1,1,1],"data_offsets":[0,48]}})).unwrap();
        let mut data=(hd.len() as u64).to_le_bytes().to_vec();
        data.extend(hd);data.extend([0;48]);
        fs::write(&file,&data).unwrap();
        let name=import_local_card(&paths,&file,"本地角色").unwrap();
        let installed=local_card_path(&paths,&name).unwrap();
        assert_eq!(fs::read(&installed).unwrap(),data);
        rename_card(&paths,&name,"新角色").unwrap();
        assert!(import_local_card(&paths,&file,"本地角色").is_err());
        assert_eq!(fs::read(&file).unwrap(),data);
        assert!(fs::read_to_string(installed.with_extension("meta.json")).unwrap().contains("新角色"));
        fs::remove_dir_all(&paths.root_dir).unwrap();
    }

    #[test]
    fn check_tensors() {
        let hd = serde_json::to_vec(
            &json!({"latent":{"dtype":"F16","shape":[1,24,1,1,1],"data_offsets":[0,48]}}),
        )
        .unwrap();
        let mut data = (hd.len() as u64).to_le_bytes().to_vec();
        data.extend(hd);
        data.extend([0; 48]);
        validate_card(&data).unwrap();
        data.pop();
        assert!(validate_card(&data).is_err());
        assert!(validate_card(&[0; 128]).is_err());
    }
}
