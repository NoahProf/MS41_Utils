// Compare section: two sides (BIN + log each), an overview of every changed table, the same table
// side by side (A | B | Δ) with the log data on each side, and the pull overlay.
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore, type CmpShow, type CmpSide } from "../store.ts";
import * as api from "../lib/api.ts";
import { findCol, resolveCol, type Log } from "../lib/log.ts";
import { changedCells, fmtNum, readTable, type TableModel } from "../lib/romdef.ts";
import { tableChanges } from "../lib/changes.ts";
import { cellStats, sampleGrid, targetFor, type CellStats } from "../lib/tuning.ts";
import { overviewRank, regionStats, type RegionStats } from "../lib/cmpws.ts";
import { norm, type Sel } from "../lib/tableops.ts";
import { blankView, type CompareView as CmpView } from "../lib/views.ts";
import type { OverlayData } from "../draw/overlay.ts";
import { drawDeltaMini } from "../draw/deltamini.ts";
import { MapGrid } from "./MapGrid.tsx";
import { ComparePage } from "./Pulls.tsx";
import { changeRange } from "./Dialogs.tsx";
import { applyToRom, lagPass, statOverlay, useTableAxes, viewModel } from "./Tuning.tsx";
import { actions, useMask, useSize, useThemeTick } from "./hooks.ts";
import { logKey, logsForBin, useBin, useLibrary } from "./binsrc.tsx";
import { CatIcon, Seg } from "./ui.tsx";
import { catLabel } from "../lib/related.ts";

const NONE = new Set<number>();
const sgn = (v: number, d: number) => (isFinite(v) ? (v > 0 ? "+" : "") + fmtNum(v, d) : "—");

