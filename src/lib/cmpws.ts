// Compare section: per-side statistics for a selected area of a table (A = before, B = after).
import { frac } from "./mapping.ts";
import type { Log } from "./log.ts";
import type { TableModel } from "./romdef.ts";
import { norm, type Sel } from "./tableops.ts";

export interface RegionStats {
  /** samples (after filters) that landed in the area */
  n: number;
  /** time spent in the area (s) */
  secs: number;
  /** mean table value over the area's cells */
  mapMean: number;
  /** mean AFR error % (measured / target − 1) of the samples in the area */
  afrErr: number;
  afrN: number;
  /** knock retard steps (the ECU pulled more timing) that started in the area */
  events: number;
  /** worst knock retard in the area (≤ 0) */
  worst: number;
  /** per cylinder: how often it had the biggest knock-sensor jump at an event (null = not logged) */
  cyl: number[] | null;
}

export interface RegionInput {
  log: Log;
  m: TableModel;
  /** log columns of the table's X and Y axis */
  xi: number;
  yi: number;
  sel: Sel;
  pass?: (i: number) => boolean;
  /** wideband column (-1 = none), its delay in samples, AFR target per sample */
  wb: number;
  lag: number;
  target: (i: number) => number;
  /** knock retard column (-1 = none) */
  knock: number;
  /** knock sensor columns cylinder 1…6 (empty = not logged) */
  cyl: number[];
}

/** Median sample spacing in seconds. */
export function sampleDt(t: number[]): number {
  if (t.length < 2) return 0.1;
  const d: number[] = [];
  for (let i = 1; i < t.length && d.length < 2000; i++) { const x = t[i] - t[i - 1]; if (x > 0) d.push(x); }
  d.sort((a, b) => a - b);
  return d.length ? d[d.length >> 1] : 0.1;
}

export function regionStats(o: RegionInput): RegionStats {
  const { log, m, sel } = o;
  const s = norm(sel);
  let mapSum = 0, mapN = 0;
  for (let y = s.y0; y <= s.y1; y++) for (let x = s.x0; x <= s.x1; x++) { const v = m.values[y * m.sx + x]; if (isFinite(v)) { mapSum += v; mapN++; } }
  const out: RegionStats = { n: 0, secs: 0, mapMean: mapN ? mapSum / mapN : NaN, afrErr: NaN, afrN: 0, events: 0, worst: 0, cyl: o.cyl.length ? o.cyl.map(() => 0) : null };
  if (o.xi < 0 || !m.x) return out;
  const X = log.cols[o.xi].data, Y = o.yi >= 0 && m.y ? log.cols[o.yi].data : null;
  const W = o.wb >= 0 ? log.cols[o.wb].data : null, K = o.knock >= 0 ? log.cols[o.knock].data : null;
  const C = o.cyl.map((c) => log.cols[c].data);
  const len = log.t.length;
  let errSum = 0;
  for (let i = 0; i < len; i++) {
    if (o.pass && !o.pass(i)) continue;
    const xv = X[i], yv = Y ? Y[i] : 0;
    if (!isFinite(xv) || !isFinite(yv)) continue;
    const cx = Math.round(frac(m.x.values, xv)), cy = Y ? Math.round(frac(m.y!.values, yv)) : 0;
    if (cx < s.x0 || cx > s.x1 || cy < s.y0 || cy > s.y1) continue;
    out.n++;
    if (W) {
      const a = W[Math.min(len - 1, i + o.lag)], t = o.target(i);
      if (a >= 9 && a <= 18 && t > 0) { errSum += (a / t - 1) * 100; out.afrN++; }
    }
    if (K) {
      const k = K[i];
      if (k < out.worst) out.worst = k;
      if (i > 0 && k < K[i - 1]) {
        out.events++;
        if (out.cyl && i > 0) {
          let best = -1, jump = 0;
          C.forEach((c, j) => { const d = c[i] - c[i - 1]; if (d > jump) { jump = d; best = j; } });
          if (best >= 0) out.cyl[best]++;
        }
      }
    }
  }
  out.secs = out.n * sampleDt(log.t);
  out.afrErr = out.afrN ? errSum / out.afrN : NaN;
  return out;
}

/** Order for the overview: fuel / ignition / MAF tables first, then by number of changed cells. */
export function overviewRank(name: string): number {
  if (/^Fuel Injection - Base$|^Ignition Timing - Base$/.test(name)) return 0;
  if (/^MAF\b|fuel|inject|ignition|timing|knock/i.test(name)) return 1;
  return 2;
}
