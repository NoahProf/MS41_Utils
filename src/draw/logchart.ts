import { findCol, lowerBound, prettyName, type Log } from "../lib/log.ts";
import { fmtNum } from "../lib/romdef.ts";
import { css, isDark, niceStep, num, setupCanvas, trunc, ui } from "./util.ts";

export const LANE = 62;
export const AXIS = 22;
export const GUT = 128;
/** gutter height per series when several channels share a graph */
export const SER_H = 30;

/** Decimals for a value without a known format: 6499 → 0, 112.5 → 1, 4.98 → 2 */
export const autoDec = (v: number, d?: number) => d ?? (Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 100 ? 1 : 2);

export { prettyName };

/** Colours for channels sharing one graph (first = accent). */
export function seriesColor(k: number): string {
  const dark = isDark();
  const pal = [css("--accent"), css("--accent2"), dark ? "#4cc38a" : "#1f8a5b", dark ? "#c08cf5" : "#7a3fc4", dark ? "#e8d25c" : "#8a7400", dark ? "#5cc8e8" : "#0b7896"];
  return pal[k % pal.length];
}

export interface LaneSpec {
  cols: number[];
  /** height in px set by the user (drag the lane's bottom edge); null/undefined = natural */
  h?: number | null;
  /** fixed scale; null/undefined = auto */
  min?: number | null;
  max?: number | null;
}
export interface LaneRect { y: number; h: number }

export interface LogDraw {
  log: Log | null;
  lanes: LaneSpec[];
  view: [number, number];
  cursor: number;
  pinned: boolean;
  drag: { x0: number; x1: number } | null;
  /** MAF saturation threshold for the red band */
  mafVolts?: number;
  emptyText?: string;
  /** samples cut out by data filters (dimmed) */
  mask?: Uint8Array | null;
  /** "×" (remove) or "✎" (edit) in the gutter corner */
  gutterIcon?: "×" | "✎";
  /** draw a dot at every sample (when they are far enough apart) */
  dots?: boolean;
  /** min / avg / max of the visible samples in each lane (default on) */
  stats?: boolean;
  /** lane highlighted as the drop target while dragging a lane onto it */
  dropLane?: number | null;
}

/** One colour per lane, so neighbouring channels are easy to tell apart. */
export const laneColor = (k: number) => seriesColor(k);

/** Natural height of a lane (no fixed chart height). */
export const LANE_MIN = 34;
export const laneH = (l: LaneSpec) => (l.h ? Math.max(LANE_MIN, l.h) : Math.max(LANE, 8 + l.cols.length * SER_H));

export function laneRects(lanes: LaneSpec[], fixedH?: number): LaneRect[] {
  const out: LaneRect[] = [];
  let y = AXIS;
  if (fixedH) {
    const tot = lanes.reduce((a, l) => a + laneH(l), 0) || 1;
    const avail = Math.max(40 * lanes.length, fixedH - AXIS - 4);
    for (const l of lanes) { const h = Math.max(40, Math.floor((laneH(l) / tot) * avail)); out.push({ y, h }); y += h; }
  } else for (const l of lanes) { const h = laneH(l); out.push({ y, h }); y += h; }
  return out;
}

const isKnockName = (n: string) => /knock/i.test(n);
const isWbName = (n: string) => /wideband|uego/i.test(n);
const isVmafName = (n: string) => /V_MAF/i.test(n);

