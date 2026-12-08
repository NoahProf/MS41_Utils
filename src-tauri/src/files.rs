//! File access for the frontend. Paths come from the native open/save dialogs.

#[tauri::command]
pub fn read_file(path: String) -> Result<tauri::ipc::Response, String> {
    std::fs::read(&path)
        .map(tauri::ipc::Response::new)
        .map_err(|e| format!("Cannot read {path}: {e}"))
}

#[tauri::command]
pub fn write_file(path: String, data: Vec<u8>) -> Result<(), String> {
    std::fs::write(&path, data).map_err(|e| format!("Cannot write {path}: {e}"))
}

/// For each path: does it exist? (recent-file list, "file already exists" in Save copy)
#[tauri::command]
pub fn paths_exist(paths: Vec<String>) -> Vec<bool> {
    paths.iter().map(|p| std::path::Path::new(p).exists()).collect()
}

#[tauri::command]
pub fn write_text(path: String, text: String) -> Result<(), String> {
    std::fs::write(&path, text).map_err(|e| format!("Cannot write {path}: {e}"))
}

/// Append and fsync: the live recording's crash copy, so a power cut loses only the last seconds.
#[tauri::command]
pub fn append_text(path: String, text: String) -> Result<(), String> {
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&path)
        .map_err(|e| format!("Cannot open {path}: {e}"))?;
    f.write_all(text.as_bytes()).and_then(|_| f.sync_data()).map_err(|e| format!("Cannot write {path}: {e}"))
}

#[tauri::command]
pub fn remove_file(path: String) -> Result<(), String> {
    match std::fs::remove_file(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Cannot delete {path}: {e}")),
        _ => Ok(()),
    }
}

/// `<app data>/recovery`, created if needed: crash copies of recordings in progress.
#[tauri::command]
pub fn recovery_dir(app: tauri::AppHandle) -> Result<String, String> {
    use tauri::Manager;
    let d = app.path().app_data_dir().map_err(|e| e.to_string())?.join("recovery");
    std::fs::create_dir_all(&d).map_err(|e| format!("Cannot create {}: {e}", d.display()))?;
    Ok(d.to_string_lossy().into_owned())
}

/// Command-line arguments after the program name (`--demo`, `--record`: start Live in demo mode,
/// used to benchmark the Live view).
#[tauri::command]
pub fn launch_args() -> Vec<String> {
    std::env::args().skip(1).collect()
}

#[derive(serde::Serialize)]
pub struct DirEntry {
    name: String,
    path: String,
    size: u64,
    /// last modified, ms since 1970
    modified: f64,
}

/// Files in `path` (and up to two folder levels below) whose extension is in `exts`
/// (lower case, without the dot). For the log / BIN library.
#[tauri::command]
pub fn list_dir(path: String, exts: Vec<String>) -> Result<Vec<DirEntry>, String> {
    fn walk(dir: &std::path::Path, exts: &[String], depth: u32, out: &mut Vec<DirEntry>) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let p = e.path();
            let Ok(md) = e.metadata() else { continue };
            if md.is_dir() {
                if depth < 2 { walk(&p, exts, depth + 1, out); }
                continue;
            }
            let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();
            if !exts.iter().any(|x| *x == ext) { continue; }
            let modified = md.modified().ok()
                .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as f64).unwrap_or(0.0);
            out.push(DirEntry {
                name: e.file_name().to_string_lossy().into_owned(),
                path: p.to_string_lossy().into_owned(),
                size: md.len(),
                modified,
            });
        }
    }
    let root = std::path::Path::new(&path);
    if !root.is_dir() { return Err(format!("Not a folder: {path}")); }
    let mut out = Vec::new();
    walk(root, &exts, 0, &mut out);
    Ok(out)
}
