// Tuning views (the "Tuning V1" spreadsheet, built in) and the data filter panel.
import { useMemo, useState } from "react";
import { useStore } from "../store.ts";
import * as api from "../lib/api.ts";
import { prettyName, resolveCol, type Log } from "../lib/log.ts";
import { fmtNum, readTable, type CellEdit, type TableModel } from "../lib/romdef.ts";
import { guessAxisCol, loggedTables } from "../lib/mapping.ts";
import { compile } from "../lib/expr.ts";
import { DEFAULT_FILTERS, logGetter, timeCut, timeKeep, type DataFilter } from "../lib/filters.ts";
import { cellStats, DEFAULT_AFR_TARGET, fuelSuggestion, parseGridTSV, targetFor, timingSuggestion, type CellStats, type Grid } from "../lib/tuning.ts";
import { norm, pasteTSV, selectionCells, selectionToTSV, type Sel } from "../lib/tableops.ts";
import type { FuelShow, FuelView, TimingShow, TimingView } from "../lib/views.ts";
import { axisPos, type OverlayData, type StatKind } from "../draw/overlay.ts";
import { afrFill, knockFill } from "../draw/util.ts";
import { MapGrid } from "./MapGrid.tsx";
import { useLoopModel, useMask, useThemeTick } from "./hooks.ts";
import { Seg } from "./ui.tsx";
import { BaseBinPicker, useBaseTable } from "./binsrc.tsx";

const NONE = new Set<number>();
const sgn = (v: number, d: number) => (v > 0 ? "+" : "") + fmtNum(v, d);

// ------------------------------------------------------------------ helpers
/** A ROM table as opened (the map the log was recorded with) and with the current edits. */
export function useRomTable(name: string) {
  const { resolved, bin, binOrig, colMajor } = useStore();
  return useMemo(() => {
    const t = resolved?.tables.get(name);
    if (!t || !bin) return { orig: null, cur: null };
    try {
      const cur = readTable(t, bin, colMajor);
      const orig = binOrig ? readTable(t, binOrig, colMajor) : cur;
      return cur.kind === "3D" && cur.x && cur.y ? { orig, cur } : { orig: null, cur: null };
    } catch { return { orig: null, cur: null }; }
  }, [resolved, bin, binOrig, colMajor, name]);
}

/** 3D tables of the ROM, fuel/ignition first. */
export function use3DTables(): string[] {
  const resolved = useStore((s) => s.resolved);
  return useMemo(() => {
    if (!resolved) return [];
    const all = [...resolved.tables.entries()].filter(([, t]) => t.attrs.type === "3D").map(([n]) => n);
    const pri = (n: string) => (/^Fuel Injection - Base$|^Ignition Timing - Base$/.test(n) ? 0 : /fuel|injection|ignition|timing/i.test(n) ? 1 : 2);
    return all.sort((a, b) => pri(a) - pri(b) || a.localeCompare(b));
  }, [resolved]);
}

/**
 * ROM tables whose axes are all logged in the current log (automatic match or the axes chosen in
 * Log › Axes from), fuel/ignition first. Without a log every table of the given kinds is listed.
 */
export function useLoggedTables(kinds: ("3D" | "2D")[] = ["3D"]): string[] {
  const { resolved, bin, colMajor, axMap, logs, logIdx } = useStore();
  const log = logs[logIdx] || null;
  const key = kinds.join();
  return useMemo(() => (resolved ? loggedTables(resolved, bin, colMajor, log, kinds, axMap) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resolved, bin, colMajor, axMap, log, key]);
}

/** Log channels for a ROM table's axes (saved choice, else automatic). */
export function useTableAxes(m: TableModel | null, log: Log) {
  const saved = useStore((s) => (m ? s.axMap[m.name] : undefined));
  return useMemo(() => ({ x: saved?.x || guessAxisCol(log, m?.x), y: saved?.y || guessAxisCol(log, m?.y) }), [saved, log, m]);
}

/** Sample filter for a value read `lag` samples later: both the sample and the value sample must pass. */
export function lagPass(mask: Uint8Array | null | undefined, lag: number): ((i: number) => boolean) | undefined {
  if (!mask) return undefined;
  const n = mask.length, l = Math.max(0, lag | 0);
  return (i) => !mask[i] && !mask[Math.min(n - 1, i + l)];
}

export const viewModel = (base: TableModel, values: ArrayLike<number>, units: string, decimals: number, name = base.name): TableModel => ({
  ...base, name, category: "View", units, decimals, values: Array.from(values), raw: [], storage: undefined, address: null,
});

/** Overlay from per-cell values; cells with fewer than `minHits` samples are hatched. */
export function statOverlay(cs: CellStats, stat: ArrayLike<number> | null, kind: StatKind, minHits: number, chName = ""): OverlayData {
  const N = cs.n.length;
  const cnt = new Int32Array(N), st = new Float64Array(N).fill(NaN);
  for (let k = 0; k < N; k++) {
    if (cs.n[k] < Math.max(1, minHits)) continue;
    cnt[k] = cs.n[k];
    st[k] = kind === "hits" ? cs.n[k] : stat ? stat[k] : NaN;
  }
  return { pts: [], stat: st, cnt, kind, chName, used: cs.used, total: 0 };
}

