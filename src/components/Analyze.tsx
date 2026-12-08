import { useEffect, useMemo, useRef, useState } from "react";
import { useStore, type Filter } from "../store.ts";
import { columnName, type LParam } from "../lib/loggerdef.ts";
import { fmtNum } from "../lib/romdef.ts";
import { findCol, knockEvents, logDuration, logRate, lowerBound, type Log } from "../lib/log.ts";
import { guessAxisCol } from "../lib/mapping.ts";
import { axisPos, computeOverlay, type OverlayData } from "../draw/overlay.ts";
import { drawCurve1D, type Curve1DGeom } from "../draw/curve1d.ts";
import type { TableModel } from "../lib/romdef.ts";
import { autoDec, AXIS, drawLog, drawTimeline, GUT, LANE_MIN, prettyName, SER_H, type LaneRect, type LaneSpec } from "../draw/logchart.ts";
import { MapGrid } from "./MapGrid.tsx";
import { Legend, OV_OPTIONS, useAxes, useJumps, useOverlayDefaults } from "./Tune.tsx";
import { actions, useLoopModel, useMask, useSize, useThemeTick } from "./hooks.ts";
import { Icon, Menu, Seg } from "./ui.tsx";
import { ChartPage, KIND, ScatterPage, TablePage, viewHelp, ViewTabs } from "./Views.tsx";
import { activePull, clearPullFocus, ComparePage, focusedPull, focusPull, PullsPanel, usePulls, zoomToPull } from "./Pulls.tsx";
import { computeMask, cutRange } from "../lib/filters.ts";
import { FilterPanel, FuelPage, TimingPage, useLoggedTables } from "./Tuning.tsx";
import { MafPage } from "./MafPage.tsx";
import { catLabel } from "../lib/related.ts";

// ------------------------------------------------------------------ chart (shared with Live)
export function useChartNav(log: Log | null, view: [number, number]) {
  const s = useStore();
  const full = (): [number, number] => (log && log.t.length ? [log.t[0], log.t[log.t.length - 1]] : [0, 1]);
  const idxAt = (t: number) => {
    if (!log || !log.t.length) return 0;
    let i = lowerBound(log.t, t);
    if (i >= log.t.length) i = log.t.length - 1;
    if (i > 0 && Math.abs(log.t[i - 1] - t) < Math.abs(log.t[i] - t)) i--;
    return i;
  };
  return { full, idxAt, zoom: (v: [number, number]) => s.setView(v), view };
}

/**
 * Time chart. Without `lanes` it shows the Log chart lanes (store.laneGroups): × removes a lane,
 * dragging a lane's name onto another lane puts both on one axis, clicking a name in a shared
 * lane splits it off again. Middle mouse or Ctrl + drag moves the log in time.
 */
