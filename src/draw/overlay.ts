import { AFR_ERR, colByName, findCol, lowerBound, type Log } from "../lib/log.ts";
import { frac } from "../lib/mapping.ts";
import type { TableModel } from "../lib/romdef.ts";
import type { Overlay } from "../store.ts";

export type StatKind = "none" | "hits" | "knock" | "afr" | "generic";
export interface OverlayData {
  pts: [number, number][];
  stat: Float64Array | null;
  cnt: Int32Array | null;
  kind: StatKind;
  /** channel name used for the stat */
  chName: string;
  used: number;
  total: number;
  /** hits mode: samples per cell that count as covered (colours green from here) */
  hitTarget?: number;
}

/** Resolve the overlay's statistic: which channel and which reduction. */
export function overlayStat(log: Log | null, ov: Overlay): { kind: StatKind; ch: number; reduce: "min" | "mean" | "max" | "count" } {
  if (!log || ov.mode === "none" || ov.mode === "trace") return { kind: "none", ch: -1, reduce: "count" };
  if (ov.mode === "hits") return { kind: "hits", ch: -1, reduce: "count" };
  if (ov.mode === "knock") return { kind: "knock", ch: findCol(log, "knock"), reduce: "min" };
  if (ov.mode === "afr") return { kind: "afr", ch: colByName(log, AFR_ERR), reduce: "mean" };
  const ch = colByName(log, ov.ch);
  const isKnock = ch >= 0 && /knock/i.test(log.cols[ch].name) && ov.mode === "min";
  return { kind: isKnock ? "knock" : "generic", ch, reduce: ov.mode };
}

export function sampleRange(log: Log, ov: Overlay, view: [number, number] | null): [number, number] {
  if (!ov.visOnly || !view) return [0, log.t.length - 1];
  return [lowerBound(log.t, view[0]), Math.min(log.t.length - 1, lowerBound(log.t, view[1]))];
}

export function makeFilter(log: Log, ov: Overlay, mask?: Uint8Array | null): (i: number) => boolean {
  const base = makeCondFilter(log, ov);
  return mask ? (i) => !mask[i] && base(i) : base;
}
function makeCondFilter(log: Log, ov: Overlay): (i: number) => boolean {
  const fs = ov.filters
    .map((f) => ({ d: log.cols[colByName(log, f.ch)]?.data, op: f.op, v: f.val }))
    .filter((f) => f.d && isFinite(f.v));
  if (!fs.length) return () => true;
  return (i) => fs.every((f) => (f.op === ">" ? f.d![i] > f.v : f.d![i] < f.v));
}

export function axisPos(m: TableModel, log: Log | null, i: number, ax: { x: string; y: string }): [number, number] | null {
  if (!log || !m.x) return null;
  const xc = colByName(log, ax.x);
  if (xc < 0) return null;
  const fx = frac(m.x.values, log.cols[xc].data[i]);
  let fy = 0;
  if (m.kind === "3D") {
    const yc = colByName(log, ax.y);
    if (yc < 0 || !m.y) return null;
    fy = frac(m.y.values, log.cols[yc].data[i]);
  }
  return [fx, fy];
}

export function computeOverlay(m: TableModel, log: Log | null, ov: Overlay, view: [number, number] | null, ax: { x: string; y: string }, mask?: Uint8Array | null): OverlayData {
  const st = overlayStat(log, ov);
  const out: OverlayData = { pts: [], stat: null, cnt: null, kind: st.kind, chName: st.ch >= 0 && log ? log.cols[st.ch].name : "", used: 0, total: log?.t.length ?? 0 };
  if (!log || ov.mode === "none" || !log.t.length) return out;
  if ((st.kind === "knock" || st.kind === "afr" || st.kind === "generic") && st.ch < 0) out.kind = "none";
  const [i0, i1] = sampleRange(log, ov, view);
  const n = m.sx * m.sy;
  const cnt = new Int32Array(n);
  const stat = new Float64Array(n).fill(NaN);
  const ch = st.ch >= 0 ? log.cols[st.ch].data : null;
  const pass = makeFilter(log, ov, mask);
  for (let i = i0; i <= i1; i++) {
    if (!pass(i)) continue;
    const p = axisPos(m, log, i, ax);
    if (!p) break;
    out.pts.push(p);
    const k = Math.round(p[1]) * m.sx + Math.round(p[0]);
    cnt[k]++;
    if (ch) {
      const v = ch[i];
      if (!isFinite(v)) continue;
      const s = stat[k];
      if (st.reduce === "mean") stat[k] = isNaN(s) ? v : s + v;
      else if (st.reduce === "min") stat[k] = isNaN(s) ? v : Math.min(s, v);
      else if (st.reduce === "max") stat[k] = isNaN(s) ? v : Math.max(s, v);
    }
  }
  out.used = out.pts.length;
  if (st.reduce === "mean") {
    // mean divides by samples that had a value
    const valid = new Int32Array(n);
    if (ch) for (let i = i0; i <= i1; i++) { if (!pass(i) || !isFinite(ch[i])) continue; const p = axisPos(m, log, i, ax); if (p) valid[Math.round(p[1]) * m.sx + Math.round(p[0])]++; }
    for (let k = 0; k < n; k++) if (valid[k]) stat[k] /= valid[k];
  }
  if (st.kind === "hits") for (let k = 0; k < n; k++) stat[k] = cnt[k] || NaN;
  out.cnt = cnt;
  out.stat = out.kind === "none" ? null : stat;
  return out;
}
