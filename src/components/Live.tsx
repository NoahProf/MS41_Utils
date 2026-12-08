import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store.ts";
import { beep, evalAlarms, type Alarm } from "../lib/alarms.ts";
import { colByName, findCol, knockEvents, prettyName, type Log } from "../lib/log.ts";
import { fmtNum, readTable } from "../lib/romdef.ts";
import { axisPos, computeOverlay } from "../draw/overlay.ts";
import { MapGrid } from "./MapGrid.tsx";
import { ChannelsMenu, LaneChart, UnloggedList } from "./Analyze.tsx";
import { columnName } from "../lib/loggerdef.ts";
import { fmtClock, useTick } from "./Shell.tsx";
import { useAxes } from "./Tune.tsx";
import { useSize } from "./hooks.ts";
import { Icon, Menu, Shape } from "./ui.tsx";

const last = (log: Log | null, ci: number) => (log && ci >= 0 && log.t.length ? log.cols[ci].data[log.t.length - 1] : NaN);
function maxRecent(log: Log | null, ci: number, seconds: number) {
  if (!log || ci < 0 || !log.t.length) return NaN;
  const tEnd = log.t[log.t.length - 1];
  let m = -Infinity;
  for (let i = log.t.length - 1; i >= 0 && log.t[i] >= tEnd - seconds; i--) { const v = log.cols[ci].data[i]; if (isFinite(v) && v > m) m = v; }
  return isFinite(m) ? m : NaN;
}
function minRecent(log: Log | null, ci: number, seconds: number) {
  if (!log || ci < 0 || !log.t.length) return NaN;
  const tEnd = log.t[log.t.length - 1];
  let m = Infinity;
  for (let i = log.t.length - 1; i >= 0 && log.t[i] >= tEnd - seconds; i--) { const v = log.cols[ci].data[i]; if (isFinite(v) && v < m) m = v; }
  return isFinite(m) ? m : NaN;
}

const STEPS = ["Cable found", "Bytes echo back", "ECU answers", "Logging"];
const FAIL_TITLE: Record<number, string> = { 1: "Can't open the cable", 2: "No bytes from the cable", 3: "No answer from the ECU", 4: "Connection lost" };

function StatusBlock() {
  const s = useStore();
  const { live, liveCfg } = s;
  const [details, setDetails] = useState(false);
  const nParams = liveCfg.params.length;
  const ports = `${liveCfg.ecuPort ? `ECU on ${liveCfg.ecuPort}` : "no ECU port"} · ${liveCfg.wbPort ? `wideband on ${liveCfg.wbPort}` : "no wideband"}`;
  const paramsBtn = <>
    <button className="btn" onClick={() => s.setModal("params")} disabled={!s.ldef}>Parameters <b className="mono">{nParams} / 49</b></button>
    <button className="btn" onClick={() => s.setModal("paramcheck")} disabled={!s.ldef} title="Poll every ECU parameter and see which ones deliver values">Check values</button>
  </>;
  if (!live.running)
    return (
      <section className="status-block" aria-label="Connection">
        <Shape kind="off" />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="big">Not connected</div>
          <div className="det">{ports}{!s.ldef ? " · load the logger definition first" : ""}</div>
        </div>
        <button className="btn" onClick={() => s.setModal("ports")}>Change port</button>
        {paramsBtn}
        <button className="btn lg" onClick={() => s.connect({ demo: true })} disabled={!s.ldef} title={s.ldef ? "Simulated MS41 + AEM wideband: a 75 s drive with three pulls, knock and MAF saturation. Nothing is sent to a car." : "Load the logger definition first"}>▶ Demo (no car)</button>
        <button className="btn primary lg" onClick={() => s.connect()} disabled={!liveCfg.ecuPort && !liveCfg.wbPort}>Connect</button>
      </section>
    );
  if (live.conn === "error") {
    const fail = live.stepFail ?? 1;
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1, minWidth: 0 }}>
        <section className="status-block err" role="alert" aria-label="Connection">
          {Icon.alert(34)}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="big" style={{ fontSize: 26 }}>{FAIL_TITLE[fail] || "Connection problem"}</div>
            <div className="det" style={{ fontSize: 15, color: "var(--fg)" }}>{live.hint}</div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn primary lg" onClick={() => s.retry()}>Retry now <span className="kbd" style={{ color: "inherit" }}>R</span></button>
              <button className="btn lg" onClick={() => s.setModal("ports")}>Change port</button>
              <button className="btn lg quiet" onClick={() => s.disconnect()}>Stop</button>
            </div>
            <span className="hint">Retrying automatically · attempt {Math.max(1, live.attempts)}</span>
          </div>
        </section>
        <div style={{ display: "flex", gap: 10 }}>
          <ol className="steps" aria-label="Connection check">
            {STEPS.map((st, i) => {
              const n = i + 1;
              const state = n < fail ? "ok" : n === fail ? "bad" : "pending";
              return (
                <li key={st}>
                  {i > 0 && <span aria-hidden="true" style={{ color: "var(--line-strong)", marginRight: 6 }}>—</span>}
                  <span className={state}>{state === "ok" ? "✓" : state === "bad" ? "✕" : "○"}</span>
                  <span className={state === "bad" ? "bad" : state === "pending" ? "pending" : ""}>{st}</span>
                  {n === 1 && state === "ok" && <span className="muted" style={{ fontSize: 13 }}>{live.ecuPort}</span>}
                </li>
              );
            })}
            <li style={{ flex: 1 }} />
            <li><button className="link" onClick={() => setDetails(!details)}>{details ? "Hide details" : "Show details"}</button></li>
          </ol>
          {live.hasWb && <WbCard />}
        </div>
        {details && <div className="rawlog">{live.msgs.slice(-12).map((m) => `${new Date(m.at).toLocaleTimeString()}  ${m.msg}`).join("\n")}</div>}
      </div>
    );
  }
  const connecting = live.conn === "connecting";
  return (
    <section className={"status-block" + (connecting ? "" : " ok")} aria-label="Connection">
      <Shape kind={connecting ? "connecting" : live.recording ? "recording" : "connected"} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="big">{connecting ? "Connecting…" : "Connected"}</div>
        <div className="det">
          {live.ecuPort ? <>ECU <strong>{live.ident.split(" ")[0] || "…"}</strong> on {live.ecuPort}</> : <>Wideband only</>}
          {live.rate > 0 && <> · <strong className="mono">{live.rate.toFixed(1)}</strong> samples/s</>}
          {live.hasWb && <> · Wideband on {liveCfg.wbPort} {live.wbState === "ok" ? "✓" : live.wbState === "error" ? "✕ no data" : "…"}</>}
        </div>
      </div>
      {paramsBtn}
      <button className="btn" onClick={() => s.setModal("ports")}>Change port</button>
      <button className="btn quiet" onClick={() => s.disconnect()}>Disconnect</button>
    </section>
  );
}