export function LaneChart({ log, live = false, fixedH, lanes, onLane, onResize, minLaneH = 56 }: { log: Log | null; live?: boolean; fixedH?: number; lanes?: LaneSpec[]; onLane?: (k: number) => void; onResize?: (k: number, h: number | null) => void; /** live: below this lane height the chart scrolls instead of squeezing */ minLaneH?: number }) {
  const s = useStore();
  const can = useRef<HTMLCanvasElement>(null);
  const rects = useRef<LaneRect[]>([]);
  const mask = useMask(live ? null : log);
  const [wrap, size0, wrapEl] = useSize<HTMLDivElement>();
  // live: read the container directly each frame (it changes size while data streams in)
  const size = live && wrapEl.current ? { w: wrapEl.current.clientWidth, h: wrapEl.current.clientHeight } : size0;
  type Drag =
    | { mode: "sel"; x0: number; x1: number; sel: boolean }
    | { mode: "pan"; x0: number; v0: [number, number] }
    | { mode: "lane"; from: number; series: number; y0: number; over: number; moved: boolean }
    | { mode: "size"; k: number; y0: number; h0: number };
  const drag = useRef<Drag | null>(null);
  const [, force] = useState(0);
  const theme = useThemeTick();
  // lane k of the chart → group index in store.laneGroups (groups without a column in this log are skipped)
  const groupCols = log && !lanes ? s.laneGroups.map((g) => g.map((n) => log.cols.findIndex((c) => c.name === n)).filter((i) => i >= 0)) : [];
  const laneToGroup: number[] = [];
  groupCols.forEach((g, k) => { if (g.length) laneToGroup.push(k); });
  const [liveH, setLiveH] = useState<{ k: number; h: number } | null>(null);
  const ls0: LaneSpec[] = lanes ?? laneToGroup.map((k) => ({ cols: groupCols[k], h: s.laneHeights[s.laneGroups[k].join("|")] }));
  // live: fit all lanes into the box while each keeps at least minLaneH, otherwise natural heights + vertical scroll
  const liveFit = live && AXIS + 4 + ls0.length * minLaneH <= Math.max(160, size.h);
  const ls1 = live && !liveFit ? ls0.map((l) => ({ ...l, h: l.h ?? minLaneH })) : ls0;
  const ls = liveH ? ls1.map((l, k) => (k === liveH.k ? { ...l, h: liveH.h } : l)) : ls1;
  const canResize = !fixedH && (!live || !liveFit);
  const resizeLane = (k: number, h: number | null) => {
    if (onResize) onResize(k, h);
    else if (!lanes) s.setLaneHeight(s.laneGroups[laneToGroup[k]].join("|"), h);
  };
  /** lane whose bottom edge is under y (±4 px) */
  const edgeAt = (y: number) => rects.current.findIndex((r) => Math.abs(y - (r.y + r.h)) <= 4);
  const fullV: [number, number] = log && log.t.length ? [log.t[0], log.t[log.t.length - 1]] : [0, 1];
  let v: [number, number];
  let cursor = s.cursor;
  if (live) {
    const tEnd = fullV[1];
    v = s.live.follow ? [Math.max(fullV[0], tEnd - s.liveCfg.windowS), Math.max(tEnd, fullV[0] + 1)] : (s.view ?? fullV);
    if (s.live.follow) cursor = Math.max(0, (log?.t.length ?? 1) - 1);
  } else v = s.view ?? fullV;
  cursor = Math.min(cursor, Math.max(0, (log?.t.length ?? 1) - 1));
  // width is read from the container after each commit, so side panels opening/closing resize the chart at once
  const Wref = useRef(Math.max(300, size.w));
  const redraw = () => {
    if (wrapEl.current) Wref.current = Math.max(300, wrapEl.current.clientWidth || size.w);
    const d = drag.current;
    if (can.current) rects.current = drawLog(can.current, Wref.current, {
      log, lanes: ls, view: v, cursor, pinned: s.pinned && !live,
      drag: d?.mode === "sel" && d.sel ? d : null, mafVolts: s.settings.alarms.mafVolts, mask: mask?.mask,
      gutterIcon: lanes ? (onLane ? "✎" : undefined) : "×", dots: s.showDots,
      dropLane: d?.mode === "lane" && d.moved && d.over >= 0 && d.over !== d.from ? d.over : null,
    }, fixedH ?? (liveFit ? Math.max(160, size.h) : undefined));
  };
  useEffect(redraw);
  void theme;
  const { idxAt } = useChartNav(log, v);
  const pw = () => Wref.current - GUT - 10;
  const tAt = (x: number) => v[0] + ((x - GUT) / pw()) * (v[1] - v[0]);
  const laneAtY = (y: number) => rects.current.findIndex((r) => y >= r.y && y < r.y + r.h);
  const setV = (nv: [number, number]) => { s.setView(nv); if (live) s.setLive({ follow: false }); };

  useEffect(() => {
    const move = (e: MouseEvent) => {
      const d = drag.current;
      if (!d || !can.current) return;
      const r = can.current.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      if (d.mode === "size") { setLiveH({ k: d.k, h: Math.max(LANE_MIN, Math.min(600, d.h0 + y - d.y0)) }); return; }
      if (d.mode === "pan") {
        const dt = -((x - d.x0) / pw()) * (d.v0[1] - d.v0[0]);
        let a = d.v0[0] + dt, b = d.v0[1] + dt;
        if (a < fullV[0]) { b += fullV[0] - a; a = fullV[0]; }
        if (b > fullV[1]) { a -= b - fullV[1]; b = fullV[1]; }
        setV([a, b]);
      } else if (d.mode === "lane") {
        if (Math.abs(y - d.y0) > 6) d.moved = true;
        d.over = laneAtY(y);
        redraw();
      }
    };
    const up = (e: MouseEvent) => {
      const d = drag.current;
      drag.current = null;
      if (can.current) can.current.style.cursor = "";
      if (!d || !log) return;
      if (d.mode === "size") { const r = rects.current[d.k]; if (r) resizeLane(d.k, r.h); setLiveH(null); return; }
      if (d.mode === "pan") return;
      if (d.mode === "lane") {
        const from = laneToGroup[d.from], to = laneToGroup[d.over];
        if (d.moved && to != null && to !== from) {
          const names = s.laneGroups[from].map((n) => prettyName(n).name).join(" + ");
          s.mergeLanes(from, to);
          s.notify("ok", `${names} now shares a lane`, "Click a name in that lane to give it its own lane again.");
        } else if (!d.moved && ls[d.from].cols.length > 1) s.splitLane(from, d.series);
        else redraw();
        force((n) => n + 1);
        return;
      }
      if (d.sel) {
        const a = tAt(Math.min(d.x0, d.x1)), b = tAt(Math.max(d.x0, d.x1));
        if (b - a > 0.05) setV([a, b]); else redraw();
      } else if (e.target === can.current && !live) s.setCursor(idxAt(tAt(d.x0)), !s.pinned);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
  });

  const onDown = (e: React.MouseEvent) => {
    if (!log) return;
    const x = e.nativeEvent.offsetX, y = e.nativeEvent.offsetY;
    if (e.button === 1 || (e.button === 0 && e.ctrlKey)) {
      e.preventDefault(); // no autoscroll on middle click
      drag.current = { mode: "pan", x0: x, v0: [v[0], v[1]] };
      if (can.current) can.current.style.cursor = "grabbing";
      return;
    }
    if (e.button !== 0) return;
    const edge = canResize ? edgeAt(y) : -1;
    if (edge >= 0) {
      e.preventDefault();
      if (e.detail >= 2) { resizeLane(edge, null); return; } // double-click on the edge: natural height
      drag.current = { mode: "size", k: edge, y0: y, h0: rects.current[edge].h };
      return;
    }
    if (x < GUT) {
      const k = laneAtY(y);
      if (k < 0) return;
      if (lanes) { onLane?.(k); return; }
      if (x > GUT - 22 && y - rects.current[k].y < 22) { s.removeLane(laneToGroup[k]); return; }
      const n = ls[k].cols.length;
      const sh = Math.min(SER_H, (rects.current[k].h - 6) / Math.max(1, n));
      const series = Math.max(0, Math.min(n - 1, Math.floor((y - rects.current[k].y - 4) / sh)));
      drag.current = { mode: "lane", from: k, series, y0: y, over: k, moved: false };
      if (can.current) can.current.style.cursor = "grabbing";
      e.preventDefault();
      return;
    }
    drag.current = { mode: "sel", x0: x, x1: x, sel: false };
  };
  const onMove = (e: React.MouseEvent) => {
    if (!log) return;
    const x = e.nativeEvent.offsetX;
    const d = drag.current;
    if (d?.mode === "sel") {
      d.x1 = x;
      if (Math.abs(x - d.x0) > 5) d.sel = true;
      redraw();
      return;
    }
    if (d) return;
    if (can.current) can.current.style.cursor = canResize && edgeAt(e.nativeEvent.offsetY) >= 0 ? "row-resize" : x < GUT && !lanes ? "grab" : "";
    if (!s.pinned && !live && x >= GUT) s.setCursor(idxAt(tAt(x)));
  };
  // wheel zooms around the mouse, Shift+wheel (or a sideways wheel) pans; non-passive so the page doesn't scroll at the same time
  useEffect(() => {
    const el = can.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!log || e.offsetX < GUT) return;
      // live: plain wheel scrolls the lanes; Ctrl+wheel zooms time, Shift+wheel pans
      if (live && !e.ctrlKey && !e.shiftKey && Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      const fl = fullV;
      let a: number, b: number;
      const side = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (e.shiftKey || side) {
        const d = ((v[1] - v[0]) * Math.sign(side ? e.deltaX : e.deltaY || e.deltaX)) / 8;
        a = v[0] + d; b = v[1] + d;
        if (a < fl[0]) { b += fl[0] - a; a = fl[0]; }
        if (b > fl[1]) { a -= b - fl[1]; b = fl[1]; }
      } else {
        const t = tAt(e.offsetX), f = e.deltaY > 0 ? 1.25 : 0.8;
        a = Math.max(fl[0], t - (t - v[0]) * f); b = Math.min(fl[1], t + (v[1] - t) * f);
      }
      if (b - a > 0.05) setV([a, b]);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });
  return (
    <div className="lanes" ref={wrap} style={live ? { overflowX: "hidden", overflowY: liveFit ? "hidden" : "auto" } : undefined}>
      <canvas ref={can} onMouseDown={onDown} onMouseMove={onMove} onAuxClick={(e) => e.preventDefault()}
        onDoubleClick={() => { s.setView(fullV); if (live) s.setLive({ follow: true }); }} />
    </div>
  );
}

/** Peak values inside [i0, i1]; each one knows the sample it came from so a click can jump there. */
function windowSummary(log: Log, i0: number, i1: number, mask: Uint8Array | null | undefined, mafVolts: number) {
  type Peak = { label: string; text: string; i: number; bad?: boolean; title: string };
  const out: Peak[] = [];
  const peak = (key: Parameters<typeof findCol>[1], dir: 1 | -1, skipCut: boolean) => {
    const c = findCol(log, key);
    if (c < 0) return null;
    const d = log.cols[c].data;
    let best = NaN, bi = -1;
    for (let i = i0; i <= i1; i++) {
      const v = d[i];
      if (!isFinite(v) || (skipCut && mask?.[i])) continue;
      if (bi < 0 || v * dir > best * dir) { best = v; bi = i; }
    }
    return bi < 0 ? null : { v: best, i: bi, dec: log.cols[c].decimals, name: log.cols[c].name };
  };
  const add = (label: string, p: ReturnType<typeof peak>, unit: string, bad = false, dec?: number) => {
    if (p) out.push({ label, text: fmtNum(p.v, dec ?? autoDec(p.v, p.dec)) + (unit ? " " + unit : ""), i: p.i, bad, title: `${prettyName(p.name).name} at ${fmtNum(log.t[p.i], 1)} s · click to jump there` });
  };
  add("max RPM", peak("rpm", 1, false), "", false, 0);
  add("max load", peak("load", 1, false), "");
  const afrLo = peak("wb", -1, true), afrHi = peak("wb", 1, true);
  add("AFR min", afrLo, "");
  add("AFR max", afrHi, "");
  const kn = peak("knock", -1, false);
  if (kn) {
    const k = log.cols[findCol(log, "knock")].data;
    let ev = 0, prev = false;
    for (let i = i0; i <= i1; i++) { const now = k[i] < 0; if (now && !prev) ev++; prev = now; }
    if (ev) add(`knock ×${ev}, worst`, kn, "°", true, 2);
    else out.push({ label: "knock", text: "none", i: -1, title: "No knock retard in the window" });
  }
  const vm = peak("vmaf", 1, false);
  add("max MAF", vm, "V", !!vm && vm.v >= mafVolts, 2);
  return out;
}

/**
 * Timeline for the whole log, shown on every Analyze view. The highlighted box is the
 * zoom window that charts, maps and tables use. Wheel scrolls through the log.
 */
export function Timeline({ log }: { log: Log }) {
  const s = useStore();
  const can = useRef<HTMLCanvasElement>(null);
  const [wrap, size] = useSize<HTMLDivElement>();
  const theme = useThemeTick();
  const mask = useMask(log);
  const pulls = usePulls(log);
  const H = 54;
  const W = Math.max(100, size.w);
  const n = log.t.length;
  const full: [number, number] = [log.t[0], log.t[n - 1]];
  const span = full[1] - full[0] || 1;
  const v = s.view ?? full;
  useEffect(() => { if (can.current) drawTimeline(can.current, W, H, log, v, Math.min(s.cursor, n - 1), mask?.mask, pulls); });
  void theme;
  const tAt = (x: number) => full[0] + (x / W) * span;
  const xAt = (t: number) => ((t - full[0]) / span) * W;
  const MIN = Math.min(0.5, span);
  const clampWin = (a: number, b: number): [number, number] => {
    const w = Math.min(span, Math.max(MIN, b - a));
    if (a < full[0]) a = full[0];
    if (a + w > full[1]) a = full[1] - w;
    return [a, a + w];
  };
  const pan = (dt: number) => s.setView(clampWin(v[0] + dt, v[1] + dt));
  const setWidth = (w: number) => { const c = (v[0] + v[1]) / 2; s.setView(clampWin(c - w / 2, c + w / 2)); };
  const { idxAt } = useChartNav(log, v);

  type Drag = { mode: "move" | "l" | "r" | "new" | "pan"; x0: number; v0: [number, number]; moved: boolean };
  const drag = useRef<Drag | null>(null);
  const hitMode = (x: number): Drag["mode"] => {
    const a = xAt(v[0]), b = xAt(v[1]);
    if (Math.abs(x - a) < 6) return "l";
    if (Math.abs(x - b) < 6) return "r";
    return x > a && x < b ? "move" : "new";
  };
  const [cur, setCur] = useState("crosshair");
  useEffect(() => {
    const mv = (e: MouseEvent) => {
      const d = drag.current;
      if (!d || !can.current) return;
      const x = e.clientX - can.current.getBoundingClientRect().left;
      if (Math.abs(x - d.x0) > 3) d.moved = true;
      if (!d.moved) return;
      const dt = ((x - d.x0) / W) * span;
      if (d.mode === "move") s.setView(clampWin(d.v0[0] + dt, d.v0[1] + dt));
      else if (d.mode === "l") s.setView([Math.max(full[0], Math.min(d.v0[1] - MIN, d.v0[0] + dt)), d.v0[1]]);
      else if (d.mode === "r") s.setView([d.v0[0], Math.min(full[1], Math.max(d.v0[0] + MIN, d.v0[1] + dt))]);
      else { const a = tAt(Math.max(0, Math.min(d.x0, x))), b = tAt(Math.min(W, Math.max(d.x0, x))); if (b - a >= MIN) s.setView([a, b]); }
    };
    const up = () => {
      const d = drag.current;
      drag.current = null;
      if (!d || d.moved || d.mode === "pan") return;
      // plain click: put the cursor there and bring it into the window
      const t = tAt(d.x0);
      s.setCursor(idxAt(t), true);
      if (t < v[0] || t > v[1]) { const w = v[1] - v[0]; s.setView(clampWin(t - w / 2, t + w / 2)); }
    };
    window.addEventListener("mousemove", mv);
    window.addEventListener("mouseup", up);
    return () => { window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); };
  });
  // wheel scrolls through the log; Ctrl+wheel zooms around the mouse (non-passive so the page does not scroll/zoom)
  useEffect(() => {
    const el = can.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const w = v[1] - v[0];
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      // Ctrl+wheel zooms; at "All" there is nothing to scroll, so the wheel zooms in there too
      if (e.ctrlKey || w >= span - 1e-6) {
        const t = tAt(e.offsetX), f = e.deltaY > 0 ? 1.25 : 0.8;
        s.setView(clampWin(t - (t - v[0]) * f, t - (t - v[0]) * f + w * f));
      } else pan((Math.sign(delta) * w) / 6);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });

  const i0 = lowerBound(log.t, v[0]), i1 = Math.min(n - 1, lowerBound(log.t, v[1]));
  const peaks = useMemo(() => windowSummary(log, i0, i1, mask?.mask, s.settings.alarms.mafVolts), [log, i0, i1, mask, s.settings.alarms.mafVolts, s.logRev]);
  const w = v[1] - v[0];
  const isFull = w >= span - 1e-6;
  const presets = [5, 10, 30].filter((p) => p < span);
  // a focused pull ("Only pull #n") follows the window: moving to another pull focuses that one, leaving all pulls ends the focus
  const focusN = focusedPull(s.dataFilters, s.filtersOn);
  useEffect(() => {
    if (focusN == null) return;
    const a = activePull(pulls, s.view);
    if (a && a.n !== focusN) focusPull(log, a);
    else if (!a && s.view && pulls.every((p) => p.t1 < s.view![0] || p.t0 > s.view![1])) clearPullFocus();
  }, [s.view?.[0], s.view?.[1], focusN, pulls]);
  const act = activePull(pulls, s.view);
  const mid = (v[0] + v[1]) / 2;
  const prevPull = act ? pulls[act.n - 2] : [...pulls].reverse().find((p) => p.t1 < mid);
  const nextPull = act ? pulls[act.n] : pulls.find((p) => p.t0 > mid);
  return (
    <div className="timeline">
      <div className="tlbar">
        <b>Timeline</b>
        <span className="mono">{fmtNum(v[0], 1)}–{fmtNum(v[1], 1)} s</span>
        <span className="muted">of {fmtNum(span, 1)} s · cursor {fmtNum(log.t[Math.min(s.cursor, n - 1)] - full[0], 1)} s{s.pinned ? " (pinned)" : ""}</span>
        <span className="tlbtns">
          <button className="btn sm quiet" disabled={v[0] <= full[0]} onClick={() => pan(-w * 0.9)} title="Back one window" aria-label="Back one window">◀</button>
          <button className="btn sm quiet" disabled={v[1] >= full[1]} onClick={() => pan(w * 0.9)} title="Forward one window" aria-label="Forward one window">▶</button>
          {presets.map((p) => <button key={p} className={"btn sm quiet" + (Math.abs(w - p) < 0.05 ? " on" : "")} onClick={() => setWidth(p)}>{p} s</button>)}
          <button className={"btn sm quiet" + (isFull ? " on" : "")} onClick={() => { s.setView(null); clearPullFocus(); }}>All</button>
        </span>
        {pulls.length > 0 && (
          <span className="tlbtns" aria-label="Pulls">
            <button className="btn sm quiet" disabled={!prevPull} onClick={() => prevPull && zoomToPull(log, prevPull)} title="Previous full-throttle pull" aria-label="Previous pull">⏮</button>
            <button className={"btn sm quiet" + (act ? " on" : "")} onClick={() => s.setPullPanel(!s.pullPanel)} title="Show the pulls list">{act ? `Pull #${act.n} of ${pulls.length}` : `${pulls.length} pull${pulls.length === 1 ? "" : "s"}`}</button>
            <button className="btn sm quiet" disabled={!nextPull} onClick={() => nextPull && zoomToPull(log, nextPull)} title="Next full-throttle pull" aria-label="Next pull">⏭</button>
          </span>
        )}
        <span className="spacer" />
        <span className="tlsum" aria-label="Peaks in the window">
          <span className="muted">In window:</span>
          {peaks.map((p) => (
            <button key={p.label} className={"tlpk" + (p.bad ? " bad" : "")} disabled={p.i < 0} title={p.title} onClick={() => p.i >= 0 && s.setCursor(p.i, true)}>
              <span className="muted">{p.label}</span> <b className="mono">{p.text}</b>
            </button>
          ))}
        </span>
      </div>
      <div ref={wrap} className="tlcan">
        <canvas ref={can} style={{ cursor: drag.current ? (drag.current.mode === "move" ? "grabbing" : cur) : cur }}
          onMouseDown={(e) => { const x = e.nativeEvent.offsetX; const pan = e.button === 1 || (e.button === 0 && e.ctrlKey); if (e.button !== 0 && !pan) return; drag.current = { mode: pan ? "move" : hitMode(x), x0: x, v0: [v[0], v[1]], moved: false }; e.preventDefault(); }}
          onAuxClick={(e) => e.preventDefault()}
          onMouseMove={(e) => { if (drag.current) return; const m = hitMode(e.nativeEvent.offsetX); setCur(m === "l" || m === "r" ? "ew-resize" : m === "move" ? "grab" : "crosshair"); }}
          onDoubleClick={() => s.setView(null)} />
      </div>
      <span className="hint">Wheel scrolls through the log · drag the box to move it, its edges to resize · drag elsewhere to pick a new window · click sets the cursor · Ctrl+wheel zooms · double-click shows all. Line = RPM, fill = throttle, red = knock, grey = cut out by data filters, orange bars = full-throttle pulls.</span>
    </div>
  );
}

