//! ms41-logger: headless MS41 logger for the car (Raspberry Pi). Logs every drive to CSV,
//! saves full-throttle pulls separately and serves a web page with live values.
//!
//!   ms41-logger [CONFIG.toml]     run (default: /etc/ms41-logger/ms41-logger.toml, else ./ms41-logger.toml)
//!   ms41-logger --demo            simulator on both ports, logs in ./logs, page on :8080
//!   ms41-logger --check [CONFIG]  check the config and list the parameters, then exit
//!   ms41-logger --ecus FILE.xml   list the ECU ids in a logger definition (used by pi/setup.sh)

mod config;
mod recorder;
mod web;

use config::Config;
use ms41_core::csvlog::WB_COLUMN;
use ms41_core::loggerdef::{build_poll_plan, parse_logger_def, LParam, LoggerDef, PollPlan, DEMO_DEF};
use ms41_core::mock;
use ms41_core::session::{Sample, Session, Sink, StartConfig};
use recorder::{RecEvent, Recorder};
use std::path::PathBuf;
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use web::{Cmd, DriveState, Keys, ParamInfo, ParamsInfo, Shared, State};

pub enum Event {
    Sample(Sample),
    Status(String, String),
    Ident(String),
    Cmd(Cmd),
    Quit,
}

struct ChanSink(Mutex<Sender<Event>>);

impl Sink for ChanSink {
    fn sample(&self, s: Sample) {
        let _ = self.0.lock().unwrap().send(Event::Sample(s));
    }
    fn status(&self, level: &str, msg: String) {
        let _ = self.0.lock().unwrap().send(Event::Status(level.into(), msg));
    }
    fn ident(&self, ident: String) {
        let _ = self.0.lock().unwrap().send(Event::Ident(ident));
    }
}

fn log(level: &str, msg: &str) {
    // journald adds the time; keep lines short and greppable
    println!("[{level}] {msg}");
}

struct Setup {
    cfg: Config,
    ecu_id: String,
    params: Vec<LParam>,
    plan: PollPlan,
    cols: Vec<String>,
    decimals: Vec<usize>,
    choice: ParamsInfo,
}

fn read_def(path: &str) -> Result<LoggerDef, String> {
    let text = std::fs::read(path).map_err(|e| format!("Cannot read logger definition {path}: {e}"))?;
    // RomRaider files are often Latin-1; keep every byte as a char
    let text = String::from_utf8(text).unwrap_or_else(|e| e.as_bytes().iter().map(|&b| b as char).collect());
    parse_logger_def(&text)
}

fn setup(cfg: Config) -> Result<Setup, String> {
    let has_ecu = !cfg.ecu.port.is_empty();
    let (def, builtin) = if cfg.ecu.logger_def.is_empty() {
        (parse_logger_def(DEMO_DEF)?, true)
    } else {
        (read_def(&cfg.ecu.logger_def)?, false)
    };
    if builtin && has_ecu && cfg.ecu.port != mock::DEMO_ECU {
        log("warn", "No ecu.logger_def set: using the built-in definition (simulator parameters, addresses may not match your ECU)");
    }
    let mut params = vec![];
    let mut ecu_id = cfg.ecu.ecu_id.clone();
    let mut choice = ParamsInfo { wideband: !cfg.wideband.port.is_empty(), ..ParamsInfo::default() };
    if has_ecu {
        if ecu_id.is_empty() {
            match def.ecu_ids.as_slice() {
                [one] => ecu_id = one.clone(),
                ids => return Err(format!("Set ecu.ecu_id; the definition has {} ECUs: {}", ids.len(), ids.join(", "))),
            }
        }
        if !def.by_ecu.contains_key(&ecu_id) {
            return Err(format!("ECU id {ecu_id} is not in the logger definition (has: {})", def.ecu_ids.join(", ")));
        }
        // default set: ecu.params from the config, else the app's preset
        let (defaults, from_cfg) = if cfg.ecu.params.is_empty() {
            (def.preset(&ecu_id), false)
        } else {
            let (p, errs) = def.select(&ecu_id, &cfg.ecu.params);
            for e in errs {
                log("warn", &format!("Parameter {e}"));
            }
            (p, true)
        };
        // a choice made on the phone page wins over the config
        let phone = web::read_param_choice(&cfg.output.dir).and_then(|ids| {
            let (p, errs) = def.select(&ecu_id, &ids);
            for e in errs {
                log("warn", &format!("Parameter chosen on the page: {e}"));
            }
            (!p.is_empty()).then_some(p)
        });
        choice.source = if phone.is_some() { "phone" } else if from_cfg { "config" } else { "default" }.into();
        params = phone.unwrap_or_else(|| defaults.clone());
        if params.is_empty() {
            return Err("No parameters to log: check ecu.params".into());
        }
        choice.ecu_id = ecu_id.clone();
        choice.catalog = def.by_ecu[&ecu_id]
            .iter()
            .filter(|p| p.pollable)
            .map(|p| ParamInfo { id: p.id.clone(), name: p.name.clone(), units: p.conv.units.clone(), group: p.group.clone(), len: p.len })
            .collect();
        choice.selected = params.iter().map(|p| p.id.clone()).collect();
        choice.default = defaults.iter().map(|p| p.id.clone()).collect();
    }
    let plan = build_poll_plan(&params);
    if has_ecu {
        ms41_core::ds2::set_address(&plan.entries)?;
    }
    let mut cols: Vec<String> = params.iter().map(|p| p.column_name()).collect();
    let mut decimals: Vec<usize> = params.iter().map(|p| p.decimals()).collect();
    if !cfg.wideband.port.is_empty() {
        cols.push(WB_COLUMN.into());
        decimals.push(2);
    }
    Ok(Setup { cfg, ecu_id, params, plan, cols, decimals, choice })
}

