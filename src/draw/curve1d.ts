import { fmtNum, type TableModel } from "../lib/romdef.ts";
import type { OverlayData } from "./overlay.ts";
import { afrFill, css, hatch, heat, hitsFill, knockFill, niceStep, num, setupCanvas, textOn, ui } from "./util.ts";

/** Geometry for hit testing: column k spans [l + k·cw, l + (k+1)·cw). */
export interface Curve1DGeom { l: number; cw: number; n: number; W: number; H: number }

/** Interpolated table value at a fractional cell position. */
export function valueAt(m: TableModel, fx: number): number {
  const i = Math.max(0, Math.min(m.sx - 1, Math.floor(fx)));
  const j = Math.min(m.sx - 1, i + 1);
  const f = Math.max(0, Math.min(1, fx - i));
  return m.values[i] + (m.values[j] - m.values[i]) * f;
}

/** Text and fill for one cell's log statistic (same colours as the grid). */
export function statCell(ov: OverlayData | null, k: number, hitMax: number, slo: number, shi: number): { fill: string; text: string } {
  const n = ov?.cnt?.[k] ?? 0;
  if (!ov || !n) return { fill: "", text: "" };
  const sv = ov.stat?.[k] ?? NaN;
  if (ov.kind === "knock") return { fill: knockFill(sv), text: sv < 0 ? sv.toFixed(2) + "°" : "no knock" };
  if (ov.kind === "afr") return { fill: afrFill(sv), text: isFinite(sv) ? (sv > 0 ? "+" : "") + sv.toFixed(1) + " %" : "" };
  if (ov.kind === "generic") return { fill: heat(shi > slo ? (sv - slo) / (shi - slo) : 0.5), text: isFinite(sv) ? fmtNum(sv, 2) : "" };
  return { fill: hitsFill(n, hitMax), text: "" };
}

/**
 * A 1-axis table (e.g. injector dead time vs battery voltage) drawn as a curve,
 * with a bar per axis point showing how many log samples landed there.
 */