export function AtCursor({ log, shown, onPick, hint = "click to add a lane" }: { log: Log; shown?: string[]; onPick?: (name: string) => void; hint?: string }) {
  const { cursor, channels, toggleChannel, settings } = useStore();
  const used = shown ?? channels;
  const others = log.cols.filter((c) => !used.includes(c.name));
  const toggle = onPick ?? toggleChannel;
  return (
    <div className="atcursor">
      <div className="hd">Other channels at cursor · {hint}</div>
      {others.map((c) => {
        const v = c.data[cursor];
        const bad = (/knock/i.test(c.name) && v < 0) || (/V_MAF/i.test(c.name) && v >= settings.alarms.mafVolts);
        const pn = prettyName(c.name);
        return (
          <div key={c.name} className={"row" + (bad ? " bad" : "")} onClick={() => toggle(c.name)} title={c.name}>
            <span className="n">{pn.name}</span><span className="v">{fmtNum(v, autoDec(v, c.decimals))} <span className="muted" style={{ fontWeight: 400 }}>{pn.unit}</span></span>
          </div>
        );
      })}
    </div>
  );
}

export function ChannelsMenu({ log, live = false }: { log: Log | null; live?: boolean }) {
  const { channels, toggleChannel, defaultChannels } = useStore();
  return (
    <Menu align="right" button={(_o, t) => <button className="btn sm" onClick={t} disabled={!log && !live}>Channels · {log ? channels.filter((c) => log.cols.some((x) => x.name === c)).length : 0} ▾</button>}>
      {() => (
        <div style={{ minWidth: 300 }}>
          <button className="mi" onClick={defaultChannels}>Reset to the default set</button>
          <hr />
          {log?.cols.map((c) => (
            <label key={c.name} className="mi" style={{ cursor: "pointer" }} title={c.name}>
              <input type="checkbox" checked={channels.includes(c.name)} onChange={() => toggleChannel(c.name)} style={{ accentColor: "var(--accent)" }} /> {prettyName(c.name).name} <span className="muted">{prettyName(c.name).unit}</span>
            </label>
          ))}
          {live && <UnloggedList onPick={(p) => { const s = useStore.getState(); s.applyLiveParams([...s.liveCfg.params, p.id], { chart: [columnName(p)] }); }} />}
        </div>
      )}
    </Menu>
  );
}

