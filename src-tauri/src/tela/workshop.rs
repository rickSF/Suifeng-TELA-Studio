// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! 导演台项目工作坊图像生成、参考编辑与二次采样细化（复用 	ela::image_exec 统一引擎）

use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::events::AppEventSink;
use crate::history::{self, GenerationRecord};
use crate::media::ffmpeg;
use crate::media::server::LocalMediaServer;
use crate::paths::{AppConfig, AppPaths};
use crate::project::store::{self, now_ms};
use crate::project::types::DirectorMediaRef;
use crate::tela::cli::run_tela_cli_render;
use crate::tela::controller::{ProgressReporter, RenderController};
use crate::tela::doctor::{resolve_image_model_strict, scan_model_inventory};
use crate::tela::image_exec::{
    build_canvas_refine_body, build_image_latent_upscaler_spec, clamp_base_dims_for_latent_upscale,
    compute_scaled_image_dims, execute_image_pass, ImageModelCaps,
};
use crate::tela::supervisor::TelaSupervisor;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkshopImageRequest {
    pub project_id: String,
    pub mode: String, // "generate" | "edit"
    pub prompt: String,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub seed: Option<i64>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub source_rel_path: Option<String>,
    #[serde(default)]
    pub ref_rel_paths: Vec<String>,
    #[serde(default)]
    pub mask_rel_path: Option<String>,
    #[serde(default)]
    pub mask_feather: Option<u32>,
    #[serde(default)]
    pub denoise: Option<f64>,
    #[serde(default)]
    pub snapback: Option<bool>,
    /// 开启二次采样细化（H3-Image 优先原生潜空间放大二次采样，Ideogram 4.6 / 原尺寸走两轮串联精修）
    #[serde(default)]
    pub second_pass: Option<bool>,
    #[serde(default)]
    pub second_pass_scale: Option<f64>,
    #[serde(default)]
    pub second_pass_denoise: Option<f64>,
    #[serde(default)]
    pub second_pass_steps: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkshopImageResponse {
    pub media: DirectorMediaRef,
    pub url: String,
    pub model: String,
    pub width: u32,
    pub height: u32,
}


/// 快速工作坊：直连 TELA 图像生成/编辑/二次采样（零 base64）
#[allow(clippy::too_many_arguments)]
pub async fn generate_workshop_image(
    app: Option<&AppEventSink>,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    req: WorkshopImageRequest,
) -> AppResult<WorkshopImageResponse> {
    generate_workshop_image_with_source(
        app,
        paths,
        media_server,
        supervisor,
        controller,
        cfg,
        req,
        "director_workshop",
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn generate_workshop_image_with_source(
    app: Option<&AppEventSink>,
    paths: &AppPaths,
    media_server: &LocalMediaServer,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    req: WorkshopImageRequest,
    history_source: &str,
) -> AppResult<WorkshopImageResponse> {
    if req.prompt.trim().is_empty() {
        return Err(AppError::msg("请填写图像描述提示词"));
    }
    let submitted_at = now_ms();
    let started = Instant::now();
    let project_title = store::get_project(paths, &req.project_id)
        .ok()
        .map(|p| p.title);

    let w = ((req.width.max(256) as f64 / 32.0).round() as u32 * 32).max(256);
    let h = ((req.height.max(256) as f64 / 32.0).round() as u32 * 32).max(256);
    let is_edit = req.mode == "edit" && req.source_rel_path.is_some();

    let inv = scan_model_inventory(paths, cfg);
    let resolved_model = resolve_image_model_strict(&inv, req.model.as_deref(), is_edit)?;
    let caps = ImageModelCaps::from_model(&resolved_model);

    let mut options: Vec<String> = if caps.is_ideogram { vec![] } else { vec!["lora=none".into()] };
    let mut body = json!({
        "model": resolved_model,
        "prompt": req.prompt.trim(),
        "size": format!("{w}x{h}"),
        "response_format": "url",
        "output_format": "png",
    });
    let obj = body.as_object_mut().unwrap();
    if let Some(s) = req.seed.filter(|&x| x >= 0) {
        obj.insert("seed".into(), json!(s));
    }

    let mut ref_abs_list: Vec<String> = Vec::new();
    let mut ref_rel_recorded: Vec<String> = Vec::new();
    if let Some(src_rel) = req.source_rel_path.as_deref().filter(|s| !s.is_empty()) {
        let src_abs = paths.resolve_safe_rel_path(src_rel)?;
        if !src_abs.exists() {
            return Err(AppError::msg("参考图片文件不存在"));
        }
        if is_edit {
            obj.insert("image".into(), json!(src_abs.to_string_lossy().to_string()));
        } else {
            ref_abs_list.push(src_abs.to_string_lossy().to_string());
            ref_rel_recorded.push(src_rel.to_string());
        }
    }
    for r in req
        .ref_rel_paths
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .take(6)
    {
        if req.source_rel_path.as_deref() == Some(r) {
            continue;
        }
        let r_abs = paths.resolve_safe_rel_path(r)?;
        if !r_abs.exists() {
            return Err(AppError::msg(format!("参考图片不存在: {r}")));
        }
        ref_abs_list.push(r_abs.to_string_lossy().to_string());
        ref_rel_recorded.push(r.to_string());
    }
    if !ref_abs_list.is_empty() {
        obj.insert("refs".into(), json!(ref_abs_list));
    }

    if let Some(mask_rel) = req.mask_rel_path.as_deref().filter(|s| !s.is_empty()) {
        let mask_abs = paths.resolve_safe_rel_path(mask_rel)?;
        if mask_abs.exists() {
            obj.insert("mask".into(), json!(mask_abs.to_string_lossy().to_string()));
            if let Some(f) = req.mask_feather {
                obj.insert("mask_feather".into(), json!(f.min(256)));
            }
            if let Some(d) = req.denoise {
                options.push(format!("denoise={:.2}", d.clamp(0.05, 1.0)));
            }
        }
    }
    if caps.is_ideogram {
        obj.insert("steps".into(), json!(12));
        obj.insert("sampler".into(), json!("euler"));
        if let Some(snap) = req.snapback {
            options.push(format!("snapback={}", if snap { "on" } else { "off" }));
        }
    }

    let want_second_pass = req.second_pass.unwrap_or(false);
    let sp_scale = req.second_pass_scale.unwrap_or(1.5).clamp(1.0, 2.0);
    let sp_denoise = req.second_pass_denoise.unwrap_or(0.38).clamp(0.15, 0.75);
    let sp_steps = req.second_pass_steps.map(|s| s.clamp(2, 16));
    let use_native_latent_upscaler = want_second_pass
        && !is_edit
        && !caps.is_ideogram
        && sp_scale > 1.05
        && inv.default_latent_upscaler_3d.is_some();
    let use_chained_two_pass = want_second_pass && !use_native_latent_upscaler;

    let (base_w, base_h) = if use_native_latent_upscaler {
        if let Some(lat_up) = inv.default_latent_upscaler_3d.as_deref() {
            let (bw, bh) = clamp_base_dims_for_latent_upscale(w, h, sp_scale, caps.max_mp);
            obj.insert("size".into(), json!(format!("{bw}x{bh}")));
            options.push(format!(
                "latent-upscaler={}",
                build_image_latent_upscaler_spec(lat_up, sp_scale, sp_denoise, sp_steps.unwrap_or(4))
            ));
            (bw, bh)
        } else {
            (w, h)
        }
    } else {
        (w, h)
    };
    obj.insert("options".into(), json!(options));

    let _gpu_guard = controller.acquire_gpu("工作坊生图").await;
    let task_kind = if is_edit { "i2i" } else { "t2i" };

    let uid = &Uuid::new_v4().simple().to_string()[..10];
    let tmp_png = paths.cache_dir.join(format!("workshop_{uid}.png"));
    let job_title = if use_native_latent_upscaler {
        "工作坊潜空间二次采样"
    } else {
        "工作坊生图"
    };
    let reporter = ProgressReporter::new(app, "workshop", &req.project_id, "workshop", job_title);

    let pass1 = match execute_image_pass(
        app,
        paths,
        supervisor,
        controller,
        cfg,
        &resolved_model,
        is_edit,
        use_native_latent_upscaler,
        &body,
        &tmp_png,
        "workshop",
        &req.project_id,
        "workshop",
        job_title,
    )
    .await
    {
        Ok(o) => o,
        Err(f) => {
            let _ = tokio::fs::remove_file(&tmp_png).await;
            let err_msg = f.error.to_string();
            let mut rec = GenerationRecord::new(
                history_source,
                "image",
                task_kind,
                if f.cancelled { "cancelled" } else { "failed" },
                submitted_at,
                started.elapsed().as_millis() as i64,
                req.prompt.trim(),
            );
            rec.project_id = Some(req.project_id.clone());
            rec.project_title = project_title;
            rec.model = Some(resolved_model);
            rec.preset = Some(req.mode.clone());
            rec.width = Some(w);
            rec.height = Some(h);
            rec.frames = Some(1);
            rec.seed = req.seed;
            rec.ref_mode = if is_edit { Some("edit".into()) } else { None };
            rec.source_rel_path = req.source_rel_path.clone();
            rec.execution_path = Some(f.execution_path.into());
            rec.error = if f.cancelled { None } else { Some(err_msg.clone()) };
            rec.extra_params = json!({
                "vramBudget": cfg.vram_budget,
                "quantProfile": cfg.quant_profile,
            });
            let _ = history::record_generation(app, paths, rec);
            reporter.terminal_err(&err_msg, "工作坊生图失败", started.elapsed().as_secs_f64(), 0);
            return Err(f.error);
        }
    };

    let mut exec_path = pass1.execution_path;
    let final_tmp = if use_chained_two_pass {
        let pass2_png = paths.cache_dir.join(format!("workshop_p2_{uid}.png"));
        let (w2, h2) = compute_scaled_image_dims(base_w, base_h, sp_scale, caps.max_mp);
        let steps2 = sp_steps.unwrap_or(if caps.is_ideogram { 12 } else { 6 });
        let p2_body = build_canvas_refine_body(
            &pass1.used_model,
            caps,
            req.prompt.trim(),
            &tmp_png,
            w2,
            h2,
            sp_denoise,
            steps2,
            req.seed.map(|s| s.saturating_add(1)),
        );
        let p2_res = run_tela_cli_render(
            app,
            paths,
            supervisor,
            Some(controller),
            cfg,
            &p2_body,
            &pass2_png,
            true,
            "workshop_p2",
            &req.project_id,
            "workshop",
            "工作坊二次采样精修",
        )
        .await;
        let _ = tokio::fs::remove_file(&tmp_png).await;
        match p2_res {
            Ok(_) => {
                exec_path = "cli_two_pass";
                pass2_png
            }
            Err(err) => {
                let _ = tokio::fs::remove_file(&pass2_png).await;
                let msg = err.to_string();
                let is_cancel = msg.contains("已取消");
                let mut rec = GenerationRecord::new(
                    history_source,
                    "image",
                    task_kind,
                    if is_cancel { "cancelled" } else { "failed" },
                    submitted_at,
                    started.elapsed().as_millis() as i64,
                    req.prompt.trim(),
                );
                rec.project_id = Some(req.project_id.clone());
                rec.project_title = project_title;
                rec.model = Some(pass1.used_model.clone());
                rec.preset = Some(req.mode.clone());
                rec.width = Some(w2);
                rec.height = Some(h2);
                rec.frames = Some(1);
                rec.seed = req.seed;
                rec.ref_mode = if is_edit { Some("edit".into()) } else { None };
                rec.source_rel_path = req.source_rel_path.clone();
                rec.execution_path = Some("cli_two_pass".into());
                rec.error = if is_cancel { None } else { Some(msg.clone()) };
                rec.extra_params = json!({
                    "vramBudget": cfg.vram_budget,
                    "quantProfile": cfg.quant_profile,
                    "secondPass": true,
                    "secondPassScale": sp_scale,
                    "secondPassDenoise": sp_denoise,
                    "secondPassSteps": steps2,
                });
                let _ = history::record_generation(app, paths, rec);
                let p2_reporter = ProgressReporter::new(
                    app,
                    "workshop_p2",
                    &req.project_id,
                    "workshop",
                    "工作坊二次采样精修",
                );
                p2_reporter.terminal_err(
                    &msg,
                    "工作坊二轮细化失败",
                    started.elapsed().as_secs_f64(),
                    0,
                );
                return Err(err);
            }
        }
    } else {
        tmp_png
    };

    let png_bytes = tokio::fs::read(&final_tmp).await?;
    let _ = tokio::fs::remove_file(&final_tmp).await;

    let rel_path =
        store::save_raw_png_into_project(paths, &req.project_id, "assets", "workshop", &png_bytes)?;

    let (final_w, final_h) = if let Ok(abs) = paths.resolve_safe_rel_path(&rel_path) {
        ffmpeg::probe_video(paths, &abs)
            .await
            .ok()
            .filter(|p| p.width > 0 && p.height > 0)
            .map(|p| (p.width, p.height))
            .unwrap_or((w, h))
    } else {
        (w, h)
    };

    let thumb_rel_path = if let (Ok(abs), Ok(proj_dir)) = (
        paths.resolve_safe_rel_path(&rel_path),
        store::project_dir(paths, &req.project_id),
    ) {
        let stem = abs.file_stem().and_then(|s| s.to_str()).unwrap_or("workshop");
        let thumb_abs = proj_dir.join("thumbs").join(format!("{stem}.jpg"));
        if ffmpeg::generate_image_thumbnail(paths, &abs, &thumb_abs)
            .await
            .is_ok()
        {
            paths.to_rel_path(&thumb_abs)
        } else {
            None
        }
    } else {
        None
    };

    let mut rec = GenerationRecord::new(
        history_source,
        "image",
        task_kind,
        "succeeded",
        submitted_at,
        started.elapsed().as_millis() as i64,
        req.prompt.trim(),
    );
    rec.project_id = Some(req.project_id.clone());
    rec.project_title = project_title;
    rec.model = Some(pass1.used_model.clone());
    rec.preset = Some(req.mode.clone());
    rec.width = Some(final_w);
    rec.height = Some(final_h);
    rec.frames = Some(1);
    rec.seed = req.seed;
    rec.ref_mode = if is_edit { Some("edit".into()) } else { None };
    rec.ref_image_rels = ref_rel_recorded;
    rec.source_rel_path = req.source_rel_path.clone();
    rec.output_rel_path = Some(rel_path.clone());
    rec.thumb_rel_path = thumb_rel_path;
    rec.file_size_bytes = Some(png_bytes.len() as u64);
    rec.execution_path = Some(exec_path.into());
    rec.extra_params = json!({
        "vramBudget": cfg.vram_budget,
        "quantProfile": cfg.quant_profile,
        "denoise": req.denoise,
        "maskFeather": req.mask_feather,
        "snapback": req.snapback,
        "secondPass": want_second_pass,
        "secondPassScale": if want_second_pass { Some(sp_scale) } else { None },
        "secondPassDenoise": if want_second_pass { Some(sp_denoise) } else { None },
        "secondPassSteps": if want_second_pass { sp_steps } else { None },
    });
    let _ = history::record_generation(app, paths, rec);
    reporter.completed("工作坊生图完成", started.elapsed().as_secs_f64(), 0);

    let url = media_server.media_url(&rel_path);
    Ok(WorkshopImageResponse {
        media: DirectorMediaRef {
            rel_path,
            original_name: Some("工作坊生成图.png".to_string()),
            width: Some(final_w),
            height: Some(final_h),
            duration_sec: None,
        },
        url,
        model: pass1.used_model,
        width: final_w,
        height: final_h,
    })
}