fn start_cfg(s: &Setup) -> StartConfig {
    let opt = |p: &str| (!p.is_empty()).then(|| p.to_string());
    StartConfig {
        ecu_port: opt(&s.cfg.ecu.port),
        entries: s.plan.entries.clone(),
        wb_port: opt(&s.cfg.wideband.port),
        wb_baud: Some(s.cfg.wideband.baud),
        dtr: s.cfg.ecu.dtr,
        rts: s.cfg.ecu.rts,
    }
}

#[cfg(unix)]
fn disk_space(dir: &std::path::Path) -> Option<(u64, u64)> {
    // df -Pk: "Filesystem 1024-blocks Used Available Capacity Mounted"
    let out = std::process::Command::new("df").arg("-Pk").arg(dir).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let f: Vec<&str> = text.lines().nth(1)?.split_whitespace().collect();
    Some((f.get(3)?.parse::<u64>().ok()? / 1024, f.get(1)?.parse::<u64>().ok()? / 1024))
}
#[cfg(not(unix))]
fn disk_space(_dir: &std::path::Path) -> Option<(u64, u64)> {
    None
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "-h" || a == "--help") {
        println!("{}", include_str!("main.rs").lines().take_while(|l| l.starts_with("//!")).map(|l| l.trim_start_matches("//!").trim_start_matches(' ')).collect::<Vec<_>>().join("\n"));
        return;
    }
    if let Some(i) = args.iter().position(|a| a == "--ecus") {
        let ids = match args.get(i + 1) {
            Some(p) => read_def(p).map(|d| d.ecu_ids),
            None => Err("--ecus needs a logger definition XML".into()),
        };
        match ids {
            Ok(ids) if !ids.is_empty() => println!("{}", ids.join("\n")),
            Ok(_) => {
                eprintln!("No ECU ids in this definition");
                std::process::exit(2);
            }
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(2);
            }
        }
        return;
    }
    let demo = args.iter().any(|a| a == "--demo");
    let check = args.iter().any(|a| a == "--check");
    let path = args.iter().find(|a| !a.starts_with("--")).map(PathBuf::from).or_else(|| {
        [PathBuf::from("/etc/ms41-logger/ms41-logger.toml"), PathBuf::from("ms41-logger.toml")].into_iter().find(|p| p.exists())
    });
    let cfg = if demo {
        Ok(Config::demo())
    } else {
        match &path {
            Some(p) => Config::load(p),
            None => Err("No config file: pass one, or run with --demo".into()),
        }
    };
    let s = match cfg.and_then(setup) {
        Ok(s) => s,
        Err(e) => {
            log("error", &e);
            std::process::exit(2);
        }
    };
    log("info", &format!(
        "ms41-logger {} · ECU {} ({}) · wideband {} · {} parameters, {} bytes per poll · logs in {}",
        env!("CARGO_PKG_VERSION"),
        if s.cfg.ecu.port.is_empty() { "-" } else { &s.cfg.ecu.port },
        if s.ecu_id.is_empty() { "-" } else { &s.ecu_id },
        if s.cfg.wideband.port.is_empty() { "-" } else { &s.cfg.wideband.port },
        s.params.len(),
        s.plan.data_len,
        s.cfg.output.dir.display()
    ));
    if check {
        for c in &s.cols {
            println!("  {c}");
        }
        return;
    }
    if let Err(e) = std::fs::create_dir_all(&s.cfg.output.dir) {
        log("error", &format!("Cannot create {}: {e}", s.cfg.output.dir.display()));
        std::process::exit(2);
    }
    run(s);
}