/** ECU parameters that are not logged yet: picking one adds it to logging (restarts a running session). */
export function UnloggedList({ onPick }: { onPick: (p: LParam) => void }) {
  const s = useStore();
  const [q, setQ] = useState("");
  const all = s.unloggedParams();
  if (!s.ldef) return null;
  const rx = q.trim().toLowerCase();
  const shown = rx ? all.filter((p) => (p.name + " " + p.desc + " " + p.group).toLowerCase().includes(rx)) : all;
  const full = s.liveCfg.params.length >= 49;
  return (
    <>
      <hr />
      <div className="mh">Not logged yet · adds it to logging{s.live.running ? " (restarts)" : ""}</div>
      <div style={{ padding: "2px 8px 6px" }}><input className="input" placeholder={`Search ${all.length} ECU parameters…`} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} style={{ width: "100%" }} /></div>
      {full && <div className="mi muted">49 / 49 parameters logged — remove one in Parameters first</div>}
      {!full && shown.slice(0, 60).map((p) => (
        <button key={p.id} className="mi" onClick={() => onPick(p)} title={p.desc || p.name}>
          <span style={{ color: "var(--accent)", fontWeight: 700 }}>+</span> <span>{p.name} <span className="muted">{p.conv.units}</span></span>
        </button>
      ))}
      {!full && shown.length > 60 && <div className="mi muted">… {shown.length - 60} more, type to search</div>}
    </>
  );
}

