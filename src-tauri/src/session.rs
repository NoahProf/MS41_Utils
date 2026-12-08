//! Tauri side of a live session: forwards samples and status from `ms41_core` as events
//! (`live-sample`, `live-status`, `live-ident`). Raw → physical conversion happens in the
//! frontend with the logger-definition expressions.

use ms41_core::session::{self, PortInfo, Sample, Session, Sink, StartConfig};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
pub struct LoggerState {
    inner: Mutex<Option<Session>>,
    /// held while a session runs: no idle sleep in the middle of a drive
    awake: Mutex<Option<crate::awake::KeepAwake>>,
}

#[derive(Serialize, Clone)]
struct StatusMsg {
    level: String,
    msg: String,
}

struct EventSink(AppHandle);

impl Sink for EventSink {
    fn sample(&self, s: Sample) {
        let _ = self.0.emit("live-sample", s);
    }
    fn status(&self, level: &str, msg: String) {
        let _ = self.0.emit("live-status", StatusMsg { level: level.into(), msg });
    }
    fn ident(&self, ident: String) {
        let _ = self.0.emit("live-ident", ident);
    }
}

#[tauri::command]
pub fn list_ports() -> Vec<PortInfo> {
    session::list_ports()
}

#[tauri::command]
pub fn logging_running(state: State<'_, LoggerState>) -> bool {
    state.inner.lock().unwrap().is_some()
}

#[tauri::command]
pub fn stop_logging(state: State<'_, LoggerState>) {
    let s = state.inner.lock().unwrap().take();
    if let Some(s) = s {
        s.stop();
    }
    state.awake.lock().unwrap().take();
}

#[tauri::command]
pub fn start_logging(app: AppHandle, state: State<'_, LoggerState>, cfg: StartConfig) -> Result<(), String> {
    stop_logging(state.clone());
    let s = Session::start(cfg, Arc::new(EventSink(app)))?;
    *state.inner.lock().unwrap() = Some(s);
    *state.awake.lock().unwrap() = Some(crate::awake::KeepAwake::new());
    Ok(())
}
