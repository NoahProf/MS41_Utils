// MAF curve correction: AFR error per MAF voltage → suggested MAF curve (Apply into the ROM).
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store.ts";
import { findCol, resolveCol, type Log } from "../lib/log.ts";
import { fmtNum, type TableModel } from "../lib/romdef.ts";
import { mafStats, mafSuggestion, sampleGrid } from "../lib/tuning.ts";
import type { MafShow, MafView } from "../lib/views.ts";
import type { OverlayData } from "../draw/overlay.ts";
import { drawMafChart, type MafGeom } from "../draw/mafcorr.ts";
import { MapGrid } from "./MapGrid.tsx";
import { useMask, useSize, useThemeTick } from "./hooks.ts";
import { Seg } from "./ui.tsx";
import { ApplyBar, applyToRom, baseNote, ChSel, FiltersBadge, lagPass, NumField, TuneHead, viewModel } from "./Tuning.tsx";
import { BaseBinPicker, useBaseTable } from "./binsrc.tsx";

const NONE = new Set<number>();
const SHOW: { v: MafShow; label: string; title: string }[] = [
  { v: "curve", label: "Curve", title: "Current and suggested MAF curve, AFR error per voltage below" },
  { v: "change", label: "Change % (table)", title: "Change per cell of the 16 × 16 MAF table" },
];
const sgn = (v: number, d: number) => (v > 0 ? "+" : "") + fmtNum(v, d);

/** 256-point MAF tables of the ROM. */
function useMafTables(): string[] {
  const resolved = useStore((s) => s.resolved);
  return useMemo(() => (resolved ? [...resolved.tables.entries()].filter(([n, t]) => /MAF/i.test(n) && t.attrs.type === "3D" && +t.attrs.sizex * +t.attrs.sizey === 256).map(([n]) => n) : []), [resolved]);
}