// ------------------------------------------------------------------ side picker
function SidePicker({ name, side, set, lib }: { name: "A" | "B"; side: CmpSide; set: (p: Partial<CmpSide>) => void; lib: ReturnType<typeof useLibrary> }) {
  const s = useStore();
  const binOpts = useMemo(() => {
    const ps = [s.binPath, s.cmp?.path ?? "", ...lib.bins.map((b) => b.path), ...s.recent.roms.map((r) => r.path), side.bin].filter(Boolean);
    return [...new Map(ps.map((p) => [p.toLowerCase(), p])).values()];
  }, [s.binPath, s.cmp, lib.bins, s.recent.roms, side.bin]);
  const forBin = useMemo(() => (side.bin ? logsForBin(side.bin, s.logs, lib, s.binLinks) : []), [side.bin, s.logs, lib, s.binLinks]);
  const others = s.logs.filter((l) => !forBin.some((f) => f.key === logKey(l)));
  // pick the newest log of this BIN when none is chosen
  useEffect(() => {
    if (side.bin && !side.log && forBin.length) chooseLog(forBin[0].key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side.bin, forBin.length]);
  const chooseLog = (key: string) => {
    if (!key || s.logs.some((l) => logKey(l) === key)) return set({ log: key });
    actions.run(async () => { await useStore.getState().openLogs([key]); set({ log: key }); });
  };
  const pickBin = () => actions.run(async () => { const [p] = await api.pickFiles(`BIN for side ${name}`, ["bin"], false, s.libDirs.bins); if (p) set({ bin: p, log: "" }); });
  const pickLog = () => actions.run(async () => { const [p] = await api.pickFiles(`Log for side ${name}`, ["csv"], false, s.libDirs.logs); if (p) chooseLog(p); });
  return (
    <div className={"cmpside side" + name.toLowerCase()}>
      <b className="sidetag">{name}</b>
      <label className="sidef"><span>BIN</span>
        <select className="input" value={side.bin} onChange={(e) => e.target.value === "__pick" ? pickBin() : set({ bin: e.target.value, log: "" })} aria-label={`BIN ${name}`}>
          <option value="">— choose —</option>
          {binOpts.map((p) => <option key={p} value={p}>{api.baseName(p)}{p === s.binPath ? " (open, with edits)" : ""}</option>)}
          <option value="__pick">Other file…</option>
        </select>
      </label>
      <label className="sidef"><span>Log</span>
        <select className="input" value={side.log} onChange={(e) => e.target.value === "__pick" ? pickLog() : chooseLog(e.target.value)} aria-label={`Log ${name}`}>
          <option value="">— none —</option>
          {forBin.length > 0 && <optgroup label="Recorded with this BIN">{forBin.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</optgroup>}
          {others.length > 0 && <optgroup label="Other open logs">{others.map((l) => <option key={logKey(l)} value={logKey(l)}>{api.baseName(l.path ?? l.name)}</option>)}</optgroup>}
          <option value="__pick">Other file…</option>
        </select>
      </label>
    </div>
  );
}

// ------------------------------------------------------------------ per-side table + log statistics
interface SideData {
  m: TableModel | null;
  log: Log | null;
  cs: CellStats | null;
  /** AFR error % per cell, knock per cell */
  err: Float64Array | null;
  knock: Float64Array | null;
  xi: number;
  yi: number;
  pass?: (i: number) => boolean;
  passWb?: (i: number) => boolean;
}

function useSide(side: CmpSide, bin: Uint8Array | null, table: string): SideData {
  const s = useStore();
  const m = useMemo(() => {
    const t = s.resolved?.tables.get(table);
    if (!t || !bin) return null;
    try { const r = readTable(t, bin, s.colMajor); return r.kind === "3D" || r.kind === "2D" ? r : null; } catch { return null; }
  }, [s.resolved, bin, table, s.colMajor]);
  const log = s.logs.find((l) => logKey(l) === side.log) ?? null;
  const ax = useTableAxes(m, log as Log);
  const mask = useMask(log);
  const pass = useMemo(() => lagPass(mask?.mask, 0), [mask]);
  const passWb = useMemo(() => lagPass(mask?.mask, s.wbLag), [mask, s.wbLag]);
  const xi = log ? resolveCol(log, ax.x) : -1, yi = log && m?.kind === "3D" ? resolveCol(log, ax.y) : -1;
  const ok = !!(m && log && xi >= 0 && (m.kind === "2D" || yi >= 0));
  const yd = ok && m!.kind === "3D" ? log!.cols[yi].data : null, yAx = m?.kind === "3D" ? m.y!.values : null;
  const wb = log ? resolveCol(log, "@wb") : -1, kn = log ? resolveCol(log, "@knock") : -1;
  const csW = useMemo(() => (ok && wb >= 0 ? cellStats(log!.cols[xi].data, yd, m!.x!.values, yAx, log!.cols[wb].data, { pass: passWb, lag: s.wbLag }) : null), [ok, log, xi, yi, wb, m, passWb, s.wbLag, s.logRev]);
  const csK = useMemo(() => (ok && kn >= 0 ? cellStats(log!.cols[xi].data, yd, m!.x!.values, yAx, log!.cols[kn].data, { pass }) : null), [ok, log, xi, yi, kn, m, pass, s.logRev]);
  const csN = useMemo(() => (ok ? cellStats(log!.cols[xi].data, yd, m!.x!.values, yAx, null, { pass }) : null), [ok, log, xi, yi, m, pass, s.logRev]);
  const err = useMemo(() => {
    if (!csW || !m) return null;
    const tg = m.kind === "3D" ? targetFor(s.afrTarget, m.x!.values, m.y!.values) : null;
    return Float64Array.from(csW.mean, (v, k) => (tg && tg[k] > 0 ? (v / tg[k] - 1) * 100 : NaN));
  }, [csW, m, s.afrTarget]);
  const knock = csK ? (s.cmpWs.knockStat === "min" ? csK.min : csK.mean) : null;
  return { m, log, cs: csN, err, knock, xi, yi, pass, passWb };
}

/** Overlay for one side and the current "show". */
function sideOverlay(d: SideData, show: CmpShow, minHits: number): { m: TableModel | null; ov: OverlayData | null } {
  if (!d.m) return { m: null, ov: null };
  if (show === "values" || !d.cs) return { m: d.m, ov: null };
  if (show === "afr") return { m: viewModel(d.m, d.err ?? [], "%", 1), ov: d.err ? statOverlay(d.cs, d.err, "afr", minHits) : null };
  if (show === "knock") return { m: viewModel(d.m, d.knock ?? [], "°", 2), ov: d.knock ? statOverlay(d.cs, d.knock, "knock", minHits) : null };
  return { m: viewModel(d.m, Array.from(d.cs.n), "samples", 0), ov: statOverlay(d.cs, null, "hits", minHits) };
}

// ------------------------------------------------------------------ the section
export function CompareView() {
  const s = useStore();
  const w = s.cmpWs;
  const lib = useLibrary();
  // first visit: A = the compare BIN (or nothing), B = the open BIN with the current log
  useEffect(() => {
    if (w.a.bin || w.b.bin) return;
    const cur = s.logs[s.logIdx];
    s.setCmpWs({ a: { bin: s.cmp?.path ?? "", log: "" }, b: { bin: s.binPath, log: cur ? logKey(cur) : "" } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const setSide = (k: "a" | "b") => (p: Partial<CmpSide>) => s.setCmpWs({ [k]: { ...w[k], ...p } });
  const A = useBin(w.a.bin), B = useBin(w.b.bin);
  const sizeMismatch = !!(A.bin && B.bin && A.bin.length !== B.bin.length);
  return (
    <div className="body cmpws">
      <div className="cmphead">
        <SidePicker name="A" side={w.a} set={setSide("a")} lib={lib} />
        <button className="btn sm" title="Swap A and B" onClick={() => s.setCmpWs({ a: w.b, b: w.a })}>⇄</button>
        <SidePicker name="B" side={w.b} set={setSide("b")} lib={lib} />
        <span className="spacer" />
        <Seg label="Compare view" value={w.tab} onChange={(tab) => s.setCmpWs({ tab })} options={[{ v: "overview", label: "Overview" }, { v: "maps", label: "Maps" }, { v: "pulls", label: "Pulls" }]} />
      </div>
      {(A.err || B.err) && <div className="banner err">Can't read {A.err ? `A: ${A.err}` : ""} {B.err ? `B: ${B.err}` : ""}</div>}
      {sizeMismatch && <div className="banner mod">The two BINs have a different size: tables are compared by address, the result may be wrong.</div>}
      {!s.resolved ? <div className="empty">Load the ECU definition first (Settings).</div>
        : w.tab === "overview" ? <Overview a={A.bin} b={B.bin} />
        : w.tab === "maps" ? <Maps a={A.bin} b={B.bin} />
        : <PullsTab />}
    </div>
  );
}

// ------------------------------------------------------------------ overview
function Overview({ a, b }: { a: Uint8Array | null; b: Uint8Array | null }) {
  const s = useStore();
  useThemeTick();
  const w = s.cmpWs;
  const changes = useMemo(() => {
    if (!a || !b || !s.resolved || a.length !== b.length) return [];
    return tableChanges(s.resolved, s.tableNames, b, a, s.colMajor).sort((p, q) => overviewRank(p.name) - overviewRank(q.name) || q.cells - p.cells);
  }, [a, b, s.resolved, s.tableNames, s.colMajor]);
  if (!a || !b) return <div className="empty">Choose a BIN for A (before) and B (after) above.</div>;
  const mode = s.diffPct ? "pct" : "abs";
  const open = (table: string) => s.setCmpWs({ table, tab: "maps", show: "values", delta: true });
  return (
    <div className="cmpover">
      <div className="r">
        <b>{changes.length ? `${changes.length} table${changes.length === 1 ? "" : "s"} differ · ${changes.reduce((n, c) => n + c.cells, 0)} cells` : "The two BINs have identical tables."}</b>
        <span className="muted">B − A · <span className="sw" style={{ background: "var(--accent)" }} /> less in B <span className="sw" style={{ background: "var(--accent2)" }} /> more in B, stronger = bigger</span>
        <span className="spacer" />
        <Seg label="Difference as" value={mode} onChange={(v) => s.setDiffPct(v === "pct")} options={[{ v: "abs", label: "Δ abs" }, { v: "pct", label: "Δ %" }]} />
      </div>
      <div className="cmpcards">
        {changes.map((c) => <ChangeCard key={c.name} name={c.name} category={c.category} cells={c.cells} range={changeRange(c, mode)} a={a} b={b} onOpen={() => open(c.name)} />)}
      </div>
      {w.tab === "overview" && changes.some((c) => c.kind === "switch") && <div className="hint">Switches are listed with “switch changed”; open them in Tune to see the states.</div>}
    </div>
  );
}

function ChangeCard({ name, category, cells, range, a, b, onOpen }: { name: string; category: string; cells: number; range: string; a: Uint8Array; b: Uint8Array; onOpen: () => void }) {
  const s = useStore();
  const theme = useThemeTick();
  const can = useRef<HTMLCanvasElement>(null);
  const grid = useMemo(() => {
    const t = s.resolved?.tables.get(name);
    if (!t) return null;
    try {
      const ma = readTable(t, a, s.colMajor), mb = readTable(t, b, s.colMajor);
      if ((ma.kind !== "3D" && ma.kind !== "2D") || ma.values.length !== mb.values.length) return null;
      const d = Float64Array.from(mb.values, (v, k) => (s.diffPct ? (Math.abs(ma.values[k]) > 1e-9 ? ((v - ma.values[k]) / Math.abs(ma.values[k])) * 100 : NaN) : v - ma.values[k]));
      return { sx: ma.sx, sy: ma.sy, d };
    } catch { return null; }
  }, [s.resolved, name, a, b, s.colMajor, s.diffPct]);
  const W = 220, H = grid ? Math.max(24, Math.min(150, Math.round((W * grid.sy) / grid.sx))) : 0;
  useEffect(() => { if (grid && can.current) drawDeltaMini(can.current, W, H, grid.sx, grid.sy, grid.d); });
  void theme;
  return (
    <button className="cmpcard" onClick={onOpen} title={grid ? "Open side by side" : name}>
      <div className="ct"><CatIcon category={category} /><span className="cn">{name}</span></div>
      <div className="cm"><span className="muted">{catLabel(category)}</span><span className="mono">{cells} · {range}</span></div>
      {grid && <canvas ref={can} style={{ width: W, height: H }} />}
    </button>
  );
}

// ------------------------------------------------------------------ maps side by side
const SHOW: { v: CmpShow; label: string; title: string }[] = [
  { v: "values", label: "Map values", title: "The table in each BIN" },
  { v: "afr", label: "AFR error", title: "Mean AFR error per cell from each side's log (measured / your target − 1)" },
  { v: "knock", label: "Knock", title: "Knock retard per cell from each side's log" },
  { v: "hits", label: "Samples", title: "How many log samples landed in each cell" },
];

function Maps({ a, b }: { a: Uint8Array | null; b: Uint8Array | null }) {
  const s = useStore();
  const w = s.cmpWs;
  const grids = useMemo(() => {
    const r = s.resolved;
    if (!r) return [];
    return s.tableNames.filter((n) => /^(2D|3D)$/.test(r.tables.get(n)?.attrs.type ?? "")).sort((p, q) => overviewRank(p) - overviewRank(q) || p.localeCompare(q));
  }, [s.resolved, s.tableNames]);
  const changedNames = useMemo(() => {
    if (!a || !b || !s.resolved || a.length !== b.length) return [];
    const ch = new Set(tableChanges(s.resolved, grids, b, a, s.colMajor).map((c) => c.name));
    return grids.filter((n) => ch.has(n));
  }, [a, b, s.resolved, grids, s.colMajor]);
  const names = w.allTables || !changedNames.length ? grids : changedNames;
  const [hov, setHov] = useState<[number, number] | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; cell: [number, number] } | null>(null);
  // the side whose BIN is open can be written (Ctrl Z in Tune undoes it); the other side is the source
  const tgtKey: "a" | "b" | null = sameFile(w.b.bin, s.binPath) ? "b" : sameFile(w.a.bin, s.binPath) ? "a" : null;
  // knock goes with the timing map, AFR error with the fuel map
  const setShow = (show: CmpShow) => {
    const p: Partial<typeof w> = { show };
    if (show === "knock" && w.table === "Fuel Injection - Base" && grids.includes("Ignition Timing - Base")) p.table = "Ignition Timing - Base";
    if (show === "afr" && w.table === "Ignition Timing - Base" && grids.includes("Fuel Injection - Base")) p.table = "Fuel Injection - Base";
    s.setCmpWs(p);
  };
  const A = useSide(w.a, a, w.table), B = useSide(w.b, b, w.table);
  const [sel, setSel] = useState<Sel | null>(null);
  const chg = useMemo(() => (A.m && B.m && a && b && a.length === b.length ? changedCells(B.m, b, a) : NONE), [A.m, B.m, a, b]);
  const oa = sideOverlay(A, w.show, w.minHits), ob = sideOverlay(B, w.show, w.minHits);
  const mapDelta = w.show === "values" || w.deltaOf === "map";
  const delta = useMemo(() => deltaModel(A, B, mapDelta ? "values" : w.show, w.minHits, oa.ov, ob.ov), [A, B, w.show, mapDelta, w.minHits, oa.ov, ob.ov]);
  const ed = tgtKey ? { tgtKey, tgt: tgtKey === "b" ? B : A, src: tgtKey === "b" ? A : B, srcName: api.baseName(tgtKey === "b" ? w.a.bin : w.b.bin), tgtName: api.baseName(s.binPath) } : null;
  const onCellMenu = (cell: [number, number], e: React.MouseEvent) => {
    const k = cell[1] * (A.m?.sx ?? 1) + cell[0];
    const inSel = sel && (() => { const n = norm(sel); return cell[0] >= n.x0 && cell[0] <= n.x1 && cell[1] >= n.y0 && cell[1] <= n.y1; })();
    if (!inSel) setSel({ x0: cell[0], y0: cell[1], x1: cell[0], y1: cell[1] });
    void k;
    setMenu({ x: e.clientX, y: e.clientY, cell });
  };
  const logHint = (d: SideData, k: string) => (!d.log ? `no log for ${k}` : d.xi < 0 || (d.m?.kind === "3D" && d.yi < 0) ? `${k}: the log has no channels for this table's axes` : "");
  const hints = w.show === "values" ? [] : [logHint(A, "A"), logHint(B, "B")].filter(Boolean);
  return (
    <div className="cmpmaps">
      <div className="ovc">
        <div className="r">
          <span className="lbl">Table</span>
          <select className="input chsel" style={{ maxWidth: 320 }} value={names.includes(w.table) ? w.table : ""} onChange={(e) => { s.setCmpWs({ table: e.target.value }); setSel(null); }} aria-label="Table">
            {!names.includes(w.table) && <option value="">{w.table ? `${w.table} (unchanged)` : "— choose —"}</option>}
            {names.map((n) => <option key={n}>{n}</option>)}
          </select>
          <label className="check" title="List every 2D / 3D table, not only the ones that differ between A and B"><input type="checkbox" checked={w.allTables} onChange={(e) => s.setCmpWs({ allTables: e.target.checked })} />All tables{!w.allTables && changedNames.length ? <span className="muted"> ({changedNames.length} changed)</span> : null}</label>
          <span className="lbl">Show</span>
          <Seg label="Show" value={w.show} onChange={setShow} options={SHOW} />
          {w.show === "knock" && <Seg label="Knock statistic" value={w.knockStat} onChange={(knockStat) => s.setCmpWs({ knockStat })} options={[{ v: "min", label: "Worst" }, { v: "mean", label: "Mean" }]} />}
          {w.show !== "values" && (
            <label className="numf"><span>Min samples</span><input className="input num" type="number" min={1} max={100} value={w.minHits} style={{ width: 52 }} onChange={(e) => s.setCmpWs({ minHits: Math.max(1, Math.min(100, parseInt(e.target.value) || 1)) })} /></label>
          )}
          <span className="spacer" />
          <label className="check"><input type="checkbox" checked={w.delta} onChange={(e) => s.setCmpWs({ delta: e.target.checked })} />Δ column</label>
          {w.delta && w.show !== "values" && <Seg label="Δ shows" value={w.deltaOf} onChange={(deltaOf) => s.setCmpWs({ deltaOf })} options={[{ v: "map", label: "Map change", title: "How the table changed between the BINs (did the change hit these cells?)" }, { v: "log", label: "Log change", title: "B − A of the log statistic shown left" }]} />}
          {w.delta && mapDelta && <Seg label="Difference as" value={s.diffPct ? "pct" : "abs"} onChange={(v) => s.setDiffPct(v === "pct")} options={[{ v: "abs", label: "Δ abs" }, { v: "pct", label: "Δ %" }]} />}
        </div>
        {hints.length > 0 && <div className="r muted" style={{ fontSize: 12.5 }}>{hints.join(" · ")}</div>}
      </div>
      {!a || !b ? <div className="empty">Choose a BIN for A and B above.</div> : !A.m || !B.m ? <div className="empty">Pick a 2D or 3D table.</div> : (
        <>
          <div className={"cmpgrids" + (w.delta ? " three" : "")}>
            <GridCol title={`A · ${api.baseName(w.a.bin)}`} sub={A.log ? api.baseName(A.log.path ?? A.log.name) : "no log"} m={oa.m!} ov={oa.ov} changed={chg} sel={sel} setSel={setSel} hov={hov} setHov={setHov} onCellMenu={onCellMenu} />
            <GridCol title={`B · ${api.baseName(w.b.bin)}`} sub={B.log ? api.baseName(B.log.path ?? B.log.name) : "no log"} m={ob.m!} ov={ob.ov} changed={chg} sel={sel} setSel={setSel} hov={hov} setHov={setHov} onCellMenu={onCellMenu} />
            {w.delta && delta && <GridCol title={mapDelta ? `Δ ${w.table} B − A` : "Δ B − A"} sub={mapDelta ? (s.diffPct ? "in % of A" : "map change") : delta.sub} m={delta.m} ov={delta.ov} orig={delta.orig} diff={delta.diff} changed={delta.changed} sel={sel} setSel={setSel} hov={hov} setHov={setHov} onCellMenu={onCellMenu} />}
          </div>
          <AreaPanel A={A} B={B} sel={sel} ed={ed} />
          {menu && sel && <CellMenu x={menu.x} y={menu.y} sel={sel} ed={ed} close={() => setMenu(null)} />}
        </>
      )}
    </div>
  );
}

/** Δ grid: map values as a diff (abs / %), log statistics as B − A where both sides have enough samples. */
function deltaModel(A: SideData, B: SideData, show: CmpShow, minHits: number, ova: OverlayData | null, ovb: OverlayData | null) {
  if (!A.m || !B.m || A.m.values.length !== B.m.values.length) return null;
  if (show === "values") return { m: B.m, orig: A.m, diff: true, ov: null, changed: changedSet(A.m, B.m), sub: "B − A" };
  if (!ova?.stat || !ovb?.stat || !ova.cnt || !ovb.cnt) return null;
  const N = A.m.values.length, stat = new Float64Array(N).fill(NaN), cnt = new Int32Array(N), vals = new Array<number>(N).fill(0);
  for (let k = 0; k < N; k++) {
    if (ova.cnt[k] < minHits || ovb.cnt[k] < minHits) continue;
    const d = ovb.stat[k] - ova.stat[k];
    if (!isFinite(d)) continue;
    stat[k] = d; vals[k] = d; cnt[k] = Math.min(ova.cnt[k], ovb.cnt[k]);
  }
  const unit = show === "afr" ? "%" : show === "knock" ? "°" : "samples";
  const sub = show === "afr" ? "AFR error B − A (points): − = B richer" : show === "knock" ? "knock B − A: − = more knock in B" : "samples B − A";
  return { m: viewModel(A.m, vals, unit, show === "knock" ? 2 : show === "afr" ? 1 : 0), orig: null, diff: false, ov: { pts: [], stat, cnt, kind: show === "afr" ? "afr" : "generic", chName: sub, used: 0, total: 0 } as OverlayData, changed: NONE, sub };
}
const changedSet = (a: TableModel, b: TableModel) => { const c = new Set<number>(); for (let k = 0; k < a.values.length; k++) if (Math.abs(a.values[k] - b.values[k]) > 1e-9) c.add(k); return c; };

function GridCol({ title, sub, m, ov, orig = null, diff = false, changed, sel, setSel, hov, setHov, onCellMenu }: { title: string; sub: string; m: TableModel; ov: OverlayData | null; orig?: TableModel | null; diff?: boolean; changed: Set<number>; sel: Sel | null; setSel: (s: Sel | null) => void; hov: [number, number] | null; setHov: (c: [number, number] | null) => void; onCellMenu?: (c: [number, number], e: React.MouseEvent) => void }) {
  const s = useStore();
  const [ref, size] = useSize<HTMLDivElement>();
  return (
    <section className="cmpcol" aria-label={title}>
      <div className="cmpcolh"><b className="mono">{title}</b><span className="muted">{sub}</span></div>
      <div className="cmpcolg" ref={ref}>
        {size.w > 0 && <MapGrid m={m} orig={orig} changed={changed} jumps={NONE} overlay={ov} cursor={null} diff={diff} diffPct={s.diffPct} selection={sel} onSelection={setSel} linkHover={hov} onHover={setHov} onCellMenu={onCellMenu} fit={{ w: Math.max(160, size.w - 4), h: Math.max(120, size.h - 4) }} />}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ selected area: A vs B
function AreaPanel({ A, B, sel, ed }: { A: SideData; B: SideData; sel: Sel | null; ed: EditCtx | null }) {
  const s = useStore();
  const stats = (d: SideData): RegionStats | null => {
    if (!sel || !d.m) return null;
    const log = d.log;
    if (!log) return regionStats({ log: { name: "", t: [], cols: [], base: 0, live: false, markers: [] } as unknown as Log, m: d.m, xi: -1, yi: -1, sel, wb: -1, lag: 0, target: () => NaN, knock: -1, cyl: [] });
    const li = findCol(log, "load"), ri = findCol(log, "rpm");
    const cyl = [1, 2, 3, 4, 5, 6].map((n) => log.cols.findIndex((c) => c.name === `Knock Sensor Cylinder ${n} (?)` || c.name.startsWith(`Knock Sensor Cylinder ${n}`))).filter((i) => i >= 0);
    return regionStats({
      log, m: d.m, xi: d.xi, yi: d.yi, sel, pass: d.pass, wb: resolveCol(log, "@wb"), lag: s.wbLag,
      target: (i) => (li >= 0 && ri >= 0 ? sampleGrid(s.afrTarget, log.cols[li].data[i], log.cols[ri].data[i]) : NaN),
      knock: resolveCol(log, "@knock"), cyl: cyl.length === 6 ? cyl : [],
    });
  };
  const a = useMemo(() => stats(A), [A, sel, s.wbLag, s.afrTarget, s.logRev]);
  const b = useMemo(() => stats(B), [B, sel, s.wbLag, s.afrTarget, s.logRev]);
  if (!sel) return <div className="cmparea muted">Select cells in any map (drag) to compare that area: samples, AFR error, knock events per 10 s and which cylinder jumped.</div>;
  const n = norm(sel), m = A.m!;
  const where = `${m.kind === "3D" && m.y ? `${m.y.labels[n.y0]}${n.y1 > n.y0 ? "–" + m.y.labels[n.y1] : ""} rpm × ` : ""}${m.x!.labels[n.x0]}${n.x1 > n.x0 ? "–" + m.x!.labels[n.x1] : ""}`;
  const per10 = (r: RegionStats | null) => (r && r.secs > 0 ? (r.events / r.secs) * 10 : NaN);
  const rows: [string, (r: RegionStats | null) => number, number, string][] = [
    [`Map mean (${m.units.replace(/\s*\[.*\]$/, "")})`, (r) => r?.mapMean ?? NaN, m.decimals, ""],
    ["Samples", (r) => r?.n ?? NaN, 0, ""],
    ["Time in area (s)", (r) => r?.secs ?? NaN, 1, ""],
    ["AFR error (%)", (r) => r?.afrErr ?? NaN, 1, "− rich · + lean"],
    ["Knock steps", (r) => r?.events ?? NaN, 0, ""],
    ["… per 10 s in area", per10, 2, "lower is better"],
    ["Worst knock (°)", (r) => r?.worst ?? NaN, 2, ""],
  ];
  const cylTxt = (r: RegionStats | null) => (r?.cyl ? r.cyl.map((c, i) => (c ? `${i + 1}: ${c}` : "")).filter(Boolean).join(" · ") || "—" : "not logged");
  return (
    <div className="cmparea">
      <table className="areatbl">
        <thead><tr><th>Area {where}</th><th>A</th><th>B</th><th>B − A</th><th /></tr></thead>
        <tbody>
          {rows.map(([label, f, dec, note]) => {
            const va = f(a), vb = f(b);
            return <tr key={label}><td>{label}</td><td className="mono">{isFinite(va) ? fmtNum(va, dec) : "—"}</td><td className="mono">{isFinite(vb) ? fmtNum(vb, dec) : "—"}</td><td className="mono">{sgn(vb - va, dec)}</td><td className="muted">{note}</td></tr>;
          })}
          <tr><td>Cylinder with the biggest jump</td><td className="mono">{cylTxt(a)}</td><td className="mono">{cylTxt(b)}</td><td /><td className="muted">per knock step</td></tr>
        </tbody>
      </table>
      {ed && <EditRow sel={sel} ed={ed} />}
    </div>
  );
}

// ------------------------------------------------------------------ writing into the open BIN
interface EditCtx { tgtKey: "a" | "b"; tgt: SideData; src: SideData; srcName: string; tgtName: string }
const sameFile = (a: string, b: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const cellsOf = (sel: Sel, sx: number) => { const n = norm(sel), out: number[] = []; for (let y = n.y0; y <= n.y1; y++) for (let x = n.x0; x <= n.x1; x++) out.push(y * sx + x); return out; };

/** fuel: source map × (1 + AFR error × strength) · timing: source map + knock × strength (only where it knocked) */
function suggestion(cells: number[], ed: EditCtx, mode: "fuel" | "timing", strength: number, minHits: number) {
  const { src, tgt } = ed;
  const v = tgt.m!.values.slice(), out = new Set<number>();
  let noData = 0;
  for (const k of cells) {
    const n = src.cs?.n[k] ?? 0;
    if (n < minHits) { noData++; continue; }
    let nv = NaN;
    if (mode === "fuel") { const e = src.err?.[k]; if (e != null && isFinite(e)) nv = src.m!.values[k] * (1 + (e / 100) * strength); }
    else { const kn = src.knock?.[k]; if (kn != null && kn < 0) nv = src.m!.values[k] + kn * strength; }
    if (!isFinite(nv)) { noData++; continue; }
    if (Math.abs(nv - v[k]) > 1e-9) { v[k] = nv; out.add(k); }
  }
  return { v, cells: out, noData };
}

function useEditMode(): { mode: "fuel" | "timing"; strength: number } {
  const s = useStore();
  const w = s.cmpWs;
  const timing = w.show === "knock" || (w.show !== "afr" && /ignition|timing/i.test(w.table));
  const view = s.views.find((v) => v.kind === (timing ? "timing" : "fuel")) as { strength?: number } | undefined;
  return { mode: timing ? "timing" : "fuel", strength: view?.strength ?? (timing ? 1.1 : 0.7) };
}

function EditRow({ sel, ed }: { sel: Sel; ed: EditCtx }) {
  const s = useStore();
  const w = s.cmpWs;
  const { mode, strength } = useEditMode();
  const [val, setVal] = useState("");
  const m = ed.tgt.m!;
  const cells = cellsOf(sel, m.sx);
  const sug = suggestion(cells, ed, mode, strength, w.minHits);
  const take = () => { const v = m.values.slice(), c = new Set<number>(); for (const k of cells) if (Math.abs(ed.src.m!.values[k] - v[k]) > 1e-9) { v[k] = ed.src.m!.values[k]; c.add(k); } return { v, c }; };
  const tk = take();
  const setTo = () => { const n = parseFloat(val.replace(",", ".")); if (!isFinite(n)) return; const v = m.values.slice(); for (const k of cells) v[k] = n; void applyToRom(w.table, m.sx, new Set(cells), v, `Set in Compare`); };
  return (
    <div className="editrow">
      <b>Write into {ed.tgtName}</b>
      <button className="btn sm primary" disabled={!sug.cells.size} title={mode === "fuel" ? `${ed.srcName} map × (1 + AFR error × ${strength}) from ${ed.srcName}'s log` : `${ed.srcName} map + knock × ${strength}, only cells that knocked`}
        onClick={() => applyToRom(w.table, m.sx, sug.cells, sug.v, `${mode === "fuel" ? "Fuel" : "Timing"} suggestion from ${ed.srcName} log (Compare)`)}>
        {mode === "fuel" ? "Fuel" : "Timing"} suggestion · {sug.cells.size} cell{sug.cells.size === 1 ? "" : "s"}
      </button>
      {sug.noData > 0 && <span className="muted">{sug.noData} without {mode === "fuel" ? "enough data" : "knock"}</span>}
      <button className="btn sm" disabled={!tk.c.size} onClick={() => applyToRom(w.table, m.sx, tk.c, tk.v, `Values from ${ed.srcName} (Compare)`)}>Take {ed.srcName.replace(/\.bin$/i, "")} values · {tk.c.size}</button>
      <span className="unitbox" style={{ width: 120 }}><input value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === "Enter" && setTo()} placeholder="value" aria-label="Set value" /><span>{m.units.replace(/\s*\[.*\]$/, "").slice(0, 8)}</span></span>
      <button className="btn sm" disabled={!isFinite(parseFloat(val.replace(",", ".")))} onClick={setTo}>Set {cells.length}</button>
      <span className="muted">Undo with Ctrl Z · nothing is saved until Save copy</span>
    </div>
  );
}

/** Right-click menu on a cell of the Compare maps. */
function CellMenu({ x, y, sel, ed, close }: { x: number; y: number; sel: Sel; ed: EditCtx | null; close: () => void }) {
  const s = useStore();
  const w = s.cmpWs;
  const { mode, strength } = useEditMode();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", off); window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", off); window.removeEventListener("keydown", esc); };
  }, [close]);
  const n = norm(sel), count = (n.x1 - n.x0 + 1) * (n.y1 - n.y0 + 1);
  const what = count === 1 ? "this cell" : `${count} cells`;
  const go = () => { s.selectTable(w.table); s.setSelection(sel); s.setWorkspace("tune"); close(); };
  const m = ed?.tgt.m;
  const sug = ed && m ? suggestion(cellsOf(sel, m.sx), ed, mode, strength, w.minHits) : null;
  const take = () => { if (!ed || !m) return; const v = m.values.slice(), c = new Set<number>(); for (const k of cellsOf(sel, m.sx)) if (Math.abs(ed.src.m!.values[k] - v[k]) > 1e-9) { v[k] = ed.src.m!.values[k]; c.add(k); } close(); void applyToRom(w.table, m.sx, c, v, `Values from ${ed.srcName} (Compare)`); };
  return (
    <div ref={ref} className="menu cellmenu" role="menu" style={{ position: "fixed", left: Math.min(x, window.innerWidth - 300), top: Math.min(y, window.innerHeight - 160), zIndex: 50 }}>
      <button className="mi" onClick={go}>Show {what} in Tune<span className="sub">{api.baseName(s.binPath)}</span></button>
      {ed && m && <>
        <hr />
        <button className="mi" disabled={!sug?.cells.size} onClick={() => { close(); if (sug) void applyToRom(w.table, m.sx, sug.cells, sug.v, `${mode === "fuel" ? "Fuel" : "Timing"} suggestion from ${ed.srcName} log (Compare)`); }}>
          Write {mode} suggestion into {ed.tgtName}<span className="sub">{sug?.cells.size ? `${sug.cells.size} of ${count}` : mode === "fuel" ? "no data" : "no knock"}</span>
        </button>
        <button className="mi" onClick={take}>Take {ed.srcName} value{count === 1 ? "" : "s"}<span className="sub">into {ed.tgtName}</span></button>
      </>}
      {!ed && <div className="mi muted" style={{ cursor: "default" }}>Open A's or B's BIN to write into it</div>}
    </div>
  );
}

// ------------------------------------------------------------------ pulls (the overlay that was Analyze › Compare)
function PullsTab() {
  const s = useStore();
  const saved = (s.views.find((v) => v.kind === "compare") as CmpView | undefined) ?? null;
  const la = s.logs.find((l) => logKey(l) === s.cmpWs.a.log) ?? null;
  const lb = s.logs.find((l) => logKey(l) === s.cmpWs.b.log) ?? null;
  const log = lb ?? la ?? s.logs[s.logIdx] ?? null;
  if (!log) return <div className="empty">Choose a log for A and B above.</div>;
  if (!saved) return <div className="empty"><button className="btn primary" onClick={() => { const v = blankView("compare", "Compare"); s.saveView(v); }}>Create the pull compare</button></div>;
  // A / B follow the logs of the two sides; the pull of each side stays selectable below
  const side = (ref: CmpView["a"], l: Log | null) => (l ? { log: l.name, pull: ref.log === l.name ? ref.pull : 1 } : ref);
  const view: CmpView = { ...saved, a: side(saved.a, la), b: side(saved.b, lb) };
  return <div className="cmppulls"><ComparePage view={view} log={log} /></div>;
}
