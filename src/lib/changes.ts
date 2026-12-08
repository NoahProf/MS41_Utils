// What changed between the original and the edited BIN: per-table summaries, large-jump checks, file names.
import { changedCells, readTable, type Resolved, type TableModel } from "./romdef.ts";

export interface JumpSettings {
  timingDeg: number; // °, absolute vs neighbours
  fuelPct: number; // %, relative vs neighbours
}
export const DEFAULT_JUMPS: JumpSettings = { timingDeg: 3, fuelPct: 10 };

const isTiming = (m: TableModel) => /°|deg/i.test(m.units) && /ign|timing|knock/i.test(m.name + m.category);
const isFuel = (m: TableModel) => /fuel|inject|ipw|enrich/i.test(m.name + m.category);

/**
 * Modified cells that now differ from a neighbour by more than the threshold — and more than
 * before the edit (steep spots that were already in the original map don't count).
 */
export function jumpCells(m: TableModel, changed: Set<number>, s: JumpSettings = DEFAULT_JUMPS, orig?: number[] | null): Set<number> {
  const out = new Set<number>();
  if (m.kind !== "3D" && m.kind !== "2D") return out;
  const timing = isTiming(m);
  const fuel = !timing && isFuel(m);
  if (!timing && !fuel) return out;
  const v = (x: number, y: number) => m.values[y * m.sx + x];
  const o = (x: number, y: number) => (orig ? orig[y * m.sx + x] : NaN);
  const size = (a: number, b: number) => (timing ? Math.abs(a - b) : Math.abs(b) > 1e-9 ? (Math.abs(a - b) / Math.abs(b)) * 100 : 0);
  const thr = timing ? s.timingDeg : s.fuelPct;
  for (const k of changed) {
    const x = k % m.sx, y = Math.floor(k / m.sx);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= m.sx || yy >= m.sy) continue;
      const now = size(v(x, y), v(xx, yy));
      const before = orig ? size(o(x, y), o(xx, yy)) : 0;
      if (now > thr && now > before + 1e-9) { out.add(k); break; }
    }
  }
  return out;
}

export interface TableChange {
  name: string;
  category: string;
  kind: TableModel["kind"];
  cells: number;
  dMin: number;
  dMax: number;
  pctMin: number;
  pctMax: number;
  units: string;
  decimals: number;
  jumps: number;
  jumpRows: string[];
}

export function tableChanges(resolved: Resolved, names: string[], bin: Uint8Array, orig: Uint8Array, colMajor: boolean, jumps = DEFAULT_JUMPS): TableChange[] {
  const out: TableChange[] = [];
  for (const n of names) {
    const m = readTable(resolved.tables.get(n)!, bin, colMajor);
    if (m.kind === "error" || m.kind === "unsupported") continue;
    const ch = changedCells(m, bin, orig);
    if (!ch.size) continue;
    const o = readTable(resolved.tables.get(n)!, orig, colMajor);
    let dMin = Infinity, dMax = -Infinity, pMin = Infinity, pMax = -Infinity;
    for (const k of ch) {
      if (m.kind === "switch") break;
      const d = m.values[k] - o.values[k];
      dMin = Math.min(dMin, d); dMax = Math.max(dMax, d);
      if (Math.abs(o.values[k]) > 1e-9) { const p = (d / Math.abs(o.values[k])) * 100; pMin = Math.min(pMin, p); pMax = Math.max(pMax, p); }
    }
    const j = jumpCells(m, ch, jumps, o.values);
    const rows = new Set<string>();
    for (const k of j) if (m.y && m.kind === "3D") rows.add(m.y.labels[Math.floor(k / m.sx)]);
    out.push({ name: n, category: m.category, kind: m.kind, cells: ch.size, dMin, dMax, pctMin: pMin, pctMax: pMax, units: m.units, decimals: m.decimals, jumps: j.size, jumpRows: [...rows] });
  }
  return out;
}

/** tune_v14.bin → tune_v15.bin; otherwise name_mod.bin */
export function nextVersionName(file: string): string {
  const m = /^(.*?)(\d+)(\D*\.bin)$/i.exec(file);
  if (m && /v$|_$|-$|rev$/i.test(m[1])) return m[1] + String(+m[2] + 1).padStart(m[2].length, "0") + m[3];
  return file.replace(/(\.bin)?$/i, "_mod.bin");
}