export function drawLog(can: HTMLCanvasElement, W: number, d: LogDraw, fixedH?: number): LaneRect[] {
  const { log } = d;
  const panel = css("--panel");
  if (!log || !log.t.length || !d.lanes.length) {
    const H = fixedH ?? 80;
    const g = setupCanvas(can, W, H);
    g.fillStyle = panel; g.fillRect(0, 0, W, H);
    g.fillStyle = css("--muted"); g.textAlign = "center"; g.font = ui(13);
    g.fillText(d.emptyText ?? (!log ? "Open a RomRaider CSV log or record one in Live" : !log.t.length ? "Waiting for samples…" : "No channels — add a graph"), W / 2, H / 2);
    return [];
  }
  const rects = laneRects(d.lanes, fixedH);
  const last = rects[rects.length - 1];
  const H = fixedH ?? last.y + last.h + 4;
  const g = setupCanvas(can, W, H);
  const [t0, t1] = d.view;
  const pw = W - GUT - 10;
  const X = (t: number) => GUT + ((t - t0) / (t1 - t0 || 1)) * pw;
  const fg = css("--fg"), muted = css("--muted"), acc = css("--accent"), dang = css("--danger"), line = css("--line");
  g.fillStyle = panel; g.fillRect(0, 0, W, H);
  g.fillStyle = css("--sunken"); g.fillRect(GUT, AXIS, pw + 10, H - AXIS);

  // time axis
  g.fillStyle = muted; g.strokeStyle = line; g.textAlign = "center"; g.font = num(11);
  const st = niceStep((t1 - t0) / Math.max(2, pw / 90));
  for (let t = Math.ceil(t0 / st) * st; t <= t1; t += st) {
    const x = X(t);
    g.beginPath(); g.moveTo(x + 0.5, AXIS); g.lineTo(x + 0.5, H); g.stroke();
    g.fillText(fmtNum(t, st < 1 ? 1 : 0) + " s", x, AXIS / 2);
  }
  const n = log.t.length;
  const i0 = Math.max(0, lowerBound(log.t, t0) - 1);
  const i1 = Math.min(n - 1, lowerBound(log.t, t1) + 1);
  const tgCol = findCol(log, "afrT");

  d.lanes.forEach((lane, k) => {
    const { y: y0, h } = rects[k];
    const cols = lane.cols.map((ci) => log.cols[ci]).filter(Boolean);
    // lane separator
    g.strokeStyle = line; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, y0 + h + 0.5); g.lineTo(W, y0 + h + 0.5); g.stroke();
    if (!cols.length) return;
    const multi = cols.length > 1;

    // scales: channels with the same unit share one scale (AFR + AFR target), others get their own
    const units = cols.map((c) => prettyName(c.name).unit);
    const shared = multi && units.every((u) => u === units[0]);
    const autoRange = (dat: number[], name: string): [number, number] => {
      let lo = Infinity, hi = -Infinity;
      for (let i = i0; i <= i1; i++) { const v = dat[i]; if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
      if (isWbName(name)) { lo = Math.max(lo, 8); hi = Math.min(hi, 20); }
      if (isKnockName(name)) { hi = Math.max(hi, 0); lo = Math.min(lo, -1); }
      if (isVmafName(name)) hi = Math.max(hi, 5);
      return [lo, hi];
    };
    let ranges = cols.map((c) => autoRange(c.data, c.name));
    if (shared) { const lo = Math.min(...ranges.map((r) => r[0])), hi = Math.max(...ranges.map((r) => r[1])); ranges = ranges.map(() => [lo, hi]); }
    ranges = ranges.map(([lo, hi]) => {
      if (lane.min != null && isFinite(lane.min)) lo = lane.min;
      if (lane.max != null && isFinite(lane.max)) hi = lane.max;
      if (!isFinite(lo) || !isFinite(hi)) { lo = 0; hi = 1; }
      if (hi === lo) { hi += 1; lo -= 1; }
      return [lo, hi];
    });
    const Ymk = ([lo, hi]: [number, number]) => (v: number) => y0 + h - 6 - ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * (h - 16);

    // ---- gutter
    g.textAlign = "left";
    cols.forEach((c, s) => {
      const pn = prettyName(c.name);
      const v = c.data[d.cursor];
      const bad = (isKnockName(c.name) && v < 0) || (isVmafName(c.name) && v >= (d.mafVolts ?? 4.95));
      const valTxt = fmtNum(v, autoDec(v, c.decimals));
      const col = multi ? seriesColor(s) : muted;
      if (multi) {
        const sh = Math.min(SER_H, (h - 6) / cols.length);
        const yy = y0 + 4 + s * sh;
        g.fillStyle = seriesColor(s); g.fillRect(10, yy + 3, 3, sh - 8);
        if (sh >= 26) {
          g.fillStyle = col; g.font = ui(11.5, 600);
          g.fillText(trunc(g, pn.name, GUT - 40), 18, yy + 7);
          g.fillStyle = bad ? css("--danger-text") : fg; g.font = num(13, 600);
          g.fillText(valTxt, 18, yy + 20);
          const w = g.measureText(valTxt).width;
          g.fillStyle = muted; g.font = ui(10.5); g.fillText(trunc(g, pn.unit, GUT - 26 - w), 22 + w, yy + 20);
        } else {
          g.fillStyle = bad ? css("--danger-text") : fg; g.font = num(12, 600);
          const w = g.measureText(valTxt).width;
          g.fillText(valTxt, 18, yy + sh / 2);
          g.fillStyle = col; g.font = ui(11, 600); g.fillText(trunc(g, pn.name, GUT - 30 - w), 24 + w, yy + sh / 2);
        }
        return;
      }
      g.fillStyle = laneColor(k); g.fillRect(3, y0 + 4, 3, h - 8);
      if (h >= 56) {
        g.fillStyle = muted; g.font = ui(12, 500);
        g.fillText(trunc(g, pn.name, GUT - 26), 10, y0 + 13);
        g.fillStyle = bad ? css("--danger-text") : fg; g.font = num(16, 600);
        g.fillText(valTxt, 10, y0 + 33);
        g.fillStyle = muted; g.font = ui(11);
        g.fillText(trunc(g, pn.unit, GUT - 16), 10, y0 + 50);
      } else {
        const oneLine = h < 44;
        g.fillStyle = muted; g.font = ui(12, 500);
        g.fillText(trunc(g, pn.name, oneLine ? 50 : GUT - 26), 10, y0 + 12);
        g.fillStyle = bad ? css("--danger-text") : fg; g.font = num(oneLine ? 13 : 15, 600);
        const vy = oneLine ? y0 + 12 : y0 + h - 13;
        const vx = oneLine ? 64 : 10;
        g.fillText(valTxt, vx, vy);
        if (h >= 44) { const w = g.measureText(valTxt).width; g.fillStyle = muted; g.font = ui(11); g.fillText(trunc(g, pn.unit, GUT - 24 - w), 16 + w, vy); }
      }
    });
    if (d.gutterIcon) { g.textAlign = "right"; g.font = ui(13); g.fillStyle = muted; g.fillText(d.gutterIcon, GUT - 8, y0 + 12); }
    // range top-right (shared or single scale)
    {
      g.textAlign = "right"; g.font = num(11);
      const parts: string[] = [];
      if (d.stats !== false) {
        cols.forEach((c, si) => {
          let mn = Infinity, mx = -Infinity, sum = 0, cnt = 0;
          for (let i = i0; i <= i1; i++) {
            const t = log.t[i]; if (t < t0 || t > t1 || d.mask?.[i]) continue;
            const v = c.data[i]; if (!isFinite(v) || (isWbName(c.name) && (v < 7 || v > 20))) continue;
            if (v < mn) mn = v; if (v > mx) mx = v; sum += v; cnt++;
          }
          if (!cnt) return;
          const dec = Math.min(2, autoDec(mx, c.decimals));
          parts.push(`${multi ? prettyName(c.name).name + ": " : ""}min ${fmtNum(mn, dec)} · avg ${fmtNum(sum / cnt, dec)} · max ${fmtNum(mx, dec)}`);
          void si;
        });
      } else if (!multi || shared) parts.push(`${fmtNum(ranges[0][0], 1)} … ${fmtNum(ranges[0][1], 1)}`);
      if (lane.min != null || lane.max != null) parts.push("fixed scale");
      const txt = parts.join("   ");
      if (txt) {
        const w = g.measureText(txt).width + 10;
        g.fillStyle = panel; g.globalAlpha = 0.85; g.fillRect(W - 6 - w + 4, y0 + 2, w, 15); g.globalAlpha = 1;
        g.fillStyle = muted; g.fillText(txt, W - 6, y0 + 10);
      }
    }

    // ---- plot
    g.save();
    g.beginPath(); g.rect(GUT, y0, pw + 10, h); g.clip();
    cols.forEach((c, s) => {
      const dat = c.data;
      const Y = Ymk(ranges[s]);
      const color = multi ? seriesColor(s) : laneColor(k);
      const isKnock = isKnockName(c.name), isWb = isWbName(c.name), isVmaf = isVmafName(c.name);
      if (isVmaf) {
        const yb = Y(d.mafVolts ?? 4.95);
        g.fillStyle = css("--danger-bg"); g.fillRect(GUT, y0, pw + 10, yb - y0);
      }
      const [lo, hi] = ranges[s];
      if (s === 0 && lo < 0 && hi > 0) {
        g.strokeStyle = muted; g.setLineDash([3, 3]); g.lineWidth = 1;
        g.beginPath(); g.moveTo(GUT, Y(0) + 0.5); g.lineTo(W, Y(0) + 0.5); g.stroke(); g.setLineDash([]);
      }
      // AFR target dashed — only when the target isn't already its own series in this lane
      if (isWb && tgCol >= 0 && !lane.cols.includes(tgCol)) {
        const td = log.cols[tgCol].data;
        g.strokeStyle = muted; g.setLineDash([6, 4]); g.lineWidth = 1.2; g.beginPath();
        let on = false;
        for (let i = i0; i <= i1; i++) { const tv = td[i]; if (!isFinite(tv)) { on = false; continue; } const x = X(log.t[i]); if (on) g.lineTo(x, Y(tv)); else g.moveTo(x, Y(tv)); on = true; }
        g.stroke(); g.setLineDash([]);
      }
      if (isKnock) {
        g.fillStyle = dang;
        const bw = Math.max(2, pw / Math.max(1, i1 - i0) - 1);
        for (let i = i0; i <= i1; i++) { const kv = dat[i]; if (kv < 0) { const x = X(log.t[i]); g.fillRect(x - bw / 2, Y(0), bw, Y(kv) - Y(0)); } }
        g.strokeStyle = muted; g.lineWidth = 1; g.beginPath(); g.moveTo(GUT, Y(0) + 0.5); g.lineTo(W, Y(0) + 0.5); g.stroke();
        return;
      }
      g.strokeStyle = color; g.lineWidth = 1.5; g.beginPath();
      if (/AFR_Target|AFR target/i.test(c.name) && multi) g.setLineDash([6, 4]);
      if (i1 - i0 + 1 > pw * 2) {
        let col = -1, mn = 0, mx = 0, first = true;
        for (let i = i0; i <= i1; i++) {
          const v2 = dat[i]; if (!isFinite(v2)) continue;
          const px = Math.floor(X(log.t[i]));
          if (px !== col) {
            if (col >= 0) { if (first) { g.moveTo(col, Y(mn)); first = false; } g.lineTo(col, Y(mn)); g.lineTo(col, Y(mx)); }
            col = px; mn = mx = v2;
          } else { if (v2 < mn) mn = v2; if (v2 > mx) mx = v2; }
        }
        if (col >= 0) { g.lineTo(col, Y(mn)); g.lineTo(col, Y(mx)); }
      } else {
        let on = false;
        for (let i = i0; i <= i1; i++) { const v2 = dat[i]; if (!isFinite(v2)) { on = false; continue; } const x = X(log.t[i]), y = Y(v2); if (on) g.lineTo(x, y); else g.moveTo(x, y); on = true; }
      }
      g.stroke(); g.setLineDash([]);
      // light fill under a single line makes the shape easier to read
      if (!multi && i1 - i0 + 1 <= pw * 2) {
        g.save(); g.globalAlpha = 0.09; g.fillStyle = color; g.beginPath();
        let first = -1, lastX = 0;
        for (let i = i0; i <= i1; i++) { const v2 = dat[i]; if (!isFinite(v2)) continue; const x = X(log.t[i]); if (first < 0) { g.moveTo(x, y0 + h); first = i; } g.lineTo(x, Y(v2)); lastX = x; }
        if (first >= 0) { g.lineTo(lastX, y0 + h); g.closePath(); g.fill(); }
        g.restore();
      }
      if (d.dots && i1 - i0 + 1 <= pw / 2.5) {
        g.fillStyle = color;
        for (let i = i0; i <= i1; i++) { const v2 = dat[i]; if (!isFinite(v2)) continue; g.beginPath(); g.arc(X(log.t[i]), Y(v2), 2.1, 0, Math.PI * 2); g.fill(); }
      }
      if (isVmaf) {
        g.strokeStyle = dang; g.lineWidth = 2; g.beginPath();
        let on = false;
        for (let i = i0; i <= i1; i++) { const v2 = dat[i]; if (!(v2 >= (d.mafVolts ?? 4.95))) { on = false; continue; } const x = X(log.t[i]), y = Y(v2); if (on) g.lineTo(x, y); else g.moveTo(x, y); on = true; }
        g.stroke();
      }
    });
    g.restore();
  });

  if (d.dropLane != null && rects[d.dropLane]) {
    const r = rects[d.dropLane];
    g.strokeStyle = acc; g.lineWidth = 2; g.setLineDash([5, 3]);
    g.strokeRect(2, r.y + 1, W - 4, r.h - 2); g.setLineDash([]);
    g.fillStyle = acc; g.font = ui(12, 600); g.textAlign = "center";
    g.fillText("drop to share this lane", GUT + pw / 2, r.y + r.h / 2);
  }
  // samples cut out by data filters: dim them
  if (d.mask) {
    g.save();
    g.beginPath(); g.rect(GUT, AXIS, pw + 10, H - AXIS); g.clip();
    const edge = (i: number) => (i <= 0 ? X(log.t[0]) : i >= n ? X(log.t[n - 1]) : X((log.t[i - 1] + log.t[i]) / 2));
    const strip = css("--line-strong");
    let st0 = -1;
    for (let i = i0; i <= i1 + 1; i++) {
      const on = i <= i1 && d.mask[i] === 1;
      if (on && st0 < 0) st0 = i;
      if (!on && st0 >= 0) {
        const a = edge(st0), b = edge(i), w = Math.max(1, b - a);
        g.globalAlpha = 0.55; g.fillStyle = panel; g.fillRect(a, AXIS, w, H - AXIS);
        g.globalAlpha = 1; g.fillStyle = strip; g.fillRect(a, AXIS, w, 4);
        st0 = -1;
      }
    }
    g.globalAlpha = 1;
    g.restore();
  }

  // markers
  for (const mk of log.markers || []) {
    if (mk.t < t0 || mk.t > t1) continue;
    const x = X(mk.t);
    g.strokeStyle = css("--accent2"); g.setLineDash([3, 3]); g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(x + 0.5, AXIS); g.lineTo(x + 0.5, H); g.stroke(); g.setLineDash([]);
    g.fillStyle = css("--accent2"); g.font = ui(11, 600); g.textAlign = "left";
    g.fillText("⚑ " + mk.label, x + 4, AXIS + 9);
  }
  // cursor
  const cx = X(log.t[d.cursor] ?? t0);
  if (cx >= GUT && cx <= W) {
    g.strokeStyle = acc; g.lineWidth = 2;
    g.beginPath(); g.moveTo(cx, AXIS); g.lineTo(cx, H); g.stroke();
    if (d.pinned) {
      const label = `pinned ${fmtNum(log.t[d.cursor], 2)} s`;
      g.font = ui(11, 600);
      const w = g.measureText(label).width + 12;
      const bx = Math.min(cx, W - w - 2);
      g.fillStyle = acc; g.fillRect(bx, 1, w, AXIS - 3);
      g.fillStyle = "#fff"; g.textAlign = "left"; g.fillText(label, bx + 6, AXIS / 2);
    }
  }
  if (d.drag) {
    g.fillStyle = acc; g.globalAlpha = 0.15;
    const a = Math.min(d.drag.x0, d.drag.x1), b = Math.max(d.drag.x0, d.drag.x1);
    g.fillRect(a, AXIS, b - a, H - AXIS); g.globalAlpha = 1;
  }
  return rects;
}

