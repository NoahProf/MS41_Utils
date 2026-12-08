// Parameter check: poll every ECU parameter (in DS2-sized groups) for a few seconds
// and report which ones deliver values, which stay constant and which give nothing.
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store.ts";
import { columnName, type LParam } from "../lib/loggerdef.ts";
import { Modal } from "./ui.tsx";

const GROUP = 49; // DS2: at most 49 addresses per request

type Status = "ok" | "constant" | "zero" | "none" | "rejected";
interface Result { p: LParam; status: Status; n: number; min: number; max: number; last: number; note?: string }

const STATUS: Record<Status, { label: string; cls: string; tip: string }> = {
  ok: { label: "Changing", cls: "ok", tip: "Values come in and move" },
  constant: { label: "Constant", cls: "warn", tip: "Values come in but never changed during the check (can be normal, e.g. no knock = 0)" },
  zero: { label: "Always 0", cls: "warn", tip: "Values come in but are always 0 (often normal at idle; suspicious for sensors)" },
  none: { label: "No values", cls: "bad", tip: "The ECU answered, but this parameter never decoded to a number" },
  rejected: { label: "Rejected", cls: "bad", tip: "The ECU refused the request containing only this parameter" },
};
const ORDER: Status[] = ["rejected", "none", "zero", "constant", "ok"];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fmt = (v: number) => (isFinite(v) ? (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2)) : "—");

