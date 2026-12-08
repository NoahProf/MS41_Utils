//! Turns decoded samples into files: one CSV per drive, one per pull (with a few seconds
//! before and after), and a line per pull in `pulls.jsonl` for the web page and the app.

use crate::config::{OutputCfg, PullsCfg};
use ms41_core::csvlog::{self, CsvFile};
use ms41_core::pulls::{ChannelMap, Pull, PullTracker};
use serde::Serialize;
use std::collections::VecDeque;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// How many seconds of rows are kept in memory for pull files (longest pull that is saved whole).
const RING_S: f64 = 180.0;
pub const PULL_INDEX: &str = "pulls.jsonl";
/// Second CSV column: local wall-clock time of each row ("21:42:26.350"). The app skips it.
pub const CLOCK_COLUMN: &str = "Clock (local)";

/// `Time (msec),Clock (local),<cols>` header line.
fn header_with_clock(cols: &[String]) -> String {
    let mut c = Vec::with_capacity(cols.len() + 1);
    c.push(CLOCK_COLUMN.to_string());
    c.extend(cols.iter().cloned());
    csvlog::header(&c)
}

/// A RomRaider row with the clock inserted after the time field.
fn row_with_clock(t: f64, clock: &str, vals: &[f64], decimals: &[usize]) -> String {
    let r = csvlog::row(t, vals, decimals);
    let at = r.find([',', '\r']).unwrap_or(r.len());
    format!("{},{clock}{}", &r[..at], &r[at..])
}

#[derive(Debug, Clone, Serialize)]
pub struct PullRec {
    pub drive: String,
    pub file: String,
    pub label: String,
    #[serde(flatten)]
    pub pull: Pull,
}

#[derive(Debug, Clone, PartialEq)]
pub enum RecEvent {
    DriveStarted(String),
    DriveEnded { name: String, kept: bool, secs: f64 },
    PullSaved(String),
    Error(String),
}

struct Drive {
    stem: String,
    file_name: String,
    /// session time of the first sample (s)
    t0: f64,
    last_t: f64,
    last_wall: Instant,
    csv: Option<CsvFile>,
    tracker: PullTracker,
    /// (drive time, csv line) for pull files
    ring: VecDeque<(f64, String)>,
    pending: Vec<Pull>,
    pulls: u32,
}

pub struct Recorder {
    out: OutputCfg,
    pcfg: PullsCfg,
    pub cols: Vec<String>,
    decimals: Vec<usize>,
    ch: ChannelMap,
    drive: Option<Drive>,
}

impl Recorder {
    pub fn new(out: OutputCfg, pcfg: PullsCfg, cols: Vec<String>, decimals: Vec<usize>) -> Recorder {
        let ch = ChannelMap::find(&cols);
        Recorder { out, pcfg, cols, decimals, ch, drive: None }
    }

    pub fn channels(&self) -> &ChannelMap {
        &self.ch
    }
    pub fn drive_name(&self) -> Option<&str> {
        self.drive.as_ref().map(|d| d.file_name.as_str())
    }
    /// (drive seconds, pulls saved, start of the pull in progress in drive seconds)
    pub fn drive_info(&self) -> Option<(f64, u32, Option<f64>)> {
        self.drive.as_ref().map(|d| (d.last_t - d.t0, d.pulls, d.tracker.in_pull().map(|t| t - d.t0)))
    }

