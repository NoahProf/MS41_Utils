// Pull detection: split a log into full-throttle pulls and summarise each one.
import { findCol, type Log } from "./log.ts";

export interface PullOpts {
  /** "auto": a share of the log's highest throttle (many cars read ~76 % at WOT) · "fixed": `tps` % */
  mode: "auto" | "fixed";
  /** fixed mode: throttle % that starts a pull */
  tps: number;
  /** auto mode: share of the log's max throttle, % */
  share: number;
  /** shortest pull that counts (s) */
  minDur: number;
  /** throttle dips shorter than this (s) don't end the pull (gear change) */
  gap: number;
}
export const DEFAULT_PULL: PullOpts = { mode: "auto", tps: 70, share: 92, minDur: 0.8, gap: 0.4 };
/** auto never goes below this, so a log without any full-throttle run has no pulls */
const AUTO_MIN = 60;

/** Throttle % that counts as a pull in this log, and the log's max throttle. */
export function pullThreshold(log: Log, o: PullOpts = DEFAULT_PULL): { tps: number; max: number } {
  const tc = findCol(log, "tps");
  let max = -Infinity;
  if (tc >= 0) for (const v of log.cols[tc].data) if (v > max) max = v;
  if (o.mode === "fixed" || !isFinite(max)) return { tps: o.tps, max };
  return { tps: Math.max(AUTO_MIN, Math.floor(max * (o.share / 100) * 10) / 10), max };
}

export interface Pull {
  /** 1-based number in the log */
  n: number;
  i0: number;
  i1: number;
  t0: number;
  t1: number;
  rpmStart: number;
  rpmMax: number;
  loadMax: number;
  afrMin: number;
  afrMax: number;
  /** worst (most negative) knock retard, 0 = none */
  knockMin: number;
  knockEvents: number;
  vmafMax: number;
  /** sample index of each peak, for "click to jump" */
  at: { knock: number; afrMin: number; afrMax: number; load: number; vmaf: number; rpm: number };
}

/** A plausible wideband reading (99.9 during fuel cut, free air etc. are ignored). */
const afrOk = (v: number) => v >= 9 && v <= 18;

export function detectPulls(log: Log, o: PullOpts = DEFAULT_PULL): Pull[] {
  const tc = findCol(log, "tps");
  const n = log.t.length;
  if (tc < 0 || n < 2) return [];
  const tps = log.cols[tc].data;
  const thr = pullThreshold(log, { ...DEFAULT_PULL, ...o }).tps;
  // 1. raw runs above the threshold
  const runs: [number, number][] = [];
  let s = -1;
  for (let i = 0; i <= n; i++) {
    const on = i < n && tps[i] >= thr;
    if (on && s < 0) s = i;
    if (!on && s >= 0) { runs.push([s, i - 1]); s = -1; }
  }
  // 2. merge runs split by a short dip (shift)
  const merged: [number, number][] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && log.t[r[0]] - log.t[last[1]] <= o.gap) last[1] = r[1];
    else merged.push([r[0], r[1]]);
  }
  // 3. keep long enough ones and summarise
  const col = (k: Parameters<typeof findCol>[1]) => { const i = findCol(log, k); return i >= 0 ? log.cols[i].data : null; };
  const rpm = col("rpm"), load = col("load"), wb = col("wb"), kn = col("knock"), vm = col("vmaf");
  const out: Pull[] = [];
  for (const [i0, i1] of merged) {
    if (log.t[i1] - log.t[i0] < o.minDur) continue;
    const p: Pull = {
      n: out.length + 1, i0, i1, t0: log.t[i0], t1: log.t[i1],
      rpmStart: rpm ? rpm[i0] : NaN, rpmMax: NaN, loadMax: NaN, afrMin: NaN, afrMax: NaN, knockMin: 0, knockEvents: 0, vmafMax: NaN,
      at: { knock: -1, afrMin: -1, afrMax: -1, load: -1, vmaf: -1, rpm: -1 },
    };
    let prevK = false;
    for (let i = i0; i <= i1; i++) {
      if (rpm && isFinite(rpm[i]) && !(rpm[i] <= p.rpmMax)) { p.rpmMax = rpm[i]; p.at.rpm = i; }
      if (load && isFinite(load[i]) && !(load[i] <= p.loadMax)) { p.loadMax = load[i]; p.at.load = i; }
      if (vm && isFinite(vm[i]) && !(vm[i] <= p.vmafMax)) { p.vmafMax = vm[i]; p.at.vmaf = i; }
      if (wb && afrOk(wb[i])) {
        if (!(wb[i] >= p.afrMin)) { p.afrMin = wb[i]; p.at.afrMin = i; }
        if (!(wb[i] <= p.afrMax)) { p.afrMax = wb[i]; p.at.afrMax = i; }
      }
      if (kn) {
        const k = kn[i] < 0;
        if (k && !prevK) p.knockEvents++;
        prevK = k;
        if (kn[i] < p.knockMin) { p.knockMin = kn[i]; p.at.knock = i; }
      }
    }
    out.push(p);
  }
  return out;
}

/** Pull number (1-based) per sample, 0 outside pulls: the [Pull] channel in filter formulas. */
export function pullChannel(log: Log, o: PullOpts = DEFAULT_PULL): number[] {
  const out = new Array<number>(log.t.length).fill(0);
  for (const p of detectPulls(log, o)) for (let i = p.i0; i <= p.i1; i++) out[i] = p.n;
  return out;
}

/** Short label: "#2 · 2450→6400 rpm · 4.1 s" */
export function pullLabel(p: Pull): string {
  const r = isFinite(p.rpmStart) && isFinite(p.rpmMax) ? ` · ${Math.round(p.rpmStart / 50) * 50}→${Math.round(p.rpmMax / 50) * 50} rpm` : "";
  return `#${p.n}${r} · ${(p.t1 - p.t0).toFixed(1)} s`;
}
