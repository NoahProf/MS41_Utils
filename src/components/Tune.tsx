import { useEffect, useMemo, useRef, useState } from "react";
import { useStore, type OvMode } from "../store.ts";
import { fmtNum, quantize, type TableModel } from "../lib/romdef.ts";
import { jumpCells } from "../lib/changes.ts";
import { AFR_ERR, colByName, findCol, prettyName, type Log } from "../lib/log.ts";
import { guessAxisCol } from "../lib/mapping.ts";
import { norm, opAdd, opInterp, opMul, opSet, opSmooth, pasteTSV, selectionCells, selectionToTSV, type Sel } from "../lib/tableops.ts";
import { axisPos, computeOverlay, makeFilter, sampleRange, type OverlayData } from "../draw/overlay.ts";
import { drawCurve } from "../draw/curve.ts";
import { DEFAULT_SURFACE, drawSurface, type SurfaceView } from "../draw/surface.ts";
import { afrFill, css, hitsFill, knockFill } from "../draw/util.ts";
import { MapGrid } from "./MapGrid.tsx";
import { useChanges, useCmpChanges } from "./Shell.tsx";
import { actions, useMask, useSize, useThemeTick } from "./hooks.ts";
import { CatIcon, Icon, Menu, Seg, Star, Tri } from "./ui.tsx";
import { catLabel } from "../lib/related.ts";
import * as api from "../lib/api.ts";

const NO_CELLS = new Set<number>();

// ------------------------------------------------------------------ shared hooks
/** Log columns for a table's axes. `own`: use this log instead of the one open in Analyze (its column names can differ). */
export function useAxes(m: TableModel | null, own?: Log | null) {
  const { logs, logIdx, axMap, live } = useStore();
  const log = own || logs[logIdx] || live.buffer || null;
  const saved = m ? axMap[m.name] : undefined;
  return useMemo(() => {
    const pick = (name: string | undefined, axis: TableModel["x"]) => (name && (!own || own.cols.some((c) => c.name === name)) ? name : guessAxisCol(log, axis));
    return { x: pick(saved?.x, m?.x), y: pick(saved?.y, m?.y) };
  }, [saved, log, own, m]);
}

export function useJumps(m: TableModel | null, changed: Set<number>) {
  const jumps = useStore((s) => s.settings.jumps);
  const orig = useStore((s) => s.origModel);
  return useMemo(() => (m ? jumpCells(m, changed, jumps, orig?.values) : new Set<number>()), [m, changed, jumps, orig]);
}

export const stepText = (m: TableModel) => {
  const q = quantize(m, m.values[0] ?? 0);
  return q.step ? `${fmtNum(q.step, Math.min(4, m.decimals + 1)).replace(/0+$/, "").replace(/\.$/, "")}${/°/.test(m.units) ? "°" : ""} steps` : "";
};

/** Fine/coarse step, never smaller than what the table can store (e.g. 0.375° timing). */
export function stepSizes(m: TableModel) {
  const res = quantize(m, 0).step || 0;
  const fine = Math.max(m.fine || 0, res) || 1;
  const coarse = Math.max(m.coarse || fine * 10, res, fine);
  return { fine, coarse };
}

export const OV_OPTIONS: { v: OvMode; label: string }[] = [
  { v: "none", label: "Off" },
  { v: "trace", label: "Trace" },
  { v: "hits", label: "Hit count" },
  { v: "knock", label: "Knock (min)" },
  { v: "afr", label: "AFR error (mean)" },
];

