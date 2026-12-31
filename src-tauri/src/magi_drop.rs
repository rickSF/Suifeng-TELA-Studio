use base64::{engine::general_purpose::STANDARD, Engine};
use std::{io::Read, path::PathBuf, sync::Mutex, time::Instant};

// A single-use capability for an OS drop. Never accept a path from the webview.
static DROP: Mutex<Option<(Instant, Vec<PathBuf>)>> = Mutex::new(None);
pub fn remember(_: &tauri::Window, event: &tauri::WindowEvent) {
    if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
        if let Ok(mut guard) = DROP.lock() {
            *guard = (paths.len() <= 20).then(|| (Instant::now(), paths.clone()));
        }
    }
}

#[tauri::command]
pub async fn take_magi_drop() -> Result<Vec<serde_json::Value>, ()> {
    let (time, paths) = DROP.lock().map_err(|_| ())?.take().ok_or(())?;
    if time.elapsed().as_secs() > 4 { return Err(()); }
    let mut left = 32 * 1024 * 1024u64;
    let mut result = Vec::new();
    for p in paths {
        let mime = match p.extension().and_then(|v| v.to_str()).ok_or(())?.to_lowercase().as_str() {
            "jpg"|"jpeg"=>"image/jpeg", "png"=>"image/png", "webp"=>"image/webp",
            "mp4"=>"video/mp4", "wav"=>"audio/wav", "mp3"=>"audio/mpeg", "flac"=>"audio/flac",
            _=>return Err(()),
        };
        if p.is_symlink() || !p.is_file() { return Err(()); }
        let mut data = Vec::new();
        std::fs::File::open(&p).map_err(|_| ())?.take(left+1).read_to_end(&mut data).map_err(|_| ())?;
        left = left.checked_sub(data.len() as u64).ok_or(())?;
        result.push(serde_json::json!({"name":p.file_name().and_then(|s|s.to_str()).ok_or(())?,
            "mime":mime,"base64":STANDARD.encode(data)}));
    }
    Ok(result)
}
