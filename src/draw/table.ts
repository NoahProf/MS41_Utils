import { fmtNum, type TableModel } from "../lib/romdef.ts";
import { norm, type Sel } from "../lib/tableops.ts";
import type { OverlayData } from "./overlay.ts";
import { afrFill, coverFill, css, hatch, heat, hitsFill, knockFill, mixHex, num, setupCanvas, textOn, ui } from "./util.ts";
import { deltaFill } from "./deltamini.ts";

export interface TableGeom {
  lw: number; // row header width
  top: number; // y of first cell row
  cw: number;
  ch: number;
  sx: number;
  sy: number;
  W: number;
  H: number;
}

export interface TableDrawOpts {
  overlay: OverlayData | null;
  cursor: [number, number] | null;
  selection: Sel | null;
  changed: Set<number>;
  jumps: Set<number>;
  hover: [number, number] | null;
  /** original values → diff view */
  diff: number[] | null;
  /** diff view: Δ in % of the original instead of absolute */
  diffPct?: boolean;
  /** small map without numbers (Live) */
  mini?: { w: number; h: number };
  /** fill this box, with numbers when cells are big enough (Live drive view) */
  fit?: { w: number; h: number };
}

export function drawTable(can: HTMLCanvasElement, m: TableModel, o: TableDrawOpts): TableGeom {
  const ov = o.overlay;
  const statOn = !!ov && ov.kind !== "none" && !!ov.stat;
  const mini = o.mini;
  const fit = mini ? undefined : o.fit;
  const g0 = can.getContext("2d")!;
  g0.font = num(12, 600);
  const tw = (s: string) => g0.measureText(s).width;
  let labels = m.values.map((v) => fmtNum(v, m.decimals));
  const xl = m.x ? m.x.labels : [...Array(m.sx)].map((_, i) => String(i));
  const yl = m.kind === "3D" ? (m.y ? m.y.labels : [...Array(m.sy)].map((_, i) => String(i))) : [m.units || "value"];
  const AX = mini ? 0 : 20; // axis title row
  const HD = mini ? 14 : 22; // column header row
  let cw: number, ch: number, lw: number;
  let fs = 12; // cell value font size
  if (fit) {
    g0.font = num(12, 400);
    lw = Math.ceil(Math.max(44, ...yl.map(tw)) + 14);
    cw = Math.max(6, (fit.w - lw - 2) / m.sx);
    ch = Math.max(6, (fit.h - AX - HD - 2) / m.sy);
    let widest = Math.max(...labels.map(tw), tw("-2.25")) / 12; // width per px of font size
    fs = Math.min(20, ch * 0.5, (cw - 4) / Math.max(1, widest));
    // narrow cells: drop decimals until the numbers are readable again (13.87 → 13.9 → 14)
    for (let dec = m.decimals - 1; fs < 9 && dec >= 0; dec--) {
      labels = m.values.map((v) => fmtNum(v, dec));
      widest = Math.max(...labels.map(tw), tw("-2.2")) / 12;
      fs = Math.min(20, ch * 0.5, (cw - 4) / Math.max(1, widest));
    }
  } else if (mini) {
    lw = 30;
    cw = Math.max(4, (mini.w - lw - 2) / m.sx);
    ch = Math.max(4, (mini.h - HD - 2) / m.sy);
  } else {
    g0.font = num(12, 400);
    // overlay mode shows short stat values instead of table values → narrower cells
    const content = statOn ? ["-2.25", "+10.0", "9999"] : labels;
    cw = Math.ceil(Math.max(39, ...content.map(tw), ...xl.map(tw)) + 8);
    ch = 29;
    lw = Math.ceil(Math.max(56, ...yl.map(tw)) + 18);
  }
  const top = AX + HD;
  const W = Math.ceil(lw + m.sx * cw + 2);
  const H = Math.ceil(top + m.sy * ch + 2);
  const g = setupCanvas(can, W, H);

  const fg = css("--fg"), muted = css("--muted"), acc = css("--accent"), mod = css("--accent2"), bg = css("--bg");
  const panel = css("--panel"), raised = css("--panel2"), gridLine = css("--grid-line");
  g.fillStyle = panel;
  g.fillRect(0, 0, W, H);

  // ---- headers
  const hx = o.hover?.[0], hy = o.hover?.[1];
  if (!mini) {
    g.fillStyle = muted;
    g.font = ui(12, 600);
    g.textAlign = "left";
    g.fillText(m.x ? `${m.x.name || "X"}${m.x.units ? ` (${m.x.units})` : ""} →` : "", lw, AX / 2 + 1);
    g.fillText(m.kind === "3D" && m.y ? `${shortAxis(m.y.name)} ↓` : "", 4, AX + HD / 2);
  }
  g.font = mini ? num(9) : num(12);
  g.textAlign = "center";
  const xStep = mini ? Math.ceil(m.sx / 5) : fit ? Math.max(1, Math.ceil((Math.max(...xl.map(tw)) + 6) / cw)) : 1;
  for (let x = 0; x < m.sx; x++) {
    if (x % xStep) continue;
    const X = lw + x * cw;
    if (x === hx) { g.fillStyle = raised; g.fillRect(X, AX, cw, HD); g.font = num(12, 700); }
    g.fillStyle = x === hx ? fg : muted;
    g.fillText(xl[x], X + cw / 2, AX + HD / 2);
    if (x === hx) g.font = num(12);
  }
  g.textAlign = "right";
  const yStep = mini ? Math.ceil(m.sy / 5) : fit ? Math.max(1, Math.ceil(16 / ch)) : 1;
  for (let y = 0; y < m.sy; y++) {
    if (y % yStep) continue;
    const Y = top + y * ch;
    if (y === hy) { g.fillStyle = raised; g.fillRect(0, Y, lw - 2, ch); g.font = num(12, 700); }
    g.fillStyle = y === hy ? fg : muted;
    g.fillText(yl[y], lw - 8, Y + ch / 2);
    if (y === hy) g.font = mini ? num(9) : num(12);
  }

  // ---- value range
  let lo = Infinity, hi = -Infinity;
  for (const v of m.values) if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const normv = (v: number) => (hi > lo ? (v - lo) / (hi - lo) : 0.5);
  let hitMax = 1;
  if (statOn && ov!.kind === "hits") for (const v of ov!.stat!) if (isFinite(v)) hitMax = Math.max(hitMax, v);
  // generic statistic (e.g. mean of RPM): colour by the statistic's own range, not the table's values
  let slo = Infinity, shi = -Infinity;
  if (statOn && ov!.kind === "generic") for (let k = 0; k < ov!.stat!.length; k++) { const v = ov!.stat![k]; if (isFinite(v) && ov!.cnt?.[k]) { slo = Math.min(slo, v); shi = Math.max(shi, v); } }
  const norms = (v: number) => (shi > slo ? (v - slo) / (shi - slo) : 0.5);

  // ---- cells
  const modFill = mixHex(panel.startsWith("#") ? panel : "#13171e", mod.startsWith("#") ? mod : "#f0a23b", 0.28);
  // diff view: colour by sign and size (blue = less, orange = more than the other value)
  const dval = (k: number) => { const d = m.values[k] - o.diff![k]; return o.diffPct ? (Math.abs(o.diff![k]) > 1e-9 ? (d / Math.abs(o.diff![k])) * 100 : NaN) : d; };
  let dmax = 0;
  if (o.diff) for (const k of o.changed) { const v = dval(k); if (isFinite(v)) dmax = Math.max(dmax, Math.abs(v)); }
  const dDec = Math.min(m.decimals, fit && cw < 46 ? Math.max(0, m.decimals - 1) : m.decimals);
  for (let y = 0; y < m.sy; y++)
    for (let x = 0; x < m.sx; x++) {
      const k = y * m.sx + x;
      const X = lw + x * cw, Y = top + y * ch;
      const isMod = o.changed.has(k);
      let fill: string;
      let text = labels[k];
      let dim = false;
      if (statOn) {
        const sv = ov!.stat![k];
        const n = ov!.cnt ? ov!.cnt[k] : 0;
        if (!n) { hatch(g, X, Y, cw, ch); fill = ""; text = ""; }
        else if (ov!.kind === "knock") { fill = knockFill(sv); text = sv < 0 ? sv.toFixed(2) : ""; }
        else if (ov!.kind === "afr") { fill = afrFill(sv); text = isFinite(sv) ? (sv > 0 ? "+" : "") + sv.toFixed(1) : ""; }
        else if (ov!.kind === "hits") { fill = ov!.hitTarget ? coverFill(n, ov!.hitTarget) : hitsFill(sv, hitMax); text = String(n); }
        else { fill = heat(norms(sv)); text = isFinite(sv) ? fmtNum(sv, 2) : ""; }
      } else if (o.diff) {
        const d = m.values[k] - o.diff[k];
        // same as the BIN compare list: Δ in % of |other value| (keeps the sign right for negative timing)
        const pct = Math.abs(o.diff[k]) > 1e-9 ? (d / Math.abs(o.diff[k])) * 100 : NaN;
        if (isMod) { fill = deltaFill(dval(k), dmax, panel, acc, mod) || modFill; text = o.diffPct ? (isFinite(pct) ? (pct > 0 ? "+" : "") + pct.toFixed(Math.abs(pct) < 10 ? 1 : 0) : "—") : (d > 0 ? "+" : "") + fmtNum(d, dDec); }
        else { fill = raised; text = "0"; dim = true; }
      } else fill = heat(normv(m.values[k]));
      if (fill) { g.fillStyle = fill; g.fillRect(X, Y, cw, ch); }
      g.strokeStyle = gridLine;
      g.lineWidth = 1;
      g.strokeRect(X + 0.5, Y + 0.5, cw, ch);
      if (!mini && text && fs >= 8) {
        g.textAlign = "center";
        g.font = num(fs, isMod || (statOn && ov!.kind === "knock") ? 600 : 400);
        g.fillStyle = fill ? textOn(fill) : muted;
        if (dim) g.globalAlpha = 0.4;
        g.fillText(text, X + cw / 2, Y + ch / 2 + 0.5);
        g.globalAlpha = 1;
      }
      if (isMod && !mini) {
        g.fillStyle = mod;
        g.beginPath(); g.moveTo(X + cw - 9, Y + 1); g.lineTo(X + cw - 1, Y + 1); g.lineTo(X + cw - 1, Y + 9); g.fill();
      }
      if (o.jumps.has(k) && !statOn && !mini) {
        g.strokeStyle = mod; g.lineWidth = 1.6;
        g.beginPath(); g.arc(X + 6, Y + ch - 6, 2.6, 0, Math.PI * 2); g.stroke();
      }
    }

  // ---- trace
  const px = (p: [number, number]): [number, number] => [lw + (p[0] + 0.5) * cw, top + (p[1] + 0.5) * ch];
  if (ov && ov.pts.length && (!statOn || ov.pts.length < 4000)) {
    const trace = css("--trace");
    if (ov.pts.length < 3000) {
      g.strokeStyle = trace; g.lineWidth = 1; g.globalAlpha = statOn ? 0.35 : 0.55;
      g.beginPath();
      ov.pts.forEach((p, i) => { const [a, b] = px(p); if (i) g.lineTo(a, b); else g.moveTo(a, b); });
      g.stroke(); g.globalAlpha = 1;
    }
    if (!statOn) for (const p of ov.pts) {
      const [a, b] = px(p);
      g.beginPath(); g.arc(a, b, mini ? 1.4 : 1.9, 0, Math.PI * 2);
      g.fillStyle = fg; g.fill();
      g.lineWidth = 0.8; g.strokeStyle = bg; g.stroke();
    }
  }

  // ---- selection
  if (o.selection && !mini) {
    const s = norm(o.selection);
    const x0 = lw + s.x0 * cw, y0 = top + s.y0 * ch, w = (s.x1 - s.x0 + 1) * cw, h = (s.y1 - s.y0 + 1) * ch;
    g.fillStyle = css("--sel-fill"); g.fillRect(x0, y0, w, h);
    g.strokeStyle = bg; g.lineWidth = 4; g.strokeRect(x0 + 1, y0 + 1, w - 2, h - 2);
    g.strokeStyle = acc; g.lineWidth = 2; g.strokeRect(x0 + 1, y0 + 1, w - 2, h - 2);
    g.fillStyle = acc; g.fillRect(x0 + w - 6, y0 + h - 6, 8, 8);
    g.strokeStyle = bg; g.lineWidth = 1; g.strokeRect(x0 + w - 6 + 0.5, y0 + h - 6 + 0.5, 7, 7);
  }
  // ---- hover
  if (o.hover && !mini) {
    const [x, y] = o.hover;
    g.strokeStyle = fg; g.lineWidth = 2;
    g.strokeRect(lw + x * cw + 2, top + y * ch + 2, cw - 3, ch - 3);
  }
  // ---- log cursor
  if (o.cursor) {
    const [a, b] = px(o.cursor);
    g.strokeStyle = acc; g.lineWidth = 1; g.globalAlpha = 0.8;
    g.beginPath(); g.moveTo(a + 0.5, top); g.lineTo(a + 0.5, top + m.sy * ch); g.moveTo(lw, b + 0.5); g.lineTo(lw + m.sx * cw, b + 0.5); g.stroke();
    g.globalAlpha = 1;
    const cx = Math.round(o.cursor[0]), cy = Math.round(o.cursor[1]);
    if (fit) { g.strokeStyle = bg; g.lineWidth = 6; g.strokeRect(lw + cx * cw + 1.5, top + cy * ch + 1.5, cw - 2, ch - 2); }
    g.setLineDash(fit ? [] : [4, 2]); g.strokeStyle = css("--cell-cursor"); g.lineWidth = fit ? 3 : 2;
    g.strokeRect(lw + cx * cw + 1, top + cy * ch + 1, cw - 1, ch - 1);
    g.setLineDash([]);
    g.beginPath(); g.arc(a, b, mini ? 3.5 : fit ? 8 : 4.5, 0, Math.PI * 2);
    g.fillStyle = acc; g.fill(); g.lineWidth = 1.5; g.strokeStyle = bg; g.stroke();
  }
  return { lw, top, cw, ch, sx: m.sx, sy: m.sy, W, H };
}

function shortAxis(n: string) {
  return /engine speed|rpm/i.test(n) ? "RPM" : n.length > 10 ? n.slice(0, 10) + "…" : n;
}

export function cellAt(geo: TableGeom, x: number, y: number, clamp = false): [number, number] | null {
  let cx = Math.floor((x - geo.lw) / geo.cw);
  let cy = Math.floor((y - geo.top) / geo.ch);
  if (clamp) {
    cx = Math.max(0, Math.min(geo.sx - 1, cx));
    cy = Math.max(0, Math.min(geo.sy - 1, cy));
  }
  if (cx < 0 || cy < 0 || cx >= geo.sx || cy >= geo.sy) return null;
  return [cx, cy];
}