// ------------------------------------------------------------------ legend
export function Legend({ m, overlay, showEditMarks }: { m: TableModel; overlay: OverlayData | null; showEditMarks: boolean }) {
  useThemeTick();
  const stat = overlay && overlay.kind !== "none" && overlay.stat;
  if (stat && overlay) {
    const sw = (bg: string) => <span className="sw" style={{ background: bg }} />;
    return (
      <div className="legend">
        {overlay.kind === "knock" && (
          <>
            <b style={{ color: "var(--fg)" }}>Worst knock retard per cell:</b>
            <span>{sw(knockFill(0))}none</span><span>{sw(knockFill(-0.75))}−0.75°</span><span>{sw(knockFill(-1.5))}−1.50°</span><span>{sw(knockFill(-2.25))}−2.25° or worse</span>
          </>
        )}
        {overlay.kind === "afr" && (
          <>
            <b style={{ color: "var(--fg)" }}>Mean AFR error per cell:</b>
            <span>{sw(afrFill(-10))}rich (−10 %)</span><span>{sw(afrFill(0))}on target</span><span>{sw(afrFill(10))}lean (+10 %)</span>
          </>
        )}
        {overlay.kind === "hits" && <><b style={{ color: "var(--fg)" }}>Samples per cell:</b><span>{sw(hitsFill(1, 100))}few</span><span>{sw(hitsFill(100, 100))}many</span></>}
        {overlay.kind === "generic" && <b style={{ color: "var(--fg)" }}>{prettyName(overlay.chName).name} per cell</b>}
        <span><span className="sw" style={{ background: `repeating-linear-gradient(135deg, var(--nodata-a) 0 3px, var(--nodata-b) 3px 6px)` }} />no samples</span>
        <span><span className="sw" style={{ border: "2px dashed var(--cell-cursor)" }} />cell the ECU used at the cursor</span>
        <span className="spacer" />
        <span>{overlay.used} of {overlay.total} samples</span>
      </div>
    );
  }
  const lo = Math.min(...m.values.filter(isFinite)), hi = Math.max(...m.values.filter(isFinite));
  const ramp = [0, 1, 2, 3, 4].map((i) => css(`--heat-${i}`)).join(", ");
  return (
    <div className="legend">
      <span className="mono">{fmtNum(lo, m.decimals)}</span>
      <span className="ramp" style={{ background: `linear-gradient(90deg, ${ramp})` }} aria-hidden="true" />
      <span className="mono">{fmtNum(hi, m.decimals)} {m.units}</span>
      {showEditMarks && (
        <>
          <span><span className="sw" style={{ background: "var(--panel2)", position: "relative" }}><Tri color="var(--accent2)" /></span>Modified</span>
          <span><span className="sw" style={{ border: "2px solid var(--accent)", background: "var(--sel-fill)" }} />Selected</span>
          <span><span className="sw" style={{ border: "1.6px solid var(--accent2)", borderRadius: "50%", width: 9, height: 9 }} />Jump &gt; limit vs neighbours</span>
          <span><span className="sw" style={{ border: "2px solid var(--fg)" }} />Under the mouse</span>
        </>
      )}
      {overlay && overlay.kind === "none" && overlay.pts.length > 0 && <span>● trace · {overlay.used} samples</span>}
      <span className="spacer" />
      {showEditMarks && <span>Click, Shift-click or drag to select · arrows move</span>}
    </div>
  );
}