/** Timeline strip: whole log (RPM line, throttle fill), cut-out samples, knock ticks, zoom window, cursor. */
export const TL_AXIS = 14;
export function drawTimeline(can: HTMLCanvasElement, W: number, H: number, log: Log | null, view: [number, number], cursor: number, mask?: Uint8Array | null, pulls?: { n: number; t0: number; t1: number }[]) {
  const g = setupCanvas(can, W, H);
  g.fillStyle = css("--sunken"); g.fillRect(0, 0, W, H);
  if (!log || log.t.length < 2) return;
  const n = log.t.length;
  const t0 = log.t[0], t1 = log.t[n - 1];
  const X = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W;
  const PH = H - TL_AXIS; // plot height
  // cut-out samples (data filters)
  if (mask) {
    g.fillStyle = css("--nodata-b") || css("--panel2"); g.globalAlpha = 0.6;
    for (let i = 0; i < n; i++) {
      if (!mask[i]) continue;
      let j = i; while (j + 1 < n && mask[j + 1]) j++;
      const a = X(log.t[i]), b = X(log.t[Math.min(n - 1, j + 1)]);
      g.fillRect(a, 0, Math.max(1, b - a), PH);
      i = j;
    }
    g.globalAlpha = 1;
  }
  // full-throttle pulls: tinted band + numbered bar at the bottom of the plot
  if (pulls?.length) {
    const c2 = css("--accent2");
    for (const p of pulls) {
      const a = X(p.t0), b = Math.max(a + 2, X(p.t1));
      g.fillStyle = c2; g.globalAlpha = 0.1; g.fillRect(a, 0, b - a, PH); g.globalAlpha = 0.9;
      g.fillRect(a, PH - 3, b - a, 3); g.globalAlpha = 1;
      if (b - a > 16) { g.font = num(9.5, 600); g.textAlign = "left"; g.fillStyle = c2; g.fillText(String(p.n), a + 3, PH - 10); }
    }
  }
  const step = Math.max(1, Math.floor(n / (W * 2)));
  const range = (ci: number): [number, number] => {
    let lo = Infinity, hi = -Infinity;
    for (const v of log.cols[ci].data) if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    return [lo, hi];
  };
  const line = (ci: number, lo: number, hi: number, fill: boolean) => {
    const d = log.cols[ci].data;
    const Y = (v: number) => PH - 2 - ((v - lo) / (hi - lo || 1)) * (PH - 10);
    g.beginPath();
    let on = false, xs = 0, xl = 0;
    for (let i = 0; i < n; i += step) {
      const v = d[i];
      if (!isFinite(v)) continue;
      const x = X(log.t[i]);
      if (on) g.lineTo(x, Y(v)); else { g.moveTo(x, Y(v)); xs = x; on = true; }
      xl = x;
    }
    if (!on) return;
    if (fill) { g.lineTo(xl, PH); g.lineTo(xs, PH); g.closePath(); g.fill(); } else g.stroke();
  };
  const tps = findCol(log, "tps");
  if (tps >= 0) { g.fillStyle = css("--accent"); g.globalAlpha = 0.18; line(tps, 0, Math.max(100, range(tps)[1]), true); g.globalAlpha = 1; }
  const rpm = findCol(log, "rpm") >= 0 ? findCol(log, "rpm") : 0;
  if (log.cols[rpm]) { g.strokeStyle = css("--fg"); g.globalAlpha = 0.7; g.lineWidth = 1; const [lo, hi] = range(rpm); line(rpm, Math.min(0, lo), hi, false); g.globalAlpha = 1; }
  const kc = findCol(log, "knock");
  if (kc >= 0) { g.fillStyle = css("--danger"); for (let i = 0; i < n; i++) if (log.cols[kc].data[i] < 0) g.fillRect(X(log.t[i]) - 1, 0, 2, 8); }
  // time axis
  g.fillStyle = css("--panel"); g.fillRect(0, PH, W, TL_AXIS);
  const ts = niceStep((t1 - t0) / Math.max(2, W / 90));
  g.font = num(10); g.fillStyle = css("--muted"); g.textAlign = "center";
  for (let t = Math.ceil(t0 / ts) * ts; t <= t1; t += ts) {
    const x = X(t);
    g.fillRect(x, PH, 1, 3);
    if (x > 16 && x < W - 16) g.fillText(`${fmtNum(t, ts < 1 ? 1 : 0)} s`, x, PH + TL_AXIS / 2 + 1);
  }
  // zoom window: dim outside, frame and grips
  const a = X(view[0]), b = Math.max(a + 3, X(view[1]));
  g.fillStyle = css("--bg"); g.globalAlpha = 0.55;
  g.fillRect(0, 0, a, PH); g.fillRect(b, 0, W - b, PH); g.globalAlpha = 1;
  g.fillStyle = css("--accent-bg"); g.fillRect(a, 0, b - a, PH);
  g.strokeStyle = css("--accent"); g.lineWidth = 1.5; g.strokeRect(a + 0.75, 0.75, b - a - 1.5, PH - 1.5);
  g.fillStyle = css("--accent");
  for (const x of [a, b]) g.fillRect(x - 2, PH / 2 - 9, 4, 18);
  const cx = X(log.t[cursor] ?? t0);
  g.fillStyle = css("--fg"); g.fillRect(cx - 0.75, 0, 1.5, PH);
}
