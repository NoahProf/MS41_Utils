//! Live logging session: ECU poll thread (DS2) + optional AEM wideband thread.
//! Results go to a [`Sink`]: the desktop app forwards them as Tauri events, the headless
//! logger decodes and writes them to CSV.

use crate::ds2::{self, AddrEntry};
use crate::link::{self, Link};
use crate::mock::{self, MockEcu};
use crate::wideband::{self, WbValue};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// Receives everything a running session produces. Called from the session threads.
pub trait Sink: Send + Sync {
    fn sample(&self, s: Sample);
    /// level: "info" | "ok" | "warn" | "error"
    fn status(&self, level: &str, msg: String);
    /// ECU ident string after each successful (re)connect
    fn ident(&self, ident: String);
}

#[derive(Serialize, Clone, Debug)]
pub struct PortInfo {
    pub name: String,
    pub desc: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StartConfig {
    pub ecu_port: Option<String>,
    pub entries: Vec<AddrEntry>,
    pub wb_port: Option<String>,
    pub wb_baud: Option<u32>,
    #[serde(default)]
    pub dtr: bool,
    #[serde(default)]
    pub rts: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct Sample {
    /// ms since session start
    pub t: f64,
    /// raw DS2 data in set-address order (None when no ECU is connected)
    pub data: Option<Vec<u8>>,
    pub wb: Option<f64>,
}

pub fn list_ports() -> Vec<PortInfo> {
    let mut v: Vec<PortInfo> = serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        .map(|p| {
            let desc = match p.port_type {
                serialport::SerialPortType::UsbPort(u) => {
                    let mut d = u.product.unwrap_or_default();
                    if let Some(m) = u.manufacturer {
                        d = format!("{d} ({m})");
                    }
                    format!("{d} [{:04X}:{:04X}]", u.vid, u.pid)
                }
                serialport::SerialPortType::BluetoothPort => "Bluetooth".into(),
                serialport::SerialPortType::PciPort => "PCI".into(),
                serialport::SerialPortType::Unknown => String::new(),
            };
            PortInfo { name: p.port_name, desc }
        })
        .collect();
    v.push(PortInfo { name: mock::DEMO_ECU.into(), desc: "Simulated MS41 (no car needed)".into() });
    v.push(PortInfo { name: mock::DEMO_AEM.into(), desc: "Simulated AEM wideband".into() });
    v
}

/// A running session; stops (and joins its threads) on [`Session::stop`] or drop.
pub struct Session {
    stop: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
}

impl Session {
    pub fn start(cfg: StartConfig, sink: Arc<dyn Sink>) -> Result<Session, String> {
        if cfg.ecu_port.is_none() && cfg.wb_port.is_none() {
            return Err("Select an ECU port and/or a wideband port".into());
        }
        if cfg.ecu_port.is_some() {
            ds2::set_address(&cfg.entries)?; // validate before spawning
        }
        let stop = Arc::new(AtomicBool::new(false));
        let wb = Arc::new(Mutex::new(WbValue::default()));
        let sink_s = sink.clone();
        let status: Arc<wideband::Status> = Arc::new(move |level: &str, msg: String| sink_s.status(level, msg));
        let mut threads = vec![];

        if let Some(p) = cfg.wb_port.clone() {
            let (wb2, stop2, st2) = (wb.clone(), stop.clone(), status.clone());
            let baud = cfg.wb_baud.unwrap_or(9600);
            threads.push(std::thread::spawn(move || wideband::run(p, baud, wb2, stop2, st2)));
        }

        let t0 = Instant::now();
        match cfg.ecu_port.clone() {
            Some(port) => {
                let (wb2, stop2, st2, sink2) = (wb.clone(), stop.clone(), status.clone(), sink.clone());
                let entries = cfg.entries.clone();
                let (dtr, rts) = (cfg.dtr, cfg.rts);
                threads.push(std::thread::spawn(move || ecu_thread(sink2, port, entries, dtr, rts, wb2, stop2, st2, t0)));
            }
            None => {
                // wideband only: samples at 20 Hz
                let (wb2, stop2, sink2) = (wb.clone(), stop.clone(), sink.clone());
                threads.push(std::thread::spawn(move || {
                    while !stop2.load(Ordering::Relaxed) {
                        sink2.sample(Sample { t: t0.elapsed().as_secs_f64() * 1000.0, data: None, wb: wb2.lock().unwrap().fresh() });
                        std::thread::sleep(Duration::from_millis(50));
                    }
                }));
            }
        }
        Ok(Session { stop, threads })
    }

    pub fn stop(mut self) {
        self.stop_inner();
    }

    fn stop_inner(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        for t in self.threads.drain(..) {
            let _ = t.join();
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stop_inner();
    }
}

#[allow(clippy::too_many_arguments)]
fn ecu_thread(
    sink: Arc<dyn Sink>,
    port: String,
    entries: Vec<AddrEntry>,
    dtr: bool,
    rts: bool,
    wb: Arc<Mutex<WbValue>>,
    stop: Arc<AtomicBool>,
    status: Arc<wideband::Status>,
    t0: Instant,
) {
    let set_req = match ds2::set_address(&entries) {
        Ok(r) => r,
        Err(e) => return status("error", e),
    };
    let want = ds2::expected_data_len(&entries);
    let read_req = ds2::read_address();

    while !stop.load(Ordering::Relaxed) {
        // ---- connect ----
        status("info", format!("ECU: opening {port}…"));
        let mut link: Box<dyn Link> = if port == mock::DEMO_ECU {
            Box::new(MockEcu::new())
        } else {
            match link::open_ds2(&port, dtr, rts) {
                Ok(l) => Box::new(l),
                Err(e) => {
                    status("error", format!("ECU: {e} (retrying)"));
                    wideband::sleep_unless_stopped(&stop, 2000);
                    continue;
                }
            }
        };
        let init = link::transact(link.as_mut(), &ds2::ecu_init(), Duration::from_millis(1500));
        let ident = match init {
            Ok(f) => ds2::ident_ascii(&f.data),
            Err(e) => {
                status("error", format!("ECU init failed: {e} (retrying)"));
                wideband::sleep_unless_stopped(&stop, 1500);
                continue;
            }
        };
        sink.ident(ident.clone());
        if let Err(e) = link::transact(link.as_mut(), &set_req, Duration::from_millis(1000)) {
            status("error", format!("ECU: set-address failed: {e} (retrying)"));
            wideband::sleep_unless_stopped(&stop, 1500);
            continue;
        }
        status("ok", format!("ECU connected: {ident} · {} parameters", entries.len()));

        // ---- poll ----
        let mut errors = 0u32;
        let mut glitches = 0u64; // single failed polls since connect (recovered)
        let mut n = 0u64;
        let mut rate_t = Instant::now();
        while !stop.load(Ordering::Relaxed) {
            match link::transact(link.as_mut(), &read_req, Duration::from_millis(600)) {
                Ok(f) => {
                    errors = 0;
                    if f.data.len() != want {
                        status("error", format!("ECU: expected {want} data bytes, got {} — parameter list mismatch?", f.data.len()));
                    }
                    sink.sample(Sample { t: t0.elapsed().as_secs_f64() * 1000.0, data: Some(f.data), wb: wb.lock().unwrap().fresh() });
                    n += 1;
                    if rate_t.elapsed() > Duration::from_secs(5) {
                        let hz = n as f64 / rate_t.elapsed().as_secs_f64();
                        let g = if glitches > 0 { format!(" · {glitches} glitches") } else { String::new() };
                        status("ok", format!("ECU connected: {ident} · {} params · {hz:.1} samples/s{g}", entries.len()));
                        n = 0;
                        rate_t = Instant::now();
                    }
                }
                Err(e) => {
                    errors += 1;
                    if errors >= 3 {
                        status("error", format!("ECU: connection lost, reconnecting… (last error: {e})"));
                        break;
                    }
                    // A single missed / garbled answer is normal on a K-line. Report it as a
                    // warning only, so the UI does not flash "disconnected"; then let late
                    // bytes of the failed answer arrive so they don't corrupt the next poll.
                    glitches += 1;
                    status("warn", format!("ECU glitch ({errors}/3): {e}"));
                    std::thread::sleep(Duration::from_millis(40));
                }
            }
        }
    }
    status("info", "Logging stopped".into());
}