export function ParamCheckDialog() {
  const s = useStore();
  const close = () => { if (running) cancel.current = true; s.setModal(null); };
  const [secs, setSecs] = useState(4);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, msg: "" });
  const [results, setResults] = useState<Result[]>([]);
  const [filter, setFilter] = useState<"all" | "problems" | "ok">("problems");
  const [onlyMine, setOnlyMine] = useState(false);
  const cancel = useRef(false);
  const all = useMemo(() => (s.ldef?.byEcu.get(s.liveCfg.ecuId) || []).filter((p) => p.pollable), [s.ldef, s.liveCfg.ecuId]);
  const demo = s.live.running ? s.live.demo : !s.liveCfg.ecuPort;
  const canRun = !!s.ldef && all.length > 0 && (demo || !!s.liveCfg.ecuPort) && !s.live.recording;

  useEffect(() => () => { cancel.current = true; }, []);

  async function run() {
    const st = useStore.getState();
    const wasRunning = st.live.running;
    const list = onlyMine ? all.filter((p) => st.liveCfg.params.includes(p.id)) : all;
    cancel.current = false;
    setRunning(true);
    setResults([]);
    const queue: LParam[][] = [];
    for (let i = 0; i < list.length; i += GROUP) queue.push(list.slice(i, i + GROUP));
    let total = queue.length, done = 0;
    const out: Result[] = [];
    let first = true;
    while (queue.length && !cancel.current) {
      const grp = queue.shift()!;
      setProgress({ done, total, msg: `Group ${done + 1} of ${total} · ${grp.length} parameter${grp.length > 1 ? "s" : ""} · connecting…` });
      await useStore.getState().connect({ params: grp.map((p) => p.id), demo, noWb: true, quiet: true });
      // wait for data, then collect for `secs`
      const t0 = performance.now();
      let tData = 0;
      while (!cancel.current) {
        await sleep(200);
        const l = useStore.getState().live;
        const n = l.buffer?.t.length ?? 0;
        if (n > 0 && !tData) { tData = performance.now(); setProgress({ done, total, msg: `Group ${done + 1} of ${total} · ${grp.length} parameters · reading ${secs} s…` }); }
        if (tData && performance.now() - tData >= secs * 1000) break;
        if (!tData && performance.now() - t0 > 9000) break;
        if (!l.running) break;
      }
      const l = useStore.getState().live;
      const buf = l.buffer;
      await useStore.getState().disconnect();
      if (cancel.current) break;
      done++;
      if (!buf || !buf.t.length) {
        const rejected = /rejected|set-address|Unexpected|Checksum/i.test(l.lastError || "");
        if (first && !rejected) {
          // nothing answers at all: no point in splitting
          setProgress({ done, total, msg: `No answer from the ECU: ${l.hint || l.lastError || "check cable and ignition"}` });
          setRunning(false);
          return;
        }
        if (grp.length > 1) {
          // one bad address can make the ECU refuse the whole request: split and retry
          const h = Math.ceil(grp.length / 2);
          queue.unshift(grp.slice(0, h), grp.slice(h));
          total += 2;
        } else out.push({ p: grp[0], status: "rejected", n: 0, min: NaN, max: NaN, last: NaN, note: l.lastError });
      } else {
        first = false;
        for (const p of grp) {
          const col = buf.cols.find((c) => c.name === columnName(p));
          const d = col?.data ?? [];
          let n = 0, min = Infinity, max = -Infinity, last = NaN;
          for (const v of d) if (isFinite(v)) { n++; if (v < min) min = v; if (v > max) max = v; last = v; }
          const status: Status = !n ? "none" : max === min ? (min === 0 ? "zero" : "constant") : "ok";
          out.push({ p, status, n, min, max, last });
        }
      }
      first = false;
      setResults([...out]);
    }
    setRunning(false);
    setProgress((p) => ({ ...p, done: p.total, msg: cancel.current ? "Stopped" : `Done · ${out.length} parameters checked` }));
    if (wasRunning && !cancel.current) await useStore.getState().connect(); // back to your own parameters
  }

  const counts = useMemo(() => { const c: Record<Status, number> = { ok: 0, constant: 0, zero: 0, none: 0, rejected: 0 }; for (const r of results) c[r.status]++; return c; }, [results]);
  const shown = results
    .filter((r) => (filter === "all" ? true : filter === "ok" ? r.status === "ok" : r.status !== "ok"))
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.p.name.localeCompare(b.p.name));
  const mine = new Set(s.liveCfg.params);
  const deadMine = results.filter((r) => (r.status === "none" || r.status === "rejected") && mine.has(r.p.id));
  const report = () => results.map((r) => `${STATUS[r.status].label}\t${r.p.name}\t${r.p.conv.units}\t${r.n}\t${fmt(r.min)}\t${fmt(r.max)}`).join("\n");

  return (
    <Modal onClose={close} labelledBy="pcTitle" width={900}>
      <div className="mhd"><h2 id="pcTitle" style={{ flex: 1 }}>Check values</h2><button className="btn icon" aria-label="Close" onClick={close}>×</button></div>
      <div className="mbd" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          Polls {onlyMine ? `your ${s.liveCfg.params.length}` : `all ${all.length}`} ECU parameters in groups of {GROUP} and shows which ones deliver values.
          Run it with the <b>engine idling</b> and blip the throttle so moving values show up. <b>Constant</b> or <b>0</b> is not always wrong (no knock = 0).
          {demo ? " Uses the simulated ECU (DEMO)." : ` ECU on ${s.liveCfg.ecuPort}.`}
        </p>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <span className="muted" style={{ fontSize: 13 }}>Per group</span>
          <div className="seg">{[3, 5, 10].map((n) => <button key={n} className={secs === n ? "on" : ""} disabled={running} onClick={() => setSecs(n)}>{n} s</button>)}</div>
          <label className="check" style={{ fontSize: 13 }}><input type="checkbox" checked={onlyMine} disabled={running} onChange={(e) => setOnlyMine(e.target.checked)} />Only my {s.liveCfg.params.length} parameters</label>
          <span className="spacer" style={{ flex: 1 }} />
          {running ? <button className="btn" onClick={() => { cancel.current = true; }}>Stop</button>
            : <button className="btn primary" disabled={!canRun} onClick={run} title={s.live.recording ? "Stop recording first" : undefined}>{results.length ? "Run again" : "Start check"}</button>}
        </div>
        {s.live.recording && <div className="banner mod" role="status" style={{ borderRadius: 8 }}>Stop the recording first; the check reconnects with other parameters.</div>}
        {(running || progress.msg) && (
          <div>
            <div className="meter" style={{ width: "100%" }}><i style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} /></div>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>{progress.msg}</div>
          </div>
        )}
        {results.length > 0 && (
          <>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <div className="seg">
                <button className={filter === "problems" ? "on" : ""} onClick={() => setFilter("problems")}>Problems · {results.length - counts.ok}</button>
                <button className={filter === "ok" ? "on" : ""} onClick={() => setFilter("ok")}>Changing · {counts.ok}</button>
                <button className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>All · {results.length}</button>
              </div>
              <span className="muted" style={{ fontSize: 12.5 }}>{ORDER.filter((k) => counts[k]).map((k) => `${counts[k]} ${STATUS[k].label.toLowerCase()}`).join(" · ")}</span>
            </div>
            <div className="pc-table">
              <table>
                <thead><tr><th>Status</th><th>Parameter</th><th>Unit</th><th className="num">Samples</th><th className="num">Min</th><th className="num">Max</th><th className="num">Last</th></tr></thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.p.id} title={r.note || STATUS[r.status].tip}>
                      <td><span className={"pc-chip " + STATUS[r.status].cls}>{STATUS[r.status].label}</span></td>
                      <td>{r.p.name}{mine.has(r.p.id) && <span className="muted"> · selected</span>}</td>
                      <td className="muted">{r.p.conv.units}</td>
                      <td className="num mono">{r.n}</td>
                      <td className="num mono">{fmt(r.min)}</td>
                      <td className="num mono">{fmt(r.max)}</td>
                      <td className="num mono">{fmt(r.last)}</td>
                    </tr>
                  ))}
                  {!shown.length && <tr><td colSpan={7} className="muted" style={{ textAlign: "center", padding: 16 }}>Nothing in this filter</td></tr>}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
      <div className="mft">
        <button className="btn quiet" disabled={!results.length} onClick={() => { navigator.clipboard?.writeText(report()); s.notify("ok", "Report copied", "Tab-separated, paste into Excel."); }}>Copy report</button>
        <span className="spacer" />
        {deadMine.length > 0 && !running && (
          <button className="btn" onClick={() => { s.applyLiveParams(s.liveCfg.params.filter((id) => !deadMine.some((r) => r.p.id === id))); s.notify("ok", `Removed ${deadMine.length} parameter${deadMine.length > 1 ? "s" : ""} without values`); }}>
            Remove {deadMine.length} without values from my selection
          </button>
        )}
        <button className="btn" onClick={close}>Close</button>
      </div>
    </Modal>
  );
}
