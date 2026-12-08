//! Full-throttle pull detection while logging (streaming version of `detectPulls()` in
//! `src/lib/pulls.ts`, fixed-threshold mode). Fed one sample at a time; reports a pull
//! once the throttle has been below the threshold for longer than the gear-change gap.

use serde::Serialize;

#[derive(Debug, Clone, Copy, Serialize, serde::Deserialize)]
#[serde(default)]
pub struct PullOpts {
    /// throttle % that starts a pull (the MS41 reads ~75.7 % at full throttle)
    pub tps: f64,
    /// shortest pull that counts (s)
    pub min_dur: f64,
    /// throttle dips shorter than this (s) don't end the pull (gear change)
    pub gap: f64,
}

impl Default for PullOpts {
    fn default() -> Self {
        // same as DEFAULT_PULL in the app
        PullOpts { tps: 70.0, min_dur: 0.8, gap: 0.4 }
    }
}

/// Column indices the tracker reads from each row. Find them with [`ChannelMap::find`].
#[derive(Debug, Clone, Default)]
pub struct ChannelMap {
    pub tps: Option<usize>,
    pub rpm: Option<usize>,
    pub load: Option<usize>,
    pub wb: Option<usize>,
    pub knock: Option<usize>,
    pub vmaf: Option<usize>,
}

fn is_word(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'_'
}

/// Case-insensitive `pat` in `hay`; `wb_start`/`wb_end` require a regex `\b` there.
fn has(hay: &str, pat: &str, wb_start: bool, wb_end: bool) -> bool {
    let h = hay.to_ascii_lowercase();
    let p = pat.to_ascii_lowercase();
    let hb = h.as_bytes();
    let mut from = 0;
    while let Some(i) = h[from..].find(&p) {
        let s = from + i;
        let e = s + p.len();
        let ok_s = !wb_start || s == 0 || is_word(hb[s - 1]) != is_word(hb[s]);
        let ok_e = !wb_end || e == hb.len() || is_word(hb[e - 1]) != is_word(hb[e]);
        if ok_s && ok_e {
            return true;
        }
        from = s + 1;
    }
    false
}

