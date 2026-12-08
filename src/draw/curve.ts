import { findCol, type Log } from "../lib/log.ts";
import { fmtNum, type TableModel } from "../lib/romdef.ts";
import { css, niceStep, num, setupCanvas, ui } from "./util.ts";

export interface CurveOpts {
  log: Log | null;
  range: [number, number];
  pass: (i: number) => boolean;
  cursor: number;
  orig: number[] | null;
  changed: Set<number>;
  selected: Set<number>;
  mafVolts: number;
}
export interface CurveGeom { X: (v: number) => number; pad: { l: number; r: number; t: number; b: number }; W: number; H: number }

/** 256-point MAF curve (kg/h vs V, index × 5/256). Returns a status line. */
export function drawCurve(can: HTMLCanvasElement, W: number, H: number, m: TableModel, o: CurveOpts): { info: string; geo: CurveGeom } {
  const g = setupCanvas(can, W, H);
  const HIST = 46;
  const pad = { l: 64, r: 18, t: 16, b: 38 + HIST };
  const vOf = (i: number) => (i * 5) / 256;
  const { log } = o;
  let ymax = Math.max(...m.values, ...(o.orig || []));
  const vm = log ? findCol(log, "vmaf") : -1;
  const mf = log ? findCol(log, "maf") : -1;
  const [i0, i1] = o.range;
  if (log && vm >= 0 && mf >= 0) for (let i = i0; i <= i1; i++) { const y = log.cols[mf].data[i]; if (isFinite(y)) ymax = Math.max(ymax, y); }
  ymax *= 1.05;
  const X = (v: number) => pad.l + (v / 5) * (W - pad.l - pad.r);
  const Y = (y: number) => H - pad.b - (y / ymax) * (H - pad.t - pad.b);
  const muted = css("--muted"), line = css("--line"), acc = css("--accent"), mod = css("--accent2");
  g.fillStyle = css("--panel"); g.fillRect(0, 0, W, H);
  g.fillStyle = css("--sunken"); g.fillRect(pad.l, pad.t, W - pad.l - pad.r, H - pad.t - pad.b);
  g.strokeStyle = line; g.fillStyle = muted; g.lineWidth = 1; g.textAlign = "right"; g.font = num(11);
  const step = niceStep(ymax / 6);
  for (let y = 0; y <= ymax; y += step) {
    g.beginPath(); g.moveTo(pad.l, Y(y) + 0.5); g.lineTo(W - pad.r, Y(y) + 0.5); g.stroke();
    g.fillText(fmtNum(y, 0), pad.l - 8, Y(y));
  }
  g.textAlign = "center";
  for (let v = 0; v <= 5; v += 0.5) {
    g.beginPath(); g.moveTo(X(v) + 0.5, pad.t); g.lineTo(X(v) + 0.5, H - pad.b); g.stroke();
    g.fillText(v.toFixed(1), X(v), H - pad.b + 13);
  }
  g.font = ui(12, 600);
  g.fillText("MAF voltage (V)", (W + pad.l) / 2, H - pad.b + 30);
  g.save(); g.translate(16, (pad.t + H - pad.b) / 2); g.rotate(-Math.PI / 2); g.fillText(m.units, 0, 0); g.restore();
  // saturation band
  g.fillStyle = css("--danger-bg");
  g.fillRect(X(o.mafVolts), pad.t, X(5) - X(o.mafVolts), H - pad.t - pad.b);
  g.fillStyle = css("--danger-text"); g.font = ui(11, 600); g.textAlign = "right";
  g.fillText("saturated", X(5) - 4, pad.t + 10);
  // selection band
  if (o.selected.size) {
    const idx = [...o.selected].sort((a, b) => a - b);
    g.fillStyle = css("--sel-fill");
    g.fillRect(X(vOf(idx[0])) - 2, pad.t, X(vOf(idx[idx.length - 1])) - X(vOf(idx[0])) + 4, H - pad.t - pad.b);
  }
  // log scatter
  let nPts = 0;
  const hist = new Int32Array(64);
  if (log && vm >= 0 && mf >= 0) {
    g.fillStyle = css("--trace");
    for (let i = i0; i <= i1; i++) {
      if (!o.pass(i)) continue;
      const v = log.cols[vm].data[i], y = log.cols[mf].data[i];
      if (!isFinite(v) || !isFinite(y)) continue;
      g.fillRect(X(v) - 1.5, Y(y) - 1.5, 3, 3);
      hist[Math.max(0, Math.min(63, Math.floor((v / 5) * 64)))]++;
      nPts++;
    }
  }
  // original (dashed)
  if (o.orig && o.changed.size) {
    g.strokeStyle = muted; g.setLineDash([5, 4]); g.lineWidth = 1.5; g.beginPath();
    o.orig.forEach((y, i) => (i ? g.lineTo(X(vOf(i)), Y(y)) : g.moveTo(X(vOf(i)), Y(y))));
    g.stroke(); g.setLineDash([]);
  }
  // current curve, modified parts orange
  g.lineWidth = 2.2;
  for (let i = 1; i < m.values.length; i++) {
    g.strokeStyle = o.changed.has(i) || o.changed.has(i - 1) ? mod : acc;
    g.beginPath(); g.moveTo(X(vOf(i - 1)), Y(m.values[i - 1])); g.lineTo(X(vOf(i)), Y(m.values[i])); g.stroke();
  }
  for (const i of o.selected) { g.fillStyle = acc; g.beginPath(); g.arc(X(vOf(i)), Y(m.values[i]), 3, 0, Math.PI * 2); g.fill(); }
  // histogram
  const hy0 = H - HIST + 4, hh = HIST - 10;
  const hmax = Math.max(1, ...hist);
  g.fillStyle = muted; g.font = ui(11); g.textAlign = "left";
  g.fillText("log samples per voltage", pad.l, hy0 - 2);
  const bw = (W - pad.l - pad.r) / 64;
  for (let b = 0; b < 64; b++) {
    if (!hist[b]) continue;
    const h = (hist[b] / hmax) * (hh - 8);
    g.fillStyle = b * (5 / 64) >= o.mafVolts - 0.05 ? css("--danger") : css("--line-strong");
    g.fillRect(pad.l + b * bw + 1, hy0 + hh - h, Math.max(1, bw - 2), h);
  }
  let info = `${nPts} log samples · dots: ${vm >= 0 && log ? log.cols[vm].name : "V_MAF?"} vs ${mf >= 0 && log ? log.cols[mf].name : "MAF?"}`;
  if (log && vm >= 0 && log.t.length) {
    const v = log.cols[vm].data[o.cursor];
    if (isFinite(v)) {
      const fi = Math.max(0, Math.min(255, (v * 256) / 5)), a = Math.floor(fi), b = Math.min(255, a + 1);
      const tv = m.values[a] + (m.values[b] - m.values[a]) * (fi - a);
      g.strokeStyle = acc; g.lineWidth = 2;
      g.beginPath(); g.arc(X(v), Y(tv), 7, 0, Math.PI * 2); g.stroke();
      info = `Cursor ${fmtNum(v, 2)} V → ${fmtNum(tv, 1)} ${m.units}${v >= o.mafVolts ? " · MAF saturated" : ""} · ${info}`;
    }
  }
  return { info, geo: { X, pad, W, H } };
}
