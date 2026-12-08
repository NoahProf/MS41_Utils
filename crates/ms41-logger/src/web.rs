//! Web page for the phone (live values, status, pause) and log download for the desktop
//! app's "Import from car". Plain HTTP on the car's / home Wi-Fi, no external files.
//!
//!   GET  /                 the page
//!   GET  /api/state        live state (JSON)
//!   GET  /api/logs         CSV logs, newest first, with pull summaries (JSON)
//!   GET  /logs/<name>      download one log
//!   POST /api/delete/<name>
//!   POST /api/pause        stop polling, release the K-line (INPA, laptop)
//!   POST /api/resume
//!   GET  /api/params       all pollable parameters of the ECU and which ones are logged (JSON)
//!   POST /api/params       {"ids": [...]} save the choice and restart logging; {"ids": null} = back to default

use crate::recorder::{list_logs, PULL_INDEX};
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tiny_http::{Header, Method, Request, Response, Server};

const PAGE: &str = include_str!("web/index.html");

#[derive(Serialize, Clone)]
pub struct Msg {
    pub at: String,
    pub level: String,
    pub msg: String,
}

#[derive(Serialize, Clone, Default)]
pub struct DriveState {
    pub name: String,
    pub secs: f64,
    pub pulls: u32,
    /// drive time the current pull started at
    pub in_pull: Option<f64>,
}

/// Column indices of the key channels (for the big tiles), from `ChannelMap`.
#[derive(Serialize, Clone, Default)]
pub struct Keys {
    pub rpm: Option<usize>,
    pub tps: Option<usize>,
    pub load: Option<usize>,
    pub wb: Option<usize>,
    pub knock: Option<usize>,
    pub vmaf: Option<usize>,
}

/// One parameter the ECU offers (for the chooser on the page).
#[derive(Serialize, Clone)]
pub struct ParamInfo {
    pub id: String,
    pub name: String,
    pub units: String,
    pub group: String,
    /// bytes in each poll
    pub len: u8,
}

/// The parameter chooser: what can be logged, what is logged and where that choice came from.
#[derive(Serialize, Clone, Default)]
pub struct ParamsInfo {
    pub ecu_id: String,
    /// "phone" (chosen on this page) | "config" (ecu.params) | "default" (the app's set)
    pub source: String,
    pub catalog: Vec<ParamInfo>,
    /// ids being logged now
    pub selected: Vec<String>,
    /// ids "Reset" goes back to (config or the app's set)
    pub default: Vec<String>,
    /// a wideband column is added on top when one is configured
    pub wideband: bool,
}

/// File in the log folder with the ids chosen on the page (the log folder stays writable
/// when the system is read-only).
pub const PARAMS_FILE: &str = "selected-params.json";

/// Ids saved by the page, if any.
pub fn read_param_choice(dir: &Path) -> Option<Vec<String>> {
    let t = std::fs::read_to_string(dir.join(PARAMS_FILE)).ok()?;
    serde_json::from_str::<Vec<String>>(&t).ok().filter(|v| !v.is_empty())
}

/// Save (Some) or clear (None) the page's choice. Atomic: a power cut leaves the old or the new file.
fn write_param_choice(dir: &Path, ids: Option<&[String]>) -> std::io::Result<()> {
    let path = dir.join(PARAMS_FILE);
    match ids {
        None => match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        },
        Some(ids) => {
            let tmp = dir.join(format!("{PARAMS_FILE}.tmp"));
            {
                let mut f = std::fs::File::create(&tmp)?;
                std::io::Write::write_all(&mut f, serde_json::to_string_pretty(ids).unwrap().as_bytes())?;
                f.sync_all()?;
            }
            std::fs::rename(&tmp, &path)?;
            if let Ok(d) = std::fs::File::open(dir) {
                let _ = d.sync_all();
            }
            Ok(())
        }
    }
}

