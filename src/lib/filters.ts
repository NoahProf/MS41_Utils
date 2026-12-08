// Data filters (like MegaLogViewer's): each one is a formula; samples where it is
// true are cut out of every Analyze view, the map overlay and the tuning tables.
import { compile } from "./expr.ts";
import { resolveCol, type Log } from "./log.ts";
import { DEFAULT_PULL, pullChannel, type PullOpts } from "./pulls.ts";
import { loopChannel, type LoopModel } from "./loop.ts";

export interface DataFilter {
  id: string;
  name: string;
  /** formula; samples where it is true are cut out */
  expr: string;
  on: boolean;
  desc?: string;
}

export const DEFAULT_FILTERS: DataFilter[] = [
  { id: "afr-range", name: "AFR out of range", expr: "[AFR wideband] < 9 or [AFR wideband] > 18", on: true, desc: "wideband not reading: warm-up, free air, 99.9 during fuel cut" },
  { id: "decel", name: "Decel / fuel cut", expr: "[Throttle] < 2 and [RPM] > 1300", on: true, desc: "closed throttle above idle" },
  { id: "off-throttle", name: "Off throttle", expr: "[Throttle] < 5", on: false, desc: "idle and coasting" },
  { id: "transient", name: "Throttle transient", expr: "abs(delta([Throttle])) > 5", on: true, desc: "fast throttle changes (acceleration enrichment)" },
  { id: "cold", name: "Cold engine", expr: "[Coolant temp] < 70", on: true, desc: "warm-up enrichment active" },
  { id: "idle", name: "Idle", expr: "[RPM] < 1100 and [Throttle] < 2", on: false },
  { id: "outside-pulls", name: "Outside full-throttle pulls", expr: "[Pull] == 0", on: false, desc: "keep only the pulls (see ⚑ Pulls)" },
  { id: "open-loop", name: "Open loop (from BIN)", expr: "[Loop] == 0", on: false, desc: "keep closed loop only: cuts out load above the BIN's open-loop detection, cold engine, low RPM and fuel cut" },
  { id: "closed-loop", name: "Closed loop (from BIN)", expr: "[Loop] == 1", on: false, desc: "keep open loop only (enrichment / boost): cuts out what the BIN runs in closed loop" },
];
/** Filters added after the first release: shown once to users whose saved list doesn't have them. */
export const FILTERS_VERSION = 2;
export const NEW_FILTERS: Record<number, string[]> = { 2: ["open-loop", "closed-loop"] };
/** Saved filters → current version: add the new built-ins (off) once. */
export function upgradeFilters(saved: DataFilter[], ver: number): DataFilter[] {
  let out = saved;
  for (let v = ver + 1; v <= FILTERS_VERSION; v++)
    for (const id of NEW_FILTERS[v] ?? []) if (!out.some((f) => f.id === id)) out = [...out, DEFAULT_FILTERS.find((f) => f.id === id)!];
  return out;
}

export interface FilterResult {
  /** 1 = sample cut out */
  mask: Uint8Array;
  excluded: number;
  /** samples each filter matches, or a reason it does not run */
  per: Record<string, { n: number } | { skip: string }>;
}

/**
 * Channel getter for formulas: column refs plus `time` (s since log start), [Pull] (pull number, 0 = none)
 * and [Loop] (1 = closed loop, 0 = open loop, from the BIN's thresholds; only with a BIN open).
 */
export function logGetter(log: Log, pulls: PullOpts = DEFAULT_PULL, loop: LoopModel | null = null): (ref: string) => number[] | null {
  let tt: number[] | null = null;
  let pc: number[] | null = null;
  let lc: number[] | null = null;
  return (ref) => {
    if (ref === "Time") return (tt ??= log.t.map((v) => v - (log.t[0] ?? 0)));
    if (/^pull$/i.test(ref) && resolveCol(log, ref) < 0) return (pc ??= pullChannel(log, pulls));
    if (/^loop$/i.test(ref) && resolveCol(log, ref) < 0) return loop ? (lc ??= loopChannel(log, loop)) : null;
    const i = resolveCol(log, ref);
    return i >= 0 ? log.cols[i].data : null;
  };
}

export function computeMask(log: Log, filters: DataFilter[], pulls: PullOpts = DEFAULT_PULL, loop: LoopModel | null = null): FilterResult {
  const n = log.t.length;
  const mask = new Uint8Array(n);
  const per: FilterResult["per"] = {};
  const get = logGetter(log, pulls, loop);
  for (const f of filters) {
    if (!f.on) continue;
    let fn: (i: number) => number;
    try {
      fn = compile(f.expr, get);
    } catch (e) {
      const msg = (e as Error).message;
      per[f.id] = { skip: /Unknown channel.*\bLoop\b/i.test(msg) ? "needs a BIN with the open-loop detection table" : /Unknown channel/.test(msg) ? msg.replace("Unknown channel", "not in this log:") : msg };
      continue;
    }
    let c = 0;
    for (let i = 0; i < n; i++) if (fn(i)) { c++; mask[i] = 1; }
    per[f.id] = { n: c };
  }
  let excluded = 0;
  for (let i = 0; i < n; i++) excluded += mask[i];
  return { mask, excluded, per };
}

// cache per log: recompute when filters, log length or derived data change
const cache = new WeakMap<Log, { key: string; res: FilterResult }>();
export function getMask(log: Log, filters: DataFilter[], rev: number, pulls: PullOpts = DEFAULT_PULL, loop: LoopModel | null = null): FilterResult {
  const key = JSON.stringify(filters.filter((f) => f.on).map((f) => f.expr)) + "|" + log.t.length + "|" + log.cols.length + "|" + rev + "|" + JSON.stringify(pulls) + "|" + (loop ? JSON.stringify(loop) : "");
  const c = cache.get(log);
  if (c && c.key === key) return c.res;
  const res = computeMask(log, filters, pulls, loop);
  cache.set(log, { key, res });
  return res;
}

/** Filter that keeps only a time range (cuts out everything else). */
export const timeKeep = (a: number, b: number): DataFilter => ({
  id: "keep-" + Math.random().toString(36).slice(2, 8),
  name: `Only ${a.toFixed(1)}–${b.toFixed(1)} s`,
  expr: `time < ${a.toFixed(2)} or time > ${b.toFixed(2)}`,
  on: true,
});
/** Filter that keeps only one pull. */
export const pullKeep = (n: number): DataFilter => ({ id: "pull-" + n + "-" + Math.random().toString(36).slice(2, 6), name: `Only pull #${n}`, expr: `[Pull] != ${n}`, on: true });

/** Time range [a, b] (s since log start) of a filter made by timeCut, or null. */
export function cutRange(f: DataFilter): [number, number] | null {
  const m = /^time >= ([\d.]+) and time <= ([\d.]+)$/.exec(f.expr);
  return m ? [+m[1], +m[2]] : null;
}

/** Filter that cuts out a time range (seconds since log start). */
export const timeCut = (a: number, b: number): DataFilter => ({
  id: "cut-" + Math.random().toString(36).slice(2, 8),
  name: `Cut ${a.toFixed(1)}–${b.toFixed(1)} s`,
  expr: `time >= ${a.toFixed(2)} and time <= ${b.toFixed(2)}`,
  on: true,
});