function WbCard() {
  const { live, liveCfg } = useStore();
  const ok = live.wbState === "ok";
  return (
    <div style={{ width: 340, flex: "none", height: 48, padding: "0 14px", display: "flex", alignItems: "center", gap: 10, border: `1px solid var(${ok ? "--ok-line" : "--danger-line"})`, borderRadius: 10, background: `var(${ok ? "--ok-bg" : "--danger-bg"})`, fontSize: 14 }}>
      <Shape kind={ok ? "connected" : "error"} />
      <span><strong>{ok ? "Wideband OK" : "Wideband: no data"}</strong> <span className="muted" style={{ fontSize: 13 }}>AEM on {liveCfg.wbPort}</span></span>
    </div>
  );
}

function RecordBlock() {
  const s = useStore();
  const { live } = s;
  useTick(live.recording, 100);
  const rec = live.recIdx != null ? s.logs[live.recIdx] : null;
  const secs = live.recording ? (performance.now() - live.recStart) / 1000 : 0;
  const noEcu = live.running && live.conn === "error";
  const ar = s.settings.autoRec;
  return (
    <section className="rec-block" aria-label="Recording">
      <div style={{ minWidth: 0 }}>
        <div className="timer">{fmtClock(secs)}<span style={{ fontSize: 20, opacity: 0.6 }}>.{Math.floor((secs % 1) * 10)}</span></div>
        <div className="sub">{live.recording && rec ? <>{live.autoRec && <b style={{ color: "var(--accent)" }}>AUTO · </b>}<span className="mono">{rec.t.length.toLocaleString("en-US")}</span> samples · <span className="mono">{live.rate.toFixed(1)}</span> /s</> : live.pendingRecord ? "starts when data arrives…" : noEcu ? "Needs an ECU answer to log engine data" : ar.on ? `auto-record armed · starts at TPS ≥ ${ar.above} %` : "not recording"}</div>
        <label className="check" style={{ marginTop: 6, fontSize: 12.5 }} title={`Starts at TPS ≥ ${ar.above} % with ${ar.preSec} s before it, stops ${ar.postSec} s after. Change in Settings.`}>
          <input type="checkbox" checked={ar.on} onChange={(e) => s.setSettings({ autoRec: { ...ar, on: e.target.checked } })} />Auto-record on throttle
        </label>
        {live.recording && <button className="link" style={{ marginTop: 6 }} onClick={() => s.markLog()}>Set marker <span className="kbd">M</span></button>}
        {noEcu && live.hasWb && <button className="link" style={{ marginTop: 6 }} onClick={() => s.connect({ wbOnly: true, record: true })}>Record wideband only</button>}
      </div>
      <button className={"recbtn" + (live.recording || live.pendingRecord ? " stop" : "")} disabled={noEcu} onClick={() => s.toggleRecording()}>
        <span className="dot" aria-hidden="true" />{live.recording || live.pendingRecord ? "Stop" : "Start"} recording<span className="kbd" style={{ color: "inherit", opacity: 0.7 }}>Space</span>
      </button>
    </section>
  );
}

function AlarmBar({ alarms, log }: { alarms: Alarm[]; log: Log | null }) {
  const s = useStore();
  if (!alarms.length || performance.now() < s.live.hideAlarmUntil) return null;
  const a = alarms[0];
  const rec = s.live.recIdx != null && s.live.recording ? s.logs[s.live.recIdx] : null;
  const events = a.kind === "KNOCK" ? knockEvents(rec || log!) : 0;
  return (
    <div className="alarmbar" role="alert">
      {Icon.alert(20)}
      <span className="word">{a.kind}</span>
      <span><strong>{a.text}</strong>, now{events ? ` · ${events} event${events > 1 ? "s" : ""} in this ${rec ? "recording" : "session"}` : ""}{alarms.length > 1 ? ` · also ${alarms.slice(1).map((x) => x.kind.toLowerCase()).join(", ")}` : ""}</span>
      <span className="spacer" />
      <button className="btn sm" onClick={() => s.markLog(a.kind)} disabled={!s.live.recording}>Mark in log</button>
      <button className="btn sm quiet" onClick={() => s.setLive({ hideAlarmUntil: performance.now() + 30000 })}>Hide 30 s</button>
    </div>
  );
}

