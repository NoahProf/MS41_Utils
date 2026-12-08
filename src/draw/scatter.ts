import { fmtNum } from "../lib/romdef.ts";
import { css, heat, niceStep, num, setupCanvas, ui } from "./util.ts";

export interface ScatterData {
  x: number[];
  y: number[];
  /** colour channel (optional) */
  z: number[] | null;
  /** sample indices that pass the filters */
  idx: number[];
  xLabel: string;
  yLabel: string;
  zLabel: string;
  /** zoom window; null = auto */
  xr: [number, number] | null;
  yr: [number, number] | null;
  /** sample index at the chart cursor */
  cursor: number;
  hover: number | null;
  drag: { x0: number; y0: number; x1: number; y1: number } | null;
}

export interface ScatterGeom {
  L: number; T: number; R: number; B: number;
  xr: [number, number]; yr: [number, number];
  toPx: (x: number, y: number) => [number, number];
  fromPx: (px: number, py: number) => [number, number];
}

const PAD_L = 62, PAD_B = 40, PAD_T = 14, PAD_R = 72;

function extent(d: number[], idx: number[]): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const i of idx) { const v = d[i]; if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
  if (!isFinite(lo)) return [0, 1];
  if (lo === hi) return [lo - 1, hi + 1];
  const m = (hi - lo) * 0.04;
  return [lo - m, hi + m];
}

export function drawScatter(can: HTMLCanvasElement, W: number, H: number, d: ScatterData): ScatterGeom {
  const g = setupCanvas(can, W, H);
  const xr = d.xr ?? extent(d.x, d.idx);
  const yr = d.yr ?? extent(d.y, d.idx);
  const L = PAD_L, T = PAD_T, R = W - (d.z ? PAD_R : 16), B = H - PAD_B;
  const toPx = (x: number, y: number): [number, number] => [L + ((x - xr[0]) / (xr[1] - xr[0])) * (R - L), B - ((y - yr[0]) / (yr[1] - yr[0])) * (B - T)];
  const fromPx = (px: number, py: number): [number, number] => [xr[0] + ((px - L) / (R - L)) * (xr[1] - xr[0]), yr[0] + ((B - py) / (B - T)) * (yr[1] - yr[0])];
  const muted = css("--muted"), line = css("--line"), fg = css("--fg"), acc = css("--accent");

  g.fillStyle = css("--panel"); g.fillRect(0, 0, W, H);
  g.fillStyle = css("--sunken"); g.fillRect(L, T, R - L, B - T);

  // grid + ticks
  g.strokeStyle = line; g.lineWidth = 1; g.font = num(11); g.fillStyle = muted;
  const xs = niceStep((xr[1] - xr[0]) / Math.max(2, (R - L) / 80));
  g.textAlign = "center";
  for (let v = Math.ceil(xr[0] / xs) * xs; v <= xr[1]; v += xs) {
    const [px] = toPx(v, 0);
    g.beginPath(); g.moveTo(px + 0.5, T); g.lineTo(px + 0.5, B); g.stroke();
    g.fillText(fmtNum(v, xs < 1 ? (xs < 0.1 ? 2 : 1) : 0), px, B + 12);
  }
  const ys = niceStep((yr[1] - yr[0]) / Math.max(2, (B - T) / 50));
  g.textAlign = "right";
  for (let v = Math.ceil(yr[0] / ys) * ys; v <= yr[1]; v += ys) {
    const [, py] = toPx(0, v);
    g.beginPath(); g.moveTo(L, py + 0.5); g.lineTo(R, py + 0.5); g.stroke();
    g.fillText(fmtNum(v, ys < 1 ? (ys < 0.1 ? 2 : 1) : 0), L - 6, py);
  }
  g.fillStyle = fg; g.font = ui(12, 600); g.textAlign = "center";
  g.fillText(d.xLabel, (L + R) / 2, H - 10);
  g.save(); g.translate(14, (T + B) / 2); g.rotate(-Math.PI / 2); g.fillText(d.yLabel, 0, 0); g.restore();

  // colour scale
  let zlo = Infinity, zhi = -Infinity;
  if (d.z) {
    for (const i of d.idx) { const v = d.z[i]; if (isFinite(v)) { if (v < zlo) zlo = v; if (v > zhi) zhi = v; } }
    if (!isFinite(zlo)) { zlo = 0; zhi = 1; }
    if (zlo === zhi) zhi = zlo + 1;
    const bx = R + 18, bw = 12;
    for (let py = T; py < B; py++) { g.fillStyle = heat(1 - (py - T) / (B - T)); g.fillRect(bx, py, bw, 1); }
    g.fillStyle = muted; g.font = num(10.5); g.textAlign = "left";
    g.fillText(fmtNum(zhi, 1), bx + bw + 4, T + 4);
    g.fillText(fmtNum(zlo, 1), bx + bw + 4, B - 4);
    g.save(); g.translate(W - 8, (T + B) / 2); g.rotate(-Math.PI / 2); g.textAlign = "center"; g.font = ui(11.5, 600); g.fillStyle = fg; g.fillText(d.zLabel, 0, 0); g.restore();
  }

  // points
  g.save();
  g.beginPath(); g.rect(L, T, R - L, B - T); g.clip();
  const r = d.idx.length > 20000 ? 1.5 : d.idx.length > 4000 ? 2 : 3;
  g.globalAlpha = d.idx.length > 4000 ? 0.7 : 0.85;
  for (const i of d.idx) {
    const x = d.x[i], y = d.y[i];
    if (!isFinite(x) || !isFinite(y)) continue;
    const [px, py] = toPx(x, y);
    g.fillStyle = d.z ? heat((d.z[i] - zlo) / (zhi - zlo)) : acc;
    g.fillRect(px - r, py - r, r * 2, r * 2);
  }
  g.globalAlpha = 1;
  const ring = (i: number, color: string, rad: number) => {
    if (!isFinite(d.x[i]) || !isFinite(d.y[i])) return;
    const [px, py] = toPx(d.x[i], d.y[i]);
    g.strokeStyle = color; g.lineWidth = 2; g.beginPath(); g.arc(px, py, rad, 0, Math.PI * 2); g.stroke();
  };
  if (d.cursor >= 0 && d.cursor < d.x.length) ring(d.cursor, acc, 7);
  if (d.hover != null) ring(d.hover, fg, 6);
  g.restore();

  if (d.drag) {
    g.fillStyle = acc; g.globalAlpha = 0.15;
    const a = Math.min(d.drag.x0, d.drag.x1), b = Math.min(d.drag.y0, d.drag.y1);
    g.fillRect(a, b, Math.abs(d.drag.x1 - d.drag.x0), Math.abs(d.drag.y1 - d.drag.y0)); g.globalAlpha = 1;
  }
  g.strokeStyle = line; g.strokeRect(L + 0.5, T + 0.5, R - L - 1, B - T - 1);
  return { L, T, R, B, xr, yr, toPx, fromPx };
}

/** Nearest sample to a pixel (within `maxPx`), or null. */
export function nearestPoint(d: Pick<ScatterData, "x" | "y" | "idx">, geo: ScatterGeom, px: number, py: number, maxPx = 10): number | null {
  let best: number | null = null, bd = maxPx * maxPx;
  for (const i of d.idx) {
    const x = d.x[i], y = d.y[i];
    if (!isFinite(x) || !isFinite(y)) continue;
    const [qx, qy] = geo.toPx(x, y);
    const dd = (qx - px) ** 2 + (qy - py) ** 2;
    if (dd < bd) { bd = dd; best = i; }
  }
  return best;
}
