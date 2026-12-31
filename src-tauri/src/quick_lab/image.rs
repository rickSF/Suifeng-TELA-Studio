// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
//! 快速创作图像生成、参考编辑与二次采样细化（复用 `tela::image_exec` 统一执行引擎）

use std::fs;
use std::path::PathBuf;
use std::time::Instant;

use serde_json::json;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::events::AppEventSink;
use crate::history::{self, GenerationRecord};
use crate::media::ffmpeg;
use crate::paths::{AppConfig, AppPaths};
use crate::project::store::now_ms;
use crate::quick_lab::store::{
    push_history_item, quick_dir, resolve_input_path, staged_inputs,
};
use crate::quick_lab::{QuickImageRequest, QuickOutputItem};
use crate::tela::cli::run_tela_cli_render;
use crate::tela::compiler::compute_image_dimensions;
use crate::tela::controller::{ProgressReporter, RenderController};
use crate::tela::doctor::{resolve_image_model_strict, scan_model_inventory};
use crate::tela::image_exec::{
    build_canvas_refine_body, build_image_latent_upscaler_spec, clamp_base_dims_for_latent_upscale,
    compute_scaled_image_dims, execute_image_pass, format_scale_token, ImageModelCaps,
};
use crate::tela::supervisor::TelaSupervisor;

pub async fn run_quick_image(
    app: &AppEventSink,
    paths: &AppPaths,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    req: QuickImageRequest,
) -> AppResult<QuickOutputItem> {
    run_quick_image_with_source(app, paths, supervisor, controller, cfg, req, "quick_lab").await
}

