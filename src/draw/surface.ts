// 3D surface of a table: orthographic projection, drag to rotate, painter's algorithm.
// X axis (columns, e.g. load) runs left→right, Y axis (rows, e.g. RPM) runs into the screen,
// height = table value. Modified cells are outlined, the log cursor is a dot on the surface.
import { fmtNum, type TableModel } from "../lib/romdef.ts";
import { css, heat, num, setupCanvas, ui } from "./util.ts";

export interface SurfaceView { yaw: number; pitch: number }
export const DEFAULT_SURFACE: SurfaceView = { yaw: -0.65, pitch: 0.62 };

export interface SurfaceOpts {
  view: SurfaceView;
  changed: Set<number>;
  selected: Set<number>;
  /** fractional cell position of the log cursor */
  cursor: [number, number] | null;
}

interface P3 { x: number; y: number; z: number }

export function drawSurface(can: HTMLCanvasElement, W: number, H: number, m: TableModel, o: SurfaceOpts) {
  const g = setupCanvas(can, W, H);
  g.fillStyle = css("--panel"); g.fillRect(0, 0, W, H);
  const sx = m.sx, sy = m.sy;
  if (sx < 2 || sy < 2) return;
  let lo = Infinity, hi = -Infinity;
  for (const v of m.values) if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  if (!isFinite(lo)) return;
  const span = hi > lo ? hi - lo : 1;
  const nv = (v: number) => (v - lo) / span;
  // model space: x, y in [-1, 1], z in [0, 0.9]
  const P = (cx: number, cy: number, v: number): P3 => ({ x: (cx / (sx - 1)) * 2 - 1, y: (cy / (sy - 1)) * 2 - 1, z: nv(v) * 0.9 });
  const { yaw, pitch } = o.view;
  const cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  // rotate around z (yaw), then tilt toward the viewer (pitch); returns screen-ish x, y and depth
  const rot = (p: P3) => {
    const x1 = p.x * cyw - p.y * syw, y1 = p.x * syw + p.y * cyw;
    // pitch = camera elevation: 0 = side view, π/2 = top view; D = distance from the camera
    return { X: x1, Y: -(p.z - 0.45) * cp - y1 * sp, D: y1 * cp - (p.z - 0.45) * sp };
  };
  // fit: project the corners of the box
  const corners: P3[] = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [0, 0.9]) corners.push({ x, y, z });
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const c of corners) { const r = rot(c); minX = Math.min(minX, r.X); maxX = Math.max(maxX, r.X); minY = Math.min(minY, r.Y); maxY = Math.max(maxY, r.Y); }
  const pad = { l: 70, r: 40, t: 24, b: 44 };
  const scale = Math.min((W - pad.l - pad.r) / (maxX - minX), (H - pad.t - pad.b) / (maxY - minY));
  const ox = pad.l + ((W - pad.l - pad.r) - (maxX - minX) * scale) / 2 - minX * scale;
  const oy = pad.t + ((H - pad.t - pad.b) - (maxY - minY) * scale) / 2 - minY * scale;
  const S = (p: P3) => { const r = rot(p); return { x: ox + r.X * scale, y: oy + r.Y * scale, d: r.D }; };
  const val = (x: number, y: number) => m.values[y * sx + x];

  const line = css("--line"), muted = css("--muted"), mod = css("--accent2"), fg = css("--fg"), acc = css("--accent");
  // floor grid
  g.strokeStyle = line; g.lineWidth = 1;
  for (let x = 0; x < sx; x++) { const a = S(P(x, 0, lo)), b = S(P(x, sy - 1, lo)); g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
  for (let y = 0; y < sy; y++) { const a = S(P(0, y, lo)), b = S(P(sx - 1, y, lo)); g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }

  // quads, far to near
  const quads: { d: number; x: number; y: number }[] = [];
  for (let y = 0; y < sy - 1; y++) for (let x = 0; x < sx - 1; x++) {
    const c = S(P(x + 0.5, y + 0.5, (val(x, y) + val(x + 1, y) + val(x, y + 1) + val(x + 1, y + 1)) / 4));
    quads.push({ d: c.d, x, y });
  }
  quads.sort((a, b) => b.d - a.d);
  for (const q of quads) {
    const { x, y } = q;
    const vs = [val(x, y), val(x + 1, y), val(x + 1, y + 1), val(x, y + 1)];
    if (vs.some((v) => !isFinite(v))) continue;
    const pts = [S(P(x, y, vs[0])), S(P(x + 1, y, vs[1])), S(P(x + 1, y + 1, vs[2])), S(P(x, y + 1, vs[3]))];
    g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath();
    g.fillStyle = heat(nv((vs[0] + vs[1] + vs[2] + vs[3]) / 4));
    g.fill();
    g.strokeStyle = "rgba(0,0,0,0.25)"; g.lineWidth = 0.6; g.stroke();
  }
  // vertices: modified / selected cells
  const mark = (k: number, color: string, r: number) => {
    const x = k % sx, y = Math.floor(k / sx);
    const p = S(P(x, y, val(x, y)));
    g.fillStyle = color; g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2); g.fill();
  };
  for (const k of o.changed) mark(k, mod, 2.6);
  for (const k of o.selected) mark(k, fg, 2.2);
  // log cursor
  if (o.cursor) {
    const [fx, fy] = o.cursor;
    const x0 = Math.min(sx - 2, Math.floor(fx)), y0 = Math.min(sy - 2, Math.floor(fy)), tx = fx - x0, ty = fy - y0;
    const v = (val(x0, y0) * (1 - tx) + val(x0 + 1, y0) * tx) * (1 - ty) + (val(x0, y0 + 1) * (1 - tx) + val(x0 + 1, y0 + 1) * tx) * ty;
    const top = S(P(fx, fy, v)), base = S(P(fx, fy, lo));
    g.strokeStyle = acc; g.lineWidth = 1.5; g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(base.x, base.y); g.lineTo(top.x, top.y); g.stroke(); g.setLineDash([]);
    g.fillStyle = acc; g.strokeStyle = css("--panel"); g.lineWidth = 2;
    g.beginPath(); g.arc(top.x, top.y, 5, 0, Math.PI * 2); g.fill(); g.stroke();
  }

  // axis labels on the floor edges facing the viewer
  g.font = num(10.5); g.fillStyle = muted;
  const every = (n: number) => Math.max(1, Math.ceil(n / 7));
  const edgeY = S(P(0, 0, lo)).d < S(P(0, sy - 1, lo)).d ? 0 : sy - 1; // nearer row edge
  const edgeX = S(P(0, 0, lo)).d < S(P(sx - 1, 0, lo)).d ? 0 : sx - 1; // nearer column edge
  g.textAlign = "center";
  for (let x = 0; x < sx; x += every(sx)) { const p = S(P(x, edgeY, lo)); g.fillText(m.x!.labels[x], p.x, p.y + 15); }
  for (let y = 0; y < sy; y += every(sy)) { const p = S(P(edgeX, y, lo)); g.textAlign = p.x < W / 2 ? "right" : "left"; g.fillText(m.y!.labels[y], p.x + (p.x < W / 2 ? -8 : 8), p.y + 4); }
  // axis names
  g.font = ui(11.5, 600); g.fillStyle = muted;
  const xm = S(P((sx - 1) / 2, edgeY, lo)); g.textAlign = "center"; g.fillText(`${m.x!.name} (${m.x!.units})`, xm.x, xm.y + 32);
  const ym = S(P(edgeX, (sy - 1) / 2, lo)); g.textAlign = ym.x < W / 2 ? "right" : "left"; g.fillText(`${m.y!.name} (${m.y!.units})`, ym.x + (ym.x < W / 2 ? -46 : 46), ym.y + 18);
  // value range
  g.textAlign = "left"; g.font = ui(11.5, 600); g.fillStyle = fg;
  g.fillText(`${m.units}: ${fmtNum(lo, m.decimals)} … ${fmtNum(hi, m.decimals)}`, 12, 18);
  g.font = ui(11, 400); g.fillStyle = muted;
  g.fillText("drag to rotate · double-click to reset", 12, 34);
}