#[derive(serde::Deserialize)]
struct ParamsPost {
    ids: Option<Vec<String>>,
}

/// Check a posted choice against the catalog: known ids only, in catalog order, no duplicates.
fn validate_choice(p: &ParamsInfo, ids: &[String]) -> Result<Vec<String>, String> {
    if let Some(bad) = ids.iter().find(|id| !p.catalog.iter().any(|c| &c.id == *id)) {
        return Err(format!("Unknown parameter {bad}"));
    }
    let out: Vec<String> = p.catalog.iter().filter(|c| ids.contains(&c.id)).map(|c| c.id.clone()).collect();
    if out.is_empty() {
        return Err("Choose at least one parameter".into());
    }
    Ok(out)
}

#[derive(Serialize, Clone, Default)]
pub struct State {
    pub version: String,
    pub started: String,
    pub paused: bool,
    pub ecu_port: String,
    pub wb_port: String,
    pub ecu_id: String,
    pub ident: String,
    /// "off" | "connecting" | "connected" | "error"
    pub conn: String,
    /// "off" | "waiting" | "ok" | "error"
    pub wb: String,
    pub rate: f64,
    pub cols: Vec<String>,
    pub decimals: Vec<usize>,
    pub keys: Keys,
    pub values: Vec<Option<f64>>,
    /// ms since the last ECU sample (filled in per request)
    pub age_ms: Option<u64>,
    pub drive: Option<DriveState>,
    pub pulls_session: u32,
    pub out_dir: String,
    pub disk_free_mb: Option<u64>,
    pub disk_total_mb: Option<u64>,
    pub msgs: VecDeque<Msg>,
    #[serde(skip)]
    pub last_sample: Option<Instant>,
    /// served by /api/params, not with every state poll
    #[serde(skip)]
    pub params: Arc<ParamsInfo>,
}

impl State {
    pub fn push_msg(&mut self, level: &str, msg: String) {
        let at = chrono::Local::now().format("%H:%M:%S").to_string();
        // collapse repeats (reconnect loops) into one line
        if let Some(m) = self.msgs.back_mut() {
            if m.msg == msg {
                m.at = at;
                return;
            }
        }
        self.msgs.push_back(Msg { at, level: level.into(), msg });
        while self.msgs.len() > 60 {
            self.msgs.pop_front();
        }
    }
}

pub type Shared = Arc<Mutex<State>>;

pub enum Cmd {
    Pause,
    Resume,
    /// close the drive and start again with the parameters now saved
    Restart,
}

#[derive(Serialize)]
struct LogInfo {
    name: String,
    /// "drive" | "pull" | "other"
    kind: &'static str,
    size: u64,
    /// unix ms
    modified: u64,
    /// the file is being written right now
    active: bool,
    /// pull summary from pulls.jsonl
    #[serde(skip_serializing_if = "Option::is_none")]
    pull: Option<serde_json::Value>,
}

