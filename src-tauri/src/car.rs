//! "Import from car": list and download logs from the in-car logger (`ms41-logger`)
//! over the home Wi-Fi. Plain HTTP to its web server; done here so the webview's CSP
//! does not need to allow arbitrary hosts.

use std::io::Read;
use std::path::Path;
use std::time::Duration;

/// "ms41-logger.local" → "http://ms41-logger.local:8080"; keeps an explicit port / scheme.
fn base_url(host: &str) -> Result<String, String> {
    let h = host.trim().trim_end_matches('/');
    if h.is_empty() {
        return Err("Enter the logger's address, e.g. ms41-logger.local".into());
    }
    let h = h.strip_prefix("http://").unwrap_or(h);
    if h.starts_with("https://") {
        return Err("The logger speaks plain http://".into());
    }
    let has_port = h.rsplit_once(':').is_some_and(|(_, p)| p.chars().all(|c| c.is_ascii_digit()) && !p.is_empty());
    Ok(if has_port { format!("http://{h}") } else { format!("http://{h}:8080") })
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(4)).timeout_read(Duration::from_secs(30)).build()
}

fn err(e: ureq::Error, base: &str) -> String {
    match e {
        ureq::Error::Status(code, r) => format!("Logger answered {code}: {}", r.into_string().unwrap_or_default()),
        ureq::Error::Transport(t) => format!("Cannot reach {base}: {t} (same Wi-Fi? logger running?)"),
    }
}

/// The logger's `/api/logs` JSON: `{ dir, logs: [{ name, kind, size, modified, active, pull? }] }`.
#[tauri::command]
pub async fn car_logs(host: String) -> Result<serde_json::Value, String> {
    let base = base_url(&host)?;
    tauri::async_runtime::spawn_blocking(move || {
        let r = agent().get(&format!("{base}/api/logs")).call().map_err(|e| err(e, &base))?;
        r.into_json::<serde_json::Value>().map_err(|e| format!("Unexpected answer from {base}: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn safe(name: &str) -> bool {
    !name.is_empty() && !name.contains(['/', '\\', ':']) && !name.starts_with('.') && name.to_ascii_lowercase().ends_with(".csv")
}

/// Download logs into `dir`. Files already there with the same size are skipped.
/// Returns the local paths of all requested files (downloaded or already present).
#[tauri::command]
pub async fn car_download(host: String, names: Vec<String>, dir: String) -> Result<Vec<String>, String> {
    let base = base_url(&host)?;
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create {dir}: {e}"))?;
        let a = agent();
        let mut out = vec![];
        for n in names {
            if !safe(&n) {
                return Err(format!("Bad file name from logger: {n}"));
            }
            let path = Path::new(&dir).join(&n);
            let r = a.get(&format!("{base}/logs/{}", n.replace(' ', "%20"))).call().map_err(|e| err(e, &base))?;
            let len: Option<u64> = r.header("Content-Length").and_then(|v| v.parse().ok());
            if let (Some(l), Ok(m)) = (len, std::fs::metadata(&path)) {
                if m.len() == l {
                    out.push(path.to_string_lossy().into_owned());
                    continue;
                }
            }
            let mut data = Vec::new();
            r.into_reader().take(1 << 30).read_to_end(&mut data).map_err(|e| format!("Download of {n} failed: {e}"))?;
            // write to a temp name first, so an interrupted download never looks complete
            let tmp = path.with_extension("csv.part");
            std::fs::write(&tmp, &data).and_then(|_| std::fs::rename(&tmp, &path)).map_err(|e| format!("Cannot write {}: {e}", path.display()))?;
            out.push(path.to_string_lossy().into_owned());
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn urls() {
        assert_eq!(base_url("ms41-logger.local").unwrap(), "http://ms41-logger.local:8080");
        assert_eq!(base_url("http://10.42.0.1:9000/").unwrap(), "http://10.42.0.1:9000");
        assert_eq!(base_url(" 192.168.1.50 ").unwrap(), "http://192.168.1.50:8080");
        assert!(base_url("").is_err());
        assert!(base_url("https://x").is_err());
        assert!(safe("2026-11-20_1734_drive.csv"));
        assert!(!safe("../a.csv") && !safe("C:x.csv") && !safe("a.txt"));
    }
}

#[cfg(test)]
mod live_test {
    #[test]
    #[ignore]
    fn import_from_running_demo_logger() {
        let dir = std::env::var("IMPORT_DIR").unwrap();
        let rt = tauri::async_runtime::block_on(async {
            let l = super::car_logs("localhost".into()).await.unwrap();
            let names: Vec<String> = l["logs"].as_array().unwrap().iter().filter(|x| x["kind"] == "pull").map(|x| x["name"].as_str().unwrap().to_string()).collect();
            let a = super::car_download("localhost".into(), names.clone(), dir.clone()).await.unwrap();
            let b = super::car_download("localhost".into(), names, dir).await.unwrap();
            (a, b)
        });
        assert!(!rt.0.is_empty());
        assert_eq!(rt.0, rt.1);
        println!("IMPORTED {:?}", rt.0);
    }
}