export const statRows = (cs: CellStats, k: number, unit: string, dec = 2): [string, React.ReactNode][] =>
  cs.n[k]
    ? [
        ["Samples", cs.n[k]],
        ["Mean", `${fmtNum(cs.mean[k], dec)} ${unit}`],
        ["Min … max", `${fmtNum(cs.min[k], dec)} … ${fmtNum(cs.max[k], dec)}`],
        ["Std dev", fmtNum(cs.sd[k], dec + 1)],
      ]
    : [["Samples", "none"]];

export function NumField({ label, value, onChange, step, min, max, help, w = 64 }: { label: string; value: number; onChange: (v: number) => void; step: number; min: number; max: number; help?: string; w?: number }) {
  return (
    <label className="numf" title={help}>
      <span>{label}</span>
      <input className="input num" type="number" step={step} min={min} max={max} value={value} style={{ width: w }}
        onChange={(e) => { const v = parseFloat(e.target.value); if (isFinite(v)) onChange(Math.max(min, Math.min(max, v))); }} />
    </label>
  );
}

export function FiltersBadge({ log }: { log: Log }) {
  const s = useStore();
  const res = useMask(log);
  const on = s.dataFilters.filter((f) => f.on).length;
  return (
    <button className={"btn sm" + (s.filterPanel ? " primary" : "")} onClick={() => s.setFilterPanel(!s.filterPanel)} title="Data filters: cut out decel, bad AFR readings, transients …">
      ⧩ {s.filtersOn ? `${on} filter${on === 1 ? "" : "s"} · ${res?.excluded ?? 0} samples cut out` : "Filters off"}
    </button>
  );
}

function TableSelect({ value, onChange }: { value: string; onChange: (n: string) => void }) {
  const names = useLoggedTables();
  return (
    <select className="input chsel" style={{ maxWidth: 300 }} value={names.includes(value) ? value : ""} onChange={(e) => onChange(e.target.value)} aria-label="ROM table">
      {!names.includes(value) && <option value="">{value ? `${value} (axes not in this log)` : "— choose —"}</option>}
      {names.map((n) => <option key={n}>{n}</option>)}
    </select>
  );
}

export async function applyToRom(table: string, sx: number, cells: Set<number>, v: number[], label: string) {
  const s = useStore.getState();
  if (!cells.size) return;
  if (!(await api.confirmDialog(`Write ${cells.size} cell${cells.size === 1 ? "" : "s"} into “${table}”?\n\nThe values are computed from the map as opened, so applying twice gives the same result. Undo with Ctrl Z; nothing is saved until you use Save copy.`, "Apply to ROM"))) return;
  s.selectTable(table);
  const edits: CellEdit[] = [...cells].map((k) => ({ x: k % sx, y: Math.floor(k / sx), v: v[k] }));
  s.applyEdits(edits, label);
  s.notify("ok", `${cells.size} cells written to ${table}`, "Orange marks in Tune show what changed.", { label: "Show in Tune", run: () => useStore.getState().setWorkspace("tune") });
}

function NoTable({ name }: { name: string }) {
  const s = useStore();
  return <div className="empty">{s.bin ? `The ROM has no 3D table “${name}”. Pick the table above.` : "Open your BIN first: the suggestions are computed from its table."}</div>;
}

/**
 * Selection + Ctrl C on an Analyze result grid. `asMap`: the grid shows values of `table` (map as opened /
 * suggested), so the copy keeps the cell positions and Ctrl V in Tune puts them at the same cells.
 */
export function useCellCopy() {
  const [sel, setSel] = useState<Sel | null>(null);
  const copy = (m: TableModel, table: string, asMap: boolean, from: string) => {
    if (!sel) return;
    const s = useStore.getState();
    const tsv = selectionToTSV(m, sel);
    const cells = selectionCells(m, sel);
    navigator.clipboard.writeText(tsv).catch(() => {});
    s.setCellClip(asMap ? { table, sx: m.sx, sy: m.sy, cells, tsv, from } : null);
    if (asMap) s.notify("ok", `Copied ${cells.length} cell${cells.length === 1 ? "" : "s"} of ${table}`, "Ctrl V in Tune puts them into the same cells (no selection needed).", { label: "Go to Tune", run: () => { const st = useStore.getState(); st.selectTable(table); st.setWorkspace("tune"); } });
    else s.notify("info", `Copied ${cells.length} values as text`, "These are not map values. Show the fuel/timing map or the suggested map to copy cells into the ROM.");
  };
  const onKey = (e: React.KeyboardEvent, m: TableModel | null, table: string, asMap: boolean, from: string) => {
    if (!m) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && sel) { copy(m, table, asMap, from); e.preventDefault(); }
    else if (e.key === "Escape") setSel(null);
  };
  return { sel, setSel, onKey };
}

