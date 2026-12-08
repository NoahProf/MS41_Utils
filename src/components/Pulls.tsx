// Pulls list (full-throttle pulls with peaks) and the Compare view (two pulls / logs on top of each other).
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store.ts";
import { fmtNum } from "../lib/romdef.ts";
import { findCol, prettyName, resolveCol, type Log } from "../lib/log.ts";
import { detectPulls, pullLabel, pullThreshold, type Pull } from "../lib/pulls.ts";
import { cutRange, DEFAULT_FILTERS, pullKeep, type DataFilter } from "../lib/filters.ts";
import { meanDiff, segmentSeries, type AlignBy, type Segment } from "../lib/compare.ts";
import { refLabel, type CompareView, type SegRef } from "../lib/views.ts";
import { CMP_GUT, colorA, colorB, drawCompare, type CmpGeom, type CmpLane } from "../draw/compare.ts";
import { useSize, useThemeTick } from "./hooks.ts";
import { Seg } from "./ui.tsx";
import { ChSelect } from "./Views.tsx";

/** Full-throttle pulls of a log (settings from the Pulls panel). */
export function usePulls(log: Log | null): Pull[] {
  const opts = useStore((s) => s.pullOpts);
  const rev = useStore((s) => s.logRev);
  return useMemo(() => (log ? detectPulls(log, opts) : []), [log, opts, rev]);
}

/** Zoom the timeline to a pull (with a little margin), put the cursor at its start and focus it. */
export function zoomToPull(log: Log, p: Pull) {
  const s = useStore.getState();
  const pad = Math.max(0.5, (p.t1 - p.t0) * 0.08);
  s.setView([Math.max(log.t[0], p.t0 - pad), Math.min(log.t[log.t.length - 1], p.t1 + pad)]);
  s.setCursor(p.i0, false);
  focusPull(log, p);
}

/** Number of the pull that "Only pull #n" keeps, or null. */
export function focusedPull(filters: DataFilter[], on: boolean): number | null {
  if (!on) return null;
  const f = filters.find((x) => x.on && /^pull-\d+-/.test(x.id));
  return f ? +f.id.split("-")[1] : null;
}

/**
 * Focus a pull: only its samples are used (the rest is grey), like "Only this pull".
 * Time cuts that hide most of the pull are switched off, so the selected pull is never the grey part.
 */
export function focusPull(log: Log, p: Pull) {
  const s = useStore.getState();
  const t0 = log.t[0];
  const hidden: string[] = [];
  const list = s.dataFilters.map((f) => {
    const r = cutRange(f);
    if (!f.on || !r) return f;
    const o = Math.min(r[1], p.t1 - t0) - Math.max(r[0], p.t0 - t0);
    if (o > (p.t1 - p.t0) * 0.3) { hidden.push(f.name); return { ...f, on: false }; }
    return f;
  });
  if (hidden.length) s.setDataFilters(list);
  keepOnlyPulls(p.n, true);
  if (hidden.length) s.notify("info", `Turned off “${hidden.join("”, “")}”`, `It cut out pull #${p.n}. Turn it back on in ⧩ Filters if you need it.`);
}
export const clearPullFocus = () => { if (focusedPull(useStore.getState().dataFilters, true) != null) clearPullOnly(); };

/** The pull the zoom window is on (most overlap), if any. */
export function activePull(pulls: Pull[], view: [number, number] | null): Pull | null {
  if (!view) return null;
  let best: Pull | null = null, bo = 0;
  for (const p of pulls) {
    const o = Math.min(view[1], p.t1) - Math.max(view[0], p.t0);
    const share = o / Math.max(p.t1 - p.t0, view[1] - view[0]);
    if (share > 0.5 && share > bo) { bo = share; best = p; }
  }
  return best;
}

/** Data filters that keep only pulls: the built-in "Outside pulls" and "Only pull #n" ones. */
const isPullOnly = (f: DataFilter) => f.id === "outside-pulls" || /^pull-\d+-/.test(f.id);