pub async fn run_quick_image_with_source(
    app: &AppEventSink,
    paths: &AppPaths,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    req: QuickImageRequest,
    history_source: &str,
) -> AppResult<QuickOutputItem> {
    let is_refine = req.mode == "refine";
    if !is_refine && req.prompt.trim().is_empty() {
        return Err(AppError::msg("请输入图像描述提示词"));
    }
    let has_source = req
        .source_image_path
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let is_edit = req.mode == "edit" && has_source;
    if (req.mode == "edit" || is_refine) && !has_source {
        return Err(AppError::msg(if is_refine {
            "请先选择需要二次采样细化的原图"
        } else {
            "请先选择需要修改的原图"
        }));
    }

    let inv = scan_model_inventory(paths, cfg);
    let selected_model = resolve_image_model_strict(&inv, req.model.as_deref(), is_edit)?;
    let caps = ImageModelCaps::from_model(&selected_model);
    let effective_mp = req.megapixels.clamp(0.5, caps.max_mp);
    let sp_scale = req.second_pass_scale.unwrap_or(1.5).clamp(1.0, 2.0);
    let sp_denoise = req.second_pass_denoise.unwrap_or(0.38).clamp(0.15, 0.75);
    let sp_steps = req.second_pass_steps.map(|s| s.clamp(2, 16));

    if is_refine {
        return run_quick_image_refine(
            app,
            paths,
            supervisor,
            controller,
            cfg,
            req,
            history_source,
            selected_model,
            caps,
            effective_mp,
            sp_scale,
            sp_denoise,
            sp_steps,
        )
        .await;
    }

    let submitted_at = now_ms();
    let (mut w, mut h) = compute_image_dimensions(&req.aspect_ratio, effective_mp, 1024, 1024);

    let want_second_pass = req.second_pass.unwrap_or(false);
    let use_native_latent_upscaler = want_second_pass
        && !is_edit
        && !caps.is_ideogram
        && sp_scale > 1.05
        && inv.default_latent_upscaler_3d.is_some();
    let use_chained_two_pass = want_second_pass && !use_native_latent_upscaler;

    let mut source_rel_path: Option<String> = None;
    let mut copied_src_abs: Option<PathBuf> = None;
    let mut extra_ref_abs: Vec<String> = Vec::new();
    let mut extra_ref_rels: Vec<String> = Vec::new();
    let mut options: Vec<String> = if caps.is_ideogram { vec![] } else { vec!["lora=none".into()] };

    if use_native_latent_upscaler {
        if let Some(lat_up) = inv.default_latent_upscaler_3d.as_deref() {
            (w, h) = clamp_base_dims_for_latent_upscale(w, h, sp_scale, caps.max_mp);
            options.push(format!(
                "latent-upscaler={}",
                build_image_latent_upscaler_spec(lat_up, sp_scale, sp_denoise, sp_steps.unwrap_or(4))
            ));
        }
    }

    let mut body = json!({
        "model": selected_model,
        "prompt": req.prompt.trim(),
        "size": format!("{w}x{h}"),
        "response_format": "url",
        "output_format": "png",
    });
    let obj = body.as_object_mut().unwrap();
    if let Some(s) = req.seed.filter(|&x| x >= 0) {
        obj.insert("seed".into(), json!(s));
    }
    if caps.is_ideogram {
        obj.insert("steps".into(), json!(12));
        obj.insert("sampler".into(), json!("euler"));
    }
    if is_edit {
        if let Some(src_str) = req.source_image_path.as_deref() {
            let src_abs = resolve_input_path(paths, src_str)?;
            let src_dir = quick_dir(paths).join("sources");
            fs::create_dir_all(&src_dir)?;
            let uid = &Uuid::new_v4().simple().to_string()[..10];
            let ext = src_abs.extension().and_then(|s| s.to_str()).unwrap_or("png");
            let dst = src_dir.join(format!("img_src_{uid}.{ext}"));
            if fs::copy(&src_abs, &dst).is_ok() {
                obj.insert("image".into(), json!(dst.to_string_lossy().to_string()));
                source_rel_path = paths.to_rel_path(&dst);
                copied_src_abs = Some(dst);
            } else {
                obj.insert("image".into(), json!(src_abs.to_string_lossy().to_string()));
            }
        }
        if caps.is_ideogram {
            if let Some(snap) = req.snapback {
                options.push(format!("snapback={}", if snap { "on" } else { "off" }));
            }
        }
    }
    let mut stage = staged_inputs(paths);
    for rp in req
        .ref_image_paths
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .take(6)
    {
        if req.source_image_path.as_deref().map(str::trim) == Some(rp) {
            continue;
        }
        let (rel, staged_abs) = match stage(rp) {
            Ok(v) => v,
            Err(err) => {
                if let Some(p) = &copied_src_abs {
                    let _ = fs::remove_file(p);
                }
                return Err(err);
            }
        };
        extra_ref_rels.push(rel);
        extra_ref_abs.push(staged_abs.to_string_lossy().to_string());
    }
    if !extra_ref_abs.is_empty() {
        obj.insert("refs".into(), json!(extra_ref_abs));
    }
    obj.insert("options".into(), json!(options));

    let _gpu_guard = controller
        .acquire_gpu(if is_edit {
            "快速创作修图"
        } else if want_second_pass {
            "快速创作出图（二次采样）"
        } else {
            "快速创作出图"
        })
        .await;

    let item_id = format!("qi_{}", &Uuid::new_v4().simple().to_string()[..10]);
    let shot_title = if is_edit {
        "快速创作修图"
    } else if want_second_pass {
        "图片二次采样细化"
    } else {
        "快速创作出图"
    };
    let task_kind = if is_edit { "i2i" } else { "t2i" };
    let reporter = ProgressReporter::quick(Some(app), &item_id, shot_title);
    reporter.emit(
        "in_progress",
        12,
        if use_native_latent_upscaler {
            format!("正在执行潜空间 {}x 二次采样细化…", format_scale_token(sp_scale))
        } else if use_chained_two_pass {
            format!("第 1/2 轮基础采样 ({w}×{h})…")
        } else if is_edit {
            "正在参考原图精修生成…".into()
        } else {
            format!("正在生成 {w}×{h} 高清图片…")
        },
        0.0,
    );

    let started = Instant::now();
    let img_dir = quick_dir(paths).join("images");
    tokio::fs::create_dir_all(&img_dir).await?;
    let out_png = img_dir.join(format!("{item_id}.png"));

    let pass1 = match execute_image_pass(
        Some(app),
        paths,
        supervisor,
        controller,
        cfg,
        &selected_model,
        is_edit,
        use_native_latent_upscaler,
        &body,
        &out_png,
        &item_id,
        "quick_lab",
        "quick_lab",
        shot_title,
    )
    .await
    {
        Ok(o) => o,
        Err(f) => {
            let _ = tokio::fs::remove_file(&out_png).await;
            if let Some(p) = &copied_src_abs {
                let _ = fs::remove_file(p);
            }
            let msg = f.error.to_string();
            let mut rec = GenerationRecord::new(
                history_source,
                "image",
                task_kind,
                if f.cancelled { "cancelled" } else { "failed" },
                submitted_at,
                started.elapsed().as_millis() as i64,
                req.prompt.trim(),
            );
            rec.model = Some(selected_model);
            rec.preset = Some(req.mode);
            rec.aspect_ratio = Some(req.aspect_ratio);
            rec.width = Some(w);
            rec.height = Some(h);
            rec.frames = Some(1);
            rec.steps = sp_steps;
            rec.seed = req.seed;
            rec.ref_mode = if is_edit { Some("edit".into()) } else { None };
            rec.execution_path = Some(f.execution_path.into());
            rec.error = if f.cancelled { None } else { Some(msg.clone()) };
            rec.extra_params = json!({
                "megapixels": effective_mp,
                "secondPass": want_second_pass,
                "secondPassScale": if want_second_pass { Some(sp_scale) } else { None },
                "secondPassDenoise": if want_second_pass { Some(sp_denoise) } else { None },
                "vramBudget": cfg.vram_budget,
            });
            let _ = history::record_generation(Some(app), paths, rec);
            reporter.terminal_err(&msg, "生成失败", started.elapsed().as_secs_f64(), 0);
            return Err(f.error);
        }
    };

    let mut exec_path = pass1.execution_path;
    if use_chained_two_pass {
        let src_dir = quick_dir(paths).join("sources");
        fs::create_dir_all(&src_dir)?;
        let uid = &Uuid::new_v4().simple().to_string()[..10];
        let pass1_abs = src_dir.join(format!("pass1_{uid}.png"));
        tokio::fs::copy(&out_png, &pass1_abs).await?;
        let keep_pass1_for_compare = source_rel_path.is_none();
        if keep_pass1_for_compare {
            source_rel_path = paths.to_rel_path(&pass1_abs);
        }

        let (w2, h2) = compute_scaled_image_dims(w, h, sp_scale, caps.max_mp);
        let steps2 = sp_steps.unwrap_or(if caps.is_ideogram { 12 } else { 6 });
        let p2_body = build_canvas_refine_body(
            &pass1.used_model,
            caps,
            req.prompt.trim(),
            &pass1_abs,
            w2,
            h2,
            sp_denoise,
            steps2,
            req.seed.map(|s| s.saturating_add(1)),
        );

        reporter.emit(
            "in_progress",
            55,
            format!("第 2/2 轮二次采样细化 ({w2}×{h2} · denoise {sp_denoise:.2})…"),
            started.elapsed().as_secs_f64(),
        );

        let p2_res = run_tela_cli_render(
            Some(app),
            paths,
            supervisor,
            Some(controller),
            cfg,
            &p2_body,
            &out_png,
            true,
            &format!("{item_id}_p2"),
            "quick_lab",
            "quick_lab",
            "第 2/2 轮二次采样细化",
        )
        .await;
        if !keep_pass1_for_compare {
            let _ = tokio::fs::remove_file(&pass1_abs).await;
        }
        if let Err(err) = p2_res {
            let _ = tokio::fs::remove_file(&out_png).await;
            if keep_pass1_for_compare {
                let _ = tokio::fs::remove_file(&pass1_abs).await;
            }
            if let Some(p) = &copied_src_abs {
                let _ = fs::remove_file(p);
            }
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
            rec.model = Some(pass1.used_model.clone());
            rec.preset = Some(req.mode.clone());
            rec.aspect_ratio = Some(req.aspect_ratio.clone());
            rec.width = Some(w2);
            rec.height = Some(h2);
            rec.frames = Some(1);
            rec.steps = Some(steps2);
            rec.seed = req.seed;
            rec.ref_mode = if is_edit { Some("edit".into()) } else { None };
            rec.execution_path = Some("cli_two_pass".into());
            rec.error = if is_cancel { None } else { Some(msg.clone()) };
            rec.extra_params = json!({
                "megapixels": effective_mp,
                "secondPass": true,
                "secondPassMethod": "two_pass_canvas",
                "secondPassScale": sp_scale,
                "secondPassDenoise": sp_denoise,
                "secondPassSteps": steps2,
                "vramBudget": cfg.vram_budget,
            });
            let _ = history::record_generation(Some(app), paths, rec);
            reporter.terminal_err(&msg, "二轮细化失败", started.elapsed().as_secs_f64(), 0);
            return Err(err);
        }
        exec_path = "cli_two_pass";
    }

    let probed_final = ffmpeg::probe_video(paths, &out_png).await.ok();
    let final_w = probed_final
        .as_ref()
        .map(|p| p.width)
        .filter(|&v| v > 0)
        .unwrap_or(w);
    let final_h = probed_final
        .as_ref()
        .map(|p| p.height)
        .filter(|&v| v > 0)
        .unwrap_or(h);

    let thumb_abs = quick_dir(paths).join("thumbs").join(format!("{item_id}.jpg"));
    let thumb_rel = if ffmpeg::generate_image_thumbnail(paths, &out_png, &thumb_abs)
        .await
        .is_ok()
    {
        paths.to_rel_path(&thumb_abs)
    } else {
        None
    };

    let rel_path = paths
        .to_rel_path(&out_png)
        .ok_or_else(|| AppError::msg("计算图像路径失败"))?;
    let wall_ms = started.elapsed().as_secs_f64() * 1000.0;

    let item = push_history_item(
        paths,
        QuickOutputItem {
            id: item_id.clone(),
            kind: "image".into(),
            prompt: req.prompt.trim().to_string(),
            rel_path: rel_path.clone(),
            thumb_rel_path: thumb_rel.clone(),
            source_rel_path: source_rel_path.clone(),
            width: Some(final_w),
            height: Some(final_h),
            duration_sec: None,
            preset: Some(req.mode.clone()),
            model: Some(pass1.used_model.clone()),
            seed: req.seed,
            wall_ms: Some(wall_ms),
            created_at: now_ms(),
        },
    )?;

    let second_pass_method = if use_native_latent_upscaler {
        Some("latent_upscaler")
    } else if use_chained_two_pass {
        Some("two_pass_canvas")
    } else {
        None
    };

    let mut rec = GenerationRecord::new(
        history_source,
        "image",
        task_kind,
        "succeeded",
        submitted_at,
        wall_ms.round().max(0.0) as i64,
        req.prompt.trim(),
    );
    rec.quick_item_id = Some(item_id);
    rec.model = Some(pass1.used_model);
    rec.preset = Some(req.mode);
    rec.aspect_ratio = Some(req.aspect_ratio);
    rec.width = Some(final_w);
    rec.height = Some(final_h);
    rec.frames = Some(1);
    rec.steps = sp_steps;
    rec.seed = req.seed;
    rec.ref_mode = if is_edit { Some("edit".into()) } else { None };
    rec.ref_image_rels = extra_ref_rels;
    rec.source_rel_path = source_rel_path;
    rec.output_rel_path = Some(rel_path);
    rec.thumb_rel_path = thumb_rel;
    rec.file_size_bytes = history::file_size_of_path(&out_png);
    rec.execution_path = Some(exec_path.into());
    rec.extra_params = json!({
        "megapixels": effective_mp,
        "imageModel": req.model,
        "snapback": req.snapback,
        "secondPass": want_second_pass,
        "secondPassMethod": second_pass_method,
        "secondPassScale": if want_second_pass { Some(sp_scale) } else { None },
        "secondPassDenoise": if want_second_pass { Some(sp_denoise) } else { None },
        "secondPassSteps": if want_second_pass { sp_steps } else { None },
        "vramBudget": cfg.vram_budget,
        "quantProfile": cfg.quant_profile,
    });
    let _ = history::record_generation(Some(app), paths, rec);
    reporter.completed("生成完成", wall_ms / 1000.0, 0);

    Ok(item)
}

