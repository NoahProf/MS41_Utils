// MAF correction chart: current vs suggested curve (kg/h over V) on top,
// AFR error per curve point below (bar height = error %, opacity = sample weight).
import { fmtNum } from "../lib/romdef.ts";
import type { MafStats } from "../lib/tuning.ts";
import { afrFill, css, niceStep, num, setupCanvas, ui } from "./util.ts";

export interface MafChartOpts {
  orig: number[];
  sug: number[] | null;
  changed: Set<number>;
  st: MafStats | null;
  minHits: number;
  satV: number;
  units: string;
  hover: number | null;
}
export interface MafGeom { idxAt: (px: number) => number | null }

export function drawMafChart(can: HTMLCanvasElement, W: number, H: number, o: MafChartOpts): MafGeom {
  const g = setupCanvas(can, W, H);
  const N = o.orig.length, vOf = (i: number) => (i * 5) / N;
  const pad = { l: 64, r: 18, t: 14, b: 30 };
  const gap = 26, errH = Math.max(90, Math.round((H - pad.t - pad.b - gap) * 0.34));
  const topB = H - pad.b - errH - gap;
  const X = (v: number) => pad.l + (v / 5) * (W - pad.l - pad.r);
  const muted = css("--muted"), line = css("--line"), acc = css("--accent"), fg = css("--fg");
  g.fillStyle = css("--panel"); g.fillRect(0, 0, W, H);

  // ---- top: curves
  let ymax = 0;
  for (let i = 0; i < N; i++) ymax = Math.max(ymax, o.orig[i], o.sug ? o.sug[i] : 0);
  ymax = (ymax || 1) * 1.05;
  const Y = (y: number) => topB - (y / ymax) * (topB - pad.t);
  g.fillStyle = css("--sunken"); g.fillRect(pad.l, pad.t, W - pad.l - pad.r, topB - pad.t);
  g.strokeStyle = line; g.fillStyle = muted; g.lineWidth = 1; g.font = num(11); g.textAlign = "right";
  const step = niceStep(ymax / 5);
  for (let y = 0; y <= ymax; y += step) {
    g.beginPath(); g.moveTo(pad.l, Y(y) + 0.5); g.lineTo(W - pad.r, Y(y) + 0.5); g.stroke();
    g.fillText(fmtNum(y, 0), pad.l - 8, Y(y) + 4);
  }
  g.save(); g.translate(16, (pad.t + topB) / 2); g.rotate(-Math.PI / 2); g.textAlign = "center"; g.font = ui(12, 600); g.fillText(o.units, 0, 0); g.restore();
  // saturation band (both panes)
  g.fillStyle = css("--danger-bg");
  g.fillRect(X(o.satV), pad.t, X(5) - X(o.satV), H - pad.b - pad.t);
  const curve = (vals: number[], color: string, dash: number[], w: number) => {
    g.strokeStyle = color; g.lineWidth = w; g.setLineDash(dash);
    g.beginPath();
    for (let i = 0; i < N; i++) { const px = X(vOf(i)), py = Y(vals[i]); if (i) g.lineTo(px, py); else g.moveTo(px, py); }
    g.stroke(); g.setLineDash([]);
  };
  curve(o.orig, muted, o.sug ? [5, 4] : [], 1.5);
  if (o.sug) {
    curve(o.sug, acc, [], 2);
    g.fillStyle = acc;
    for (const k of o.changed) { g.beginPath(); g.arc(X(vOf(k)), Y(o.sug[k]), 2.2, 0, Math.PI * 2); g.fill(); }
  }
  // legend
  g.font = ui(11.5, 600); g.textAlign = "left";
  g.fillStyle = muted; g.fillText(o.sug ? "– – current" : "current", pad.l + 8, pad.t + 14);
  if (o.sug) { g.fillStyle = acc; g.fillText("— suggested", pad.l + 90, pad.t + 14); }

  // ---- bottom: AFR error per point
  const eT = topB + gap, eB = H - pad.b;
  g.fillStyle = css("--sunken"); g.fillRect(pad.l, eT, W - pad.l - pad.r, eB - eT);
  let emax = 5;
  if (o.st) for (let i = 0; i < N; i++) if (o.st.w[i] >= 0.5 && isFinite(o.st.f[i])) emax = Math.max(emax, Math.min(25, Math.abs(o.st.f[i] - 1) * 100));
  emax = Math.ceil(emax / 5) * 5;
  const EY = (e: number) => (eT + eB) / 2 - (e / emax) * ((eB - eT) / 2 - 4);
  g.strokeStyle = line; g.fillStyle = muted; g.font = num(11); g.textAlign = "right";
  for (const e of [-emax, 0, emax]) {
    g.beginPath(); g.moveTo(pad.l, EY(e) + 0.5); g.lineTo(W - pad.r, EY(e) + 0.5); g.stroke();
    g.fillText((e > 0 ? "+" : "") + e + " %", pad.l - 8, EY(e) + 4);
  }
  g.save(); g.translate(16, (eT + eB) / 2); g.rotate(-Math.PI / 2); g.textAlign = "center"; g.font = ui(12, 600); g.fillText("AFR error", 0, 0); g.restore();
  if (o.st) {
    let wmax = 1;
    for (let i = 0; i < N; i++) wmax = Math.max(wmax, o.st.w[i]);
    const bw = Math.max(1, (W - pad.l - pad.r) / N - 0.5);
    for (let i = 0; i < N; i++) {
      const w = o.st.w[i];
      if (!(w > 0) || !isFinite(o.st.f[i])) continue;
      const e = Math.max(-emax, Math.min(emax, (o.st.f[i] - 1) * 100));
      g.globalAlpha = w < o.minHits ? 0.18 : 0.35 + 0.65 * Math.min(1, w / Math.max(wmax * 0.5, o.minHits));
      g.fillStyle = afrFill(e);
      const y0 = EY(0), y1 = EY(e);
      g.fillRect(X(vOf(i)) - bw / 2, Math.min(y0, y1), bw, Math.max(1, Math.abs(y1 - y0)));
    }
    g.globalAlpha = 1;
  }
  // x axis
  g.strokeStyle = line; g.fillStyle = muted; g.font = num(11); g.textAlign = "center";
  for (let v = 0; v <= 5; v += 0.5) g.fillText(v.toFixed(1), X(v), H - pad.b + 14);
  g.font = ui(12, 600); g.fillText("MAF voltage (V)", (W + pad.l) / 2, H - 4);
  // hover
  if (o.hover != null) {
    g.strokeStyle = fg; g.globalAlpha = 0.5; g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(X(vOf(o.hover)) + 0.5, pad.t); g.lineTo(X(vOf(o.hover)) + 0.5, eB); g.stroke();
    g.setLineDash([]); g.globalAlpha = 1;
  }
  return {
    idxAt: (px) => {
      if (px < pad.l || px > W - pad.r) return null;
      return Math.max(0, Math.min(N - 1, Math.round(((px - pad.l) / (W - pad.l - pad.r)) * N)));
    },
  };
}