// ------------------------------------------------------------------ browser
const FAV = "\u0000fav";
export function TableBrowser() {
  const { resolved, tableNames, sel, selectTable, romId, ldef, setModal, favorites, cmp } = useStore();
  const changes = useChanges();
  const cmpChanges = useCmpChanges();
  const modCells = useMemo(() => new Map(changes.map((c) => [c.name, c.cells])), [changes]);
  const cmpCells = useMemo(() => new Map(cmpChanges.map((c) => [c.name, c.cells])), [cmpChanges]);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(() => new Set([FAV]));
  const [filter, setFilter] = useState<"all" | "mod" | "cmp">("all");
  const flt = filter === "cmp" && !cmp ? "all" : filter;
  const cats = useMemo(() => {
    const m = new Map<string, string[]>();
    if (!resolved) return m;
    const ql = q.trim().toLowerCase();
    const keep = (n: string) => (!ql || n.toLowerCase().includes(ql)) && (flt !== "mod" || modCells.has(n)) && (flt !== "cmp" || cmpCells.has(n));
    for (const n of tableNames) {
      if (!keep(n)) continue;
      const c = resolved.tables.get(n)!.attrs.category || "Other";
      if (!m.has(c)) m.set(c, []);
      m.get(c)!.push(n);
    }
    const sorted = [...m].sort((a, b) => catLabel(a[0]).localeCompare(catLabel(b[0])));
    const favs = favorites.filter((n) => tableNames.includes(n) && keep(n));
    return new Map(favs.length ? [[FAV, favs] as [string, string[]], ...sorted] : sorted);
  }, [resolved, tableNames, q, flt, modCells, cmpCells, favorites]);
  // open the selected table's category
  useEffect(() => {
    const c = resolved?.tables.get(sel)?.attrs.category;
    if (c && !open.has(c)) setOpen(new Set([...open, c]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel]);
  if (!resolved) return <aside className="browser"><div className="empty">Load the ECU definition and a BIN.</div></aside>;
  const tag = (t: string) => (t === "Switch" ? "SW" : t);
  const opts = [
    { v: "all" as const, label: <>All <span className="kbd">{tableNames.length}</span></> },
    { v: "mod" as const, label: <><Tri color="var(--accent2)" />Modified <span className="kbd">{modCells.size}</span></>, title: "Tables you changed since opening the BIN" },
    ...(cmp ? [{ v: "cmp" as const, label: <>≠ {api.baseName(cmp.path).replace(/\.bin$/i, "").slice(0, 10)} <span className="kbd">{cmpCells.size}</span></>, title: `Tables that differ from ${api.baseName(cmp.path)}` }] : []),
  ];
  return (
    <aside className="browser" aria-label="Tables">
      <div className="top">
        <label className="search">
          <Icon.search />
          <input id="table-search" placeholder={`Search ${tableNames.length} tables`} aria-label="Search tables" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQ("")} />
          <span className="kbd">Ctrl F</span>
        </label>
        <Seg label="Filter" value={flt} onChange={setFilter} options={opts} />
      </div>
      <nav>
        {[...cats].map(([c, names]) => {
          const isFav = c === FAV;
          const isOpen = !!q || flt !== "all" || open.has(c);
          const hasMod = names.some((n) => modCells.has(n));
          return (
            <div key={c}>
              <button className={"cat" + (isOpen ? " open" : "") + (isFav ? " fav" : "")} aria-expanded={isOpen} title={isFav ? "Your starred tables" : c}
                onClick={() => { const n = new Set(open); if (n.has(c)) n.delete(c); else n.add(c); setOpen(n); }}>
                <Icon.chev />{isFav ? <Star on /> : <CatIcon category={c} />}<span className="name">{isFav ? "Favorites" : catLabel(c)}</span>{hasMod && <Tri />}<span className="cnt">{names.length}</span>
              </button>
              {isOpen && names.map((n) => (
                <button key={n} className={"trow" + (n === sel ? " sel" : "")} title={n} onClick={() => selectTable(n)} aria-current={n === sel}>
                  <span className="tag">{tag(resolved.tables.get(n)!.attrs.type)}</span>
                  <span className="nm">{n}</span>
                  {cmpCells.has(n) && <span className="pill info" title={`${cmpCells.get(n)} cells differ from ${cmp ? api.baseName(cmp.path) : ""}`}>≠{cmpCells.get(n)}</span>}
                  {modCells.has(n) && <span className="pill mod"><Tri />{modCells.get(n)}</span>}
                </button>
              ))}
            </div>
          );
        })}
        {!cats.size && <div className="empty">{flt === "mod" ? "No modified tables yet." : flt === "cmp" ? "No table differs from the compare BIN." : "No match"}</div>}
      </nav>
      <div className="foot">
        <span className="okc">✓</span>
        <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Definitions: {romId || "?"}{ldef ? " · logger" : ""}</span>
        <button className="link" onClick={() => setModal("settings")}>Change</button>
      </div>
    </aside>
  );
}


// ------------------------------------------------------------------ inspector
export function Inspector({ m, sel, setRef, jumps, onDismissJumps }: { m: TableModel; sel: Sel; setRef: React.RefObject<HTMLInputElement>; jumps: Set<number>; onDismissJumps: () => void }) {
  const s = useStore();
  const n = norm(sel);
  const [setV, setSetV] = useState("");
  const [addV, setAddV] = useState("");
  const [pctV, setPctV] = useState("");
  const cells: number[] = [];
  for (let y = n.y0; y <= n.y1; y++) for (let x = n.x0; x <= n.x1; x++) cells.push(y * m.sx + x);
  const vals = cells.map((k) => m.values[k]);
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const unit = /°/.test(m.units) ? "°" : m.units.length <= 6 ? m.units : "";
  const parse = (v: string) => parseFloat(v.replace(",", ".").replace("−", "-"));
  const preview = (() => {
    const v = parse(setV);
    if (!isFinite(v)) return null;
    const q = quantize(m, v);
    if (q.clamped) return <>Will store <b>{fmtNum(q.stored, m.decimals)}</b> — clamped to the storage range</>;
    if (Math.abs(q.stored - v) > 1e-9) return <>Will store <b>{fmtNum(q.stored, m.decimals)}</b> — nearest {stepText(m).replace(" steps", "")} step</>;
    return <>Stored exactly</>;
  })();
  const { fine, coarse } = stepSizes(m);
  const apply = (edits: ReturnType<typeof opSet>, label: string) => s.applyEdits(edits, label);
  const selMod = new Set(cells.filter((k) => s.changed.has(k)));
  const selJumps = cells.filter((k) => jumps.has(k));
  const range = (a?: { labels: string[] }, i0 = 0, i1 = 0) => (a ? (i0 === i1 ? a.labels[i0] : `${a.labels[i0]}–${a.labels[i1]}`) : "");
  const last = s.undo[s.undo.length - 1];
  const is3D = m.kind === "3D";
  const shapes: { label: string; key: string; run: () => void; show: boolean }[] = [
    { label: "Interpolate ↔", key: "H", run: () => apply(opInterp(m, n, "h"), "Interpolate ↔"), show: true },
    { label: "Interpolate ↕", key: "V", run: () => apply(opInterp(m, n, "v"), "Interpolate ↕"), show: is3D },
    { label: "Interpolate 2D", key: "B", run: () => apply(opInterp(m, n, "2d"), "Interpolate 2D"), show: is3D },
    { label: "Smooth", key: "S", run: () => apply(opSmooth(m, n), "Smooth"), show: true },
  ];
  return (
    <aside className="inspector" aria-label="Selection inspector">
      <section>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ width: 10, height: 10, border: "2px solid var(--accent)", borderRadius: 2 }} aria-hidden="true" />
          <h2>Selection · {cells.length} cell{cells.length > 1 ? "s" : ""}</h2>
          <span className="spacer" />
          <span className="kbd">Esc clears</span>
        </div>
        <div className="hint">
          {is3D && m.y ? `${/rpm|speed/i.test(m.y.name) ? "RPM" : m.y.name} ${range(m.y, n.y0, n.y1)} · ` : ""}
          {m.x ? `${(m.x.name || "X").split(" ")[0]} ${range(m.x, n.x0, n.x1)}` : ""}
        </div>
        <div className="stats3">
          <div><div className="l">Min</div><div className="v">{fmtNum(Math.min(...vals), m.decimals)}</div></div>
          <div><div className="l">Mean</div><div className="v">{fmtNum(mean, m.decimals)}</div></div>
          <div><div className="l">Max</div><div className="v">{fmtNum(Math.max(...vals), m.decimals)}</div></div>
        </div>
      </section>
      <section>
        <div className="sh">Change values</div>
        <div className="irow">
          <label htmlFor="setv">Set to</label>
          <div className="unitbox"><input id="setv" ref={setRef} value={setV} placeholder={fmtNum(mean, m.decimals)} onChange={(e) => setSetV(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { const v = parse(setV); if (isFinite(v)) apply(opSet(m, n, v), `Set to ${v}`); (e.currentTarget.closest(".tune")?.querySelector(".gridwrap") as HTMLElement)?.focus(); } }} /><span>{unit}</span></div>
          <button className="btn sm" onClick={() => { const v = parse(setV); if (isFinite(v)) apply(opSet(m, n, v), `Set to ${v}`); }}>Enter</button>
        </div>
        {preview && <div className="hint" style={{ marginTop: -4, paddingLeft: 66 }}>{preview}</div>}
        <div className="irow">
          <label htmlFor="addv">Add</label>
          <div className="unitbox"><input id="addv" value={addV} placeholder="0" onChange={(e) => setAddV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { const v = parse(addV); if (isFinite(v)) apply(opAdd(m, n, v), `Add ${v}`); } }} /><span>{unit}</span></div>
          <button className="btn sm" onClick={() => { const v = parse(addV); if (isFinite(v)) apply(opAdd(m, n, v), `Add ${v}`); }}>Apply</button>
        </div>
        <div className="irow">
          <label htmlFor="pctv">Scale</label>
          <div className="unitbox"><input id="pctv" value={pctV} placeholder="0" onChange={(e) => setPctV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { const v = parse(pctV); if (isFinite(v)) apply(opMul(m, n, v), `Scale ${v} %`); } }} /><span>%</span></div>
          <button className="btn sm" onClick={() => { const v = parse(pctV); if (isFinite(v)) apply(opMul(m, n, v), `Scale ${v} %`); }}>Apply</button>
        </div>
        <div className="irow">
          <label>Fine step</label>
          <div style={{ display: "flex", gap: 6, gridColumn: "2 / 4" }}>
            <button className="btn sm" style={{ flex: 1 }} aria-label={`Decrease by ${fine}`} onClick={() => apply(opAdd(m, n, -fine), "Decrease")}>−{fmtNum(fine, 3).replace(/0+$/, "").replace(/\.$/, "")} <span className="kbd">−</span></button>
            <button className="btn sm" style={{ flex: 1 }} aria-label={`Increase by ${fine}`} onClick={() => apply(opAdd(m, n, fine), "Increase")}>+{fmtNum(fine, 3).replace(/0+$/, "").replace(/\.$/, "")} <span className="kbd">+</span></button>
          </div>
        </div>
        <div className="hint">Shift + / − uses the coarse step ({+coarse.toFixed(4)}).</div>
      </section>
      <section>
        <div className="sh">Shape</div>
        <div className="ops">
          {shapes.filter((o) => o.show).map((o) => <button key={o.key} className="btn sm" onClick={o.run}>{o.label}<span className="kbd">{o.key}</span></button>)}
        </div>
        <div className="hint">Copy <span className="kbd">Ctrl C</span> · Paste <span className="kbd">Ctrl V</span> — works with Excel</div>
      </section>
      {selJumps.length > 0 && (
        <section>
          <div className="warncard">
            <div className="wt">{Icon.warn()}<span>{selJumps.length} cell{selJumps.length > 1 ? "s" : ""} jump more than {/°/.test(m.units) ? `${s.settings.jumps.timingDeg}°` : `${s.settings.jumps.fuelPct} %`} vs neighbours</span></div>
            <div style={{ display: "flex", gap: 12 }}>
              <button className="link" onClick={() => { const xs = selJumps.map((k) => k % m.sx), ys = selJumps.map((k) => Math.floor(k / m.sx)); s.setSelection({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }); }}>Select them</button>
              <button className="link" onClick={onDismissJumps}>It's intended</button>
            </div>
          </div>
        </section>
      )}
      <section style={{ borderBottom: 0 }}>
        <button className="btn sm" disabled={!selMod.size} onClick={() => s.revertCells(selMod)}>Revert {selMod.size} modified cell{selMod.size === 1 ? "" : "s"} in selection</button>
        {last && <div className="hint">Last step: {last.label} · <span className="kbd">Ctrl Z</span> to undo</div>}
      </section>
    </aside>
  );
}

