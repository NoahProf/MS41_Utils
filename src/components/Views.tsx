// Analyze views (MegaLogViewer-style): tabs, chart pages with editable graphs,
// scatter plots, histogram tables and calculated fields.
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store.ts";
import * as api from "../lib/api.ts";
import { AFR_ERR, lowerBound, prettyName, resolveCol, type Log } from "../lib/log.ts";
import { fmtNum, readTable, type TableModel } from "../lib/romdef.ts";
import { compile } from "../lib/expr.ts";
import { autoBins, blankView, DEFAULT_VIEWS, calcColName, newId, parseBins, refLabel, TEMPLATES, viewFilter, type CalcField, type ChartView, type Graph, type HistStat, type HistView, type ScatterView, type View, type ViewFilter, type ViewKind } from "../lib/views.ts";
import { usePulls } from "./Pulls.tsx";
import { axisPos } from "../draw/overlay.ts";
import { drawScatter, nearestPoint, type ScatterGeom } from "../draw/scatter.ts";
import { autoDec, seriesColor, type LaneSpec } from "../draw/logchart.ts";
import { AtCursor, ChartToggles, LaneChart, LogInfo } from "./Analyze.tsx";
import { actions } from "./hooks.ts";
import { Icon } from "./ui.tsx";
import { MapGrid } from "./MapGrid.tsx";
import { Legend } from "./Tune.tsx";
import { useMask, useSize, useThemeTick } from "./hooks.ts";
import { lagPass, statOverlay, statRows, useLoggedTables, useRomTable } from "./Tuning.tsx";
import { cellStats } from "../lib/tuning.ts";
import { Menu, Modal, Seg } from "./ui.tsx";

export const KIND: Record<ViewKind, { icon: string; label: string; help: string }> = {
  map: { icon: "▦", label: "Log", help: "the log over time, drawn on a ROM table" },
  chart: { icon: "〰", label: "Chart", help: "graphs over time, several channels per graph" },
  scatter: { icon: "⁘", label: "Scatter plot", help: "one channel against another, coloured by a third" },
  table: { icon: "▤", label: "Histogram table", help: "average / min / max of a channel per X×Y cell" },
  fuel: { icon: "⛽", label: "Fuel correction", help: "AFR measured vs target per cell → suggested fuel map" },
  timing: { icon: "⚡", label: "Timing correction", help: "knock per cell → suggested timing map" },
  maf: { icon: "〽", label: "MAF correction", help: "AFR error per MAF voltage → suggested MAF curve" },
  compare: { icon: "⇄", label: "Compare logs", help: "two pulls or logs on top of each other (before / after), by RPM or time" },
};
/** One line: what a view is for. Built-ins say it themselves, own views get their kind's help. */
export const viewHelp = (v: View) => DEFAULT_VIEWS.find((d) => d.id === v.id)?.desc || v.desc || `${KIND[v.kind].label}: ${KIND[v.kind].help}.`;
const NONE = new Set<number>();

// ------------------------------------------------------------------ shared inputs
export function ChSelect({ log, value, onChange, none, label, bare, disabled }: { log: Log; value: string; onChange: (name: string) => void; none?: string; label: string; bare?: boolean; disabled?: boolean }) {
  const i = resolveCol(log, value);
  return (
    <select className={bare ? "" : "input chsel"} aria-label={label} title={i >= 0 ? log.cols[i].name : value} disabled={disabled}
      value={i >= 0 ? log.cols[i].name : value ? "__missing" : ""} onChange={(e) => onChange(e.target.value)}>
      {(none || !value) && <option value="">{none ?? "— choose —"}</option>}
      {i < 0 && value && <option value="__missing" disabled>{refLabel(null, value)} (not in this log)</option>}
      {log.cols.map((c) => {
        const pn = prettyName(c.name);
        return <option key={c.name} value={c.name}>{pn.name}{pn.unit ? ` (${pn.unit})` : ""}</option>;
      })}
    </select>
  );
}

function FiltersRow({ log, filters, onChange }: { log: Log; filters: ViewFilter[]; onChange: (f: ViewFilter[]) => void }) {
  const setF = (i: number, p: Partial<ViewFilter>) => onChange(filters.map((f, k) => (k === i ? { ...f, ...p } : f)));
  return (
    <>
      {filters.map((f, i) => (
        <span key={i} className="fchip">
          <ChSelect bare log={log} value={f.ch} label="Channel" onChange={(ch) => setF(i, { ch })} />
          <select value={f.op} onChange={(e) => setF(i, { op: e.target.value as ">" | "<" })} aria-label="Comparison"><option>&gt;</option><option>&lt;</option></select>
          <input type="number" step="any" value={isFinite(f.val) ? f.val : ""} onChange={(e) => setF(i, { val: parseFloat(e.target.value) })} aria-label="Value" />
          <button className="x" aria-label="Remove condition" onClick={() => onChange(filters.filter((_, k) => k !== i))}>×</button>
        </span>
      ))}
      <button className="btn sm" onClick={() => onChange([...filters, { ch: "@tps", op: ">", val: 70 }])}>+ condition</button>
    </>
  );
}

