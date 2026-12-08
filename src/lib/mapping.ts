// Map log samples onto table axes.
import { readTable, type AxisModel, type Resolved, type TableModel } from "./romdef.ts";
import { COL, findCol, type Log } from "./log.ts";

export function frac(arr: number[], v: number): number {
  const n = arr.length;
  if (n < 2 || !isFinite(v)) return 0;
  const asc = arr[n - 1] >= arr[0];
  if (asc ? v <= arr[0] : v >= arr[0]) return 0;
  if (asc ? v >= arr[n - 1] : v <= arr[n - 1]) return n - 1;
  for (let i = 0; i < n - 1; i++) {
    const a = arr[i], b = arr[i + 1];
    if (asc ? v >= a && v <= b : v <= a && v >= b) return b === a ? i : i + (v - a) / (b - a);
  }
  return n - 1;
}

export function interp(m: TableModel, fx: number, fy: number): number {
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(m.sx - 1, x0 + 1), y1 = Math.min(m.sy - 1, y0 + 1);
  const dx = fx - x0, dy = fy - y0;
  const g = (x: number, y: number) => m.values[y * m.sx + x];
  return g(x0, y0) * (1 - dx) * (1 - dy) + g(x1, y0) * dx * (1 - dy) + g(x0, y1) * (1 - dx) * dy + g(x1, y1) * dx * dy;
}

/** Guess which log column feeds a table axis. Returns a column name or "". */
export function guessAxisCol(log: Log | null, axis: AxisModel | undefined): string {
  if (!log || !axis || axis.isStatic) return "";
  const n = `${axis.name} ${axis.units}`.toLowerCase();
  // derived quantities that only share a word with a logged channel (no log column feeds them)
  if (/gradient|ratio|correction|compensat|@ engine start|session|counter|cycles|error/.test(axis.name.toLowerCase())) return "";
  let key: keyof typeof COL | null = null;
  if (/load/.test(n)) key = "load";
  else if (/engine speed|rpm/.test(n)) key = "rpm";
  else if (/coolant|\bect\b/.test(n)) key = "ect";
  else if (/intake air|\biat\b|air temp/.test(n)) key = "iat";
  else if (/throttle|tps/.test(n)) key = "tps";
  else if (/knock/.test(n)) key = "knock";
  else if (/batt|volt/.test(n) && !/maf/.test(n)) key = "vbat";
  else if (/vehicle speed|km\/h|vss/.test(n)) key = "vss";
  if (!key) return "";
  const i = findCol(log, key);
  return i >= 0 ? log.cols[i].name : "";
}

/**
 * Tables of the given kinds whose axes all come from logged channels (automatic match or a saved
 * axis choice), fuel/ignition first. Without a log or BIN every table of those kinds is listed.
 */
export function loggedTables(resolved: Resolved, bin: Uint8Array | null, colMajor: boolean, log: Log | null, kinds: string[] = ["3D"], axMap: Record<string, { x: string; y: string }> = {}): string[] {
  const out: string[] = [];
  for (const [n, t] of resolved.tables) {
    if (!kinds.includes(t.attrs.type)) continue;
    if (!log || !bin) { out.push(n); continue; }
    let m: TableModel;
    try { m = readTable(t, bin, colMajor); } catch { continue; }
    if (m.kind !== "3D" && m.kind !== "2D") continue;
    const saved = axMap[n];
    const okX = !!(saved?.x || guessAxisCol(log, m.x));
    const okY = m.kind === "2D" || !!(saved?.y || guessAxisCol(log, m.y));
    if (okX && okY) out.push(n);
  }
  const pri = (n: string) => (/^Fuel Injection - Base$|^Ignition Timing - Base$/.test(n) ? 0 : /fuel|injection|ignition|timing/i.test(n) ? 1 : 2);
  return out.sort((a, b) => pri(a) - pri(b) || a.localeCompare(b));
}