    /// Feed one decoded sample. `t` is session time (s), `stamp` the wall-clock name prefix
    /// for a new drive (`2026-11-20_1734`), `clock` the local time of the sample (`21:42:26.350`).
    pub fn push(&mut self, t: f64, vals: &[f64], stamp: &str, clock: &str) -> Vec<RecEvent> {
        let mut ev = vec![];
        if self.drive.as_ref().is_some_and(|d| t < d.last_t) {
            ev.extend(self.end_drive()); // new session: time restarted
        }
        if self.drive.is_none() {
            ev.extend(self.start_drive(t, stamp));
        }
        let pcfg = self.pcfg.clone();
        let d = self.drive.as_mut().unwrap();
        d.last_t = t;
        d.last_wall = Instant::now();
        let tr = t - d.t0;
        let line = row_with_clock(tr, clock, vals, &self.decimals);
        if let Some(csv) = d.csv.as_mut() {
            if let Err(e) = csv.write_row(&line) {
                ev.push(RecEvent::Error(format!("Writing {}: {e}", d.file_name)));
                d.csv = None;
            }
        }
        if pcfg.enabled {
            d.ring.push_back((tr, line));
            let keep = RING_S + pcfg.pre_s + pcfg.post_s;
            while d.ring.front().is_some_and(|(rt, _)| tr - rt > keep) {
                d.ring.pop_front();
            }
            if let Some(p) = d.tracker.push(tr, vals) {
                d.pending.push(p);
            }
            let ready: Vec<Pull> = d.pending.iter().filter(|p| tr >= p.t1 + pcfg.post_s).cloned().collect();
            d.pending.retain(|p| tr < p.t1 + pcfg.post_s);
            for p in ready {
                ev.push(self.save_pull(p));
            }
        }
        ev
    }

    /// Call regularly: ends the drive when the ECU has been silent for `drive_end_s`.
    pub fn tick(&mut self, now: Instant) -> Vec<RecEvent> {
        match &self.drive {
            Some(d) if now.duration_since(d.last_wall) > Duration::from_secs_f64(self.out.drive_end_s) => self.end_drive(),
            _ => vec![],
        }
    }

    fn start_drive(&mut self, t: f64, stamp: &str) -> Vec<RecEvent> {
        let mut ev = vec![];
        if let Err(e) = std::fs::create_dir_all(&self.out.dir) {
            ev.push(RecEvent::Error(format!("Cannot create {}: {e}", self.out.dir.display())));
        }
        // unique stem: a second drive in the same minute gets "-2"
        let mut stem = stamp.to_string();
        let mut k = 2;
        while self.out.dir.join(format!("{stem}_drive.csv")).exists() || self.out.dir.join(format!("{stem}_pull01.csv")).exists() {
            stem = format!("{stamp}-{k}");
            k += 1;
        }
        let file_name = format!("{stem}_drive.csv");
        let csv = if self.out.save_drives {
            let cols: Vec<String> = std::iter::once(CLOCK_COLUMN.to_string()).chain(self.cols.iter().cloned()).collect();
            match CsvFile::create(&self.out.dir.join(&file_name), &cols, Duration::from_secs_f64(self.out.sync_every_s)) {
                Ok(f) => Some(f),
                Err(e) => {
                    ev.push(RecEvent::Error(format!("Cannot create {file_name}: {e}")));
                    None
                }
            }
        } else {
            None
        };
        self.drive = Some(Drive {
            stem,
            file_name: file_name.clone(),
            t0: t,
            last_t: t,
            last_wall: Instant::now(),
            csv,
            tracker: PullTracker::new(self.pcfg.opts(), self.ch.clone()),
            ring: VecDeque::new(),
            pending: vec![],
            pulls: 0,
        });
        ev.push(RecEvent::DriveStarted(file_name));
        ev
    }

    fn save_pull(&mut self, p: Pull) -> RecEvent {
        let d = self.drive.as_mut().unwrap();
        d.pulls += 1;
        let file = format!("{}_pull{:02}.csv", d.stem, p.n);
        let (a, b) = (p.t0 - self.pcfg.pre_s, p.t1 + self.pcfg.post_s);
        let mut text = header_with_clock(&self.cols);
        for (_, line) in d.ring.iter().filter(|(t, _)| *t >= a - 1e-9 && *t <= b + 1e-9) {
            text.push_str(line);
        }
        let path = self.out.dir.join(&file);
        if let Err(e) = write_synced(&path, text.as_bytes()) {
            return RecEvent::Error(format!("Cannot write {file}: {e}"));
        }
        let rec = PullRec { drive: d.file_name.clone(), file: file.clone(), label: p.label(), pull: p };
        let idx = self.out.dir.join(PULL_INDEX);
        let res = std::fs::OpenOptions::new().create(true).append(true).open(&idx).and_then(|mut f| {
            writeln!(f, "{}", serde_json::to_string(&rec).unwrap())?;
            f.sync_data()
        });
        if let Err(e) = res {
            return RecEvent::Error(format!("Cannot update {PULL_INDEX}: {e}"));
        }
        RecEvent::PullSaved(file)
    }