fn run(s: Setup) {
    let (tx, rx) = channel::<Event>();
    {
        let tx = tx.clone();
        // SIGINT and SIGTERM (systemd stop, shutdown on ignition off)
        if let Err(e) = ctrlc::set_handler(move || {
            let _ = tx.send(Event::Quit);
        }) {
            log("warn", &format!("No signal handler: {e}"));
        }
    }

    let mut rec = Recorder::new(s.cfg.output.clone(), s.cfg.pulls.clone(), s.cols.clone(), s.decimals.clone());
    let ch = rec.channels().clone();
    let shared: Shared = Arc::new(Mutex::new(State {
        version: env!("CARGO_PKG_VERSION").into(),
        started: chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        ecu_port: s.cfg.ecu.port.clone(),
        wb_port: s.cfg.wideband.port.clone(),
        ecu_id: s.ecu_id.clone(),
        conn: "connecting".into(),
        wb: if s.cfg.wideband.port.is_empty() { "off".into() } else { "waiting".into() },
        cols: s.cols.clone(),
        decimals: s.decimals.clone(),
        keys: Keys { rpm: ch.rpm, tps: ch.tps, load: ch.load, wb: ch.wb, knock: ch.knock, vmaf: ch.vmaf },
        values: vec![None; s.cols.len()],
        out_dir: s.cfg.output.dir.display().to_string(),
        params: Arc::new(s.choice.clone()),
        ..State::default()
    }));
    if s.cfg.web.enabled {
        match web::serve(&s.cfg.web.bind, shared.clone(), s.cfg.output.dir.clone(), tx.clone()) {
            Ok(()) => log("info", &format!("Web page on http://{}", s.cfg.web.bind)),
            Err(e) => log("error", &e),
        }
    }

    let sink: Arc<dyn Sink> = Arc::new(ChanSink(Mutex::new(tx.clone())));
    let start = |shared: &Shared| -> Option<Session> {
        match Session::start(start_cfg(&s), sink.clone()) {
            Ok(sess) => Some(sess),
            Err(e) => {
                log("error", &e);
                shared.lock().unwrap().push_msg("error", e);
                None
            }
        }
    };
    let mut session = start(&shared);
    let has_ecu = !s.cfg.ecu.port.is_empty();
    let n_params = s.params.len();
    let mut rate_n = 0u32;
    let mut rate_t = Instant::now();
    let mut disk_t: Option<Instant> = None;
    let mut restart = false;

    let handle_rec = |ev: Vec<RecEvent>, shared: &Shared| {
        for e in ev {
            let (level, msg) = match e {
                RecEvent::DriveStarted(n) => ("ok", format!("Drive started: {n}")),
                RecEvent::DriveEnded { name, kept, secs } => {
                    ("info", if kept { format!("Drive saved: {name} ({secs:.0} s)") } else { format!("Drive {name} not kept ({secs:.0} s, no pull)") })
                }
                RecEvent::PullSaved(n) => {
                    shared.lock().unwrap().pulls_session += 1;
                    ("ok", format!("Pull saved: {n}"))
                }
                RecEvent::Error(m) => ("error", m),
            };
            log(level, &msg);
            shared.lock().unwrap().push_msg(level, msg);
        }
    };

    loop {
        let ev = match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(e) => Some(e),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => break,
        };
        match ev {
            // samples still queued from a session that was just paused would open a new drive
            Some(Event::Sample(_)) if session.is_none() => {}
            Some(Event::Sample(smp)) => {
                let mut vals: Vec<f64> = match &smp.data {
                    Some(d) => s.params.iter().zip(&s.plan.offsets).map(|(p, &o)| p.decode(d, o)).collect(),
                    None => vec![f64::NAN; n_params],
                };
                if !s.cfg.wideband.port.is_empty() {
                    vals.push(smp.wb.unwrap_or(f64::NAN));
                }
                // drives follow the ECU; without an ECU, the wideband alone
                if smp.data.is_some() || !has_ecu {
                    let now = chrono::Local::now();
                    let stamp = now.format("%Y-%m-%d_%H%M").to_string();
                    let clock = now.format("%H:%M:%S%.3f").to_string();
                    handle_rec(rec.push(smp.t / 1000.0, &vals, &stamp, &clock), &shared);
                    rate_n += 1;
                }
                let mut st = shared.lock().unwrap();
                st.values = vals.iter().map(|v| v.is_finite().then_some(*v)).collect();
                if smp.data.is_some() {
                    st.last_sample = Some(Instant::now());
                    st.conn = "connected".into();
                }
                // the wideband state follows the values (the simulator sends no "receiving" status)
                if !s.cfg.wideband.port.is_empty() {
                    if smp.wb.is_some() {
                        st.wb = "ok".into();
                    } else if st.wb == "ok" {
                        st.wb = "waiting".into();
                    }
                }
            }
            Some(Event::Status(level, msg)) => {
                let mut st = shared.lock().unwrap();
                if msg.starts_with("Wideband") {
                    st.wb = match level.as_str() {
                        "ok" => "ok",
                        "error" => "error",
                        _ => "waiting",
                    }
                    .into();
                } else if msg.starts_with("ECU") {
                    st.conn = match level.as_str() {
                        "ok" => "connected",
                        "warn" => st.conn.as_str(),
                        "error" if msg.contains("connection lost") => "connecting",
                        "error" => "error",
                        _ => "connecting",
                    }
                    .to_string();
                }
                // rate lines every 5 s are noise in the journal and on the page
                let routine = level == "ok" && msg.contains("samples/s");
                if !routine {
                    log(&level, &msg);
                    st.push_msg(&level, msg);
                }
            }
            Some(Event::Ident(id)) => {
                if !s.ecu_id.is_empty() && !id.contains(&s.ecu_id) {
                    let m = format!("ECU ident \"{id}\" does not contain {}: check ecu.ecu_id", s.ecu_id);
                    log("warn", &m);
                    shared.lock().unwrap().push_msg("warn", m);
                }
                shared.lock().unwrap().ident = id;
            }
            Some(Event::Cmd(Cmd::Pause)) => {
                if let Some(sess) = session.take() {
                    sess.stop();
                    handle_rec(rec.end_drive(), &shared);
                    let mut st = shared.lock().unwrap();
                    st.paused = true;
                    st.conn = "off".into();
                    if st.wb != "off" {
                        st.wb = "waiting".into();
                    }
                    st.push_msg("info", "Paused: K-line free for INPA / laptop".into());
                    log("info", "Paused");
                }
            }
            Some(Event::Cmd(Cmd::Resume)) => {
                if session.is_none() {
                    {
                        let mut st = shared.lock().unwrap();
                        st.paused = false;
                        st.conn = "connecting".into();
                        st.push_msg("info", "Resumed".into());
                    }
                    log("info", "Resumed");
                    session = start(&shared);
                }
            }
            Some(Event::Cmd(Cmd::Restart)) => {
                log("info", "New parameter choice saved: restarting");
                shared.lock().unwrap().push_msg("info", "New parameters: restarting…".into());
                restart = true;
                break;
            }
            Some(Event::Quit) => break,
            None => {}
        }
        handle_rec(rec.tick(Instant::now()), &shared);
        let mut st = shared.lock().unwrap();
        st.drive = rec.drive_info().map(|(secs, pulls, in_pull)| DriveState { name: rec.drive_name().unwrap_or("").into(), secs, pulls, in_pull });
        if rate_t.elapsed() >= Duration::from_secs(2) {
            st.rate = rate_n as f64 / rate_t.elapsed().as_secs_f64();
            rate_n = 0;
            rate_t = Instant::now();
        }
        if disk_t.is_none_or(|t| t.elapsed() > Duration::from_secs(30)) {
            disk_t = Some(Instant::now());
            drop(st);
            let d = disk_space(&s.cfg.output.dir);
            let mut st = shared.lock().unwrap();
            st.disk_free_mb = d.map(|d| d.0);
            st.disk_total_mb = d.map(|d| d.1);
        }
    }

    log("info", "Stopping");
    if let Some(sess) = session.take() {
        sess.stop();
    }
    handle_rec(rec.end_drive(), &shared);
    log("info", "Stopped cleanly");
    if restart {
        restart_self();
    }
}

/// Start this program again with the same arguments (new parameter set). Same PID under systemd;
/// if exec fails, exit and let systemd's Restart=always start it.
#[cfg(unix)]
fn restart_self() -> ! {
    use std::os::unix::process::CommandExt;
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("/usr/local/bin/ms41-logger"));
    let err = std::process::Command::new(exe).args(std::env::args_os().skip(1)).exec();
    log("error", &format!("Restart failed ({err}): exiting so systemd starts it again"));
    std::process::exit(1);
}
#[cfg(not(unix))]
fn restart_self() -> ! {
    log("info", "Start the logger again to use the new parameters");
    std::process::exit(0);
}
