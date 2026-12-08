// Per-cell log statistics and the correction maths from the "Tuning V1" spreadsheet:
//   fuel:   new = map × (1 + (AFR measured / AFR target − 1) × strength)      (strength 0.7)
//   timing: new = map + knock × strength                                        (strength 1.1, knock ≤ 0)
import { frac } from "./mapping.ts";

export interface CellStats {
  sx: number;
  sy: number;
  n: Int32Array;
  mean: Float64Array;
  min: Float64Array;
  max: Float64Array;
  sd: Float64Array;
  /** samples that passed the filters and landed in a cell */
  used: number;
}

export interface StatOpts {
  pass?: (i: number) => boolean;
  /** value is taken `lag` samples later (wideband delay) */
  lag?: number;
  i0?: number;
  i1?: number;
}

/** Statistics of `vd` per cell. Without `vd` only the sample count is filled. Cells use the nearest breakpoint. */
export function cellStats(xd: number[], yd: number[] | null, xAxis: number[], yAxis: number[] | null, vd: number[] | null, o: StatOpts = {}): CellStats {
  const sx = xAxis.length, sy = yAxis && yd ? yAxis.length : 1, N = sx * sy;
  const n = new Int32Array(N), sum = new Float64Array(N), sq = new Float64Array(N);
  const min = new Float64Array(N).fill(NaN), max = new Float64Array(N).fill(NaN);
  const len = xd.length, lag = Math.max(0, o.lag ?? 0);
  const i0 = Math.max(0, o.i0 ?? 0), i1 = Math.min(len - 1, o.i1 ?? len - 1);
  let used = 0;
  for (let i = i0; i <= i1; i++) {
    if (o.pass && !o.pass(i)) continue;
    const xv = xd[i], yv = yd ? yd[i] : 0;
    if (!isFinite(xv) || !isFinite(yv)) continue;
    const v = vd ? vd[Math.min(len - 1, i + lag)] : 0;
    if (!isFinite(v)) continue;
    const cx = Math.round(frac(xAxis, xv)), cy = yAxis && yd ? Math.round(frac(yAxis, yv)) : 0;
    const k = cy * sx + cx;
    used++;
    n[k]++;
    sum[k] += v; sq[k] += v * v;
    if (!(v >= min[k])) min[k] = v;
    if (!(v <= max[k])) max[k] = v;
  }
  const mean = new Float64Array(N).fill(NaN), sd = new Float64Array(N).fill(NaN);
  for (let k = 0; k < N; k++) {
    if (!n[k]) continue;
    mean[k] = sum[k] / n[k];
    sd[k] = n[k] > 1 ? Math.sqrt(Math.max(0, (sq[k] - n[k] * mean[k] * mean[k]) / (n[k] - 1))) : 0;
  }
  return { sx, sy, n, mean, min, max, sd, used };
}

/** A table with its own axes; v is row-major v[y * x.length + x]. */
export interface Grid { x: number[]; y: number[]; v: number[] }

const LOAD = [50, 75, 110, 150, 200, 260, 330, 410, 500, 600, 720, 860, 1020, 1200, 1400, 1600, 1750, 1875, 1950, 2000];
const RPM = [450, 800, 1100, 1500, 2000, 2500, 3000, 3400, 3800, 4200, 4600, 5000, 5400, 5800, 6200, 6500, 6700, 6850, 6950, 7000];
const ROW = [14.6, 14.6, 14.6, 14.6, 14.6, 14.6, 14.6, 14, 13.5, 13, 12.8, 12.5, 12, 11.5, 11.5, 11.5, 11, 11, 11, 11];
/** AFR target by Load (mg/stroke) × RPM, from "Tuning V1.xlsx". */
export const DEFAULT_AFR_TARGET: Grid = { x: LOAD, y: RPM, v: RPM.flatMap(() => ROW) };