/** Sample range: whole log, or only the zoomed time. */
function sampleSpan(log: Log, visOnly: boolean, view: [number, number] | null): [number, number] {
  if (!visOnly || !view) return [0, log.t.length - 1];
  return [lowerBound(log.t, view[0]), Math.min(log.t.length - 1, lowerBound(log.t, view[1]))];
}

/** Move the chart cursor to sample i (pinned) and scroll the zoom window to it. */
function jumpTo(i: number) {
  const s = useStore.getState();
  const log = s.logs[s.logIdx];
  if (!log) return;
  s.setCursor(i, true);
  const t = log.t[i];
  const v = s.view;
  if (v && (t < v[0] || t > v[1])) {
    const w = v[1] - v[0];
    const a = Math.max(log.t[0], t - w / 2);
    s.setView([a, Math.min(log.t[log.t.length - 1], a + w)]);
  }
}

// ------------------------------------------------------------------ tabs
export function ViewTabs({ log }: { log: Log }) {
  const s = useStore();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [calcOpen, setCalcOpen] = useState(false);
  const cur = s.views.find((v) => v.id === s.viewId) ?? s.views[0];
  const uniq = (base: string) => { let n = base, k = 2; while (s.views.some((v) => v.name === n)) n = `${base} ${k++}`; return n; };
  const add = (kind: Exclude<ViewKind, "map">) => {
    const v = blankView(kind, uniq({ chart: "My chart", scatter: "My scatter", table: "My table", fuel: "My fuel correction", timing: "My timing correction", maf: "My MAF correction", compare: "My compare" }[kind]));
    s.saveView(v); s.setViewId(v.id); setRenaming(v.id);
  };
  const addTemplate = (t: View) => {
    const v = { ...(JSON.parse(JSON.stringify(t)) as View), id: newId(), name: uniq(t.name) } as View;
    s.saveView(v); s.setViewId(v.id);
  };
  const pulls = usePulls(log);
  const duplicate = () => {
    if (cur.kind === "map") return;
    const v = { ...(JSON.parse(JSON.stringify(cur)) as View), id: newId(), name: uniq(cur.name + " copy") } as View;
    s.saveView(v); s.setViewId(v.id); setRenaming(v.id);
  };
  const remove = async () => {
    if (cur.kind === "map") return;
    if (await api.confirmDialog(`Delete the view "${cur.name}"?`)) s.removeView(cur.id);
  };
  return (
    <div className="vtabs">
      <div className="vtl" role="tablist" aria-label="Views">
        {s.views.map((v) =>
          renaming === v.id ? (
            <input key={v.id} className="input vtab-edit" autoFocus defaultValue={v.name} aria-label="View name"
              onFocus={(e) => e.target.select()}
              onBlur={(e) => { const n = e.target.value.trim(); if (n && v.kind !== "map") s.saveView({ ...v, name: n }); setRenaming(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setRenaming(null); }} />
          ) : (
            <button key={v.id} role="tab" aria-selected={v.id === cur.id} className={"vtab" + (v.id === cur.id ? " on" : "")}
              title={`${viewHelp(v)}${v.kind !== "map" ? " · double-click to rename" : ""}`}
              onClick={() => s.setViewId(v.id)} onDoubleClick={() => v.kind !== "map" && setRenaming(v.id)}>
              <span className="ki" aria-hidden>{KIND[v.kind].icon}</span>{v.name}
            </button>
          ),
        )}
      </div>
      <Menu button={(_o, t) => <button className="vtab add" onClick={t} title="New view">+ New view</button>}>
          {(close) => (
            <div style={{ minWidth: 380, maxWidth: 460 }}>
              <div className="mh">From a template</div>
              {TEMPLATES.map((t) => (
                <button key={t.id} className="mi" onClick={() => { addTemplate(t); close(); }}>
                  <span style={{ width: 20, display: "inline-block", flex: "none" }}>{KIND[t.kind].icon}</span><span><b>{t.name}</b> <span className="muted">— {t.desc}</span></span>
                </button>
              ))}
              <hr />
              <div className="mh">Empty view</div>
              {(["chart", "scatter", "table", "compare", "fuel", "timing", "maf"] as const).map((k) => (
                <button key={k} className="mi" onClick={() => { add(k); close(); }}>
                  <span style={{ width: 20, display: "inline-block", flex: "none" }}>{KIND[k].icon}</span><span><b>{KIND[k].label}</b> <span className="muted">— {KIND[k].help}</span></span>
                </button>
              ))}
              {cur.kind !== "map" && <><hr /><button className="mi" onClick={() => { duplicate(); close(); }}>Duplicate “{cur.name}”</button></>}
            </div>
          )}
        </Menu>
      <LogMenu log={log} />
      <button className={"btn sm" + (s.pullPanel ? " primary" : "")} onClick={() => s.setPullPanel(!s.pullPanel)} title="Full-throttle pulls in this log, with peak values">⚑ Pulls · {pulls.length}</button>
      <button className={"btn sm" + (s.filterPanel ? " primary" : "")} onClick={() => s.setFilterPanel(!s.filterPanel)} title="Cut out decel, bad AFR readings, transients, time ranges …">⧩ Filters{s.filtersOn ? ` · ${s.dataFilters.filter((f) => f.on).length}` : " off"}</button>
      <button className="btn sm" onClick={() => setCalcOpen(true)} title="Your own channels from a formula, e.g. Lambda = AFR / 14.7">ƒx Fields{s.calcFields.length ? ` · ${s.calcFields.length}` : ""}</button>
      <Menu align="right" button={(_o, t) => <button className="btn sm icon" onClick={t} aria-label="View options" title="View options">⋯</button>}>
        {(close) => (
          <div style={{ minWidth: 240 }}>
            {cur.kind !== "map" && (
              <>
                <button className="mi" onClick={() => { setRenaming(cur.id); close(); }}>Rename “{cur.name}”</button>
                <button className="mi" onClick={() => { duplicate(); close(); }}>Duplicate</button>
                <button className="mi" onClick={() => { s.moveView(cur.id, -1); close(); }}>Move left</button>
                <button className="mi" onClick={() => { s.moveView(cur.id, 1); close(); }}>Move right</button>
                <button className="mi" style={{ color: "var(--danger-text)" }} onClick={() => { close(); void remove(); }}>Delete view…</button>
                <hr />
              </>
            )}
            <button className="mi" onClick={() => { close(); void s.exportViews(); }}>Export views to file…</button>
            <button className="mi" onClick={() => { close(); void s.importViews(); }}>Import views from file…</button>
            <button className="mi" onClick={() => { s.resetViews(); close(); }}>Restore built-in views</button>
            <hr />
            <div className="mh" style={{ textTransform: "none", letterSpacing: 0 }}>Ctrl PgUp / PgDn switches views</div>
          </div>
        )}
      </Menu>
      {calcOpen && <CalcDialog log={log} onClose={() => setCalcOpen(false)} />}
    </div>
  );
}

/** Open / switch / save / close logs, right in Analyze (same as the log chip in the top bar). */
function LogMenu({ log }: { log: Log }) {
  const s = useStore();
  const recent = s.recent.logs.filter((r) => !s.logs.some((l) => l.path === r.path));
  return (
    <Menu align="right" button={(_o, t) => (
      <button className="btn sm logbtn" onClick={t} title={(log.path ?? log.name) + " · open, switch or close logs"}>
        <Icon.file /><span className="mono">{log.name.replace(/\.csv$/i, "").replace(/^romraiderlog_/, "")}</span>{s.logs.length > 1 && <span className="kbd">{s.logIdx + 1}/{s.logs.length}</span>} ▾
      </button>
    )}>
      {(close) => (
        <div style={{ minWidth: 300 }}>
          <button className="mi" onClick={() => { close(); actions.openLog(); }}><b>Open log…</b><span className="sub kbd">Ctrl L</span></button>
          <button className="mi" disabled={!!log.live} onClick={() => { close(); actions.run(() => s.saveLog(s.logIdx)); }}>Save as CSV…</button>
          <button className="mi" disabled={!!log.live} onClick={() => { close(); s.closeLog(s.logIdx); }}>Close this log</button>
          <button className="mi" disabled={s.logs.length < 2} onClick={() => { close(); actions.run(() => s.closeOtherLogs(s.logIdx)); }}>Close other logs<span className="sub">{s.logs.length > 1 ? `${s.logs.length - 1} open` : ""}</span></button>
          <hr />
          <div className="mh">Open logs · used by Compare</div>
          {s.logs.map((l, i) => (
            <button key={i} className="mi" onClick={() => { close(); s.selectLog(i); }}>
              {i === s.logIdx ? "●" : "○"} <span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{l.name}</span><span className="sub">{(l.t.length ? l.t[l.t.length - 1] - l.t[0] : 0).toFixed(0)} s</span>
            </button>
          ))}
          {recent.length > 0 && <><hr /><div className="mh">Recent logs</div></>}
          {recent.slice(0, 6).map((r) => (
            <button key={r.path} className="mi" disabled={r.missing} title={r.path} onClick={() => { close(); actions.openRecent("logs", r.path); }}>
              <span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{api.baseName(r.path)}</span><span className="sub">{r.missing ? "missing" : r.info}</span>
            </button>
          ))}
        </div>
      )}
    </Menu>
  );
}

// ------------------------------------------------------------------ chart page
export function ChartPage({ view, log }: { view: ChartView; log: Log }) {
  const s = useStore();
  const [panel, setPanel] = useState(false);
  const [focus, setFocus] = useState<number | null>(null);
  const lanes: LaneSpec[] = view.graphs.map((g) => ({ cols: g.ch.map((r) => resolveCol(log, r)).filter((i) => i >= 0), min: g.min, max: g.max, h: g.h }));
  const missing = [...new Set(view.graphs.flatMap((g) => g.ch).filter((r) => resolveCol(log, r) < 0))];
  const shown = lanes.flatMap((l) => l.cols).map((i) => log.cols[i].name);
  void s.logRev;
  return (
    <div className="cpage">
      <section className="chartcol" aria-label={view.name}>
        <div className="ch">
          <LogInfo log={log} />
          <ChartToggles table={false} />
          <button className={"btn sm" + (panel ? " primary" : "")} onClick={() => { setPanel(!panel); setFocus(null); }}>✎ Edit graphs</button>
          <button className="btn sm" onClick={() => s.setView(null)}>Reset zoom</button>
        </div>
        {missing.length > 0 && <div className="vnote">Not in this log: {missing.map((r) => refLabel(null, r)).join(", ")}</div>}
        <LaneChart log={log} lanes={lanes} onLane={(k) => { setPanel(true); setFocus(k); }} onResize={(k, h) => s.saveView({ ...view, graphs: view.graphs.map((g, i) => (i === k ? { ...g, h } : g)) })} />
        <AtCursor log={log} shown={shown} hint="click to add as a new graph" onPick={(n) => s.saveView({ ...view, graphs: [...view.graphs, { ch: [n] }] })} />
      </section>
      {panel && <GraphEditor view={view} log={log} focus={focus} onClose={() => setPanel(false)} />}
    </div>
  );
}

function GraphEditor({ view, log, focus, onClose }: { view: ChartView; log: Log; focus: number | null; onClose: () => void }) {
  const s = useStore();
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  useEffect(() => { if (focus != null) refs.current[focus]?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [focus]);
  const upd = (graphs: Graph[]) => s.saveView({ ...view, graphs });
  const setG = (k: number, p: Partial<Graph>) => upd(view.graphs.map((g, i) => (i === k ? { ...g, ...p } : g)));
  const move = (k: number, d: number) => { const g = [...view.graphs]; [g[k], g[k + d]] = [g[k + d], g[k]]; upd(g); };
  const num = (v: string) => (v.trim() === "" ? null : parseFloat(v));
  return (
    <aside className="geditor" aria-label="Edit graphs">
      <div className="gehd"><b>Graphs</b><span className="muted">· saved automatically</span><span className="spacer" /><button className="btn sm quiet" onClick={onClose} aria-label="Close">×</button></div>
      <div className="gelist">
        {view.graphs.map((g, k) => {
          let shownIdx = 0;
          return (
            <div key={k} ref={(el) => { refs.current[k] = el; }} className={"gcard" + (focus === k ? " focus" : "")}>
              <div className="gh">
                <b>Graph {k + 1}</b><span className="spacer" />
                <button className="btn sm quiet" disabled={k === 0} onClick={() => move(k, -1)} title="Move up" aria-label="Move up">↑</button>
                <button className="btn sm quiet" disabled={k === view.graphs.length - 1} onClick={() => move(k, 1)} title="Move down" aria-label="Move down">↓</button>
                <button className="btn sm quiet" onClick={() => upd(view.graphs.filter((_, i) => i !== k))} title="Remove graph" aria-label="Remove graph">×</button>
              </div>
              {g.ch.map((r, j) => {
                const ok = resolveCol(log, r) >= 0;
                const color = ok ? (g.ch.length > 1 ? seriesColor(shownIdx++) : "var(--accent)") : "var(--line-strong)";
                return (
                  <div key={j} className="gch">
                    <span className="dot" style={{ background: color }} />
                    <ChSelect log={log} value={r} label={`Channel ${j + 1}`} onChange={(n) => setG(k, { ch: g.ch.map((x, i) => (i === j ? n : x)) })} />
                    <button className="btn sm quiet" onClick={() => setG(k, { ch: g.ch.filter((_, i) => i !== j) })} aria-label="Remove channel">×</button>
                  </div>
                );
              })}
              {g.ch.length < 6 && (
                <div className="gch"><span className="dot" style={{ background: "transparent" }} />
                  <ChSelect log={log} value="" none={g.ch.length ? "+ add another channel" : "+ add a channel"} label="Add channel" onChange={(n) => n && setG(k, { ch: [...g.ch, n] })} />
                </div>
              )}
              <div className="grange">
                <span className="muted">Scale</span>
                <input className="input num" type="number" step="any" placeholder="auto" value={g.min ?? ""} onChange={(e) => setG(k, { min: num(e.target.value) })} aria-label="Scale minimum" />
                <span className="muted">to</span>
                <input className="input num" type="number" step="any" placeholder="auto" value={g.max ?? ""} onChange={(e) => setG(k, { max: num(e.target.value) })} aria-label="Scale maximum" />
              </div>
            </div>
          );
        })}
      </div>
      <div className="geft">
        <button className="btn" onClick={() => { upd([...view.graphs, { ch: [] }]); setTimeout(() => refs.current[view.graphs.length]?.scrollIntoView({ block: "nearest" }), 30); }}>+ Add graph</button>
        <p className="muted">Channels with the same unit share one scale (e.g. AFR wideband + AFR target). Click a graph's name in the chart to edit it.</p>
      </div>
    </aside>
  );
}

// ------------------------------------------------------------------ scatter page
export function ScatterPage({ view, log }: { view: ScatterView; log: Log }) {
  const s = useStore();
  const upd = (p: Partial<ScatterView>) => s.saveView({ ...view, ...p });
  const can = useRef<HTMLCanvasElement>(null);
  const [wrap, size] = useSize<HTMLDivElement>();
  const theme = useThemeTick();
  const geo = useRef<ScatterGeom | null>(null);
  const [hover, setHover] = useState<{ i: number; px: number; py: number } | null>(null);
  const [zoom, setZoom] = useState<{ xr: [number, number]; yr: [number, number] } | null>(null);
  const drag = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [, force] = useState(0);
  const xi = resolveCol(log, view.x), yi = resolveCol(log, view.y), zi = resolveCol(log, view.z);
  const viewDep = view.visOnly ? s.view : null;
  const mask = useMask(log);
  const idx = useMemo(() => {
    if (xi < 0 || yi < 0) return [];
    const cond = viewFilter(log, view.filters);
    const pass = mask ? (i: number) => !mask.mask[i] && cond(i) : cond;
    const [a, b] = sampleSpan(log, view.visOnly, viewDep);
    const xd = log.cols[xi].data, yd = log.cols[yi].data, out: number[] = [];
    for (let i = a; i <= b; i++) if (pass(i) && isFinite(xd[i]) && isFinite(yd[i])) out.push(i);
    return out;
  }, [log, xi, yi, view.filters, view.visOnly, viewDep, s.logRev, mask]);
  const lab = (i: number) => (i >= 0 ? prettyName(log.cols[i].name) : { name: "", unit: "" });
  const L = (i: number) => { const p = lab(i); return p.unit ? `${p.name} (${p.unit})` : p.name; };
  const data = {
    x: log.cols[xi]?.data ?? [], y: log.cols[yi]?.data ?? [], z: zi >= 0 ? log.cols[zi].data : null, idx,
    xLabel: L(xi), yLabel: L(yi), zLabel: L(zi),
    xr: zoom?.xr ?? null, yr: zoom?.yr ?? null, cursor: s.cursor, hover: hover?.i ?? null, drag: drag.current,
  };
  useEffect(() => { if (can.current && size.w > 50 && size.h > 50) geo.current = drawScatter(can.current, size.w, size.h, data); });
  void theme;

  const onMove = (e: React.MouseEvent) => {
    const px = e.nativeEvent.offsetX, py = e.nativeEvent.offsetY;
    if (drag.current) { drag.current.x1 = px; drag.current.y1 = py; force((n) => n + 1); return; }
    if (!geo.current) return;
    const i = nearestPoint(data, geo.current, px, py);
    setHover(i == null ? null : { i, px, py });
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d || !geo.current) return;
    if (Math.abs(d.x1 - d.x0) > 6 && Math.abs(d.y1 - d.y0) > 6) {
      const [ax, ay] = geo.current.fromPx(Math.min(d.x0, d.x1), Math.max(d.y0, d.y1));
      const [bx, by] = geo.current.fromPx(Math.max(d.x0, d.x1), Math.min(d.y0, d.y1));
      setZoom({ xr: [ax, bx], yr: [ay, by] });
    } else if (hover) jumpTo(hover.i);
    force((n) => n + 1);
  };
  const fmtAt = (c: number, i: number) => (c >= 0 ? fmtNum(log.cols[c].data[i], autoDec(log.cols[c].data[i], log.cols[c].decimals)) : "");
  const ctxLanes: LaneSpec[] = [xi, yi, zi].filter((i) => i >= 0).map((i) => ({ cols: [i] }));
  return (
    <div className="spage">
      <div className="ovc">
        <div className="r">
          <span className="lbl">Axes</span>
          <span>X <ChSelect log={log} value={view.x} label="X axis" onChange={(x) => { upd({ x }); setZoom(null); }} /></span>
          <span>Y <ChSelect log={log} value={view.y} label="Y axis" onChange={(y) => { upd({ y }); setZoom(null); }} /></span>
          <button className="btn sm" title="Swap X and Y" onClick={() => { upd({ x: view.y, y: view.x }); setZoom(null); }}>⇄</button>
          <span>Colour <ChSelect log={log} value={view.z} none="— none —" label="Colour by" onChange={(z) => upd({ z })} /></span>
          {zoom && <button className="btn sm" onClick={() => setZoom(null)}>Reset zoom</button>}
        </div>
        <div className="r">
          <span className="lbl">Only samples where</span>
          <FiltersRow log={log} filters={view.filters} onChange={(filters) => upd({ filters })} />
          <label className="check"><input type="checkbox" checked={view.visOnly} onChange={(e) => upd({ visOnly: e.target.checked })} />and inside the zoomed time</label>
          <span className="spacer" />
          <span><b className="mono">{idx.length}</b> of {log.t.length} samples</span>
        </div>
      </div>
      <div className="splot" ref={wrap}>
        <canvas ref={can} onMouseMove={onMove} onMouseLeave={() => setHover(null)}
          onMouseDown={(e) => { drag.current = { x0: e.nativeEvent.offsetX, y0: e.nativeEvent.offsetY, x1: e.nativeEvent.offsetX, y1: e.nativeEvent.offsetY }; }}
          onMouseUp={onUp} onDoubleClick={() => setZoom(null)} />
        {hover && (
          <div className="stip" style={{ left: Math.min(hover.px + 14, size.w - 200), top: Math.max(4, hover.py - 70) }}>
            <div className="muted">{fmtNum(log.t[hover.i], 2)} s · click to jump</div>
            <div>{lab(xi).name} <b className="mono">{fmtAt(xi, hover.i)}</b></div>
            <div>{lab(yi).name} <b className="mono">{fmtAt(yi, hover.i)}</b></div>
            {zi >= 0 && <div>{lab(zi).name} <b className="mono">{fmtAt(zi, hover.i)}</b></div>}
          </div>
        )}
        {(xi < 0 || yi < 0) && <div className="empty" style={{ position: "absolute", inset: 0 }}>Choose channels for X and Y.</div>}
      </div>
      <div className="shint muted">Hover a point to read it · click a point to move the chart cursor there · drag a box to zoom · double-click to reset</div>
      <div className="sctx"><LaneChart log={log} lanes={ctxLanes} fixedH={168} /></div>
    </div>
  );
}

// ------------------------------------------------------------------ histogram table page
function BinsInput({ value, auto, onChange, label }: { value: number[]; auto: number[]; onChange: (b: number[]) => void; label: string }) {
  const s = useStore();
  const [txt, setTxt] = useState(value.join(", "));
  useEffect(() => setTxt(value.join(", ")), [value]);
  const m = s.model;
  const fromAxes = m ? [m.x, m.y].filter((a): a is NonNullable<typeof a> => !!a && a.values.length > 1) : [];
  return (
    <span className="bins">
      <input className="input mono" aria-label={label} value={txt} placeholder={`auto: ${auto.slice(0, 6).map((v) => fmtNum(v, 2)).join(", ")}${auto.length > 6 ? ", …" : ""}`}
        onChange={(e) => setTxt(e.target.value)} onBlur={() => onChange(parseBins(txt))} onKeyDown={(e) => { if (e.key === "Enter") onChange(parseBins(txt)); }} />
      <Menu align="right" button={(_o, t) => <button className="btn sm" onClick={t}>Bins ▾</button>}>
        {(close) => (
          <div style={{ minWidth: 260 }}>
            <button className="mi" onClick={() => { onChange([]); close(); }}>Automatic ({auto.length} bins)</button>
            {fromAxes.map((a) => <button key={a.name} className="mi" onClick={() => { onChange([...a.values]); close(); }}>From “{s.sel}” axis: {a.name}</button>)}
          </div>
        )}
      </Menu>
    </span>
  );
}

export function TablePage({ view, log }: { view: HistView; log: Log }) {
  const s = useStore();
  const upd = (p: Partial<HistView>) => s.saveView({ ...view, ...p });
  const tables = useLoggedTables();
  const grids = useAxisGrids(tables);
  const gridOf = (n?: string) => grids.find((g) => g.tables.includes(n ?? ""));
  const { orig: axT } = useRomTable(view.axesFrom ?? "");
  const xi = resolveCol(log, view.x), yi = view.y ? resolveCol(log, view.y) : -1, zi = resolveCol(log, view.z);
  const autoX = useMemo(() => (xi >= 0 ? autoBins(log.cols[xi].data) : []), [log, xi, s.logRev]);
  const autoY = useMemo(() => (yi >= 0 ? autoBins(log.cols[yi].data) : []), [log, yi, s.logRev]);
  const useMap = !!view.axesFrom && !!axT;
  const xb = useMap ? axT!.x!.values : view.xBins.length ? view.xBins : autoX;
  const yb = yi >= 0 ? (useMap ? axT!.y!.values : view.yBins.length ? view.yBins : autoY) : [];
  const zp = zi >= 0 ? prettyName(log.cols[zi].name) : { name: "", unit: "" };
  const zName = zi >= 0 ? log.cols[zi].name : "";
  const m = useMemo<TableModel | null>(() => {
    if (xi < 0 || !xb.length || (view.y && yi >= 0 && !yb.length)) return null;
    const xp = prettyName(log.cols[xi].name);
    const ax = (name: string, unit: string, vals: number[]) => ({ name, units: unit, decimals: 2, logparam: "", isStatic: false, values: vals, labels: vals.map((v) => fmtNum(v, Math.abs(v) >= 100 || Math.abs(v - Math.round(v)) < 0.05 ? 0 : 2)) });
    const is3D = yi >= 0;
    const sy = is3D ? yb.length : 1;
    return {
      name: view.name, type: is3D ? "3D" : "2D", category: "View", units: view.stat === "hits" ? "samples" : zp.name, decimals: 2, fine: 1, coarse: 1, address: null, storagetype: "", desc: "",
      kind: is3D ? "3D" : "2D", sx: xb.length, sy, values: new Array(xb.length * sy).fill(NaN), raw: [], colMajor: false,
      x: ax(xp.name, xp.unit, xb), y: is3D ? ax(prettyName(log.cols[yi].name).name, prettyName(log.cols[yi].name).unit, yb) : undefined,
    };
  }, [log, xi, yi, xb, yb, view.name, view.stat, view.y, zp.name]);
  const ax = { x: xi >= 0 ? log.cols[xi].name : "", y: yi >= 0 ? log.cols[yi].name : "" };
  const viewDep = view.visOnly ? s.view : null;
  const mask = useMask(log);
  const isWb = /wideband|uego/i.test(zName);
  const cs = useMemo(() => {
    if (!m || xi < 0 || (view.stat !== "hits" && zi < 0)) return null;
    const cond = viewFilter(log, view.filters);
    const mp = lagPass(mask?.mask, isWb ? s.wbLag : 0);
    const pass = mp ? (i: number) => mp(i) && cond(i) : cond;
    const [i0, i1] = sampleSpan(log, view.visOnly, viewDep);
    return cellStats(log.cols[xi].data, yi >= 0 ? log.cols[yi].data : null, xb, yi >= 0 ? yb : null, view.stat === "hits" ? null : log.cols[zi].data, { pass, i0, i1, lag: isWb ? s.wbLag : 0 });
  }, [m, log, xi, yi, zi, xb, yb, view.stat, view.filters, view.visOnly, viewDep, mask, isWb, s.wbLag, s.logRev]);
  const minHits = view.minHits ?? 1;
  const overlay = useMemo(() => {
    if (!cs) return null;
    const kind = view.stat === "hits" ? "hits" : zName === AFR_ERR && view.stat === "mean" ? "afr" : /knock/i.test(zName) && view.stat !== "max" ? "knock" : "generic";
    const arr = view.stat === "mean" ? cs.mean : view.stat === "min" ? cs.min : view.stat === "max" ? cs.max : null;
    return { ...statOverlay(cs, arr, kind, minHits, zName), total: log.t.length };
  }, [cs, view.stat, zName, minHits, log]);
  const cursorPos = m && log.t.length ? axisPos(m, log, Math.min(s.cursor, log.t.length - 1), ax) : null;
  const STATS: { v: HistStat; label: string }[] = [{ v: "mean", label: "Average" }, { v: "min", label: "Minimum" }, { v: "max", label: "Maximum" }, { v: "hits", label: "Sample count" }];
  return (
    <div className="tpage">
      <div className="ovc">
        <div className="r">
          <span className="lbl">Cell shows</span>
          <Seg label="Statistic" value={view.stat} onChange={(stat) => upd({ stat })} options={STATS} />
          {view.stat !== "hits" && <span>of <ChSelect log={log} value={view.z} label="Value channel" onChange={(z) => upd({ z })} /></span>}
          <label className="numf"><span>Min samples per cell</span>
            <input className="input num" type="number" min={1} max={100} value={minHits} style={{ width: 56 }} onChange={(e) => upd({ minHits: Math.max(1, Math.min(100, parseInt(e.target.value) || 1)) })} />
          </label>
        </div>
        <div className="r">
          <span className="lbl">Axes from</span>
          <select className="input chsel" style={{ maxWidth: 420 }} value={gridOf(view.axesFrom)?.tables[0] ?? (view.axesFrom ? "__missing" : "")} onChange={(e) => upd({ axesFrom: e.target.value || undefined })} aria-label="Axes from ROM table">
            <option value="">— my own bins —</option>
            {view.axesFrom && !gridOf(view.axesFrom) && <option value="__missing" disabled>{view.axesFrom} (axes not in this log)</option>}
            {grids.map((g) => <option key={g.tables[0]} value={g.tables[0]} title={g.tables.join("\n")}>{g.label} · {g.tables[0]}{g.tables.length > 1 ? ` +${g.tables.length - 1}` : ""}</option>)}
          </select>
          {useMap && <span className="muted">bins = the breakpoints of this grid{gridOf(view.axesFrom) && gridOf(view.axesFrom)!.tables.length > 1 ? ` (shared by ${gridOf(view.axesFrom)!.tables.length} tables)` : ""}</span>}
        </div>
        <div className="r">
          <span className="lbl">Columns (X)</span>
          <ChSelect log={log} value={view.x} label="Column channel" onChange={(x) => upd({ x, xBins: [] })} />
          {!useMap && <BinsInput label="Column bins" value={view.xBins} auto={autoX} onChange={(xBins) => upd({ xBins })} />}
        </div>
        <div className="r">
          <span className="lbl">Rows (Y)</span>
          <ChSelect log={log} value={view.y} none="— none (one row) —" label="Row channel" onChange={(y) => upd({ y, yBins: [] })} />
          {yi >= 0 && !useMap && <BinsInput label="Row bins" value={view.yBins} auto={autoY} onChange={(yBins) => upd({ yBins })} />}
        </div>
        <div className="r">
          <span className="lbl">Only samples where</span>
          <FiltersRow log={log} filters={view.filters} onChange={(filters) => upd({ filters })} />
          <label className="check"><input type="checkbox" checked={view.visOnly} onChange={(e) => upd({ visOnly: e.target.checked })} />and inside the zoomed time</label>
          <span className="spacer" />
          <span><b className="mono">{cs?.used ?? 0}</b> of {log.t.length} samples{mask ? ` · ${mask.excluded} cut out by data filters` : ""}</span>
        </div>
      </div>
      <div className="gridwrap">
        {m ? <MapGrid m={m} orig={null} changed={NONE} jumps={NONE} overlay={overlay} cursor={cursorPos} logName={log.name} tipRows={(k) => (cs ? statRows(cs, k, zp.unit) : [])} />
          : <div className="empty">Choose a column channel{view.y ? " and a row channel" : ""} that is in this log.</div>}
      </div>
      {m && <Legend m={m} overlay={overlay} showEditMarks={false} />}
    </div>
  );
}

/** Distinct axis grids of the given tables: tables with the same breakpoints are one choice. */
function useAxisGrids(tables: string[]) {
  const { resolved, bin, colMajor } = useStore();
  return useMemo(() => {
    const out: { key: string; label: string; tables: string[] }[] = [];
    if (!resolved || !bin) return out;
    for (const n of tables) {
      let m: TableModel;
      try { m = readTable(resolved.tables.get(n)!, bin, colMajor); } catch { continue; }
      if (m.kind !== "3D" || !m.x || !m.y) continue;
      const key = m.x.values.join(",") + "|" + m.y.values.join(",");
      const g = out.find((x) => x.key === key);
      if (g) { g.tables.push(n); continue; }
      const nm = (a: { name: string }) => (/rpm|engine speed/i.test(a.name) ? "RPM" : a.name.replace(/\s*\(.*\)\s*$/, ""));
      out.push({ key, label: `${nm(m.x)} ${m.x.values.length} × ${nm(m.y)} ${m.y.values.length}`, tables: [n] });
    }
    return out;
  }, [resolved, bin, colMajor, tables]);
}

// ------------------------------------------------------------------ calculated fields
function CalcDialog({ log, onClose }: { log: Log; onClose: () => void }) {
  const s = useStore();
  const [list, setList] = useState<CalcField[]>(s.calcFields.map((f) => ({ ...f })));
  const [focusIdx, setFocusIdx] = useState(0);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const set = (i: number, p: Partial<CalcField>) => setList(list.map((f, k) => (k === i ? { ...f, ...p } : f)));
  const check = (f: CalcField, i: number): { err?: string; val?: number } => {
    if (!f.name.trim()) return { err: "Give it a name" };
    if (list.some((g, k) => k !== i && g.name.trim() === f.name.trim())) return { err: "Name used twice" };
    try {
      const own = calcColName(f);
      const fn = compile(f.expr, (ref) => { const c = resolveCol(log, ref); return c >= 0 && log.cols[c].name !== own ? log.cols[c].data : null; });
      return { val: fn(Math.min(s.cursor, log.t.length - 1)) };
    } catch (e) { return { err: (e as Error).message }; }
  };
  const results = list.map(check);
  const ok = results.every((r) => !r.err);
  const insert = (name: string) => {
    const el = inputs.current[focusIdx];
    const f = list[focusIdx];
    if (!f) return;
    const tag = `[${prettyName(name).name}]`;
    const pos = el?.selectionStart ?? f.expr.length;
    set(focusIdx, { expr: f.expr.slice(0, pos) + tag + f.expr.slice(el?.selectionEnd ?? pos) });
    setTimeout(() => { el?.focus(); el?.setSelectionRange(pos + tag.length, pos + tag.length); }, 0);
  };
  return (
    <Modal onClose={onClose} labelledBy="calcTitle" width={820}>
      <div className="mhd"><div style={{ flex: 1 }}>
        <h2 id="calcTitle">Calculated fields</h2>
        <p>Your own channels, computed from a formula for every sample. They appear in all views like logged channels (they are not written into the CSV).</p>
      </div></div>
      <div className="mbd">
        <div className="calchelp muted">
          Channels in brackets: <code>[AFR wideband]</code> · operators <code>+ − * / ^</code> and <code>&lt; &gt; &lt;= &gt;=</code> (give 1 or 0) ·
          functions <code>abs min max sqrt round if(cond, a, b) prev([ch]) delta([ch])</code> · <code>NaN</code> hides a sample.
          Example: <code>if([Throttle] &gt; 70, [AFR wideband], NaN)</code>
        </div>
        {list.map((f, i) => (
          <div key={i} className="calcrow">
            <input className="input" style={{ width: 150 }} value={f.name} placeholder="Name" aria-label="Name" onChange={(e) => set(i, { name: e.target.value })} />
            <input className="input" style={{ width: 70 }} value={f.unit} placeholder="Unit" aria-label="Unit" onChange={(e) => set(i, { unit: e.target.value })} />
            <input className="input mono" style={{ flex: 1 }} value={f.expr} placeholder="[AFR wideband] / 14.7" aria-label="Formula"
              ref={(el) => { inputs.current[i] = el; }} onFocus={() => setFocusIdx(i)} onChange={(e) => set(i, { expr: e.target.value })} />
            <span className={"calcres" + (results[i].err ? " bad" : "")} title={results[i].err}>
              {results[i].err ? `⚠ ${results[i].err}` : `= ${fmtNum(results[i].val, f.decimals ?? 2)}`}
            </span>
            <button className="btn sm quiet" aria-label="Remove field" onClick={() => setList(list.filter((_, k) => k !== i))}>×</button>
          </div>
        ))}
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button className="btn sm" onClick={() => { setList([...list, { name: `Field ${list.length + 1}`, unit: "", expr: "" }]); setFocusIdx(list.length); }}>+ Add field</button>
          {list.length > 0 && (
            <select className="input" style={{ height: 28, maxWidth: 300 }} value="" aria-label="Insert channel into the formula" onChange={(e) => e.target.value && insert(e.target.value)}>
              <option value="">Insert channel into “{list[focusIdx]?.name}”…</option>
              {log.cols.filter((c) => !c.calc).map((c) => <option key={c.name} value={c.name}>{prettyName(c.name).name}</option>)}
            </select>
          )}
          <span className="muted" style={{ fontSize: 12.5 }}>“=” shows the value at the chart cursor.</span>
        </div>
      </div>
      <div className="mft">
        <span className="spacer" />
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!ok} onClick={() => { s.setCalcFields(list.map((f) => ({ ...f, name: f.name.trim() }))); onClose(); }}>Apply</button>
      </div>
    </Modal>
  );
}
