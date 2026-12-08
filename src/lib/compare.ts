// Overlay two log segments (before / after a change), aligned by time or by RPM.
import { findCol, type Log } from "./log.ts";

export type AlignBy = "time" | "rpm";
export interface Segment { log: Log; i0: number; i1: number }
export interface Series { x: number[]; y: number[] }

/**
 * One channel of a segment as x/y points.
 * - time: x = seconds since the segment start
 * - rpm:  x = RPM bin centre (step), y = mean of the channel in that bin; so pulls with
 *         different lengths or gearing line up at the same engine speed.
 */
export function segmentSeries(seg: Segment, col: number, by: AlignBy, rpmStep = 100): Series {
  const { log, i0, i1 } = seg;
  const d = log.cols[col]?.data;
  if (!d || i1 < i0) return { x: [], y: [] };
  if (by === "time") {
    const x: number[] = [], y: number[] = [];
    const t0 = log.t[i0];
    for (let i = i0; i <= i1; i++) { x.push(log.t[i] - t0); y.push(d[i]); }
    return { x, y };
  }
  const rc = findCol(log, "rpm");
  if (rc < 0) return { x: [], y: [] };
  const r = log.cols[rc].data;
  const sum = new Map<number, [number, number]>();
  for (let i = i0; i <= i1; i++) {
    if (!isFinite(r[i]) || !isFinite(d[i])) continue;
    const b = Math.round(r[i] / rpmStep) * rpmStep;
    const e = sum.get(b);
    if (e) { e[0] += d[i]; e[1]++; } else sum.set(b, [d[i], 1]);
  }
  const keys = [...sum.keys()].sort((a, b) => a - b);
  return { x: keys, y: keys.map((k) => sum.get(k)![0] / sum.get(k)![1]) };
}

/** Value at x: linear interpolation inside the data, NaN outside. */
export function valueAt(s: Series, x: number): number {
  const n = s.x.length;
  if (!n || x < s.x[0] || x > s.x[n - 1]) return NaN;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s.x[m] <= x) lo = m; else hi = m; }
  const a = s.x[lo], b = s.x[hi];
  if (b === a || !isFinite(s.y[hi])) return s.y[lo];
  if (!isFinite(s.y[lo])) return s.y[hi];
  return s.y[lo] + ((x - a) / (b - a)) * (s.y[hi] - s.y[lo]);
}

/** Mean of B − A over the x range both cover (NaN if they don't overlap). */
export function meanDiff(a: Series, b: Series): { diff: number; from: number; to: number; n: number } {
  if (!a.x.length || !b.x.length) return { diff: NaN, from: NaN, to: NaN, n: 0 };
  const from = Math.max(a.x[0], b.x[0]), to = Math.min(a.x[a.x.length - 1], b.x[b.x.length - 1]);
  if (!(to > from)) return { diff: NaN, from, to, n: 0 };
  let sum = 0, n = 0;
  for (let i = 0; i < a.x.length; i++) {
    const x = a.x[i];
    if (x < from || x > to || !isFinite(a.y[i])) continue;
    const vb = valueAt(b, x);
    if (!isFinite(vb)) continue;
    sum += vb - a.y[i]; n++;
  }
  return { diff: n ? sum / n : NaN, from, to, n };
}