    /// Close the current drive (ECU silent, pause, shutdown). Saves an open pull with what is there.
    pub fn end_drive(&mut self) -> Vec<RecEvent> {
        let mut ev = vec![];
        let Some(d) = self.drive.as_mut() else { return ev };
        let mut rest: Vec<Pull> = std::mem::take(&mut d.pending);
        if self.pcfg.enabled {
            rest.extend(d.tracker.flush());
        }
        for p in rest {
            ev.push(self.save_pull(p));
        }
        let d = self.drive.take().unwrap();
        let secs = d.last_t - d.t0;
        let mut kept = d.csv.is_some();
        if let Some(csv) = d.csv {
            let path = csv.path().to_path_buf();
            if let Err(e) = csv.finish() {
                ev.push(RecEvent::Error(format!("Closing {}: {e}", d.file_name)));
            }
            if secs < self.out.min_drive_s && d.pulls == 0 {
                let _ = std::fs::remove_file(&path);
                kept = false;
            }
        }
        ev.push(RecEvent::DriveEnded { name: d.file_name, kept, secs });
        if self.out.max_total_mb > 0 {
            match enforce_quota(&self.out.dir, self.out.max_total_mb * 1024 * 1024) {
                Ok(n) if n > 0 => ev.push(RecEvent::Error(format!("Disk limit: deleted {n} oldest log(s)"))),
                Err(e) => ev.push(RecEvent::Error(format!("Disk limit: {e}"))),
                _ => {}
            }
        }
        ev
    }
}

fn write_synced(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let mut f = std::fs::File::create(path)?;
    f.write_all(data)?;
    f.sync_data()
}

/// CSV logs in `dir`, oldest first: (path, bytes, modified).
pub fn list_logs(dir: &Path) -> Vec<(PathBuf, u64, std::time::SystemTime)> {
    let mut v: Vec<_> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x.eq_ignore_ascii_case("csv")))
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            Some((e.path(), m.len(), m.modified().ok()?))
        })
        .collect();
    v.sort_by_key(|(p, _, t)| (*t, p.clone()));
    v
}

