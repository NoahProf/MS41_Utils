// Small Δ map for the Compare overview: blue = less in B, orange = more, stronger = bigger change.
import { css, mixHex, setupCanvas } from "./util.ts";

/** Cell colour for a change of `d` (any unit) when the biggest change is `max`. */
export function deltaFill(d: number, max: number, panel = css("--panel"), less = css("--accent"), more = css("--accent2")): string {
  if (!isFinite(d) || d === 0 || !(max > 0)) return panel;
  const t = 0.25 + 0.75 * Math.min(1, Math.abs(d) / max);
  return mixHex(panel.startsWith("#") ? panel : "#13171e", d < 0 ? less : more, t);
}

/** `d` per cell (row-major, NaN or 0 = unchanged). Rows are drawn top = first row, like the grid. */
export function drawDeltaMini(can: HTMLCanvasElement, w: number, h: number, sx: number, sy: number, d: ArrayLike<number>) {
  const g = setupCanvas(can, w, h);
  const panel = css("--panel"), less = css("--accent"), more = css("--accent2"), line = css("--line");
  g.fillStyle = css("--sunken"); g.fillRect(0, 0, w, h);
  let max = 0;
  for (let k = 0; k < d.length; k++) if (isFinite(d[k])) max = Math.max(max, Math.abs(d[k]));
  const cw = w / sx, ch = h / sy;
  for (let y = 0; y < sy; y++)
    for (let x = 0; x < sx; x++) {
      const v = d[y * sx + x];
      g.fillStyle = deltaFill(v, max, panel, less, more);
      g.fillRect(x * cw, y * ch, Math.ceil(cw), Math.ceil(ch));
    }
  if (cw >= 6 && ch >= 6) {
    g.strokeStyle = line; g.lineWidth = 0.5;
    for (let x = 1; x < sx; x++) { g.beginPath(); g.moveTo(x * cw, 0); g.lineTo(x * cw, h); g.stroke(); }
    for (let y = 1; y < sy; y++) { g.beginPath(); g.moveTo(0, y * ch); g.lineTo(w, y * ch); g.stroke(); }
  }
}