#[allow(clippy::too_many_arguments)]
async fn run_quick_image_refine(
    app: &AppEventSink,
    paths: &AppPaths,
    supervisor: &TelaSupervisor,
    controller: &RenderController,
    cfg: &AppConfig,
    req: QuickImageRequest,
    history_source: &str,
    selected_model: String,
    caps: ImageModelCaps,
    effective_mp: f64,
    sp_scale: f64,
    sp_denoise: f64,
    sp_steps: Option<u32>,
) -> AppResult<QuickOutputItem> {
    let submitted_at = now_ms();
    let src_str = req.source_image_path.as_deref().unwrap_or("");
    let src_abs = resolve_input_path(paths, src_str)?;
    let probed_src = ffmpeg::probe_video(paths, &src_abs).await.ok();
    let (src_w, src_h) = probed_src
        .filter(|p| p.width > 0 && p.height > 0)
        .map(|p| (p.width, p.height))
        .unwrap_or_else(|| compute_image_dimensions(&req.aspect_ratio, effective_mp, 1024, 1024));
    let (w2, h2) = compute_scaled_image_dims(src_w, src_h, sp_scale, caps.max_mp);

    let src_dir = quick_dir(paths).join("sources");
    fs::create_dir_all(&src_dir)?;
    let uid = &Uuid::new_v4().simple().to_string()[..10];
    let ext = src_abs.extension().and_then(|s| s.to_str()).unwrap_or("png");
    let copied_src = src_dir.join(format!("img_ref_{uid}.{ext}"));
    fs::copy(&src_abs, &copied_src)?;
    let source_rel_path = paths.to_rel_path(&copied_src);

    let effective_prompt = if req.prompt.trim().is_empty() {
        "ultra crisp fine details, natural texture, clean lighting, sharp focus".to_string()
    } else {
        req.prompt.trim().to_string()
    };
    let steps2 = sp_steps.unwrap_or(if caps.is_ideogram { 12 } else { 6 });
    let body = build_canvas_refine_body(
        &selected_model,
        caps,
        &effective_prompt,
        &copied_src,
        w2,
        h2,
        sp_denoise,
        steps2,
        req.seed,
    );

    let item_id = format!("qr_{}", &Uuid::new_v4().simple().to_string()[..10]);
    let img_dir = quick_dir(paths).join("images");
    tokio::fs::create_dir_all(&img_dir).await?;
    let out_png = img_dir.join(format!("{item_id}.png"));
    let scale_tag = if (sp_scale - 1.0).abs() < 0.05 {
        "1x".to_string()
    } else {
        format!("{}x", format_scale_token(sp_scale))
    };
    let shot_title = format!("图片 {scale_tag} 二次采样细化");
    let started = Instant::now();

    let _gpu_guard = controller.acquire_gpu(&shot_title).await;
    let reporter = ProgressReporter::quick(Some(app), &item_id, &shot_title);
    reporter.emit(
        "in_progress",
        14,
        format!("正在执行 {w2}×{h2} 二次采样细化 (denoise {sp_denoise:.2})…"),
        0.0,
    );

    let wall_ms = match run_tela_cli_render(
        Some(app),
        paths,
        supervisor,
        Some(controller),
        cfg,
        &body,
        &out_png,
        true,
        &item_id,
        "quick_lab",
        "quick_lab",
        &shot_title,
    )
    .await
    {
        Ok(ms) => ms,
        Err(err) => {
            let _ = tokio::fs::remove_file(&out_png).await;
            let _ = fs::remove_file(&copied_src);
            let msg = err.to_string();
            let is_cancel = msg.contains("已取消");
            let mut rec = GenerationRecord::new(
                history_source,
                "image",
                "refine",
                if is_cancel { "cancelled" } else { "failed" },
                submitted_at,
                started.elapsed().as_millis() as i64,
                effective_prompt,
            );
            rec.model = Some(selected_model);
            rec.preset = Some(format!("refine:{scale_tag}"));
            rec.aspect_ratio = Some(req.aspect_ratio);
            rec.width = Some(w2);
            rec.height = Some(h2);
            rec.frames = Some(1);
            rec.steps = Some(steps2);
            rec.sampler = if caps.is_ideogram { Some("euler".into()) } else { None };
            rec.seed = req.seed;
            rec.ref_mode = Some("refine".into());
            rec.execution_path = Some("cli_image_refine".into());
            rec.error = if is_cancel { None } else { Some(msg.clone()) };
            rec.extra_params = json!({
                "secondPass": true,
                "secondPassMethod": "canvas_refine",
                "secondPassScale": sp_scale,
                "secondPassDenoise": sp_denoise,
                "secondPassSteps": steps2,
                "imageModel": req.model,
                "vramBudget": cfg.vram_budget,
            });
            let _ = history::record_generation(Some(app), paths, rec);
            reporter.terminal_err(&msg, "二次采样失败", started.elapsed().as_secs_f64(), 0);
            return Err(err);
        }
    };

    let probed_out = ffmpeg::probe_video(paths, &out_png).await.ok();
    let out_w = probed_out
        .as_ref()
        .map(|p| p.width)
        .filter(|&v| v > 0)
        .unwrap_or(w2);
    let out_h = probed_out
        .as_ref()
        .map(|p| p.height)
        .filter(|&v| v > 0)
        .unwrap_or(h2);
    let thumb_abs = quick_dir(paths).join("thumbs").join(format!("{item_id}.jpg"));
    let thumb_rel = if ffmpeg::generate_image_thumbnail(paths, &out_png, &thumb_abs)
        .await
        .is_ok()
    {
        paths.to_rel_path(&thumb_abs)
    } else {
        None
    };
    let rel_path = paths
        .to_rel_path(&out_png)
        .ok_or_else(|| AppError::msg("计算精修图片路径失败"))?;
    let item = push_history_item(
        paths,
        QuickOutputItem {
            id: item_id.clone(),
            kind: "image".into(),
            prompt: effective_prompt.clone(),
            rel_path: rel_path.clone(),
            thumb_rel_path: thumb_rel.clone(),
            source_rel_path: source_rel_path.clone(),
            width: Some(out_w),
            height: Some(out_h),
            duration_sec: None,
            preset: Some(format!("refine:{scale_tag}")),
            model: Some(selected_model.clone()),
            seed: req.seed,
            wall_ms: Some(wall_ms),
            created_at: now_ms(),
        },
    )?;

    let mut rec = GenerationRecord::new(
        history_source,
        "image",
        "refine",
        "succeeded",
        submitted_at,
        wall_ms.round().max(0.0) as i64,
        effective_prompt,
    );
    rec.quick_item_id = Some(item_id);
    rec.model = Some(selected_model);
    rec.preset = Some(format!("refine:{scale_tag}"));
    rec.aspect_ratio = Some(req.aspect_ratio);
    rec.width = Some(out_w);
    rec.height = Some(out_h);
    rec.frames = Some(1);
    rec.steps = Some(steps2);
    rec.sampler = if caps.is_ideogram { Some("euler".into()) } else { None };
    rec.seed = req.seed;
    rec.ref_mode = Some("refine".into());
    rec.source_rel_path = source_rel_path;
    rec.output_rel_path = Some(rel_path);
    rec.thumb_rel_path = thumb_rel;
    rec.file_size_bytes = history::file_size_of_path(&out_png);
    rec.execution_path = Some("cli_image_refine".into());
    rec.extra_params = json!({
        "secondPass": true,
        "secondPassMethod": "canvas_refine",
        "secondPassScale": sp_scale,
        "secondPassDenoise": sp_denoise,
        "secondPassSteps": steps2,
        "imageModel": req.model,
        "vramBudget": cfg.vram_budget,
        "quantProfile": cfg.quant_profile,
    });
    let _ = history::record_generation(Some(app), paths, rec);
    reporter.completed("二次采样细化完成", wall_ms / 1000.0, 0);

    Ok(item)
}
