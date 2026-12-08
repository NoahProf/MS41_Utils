// Cell selection operations for table editing. All return the new physical values for the selected cells.
import type { CellEdit, TableModel } from "./romdef.ts";

export interface Sel {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
export const norm = (s: Sel): Sel => ({
  x0: Math.min(s.x0, s.x1),
  y0: Math.min(s.y0, s.y1),
  x1: Math.max(s.x0, s.x1),
  y1: Math.max(s.y0, s.y1),
});

function cells(m: TableModel, s: Sel, f: (x: number, y: number, v: number) => number): CellEdit[] {
  const n = norm(s);
  const out: CellEdit[] = [];
  for (let y = n.y0; y <= n.y1; y++)
    for (let x = n.x0; x <= n.x1; x++) out.push({ x, y, v: f(x, y, m.values[y * m.sx + x]) });
  return out;
}

export const opSet = (m: TableModel, s: Sel, v: number) => cells(m, s, () => v);
export const opAdd = (m: TableModel, s: Sel, d: number) => cells(m, s, (_x, _y, v) => v + d);
export const opMul = (m: TableModel, s: Sel, pct: number) => cells(m, s, (_x, _y, v) => v * (1 + pct / 100));

/** Linear interpolation between the selection's edges, weighted by axis values when available. */
export function opInterp(m: TableModel, s: Sel, dir: "h" | "v" | "2d"): CellEdit[] {
  const n = norm(s);
  const g = (x: number, y: number) => m.values[y * m.sx + x];
  const pos = (axis: number[] | undefined, i: number) => (axis && isFinite(axis[i]) ? axis[i] : i);
  const xa = m.x?.values;
  const ya = m.y?.values;
  const fx = (x: number) => {
    const a = pos(xa, n.x0), b = pos(xa, n.x1);
    return b === a ? 0 : (pos(xa, x) - a) / (b - a);
  };
  const fy = (y: number) => {
    const a = pos(ya, n.y0), b = pos(ya, n.y1);
    return b === a ? 0 : (pos(ya, y) - a) / (b - a);
  };
  return cells(m, s, (x, y, v) => {
    if (dir === "h") return n.x1 === n.x0 ? v : g(n.x0, y) + (g(n.x1, y) - g(n.x0, y)) * fx(x);
    if (dir === "v") return n.y1 === n.y0 ? v : g(x, n.y0) + (g(x, n.y1) - g(x, n.y0)) * fy(y);
    const tx = fx(x), ty = fy(y);
    return (
      g(n.x0, n.y0) * (1 - tx) * (1 - ty) +
      g(n.x1, n.y0) * tx * (1 - ty) +
      g(n.x0, n.y1) * (1 - tx) * ty +
      g(n.x1, n.y1) * tx * ty
    );
  });
}

/** 3×3 average (inside the selection only uses neighbours from the whole table). */
export function opSmooth(m: TableModel, s: Sel): CellEdit[] {
  return cells(m, s, (x, y) => {
    let sum = 0, cnt = 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= m.sx || yy >= m.sy) continue;
        sum += m.values[yy * m.sx + xx];
        cnt++;
      }
    return sum / cnt;
  });
}

export function selectionToTSV(m: TableModel, s: Sel): string {
  const n = norm(s);
  const rows: string[] = [];
  for (let y = n.y0; y <= n.y1; y++) {
    const r: string[] = [];
    for (let x = n.x0; x <= n.x1; x++) r.push(String(+m.values[y * m.sx + x].toFixed(m.decimals + 2)));
    rows.push(r.join("\t"));
  }
  return rows.join("\n");
}

/** The selected cells with their positions (for a paste back into the same cells). */
export function selectionCells(m: TableModel, s: Sel): CellEdit[] {
  const n = norm(s);
  const out: CellEdit[] = [];
  for (let y = n.y0; y <= n.y1; y++) for (let x = n.x0; x <= n.x1; x++) out.push({ x, y, v: m.values[y * m.sx + x] });
  return out;
}

export function pasteTSV(m: TableModel, s: Sel, text: string): CellEdit[] {
  const n = norm(s);
  const out: CellEdit[] = [];
  text.trim().split(/\r?\n/).forEach((line, dy) =>
    line.split(/\t|;|,(?=\s*-?\d)/).forEach((tok, dx) => {
      const v = parseFloat(tok.replace(",", "."));
      const x = n.x0 + dx, y = n.y0 + dy;
      if (isFinite(v) && x < m.sx && y < m.sy) out.push({ x, y, v });
    }),
  );
  return out;
}