export function MafPage({ view, log }: { view: MafView; log: Log }) {
  const s = useStore();
  const theme = useThemeTick();
  const upd = (p: Partial<MafView>) => s.saveView({ ...view, ...p });
  const tables = useMafTables();
  const base = useBaseTable(view.table, log);
  const { orig, cur } = base;
  const mask = useMask(log);
  const vi = findCol(log, "vmaf"), ai = resolveCol(log, view.afr), sti = findCol(log, "stft1");
  const ti = resolveCol(log, "@afrT"), li = findCol(log, "load"), ri = findCol(log, "rpm");
  const satV = s.settings.alarms.mafVolts;
  const pass = useMemo(() => lagPass(mask?.mask, s.wbLag), [mask, s.wbLag]);
  const st = useMemo(() => {
    if (vi < 0 || ai < 0) return null;
    const tg = view.targetFrom === "ecu"
      ? (i: number) => (ti >= 0 ? log.cols[ti].data[i] : NaN)
      : (i: number) => (li >= 0 && ri >= 0 ? sampleGrid(s.afrTarget, log.cols[li].data[i], log.cols[ri].data[i]) : NaN);
    return mafStats({ vmaf: log.cols[vi].data, afr: log.cols[ai].data, target: tg, stft: sti >= 0 ? log.cols[sti].data : null, pass, lag: s.wbLag });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [log, vi, ai, sti, ti, li, ri, view.targetFrom, s.afrTarget, pass, s.wbLag, s.logRev]);
  const sug = useMemo(() => (orig && st && orig.values.length === 256 ? mafSuggestion(orig.values, st, view.strength, view.minHits, view.smooth, satV) : null), [orig, st, view.strength, view.minHits, view.smooth, satV]);

  const [wrapRef, size] = useSize<HTMLDivElement>();
  const can = useRef<HTMLCanvasElement>(null);
  const geo = useRef<MafGeom | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (view.show !== "curve" || !orig || !can.current) return;
    geo.current = drawMafChart(can.current, Math.max(420, size.w), Math.max(300, size.h), {
      orig: orig.values, sug: sug?.v ?? null, changed: sug?.cells ?? NONE, st, minHits: view.minHits, satV, units: orig.units, hover,
    });
  });
  void theme;

  const tableRow = (
    <div className="r">
      <span className="lbl">MAF table</span>
      <select className="input chsel" value={tables.includes(view.table) ? view.table : ""} onChange={(e) => upd({ table: e.target.value })} aria-label="MAF table">
        {!tables.includes(view.table) && <option value="">{view.table || "— choose —"}</option>}
        {tables.map((n) => <option key={n}>{n}</option>)}
      </select>
      <span>AFR from <ChSel log={log} value={view.afr} onChange={(afr) => upd({ afr })} /></span>
      <BaseBinPicker log={log} {...base} />
      <span>Open-loop target <Seg label="Target source" value={view.targetFrom} onChange={(targetFrom) => upd({ targetFrom })} options={[{ v: "table", label: "My target table" }, { v: "ecu", label: "ECU AFR_Target", disabled: ti < 0 }]} /></span>
    </div>
  );
  if (!orig || orig.values.length !== 256) return <div className="tpage"><TuneHead>{tableRow}</TuneHead><div className="empty">{s.bin ? "Pick the 256-point MAF table above." : "Open your BIN first: the suggestion is computed from its MAF table."}</div></div>;
  if (vi < 0 || ai < 0) return <div className="tpage"><TuneHead>{tableRow}</TuneHead><div className="empty">{vi < 0 ? "The log has no V_MAF channel." : "The log has no wideband AFR channel."}</div></div>;

  const deltas = sug ? [...sug.cells].map((k) => sug.delta[k]) : [];
  const editedInTune = cur ? cur.values.filter((v, k) => Math.abs(v - orig.values[k]) > 1e-9).length : 0;
  const h = hover;
  const readout = h != null && st ? (
    <span className="mono">
      {((h * 5) / 256).toFixed(3)} V · {fmtNum(st.w[h], 1)} samples · AFR error {isFinite(st.f[h]) ? sgn((st.f[h] - 1) * 100, 1) + " %" : "—"} · {fmtNum(orig.values[h], orig.decimals)}
      {sug && sug.cells.has(h) ? ` → ${fmtNum(sug.v[h], orig.decimals)} ${orig.units} (${sgn(sug.delta[h], 1)} %)` : ` ${orig.units}`}
    </span>
  ) : <span className="muted">Hover the chart for the values at a voltage.</span>;

  let body: React.ReactNode;
  if (view.show === "curve") {
    body = (
      <div ref={wrapRef} style={{ flex: 1, minHeight: 300, position: "relative" }}
        onMouseMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setHover(geo.current?.idxAt(e.clientX - r.left) ?? null); }}
        onMouseLeave={() => setHover(null)}>
        <canvas ref={can} style={{ position: "absolute", inset: 0 }} />
      </div>
    );
  } else {
    const m: TableModel = viewModel(orig, sug ? Array.from(sug.delta, (d) => (isFinite(d) ? d : 0)) : [], "%", 1);
    const cnt = new Int32Array(256), stat = new Float64Array(256).fill(NaN);
    if (sug) for (const k of sug.cells) { cnt[k] = Math.max(1, Math.round(st!.w[k])); stat[k] = sug.delta[k]; }
    const ov: OverlayData = { pts: [], stat, cnt, kind: "afr", chName: "", used: st?.used ?? 0, total: 0 };
    body = <div className="gridwrap"><MapGrid m={m} orig={null} changed={NONE} jumps={NONE} overlay={ov} cursor={null} logName={log.name} /></div>;
  }
  return (
    <div className="tpage">
      <TuneHead>
        {tableRow}
        <div className="r">
          <span className="lbl">Correction</span>
          <NumField label="Strength" value={view.strength} step={0.05} min={0.05} max={1.5} onChange={(strength) => upd({ strength })} help="1.0 = correct the full AFR error, 0.7 = 70 % of it" />
          <NumField label="Min samples per point" value={view.minHits} step={1} min={1} max={500} onChange={(minHits) => upd({ minHits })} w={64} />
          <NumField label="Smooth ± points" value={view.smooth} step={1} min={0} max={8} onChange={(smooth) => upd({ smooth })} w={48} help="Average the error over neighbouring voltage points (weighted by samples)" />
          <span className="muted">WB lag {s.wbLag} · closed loop vs 14.7 incl. STFT{sti < 0 ? " (STFT not logged)" : ""}</span>
          <span className="spacer" />
          <FiltersBadge log={log} />
        </div>
        <div className="r"><span className="lbl">Show</span><Seg label="Show" value={view.show} onChange={(v) => upd({ show: v })} options={SHOW} /></div>
      </TuneHead>
      {body}
      <div className="legend">
        {view.show === "curve" ? readout : <span>Change per MAF cell · only points with ≥ {view.minHits} samples below {satV} V</span>}
        {st && <span className="muted" style={{ marginLeft: 12 }}>{st.used.toLocaleString("en-US")} samples · {st.used ? Math.round((100 * st.closed) / st.used) : 0} % closed loop</span>}
      </div>
      <ApplyBar
        info={sug ? (sug.cells.size ? `${sug.cells.size} of 256 points · change ${sgn(Math.min(...deltas), 1)} … ${sgn(Math.max(...deltas), 1)} %${sug.monoFixed ? ` · ${sug.monoFixed} raised to keep the curve rising` : ""}` : `No point has ${view.minHits}+ samples below ${satV} V.`) : ""}
        note={baseNote(base, editedInTune, "points", " A MAF change moves every fuel cell; re-check Fuel after a new log.")}
        disabled={!sug || !sug.cells.size}
        label={`Apply to ${view.table}`}
        onApply={() => sug && applyToRom(view.table, orig.sx, sug.cells, sug.v, `MAF correction from ${log.name}`)}
      />
    </div>
  );
}