// ------------------------------------------------------------------ overlay controls
function OverlayControls({ used, total }: { used: number; total: number }) {
  const s = useStore();
  const { ov, model: m, logs, logIdx, view } = s;
  const log = logs[logIdx];
  const ax = useAxes(m);
  const cols = log ? log.cols.map((c) => c.name) : [];
  const saved = m ? s.axMap[m.name] : undefined;
  const setF = (i: number, p: Partial<Filter>) => s.setOv({ filters: ov.filters.map((f, k) => (k === i ? { ...f, ...p } : f)) });
  const axisLabel = (a?: { name: string }) => (a ? (/rpm|engine speed/i.test(a.name) ? "RPM" : a.name.split(" ")[0]) : "");
  const isCh = ["mean", "min", "max"].includes(ov.mode);
  const statModes = [...OV_OPTIONS.map((o) => ({ v: o.v as string, label: o.label })), { v: "__ch", label: "Channel…" }];
  const defCh = () => (ov.ch && cols.includes(ov.ch) ? ov.ch : log ? log.cols[Math.max(0, findCol(log, "wb"))]?.name ?? cols[0] : "");
  return (
    <div className="ovc">
      <div className="r">
        <span className="lbl">Show log on map</span>
        <Seg label="Overlay" value={isCh ? "__ch" : ov.mode} onChange={(v) => s.setOv(v === "__ch" ? { mode: isCh ? ov.mode : "mean", ch: defCh() } : { mode: v as typeof ov.mode })} options={statModes} />
      </div>
      {isCh && (
        <div className="r">
          <span className="lbl">Channel</span>
          <select className="input chsel" style={{ maxWidth: 260 }} value={cols.includes(ov.ch) ? ov.ch : ""} onChange={(e) => s.setOv({ ch: e.target.value })} aria-label="Channel shown per cell">
            {!cols.includes(ov.ch) && <option value="">— choose —</option>}
            {cols.map((c) => <option key={c} value={c}>{prettyName(c).name}{prettyName(c).unit ? ` (${prettyName(c).unit})` : ""}</option>)}
          </select>
          <span className="muted">per cell:</span>
          <Seg label="Statistic per cell" value={ov.mode as "min" | "mean" | "max"} onChange={(mode) => s.setOv({ mode })} options={[
            { v: "min", label: "Min" }, { v: "mean", label: "Mean" }, { v: "max", label: "Max" },
          ]} />
        </div>
      )}
      {m && m.x && (
        <div className="r">
          <span className="lbl">Axes from</span>
          <span>{axisLabel(m.x)} ←{" "}
            <select className="input" style={{ height: 28, maxWidth: 210 }} value={ax.x} onChange={(e) => s.setAxMap(m.name, { x: e.target.value, y: ax.y })}>
              <option value="">—</option>{cols.map((c) => <option key={c} value={c}>{prettyName(c).name}{prettyName(c).unit ? ` (${prettyName(c).unit})` : ""}</option>)}
            </select>
            {!saved?.x && ax.x && <span style={{ color: "var(--ok)", marginLeft: 6 }}>✓ auto</span>}
          </span>
          {m.kind === "3D" && m.y && (
            <span>{axisLabel(m.y)} ←{" "}
              <select className="input" style={{ height: 28, maxWidth: 210 }} value={ax.y} onChange={(e) => s.setAxMap(m.name, { x: ax.x, y: e.target.value })}>
                <option value="">—</option>{cols.map((c) => <option key={c} value={c}>{prettyName(c).name}{prettyName(c).unit ? ` (${prettyName(c).unit})` : ""}</option>)}
              </select>
              {!saved?.y && ax.y && <span style={{ color: "var(--ok)", marginLeft: 6 }}>✓ auto</span>}
            </span>
          )}
          {saved && <button className="link" onClick={() => s.setAxMap(m.name, { x: guessAxisCol(log, m.x), y: guessAxisCol(log, m.y) })}>Back to auto</button>}
        </div>
      )}
      <div className="r">
        <span className="lbl">Only samples where</span>
        {ov.filters.map((f, i) => (
          <span key={i} className="fchip">
            <select value={f.ch} onChange={(e) => setF(i, { ch: e.target.value })} aria-label="Channel">{cols.map((c) => <option key={c} value={c}>{prettyName(c).name}</option>)}</select>
            <select value={f.op} onChange={(e) => setF(i, { op: e.target.value as ">" | "<" })} aria-label="Comparison"><option>&gt;</option><option>&lt;</option></select>
            <input type="number" step="any" value={isFinite(f.val) ? f.val : ""} onChange={(e) => setF(i, { val: parseFloat(e.target.value) })} aria-label="Value" />
            <span className="muted">{prettyName(f.ch).unit}</span>
            <button className="x" aria-label="Remove filter" onClick={() => s.setOv({ filters: ov.filters.filter((_, k) => k !== i) })}>×</button>
          </span>
        ))}
        <button className="btn sm" disabled={!log} onClick={() => { const tps = log ? findCol(log, "tps") : -1; s.setOv({ filters: [...ov.filters, { ch: tps >= 0 ? log!.cols[tps].name : cols[0], op: ">", val: tps >= 0 ? 70 : 0 }] }); }}>+ condition</button>
        <label className="check"><input type="checkbox" checked={ov.visOnly} onChange={(e) => s.setOv({ visOnly: e.target.checked })} />and inside the zoomed time{view ? ` (${fmtNum(view[0], 1)}–${fmtNum(view[1], 1)} s)` : ""}</label>
        <span className="spacer" />
        <span><b className="mono">{used}</b> of {total} samples</span>
      </div>
    </div>
  );
}