// ------------------------------------------------------------------ value tiles
export const BUILTIN_TILES = ["rpm", "load", "boost", "ign", "knock", "afr", "afrT", "maf", "ect", "iat"];
const TILE_LABEL: Record<string, string> = { rpm: "RPM", load: "Load", boost: "Boost", ign: "Ignition", knock: "Knock", afr: "AFR", afrT: "AFR target", maf: "MAF", ect: "Coolant", iat: "Intake air" };
export const tileLabel = (k: string) => TILE_LABEL[k] ?? prettyName(k.replace(/^ch:/, "")).name;

function Tiles({ log, alarms, keys = BUILTIN_TILES, className = "" }: { log: Log | null; alarms: Alarm[]; keys?: string[]; className?: string }) {
  const { settings, live } = useStore();
  const has = (c: Alarm["channel"]) => alarms.some((a) => a.channel === c);
  const idle = !log || !log.t.length;
  const fc = (k: Parameters<typeof findCol>[1]) => (log ? findCol(log, k) : -1);
  const rpmC = fc("rpm"), loadC = fc("load"), ignC = fc("ign"), knC = fc("knock"), wbC = fc("wb"), tgC = fc("afrT"), vmC = fc("vmaf"), ectC = fc("ect"), iatC = fc("iat");
  const mapC = log ? colByName(log, log.cols.find((c) => /\.MAP\b/i.test(c.name))?.name) : -1;
  const v = (ci: number) => last(log, ci);
  const tile = (key: string, label: string, val: number, dec: number, unit: string, sub: string, alarm = false, bar?: { frac: number; mark: number }) => {
    const ok = isFinite(val);
    return (
      <div key={key} className={"tile" + (alarm ? " alarm" : "") + (!ok ? " idle" : "")}>
        <div className="tl">{alarm && Icon.alert(15)}<span>{label}</span>{alarm && <span style={{ marginLeft: "auto", fontSize: 11.5, fontWeight: 800, letterSpacing: ".05em" }}>{alarms.find((a) => a.channel === key)?.kind}</span>}</div>
        <div style={{ minWidth: 0, overflow: "hidden", whiteSpace: "nowrap" }}><span className="tv">{ok ? (Math.abs(val) >= 1000 && dec === 0 ? Math.round(val).toLocaleString("en-US") : val.toFixed(dec)) : "—"}</span>{ok && unit && <span className="tu">{unit}</span>}</div>
        {bar && <div className="bar"><i style={{ width: `${Math.max(0, Math.min(1, bar.frac)) * 100}%`, background: alarm ? "var(--danger)" : undefined }} /><b style={{ left: `${bar.mark * 100}%` }} /></div>}
        <span className="ts">{idle ? (live.running ? "waiting for data" : "not connected") : sub}</span>
      </div>
    );
  };
  const boost = mapC >= 0 ? (v(mapC) - 101.3) / 100 : NaN;
  const vmaf = v(vmC);
  const builtin: Record<string, () => JSX.Element> = {
    rpm: () => tile("rpm", "RPM", v(rpmC), 0, "", isFinite(maxRecent(log, rpmC, 20)) ? `max ${Math.round(maxRecent(log, rpmC, 20)).toLocaleString("en-US")} · last 20 s` : ""),
    load: () => tile("load", "Load", v(loadC), 0, "mg", loadC >= 0 && log ? log.cols[loadC].name.replace(/ \(.*$/, "") : ""),
    boost: () => tile("boost", "Boost", boost, 2, "bar", mapC >= 0 ? "from MAP" : "add .MAP to parameters"),
    ign: () => tile("ign", "Ignition", v(ignC), 1, "°", "BTDC"),
    knock: () => tile("knock", "Knock", v(knC), 2, "°", isFinite(minRecent(log, knC, 20)) ? `worst ${minRecent(log, knC, 20).toFixed(2)}° · last 20 s` : "", has("knock")),
    afr: () => tile("afr", "AFR", v(wbC) > 25 ? NaN : v(wbC), 1, "", wbC < 0 ? "no wideband" : v(wbC) > 25 ? "free air / fuel cut" : isFinite(v(tgC)) ? `target ${v(tgC).toFixed(1)}` : "wideband", has("afr") || has("wb")),
    afrT: () => tile("afrT", "AFR target", v(tgC), 1, "", "ECU target"),
    ect: () => tile("ect", "Coolant", v(ectC), 0, "°C", ectC < 0 ? "not logged" : isFinite(v(ectC)) ? (v(ectC) > settings.alarms.ectMax ? "too hot" : `alarm above ${settings.alarms.ectMax} °C`) : "", has("ect"), { frac: isFinite(v(ectC)) ? v(ectC) / 130 : 0, mark: settings.alarms.ectMax / 130 }),
    iat: () => tile("iat", "Intake air", v(iatC), 0, "°C", iatC < 0 ? "not logged" : isFinite(maxRecent(log, iatC, 20)) ? `max ${Math.round(maxRecent(log, iatC, 20))} °C · last 20 s` : ""),
    maf: () => tile("maf", "MAF", vmaf, 2, "V", isFinite(vmaf) ? (vmaf >= settings.alarms.mafVolts ? "saturated" : `${(settings.alarms.mafVolts - vmaf).toFixed(2)} V headroom`) : "", has("maf"), { frac: isFinite(vmaf) ? vmaf / 5 : 0, mark: settings.alarms.mafVolts / 5 }),
  };
  const generic = (key: string) => {
    const name = key.slice(3);
    const ci = colByName(log, name);
    const pn = prettyName(name);
    const val = v(ci);
    const dec = ci >= 0 && log ? Math.min(3, log.cols[ci].decimals ?? 1) : 1;
    const lo = minRecent(log, ci, 20), hi = maxRecent(log, ci, 20);
    return tile(key, pn.name, val, dec, pn.unit, ci < 0 ? (idle ? "" : "not logged") : isFinite(lo) ? `${lo.toFixed(dec)} … ${hi.toFixed(dec)} · last 20 s` : "");
  };
  return (
    <div className={"tiles " + className}>
      {keys.map((k) => (builtin[k] ? builtin[k]() : k.startsWith("ch:") ? generic(k) : null))}
    </div>
  );
}

// ------------------------------------------------------------------ live map
export type MapMode = "values" | "hits" | "knock" | "afr" | "afrErr";
const MAP_MODES: [MapMode, string, string][] = [
  ["values", "Values", "Table values, coloured by size"],
  ["hits", "Samples", "How many samples landed in each cell: green = enough for tuning"],
  ["knock", "Knock", "Worst knock retard per cell"],
  ["afr", "AFR", "Mean wideband AFR per cell"],
  ["afrErr", "AFR err", "Mean AFR error % (wideband vs ECU target) per cell"],
];
const TRAIL_S = 4;

/** Fuel and ignition base maps (the useful ones while driving); all 3D tables if none match. */
function liveTables(s: ReturnType<typeof useStore.getState>) {
  if (!s.resolved) return [];
  const d3 = s.tableNames.filter((n) => s.resolved!.tables.get(n)?.attrs.type === "3D");
  const fuel = d3.filter((n) => /fuel|inject/i.test(n) && /base/i.test(n));
  const ign = d3.filter((n) => /ignition|timing/i.test(n) && /base/i.test(n));
  const pick = [...fuel, ...ign];
  return pick.length ? pick : d3;
}

function LiveMap({ log, big }: { log: Log | null; big: boolean }) {
  const s = useStore();
  const { live, liveCfg } = s;
  const tables = useMemo(() => liveTables(s), [s.resolved, s.tableNames]);
  const name = liveCfg.mapTable && tables.includes(liveCfg.mapTable) ? liveCfg.mapTable : tables.find((n) => /ignition|timing/i.test(n)) || tables[0] || "";
  const mode: MapMode = liveCfg.mapMode ?? (big ? "values" : "knock");
  const target = liveCfg.hitTarget ?? 10;
  const m = useMemo(() => (s.resolved && s.bin && name ? readTable(s.resolved.tables.get(name)!, s.bin, s.colMajor) : null), [s.resolved, s.bin, name, s.colMajor]);
  const ax = useAxes(m, log);
  const [ref, size0, el] = useSize<HTMLDivElement>();
  const size = el.current ? { w: el.current.clientWidth, h: el.current.clientHeight } : size0;
  const rec = live.recIdx != null ? s.logs[live.recIdx] : null;
  const src = live.recording && rec ? rec : log;
  const n = log?.t.length ?? 0;
  const cur = m && log && n ? axisPos(m, log, n - 1, ax) : null;
  const wbName = log && findCol(log, "wb") >= 0 ? log.cols[findCol(log, "wb")].name : "";
  const stat = useMemo(() => {
    if (!m || !src || m.kind !== "3D" || mode === "values") return null;
    const ov = mode === "afr" ? { mode: "mean" as const, ch: wbName, filters: [], visOnly: false }
      : { mode: (mode === "afrErr" ? "afr" : mode) as "hits" | "knock" | "afr", ch: "", filters: [], visOnly: false };
    const o = computeOverlay(m, src, ov, null, ax);
    return mode === "hits" ? { ...o, hitTarget: target } : o;
  }, [mode, m, src, ax, wbName, target, s.logRev]);
  // the last few seconds of operating points = the trail behind the cursor
  const trail = useMemo(() => {
    if (!m || !log || !n) return [] as [number, number][];
    const tEnd = log.t[n - 1];
    const pts: [number, number][] = [];
    for (let i = n - 1; i >= 0 && log.t[i] >= tEnd - TRAIL_S; i--) { const p = axisPos(m, log, i, ax); if (p) pts.push(p); }
    return pts.reverse();
  }, [m, log, n, ax, s.logRev]);
  const overlay = stat ? { ...stat, pts: trail } : { pts: trail, stat: null, cnt: null, kind: "none" as const, chName: "", used: trail.length, total: trail.length };
  const cx = cur ? Math.round(cur[0]) : 0, cy = cur ? Math.round(cur[1]) : 0;
  const k = m ? cy * m.sx + cx : 0;
  let cov = "";
  if (mode === "hits" && stat?.cnt) {
    let hit = 0, done = 0;
    for (const c of stat.cnt) { if (c) hit++; if (c >= target) done++; }
    cov = `${done} / ${stat.cnt.length} cells ≥ ${target} · ${hit} touched`;
  }
  const srcNote = live.recording && rec ? "this recording" : "live buffer (last ~5 min)";
  const set = (p: Parameters<typeof s.setLiveCfg>[0]) => s.setLiveCfg(p);
  let readout: React.ReactNode = null;
  if (m && cur) {
    const lbl = `${m.y?.labels[cy] ?? ""} × ${m.x?.labels[cx] ?? ""}`;
    const extra = stat?.cnt ? (mode === "hits" ? `${stat.cnt[k]} samples` : stat.stat && isFinite(stat.stat[k]) ? `${mode === "knock" ? "worst " : "mean "}${fmtNum(stat.stat[k], 2)}${mode === "afrErr" ? " %" : mode === "knock" ? "°" : ""}` : "") : "";
    readout = <span className="drive-cell"><span className="muted">{lbl}</span> <b className="mono">{fmtNum(m.values[k], m.decimals)}</b> <span className="muted">{m.units}{extra ? ` · ${extra}` : ""}</span></span>;
  }
  return (
    <section className={big ? "drive-map" : "live-map"} style={big ? undefined : { width: MAP_W[liveCfg.mapW ?? "m"], flex: "none" }} aria-label="Map position">
      <div className="sh">
        <select value={name} onChange={(e) => set({ mapTable: e.target.value })} aria-label="Table" style={{ maxWidth: big ? 300 : 200, minWidth: 0 }}>
          {tables.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <div className="seg" role="group" aria-label="Cell colours">
          {MAP_MODES.map(([id, lbl, tip]) => <button key={id} className={mode === id ? "on" : ""} title={tip} onClick={() => set({ mapMode: id })}>{lbl}</button>)}
        </div>
        <span className="spacer" />
        {big && readout}
      </div>
      {(mode !== "values" || !big) && (
        <div className="map-note">
          {mode === "hits" ? <>{cov} · {srcNote}{!live.recording && <> · <b>record</b> to count the whole drive</>}</>
            : mode === "afr" && !wbName ? "No wideband in this log" : mode === "values" ? (readout ?? "Waiting for data") : srcNote}
        </div>
      )}
      <div ref={ref} style={{ flex: 1, minHeight: 0, padding: 8, overflow: "hidden" }}>
        {m && m.kind === "3D" ? <MapGrid m={m} orig={null} changed={new Set()} jumps={new Set()} overlay={overlay} cursor={cur} fit={{ w: Math.max(200, size.w - 16), h: Math.max(140, size.h - 16) }} />
          : <div className="empty">{s.bin ? "No 3D table in this definition." : "Open a BIN to see where you are on the map."}</div>}
      </div>
    </section>
  );
}
const MAP_W = { s: 340, m: 480, l: 680 } as const;

// ------------------------------------------------------------------ drive view
/** Tile picker; `row` = the tile row of the normal Live view (own list), otherwise the drive view (+ layout options). */
function CustomizeMenu({ log, row = false }: { log: Log | null; row?: boolean }) {
  const s = useStore();
  const key = row ? "rowTiles" : "driveTiles";
  const tiles = s.liveCfg[key] ?? BUILTIN_TILES;
  const setTiles = (t: string[]) => s.setLiveCfg({ [key]: t });
  const toggle = (k: string) => setTiles(tiles.includes(k) ? tiles.filter((x) => x !== k) : [...tiles, k]);
  const move = (k: string, d: -1 | 1) => {
    const i = tiles.indexOf(k), j = i + d;
    if (i < 0 || j < 0 || j >= tiles.length) return;
    const t = [...tiles]; [t[i], t[j]] = [t[j], t[i]];
    setTiles(t);
  };
  const chans = log ? log.cols.map((c) => "ch:" + c.name) : [];
  const size = s.liveCfg.tileSize ?? "m";
  return (
    <Menu align="right" button={(_o, t) => <button className={row ? "btn sm" : "btn"} onClick={t}>{row ? `Tiles · ${tiles.length}` : "Customize"} ▾</button>}>
      {() => (
        <div style={{ width: 340 }}>
          {!row && <>
          <div className="mh">Tile size</div>
          <div style={{ padding: "2px 10px 8px" }}>
            <div className="seg">{(["s", "m", "l"] as const).map((z) => <button key={z} className={size === z ? "on" : ""} onClick={() => s.setLiveCfg({ tileSize: z })}>{{ s: "Small", m: "Medium", l: "Large" }[z]}</button>)}</div>
          </div>
          <label className="mi" style={{ cursor: "pointer" }}>
            <input type="checkbox" checked={!!s.liveCfg.driveChart} onChange={(e) => s.setLiveCfg({ driveChart: e.target.checked })} style={{ accentColor: "var(--accent)" }} />
            <span>Show chart under the map</span>
          </label>
          <div className="mh">Tiles position</div>
          <div style={{ padding: "2px 10px 8px" }}>
            <div className="seg">{(["auto", "right", "bottom"] as const).map((z) => <button key={z} className={(s.liveCfg.tilesPos ?? "auto") === z ? "on" : ""} onClick={() => s.setLiveCfg({ tilesPos: z })}>{{ auto: "Auto", right: "Right", bottom: "Below map" }[z]}</button>)}</div>
          </div>
          <div className="mh">Samples: a cell is done at</div>
          <div style={{ padding: "2px 10px 8px", width: 160 }}>
            <div className="unitbox"><input type="number" min={1} max={500} value={s.liveCfg.hitTarget ?? 10} onChange={(e) => s.setLiveCfg({ hitTarget: Math.max(1, +e.target.value || 10) })} /><span>samples</span></div>
          </div>
          <hr />
          </>}
          <div className="mh">Shown tiles (in order)</div>
          {tiles.map((k) => (
            <div key={k} className="mi" style={{ cursor: "default" }}>
              <input type="checkbox" checked onChange={() => toggle(k)} style={{ accentColor: "var(--accent)" }} />
              <span style={{ flex: 1 }}>{tileLabel(k)}</span>
              <button className="btn sm icon" aria-label="Move up" onClick={() => move(k, -1)}>↑</button>
              <button className="btn sm icon" aria-label="Move down" onClick={() => move(k, 1)}>↓</button>
            </div>
          ))}
          <hr />
          <div className="mh">Add</div>
          {[...BUILTIN_TILES, ...chans].filter((k) => !tiles.includes(k)).map((k) => (
            <label key={k} className="mi" style={{ cursor: "pointer" }} title={k.replace(/^ch:/, "")}>
              <input type="checkbox" checked={false} onChange={() => toggle(k)} style={{ accentColor: "var(--accent)" }} />
              <span>{tileLabel(k)} {k.startsWith("ch:") && <span className="muted">{prettyName(k.slice(3)).unit}</span>}</span>
            </label>
          ))}
          <UnloggedList onPick={(p) => { const st = useStore.getState(); setTiles([...tiles, "ch:" + columnName(p)]); st.applyLiveParams([...st.liveCfg.params, p.id]); }} />
          <hr />
          <button className="mi" onClick={() => s.setLiveCfg(row ? { rowTiles: undefined } : { driveTiles: undefined, tileSize: "m", tilesW: undefined, tilesH: undefined, tilesPos: undefined })}>Reset tiles</button>
        </div>
      )}
    </Menu>
  );
}

/** Passenger layout: big map with "you are here", big value tiles, minimal chrome. */
function DriveView({ log, alarms, onExit }: { log: Log | null; alarms: Alarm[]; onExit: () => void }) {
  const s = useStore();
  const { live, liveCfg } = s;
  useTick(live.recording, 1000);
  const [mainRef, mainSize, mainEl] = useSize<HTMLDivElement>();
  const leftRef = useRef<HTMLDivElement>(null);
  const [dragW, setDragW] = useState<number | null>(null);
  const [dragH, setDragH] = useState<number | null>(null);
  const [dragTH, setDragTH] = useState<number | null>(null);
  const tilesW = dragW ?? liveCfg.tilesW ?? 380;
  const tilesH = dragTH ?? liveCfg.tilesH ?? 200;
  // tiles right of the map, or below it (auto: below on narrow windows)
  const pos = liveCfg.tilesPos ?? "auto";
  const below = pos === "bottom" || (pos === "auto" && mainSize.w > 0 && mainSize.w < 760);
  const chartH = dragH ?? liveCfg.driveChartH ?? 220;
  const showChart = !!liveCfg.driveChart;
  /** drag a splitter; `calc` turns the mouse position into the new size */
  const drag = (e: React.MouseEvent, calc: (ev: MouseEvent) => number, live: (n: number) => void, save: (n: number) => void) => {
    e.preventDefault();
    let n = NaN;
    const mv = (ev: MouseEvent) => { n = Math.round(calc(ev)); live(n); };
    const up = () => { window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); if (isFinite(n)) save(n); live(NaN); };
    window.addEventListener("mousemove", mv);
    window.addEventListener("mouseup", up);
  };
  const startDragW = (e: React.MouseEvent) => {
    const box = mainEl.current!.getBoundingClientRect();
    drag(e, (ev) => Math.max(140, Math.min(box.width - 220, box.right - ev.clientX)), (n) => setDragW(isFinite(n) ? n : null), (n) => s.setLiveCfg({ tilesW: n }));
  };
  const startDragTH = (e: React.MouseEvent) => {
    const box = mainEl.current!.getBoundingClientRect();
    drag(e, (ev) => Math.max(90, Math.min(box.height - 160, box.bottom - ev.clientY)), (n) => setDragTH(isFinite(n) ? n : null), (n) => s.setLiveCfg({ tilesH: n }));
  };
  const startDragH = (e: React.MouseEvent) => {
    const box = leftRef.current!.getBoundingClientRect();
    drag(e, (ev) => Math.max(110, Math.min(box.height - 160, box.bottom - ev.clientY)), (n) => setDragH(isFinite(n) ? n : null), (n) => s.setLiveCfg({ driveChartH: n }));
  };
  const err = live.running && live.conn === "error";
  const state = !live.running ? "Not connected" : err ? "Connection problem" : live.conn === "connecting" ? "Connecting…" : "Connected";
  return (
    <div className={"drive" + (s.fullscreen ? " fs" : "")}>
      {s.fullscreen && <FsPill log={log} />}
      {!s.fullscreen && <div className={"drive-strip" + (err ? " err" : live.running && live.conn === "connected" ? " ok" : "")}>
        <Shape kind={!live.running ? "off" : err ? "error" : live.conn === "connecting" ? "connecting" : live.recording ? "recording" : "connected"} />
        <strong style={{ fontSize: 17, flex: "none" }}>{state}</strong>
        <span className="muted" style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {err ? live.hint : <>{live.rate > 0 && <><b className="mono">{live.rate.toFixed(1)}</b>/s</>}{live.glitches > 0 && <> · {live.glitches} glitches</>}{live.hasWb && <> · WB {live.wbState === "ok" ? "✓" : "✕"}</>}</>}
        </span>
        <span className="spacer" />
        {!live.running && <button className="btn primary" onClick={() => s.connect()} disabled={!liveCfg.ecuPort && !liveCfg.wbPort}>Connect</button>}
        {err && <button className="btn primary" onClick={() => s.retry()}>Retry</button>}
        {live.running && (
          <button className={"btn rec" + (live.recording || live.pendingRecord ? " on" : "")} disabled={err} onClick={() => s.toggleRecording()}>
            <span className="dot" aria-hidden="true" />{live.recording ? fmtClock((performance.now() - live.recStart) / 1000) : live.pendingRecord ? "Waiting…" : "Record"}
          </button>
        )}
        {live.recording && <button className="btn" onClick={() => s.markLog()}>Marker</button>}
        <CustomizeMenu log={log} />
        <button className="btn" onClick={() => s.setFullscreen(true)} title="Fullscreen: only map, chart and tiles (F11 · Esc to leave)">⛶ Fullscreen</button>
        <button className="btn" onClick={() => s.setLiveCfg({ lite: true })} title="Big values only, no map or chart: least CPU, best on battery">Lite</button>
        <button className="btn" onClick={onExit} title="Back to the full Live layout">Exit drive view</button>
      </div>}
      <AlarmBar alarms={alarms} log={log} />
      <div className={"drive-main" + (below ? " col" : "")} ref={mainRef}>
        <div className="drive-left" ref={leftRef}>
          <LiveMap log={log} big />
          {showChart && <>
            <div className="drive-split h" role="separator" aria-orientation="horizontal" aria-label="Resize chart" title="Drag to resize · double-click to reset" onMouseDown={startDragH} onDoubleClick={() => s.setLiveCfg({ driveChartH: undefined })} />
            <section className="drive-chart" style={{ height: chartH }} aria-label="Live chart">
              <div className="sh">
                <strong>Last {liveCfg.windowS} s</strong>
                <span className="muted">{s.live.follow ? "following" : "paused"} · wheel scrolls · Ctrl+wheel zooms</span>
                <span className="spacer" />
                {!s.live.follow && <button className="btn sm" onClick={() => { s.setLive({ follow: true }); s.setView(null); }}>Follow</button>}
                <ChannelsMenu log={log} live />
              </div>
              {log && log.t.length ? <LaneChart log={log} live minLaneH={48} /> : <div className="empty">Waiting for data…</div>}
            </section>
          </>}
        </div>
        {below
          ? <div className="drive-split h" role="separator" aria-orientation="horizontal" aria-label="Resize map and tiles" title="Drag to resize map / tiles · double-click to reset" onMouseDown={startDragTH} onDoubleClick={() => s.setLiveCfg({ tilesH: undefined })} />
          : <div className="drive-split" role="separator" aria-orientation="vertical" aria-label="Resize map and tiles" title="Drag to resize map / tiles · double-click to reset" onMouseDown={startDragW} onDoubleClick={() => s.setLiveCfg({ tilesW: undefined })} />}
        <div className="drive-tiles" style={below ? { height: tilesH } : { width: tilesW }}>
          <Tiles log={log} alarms={alarms} keys={liveCfg.driveTiles ?? BUILTIN_TILES} className={"big sz-" + (liveCfg.tileSize ?? "m")} />
        </div>
      </div>
    </div>
  );
}

/** Light mode: status strip + big value tiles only, screen updated 4×/s. Lowest CPU (battery). */
function LiteView({ log, alarms, onExit }: { log: Log | null; alarms: Alarm[]; onExit: () => void }) {
  const s = useStore();
  const { live, liveCfg } = s;
  useTick(live.recording, 1000);
  const err = live.running && live.conn === "error";
  const state = !live.running ? "Not connected" : err ? "Connection problem" : live.conn === "connecting" ? "Connecting…" : "Connected";
  return (
    <div className="drive lite">
      <div className={"drive-strip" + (err ? " err" : live.running && live.conn === "connected" ? " ok" : "")}>
        <Shape kind={!live.running ? "off" : err ? "error" : live.conn === "connecting" ? "connecting" : live.recording ? "recording" : "connected"} />
        <strong style={{ fontSize: 17, flex: "none" }}>{state}</strong>
        <span className="muted" style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {err ? live.hint : <>{live.rate > 0 && <><b className="mono">{live.rate.toFixed(1)}</b>/s</>}{live.hasWb && <> · WB {live.wbState === "ok" ? "✓" : "✕"}</>} · Lite</>}
        </span>
        <span className="spacer" />
        {!live.running && <button className="btn" onClick={() => s.connect({ demo: true })} disabled={!s.ldef}>▶ Demo</button>}
        {!live.running && <button className="btn primary" onClick={() => s.connect()} disabled={!liveCfg.ecuPort && !liveCfg.wbPort}>Connect</button>}
        {err && <button className="btn primary" onClick={() => s.retry()}>Retry</button>}
        {live.running && (
          <button className={"btn rec" + (live.recording || live.pendingRecord ? " on" : "")} disabled={err} onClick={() => s.toggleRecording()}>
            <span className="dot" aria-hidden="true" />{live.recording ? fmtClock((performance.now() - live.recStart) / 1000) : live.pendingRecord ? "Waiting…" : "Record"}
          </button>
        )}
        {live.recording && <button className="btn" onClick={() => s.markLog()}>Marker</button>}
        {live.running && <button className="btn quiet" onClick={() => s.disconnect()}>{live.demo ? "Stop demo" : "Disconnect"}</button>}
        <CustomizeMenu log={log} />
        <button className="btn" onClick={onExit} title="Back to the full Live view with chart and map">Exit Lite</button>
      </div>
      <AlarmBar alarms={alarms} log={log} />
      <div className="lite-tiles">
        <Tiles log={log} alarms={alarms} keys={liveCfg.driveTiles ?? BUILTIN_TILES} className={"big sz-" + (liveCfg.tileSize ?? "l")} />
      </div>
    </div>
  );
}

/** Fullscreen: tiny floating status (connection + samples/s) with record and exit. */
function FsPill({ log }: { log: Log | null }) {
  const s = useStore();
  const { live } = s;
  useTick(live.recording, 1000);
  const err = live.running && live.conn === "error";
  const kind = !live.running ? "off" : err ? "error" : live.conn === "connecting" ? "connecting" : live.recording ? "recording" : "connected";
  void log;
  return (
    <div className={"fs-pill" + (err ? " err" : "")} role="status" title={err ? live.hint : !live.running ? "Not connected" : live.conn === "connecting" ? "Connecting…" : "Connected"}>
      <Shape kind={kind} />
      <span className="mono">{err ? "no ECU" : live.running ? `${live.rate.toFixed(1)}/s` : "off"}</span>
      {live.running && !err && (
        <button className={"fs-rec" + (live.recording || live.pendingRecord ? " on" : "")} onClick={() => s.toggleRecording()} title="Start / stop recording (Space)">
          <span className="dot" aria-hidden="true" />{live.recording ? fmtClock((performance.now() - live.recStart) / 1000) : "REC"}
        </button>
      )}
      {err && <button className="fs-rec" onClick={() => s.retry()}>Retry</button>}
      <button className="fs-x" onClick={() => s.setFullscreen(false)} aria-label="Leave fullscreen" title="Leave fullscreen (Esc)">✕</button>
    </div>
  );
}

export function LiveView() {
  const s = useStore();
  const log = s.live.buffer;
  useTick(s.live.running, 500);
  const drive = !!s.liveCfg.drive;
  const setDriveP = (v: boolean) => s.setLiveCfg({ drive: v });
  const alarms = useMemo(() => evalAlarms(log, (log?.t.length ?? 0) - 1, s.settings.alarms, s.live.hasWb), [log, s.logRev, s.settings.alarms, s.live.hasWb]);
  // sound on new alarm
  const prev = useRef("");
  useEffect(() => {
    const k = alarms.map((a) => a.kind).join(",");
    if (k && k !== prev.current && s.settings.alarms.sound && performance.now() >= s.live.hideAlarmUntil) beep();
    prev.current = k;
  }, [alarms, s.settings.alarms.sound, s.live.hideAlarmUntil]);
  // keys: Space record · P pause view · F follow · R retry · M marker
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || s.modal) return;
      if (/INPUT|SELECT|TEXTAREA|BUTTON/.test((document.activeElement as HTMLElement)?.tagName || "") && e.key === " ") return;
      if (/INPUT|SELECT|TEXTAREA/.test((document.activeElement as HTMLElement)?.tagName || "")) return;
      const k = e.key.toLowerCase();
      if (e.key === "F11") { e.preventDefault(); s.setFullscreen(!s.fullscreen); return; }
      if (e.key === "Escape" && s.fullscreen) { s.setFullscreen(false); return; }
      if (e.key === " ") { e.preventDefault(); s.toggleRecording(); }
      else if (k === "p") s.setLive({ follow: false });
      else if (k === "f") { s.setLive({ follow: true }); s.setView(null); }
      else if (k === "r" && s.live.running) s.retry();
      else if (k === "m") s.markLog();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  if (s.liveCfg.lite) return <div className="body"><LiteView log={log} alarms={alarms} onExit={() => s.setLiveCfg({ lite: false })} /></div>;
  if (drive) return <div className="body"><DriveView log={log} alarms={alarms} onExit={() => setDriveP(false)} /></div>;
  const fs = s.fullscreen;
  return (
    <div className="body">
      <div className={"live" + (fs ? " fs" : "")}>
        {fs && <FsPill log={log} />}
        {!fs && <div className="toprow">
          <StatusBlock />
          <RecordBlock />
        </div>}
        {!fs && s.live.running && s.live.demo && (
          <div className="banner mod demo" role="status">
            <b>DEMO</b><span>Simulated ECU and wideband: a 75 s drive (idle, 2nd/3rd/4th-gear pulls with knock, cruise, decel) on repeat. Recordings are named <span className="mono">demo_…</span>.</span>
            <span className="spacer" />
            <button className="btn sm" onClick={() => s.disconnect()}>Stop demo</button>
          </div>
        )}
        <AlarmBar alarms={alarms} log={log} />
        <Tiles log={log} alarms={alarms} keys={s.liveCfg.rowTiles ?? BUILTIN_TILES} className="row" />
        <div className="bottom">
          <section style={{ flex: 1 }} aria-label="Live chart">
            <div className="sh">
              <strong>Last</strong>
              <div className="seg" role="group" aria-label="Time window">
                {[10, 20, 30, 60, 120].map((w) => <button key={w} className={s.liveCfg.windowS === w ? "on" : ""} onClick={() => s.setLiveCfg({ windowS: w })}>{w < 60 ? `${w} s` : `${w / 60} min`}</button>)}
              </div>
              <span className="muted">· {s.live.follow ? "following newest" : "paused"}</span>
              <span className="spacer" />
              <CustomizeMenu log={log} row />
              <ChannelsMenu log={log} live />
              <div className="seg" role="group" aria-label="Map size" title="Size of the map on the right">
                {(["s", "m", "l"] as const).map((z) => <button key={z} className={(s.liveCfg.mapW ?? "m") === z ? "on" : ""} onClick={() => s.setLiveCfg({ mapW: z })}>Map {z.toUpperCase()}</button>)}
              </div>
              {s.live.follow ? <button className="btn sm" onClick={() => s.setLive({ follow: false })}>Pause view <span className="kbd">P</span></button>
                : <button className="btn sm" onClick={() => { s.setLive({ follow: true }); s.setView(null); }}>Follow again <span className="kbd">F</span></button>}
              <button className="btn sm primary" onClick={() => setDriveP(true)} title="Big map + big values for the passenger seat">Drive view</button>
              <button className="btn sm" onClick={() => s.setLiveCfg({ lite: true })} title="Big values only, no chart or map: least CPU, best for running on battery">Lite</button>
              {!fs && <button className="btn sm" onClick={() => s.setFullscreen(true)} title="Fullscreen: only tiles, chart and map (F11 · Esc to leave)">⛶ Fullscreen</button>}
              <button className="btn sm" onClick={() => s.setTheme(s.theme === "daylight" ? "dark" : "daylight")} title="High-contrast theme for bright sunlight">{s.theme === "daylight" ? "Dark theme" : "☀ Daylight"}</button>
            </div>
            {log && log.t.length ? <LaneChart log={log} live /> : (
              <div className="empty" style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8 }}>
                <Icon.chart />
                <span style={{ fontSize: 15 }}>The chart and map overlay start when data arrives.</span>
                <span>No car? Press <b>▶ Demo (no car)</b> above to try this screen with a simulated MS41.</span>
              </div>
            )}
          </section>
          <LiveMap log={log} big={false} />
        </div>
      </div>
    </div>
  );
}