/// Delete the oldest logs until all together fit in `max_bytes`. Returns how many were deleted.
pub fn enforce_quota(dir: &Path, max_bytes: u64) -> std::io::Result<usize> {
    let logs = list_logs(dir);
    let mut total: u64 = logs.iter().map(|(_, n, _)| n).sum();
    let mut deleted = 0;
    for (p, n, _) in logs {
        if total <= max_bytes {
            break;
        }
        std::fs::remove_file(&p)?;
        total -= n;
        deleted += 1;
    }
    Ok(deleted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ms41_core::mock::{sim_afr, sim_state, SIM_CYCLE};

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ms41-rec-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    fn rec(dir: &Path) -> Recorder {
        let out = OutputCfg { dir: dir.to_path_buf(), sync_every_s: 0.5, ..OutputCfg::default() };
        let cols = vec!["..TPS (%)".into(), "..RPM (RPM)".into(), "..Load.x (mg/stroke)".into(), "..Knock (°)".into(), csvlog::WB_COLUMN.into()];
        Recorder::new(out, PullsCfg::default(), cols, vec![1, 0, 1, 2, 2])
    }

    /// One simulated 75 s drive: a drive file plus three pull files and three index lines.
    #[test]
    fn simulated_drive() {
        let dir = tmp("drive");
        let mut r = rec(&dir);
        let mut ev = vec![];
        let mut t = 100.0; // session time does not start at 0
        while t < 100.0 + SIM_CYCLE {
            let s = t - 100.0;
            let (rpm, load, tps, knock) = sim_state(s);
            ev.extend(r.push(t, &[tps, rpm, load, knock, sim_afr(s)], "2026-11-20_1734", "17:34:00.000"));
            t += 1.0 / 15.0;
        }
        assert!(r.drive_info().unwrap().0 > 74.0);
        ev.extend(r.end_drive());
        assert_eq!(ev[0], RecEvent::DriveStarted("2026-11-20_1734_drive.csv".into()));
        let pulls: Vec<_> = ev.iter().filter(|e| matches!(e, RecEvent::PullSaved(_))).collect();
        assert_eq!(pulls.len(), 3, "{ev:?}");
        assert!(matches!(ev.last().unwrap(), RecEvent::DriveEnded { kept: true, .. }));

        let drive = std::fs::read_to_string(dir.join("2026-11-20_1734_drive.csv")).unwrap();
        assert!(drive.starts_with("Time (msec),Clock (local),..TPS (%),..RPM (RPM)"));
        assert!(drive.lines().nth(1).unwrap().starts_with("0,17:34:00.000,0.0,"), "drive time starts at 0, then the clock");
        assert!(drive.lines().count() > 1000);
        let p1 = std::fs::read_to_string(dir.join("2026-11-20_1734_pull01.csv")).unwrap();
        assert!(p1.starts_with("Time (msec),Clock (local),..TPS (%)"), "pull files carry the clock too");
        let first_t: f64 = p1.lines().nth(1).unwrap().split(',').next().unwrap().parse().unwrap();
        let last_t: f64 = p1.lines().last().unwrap().split(',').next().unwrap().parse().unwrap();
        assert!((first_t - 3000.0).abs() < 100.0, "2 s before the pull at 5 s: {first_t}");
        assert!((last_t - 11500.0).abs() < 100.0, "2 s after the pull end at 9.5 s: {last_t}");
        let idx = std::fs::read_to_string(dir.join(PULL_INDEX)).unwrap();
        assert_eq!(idx.lines().count(), 3);
        assert!(idx.contains("\"drive\":\"2026-11-20_1734_drive.csv\""));
        assert!(idx.contains("\"knock_events\":2"));

        // a second drive in the same minute gets its own name
        let ev2 = r.push(5.0, &[0.0, 900.0, 100.0, 0.0, 14.7], "2026-11-20_1734", "17:34:00.000");
        assert!(ev2.contains(&RecEvent::DriveStarted("2026-11-20_1734-2_drive.csv".into())));
        // too short, no pull: deleted
        let end = r.end_drive();
        assert!(matches!(end.last().unwrap(), RecEvent::DriveEnded { kept: false, .. }));
        assert!(!dir.join("2026-11-20_1734-2_drive.csv").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn silence_ends_the_drive_and_time_reset_starts_a_new_one() {
        let dir = tmp("silence");
        let mut r = rec(&dir);
        r.push(1.0, &[0.0; 5], "a", "12:00:00.000");
        assert!(r.tick(Instant::now()).is_empty());
        let ev = r.tick(Instant::now() + Duration::from_secs(16));
        assert!(matches!(ev.last().unwrap(), RecEvent::DriveEnded { .. }));
        assert!(r.drive_name().is_none());
        r.push(50.0, &[0.0; 5], "b", "12:00:00.000");
        let ev = r.push(1.0, &[0.0; 5], "c", "12:00:00.000");
        assert!(matches!(ev[0], RecEvent::DriveEnded { .. }));
        assert_eq!(r.drive_name(), Some("c_drive.csv"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn clock_goes_after_the_time() {
        assert_eq!(row_with_clock(1.5, "21:42:26.350", &[2.0, f64::NAN], &[1, 2]), "1500,21:42:26.350,2.0,\r\n");
        assert_eq!(row_with_clock(0.0, "00:00:00.000", &[], &[]), "0,00:00:00.000\r\n");
        assert_eq!(header_with_clock(&["A".into()]), "Time (msec),Clock (local),A\r\n");
    }

    #[test]
    fn quota_deletes_oldest() {
        let dir = tmp("quota");
        std::fs::create_dir_all(&dir).unwrap();
        for (i, n) in ["a.csv", "b.csv", "c.csv"].iter().enumerate() {
            std::fs::write(dir.join(n), vec![b'x'; 100]).unwrap();
            let t = std::time::SystemTime::now() - Duration::from_secs(100 - i as u64 * 10);
            std::fs::File::options().write(true).open(dir.join(n)).unwrap().set_modified(t).unwrap();
        }
        std::fs::write(dir.join("keep.txt"), vec![b'x'; 1000]).unwrap();
        assert_eq!(enforce_quota(&dir, 250).unwrap(), 1);
        assert!(!dir.join("a.csv").exists() && dir.join("b.csv").exists() && dir.join("keep.txt").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