/** Bilinear lookup with clamping at the edges. */
export function sampleGrid(g: Grid, x: number, y: number): number {
  const fx = frac(g.x, x), fy = frac(g.y, y);
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(g.x.length - 1, x0 + 1), y1 = Math.min(g.y.length - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0, w = g.x.length;
  const a = g.v[y0 * w + x0], b = g.v[y0 * w + x1], c = g.v[y1 * w + x0], d = g.v[y1 * w + x1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/** Target per cell of a table with axes (xAxis, yAxis). */
export const targetFor = (g: Grid, xAxis: number[], yAxis: number[]) => yAxis.flatMap((y) => xAxis.map((x) => sampleGrid(g, x, y)));

export interface Suggestion {
  /** suggested table values (original where no change) */
  v: number[];
  /** cells that get a new value */
  cells: Set<number>;
  /** fuel: change in %; timing: change in ° (NaN = no data) */
  delta: Float64Array;
}

export function fuelSuggestion(orig: number[], afr: Float64Array, n: Int32Array, target: ArrayLike<number>, strength: number, minHits: number): Suggestion {
  const v = orig.slice(), cells = new Set<number>(), delta = new Float64Array(orig.length).fill(NaN);
  for (let k = 0; k < orig.length; k++) {
    const t = target[k];
    if (n[k] < Math.max(1, minHits) || !isFinite(afr[k]) || !(t > 0)) continue;
    const f = 1 + (afr[k] / t - 1) * strength;
    v[k] = orig[k] * f;
    delta[k] = (f - 1) * 100;
    if (Math.abs(v[k] - orig[k]) > 1e-9) cells.add(k);
  }
  return { v, cells, delta };
}

export function timingSuggestion(orig: number[], knock: Float64Array, n: Int32Array, strength: number, minHits: number): Suggestion {
  const v = orig.slice(), cells = new Set<number>(), delta = new Float64Array(orig.length).fill(NaN);
  for (let k = 0; k < orig.length; k++) {
    if (n[k] < Math.max(1, minHits) || !isFinite(knock[k])) continue;
    const d = Math.min(0, knock[k]) * strength;
    delta[k] = d;
    if (d < 0) { v[k] = orig[k] + d; cells.add(k); }
  }
  return { v, cells, delta };
}

/** Parse an Excel/RomRaider copy: first row = X axis, first column = Y axis. */
export function parseGridTSV(text: string): Grid | null {
  const rows = text.trim().split(/\r?\n/).map((r) => r.split(/\t|;/).map((c) => c.trim()));
  if (rows.length < 2) return null;
  const num = (s: string) => parseFloat(s.replace(",", "."));
  const head = rows[0].map(num);
  const x = (isFinite(head[0]) && rows[0].length === rows[1].length ? head.slice(1) : head.filter((v) => isFinite(v)));
  const y: number[] = [], v: number[] = [];
  for (const r of rows.slice(1)) {
    const vals = r.map(num);
    if (!isFinite(vals[0])) continue;
    y.push(vals[0]);
    const cells = vals.slice(1, 1 + x.length);
    if (cells.length !== x.length || cells.some((c) => !isFinite(c))) return null;
    v.push(...cells);
  }
  return x.length && y.length ? { x, y, v } : null;
}

// ------------------------------------------------------------------ MAF curve correction
/** One AFR reading for the MAF correction: factor = measured / target × (1 + STFT). */
export interface MafInput {
  vmaf: number[];
  afr: number[];
  /** AFR target per sample (open loop); closed-loop samples use `stoich` */
  target: (i: number) => number;
  /** short-term trim in % (closed loop when ≠ 0); null if not logged */
  stft?: number[] | null;
  pass?: (i: number) => boolean;
  /** wideband delay in samples */
  lag: number;
  stoich?: number;
}

export interface MafStats {
  /** sample weight per curve point (each sample is split onto its two neighbour points) */
  w: Float64Array;
  /** weighted mean factor per point (NaN = no data) */
  f: Float64Array;
  /** samples that passed and were used */
  used: number;
  /** of those, closed loop */
  closed: number;
}

/** Per-point statistics on a 256-point MAF curve (index × 5/256 V). */
export function mafStats(o: MafInput, points = 256, vMax = 5): MafStats {
  const w = new Float64Array(points), sum = new Float64Array(points), f = new Float64Array(points).fill(NaN);
  const len = o.vmaf.length, lag = Math.max(0, o.lag | 0), stoich = o.stoich ?? 14.7;
  let used = 0, closed = 0;
  for (let i = 0; i < len; i++) {
    if (o.pass && !o.pass(i)) continue;
    const v = o.vmaf[i];
    const a = o.afr[Math.min(len - 1, i + lag)];
    if (!isFinite(v) || !(a >= 9 && a <= 18)) continue;
    const st = o.stft ? o.stft[i] : 0;
    const cl = isFinite(st) && st !== 0;
    const t = cl ? stoich : o.target(i);
    if (!(t > 0)) continue;
    const fac = (a / t) * (1 + (cl ? st : 0) / 100);
    const pos = Math.max(0, Math.min(points - 1, (v * points) / vMax));
    const p0 = Math.floor(pos), p1 = Math.min(points - 1, p0 + 1), t1 = pos - p0;
    w[p0] += 1 - t1; sum[p0] += (1 - t1) * fac;
    w[p1] += t1; sum[p1] += t1 * fac;
    used++;
    if (cl) closed++;
  }
  for (let k = 0; k < points; k++) if (w[k] > 0) f[k] = sum[k] / w[k];
  return { w, f, used, closed };
}

export interface MafSuggestion extends Suggestion {
  /** points where the result had to be raised to keep the curve rising */
  monoFixed: number;
}

/**
 * Suggested MAF curve: lean (factor > 1) means the MAF reads too little air → raise kg/h.
 * new = orig × (1 + (factor − 1) × strength) at points with ≥ minHits weight, below the saturation voltage.
 * `smooth` = half-width (points) of a weight-averaged smoothing of the factors; the curve stays rising.
 */
export function mafSuggestion(orig: number[], st: MafStats, strength: number, minHits: number, smooth: number, satV: number, vMax = 5): MafSuggestion {
  const N = orig.length, v = orig.slice(), cells = new Set<number>(), delta = new Float64Array(N).fill(NaN);
  const ok = (k: number) => st.w[k] >= Math.max(0.5, minHits) && isFinite(st.f[k]) && (k * vMax) / N < satV;
  const h = Math.max(0, smooth | 0);
  for (let k = 0; k < N; k++) {
    if (!ok(k)) continue;
    let sw = 0, sf = 0;
    for (let j = Math.max(0, k - h); j <= Math.min(N - 1, k + h); j++) if (ok(j)) { sw += st.w[j]; sf += st.w[j] * st.f[j]; }
    const fac = 1 + (sf / sw - 1) * strength;
    v[k] = orig[k] * fac;
    delta[k] = (fac - 1) * 100;
  }
  let monoFixed = 0;
  for (let k = 1; k < N; k++) {
    if (!isFinite(delta[k]) && !isFinite(delta[k - 1])) continue;
    if (v[k] < v[k - 1] && orig[k] >= orig[k - 1]) {
      v[k] = v[k - 1];
      delta[k] = orig[k] ? (v[k] / orig[k] - 1) * 100 : 0;
      monoFixed++;
    }
  }
  for (let k = 0; k < N; k++) if (Math.abs(v[k] - orig[k]) > 1e-9) cells.add(k);
  return { v, cells, delta, monoFixed };
}
