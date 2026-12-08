// Compare chart: one lane per channel, segment A (before) and B (after) on top of each other.
import { valueAt, type Series } from "../lib/compare.ts";
import { fmtNum } from "../lib/romdef.ts";
import { autoDec } from "./logchart.ts";
import { css, niceStep, num, setupCanvas, trunc, ui } from "./util.ts";

export const CMP_GUT = 168;
const AXIS = 22;

export interface CmpLane { name: string; unit: string; dec?: number; a: Series; b: Series; knock?: boolean; wb?: boolean }
export interface CmpDraw {
  lanes: CmpLane[];
  /** x range shown */
  xr: [number, number];
  xUnit: string;
  /** hovered x (in x units) */
  hover: number | null;
  emptyText?: string;
}
export interface CmpGeom { l: number; pw: number; xr: [number, number] }

export const colorA = () => css("--accent2");
export const colorB = () => css("--accent");

export function drawCompare(can: HTMLCanvasElement, W: number, H: number, d: CmpDraw): CmpGeom {
  const g = setupCanvas(can, W, H);
  const panel = css("--panel"), muted = css("--muted"), fg = css("--fg"), line = css("--line");
  g.fillStyle = panel; g.fillRect(0, 0, W, H);
  const pw = W - CMP_GUT - 12;
  const geo: CmpGeom = { l: CMP_GUT, pw, xr: d.xr };
  if (!d.lanes.length || !(d.xr[1] > d.xr[0])) {
    g.fillStyle = muted; g.font = ui(13); g.textAlign = "center";
    g.fillText(d.emptyText ?? "Nothing to compare", W / 2, H / 2);
    return geo;
  }
  const [x0, x1] = d.xr;
  const X = (x: number) => CMP_GUT + ((x - x0) / (x1 - x0)) * pw;
  g.fillStyle = css("--sunken"); g.fillRect(CMP_GUT, AXIS, pw + 12, H - AXIS);
  // x axis
  g.strokeStyle = line; g.lineWidth = 1; g.fillStyle = muted; g.font = num(11); g.textAlign = "center";
  const st = niceStep((x1 - x0) / Math.max(2, pw / 90));
  for (let x = Math.ceil(x0 / st) * st; x <= x1 + 1e-9; x += st) {
    const px = X(x);
    g.beginPath(); g.moveTo(px + 0.5, AXIS); g.lineTo(px + 0.5, H); g.stroke();
    g.fillText(fmtNum(x, st < 1 ? 1 : 0) + (d.xUnit ? " " + d.xUnit : ""), px, AXIS / 2);
  }
  const lh = Math.max(56, Math.floor((H - AXIS) / d.lanes.length));
  const cA = colorA(), cB = colorB();
  d.lanes.forEach((ln, k) => {
    const y0 = AXIS + k * lh, h = lh;
    g.strokeStyle = line; g.beginPath(); g.moveTo(0, y0 + h + 0.5); g.lineTo(W, y0 + h + 0.5); g.stroke();
    // range over both segments within the x window
    let lo = Infinity, hi = -Infinity;
    for (const s of [ln.a, ln.b]) for (let i = 0; i < s.x.length; i++) {
      if (s.x[i] < x0 || s.x[i] > x1) continue;
      const v = s.y[i];
      if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
    }
    if (ln.wb) { lo = Math.max(lo, 9); hi = Math.min(hi, 18); }
    if (ln.knock) { hi = Math.max(hi, 0); lo = Math.min(lo, -1); }
    if (!isFinite(lo) || !isFinite(hi)) { lo = 0; hi = 1; }
    if (hi === lo) { hi += 1; lo -= 1; }
    const pad = (hi - lo) * 0.06;
    lo -= pad; hi += pad;
    const Y = (v: number) => y0 + h - 5 - ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * (h - 12);
    if (lo < 0 && hi > 0) { g.strokeStyle = muted; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(CMP_GUT, Y(0) + 0.5); g.lineTo(W, Y(0) + 0.5); g.stroke(); g.setLineDash([]); }
    // lines
    g.save(); g.beginPath(); g.rect(CMP_GUT, y0, pw + 12, h); g.clip();
    for (const [s, col, w] of [[ln.a, cA, 1.6], [ln.b, cB, 2]] as const) {
      g.strokeStyle = col; g.lineWidth = w; g.beginPath();
      let on = false;
      for (let i = 0; i < s.x.length; i++) {
        const v = s.y[i];
        if (!isFinite(v) || (ln.wb && (v < 9 || v > 18))) { on = false; continue; }
        const px = X(s.x[i]), py = Y(v);
        if (on) g.lineTo(px, py); else g.moveTo(px, py);
        on = true;
      }
      g.stroke();
    }
    g.restore();
    // gutter: name, A / B / Δ at the hover (or nothing)
    g.textAlign = "left";
    g.fillStyle = muted; g.font = ui(12, 600);
    g.fillText(trunc(g, ln.name + (ln.unit ? ` (${ln.unit})` : ""), CMP_GUT - 16), 10, y0 + 12);
    g.textAlign = "right"; g.font = num(10.5); g.fillText(`${fmtNum(lo + pad, 1)} … ${fmtNum(hi - pad, 1)}`, W - 6, y0 + 10);
    g.textAlign = "left";
    if (d.hover != null && h >= 50) {
      const va = valueAt(ln.a, d.hover), vb = valueAt(ln.b, d.hover);
      const f = (v: number) => (isFinite(v) ? fmtNum(v, autoDec(v, ln.dec)) : "—");
      const rowY = y0 + 30;
      g.font = num(13, 600);
      g.fillStyle = cA; g.fillText("A " + f(va), 10, rowY);
      g.fillStyle = cB; g.fillText("B " + f(vb), 10 + (CMP_GUT - 16) / 2, rowY);
      if (isFinite(va) && isFinite(vb) && h >= 56) {
        const dd = vb - va;
        g.fillStyle = fg; g.font = num(11.5);
        g.fillText(`Δ ${dd > 0 ? "+" : dd < 0 ? "−" : ""}${fmtNum(Math.abs(dd), autoDec(dd, ln.dec))}`, 10, rowY + 17);
      }
    }
  });
  if (d.hover != null && d.hover >= x0 && d.hover <= x1) {
    const px = X(d.hover);
    g.strokeStyle = fg; g.globalAlpha = 0.6; g.lineWidth = 1;
    g.beginPath(); g.moveTo(px + 0.5, AXIS); g.lineTo(px + 0.5, H); g.stroke(); g.globalAlpha = 1;
    const label = fmtNum(d.hover, d.xUnit === "rpm" ? 0 : 2) + " " + d.xUnit;
    g.font = ui(11, 600);
    const w = g.measureText(label).width + 12;
    const bx = Math.min(px, W - w - 2);
    g.fillStyle = fg; g.fillRect(bx, 1, w, AXIS - 3);
    g.fillStyle = panel; g.textAlign = "left"; g.fillText(label, bx + 6, AXIS / 2);
  }
  return geo;
}