/** Which ROM table the log is drawn on: a plain dropdown grouped by category (logged axes only, or all). */
function TablePicker() {
  const { tableNames, sel, selectTable, resolved, favorites } = useStore();
  const [all, setAll] = useState(false);
  const logged = useLoggedTables(["3D", "2D"]);
  const base = all ? tableNames.filter((n) => /^(2D|3D)$/.test(resolved?.tables.get(n)?.attrs.type ?? "")) : logged;
  const groups = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const n of base) { const c = catLabel(resolved?.tables.get(n)?.attrs.category || "Other"); if (!m.has(c)) m.set(c, []); m.get(c)!.push(n); }
    return [...m].sort((a, b) => a[0].localeCompare(b[0]));
  }, [base, resolved]);
  const favs = favorites.filter((n) => base.includes(n));
  return (
    <span className="tpick">
      <select className="input tpicksel" value={base.includes(sel) ? sel : "__cur"} onChange={(e) => e.target.value !== "__cur" && selectTable(e.target.value)} aria-label="Table shown with the log">
        {!base.includes(sel) && <option value="__cur">{sel || "— choose a table —"}{sel ? " (axes not in this log)" : ""}</option>}
        {favs.length > 0 && <optgroup label="★ Favorites">{favs.map((n) => <option key={"f" + n} value={n}>{n}</option>)}</optgroup>}
        {groups.map(([c, names]) => <optgroup key={c} label={c}>{names.map((n) => <option key={n} value={n}>{n}</option>)}</optgroup>)}
      </select>
      <label className="check muted" title="Also list tables whose axes are not in this log"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />all</label>
    </span>
  );
}


// ------------------------------------------------------------------ workspace
/** "• Samples" (dots) and "▤ Table" switches for the time charts. */
export function ChartToggles({ table = true }: { table?: boolean }) {
  const s = useStore();
  return (
    <>
      <button className={"btn sm" + (s.showDots ? " primary" : "")} aria-pressed={s.showDots} onClick={() => s.setShowDots(!s.showDots)} title="Draw a dot at every logged sample (when zoomed in far enough)">• Samples</button>
      {table && <button className={"btn sm" + (s.sampleTable ? " primary" : "")} aria-pressed={s.sampleTable} onClick={() => s.setSampleTable(!s.sampleTable)} title="Table of every sample in the zoomed time">▤ Table</button>}
    </>
  );
}

/** Every sample in the zoom window as a table row; the cursor row follows the chart. */
export function SampleTable({ log, cols: shown }: { log: Log; cols: number[] }) {
  const s = useStore();
  const mask = useMask(log);
  const [all, setAll] = useState(false);
  const cols = all ? log.cols.map((_, i) => i) : shown;
  const n = log.t.length;
  const v = s.view ?? [log.t[0], log.t[n - 1]];
  const a = Math.max(0, lowerBound(log.t, v[0])), b = Math.min(n - 1, lowerBound(log.t, v[1]));
  const count = Math.max(0, b - a + 1);
  const ROW = 22, H = 230;
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const cur = Math.min(s.cursor, n - 1);
  useEffect(() => {
    const el = box.current;
    if (!el || cur < a || cur > b) return;
    const y = (cur - a) * ROW;
    if (y < el.scrollTop || y > el.scrollTop + H - ROW * 3) el.scrollTop = Math.max(0, y - H / 2);
  }, [cur, a, b]);
  const first = Math.max(0, Math.floor(top / ROW) - 8), last = Math.min(count - 1, Math.ceil((top + H) / ROW) + 8);
  const rows: number[] = [];
  for (let k = first; k <= last; k++) rows.push(a + k);
  return (
    <div className="stable">
      <div className="sthd">
        <b>Samples</b><span className="muted">{count} in the zoomed time{mask ? " · grey = cut out by data filters" : ""} · click a row to move the cursor</span>
        <span className="spacer" />
        <label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />all channels</label>
      </div>
      <div className="stbox" ref={box} style={{ height: H }} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
        <table>
          <thead><tr><th>Time s</th>{cols.map((c) => { const pn = prettyName(log.cols[c].name); return <th key={c} title={log.cols[c].name}>{pn.name}<span className="muted"> {pn.unit}</span></th>; })}</tr></thead>
          <tbody>
            <tr style={{ height: first * ROW }} aria-hidden />
            {rows.map((i) => (
              <tr key={i} className={(i === cur ? "cur " : "") + (mask?.mask[i] ? "cut" : "")} style={{ height: ROW }} onClick={() => s.setCursor(i, true)}>
                <td>{fmtNum(log.t[i] - log.t[0], 2)}</td>
                {cols.map((c) => { const val = log.cols[c].data[i]; const bad = (/knock/i.test(log.cols[c].name) && val < 0) || (/V_MAF/i.test(log.cols[c].name) && val >= s.settings.alarms.mafVolts); return <td key={c} className={bad ? "bad" : ""}>{fmtNum(val, autoDec(val, log.cols[c].decimals))}</td>; })}
              </tr>
            ))}
            <tr style={{ height: Math.max(0, (count - 1 - last) * ROW) }} aria-hidden />
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Explains a mostly grey window: names the data filters that cut it out (e.g. a time cut made
 * with "Cut out the zoomed time") and removes them in one click.
 */
function CutNote({ log }: { log: Log }) {
  const s = useStore();
  const mask = useMask(log);
  const loop = useLoopModel();
  const n = log.t.length;
  const v = s.view ?? [log.t[0], log.t[n - 1]];
  const a = lowerBound(log.t, v[0]), b = Math.min(n - 1, lowerBound(log.t, v[1]));
  const info = useMemo(() => {
    if (!mask || b <= a) return null;
    let cut = 0;
    for (let i = a; i <= b; i++) cut += mask.mask[i];
    const share = cut / (b - a + 1);
    if (share < 0.5) return null;
    const who = s.dataFilters.filter((f) => f.on).map((f) => {
      const m = computeMask(log, [f], s.pullOpts, loop).mask;
      let c = 0; for (let i = a; i <= b; i++) c += m[i];
      return { f, c };
    }).filter((x) => x.c > 0).sort((x, y) => y.c - x.c);
    return { share, who };
  }, [mask, a, b, s.dataFilters, s.pullOpts, log, loop]);
  if (!info) return null;
  const removable = (id: string, f: Parameters<typeof cutRange>[0]) => !!cutRange(f) || /^keep-|^pull-/.test(id);
  const act = (f: Parameters<typeof cutRange>[0]) => s.setDataFilters(removable(f.id, f) ? s.dataFilters.filter((x) => x.id !== f.id) : s.dataFilters.map((x) => (x.id === f.id ? { ...x, on: false } : x)));
  return (
    <div className="vnote cutnote">
      <span><b>{Math.round(info.share * 100)} % of this window is cut out by data filters</b>, which is why it is grey (and left out of maps, tables and corrections):</span>
      {info.who.slice(0, 3).map(({ f, c }) => (
        <span key={f.id} className="fchip">{f.name} <span className="muted">−{c}</span>
          <button className="link" onClick={() => act(f)}>{removable(f.id, f) ? "remove" : "turn off"}</button>
        </span>
      ))}
      <button className="link" onClick={() => s.setFilterPanel(true)}>Filters…</button>
    </div>
  );
}

/** Log name, length and the WB lag setting (shared by all views). */
export function LogInfo({ log }: { log: Log }) {
  const s = useStore();
  return (
    <>
      <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
        <span className="fname">{log.name}{log.unsaved ? " · unsaved" : ""}</span>
        <span className="muted" style={{ fontSize: 12.5 }}>{logDuration(log).toFixed(1)} s · {log.t.length} samples · {logRate(log).toFixed(1)} /s · {knockEvents(log)} knock event{knockEvents(log) === 1 ? "" : "s"}</span>
      </div>
      <span className="spacer" />
      <label className="muted" title="Wideband delay in samples, used for 'AFR error %'" style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12.5 }}>
        WB lag <input className="input num" type="number" min={0} max={20} value={s.wbLag} onChange={(e) => s.setWbLag(+e.target.value || 0)} style={{ width: 54, height: 28 }} />
      </label>
    </>
  );
}