fn logs_json(dir: &Path, active: Option<&str>) -> String {
    let mut pulls: HashMap<String, serde_json::Value> = HashMap::new();
    if let Ok(t) = std::fs::read_to_string(dir.join(PULL_INDEX)) {
        for l in t.lines() {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(l) {
                if let Some(f) = v.get("file").and_then(|f| f.as_str()) {
                    pulls.insert(f.to_string(), v.clone());
                }
            }
        }
    }
    let mut v: Vec<LogInfo> = list_logs(dir)
        .into_iter()
        .filter_map(|(p, size, m)| {
            let name = p.file_name()?.to_str()?.to_string();
            let kind = if name.ends_with("_drive.csv") {
                "drive"
            } else if name.contains("_pull") {
                "pull"
            } else {
                "other"
            };
            let modified = m.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
            Some(LogInfo { active: active == Some(name.as_str()), pull: pulls.remove(&name), name, kind, size, modified })
        })
        .collect();
    v.reverse();
    serde_json::json!({ "dir": dir.display().to_string(), "logs": v }).to_string()
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = |c: u8| (c as char).to_digit(16);
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(if b[i] == b'+' { b' ' } else { b[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A log file name from a URL: no paths, only `.csv` in the log folder.
fn safe_name(raw: &str) -> Option<String> {
    let n = percent_decode(raw);
    let ok = !n.is_empty() && !n.contains(['/', '\\']) && !n.starts_with('.') && n.to_ascii_lowercase().ends_with(".csv");
    ok.then_some(n)
}

fn header(k: &str, v: &str) -> Header {
    Header::from_bytes(k.as_bytes(), v.as_bytes()).unwrap()
}

fn reply(req: Request, code: u16, ctype: &str, body: String) {
    let r = Response::from_string(body)
        .with_status_code(code)
        .with_header(header("Content-Type", ctype))
        .with_header(header("Cache-Control", "no-store"))
        .with_header(header("Access-Control-Allow-Origin", "*"));
    let _ = req.respond(r);
}

fn json(req: Request, body: String) {
    reply(req, 200, "application/json; charset=utf-8", body);
}

fn handle(mut req: Request, shared: &Shared, dir: &Path, cmd: &Sender<crate::Event>) {
    let url = req.url().split('?').next().unwrap_or("/").to_string();
    let method = req.method().clone();
    // read the request body, if any (only POST /api/params uses it)
    let mut body = Vec::new();
    let _ = req.as_reader().take(256 * 1024).read_to_end(&mut body);
    match (&method, url.as_str()) {
        (Method::Get, "/") | (Method::Get, "/index.html") => reply(req, 200, "text/html; charset=utf-8", PAGE.to_string()),
        (Method::Get, "/api/state") => {
            let mut s = shared.lock().unwrap().clone();
            s.age_ms = s.last_sample.map(|t| t.elapsed().as_millis() as u64);
            json(req, serde_json::to_string(&s).unwrap());
        }
        (Method::Get, "/api/logs") => {
            let active = shared.lock().unwrap().drive.as_ref().map(|d| d.name.clone());
            json(req, logs_json(dir, active.as_deref()));
        }
        (Method::Post, "/api/pause") => {
            let _ = cmd.send(crate::Event::Cmd(Cmd::Pause));
            json(req, "{\"ok\":true}".into());
        }
        (Method::Post, "/api/resume") => {
            let _ = cmd.send(crate::Event::Cmd(Cmd::Resume));
            json(req, "{\"ok\":true}".into());
        }
        (Method::Get, "/api/params") => {
            let p = shared.lock().unwrap().params.clone();
            json(req, serde_json::to_string(&*p).unwrap());
        }
        (Method::Post, "/api/params") => {
            let p = shared.lock().unwrap().params.clone();
            let posted: ParamsPost = match serde_json::from_slice(&body) {
                Ok(x) => x,
                Err(e) => return reply(req, 400, "text/plain", format!("Bad request: {e}")),
            };
            let choice = match posted.ids.as_deref().map(|ids| validate_choice(&p, ids)).transpose() {
                Ok(c) => c,
                Err(e) => return reply(req, 400, "text/plain", e),
            };
            match write_param_choice(dir, choice.as_deref()) {
                Ok(()) => {
                    json(req, "{\"ok\":true}".into());
                    let _ = cmd.send(crate::Event::Cmd(Cmd::Restart));
                }
                Err(e) => reply(req, 500, "text/plain", format!("Cannot save the choice: {e}")),
            }
        }
        (Method::Get, u) if u.starts_with("/logs/") => match safe_name(&u[6..]) {
            Some(n) => match std::fs::File::open(dir.join(&n)) {
                Ok(f) => {
                    let r = Response::from_file(f)
                        .with_header(header("Content-Type", "text/csv; charset=utf-8"))
                        .with_header(header("Content-Disposition", &format!("attachment; filename=\"{n}\"")))
                        .with_header(header("Access-Control-Allow-Origin", "*"));
                    let _ = req.respond(r);
                }
                Err(_) => reply(req, 404, "text/plain", "Not found".into()),
            },
            None => reply(req, 400, "text/plain", "Bad name".into()),
        },
        (Method::Post, u) if u.starts_with("/api/delete/") => match safe_name(&u[12..]) {
            Some(n) => {
                let active = shared.lock().unwrap().drive.as_ref().is_some_and(|d| d.name == n);
                if active {
                    reply(req, 409, "text/plain", "This drive is being recorded".into());
                } else {
                    match std::fs::remove_file(dir.join(&n)) {
                        Ok(_) => json(req, "{\"ok\":true}".into()),
                        Err(e) => reply(req, 404, "text/plain", format!("{e}")),
                    }
                }
            }
            None => reply(req, 400, "text/plain", "Bad name".into()),
        },
        (Method::Options, _) => {
            let r = Response::empty(204)
                .with_header(header("Access-Control-Allow-Origin", "*"))
                .with_header(header("Access-Control-Allow-Methods", "GET, POST"));
            let _ = req.respond(r);
        }
        _ => reply(req, 404, "text/plain", "Not found".into()),
    }
}

pub fn serve(bind: &str, shared: Shared, dir: PathBuf, cmd: Sender<crate::Event>) -> Result<(), String> {
    let server = Server::http(bind).map_err(|e| format!("Web: cannot listen on {bind}: {e}"))?;
    std::thread::spawn(move || {
        for req in server.incoming_requests() {
            let (s, d, c) = (shared.clone(), dir.clone(), cmd.clone());
            // one thread per request: a long download never blocks the live view
            std::thread::spawn(move || handle(req, &s, &d, &c));
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info() -> ParamsInfo {
        let p = |id: &str| ParamInfo { id: id.into(), name: format!("..{id}"), units: "x".into(), group: "g".into(), len: 1 };
        ParamsInfo { catalog: vec![p("P1"), p("P2"), p("P3")], ..ParamsInfo::default() }
    }

    #[test]
    fn choice_is_checked_and_put_in_catalog_order() {
        let ids = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(validate_choice(&info(), &ids(&["P3", "P1", "P3"])).unwrap(), ids(&["P1", "P3"]));
        assert!(validate_choice(&info(), &ids(&["P1", "NOPE"])).unwrap_err().contains("NOPE"));
        assert!(validate_choice(&info(), &[]).is_err());
    }

    #[test]
    fn choice_file_round_trip_and_reset() {
        let dir = std::env::temp_dir().join(format!("ms41-params-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(read_param_choice(&dir), None);
        write_param_choice(&dir, Some(&["P1".to_string(), "P2".to_string()])).unwrap();
        assert_eq!(read_param_choice(&dir).unwrap(), vec!["P1", "P2"]);
        assert!(!dir.join(format!("{PARAMS_FILE}.tmp")).exists());
        write_param_choice(&dir, None).unwrap();
        assert_eq!(read_param_choice(&dir), None);
        write_param_choice(&dir, None).unwrap(); // clearing twice is fine
        std::fs::write(dir.join(PARAMS_FILE), "not json").unwrap();
        assert_eq!(read_param_choice(&dir), None, "a broken file falls back to the config");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn names() {
        assert_eq!(safe_name("2026-11-20_1734_drive.csv").as_deref(), Some("2026-11-20_1734_drive.csv"));
        assert_eq!(safe_name("a%20b.CSV").as_deref(), Some("a b.CSV"));
        assert_eq!(safe_name("..%2Fetc%2Fpasswd.csv"), None);
        assert_eq!(safe_name("../x.csv"), None);
        assert_eq!(safe_name(".hidden.csv"), None);
        assert_eq!(safe_name("x.txt"), None);
        assert_eq!(safe_name("a%5Cb.csv"), None);
    }
}