// ------------------------------------------------------------------ map header
export function OverlayMenu() {
  const { tuneOv, setTuneOv, logs, logIdx, setWorkspace } = useStore();
  const log = logs[logIdx];
  const cur = OV_OPTIONS.find((o) => o.v === tuneOv)?.label || tuneOv;
  return (
    <Menu align="right" button={(_o, t) => <button className="btn sm" onClick={t} disabled={!log} title={log ? "" : "Open a log to show it on the map"}>Log on map: <b>{log ? cur : "no log"}</b> ▾</button>}>
      {(close) => (
        <>
          {OV_OPTIONS.map((o) => <button key={o.v} className="mi" onClick={() => { setTuneOv(o.v); close(); }}>{tuneOv === o.v ? "●" : "○"} {o.label}</button>)}
          <hr />
          <button className="mi" onClick={() => { close(); setWorkspace("analyze"); }}>More options in Analyze…<span className="sub kbd">Ctrl 2</span></button>
        </>
      )}
    </Menu>
  );
}

/** Clipboard text equals our copy (line endings and outer whitespace ignored). */
const normClip = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).join("|").trim();
const sameClip = (a: string, b: string) => normClip(a) === normClip(b);

// ------------------------------------------------------------------ tune workspace
export function TuneView() {
  const s = useStore();
  const { model: m, origModel, changed, selection, diffView, mafCurve, logs, logIdx, ov, view, cursor, cmp, cmpModel, cmpChanged } = s;
  const cmpView = s.cmpView && !!cmp && !!cmpModel;
  const log = logs[logIdx] || null;
  const ax = useAxes(m);
  const jumpsAll = useJumps(m, changed);
  const [dismissed, setDismissed] = useState<Record<string, boolean>>({});
  const jumps = m && dismissed[m.name] ? new Set<number>() : jumpsAll;
  const setRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const [curveRef, csize] = useSize<HTMLDivElement>();
  const curveCan = useRef<HTMLCanvasElement>(null);
  const [curveInfo, setCurveInfo] = useState("");
  const theme = useThemeTick();
  // 3D surface (remembered per session of the app)
  const [surfOn, setSurfOnS] = useState(() => { try { return localStorage.getItem("tune3d") === "1"; } catch { return false; } });
  const setSurfOn = (v: boolean) => { setSurfOnS(v); try { localStorage.setItem("tune3d", v ? "1" : "0"); } catch { /* ignore */ } };
  const [surfView, setSurfView] = useState<SurfaceView>(DEFAULT_SURFACE);
  const drag = useRef<{ x: number; y: number; v: SurfaceView } | null>(null);
  const [surfRef, ssize] = useSize<HTMLDivElement>();
  const surfCan = useRef<HTMLCanvasElement>(null);

  const mask = useMask(log);
  const tuneOv: typeof ov = useMemo(() => ({ ...ov, mode: s.tuneOv, filters: [], visOnly: false }), [ov, s.tuneOv]);
  const overlay = useMemo(() => (m && log && (m.kind === "3D" || m.kind === "2D") ? computeOverlay(m, log, tuneOv, view, ax, mask?.mask) : null), [m, log, tuneOv, view, ax, s.logRev, mask]);
  const cursorPos = m && log && log.t.length ? axisPos(m, log, Math.min(cursor, log.t.length - 1), ax) : null;
  const isCurve = !!m?.isMAF && mafCurve && !diffView && !cmpView;
  const is3D = !!m && m.kind === "3D" && !m.isMAF && surfOn && !diffView && !cmpView && m.sx > 1 && m.sy > 1;

  useEffect(() => {
    if (!is3D || !m || !surfCan.current) return;
    const selected = new Set<number>();
    if (selection) { const n = norm(selection); for (let y = n.y0; y <= n.y1; y++) for (let x = n.x0; x <= n.x1; x++) selected.add(y * m.sx + x); }
    drawSurface(surfCan.current, Math.max(360, ssize.w), Math.max(240, ssize.h), m, { view: surfView, changed, selected, cursor: cursorPos });
  });

  useEffect(() => {
    if (!isCurve || !m || !curveCan.current) return;
    const selected = new Set<number>();
    if (selection) { const n = norm(selection); for (let y = n.y0; y <= n.y1; y++) for (let x = n.x0; x <= n.x1; x++) selected.add(y * m.sx + x); }
    const r = drawCurve(curveCan.current, Math.max(480, csize.w), Math.max(260, csize.h), m, {
      log, range: log ? sampleRange(log, ov, view) : [0, -1], pass: log ? makeFilter(log, ov, mask?.mask) : () => true, cursor,
      orig: origModel?.values ?? null, changed, selected, mafVolts: s.settings.alarms.mafVolts,
    });
    setCurveInfo(r.info);
  });
  void theme;

  if (!s.bin) return <div className="body tune"><main className="mapcol"><div className="empty">No BIN open. <button className="btn primary" onClick={actions.openBin}>Open BIN…</button></div></main></div>;
  if (!m) return <div className="mapcol"><div className="empty">Select a table on the left.</div></div>;
  const editable = !!m.storage;
  const sel = selection ? norm(selection) : null;
  const apply = (edits: ReturnType<typeof opSet>, label: string) => s.applyEdits(edits, label);

  const onKey = (e: React.KeyboardEvent) => {
    if (!editable) return;
    const k = e.key;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && k.toLowerCase() === "c" && sel) {
      const tsv = selectionToTSV(m, sel);
      navigator.clipboard.writeText(tsv);
      s.setCellClip({ table: m.name, sx: m.sx, sy: m.sy, cells: selectionCells(m, sel), tsv, from: api.baseName(s.binPath) });
      s.notify("ok", `Copied ${(sel.x1 - sel.x0 + 1) * (sel.y1 - sel.y0 + 1)} cells`, "Tab-separated — paste into Excel works. Ctrl V in this table (any BIN) puts them back into the same cells.");
      e.preventDefault(); return;
    }
    if (ctrl && k.toLowerCase() === "v") {
      e.preventDefault();
      navigator.clipboard.readText().then((t) => {
        const c = useStore.getState().cellClip;
        // our own copy of this table still on the clipboard → same cells, wherever the selection is
        if (c && c.table === m.name && c.sx === m.sx && c.sy === m.sy && sameClip(t, c.tsv)) {
          apply(c.cells, `Paste ${c.cells.length} cells (${c.from})`);
          const xs = c.cells.map((q) => q.x), ys = c.cells.map((q) => q.y);
          s.setSelection({ x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
          s.notify("ok", `Pasted ${c.cells.length} cells into the same position`, `From ${c.from}. Undo with Ctrl Z.`);
        } else if (sel) apply(pasteTSV(m, sel, t), "Paste");
        else s.notify("info", "Select the top-left cell to paste", "The clipboard isn't a copy of this table, so it pastes at the selection.");
      }).catch(() => {});
      return;
    }
    if (ctrl) return;
    const { fine, coarse } = stepSizes(m);
    if ((k === "+" || k === "=") && sel) { apply(opAdd(m, sel, e.shiftKey ? coarse : fine), "Increase"); e.preventDefault(); }
    else if ((k === "-" || k === "_") && sel) { apply(opAdd(m, sel, -(e.shiftKey ? coarse : fine)), "Decrease"); e.preventDefault(); }
    else if (k.startsWith("Arrow")) {
      const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[k];
      const base = selection || { x0: 0, y0: 0, x1: 0, y1: 0 };
      const nx = Math.max(0, Math.min(m.sx - 1, base.x1 + d[0])), ny = Math.max(0, Math.min(m.sy - 1, base.y1 + d[1]));
      s.setSelection(e.shiftKey ? { ...base, x1: nx, y1: ny } : { x0: nx, y0: ny, x1: nx, y1: ny });
      e.preventDefault();
    } else if (k === "Enter" && sel) { setRef.current?.focus(); setRef.current?.select(); e.preventDefault(); }
    else if (/^[0-9.,]$/.test(k) && sel) { setRef.current?.focus(); e.preventDefault(); if (setRef.current) { const v = k === "," ? "." : k; const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!; setter.call(setRef.current, v); setRef.current.dispatchEvent(new Event("input", { bubbles: true })); } }
    else if (sel && k.toLowerCase() === "h") apply(opInterp(m, sel, "h"), "Interpolate ↔");
    else if (sel && k.toLowerCase() === "v" && m.kind === "3D") apply(opInterp(m, sel, "v"), "Interpolate ↕");
    else if (sel && k.toLowerCase() === "b" && m.kind === "3D") apply(opInterp(m, sel, "2d"), "Interpolate 2D");
    else if (sel && k.toLowerCase() === "s") apply(opSmooth(m, sel), "Smooth");
    else if (k.toLowerCase() === "d") s.setDiffView(!diffView);
    else if (k === "Escape") s.setSelection(null);
  };

  const cmpName = cmp ? api.baseName(cmp.path) : "";
  const viewOpts = [
    ...(m.isMAF ? [{ v: "curve", label: "Curve" }, { v: "table", label: "Table" }] : [{ v: "table", label: "Values" }, ...(m.kind === "3D" ? [{ v: "3d", label: "3D", title: "3D surface above the grid (drag to rotate)" }] : [])]),
    { v: "diff", label: <>Diff <span className="kbd">D</span></>, title: "Δ against the BIN as opened" },
    ...(cmp ? [{ v: "cmp", label: <>≠ Compare{cmpChanged.size ? <span className="kbd">{cmpChanged.size}</span> : null}</>, title: `Δ against ${cmpName}` }] : []),
  ];
  const viewVal = cmpView ? "cmp" : diffView ? "diff" : m.isMAF && mafCurve ? "curve" : is3D ? "3d" : "table";
  const crumb = catLabel(m.category);
  const fav = s.favorites.includes(m.name);

  return (
    <div className="body tune">
      <TableBrowser />
      <main className="mapcol">
        <div className="maphead">
          <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
            <span className="crumb">{crumb} ›</span>
            <h1 style={{ display: "flex", alignItems: "center", gap: 8 }}>{m.name}
              <button className={"btn sm quiet icon star" + (fav ? " on" : "")} aria-pressed={fav} aria-label={fav ? "Remove from favorites" : "Add to favorites"} title={fav ? "Remove from favorites" : "Add to favorites (shown at the top of the table list)"} onClick={() => s.toggleFavorite(m.name)}><Star on={fav} /></button>
            </h1>
          </div>
          <div className="meta">
            <span className="pill neutral">{m.kind === "switch" ? "Switch" : `${m.kind} · ${m.sx} × ${m.sy}`}</span>
            {m.storage && <span className="pill neutral">{m.units}{stepText(m) ? ` · ${stepText(m)}` : ""}</span>}
            {changed.size > 0 && <span className="pill mod"><Tri />{changed.size} cell{changed.size > 1 ? "s" : ""} modified</span>}
            {jumps.size > 0 && <span className="pill mod">{Icon.warn("var(--accent2)", 12)}{jumps.size} large jump{jumps.size > 1 ? "s" : ""}</span>}
          </div>
          <span className="spacer" />
          {(m.kind === "3D" || m.kind === "2D") && (
            <Seg label="View" value={viewVal} onChange={(v) => { s.setDiffView(v === "diff"); s.setCmpView(v === "cmp"); if (m.isMAF && v !== "cmp" && v !== "diff") s.setMafCurve(v === "curve"); if (!m.isMAF && (v === "3d" || v === "table")) setSurfOn(v === "3d"); }} options={viewOpts as never} />
          )}
          {(m.kind === "3D" || m.kind === "2D") && (viewVal === "diff" || viewVal === "cmp") && (
            <Seg label="Difference as" value={s.diffPct ? "pct" : "abs"} onChange={(v) => s.setDiffPct(v === "pct")} options={[{ v: "abs", label: `Δ ${m.units.replace(/\s*\[.*\]$/, "").slice(0, 10) || "abs"}`, title: "Absolute difference in the table's unit" }, { v: "pct", label: "Δ %", title: "Difference in % of the other value" }] as never} />
          )}
          {(m.kind === "3D" || m.kind === "2D") && <OverlayMenu />}
          <button className="btn sm" disabled={!changed.size} onClick={async () => { if (await api.confirmDialog(`Revert all ${changed.size} modified cells in “${m.name}” to the original values?`, "Revert table")) s.revertTable(); }}>Revert table…</button>
        </div>
        {cmpView && (
          <div className="cmpbar">
            <span className="pill info">≠ {cmpName}</span>
            <span>{cmpChanged.size ? <><b className="mono">{cmpChanged.size}</b> cell{cmpChanged.size === 1 ? "" : "s"} differ · cells show <b>{s.diffPct ? <>Δ % = (this BIN − {cmpName}) / |{cmpName}|</> : <>Δ = this BIN − {cmpName}</>}</b>; hover for both values</> : <>This table is the same in both files.</>}</span>
            {!cmp!.romMatch && <span className="pill mod">different ROM id</span>}
            <span className="spacer" />
            <button className="btn sm" onClick={() => s.setModal("bincompare")}>All differences…</button>
            <button className="btn sm" disabled={!cmpChanged.size || !editable} title={`Copy this table from ${cmpName} into your BIN (undo with Ctrl Z)`} onClick={async () => { if (await api.confirmDialog(`Copy “${m.name}” from ${cmpName} into your BIN?\n\n${cmpChanged.size} cells change. Undo with Ctrl Z.`, "Take values")) s.takeFromCompare(); }}>Take values from {cmpName.replace(/\.bin$/i, "")}</button>
          </div>
        )}
        {m.desc && <details style={{ padding: "0 16px", background: "var(--panel)", borderBottom: "1px solid var(--line)" }}><summary className="muted" style={{ padding: "6px 0", cursor: "pointer", fontSize: 12.5 }}>About this table</summary><div className="muted" style={{ fontSize: 12.5, paddingBottom: 10, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{m.desc}</div></details>}
        {m.kind === "switch" ? (
          <div className="gridwrap">
            <div className="swrows" role="radiogroup" aria-label={m.name}>
              <div className="hint">Raw bytes: <span className="mono">{m.rawBytes!.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ")}</span>{m.active! < 0 ? " — no matching state!" : ""}</div>
              {m.states!.map((st, i) => (
                <label key={i} className={"swrow" + (i === m.active ? " on" : "")}>
                  <input type="radio" checked={i === m.active} onChange={() => s.setSwitchState(i)} style={{ accentColor: "var(--accent)" }} />
                  {st.name}
                  <span className="muted">{st.bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ")}</span>
                </label>
              ))}
            </div>
          </div>
        ) : m.kind === "error" || m.kind === "unsupported" ? (
          <div className="empty">This table can't be shown: {m.error}</div>
        ) : (
          <>
            {isCurve && (
              <div ref={curveRef} style={{ flex: "1 1 55%", minHeight: 260, padding: "12px 16px 0" }}>
                <canvas ref={curveCan} />
              </div>
            )}
            {is3D && (
              <div ref={surfRef} style={{ flex: "1 1 55%", minHeight: 240, position: "relative", cursor: drag.current ? "grabbing" : "grab", touchAction: "none" }}
                aria-label={`${m.name} 3D surface`}
                onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, v: surfView }; e.currentTarget.setPointerCapture(e.pointerId); }}
                onPointerMove={(e) => { const d = drag.current; if (!d) return; setSurfView({ yaw: d.v.yaw + (e.clientX - d.x) * 0.01, pitch: Math.max(0.08, Math.min(1.5, d.v.pitch + (e.clientY - d.y) * 0.008)) }); }}
                onPointerUp={() => { drag.current = null; }}
                onDoubleClick={() => setSurfView(DEFAULT_SURFACE)}>
                <canvas ref={surfCan} style={{ position: "absolute", inset: 0 }} />
              </div>
            )}
            <div className="gridwrap" ref={gridRef} tabIndex={0} onKeyDown={onKey} aria-label={`${m.name} grid`} style={isCurve || is3D ? { flex: "1 1 45%" } : undefined}>
              {cmpView
                ? <MapGrid m={m} orig={cmpModel} changed={cmpChanged} jumps={NO_CELLS} overlay={null} cursor={cursorPos} diff diffPct={s.diffPct} origLabel={cmpName}
                    selection={selection} onSelection={editable ? s.setSelection : undefined} logName={log?.name} />
                : <MapGrid m={m} orig={origModel} changed={changed} jumps={jumps} overlay={overlay} cursor={cursorPos} diff={diffView} diffPct={s.diffPct}
                    selection={selection} onSelection={editable ? s.setSelection : undefined} logName={log?.name} />}
            </div>
            {isCurve ? <div className="legend"><span>{curveInfo}</span><span className="spacer" /><span>Select points in the table below to edit them</span></div> : <Legend m={m} overlay={overlay} showEditMarks={editable} />}
          </>
        )}
      </main>
      {sel && editable && (m.kind === "3D" || m.kind === "2D") && (
        <Inspector m={m} sel={sel} setRef={setRef} jumps={jumps} onDismissJumps={() => setDismissed({ ...dismissed, [m.name]: true })} />
      )}
    </div>
  );
}

export function useOverlayDefaults() {
  // suggest a sensible overlay when the table changes (Analyze)
  const { model: m, logs, logIdx, setOv } = useStore();
  const log = logs[logIdx];
  useEffect(() => {
    if (!m || !log) return;
    if (/ignition|knock|timing/i.test(m.name) && findCol(log, "knock") >= 0) setOv({ mode: "knock" });
    else if (/fuel|afr|wbo2|lambda|inject/i.test(m.name) && colByName(log, AFR_ERR) >= 0) setOv({ mode: "afr" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m?.name, logIdx]);
}