impl ChannelMap {
    /// Same column patterns as `COL` in `src/lib/log.ts` (first pattern that matches any column wins).
    pub fn find(cols: &[String]) -> ChannelMap {
        let pick = |pats: &[(&str, bool, bool)]| -> Option<usize> {
            pats.iter().find_map(|(p, s, e)| cols.iter().position(|c| has(c, p, *s, *e)))
        };
        ChannelMap {
            rpm: pick(&[("rpm", true, true), ("engine speed", false, false)]),
            load: pick(&[("load.x", false, false), ("..load", false, true), ("load", true, true)]),
            knock: pick(&[("..knock", false, true), ("knock retard - global", false, false), ("knock", false, false)]),
            wb: pick(&[("wideband", false, false), ("uego", false, false)]),
            tps: pick(&[("tps", true, true), ("throttle", false, false)]),
            vmaf: pick(&[("v_maf", false, false)]),
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Pull {
    /// 1-based number in the drive
    pub n: u32,
    /// start / end (s, session time)
    pub t0: f64,
    pub t1: f64,
    pub rpm_start: Option<f64>,
    pub rpm_max: Option<f64>,
    pub load_max: Option<f64>,
    pub afr_min: Option<f64>,
    pub afr_max: Option<f64>,
    /// worst (most negative) knock retard, 0 = none
    pub knock_min: f64,
    pub knock_events: u32,
    pub vmaf_max: Option<f64>,
}

impl Pull {
    /// "#2 · 2450→6400 rpm · 4.1 s", like `pullLabel()` in the app.
    pub fn label(&self) -> String {
        let r = match (self.rpm_start, self.rpm_max) {
            (Some(a), Some(b)) => format!(" · {}→{} rpm", (a / 50.0).round() * 50.0, (b / 50.0).round() * 50.0),
            _ => String::new(),
        };
        format!("#{}{r} · {:.1} s", self.n, self.t1 - self.t0)
    }
}

fn max_opt(a: Option<f64>, v: f64) -> Option<f64> {
    if !v.is_finite() {
        return a;
    }
    Some(a.map_or(v, |a| a.max(v)))
}
fn min_opt(a: Option<f64>, v: f64) -> Option<f64> {
    if !v.is_finite() {
        return a;
    }
    Some(a.map_or(v, |a| a.min(v)))
}

/// A plausible wideband reading (99.9 during fuel cut, free air etc. are ignored).
fn afr_ok(v: f64) -> bool {
    (9.0..=18.0).contains(&v)
}

#[derive(Debug, Clone)]
struct Active {
    p: Pull,
    /// time of the last sample at/above the threshold
    t_on: f64,
    prev_knock: bool,
    /// samples below the threshold since `t_on` (counted into the pull if it resumes)
    dip: Vec<(f64, Vec<f64>)>,
}

#[derive(Debug, Clone)]
pub struct PullTracker {
    pub opts: PullOpts,
    pub ch: ChannelMap,
    active: Option<Active>,
    count: u32,
}

impl PullTracker {
    pub fn new(opts: PullOpts, ch: ChannelMap) -> Self {
        PullTracker { opts, ch, active: None, count: 0 }
    }

    /// Pulls found so far.
    pub fn count(&self) -> u32 {
        self.count
    }

    /// Start of the pull currently in progress (s), if any.
    pub fn in_pull(&self) -> Option<f64> {
        self.active.as_ref().map(|a| a.p.t0)
    }

    fn add(&self, a: &mut Active, row: &[f64]) {
        let g = |i: Option<usize>| i.and_then(|i| row.get(i).copied()).unwrap_or(f64::NAN);
        a.p.rpm_max = max_opt(a.p.rpm_max, g(self.ch.rpm));
        a.p.load_max = max_opt(a.p.load_max, g(self.ch.load));
        a.p.vmaf_max = max_opt(a.p.vmaf_max, g(self.ch.vmaf));
        let w = g(self.ch.wb);
        if afr_ok(w) {
            a.p.afr_min = min_opt(a.p.afr_min, w);
            a.p.afr_max = max_opt(a.p.afr_max, w);
        }
        if self.ch.knock.is_some() {
            let k = g(self.ch.knock);
            let on = k < 0.0;
            if on && !a.prev_knock {
                a.p.knock_events += 1;
            }
            a.prev_knock = on;
            if k < a.p.knock_min {
                a.p.knock_min = k;
            }
        }
    }

    /// Feed one decoded row (`t` in s). Returns a finished pull when one ends.
    pub fn push(&mut self, t: f64, row: &[f64]) -> Option<Pull> {
        let tps = self.ch.tps.and_then(|i| row.get(i).copied()).unwrap_or(f64::NAN);
        let on = tps >= self.opts.tps;
        let mut done = None;
        if let Some(mut a) = self.active.take() {
            if on {
                for (_, r) in std::mem::take(&mut a.dip) {
                    self.add(&mut a, &r);
                }
                self.add(&mut a, row);
                a.t_on = t;
                self.active = Some(a);
            } else if t - a.t_on > self.opts.gap {
                done = self.finish(a);
            } else {
                a.dip.push((t, row.to_vec()));
                self.active = Some(a);
            }
        } else if on {
            let rpm0 = self.ch.rpm.and_then(|i| row.get(i).copied()).filter(|v| v.is_finite());
            let p = Pull {
                n: 0, t0: t, t1: t, rpm_start: rpm0, rpm_max: None, load_max: None, afr_min: None, afr_max: None,
                knock_min: 0.0, knock_events: 0, vmaf_max: None,
            };
            let mut a = Active { p, t_on: t, prev_knock: false, dip: vec![] };
            self.add(&mut a, row);
            self.active = Some(a);
        }
        done
    }

    /// End of drive: report a pull that is still open.
    pub fn flush(&mut self) -> Option<Pull> {
        self.active.take().and_then(|a| self.finish(a))
    }

    fn finish(&mut self, mut a: Active) -> Option<Pull> {
        a.p.t1 = a.t_on;
        if a.p.t1 - a.p.t0 < self.opts.min_dur {
            return None;
        }
        self.count += 1;
        a.p.n = self.count;
        Some(a.p)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mock::{sim_afr, sim_state, SIM_CYCLE};

    #[test]
    fn channel_map_like_the_app() {
        let cols: Vec<String> = ["..RPM (RPM)", "..Load (mg/stroke)", "..Load.x (mg/stroke)", "..TPS (%)", "..Knock (°)", ".V_MAF (V)", crate::csvlog::WB_COLUMN]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let m = ChannelMap::find(&cols);
        assert_eq!(m.rpm, Some(0));
        assert_eq!(m.load, Some(2), "load.x preferred");
        assert_eq!(m.tps, Some(3));
        assert_eq!(m.knock, Some(4));
        assert_eq!(m.vmaf, Some(5));
        assert_eq!(m.wb, Some(6));
        assert!(!has("Throttle RPMs", "rpm", true, true));
        assert!(has("x (RPM)", "rpm", true, true));
    }

    /// The simulator's 75 s drive has three pulls, two of them with knock.
    #[test]
    fn finds_the_simulated_pulls() {
        let ch = ChannelMap { tps: Some(0), rpm: Some(1), load: Some(2), knock: Some(3), wb: Some(4), vmaf: None };
        let mut tr = PullTracker::new(PullOpts::default(), ch);
        let mut pulls = vec![];
        let mut t = 0.0;
        while t < SIM_CYCLE {
            let (rpm, load, tps, knock) = sim_state(t);
            if let Some(p) = tr.push(t, &[tps, rpm, load, knock, sim_afr(t)]) {
                pulls.push(p);
            }
            t += 1.0 / 15.0;
        }
        pulls.extend(tr.flush());
        assert_eq!(pulls.len(), 3);
        assert_eq!(pulls.iter().map(|p| p.n).collect::<Vec<_>>(), vec![1, 2, 3]);
        assert!((pulls[0].t0 - 5.0).abs() < 0.1 && (pulls[0].t1 - 9.5).abs() < 0.1);
        assert!(pulls[0].rpm_max.unwrap() > 6400.0);
        assert_eq!(pulls[0].knock_events, 0);
        assert!(pulls[1].knock_min < 0.0);
        assert_eq!(pulls[2].knock_events, 2);
        assert!(pulls[2].afr_min.unwrap() < 12.0);
        assert!(pulls[0].label().starts_with("#1 · 3200→"));
    }

    #[test]
    fn gear_change_gap_and_min_duration() {
        let ch = ChannelMap { tps: Some(0), ..Default::default() };
        let mut tr = PullTracker::new(PullOpts::default(), ch);
        let mut out = vec![];
        // 2 s on, 0.3 s dip (shift), 2 s on, then off; then a 0.5 s blip that is too short
        let tps = |t: f64| if (0.0..2.0).contains(&t) || (2.3..4.3).contains(&t) || (6.0..6.5).contains(&t) { 76.0 } else { 0.0 };
        let mut t = 0.0;
        while t < 9.0 {
            out.extend(tr.push(t, &[tps(t)]));
            t += 0.05;
        }
        assert_eq!(out.len(), 1);
        assert!(out[0].t1 > 4.2 && out[0].t0 < 0.01);
        assert_eq!(tr.count(), 1);
    }
}
