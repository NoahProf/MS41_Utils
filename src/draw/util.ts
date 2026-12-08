export const FONT_UI = 'Inter, system-ui, "Segoe UI", sans-serif';
export const FONT_NUM = '"JetBrains Mono", Consolas, monospace';
export const FONT = `12px ${FONT_UI}`;
export const num = (px: number, weight = 400) => `${weight} ${px}px ${FONT_NUM}`;
export const ui = (px: number, weight = 400) => `${weight} ${px}px ${FONT_UI}`;

/** Size the canvas for (w, h) CSS px and return a clean context. The pixel buffer is only
 *  reallocated when the size changes; live views redraw many times a second at the same size. */
export function setupCanvas(can: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D {
  const r = window.devicePixelRatio || 1;
  const pw = Math.round(w * r), ph = Math.round(h * r);
  const g = can.getContext("2d")!;
  if (can.width !== pw || can.height !== ph) {
    can.width = pw; // resets the context too
    can.height = ph;
  } else if (typeof (g as { reset?: () => void }).reset === "function") {
    (g as unknown as { reset: () => void }).reset(); // clear + default state, like a resize
  } else {
    can.width = pw;
  }
  const sw = w + "px", sh = h + "px";
  if (can.style.width !== sw) can.style.width = sw;
  if (can.style.height !== sh) can.style.height = sh;
  g.setTransform(r, 0, 0, r, 0, 0);
  g.font = FONT;
  g.textBaseline = "middle";
  return g;
}

// Theme colours: getComputedStyle forces a style recalculation, and the charts read ~30 colours
// per draw. Cached until the theme (or anything else on <html>) changes.
const cssCache = new Map<string, string>();
if (typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
  new MutationObserver(() => cssCache.clear()).observe(document.documentElement, { attributes: true });
  window.addEventListener("ms41-theme", () => cssCache.clear());
}
export const css = (n: string) => {
  let v = cssCache.get(n);
  if (v === undefined) { v = getComputedStyle(document.documentElement).getPropertyValue(n).trim(); cssCache.set(n, v); }
  return v;
};
export const themeName = () => document.documentElement.dataset.theme || "dark";
export const isDark = () => themeName() === "dark";

// ---------------------------------------------------------------- colour math
const hex2rgb = (h: string): [number, number, number] => {
  const s = h.replace("#", "");
  const f = s.length === 3 ? s.split("").map((c) => c + c).join("") : s;
  return [parseInt(f.slice(0, 2), 16), parseInt(f.slice(2, 4), 16), parseInt(f.slice(4, 6), 16)];
};
const rgb2hex = (r: number, g: number, b: number) => "#" + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
export function mixHex(a: string, b: string, t: number): string {
  const A = hex2rgb(a), B = hex2rgb(b);
  return rgb2hex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
}
export function relLuminance(h: string): number {
  const [r, g, b] = hex2rgb(h).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const L_DARK_TEXT = relLuminance("#0B0E12");
/** #F3F5F8 or #0B0E12 — whichever has more contrast on `bg`. */
export function textOn(bg: string): string {
  if (!bg.startsWith("#")) return css("--fg");
  const L = relLuminance(bg);
  const white = 1.05 / (L + 0.05);
  const black = (L + 0.05) / (L_DARK_TEXT + 0.05);
  return white >= black ? "#F3F5F8" : "#0B0E12";
}

function ramp(stops: string[], t: number): string {
  const u = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(u));
  return mixHex(stops[i], stops[i + 1], u - i);
}
const heatStops = () => [0, 1, 2, 3, 4].map((i) => css(`--heat-${i}`) || ["#2e2a5a", "#1f4e6e", "#256f68", "#6e7e3a", "#b89a45"][i]);

/** Value heat map: 5-stop ramp that never looks like a state colour. */
export function heat(t: number): string {
  if (!isFinite(t)) return css("--panel2");
  return ramp(heatStops(), t);
}

/** Knock (min) overlay: none → −0.75 → −1.50 → ≤ −2.25 */
export function knockFill(v: number): string {
  const k = [0, 1, 2, 3].map((i) => css(`--knock-${i}`));
  if (!(v < 0)) return k[0];
  if (v > -0.75) return mixHex(k[0], k[1], -v / 0.75);
  if (v > -1.5) return mixHex(k[1], k[2], (-v - 0.75) / 0.75);
  if (v > -2.25) return mixHex(k[2], k[3], (-v - 1.5) / 0.75);
  return k[3];
}

/** AFR error (mean, %): rich = blue side, lean = red side, grey at 0. Clamped at ±range. */
export function afrFill(pct: number, range = 10): string {
  const dark = isDark();
  const neutral = dark ? "#2a323d" : "#e9ecf0";
  const rich = dark ? "#1f5fa8" : "#9cc3f2";
  const lean = dark ? "#b8343b" : "#ec9da0";
  const t = Math.max(-1, Math.min(1, pct / range));
  return t < 0 ? mixHex(neutral, rich, -t) : mixHex(neutral, lean, t);
}

/** Hit count: grey → white (log scale). */
export function hitsFill(n: number, max: number): string {
  const t = max > 1 ? Math.log(n) / Math.log(max) : 1;
  return isDark() ? mixHex("#262e39", "#e7ebf0", 0.15 + 0.85 * t) : mixHex("#eef0f3", "#525c6b", 0.1 + 0.8 * t);
}

/** Coverage: red → amber while below the target, green once a cell has enough samples. */
export function coverFill(n: number, target: number): string {
  const d = isDark();
  if (n >= target) return d ? "#1f7a4a" : "#7fd3a0";
  const t = Math.min(1, n / target);
  return d ? mixHex("#6b2a2a", "#8a6a1f", t) : mixHex("#f4b4b4", "#f3d68a", t);
}

/** Diagonal hatching for "no samples" cells. */
export function hatch(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  g.fillStyle = css("--nodata-a") || css("--panel");
  g.fillRect(x, y, w, h);
  g.save();
  g.beginPath();
  g.rect(x, y, w, h);
  g.clip();
  g.strokeStyle = css("--nodata-b") || css("--panel2");
  g.lineWidth = 2;
  g.beginPath();
  for (let d = -h; d < w; d += 6) {
    g.moveTo(x + d, y + h);
    g.lineTo(x + d + h, y);
  }
  g.stroke();
  g.restore();
}

export function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const f = raw / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}
export function trunc(g: CanvasRenderingContext2D, s: string, w: number): string {
  if (g.measureText(s).width <= w) return s;
  while (s.length > 3 && g.measureText(s + "…").width > w) s = s.slice(0, -1);
  return s + "…";
}