/** One sentence that says what the map is showing right now, in words. */
function ReadHint({ m, overlay, axisCol, axisColY }: { m: TableModel; overlay: OverlayData | null; axisCol: string; axisColY: string }) {
  const kind = overlay?.kind ?? "none";
  const what =
    kind === "afr" ? "the mean AFR error (wideband vs target; blue = rich, red = lean)"
    : kind === "knock" ? "the worst knock retard"
    : kind === "hits" ? "how many samples landed there"
    : kind === "generic" && overlay ? `the ${prettyName(overlay.chName).name} statistic`
    : null;
  const xs = axisCol ? prettyName(axisCol).name : "—";
  const ys = axisColY ? prettyName(axisColY).name : "—";
  const n = overlay?.used ?? 0;
  if (m.kind === "2D")
    return (
      <div className="readhint">
        The ECU reads <b>{m.units || "a value"}</b> from this curve using the logged <b>{xs}</b>. Top: the table. Bottom: how many of the <b>{n}</b> log samples sat at each {m.x?.name ?? "point"}
        {what ? <>, coloured by {what}</> : null}. The dashed line is where the ECU is at the chart cursor.
        {kind === "afr" && <span className="muted"> AFR error only tells you something here if this table changes fuelling (like dead time does at low battery voltage).</span>}
      </div>
    );
  return (
    <div className="readhint">
      Each cell is one <b>{ys}</b> × <b>{xs}</b> point of the table. {what ? <>Colour and number = {what} of the log samples that landed in that cell ({n} used).</> : <>Dots and line = where the log went through the table.</>} Hatched cells got no samples. The dashed box is the cell the ECU used at the chart cursor; move the mouse over the chart to follow it.
    </div>
  );
}

/** 1-axis tables (dead time vs battery etc.): curve + samples per point instead of a one-row grid. */
function Curve1D({ m, overlay, cursor, changed }: { m: TableModel; overlay: OverlayData | null; cursor: [number, number] | null; changed: Set<number> }) {
  const can = useRef<HTMLCanvasElement>(null);
  const geo = useRef<Curve1DGeom | null>(null);
  const [wrap, size] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const theme = useThemeTick();
  const W = Math.max(360, size.w), H = Math.max(280, Math.min(440, size.h));
  useEffect(() => { if (can.current) geo.current = drawCurve1D(can.current, W, H, m, overlay, cursor, hover, changed); });
  void theme;
  const onMove = (e: React.MouseEvent) => {
    const g = geo.current;
    if (!g) return;
    const k = Math.floor((e.nativeEvent.offsetX - g.l) / g.cw);
    const h = k >= 0 && k < g.n ? k : null;
    if (h !== hover) setHover(h);
  };
  let tip: React.ReactNode = null;
  if (hover != null && geo.current) {
    const g = geo.current;
    const n = overlay?.cnt?.[hover] ?? 0;
    const sv = overlay?.stat?.[hover];
    const x = g.l + (hover + 1) * g.cw + 8;
    const left = x + 230 > g.W ? g.l + hover * g.cw - 238 : x;
    tip = (
      <div className="tip" style={{ left, top: 40 }} role="tooltip">
        <div className="th">{m.x ? `${m.x.labels[hover]} ${m.x.units}` : `#${hover}`}</div>
        <dl>
          <dt>Value</dt><dd>{fmtNum(m.values[hover], m.decimals)} {m.units}</dd>
          {overlay?.cnt && <><dt>Log samples</dt><dd>{n}</dd></>}
          {overlay?.stat && n > 0 && overlay.kind !== "hits" && sv != null && isFinite(sv) && <><dt>{overlay.kind === "knock" ? "Worst knock" : overlay.kind === "afr" ? "AFR error (mean)" : prettyName(overlay.chName).name}</dt><dd>{fmtNum(sv, 2)}{overlay.kind === "afr" ? " %" : overlay.kind === "knock" ? "°" : ""}</dd></>}
        </dl>
      </div>
    );
  }
  return (
    <div className="curve1d" ref={wrap}>
      <canvas ref={can} onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
      {tip}
    </div>
  );
}

