// Closed / open loop per log sample, from the BIN's own thresholds (not from the trims):
//   open loop when  RPM < "Closed Loop - Minimum RPM"
//                or ECT < "Closed Loop - Minimum Coolant Temperature" (idle / above idle, by ECT at engine start)
//                or Load > "Detection - Open Loop Enrichment" (by RPM)
//                or fuel cut, seen by the wideband (AFR > 20 now or in the next samples): the ECU has more
//                fuel-cut conditions than the BIN shows (ISR derivative, intercept RPM, delay counter)
import { frac } from "./mapping.ts";
import { findCol, type Log } from "./log.ts";
import { readTable, type Resolved } from "./romdef.ts";

interface Curve { x: number[]; v: number[] }
export interface LoopModel {
  olLoad: Curve;
  minRpm: number;
  minEctIdle: Curve | null;
  minEctAbove: Curve | null;
  closedTps: number;
  /** names of the BIN tables that were found (for the filter's description) */
  from: string[];
}

const at = (c: Curve, x: number) => {
  const f = frac(c.x, x), i = Math.floor(f), j = Math.min(c.v.length - 1, i + 1);
  return c.v[i] + (c.v[j] - c.v[i]) * (f - i);
};

/** Read the thresholds from the BIN; null when the open-loop detection table is missing. */
export function loopModel(resolved: Resolved | null, bin: Uint8Array | null, colMajor = false): LoopModel | null {
  if (!resolved || !bin) return null;
  const from: string[] = [];
  const curve = (name: string): Curve | null => {
    const t = resolved.tables.get(name);
    if (!t) return null;
    try {
      const m = readTable(t, bin, colMajor);
      if (m.kind !== "2D" || !m.x || m.x.values.length !== m.values.length) return null;
      from.push(name);
      return { x: m.x.values, v: m.values };
    } catch { return null; }
  };
  const scalar = (name: string, def: number) => { const c = curve(name); return c && c.v.length ? c.v[0] : def; };
  const olLoad = curve("Detection - Open Loop Enrichment");
  if (!olLoad) return null;
  return {
    olLoad,
    minRpm: scalar("Closed Loop - Minimum RPM", 0),
    minEctIdle: curve("Closed Loop - Minimum Coolant Temperature - Idle"),
    minEctAbove: curve("Closed Loop - Minimum Coolant Temperature - Above Idle"),
    closedTps: scalar("Detection - Closed Throttle", 1.5),
    from,
  };
}

/** 1 = closed loop, 0 = open loop (enrichment, cold or low RPM), NaN = channels missing. */
export function loopChannel(log: Log, m: LoopModel, lag = 3): number[] {
  const col = (k: Parameters<typeof findCol>[1]) => { const i = findCol(log, k); return i >= 0 ? log.cols[i].data : null; };
  const rpm = col("rpm"), load = col("load"), tps = col("tps"), ect = col("ect"), wb = col("wb");
  const n = log.t.length;
  if (!rpm || !load) return new Array(n).fill(NaN);
  let ect0 = NaN;
  if (ect) for (const v of ect) if (isFinite(v)) { ect0 = v; break; }
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const r = rpm[i], l = load[i], t = tps ? tps[i] : NaN, e = ect ? ect[i] : NaN;
    if (!isFinite(r) || !isFinite(l)) { out[i] = NaN; continue; }
    const closedThrottle = isFinite(t) && t <= m.closedTps;
    let cl = r >= m.minRpm && !(l > at(m.olLoad, r));
    const minEct = closedThrottle ? m.minEctIdle : m.minEctAbove;
    if (cl && minEct && isFinite(e) && isFinite(ect0) && e < at(minEct, ect0)) cl = false;
    if (cl && wb) for (let j = i; j <= Math.min(n - 1, i + lag); j++) if (wb[j] > 20) { cl = false; break; }
    out[i] = cl ? 1 : 0;
  }
  return out;
}