export function drawCurve1D(can: HTMLCanvasElement, W: number, H: number, m: TableModel, ov: OverlayData | null, cursor: [number, number] | null, hover: number | null, changed: Set<number>): Curve1DGeom {
  const g = setupCanvas(can, W, H);
  const fg = css("--fg"), muted = css("--muted"), acc = css("--accent"), mod = css("--accent2"), line = css("--line");
  const n = m.sx;
  const l = 64, r = 18;
  const cw = (W - l - r) / n;
  const cx = (k: number) => l + (k + 0.5) * cw;
  const AXT = 34; // x labels + axis title at the bottom
  const plotTop = 22, gap = 26;
  const avail = H - plotTop - AXT - gap;
  const curveH = Math.round(avail * 0.58), barH = avail - curveH;
  const barTop = plotTop + curveH + gap;

  if (hover != null) { g.fillStyle = css("--panel2"); g.fillRect(l + hover * cw, plotTop - 12, cw, barTop + barH - plotTop + 12); }

  // ---- curve: the table itself
  const vals = m.values.filter(isFinite);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (!(hi > lo)) { lo -= 1; hi += 1; }
  const padv = (hi - lo) * 0.12; lo -= padv; hi += padv;
  const Y = (v: number) => plotTop + curveH - ((v - lo) / (hi - lo)) * curveH;
  const st = niceStep((hi - lo) / 4);
  g.font = num(11); g.textAlign = "right";
  for (let v = Math.ceil(lo / st) * st; v <= hi; v += st) {
    g.strokeStyle = line; g.lineWidth = 1; g.beginPath(); g.moveTo(l, Math.round(Y(v)) + 0.5); g.lineTo(W - r, Math.round(Y(v)) + 0.5); g.stroke();
    g.fillStyle = muted; g.fillText(fmtNum(v, Math.max(0, -Math.floor(Math.log10(st)))), l - 8, Y(v));
  }
  g.font = ui(11.5, 600); g.textAlign = "left"; g.fillStyle = muted;
  g.fillText(`Table: ${m.units || "value"}`, l, plotTop - 12);
  g.strokeStyle = acc; g.lineWidth = 2; g.beginPath();
  for (let k = 0; k < n; k++) { const x = cx(k), y = Y(m.values[k]); if (k) g.lineTo(x, y); else g.moveTo(x, y); }
  g.stroke();
  g.font = num(11.5, 600); g.textAlign = "center";
  for (let k = 0; k < n; k++) {
    const x = cx(k), y = Y(m.values[k]);
    g.beginPath(); g.arc(x, y, 3.5, 0, Math.PI * 2); g.fillStyle = changed.has(k) ? mod : acc; g.fill();
    g.fillStyle = changed.has(k) ? mod : fg;
    g.fillText(fmtNum(m.values[k], m.decimals), x, y - 12 < plotTop - 4 ? y + 14 : y - 12);
  }

  // ---- bars: log samples per axis point, coloured by the overlay statistic
  const cnt = ov?.cnt;
  let cmax = 1;
  if (cnt) for (let k = 0; k < n; k++) cmax = Math.max(cmax, cnt[k]);
  let slo = Infinity, shi = -Infinity;
  if (ov?.kind === "generic" && ov.stat) for (let k = 0; k < n; k++) if (cnt?.[k] && isFinite(ov.stat[k])) { slo = Math.min(slo, ov.stat[k]); shi = Math.max(shi, ov.stat[k]); }
  g.font = ui(11.5, 600); g.textAlign = "left"; g.fillStyle = muted;
  g.fillText(cnt ? "Log samples at each point" : "Log samples: turn on an overlay above", l, barTop - 10);
  g.strokeStyle = line; g.beginPath(); g.moveTo(l, barTop + barH + 0.5); g.lineTo(W - r, barTop + barH + 0.5); g.stroke();
  for (let k = 0; k < n; k++) {
    const c = cnt?.[k] ?? 0;
    const bw = Math.max(6, cw * 0.62), bx = cx(k) - bw / 2;
    if (!cnt) continue;
    if (!c) { hatch(g, bx, barTop + barH - 10, bw, 10); continue; }
    const h = Math.max(14, (c / cmax) * (barH - 4));
    const { fill, text } = statCell(ov, k, cmax, slo, shi);
    g.fillStyle = fill || css("--panel2"); g.fillRect(bx, barTop + barH - h, bw, h);
    g.textAlign = "center";
    if (text) {
      g.font = num(11.5, 600);
      const inside = h > 34;
      g.fillStyle = inside ? textOn(fill) : fg;
      g.fillText(text, cx(k), inside ? barTop + barH - h + 11 : barTop + barH - h - 9);
    }
    g.font = num(10.5); g.fillStyle = h > 20 ? textOn(fill || "#2a323d") : muted;
    g.fillText(`${c}×`, cx(k), barTop + barH - 8);
  }

  // ---- x axis
  g.font = num(11.5); g.fillStyle = fg; g.textAlign = "center";
  const xl = m.x ? m.x.labels : [...Array(n)].map((_, i) => String(i));
  for (let k = 0; k < n; k++) g.fillText(xl[k], cx(k), barTop + barH + 12);
  g.font = ui(11.5, 600); g.fillStyle = muted;
  g.fillText(m.x ? `${m.x.name}${m.x.units ? ` (${m.x.units})` : ""}` : "index", l + (W - l - r) / 2, H - 9);

  // ---- where the ECU is at the chart cursor
  if (cursor) {
    const fx = Math.max(0, Math.min(n - 1, cursor[0]));
    const x = l + (fx + 0.5) * cw;
    const cc = css("--cell-cursor") || fg;
    g.strokeStyle = cc; g.lineWidth = 1.5; g.setLineDash([4, 3]);
    g.beginPath(); g.moveTo(x, plotTop - 4); g.lineTo(x, barTop + barH); g.stroke(); g.setLineDash([]);
    const v = valueAt(m, fx), y = Y(v);
    g.beginPath(); g.arc(x, y, 5, 0, Math.PI * 2); g.fillStyle = css("--bg"); g.fill(); g.lineWidth = 2; g.strokeStyle = cc; g.stroke();
    const label = `cursor → ${fmtNum(v, m.decimals + 1)} ${m.units}`;
    g.font = ui(11.5, 600);
    const tw = g.measureText(label).width + 12;
    const bx = Math.max(l, Math.min(W - r - tw, x + 8));
    g.fillStyle = cc; g.fillRect(bx, plotTop + curveH + 3, tw, 18);
    g.fillStyle = textOn(cc); g.textAlign = "left";
    g.fillText(label, bx + 6, plotTop + curveH + 12.5);
  }
  return { l, cw, n, W, H };
}