function MapPage({ log }: { log: Log }) {
  const s = useStore();
  const { model: m, origModel, changed, ov, view, cursor } = s;
  const ax = useAxes(m);
  const jumps = useJumps(m, changed);
  useOverlayDefaults();
  const isGrid = !!m && (m.kind === "3D" || m.kind === "2D");
  const mask = useMask(log);
  const overlay = useMemo(() => (isGrid ? computeOverlay(m!, log, ov, view, ax, mask?.mask) : null), [isGrid, m, log, ov, view, ax, s.logRev, mask]);
  const cursorPos = isGrid && log.t.length ? axisPos(m!, log, Math.min(cursor, log.t.length - 1), ax) : null;
  const splitBox = useRef<HTMLDivElement>(null);
  const mapBtn = <button className={"btn sm" + (s.logMap ? " primary" : "")} onClick={() => s.setLogMap(!s.logMap)} title="Show the log on a ROM table next to the chart">▦ Map</button>;
  return (
    <div className={"analyze" + (s.logMap ? "" : " nomap")} ref={splitBox} style={s.logMap ? { gridTemplateColumns: `minmax(0, ${s.logSplit}fr) 6px minmax(0, ${1 - s.logSplit}fr)` } : undefined}>
      <section aria-label="Log chart" className="chartcol">
        <div className="ch">
          <LogInfo log={log} />
          <ChannelsMenu log={log} />
          <ChartToggles />
          {mapBtn}
        </div>
        <LaneChart log={log} />
        {s.sampleTable ? <SampleTable log={log} cols={s.channels.map((n) => log.cols.findIndex((c) => c.name === n)).filter((i) => i >= 0)} /> : <AtCursor log={log} />}
      </section>
      {s.logMap && <div className="vsplit" role="separator" aria-orientation="vertical" aria-label="Resize chart and map" title="Drag to resize · double-click resets"
        onDoubleClick={() => s.setLogSplit(0.47)}
        onMouseDown={(e) => {
          e.preventDefault();
          const box = splitBox.current?.getBoundingClientRect();
          if (!box) return;
          const mv = (ev: MouseEvent) => s.setLogSplit((ev.clientX - box.left) / box.width);
          const up = () => { window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); document.body.style.cursor = ""; };
          document.body.style.cursor = "col-resize";
          window.addEventListener("mousemove", mv); window.addEventListener("mouseup", up);
        }} />}
      {s.logMap && (
        <section aria-label="Map with log overlay" className="mapside">
          <div className="maphead" style={{ padding: "8px 16px" }}>
            {m ? <TablePicker /> : <span className="muted">Select a table</span>}
            {m && isGrid && <span className="muted">{m.sx} × {m.sy} · {m.units}</span>}
            <span className="spacer" />
            <button className="btn sm" onClick={() => s.setWorkspace("tune")}>Edit in Tune <span className="kbd">^1</span></button>
            <button className="btn sm quiet" onClick={() => s.setLogMap(false)} aria-label="Hide map" title="Hide the map">×</button>
          </div>
          {isGrid ? (
            <>
              <OverlayControls used={overlay?.used ?? 0} total={log.t.length} />
              <ReadHint m={m!} overlay={overlay} axisCol={ax.x} axisColY={ax.y} />
              {m!.kind === "2D" ? (
                <Curve1D m={m!} overlay={overlay} cursor={cursorPos} changed={changed} />
              ) : (
                <div className="gridwrap">
                  <MapGrid m={m!} orig={origModel} changed={changed} jumps={jumps} overlay={overlay} cursor={cursorPos} logName={log.name} />
                </div>
              )}
              <Legend m={m!} overlay={overlay} showEditMarks={false} />
            </>
          ) : <div className="empty">Pick a 2D or 3D table to see the log on it.</div>}
        </section>
      )}
    </div>
  );
}

export function AnalyzeView() {
  const s = useStore();
  const { logs, logIdx, cursor, views, viewId } = s;
  const log = logs[logIdx] || null;
  const page = views.find((v) => v.id === viewId) ?? views[0];

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!log || /INPUT|SELECT|TEXTAREA/.test((document.activeElement as HTMLElement)?.tagName || "")) return;
      if (e.key === "Escape" && s.pinned) { s.setPinned(false); return; }
      if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && s.pinned) {
        e.preventDefault();
        const st = e.shiftKey ? 10 : 1;
        s.setCursor(Math.max(0, Math.min(log.t.length - 1, cursor + (e.key === "ArrowRight" ? st : -st))), true);
      }
      // Ctrl+PageUp/PageDown switches views
      if (e.ctrlKey && (e.key === "PageDown" || e.key === "PageUp")) {
        e.preventDefault();
        const i = views.findIndex((v) => v.id === page.id);
        const j = (i + (e.key === "PageDown" ? 1 : -1) + views.length) % views.length;
        s.setViewId(views[j].id);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  if (!log)
    return (
      <div className="body"><div className="start"><div style={{ maxWidth: 520, textAlign: "center", display: "flex", flexDirection: "column", gap: 12, alignItems: "center" }}>
        <Icon.chart />
        <h1 style={{ fontSize: 22 }}>No log yet</h1>
        <p className="lead" style={{ margin: 0 }}>Open a RomRaider CSV, or record one in Live. The log is then shown on top of the map, so you see exactly which cells the ECU used.</p>
        <div style={{ display: "flex", gap: 8 }}><button className="btn primary" onClick={actions.openLog}>Open log… <span className="kbd" style={{ color: "inherit" }}>Ctrl L</span></button><button className="btn" onClick={() => s.setWorkspace("live")}>Go to Live</button></div>
      </div></div></div>
    );
  return (
    <div className="body">
      <div className="aview">
        <ViewTabs log={log} />
        <div className="vhelp"><span className="ki" aria-hidden>{KIND[page.kind].icon}</span><b>{page.name}</b><span>{viewHelp(page)}</span></div>
        <Timeline log={log} />
        <CutNote log={log} />
        <div className="arow">
          {page.kind === "map" && <MapPage log={log} />}
          {page.kind === "chart" && <ChartPage key={page.id} view={page} log={log} />}
          {page.kind === "scatter" && <ScatterPage key={page.id} view={page} log={log} />}
          {page.kind === "table" && <TablePage key={page.id} view={page} log={log} />}
          {page.kind === "fuel" && <FuelPage key={page.id} view={page} log={log} />}
          {page.kind === "timing" && <TimingPage key={page.id} view={page} log={log} />}
          {page.kind === "maf" && <MafPage key={page.id} view={page} log={log} />}
          {page.kind === "compare" && <ComparePage key={page.id} view={page} log={log} />}
          {s.pullPanel && <PullsPanel log={log} />}
          {s.filterPanel && <FilterPanel log={log} />}
        </div>
      </div>
    </div>
  );
}