/** Analyze only the pulls (or one pull): sets the data filter, turns filters on. */
export function keepOnlyPulls(n: number | null, quiet = false) {
  const s = useStore.getState();
  let list = s.dataFilters.filter((f) => !/^pull-\d+-/.test(f.id));
  if (!list.some((f) => f.id === "outside-pulls")) list.push({ ...DEFAULT_FILTERS.find((f) => f.id === "outside-pulls")! });
  list = list.map((f) => (f.id === "outside-pulls" ? { ...f, on: n === null } : f));
  if (n !== null) list.push(pullKeep(n));
  s.setDataFilters(list);
  s.setFiltersOn(true);
  if (!quiet) s.notify("ok", n === null ? "Only full-throttle pulls are used" : `Only pull #${n} is used`, "Everything else is cut out of maps, tables and corrections (dimmed in charts). Undo in ⧩ Filters or with “Use whole log”.");
}
export function clearPullOnly() {
  const s = useStore.getState();
  s.setDataFilters(s.dataFilters.filter((f) => !/^pull-\d+-/.test(f.id)).map((f) => (f.id === "outside-pulls" ? { ...f, on: false } : f)));
}

// ------------------------------------------------------------------ pulls panel
export function PullsPanel({ log }: { log: Log }) {
  const s = useStore();
  const pulls = usePulls(log);
  const act = activePull(pulls, s.view);
  const mafV = s.settings.alarms.mafVolts;
  const tps = findCol(log, "tps") >= 0;
  const thr = pullThreshold(log, s.pullOpts);
  const only = s.filtersOn ? s.dataFilters.filter((f) => f.on && isPullOnly(f)) : [];
  const onlyN = only.map((f) => /^Only pull #(\d+)/.exec(f.name)?.[1]).find(Boolean);
  const onlyAll = only.some((f) => f.id === "outside-pulls");
  const cmpView = (s.views.find((v) => v.id === s.viewId && v.kind === "compare") ?? s.views.find((v) => v.kind === "compare")) as CompareView | undefined;
  const setSeg = (which: "a" | "b", p: Pull) => {
    if (!cmpView) return;
    s.saveView({ ...cmpView, [which]: { log: log.name, pull: p.n } });
    s.setViewId(cmpView.id);
    s.notify("ok", `Pull #${p.n} set as ${which.toUpperCase()}`, `${log.name} · shown in “${cmpView.name}”`);
  };
  const jump = (i: number) => { if (i >= 0) s.setCursor(i, true); };
  const f = (v: number, d: number) => (isFinite(v) ? fmtNum(v, d) : "—");
  return (
    <aside className="fpanel pulls" aria-label="Pulls">
      <div className="gehd">
        <b>Pulls</b><span className="muted">· {pulls.length} in this log</span>
        <span className="spacer" />
        <button className="btn sm quiet" onClick={() => s.setPullPanel(false)} aria-label="Close">×</button>
      </div>
      <div className="fsum pset">
        <Seg label="Pull trigger" value={s.pullOpts.mode} onChange={(mode) => s.setPullOpts({ mode })} options={[
          { v: "auto", label: "Auto", title: "A share of this log's highest throttle — works when full throttle reads e.g. 76 %" },
          { v: "fixed", label: "Fixed %", title: "A fixed throttle %" },
        ]} />
        {s.pullOpts.mode === "auto" ? (
          <label className="numf" title={`Highest throttle in this log: ${fmtNum(thr.max, 1)} %`}>≥
            <input className="input num" type="number" min={50} max={100} step={1} value={s.pullOpts.share} style={{ width: 52 }} onChange={(e) => { const v = parseFloat(e.target.value); if (isFinite(v)) s.setPullOpts({ share: Math.max(50, Math.min(100, v)) }); }} /> % of max
          </label>
        ) : (
          <label className="numf">Throttle ≥
            <input className="input num" type="number" min={10} max={100} step={5} value={s.pullOpts.tps} style={{ width: 56 }} onChange={(e) => { const v = parseFloat(e.target.value); if (isFinite(v)) s.setPullOpts({ tps: Math.max(10, Math.min(100, v)) }); }} /> %
          </label>
        )}
        <label className="numf">for ≥
          <input className="input num" type="number" min={0.2} max={20} step={0.1} value={s.pullOpts.minDur} style={{ width: 56 }} onChange={(e) => { const v = parseFloat(e.target.value); if (isFinite(v)) s.setPullOpts({ minDur: Math.max(0.2, Math.min(20, v)) }); }} /> s
        </label>
        {tps && <span className="muted" style={{ width: "100%" }}>Pull = throttle ≥ <b className="mono">{fmtNum(thr.tps, 1)} %</b>{s.pullOpts.mode === "auto" ? ` (max in this log ${fmtNum(thr.max, 1)} %)` : ""}</span>}
      </div>
      <div className="fsum ponly">
        {only.length
          ? <><b>{onlyN ? `Only pull #${onlyN}` : "Only pulls"}</b><span className="muted">are analyzed; the rest is cut out.</span><span className="spacer" /><button className="btn sm" onClick={clearPullOnly}>Use whole log</button></>
          : <><span className="muted">Analyze only full-throttle samples:</span><span className="spacer" /><button className="btn sm" disabled={!pulls.length} onClick={() => keepOnlyPulls(null)} title="Fuel, Timing, MAF, maps and tables use only the pulls">Only pulls</button></>}
      </div>
      <div className="gelist">
        {!tps && <div className="empty">This log has no throttle channel, so pulls can't be found.</div>}
        {tps && !pulls.length && <div className="empty">No pull: throttle never stayed at {s.pullOpts.tps} % or more for {s.pullOpts.minDur} s.</div>}
        {pulls.map((p) => (
          <div key={p.n} className={"frow pull" + (act?.n === p.n ? " on" : "") + (onlyN && +onlyN !== p.n ? " cutp" : "")}>
            <button className="fh fname-btn" onClick={() => zoomToPull(log, p)} title="Zoom to this pull">
              <b>#{p.n}</b>
              <span className="mono">{isFinite(p.rpmStart) ? `${Math.round(p.rpmStart / 50) * 50}→${Math.round(p.rpmMax / 50) * 50} rpm` : ""}</span>
              <span className="spacer" />
              <span className="muted mono">{fmtNum(p.t0 - log.t[0], 1)} s · {fmtNum(p.t1 - p.t0, 1)} s</span>
            </button>
            <div className="pk">
              <button className={p.knockMin < 0 ? "bad" : ""} disabled={p.at.knock < 0} onClick={() => jump(p.at.knock)} title="Worst knock retard · click to jump">
                <span className="muted">knock</span> <b className="mono">{p.knockMin < 0 ? `${fmtNum(p.knockMin, 2)}° ×${p.knockEvents}` : "none"}</b>
              </button>
              <button disabled={p.at.afrMin < 0} onClick={() => jump(p.at.afrMin)} title="Richest AFR · click to jump"><span className="muted">AFR</span> <b className="mono">{f(p.afrMin, 1)}</b></button>
              <button disabled={p.at.afrMax < 0} onClick={() => jump(p.at.afrMax)} title="Leanest AFR · click to jump"><span className="muted">–</span> <b className="mono">{f(p.afrMax, 1)}</b></button>
              <button disabled={p.at.load < 0} onClick={() => jump(p.at.load)} title="Highest load · click to jump"><span className="muted">load</span> <b className="mono">{f(p.loadMax, 0)}</b></button>
              <button className={p.vmafMax >= mafV ? "bad" : ""} disabled={p.at.vmaf < 0} onClick={() => jump(p.at.vmaf)} title={`Highest MAF voltage${p.vmafMax >= mafV ? " — at or above the saturation limit" : ""} · click to jump`}>
                <span className="muted">MAF</span> <b className="mono">{f(p.vmafMax, 2)} V</b>
              </button>
            </div>
            <div className="pact">
              <button className="link" onClick={() => zoomToPull(log, p)} title="Zoom to this pull and use only it in Fuel, Timing, MAF, maps and tables">{onlyN && +onlyN === p.n && !onlyAll ? "✓ only this pull" : "Only this pull"}</button>
              {cmpView && <>
                <span className="muted">· Compare:</span>
                <button className="link" onClick={() => setSeg("a", p)}>as A (before)</button>
                <button className="link" onClick={() => setSeg("b", p)}>as B (after)</button>
              </>}
            </div>
          </div>
        ))}
      </div>
      <div className="geft">
        <p className="muted">A pull starts when the throttle reaches {fmtNum(thr.tps, 1)} % and ends when it drops below; dips shorter than {s.pullOpts.gap} s (gear changes) don't split it. Click a pull to zoom to it, click a value to jump to that moment.</p>
      </div>
    </aside>
  );
}

// ------------------------------------------------------------------ compare page
interface ResolvedSeg { seg: Segment | null; label: string; note: string }

function resolveSeg(logs: Log[], cur: Log, ref: SegRef, pullsOf: (l: Log) => Pull[]): ResolvedSeg {
  const log = (ref.log && logs.find((l) => l.name === ref.log)) || cur;
  const missingLog = !!ref.log && log.name !== ref.log;
  const n = log.t.length;
  if (!n) return { seg: null, label: log.name, note: "empty log" };
  if (ref.pull > 0) {
    const ps = pullsOf(log);
    const p = ps[ref.pull - 1];
    if (p) return { seg: { log, i0: p.i0, i1: p.i1 }, label: `${log.name} · ${pullLabel(p)}`, note: missingLog ? `“${ref.log}” isn't open, using ${log.name}` : "" };
    return { seg: { log, i0: 0, i1: n - 1 }, label: `${log.name} · whole log`, note: `${missingLog ? `“${ref.log}” isn't open. ` : ""}No pull #${ref.pull} in ${log.name}${ps.length ? ` (it has ${ps.length})` : ""}, using the whole log.` };
  }
  return { seg: { log, i0: 0, i1: n - 1 }, label: `${log.name} · whole log`, note: missingLog ? `“${ref.log}” isn't open, using ${log.name}` : "" };
}

function SegPicker({ which, value, logs, cur, onChange }: { which: "A" | "B"; value: SegRef; logs: Log[]; cur: Log; onChange: (r: SegRef) => void }) {
  const opts = useStore((s) => s.pullOpts);
  const log = (value.log && logs.find((l) => l.name === value.log)) || cur;
  const pulls = useMemo(() => detectPulls(log, opts), [log, opts]);
  return (
    <div className="r">
      <span className="lbl" style={{ color: which === "A" ? "var(--accent2)" : "var(--accent)" }}>{which === "A" ? "A · before" : "B · after"}</span>
      <select className="input chsel" style={{ maxWidth: 300 }} value={value.log && logs.some((l) => l.name === value.log) ? value.log : ""} onChange={(e) => onChange({ log: e.target.value, pull: value.pull })} aria-label={`Log ${which}`}>
        <option value="">Current log ({cur.name})</option>
        {logs.filter((l) => l !== cur).map((l) => <option key={l.name} value={l.name}>{l.name}</option>)}
      </select>
      <select className="input chsel" value={value.pull > 0 && value.pull <= pulls.length ? value.pull : value.pull > 0 ? -1 : 0} onChange={(e) => onChange({ ...value, pull: +e.target.value })} aria-label={`Part of log ${which}`}>
        <option value={0}>Whole log</option>
        {value.pull > pulls.length && <option value={-1} disabled>Pull #{value.pull} (not in this log)</option>}
        {pulls.map((p) => <option key={p.n} value={p.n}>{pullLabel(p)}</option>)}
      </select>
    </div>
  );
}

export function ComparePage({ view, log }: { view: CompareView; log: Log }) {
  const s = useStore();
  useThemeTick();
  const upd = (p: Partial<CompareView>) => s.saveView({ ...view, ...p });
  const opts = s.pullOpts;
  const cache = useMemo(() => new Map<Log, Pull[]>(), [opts, s.logRev]);
  const pullsOf = (l: Log) => { let p = cache.get(l); if (!p) { p = detectPulls(l, opts); cache.set(l, p); } return p; };
  const A = resolveSeg(s.logs, log, view.a, pullsOf);
  const B = resolveSeg(s.logs, log, view.b, pullsOf);
  const by: AlignBy = view.by;
  const noRpm = by === "rpm" && [A.seg, B.seg].some((g) => g && findCol(g.log, "rpm") < 0);
  const lanes: CmpLane[] = useMemo(() => {
    if (!A.seg || !B.seg) return [];
    return view.ch.map((ref) => {
      const ia = resolveCol(A.seg!.log, ref), ib = resolveCol(B.seg!.log, ref);
      const c = A.seg!.log.cols[ia] ?? B.seg!.log.cols[ib];
      const pn = c ? prettyName(c.name) : { name: refLabel(null, ref), unit: "" };
      const nm = c?.name ?? "";
      return {
        name: pn.name, unit: pn.unit, dec: c?.decimals,
        a: ia >= 0 ? segmentSeries(A.seg!, ia, by) : { x: [], y: [] },
        b: ib >= 0 ? segmentSeries(B.seg!, ib, by) : { x: [], y: [] },
        knock: /knock/i.test(nm), wb: /wideband|uego/i.test(nm),
      };
    });
  }, [A.seg?.log, A.seg?.i0, A.seg?.i1, B.seg?.log, B.seg?.i0, B.seg?.i1, view.ch, by]);
  const full: [number, number] = useMemo(() => {
    let lo = Infinity, hi = -Infinity;
    for (const l of lanes) for (const sr of [l.a, l.b]) if (sr.x.length) { lo = Math.min(lo, sr.x[0]); hi = Math.max(hi, sr.x[sr.x.length - 1]); }
    return isFinite(lo) && hi > lo ? [lo, hi] : [0, 1];
  }, [lanes]);
  const [zoom, setZoom] = useState<[number, number] | null>(null);
  const segKey = `${by}|${view.a.log}|${view.a.pull}|${view.b.log}|${view.b.pull}`;
  useEffect(() => setZoom(null), [segKey]);
  const xr = zoom ?? full;
  const [hover, setHover] = useState<number | null>(null);
  const [wrap, size] = useSize<HTMLDivElement>();
  const can = useRef<HTMLCanvasElement>(null);
  const geo = useRef<CmpGeom | null>(null);
  const drag = useRef<{ x0: number; x1: number } | null>(null);
  useEffect(() => {
    if (can.current && size.w > 50 && size.h > 40)
      geo.current = drawCompare(can.current, size.w, size.h, {
        lanes, xr, xUnit: by === "rpm" ? "rpm" : "s", hover,
        emptyText: noRpm ? "One of the logs has no RPM channel: line up by time instead." : !view.ch.length ? "Add a channel below." : "No data in these segments",
      });
  });
  const xAt = (px: number) => { const g = geo.current; return g ? g.xr[0] + ((px - g.l) / g.pw) * (g.xr[1] - g.xr[0]) : 0; };
  const onMove = (e: React.MouseEvent) => {
    const px = e.nativeEvent.offsetX;
    if (drag.current) { drag.current.x1 = px; }
    setHover(px >= CMP_GUT ? xAt(px) : null);
  };
  const onUp = () => {
    const d = drag.current; drag.current = null;
    if (!d || Math.abs(d.x1 - d.x0) < 8) return;
    const a = xAt(Math.min(d.x0, d.x1)), b = xAt(Math.max(d.x0, d.x1));
    if (b > a) setZoom([a, b]);
  };
  const diffs = lanes.map((l) => ({ l, d: meanDiff(l.a, l.b) }));
  const overlap = diffs.find((x) => x.d.n > 0)?.d;
  const swap = () => upd({ a: view.b, b: view.a });
  return (
    <div className="spage cmppage">
      <div className="ovc">
        <SegPicker which="A" value={view.a} logs={s.logs} cur={log} onChange={(a) => upd({ a })} />
        <SegPicker which="B" value={view.b} logs={s.logs} cur={log} onChange={(b) => upd({ b })} />
        <div className="r">
          <span className="lbl">Line up by</span>
          <Seg label="Line up by" value={by} onChange={(v) => upd({ by: v })} options={[
            { v: "rpm", label: "RPM", title: "Mean per 100 rpm: pulls of different length or gear line up at the same engine speed" },
            { v: "time", label: "Time", title: "Seconds from the start of each segment" },
          ]} />
          <button className="btn sm" onClick={swap} title="Swap A and B">⇄ Swap</button>
          {zoom && <button className="btn sm" onClick={() => setZoom(null)}>Reset zoom</button>}
          <span className="spacer" />
          <span className="cmpkey"><i style={{ background: colorA() }} />A {A.label}</span>
          <span className="cmpkey"><i style={{ background: colorB() }} />B {B.label}</span>
        </div>
        <div className="r">
          <span className="lbl">Channels</span>
          {view.ch.map((r, k) => (
            <span key={k} className="fchip">
              {refLabel(A.seg?.log ?? log, r)}
              <button className="x" aria-label={`Remove ${refLabel(log, r)}`} onClick={() => upd({ ch: view.ch.filter((_, i) => i !== k) })}>×</button>
            </span>
          ))}
          {view.ch.length < 8 && <ChSelect log={A.seg?.log ?? log} value="" none="+ add channel" label="Add channel" onChange={(n) => n && upd({ ch: [...view.ch, n] })} />}
        </div>
      </div>
      {(A.note || B.note) && <div className="vnote">{[A.note && `A: ${A.note}`, B.note && `B: ${B.note}`].filter(Boolean).join(" · ")}</div>}
      {A.seg && B.seg && A.seg.log === B.seg.log && A.seg.i0 === B.seg.i0 && A.seg.i1 === B.seg.i1 && <div className="vnote">A and B are the same part of the same log. Pick another pull or log for B (or use the Pulls panel: “as B”).</div>}
      <div className="splot" ref={wrap}>
        <canvas ref={can} onMouseMove={onMove} onMouseLeave={() => setHover(null)}
          onMouseDown={(e) => { drag.current = { x0: e.nativeEvent.offsetX, x1: e.nativeEvent.offsetX }; }}
          onMouseUp={onUp} onDoubleClick={() => setZoom(null)} />
      </div>
      <div className="cmpsum">
        <span className="muted">{overlap ? <>Mean B − A over {by === "rpm" ? `${fmtNum(overlap.from, 0)}–${fmtNum(overlap.to, 0)} rpm` : `${fmtNum(overlap.from, 1)}–${fmtNum(overlap.to, 1)} s`}:</> : "A and B don't overlap."}</span>
        {overlap && diffs.map(({ l, d }) => (
          <span key={l.name} className="cmpd" title={`${l.name}: mean of B − A where both have data`}>
            {l.name} <b className="mono">{isFinite(d.diff) ? `${d.diff > 0 ? "+" : d.diff < 0 ? "−" : ""}${fmtNum(Math.abs(d.diff), Math.abs(d.diff) >= 100 ? 0 : 2)}` : "—"}</b>{l.unit && isFinite(d.diff) ? <span className="muted"> {l.unit}</span> : null}
          </span>
        ))}
        <span className="spacer" />
        <span className="muted">Hover reads both · drag to zoom · double-click resets</span>
      </div>
    </div>
  );
}