/** ApplyBar note: what the suggestion is based on and where it is written. */
export function baseNote(base: { other: boolean; basePath: string }, differ: number, what: string, extra = "") {
  const open = api.baseName(useStore.getState().binPath);
  if (base.other) return `Suggestion from ${api.baseName(base.basePath)} (the map the log ran on), written into ${open}.${differ ? ` ${differ} ${what} already differ between them; only the suggested ones are overwritten.` : ""}${extra}`;
  return differ ? `${differ} ${what} of this table are already edited in Tune; applying overwrites the changed ones.${extra}` : `Based on ${open} as opened.${extra}`;
}

// ------------------------------------------------------------------ fuel correction
const FUEL_SHOW: { v: FuelShow; label: string; title: string }[] = [
  { v: "measured", label: "AFR measured", title: "Mean wideband AFR per cell (with WB lag)" },
  { v: "target", label: "AFR target", title: "Your target table — editable" },
  { v: "error", label: "AFR error %", title: "measured / target − 1" },
  { v: "current", label: "Fuel map", title: "The map the log was driven on (see “Log ran on”)" },
  { v: "suggested", label: "Suggested map", title: "map × (1 + error × strength)" },
  { v: "change", label: "Change %", title: "How much each cell changes" },
];

export function FuelPage({ view, log }: { view: FuelView; log: Log }) {
  const s = useStore();
  useThemeTick();
  const upd = (p: Partial<FuelView>) => s.saveView({ ...view, ...p });
  const base = useBaseTable(view.table, log);
  const { orig, cur } = base;
  const ax = useTableAxes(orig, log);
  const mask = useMask(log);
  const ai = resolveCol(log, view.afr), xi = resolveCol(log, ax.x), yi = resolveCol(log, ax.y), ti = resolveCol(log, "@afrT");
  const pass = useMemo(() => lagPass(mask?.mask, 0), [mask]);
  const passWb = useMemo(() => lagPass(mask?.mask, s.wbLag), [mask, s.wbLag]);
  const cs = useMemo(() => (orig && ai >= 0 && xi >= 0 && yi >= 0 ? cellStats(log.cols[xi].data, log.cols[yi].data, orig.x!.values, orig.y!.values, log.cols[ai].data, { pass: passWb, lag: s.wbLag }) : null), [orig, log, ai, xi, yi, passWb, s.wbLag, s.logRev]);
  const target = useMemo(() => {
    if (!orig) return null;
    if (view.targetFrom === "table") return targetFor(s.afrTarget, orig.x!.values, orig.y!.values);
    if (ti < 0 || xi < 0 || yi < 0) return null;
    return Array.from(cellStats(log.cols[xi].data, log.cols[yi].data, orig.x!.values, orig.y!.values, log.cols[ti].data, { pass }).mean);
  }, [orig, view.targetFrom, s.afrTarget, ti, xi, yi, log, pass]);
  const err = useMemo(() => (cs && target ? Float64Array.from(cs.mean, (v, k) => (v / target[k] - 1) * 100) : null), [cs, target]);
  const sug = useMemo(() => (orig && cs && target ? fuelSuggestion(orig.values, cs.mean, cs.n, target, view.strength, view.minHits) : null), [orig, cs, target, view.strength, view.minHits]);
  const [sel, setSel] = useState<Sel | null>(null);
  const cc = useCellCopy();
  let shown: TableModel | null = null;

  if (!orig) return <div className="tpage"><TuneHead><TableRow label="Fuel table" value={view.table} onChange={(table) => upd({ table })} /></TuneHead><NoTable name={view.table} /></div>;
  const sx = orig.sx;
  const editedInTune = cur ? cur.values.filter((v, k) => Math.abs(v - orig.values[k]) > 1e-9).length : 0;
  const cursorPos = log.t.length ? axisPos(orig, log, Math.min(s.cursor, log.t.length - 1), ax) : null;
  const deltas = sug ? [...sug.cells].map((k) => sug.delta[k]) : [];
  const show = view.show;

  let grid: React.ReactNode = null;
  let legend: React.ReactNode = null;
  const tip = (k: number): [string, React.ReactNode][] => {
    const rows: [string, React.ReactNode][] = cs ? statRows(cs, k, "AFR") : [];
    if (target) rows.push(["Target", fmtNum(target[k], 2)]);
    if (err && cs && cs.n[k]) rows.push(["AFR error", `${fmtNum(err[k], 1)} %`]);
    rows.push(["Map as opened", `${fmtNum(orig.values[k], orig.decimals)} ${orig.units}`]);
    if (sug && sug.cells.has(k)) rows.push(["Suggested", `${fmtNum(sug.v[k], orig.decimals)} (${sug.delta[k] > 0 ? "+" : ""}${fmtNum(sug.delta[k], 1)} %)`]);
    else if (cs && cs.n[k] && cs.n[k] < view.minHits) rows.push(["Suggested", `no change (fewer than ${view.minHits} samples)`]);
    return rows;
  };
  if (show === "target" && view.targetFrom === "table") {
    grid = <TargetEditor sel={sel} setSel={setSel} />;
    legend = <span>Your AFR target table (saved automatically). Select cells and type a value, or paste a whole table from Excel with <span className="kbd">Ctrl V</span> (first row = load, first column = RPM).</span>;
  } else if (!cs) {
    grid = <div className="empty">{ai < 0 ? "The log has no wideband AFR channel." : "The log has no channels for this table's axes. Set them in Map + log → Axes from."}</div>;
  } else {
    let m: TableModel = orig, ov: OverlayData | null = null, changed = NONE;
    if (show === "measured") { m = viewModel(orig, cs.mean, "AFR", 2); ov = statOverlay(cs, cs.mean, "generic", view.minHits, "AFR measured"); legend = <span>Mean AFR per cell · <span className="hatchsw" /> {hatchTxt(view.minHits)} · hover a cell for min, max and std dev</span>; }
    else if (show === "target") { m = viewModel(orig, target ?? [], "AFR", 2); ov = target ? statOverlay(cs, target, "generic", view.minHits) : null; legend = <span>Mean of the ECU's AFR target channel per cell</span>; }
    else if (show === "error") { m = viewModel(orig, err ?? [], "%", 1); ov = statOverlay(cs, err, "afr", view.minHits); legend = <AfrLegend minHits={view.minHits} />; }
    else if (show === "current") { m = viewModel(orig, orig.values, orig.units, orig.decimals); changed = sug?.cells ?? NONE; legend = <span>{orig.name} as opened · <span className="modsw" /> cells the suggestion would change</span>; }
    else if (show === "suggested") { m = viewModel(orig, sug!.v, orig.units, orig.decimals); changed = sug!.cells; legend = <span>Suggested values · <span className="modsw" /> changed cells (only cells with at least {view.minHits} samples)</span>; }
    else { m = viewModel(orig, sug!.delta, "%", 1); ov = statOverlay(cs, sug!.delta, "afr", view.minHits); legend = <ChangeLegend kind="fuel" />; }
    shown = m;
    grid = <MapGrid m={m} orig={null} changed={changed} jumps={NONE} overlay={ov} cursor={cursorPos} logName={log.name} tipRows={tip} selection={cc.sel} onSelection={cc.setSel} />;
  }
  const fuelAsMap = show === "current" || show === "suggested";
  return (
    <div className="tpage">
      <TuneHead>
        <TableRow label="Fuel table" value={view.table} onChange={(table) => upd({ table })}>
          <span>AFR from <ChSel log={log} value={view.afr} onChange={(afr) => upd({ afr })} /></span>
          <BaseBinPicker log={log} {...base} />
          <span>Target <Seg label="Target source" value={view.targetFrom} onChange={(targetFrom) => upd({ targetFrom })} options={[{ v: "table", label: "My target table" }, { v: "ecu", label: "ECU AFR_Target", disabled: ti < 0 }]} /></span>
        </TableRow>
        <div className="r">
          <span className="lbl">Correction</span>
          <NumField label="Strength" value={view.strength} step={0.05} min={0.05} max={1.5} onChange={(strength) => upd({ strength })} help="1.0 = correct the full AFR error, 0.7 = 70 % of it (corrFact in the spreadsheet)" />
          <NumField label="Min samples per cell" value={view.minHits} step={1} min={1} max={100} onChange={(minHits) => upd({ minHits })} w={56} />
          <span className="muted">WB lag {s.wbLag} sample{s.wbLag === 1 ? "" : "s"}</span>
          <span className="spacer" />
          <FiltersBadge log={log} />
        </div>
        <div className="r">
          <span className="lbl">Show</span>
          <Seg label="Show" value={show} onChange={(v) => { upd({ show: v }); setSel(null); }} options={FUEL_SHOW} />
          {shown && <span className="muted" style={{ fontSize: 12.5 }}>{cc.sel ? <>Ctrl C copies the selection{fuelAsMap ? " · Ctrl V in Tune puts it into the same cells" : " as text"}</> : "Drag to select cells, Ctrl C to copy"}</span>}
        </div>
      </TuneHead>
      <div className="gridwrap" tabIndex={shown ? 0 : undefined} onKeyDown={(e) => shown && cc.onKey(e, shown, view.table, fuelAsMap, `${show === "suggested" ? "suggested" : "map"} · ${log.name}`)}>{grid}</div>
      <div className="legend">{legend}</div>
      <ApplyBar
        info={sug ? (sug.cells.size ? `${sug.cells.size} cells with ≥ ${view.minHits} samples · change ${sgn(Math.min(...deltas), 1)} … ${sgn(Math.max(...deltas), 1)} %` : `No cell has ${view.minHits}+ samples after filtering.`) : ""}
        note={baseNote(base, editedInTune, "cells")}
        disabled={!sug || !sug.cells.size}
        label={`Apply to ${view.table}`}
        onApply={() => sug && applyToRom(view.table, sx, sug.cells, sug.v, `Fuel correction from ${log.name}`)}
      />
    </div>
  );
}

const hatchTxt = (minHits: number) => (minHits > 1 ? `fewer than ${minHits} samples` : "no samples");

function AfrLegend({ minHits = 1 }: { minHits?: number }) {
  const sw = (bg: string) => <span className="sw" style={{ background: bg }} />;
  return <span><b style={{ color: "var(--fg)" }}>Mean AFR error per cell:</b> {sw(afrFill(-10))}rich (−10 %) {sw(afrFill(0))}on target {sw(afrFill(10))}lean (+10 %) <span className="hatchsw" /> {hatchTxt(minHits)}</span>;
}
function ChangeLegend({ kind }: { kind: "fuel" | "timing" }) {
  const sw = (bg: string) => <span className="sw" style={{ background: bg }} />;
  return kind === "fuel"
    ? <span>{sw(afrFill(10))}more fuel (cell was lean) {sw(afrFill(-10))}less fuel (cell was rich) <span className="hatchsw" /> no change</span>
    : <span>{sw(knockFill(-0.75))}{sw(knockFill(-2.25))}timing removed (°) <span className="hatchsw" /> no change · timing is never added</span>;
}

export function TuneHead({ children }: { children: React.ReactNode }) {
  return <div className="ovc">{children}</div>;
}
function TableRow({ label, value, onChange, children }: { label: string; value: string; onChange: (n: string) => void; children?: React.ReactNode }) {
  return <div className="r"><span className="lbl">{label}</span><TableSelect value={value} onChange={onChange} />{children}</div>;
}
export function ChSel({ log, value, onChange }: { log: Log; value: string; onChange: (v: string) => void }) {
  const i = resolveCol(log, value);
  return (
    <select className="input chsel" value={i >= 0 ? log.cols[i].name : ""} onChange={(e) => onChange(e.target.value)} aria-label="Channel">
      {i < 0 && <option value="">— not in this log —</option>}
      {log.cols.map((c) => <option key={c.name} value={c.name}>{prettyName(c.name).name}</option>)}
    </select>
  );
}

export function ApplyBar({ info, note, disabled, label, onApply }: { info: string; note: string; disabled: boolean; label: string; onApply: () => void }) {
  return (
    <div className="applybar">
      <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
        <b className="mono" style={{ fontSize: 13 }}>{info}</b>
        <span className="muted" style={{ fontSize: 12.5 }}>{note}</span>
      </div>
      <span className="spacer" />
      <button className="btn primary" disabled={disabled} onClick={onApply}>{label}…</button>
    </div>
  );
}

/** Editable AFR target table with its own axes. */
function TargetEditor({ sel, setSel }: { sel: Sel | null; setSel: (s: Sel | null) => void }) {
  const s = useStore();
  const g = s.afrTarget;
  const [val, setVal] = useState("");
  const m: TableModel = useMemo(() => {
    const ax = (name: string, units: string, vals: number[]) => ({ name, units, decimals: 0, logparam: "", isStatic: false, values: vals, labels: vals.map((v) => fmtNum(v, 0)) });
    return { name: "AFR target", type: "3D", category: "View", units: "AFR", decimals: 2, fine: 0.1, coarse: 0.5, address: null, storagetype: "", desc: "", kind: "3D", sx: g.x.length, sy: g.y.length, values: g.v, raw: [], colMajor: false, x: ax("Load", "mg/stroke", g.x), y: ax("Engine Speed", "rpm", g.y) };
  }, [g]);
  const write = (edits: CellEdit[]) => {
    if (!edits.length) return;
    const v = g.v.slice();
    for (const e of edits) v[e.y * g.x.length + e.x] = e.v;
    s.setAfrTarget({ ...g, v });
  };
  const forSel = (f: (v: number) => number) => {
    if (!sel) return;
    const n = norm(sel), out: CellEdit[] = [];
    for (let y = n.y0; y <= n.y1; y++) for (let x = n.x0; x <= n.x1; x++) out.push({ x, y, v: +f(g.v[y * g.x.length + x]).toFixed(2) });
    write(out);
  };
  const onPaste = (e: React.ClipboardEvent) => {
    const text = e.clipboardData.getData("text");
    e.preventDefault();
    const full = parseGridTSV(text);
    if (full && full.x.length >= 2 && full.y.length >= 2) { s.setAfrTarget(full); s.notify("ok", "AFR target table pasted", `${full.x.length} × ${full.y.length} cells with its own axes`); return; }
    if (sel) write(pasteTSV(m, sel, text));
  };
  const onCopy = (e: React.ClipboardEvent) => {
    e.preventDefault();
    e.clipboardData.setData("text/plain", targetTSV(g));
    s.notify("ok", "AFR target copied", "Tab-separated with axes — pastes into Excel.");
  };
  return (
    <div className="tedit" tabIndex={0} onPaste={onPaste} onCopy={onCopy}
      onKeyDown={(e) => { if (e.key === "Escape") setSel(null); }}>
      <div className="tbar">
        <span className="muted">{sel ? `${(norm(sel).x1 - norm(sel).x0 + 1) * (norm(sel).y1 - norm(sel).y0 + 1)} cells selected` : "Select cells to edit"}</span>
        <input className="input num" style={{ width: 70, height: 28 }} placeholder="AFR" value={val} disabled={!sel} onChange={(e) => setVal(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { const v = parseFloat(val.replace(",", ".")); if (isFinite(v)) forSel(() => v); } }} aria-label="Set selected cells to" />
        <button className="btn sm" disabled={!sel || !isFinite(parseFloat(val.replace(",", ".")))} onClick={() => { const v = parseFloat(val.replace(",", ".")); forSel(() => v); }}>Set</button>
        <button className="btn sm" disabled={!sel} onClick={() => forSel((v) => v - 0.1)}>−0.1</button>
        <button className="btn sm" disabled={!sel} onClick={() => forSel((v) => v + 0.1)}>+0.1</button>
        <span className="spacer" />
        <button className="btn sm" onClick={() => { void navigator.clipboard?.writeText(targetTSV(g)); s.notify("ok", "AFR target copied", "Tab-separated with axes — pastes into Excel."); }}>Copy table</button>
        <button className="btn sm" disabled={JSON.stringify(g) === JSON.stringify(DEFAULT_AFR_TARGET)} onClick={async () => { if (await api.confirmDialog("Reset the AFR target table to the default?")) s.setAfrTarget(null); }}>Reset to default</button>
      </div>
      <MapGrid m={m} orig={null} changed={NONE} jumps={NONE} overlay={null} cursor={null} selection={sel} onSelection={setSel}
        tipRows={(k) => [["Target", `${fmtNum(g.v[k], 2)} AFR`], ["λ", fmtNum(g.v[k] / 14.7, 3)]]} />
    </div>
  );
}
const targetTSV = (g: Grid) => ["\t" + g.x.join("\t"), ...g.y.map((y, r) => [y, ...g.v.slice(r * g.x.length, (r + 1) * g.x.length)].join("\t"))].join("\r\n");

// ------------------------------------------------------------------ timing correction
const TIMING_SHOW: { v: TimingShow; label: string; title: string }[] = [
  { v: "knock", label: "Knock measured", title: "Knock retard per cell" },
  { v: "current", label: "Timing map", title: "The table as opened" },
  { v: "suggested", label: "Suggested map", title: "map + knock × strength" },
  { v: "change", label: "Change °", title: "Timing removed per cell" },
];

export function TimingPage({ view, log }: { view: TimingView; log: Log }) {
  const s = useStore();
  useThemeTick();
  const upd = (p: Partial<TimingView>) => s.saveView({ ...view, ...p });
  const base = useBaseTable(view.table, log);
  const { orig, cur } = base;
  const ax = useTableAxes(orig, log);
  const mask = useMask(log);
  const ki = resolveCol(log, view.knock), xi = resolveCol(log, ax.x), yi = resolveCol(log, ax.y);
  const pass = useMemo(() => lagPass(mask?.mask, 0), [mask]);
  const cs = useMemo(() => (orig && ki >= 0 && xi >= 0 && yi >= 0 ? cellStats(log.cols[xi].data, log.cols[yi].data, orig.x!.values, orig.y!.values, log.cols[ki].data, { pass }) : null), [orig, log, ki, xi, yi, pass, s.logRev]);
  const knock = cs ? (view.stat === "mean" ? cs.mean : cs.min) : null;
  const sug = useMemo(() => (orig && cs && knock ? timingSuggestion(orig.values, knock, cs.n, view.strength, view.minHits) : null), [orig, cs, knock, view.strength, view.minHits]);
  const cc = useCellCopy();
  let shown: TableModel | null = null;

  if (!orig) return <div className="tpage"><TuneHead><TableRow label="Timing table" value={view.table} onChange={(table) => upd({ table })} /></TuneHead><NoTable name={view.table} /></div>;
  const editedInTune = cur ? cur.values.filter((v, k) => Math.abs(v - orig.values[k]) > 1e-9).length : 0;
  const cursorPos = log.t.length ? axisPos(orig, log, Math.min(s.cursor, log.t.length - 1), ax) : null;
  const deltas = sug ? [...sug.cells].map((k) => sug.delta[k]) : [];
  const tip = (k: number): [string, React.ReactNode][] => {
    const rows: [string, React.ReactNode][] = cs ? statRows(cs, k, "°") : [];
    rows.push(["Map as opened", `${fmtNum(orig.values[k], orig.decimals)} ${orig.units}`]);
    if (sug && sug.cells.has(k)) rows.push(["Suggested", `${fmtNum(sug.v[k], orig.decimals)} (${fmtNum(sug.delta[k], 2)}°)`]);
    return rows;
  };
  let grid: React.ReactNode, legend: React.ReactNode = null;
  if (!cs || !knock) grid = <div className="empty">{ki < 0 ? "The log has no knock channel." : "The log has no channels for this table's axes."}</div>;
  else {
    let m: TableModel = orig, ov: OverlayData | null = null, changed = NONE;
    if (view.show === "knock") { m = viewModel(orig, knock, "°", 2); ov = statOverlay(cs, knock, "knock", view.minHits); legend = <span><b style={{ color: "var(--fg)" }}>{view.stat === "mean" ? "Mean" : "Worst"} knock retard per cell:</b> <span className="sw" style={{ background: knockFill(0) }} />none <span className="sw" style={{ background: knockFill(-0.75) }} />−0.75° <span className="sw" style={{ background: knockFill(-1.5) }} />−1.50° <span className="sw" style={{ background: knockFill(-2.25) }} />−2.25° or worse <span className="hatchsw" /> {hatchTxt(view.minHits)}</span>; }
    else if (view.show === "current") { m = viewModel(orig, orig.values, orig.units, orig.decimals); changed = sug?.cells ?? NONE; legend = <span>{orig.name} as opened · <span className="modsw" /> cells the suggestion would change</span>; }
    else if (view.show === "suggested") { m = viewModel(orig, sug!.v, orig.units, orig.decimals); changed = sug!.cells; legend = <span>Suggested values · <span className="modsw" /> changed cells</span>; }
    else { m = viewModel(orig, sug!.delta, "°", 2); ov = statOverlay(cs, Float64Array.from(sug!.delta, (d) => (d < 0 ? d : NaN)), "knock", view.minHits); legend = <ChangeLegend kind="timing" />; }
    shown = m;
    grid = <MapGrid m={m} orig={null} changed={changed} jumps={NONE} overlay={ov} cursor={cursorPos} logName={log.name} tipRows={tip} selection={cc.sel} onSelection={cc.setSel} />;
  }
  const timAsMap = view.show === "current" || view.show === "suggested";
  return (
    <div className="tpage">
      <TuneHead>
        <TableRow label="Timing table" value={view.table} onChange={(table) => upd({ table })}>
          <span>Knock from <ChSel log={log} value={view.knock} onChange={(knock) => upd({ knock })} /></span>
          <BaseBinPicker log={log} {...base} />
          <span>Use <Seg label="Knock statistic" value={view.stat} onChange={(stat) => upd({ stat })} options={[{ v: "mean", label: "Mean knock" }, { v: "min", label: "Worst knock" }]} /></span>
        </TableRow>
        <div className="r">
          <span className="lbl">Correction</span>
          <NumField label="Strength" value={view.strength} step={0.1} min={0.1} max={3} onChange={(strength) => upd({ strength })} help="timing removed = knock retard × strength (1.1 in the spreadsheet)" />
          <NumField label="Min samples per cell" value={view.minHits} step={1} min={1} max={100} onChange={(minHits) => upd({ minHits })} w={56} />
          <span className="muted">Only removes timing where the ECU pulled timing.</span>
          <span className="spacer" />
          <FiltersBadge log={log} />
        </div>
        <div className="r"><span className="lbl">Show</span><Seg label="Show" value={view.show} onChange={(v) => upd({ show: v })} options={TIMING_SHOW} />
          {shown && <span className="muted" style={{ fontSize: 12.5 }}>{cc.sel ? <>Ctrl C copies the selection{timAsMap ? " · Ctrl V in Tune puts it into the same cells" : " as text"}</> : "Drag to select cells, Ctrl C to copy"}</span>}
        </div>
      </TuneHead>
      <div className="gridwrap" tabIndex={shown ? 0 : undefined} onKeyDown={(e) => shown && cc.onKey(e, shown, view.table, timAsMap, `${view.show === "suggested" ? "suggested" : "map"} · ${log.name}`)}>{grid}</div>
      <div className="legend">{legend}</div>
      <ApplyBar
        info={sug ? (sug.cells.size ? `${sug.cells.size} cells with knock · ${fmtNum(Math.min(...deltas), 2)} … ${fmtNum(Math.max(...deltas), 2)}°` : "No knock in cells with enough samples. 👍") : ""}
        note={baseNote(base, editedInTune, "cells", " Values are rounded to the table's step (0.375°).")}
        disabled={!sug || !sug.cells.size}
        label={`Apply to ${view.table}`}
        onApply={() => sug && applyToRom(view.table, orig.sx, sug.cells, sug.v, `Timing correction from ${log.name}`)}
      />
    </div>
  );
}

// ------------------------------------------------------------------ data filters panel
export function FilterPanel({ log }: { log: Log }) {
  const s = useStore();
  const res = useMask(log);
  const [open, setOpen] = useState<string | null>(null);
  const list = s.dataFilters;
  const setF = (id: string, p: Partial<DataFilter>) => s.setDataFilters(list.map((f) => (f.id === id ? { ...f, ...p } : f)));
  const loop = useLoopModel();
  const get = useMemo(() => logGetter(log, s.pullOpts, loop), [log, s.logRev, s.pullOpts, loop]);
  const check = (expr: string) => { try { compile(expr, get); return ""; } catch (e) { return (e as Error).message; } };
  const full: [number, number] = [log.t[0] ?? 0, log.t[log.t.length - 1] ?? 0];
  const v = s.view;
  const zoomed = v && (v[0] > full[0] + 0.05 || v[1] < full[1] - 0.05);
  const pct = res && log.t.length ? Math.round((res.excluded / log.t.length) * 100) : 0;
  return (
    <aside className="fpanel" aria-label="Data filters">
      <div className="gehd">
        <b>Data filters</b>
        <label className="check" style={{ marginLeft: 6 }}><input type="checkbox" checked={s.filtersOn} onChange={(e) => s.setFiltersOn(e.target.checked)} />on</label>
        <span className="spacer" />
        <button className="btn sm quiet" onClick={() => s.setFilterPanel(false)} aria-label="Close">×</button>
      </div>
      <div className="fsum">
        {s.filtersOn ? <><b className="mono">{res?.excluded ?? 0}</b> of {log.t.length} samples cut out ({pct} %) — dimmed in charts, left out of maps, tables and scatter plots.</> : "Filters are off: every sample is used."}
      </div>
      <div className="gelist">
        {list.map((f) => {
          const r = res?.per[f.id];
          const err = open === f.id ? check(f.expr) : "";
          return (
            <div key={f.id} className={"frow" + (f.on ? " on" : "")}>
              <div className="fh">
                <input type="checkbox" checked={f.on} onChange={(e) => setF(f.id, { on: e.target.checked })} aria-label={`Use filter ${f.name}`} />
                <button className="fname-btn" onClick={() => setOpen(open === f.id ? null : f.id)} title={f.expr}>{f.name}</button>
                <span className="fcount mono" title={r && "skip" in r ? r.skip : undefined}>
                  {!f.on || !s.filtersOn ? "" : !r ? "" : "skip" in r ? "⚠" : r.n ? `−${r.n}` : "0"}
                </span>
              </div>
              {f.desc && open !== f.id && <div className="fdesc muted">{f.desc}</div>}
              {r && "skip" in r && f.on && <div className="fdesc" style={{ color: "var(--accent2)" }}>{r.skip}</div>}
              {open === f.id && (
                <div className="fedit">
                  <input className="input" value={f.name} onChange={(e) => setF(f.id, { name: e.target.value })} aria-label="Filter name" />
                  <input className="input mono" value={f.expr} onChange={(e) => setF(f.id, { expr: e.target.value })} aria-label="Cut out samples where" placeholder="[Throttle] < 2 and [RPM] > 1300" />
                  <div className="fdesc" style={err ? { color: "var(--danger-text)" } : undefined}>{err ? `⚠ ${err}` : "Cut out samples where this is true. Use and / or / not, [channels] and time."}</div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <span className="spacer" />
                    <button className="btn sm danger" onClick={() => { s.setDataFilters(list.filter((x) => x.id !== f.id)); setOpen(null); }}>Delete</button>
                    <button className="btn sm" onClick={() => setOpen(null)}>Done</button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="geft">
        <button className="btn" disabled={!zoomed} title={zoomed ? "" : "Zoom the chart to the part you want to remove first"}
          onClick={() => { if (!v) return; const f = timeCut(v[0] - full[0], v[1] - full[0]); s.setDataFilters([...list, f]); s.setView(null); s.notify("ok", f.name, "This part of the log is now left out."); }}>
          ✂ Cut out the zoomed time{zoomed && v ? ` (${fmtNum(v[0] - full[0], 1)}–${fmtNum(v[1] - full[0], 1)} s)` : ""}
        </button>
        <button className="btn" disabled={!zoomed} title={zoomed ? "Use only this part of the log; everything else is cut out" : "Zoom the chart to the part you want to keep first"}
          onClick={() => { if (!v) return; const f = timeKeep(v[0] - full[0], v[1] - full[0]); s.setDataFilters([...list.filter((x) => !x.id.startsWith("keep-")), f]); s.notify("ok", f.name, "Only this part of the log is used now."); }}>
          ◧ Keep only the zoomed time
        </button>
        <span className="muted" style={{ fontSize: 12 }}>For full-throttle pulls use ⚑ Pulls › Only pulls.</span>
        <div style={{ display: "flex", gap: 6 }}>
          <button className="btn sm" onClick={() => { const id = "f-" + Math.random().toString(36).slice(2, 8); s.setDataFilters([...list, { id, name: "My filter", expr: "[RPM] < 2000", on: true }]); setOpen(id); }}>+ Add filter</button>
          <button className="btn sm" onClick={() => { const have = new Set(list.map((f) => f.id)); s.setDataFilters([...list.map((f) => DEFAULT_FILTERS.find((d) => d.id === f.id) ?? f), ...DEFAULT_FILTERS.filter((d) => !have.has(d.id))]); }}>Restore built-ins</button>
        </div>
      </div>
    </aside>
  );
}
