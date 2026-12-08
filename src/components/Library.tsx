// Log & tune library: the log folder with pulls per log (instead of the file dialog), the BIN folder
// with each BIN's changelog, which BIN a log was recorded with, and the changelog editor.
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store.ts";
import * as api from "../lib/api.ts";
import { fmtNum } from "../lib/romdef.ts";
import { parseCSV } from "../lib/log.ts";
import { dayKey, logDays, logTime, matchBin, notePath, noteExcerpt, summarizeLog, type FileInfo, type LogSummary } from "../lib/library.ts";
import { actions, errMsg } from "./hooks.ts";
import { Icon, Modal, Seg } from "./ui.tsx";

interface LogRow extends FileInfo { t: number; fromName: boolean; sum?: LogSummary; err?: string }
interface BinRow extends FileInfo { note?: string }

// summaries are cached by path + size + modified time + pull settings
const CACHE_KEY = "ms41u.libCache";
type Cache = Record<string, { k: string; s: LogSummary }>;
const readCache = (): Cache => { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}"); } catch { return {}; } };
const writeCache = (c: Cache) => {
  try {
    const keys = Object.keys(c);
    if (keys.length > 600) for (const k of keys.slice(0, keys.length - 600)) delete c[k];
    localStorage.setItem(CACHE_KEY, JSON.stringify(c));
  } catch { /* full: ignore */ }
};

const fmtDay = (t: number) => new Date(t).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const hm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const r50 = (v: number) => (isFinite(v) ? Math.round(v / 50) * 50 : NaN);

/**
 * Logs and BINs of the library folders. Listing is cheap (names and times only); logs are only
 * read and analyzed for the selected day, so big log folders open fast.
 */
function useLibrary(day: string | null) {
  const s = useStore();
  const { logs: logDir, bins: binDir } = s.libDirs;
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [bins, setBins] = useState<BinRow[]>([]);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [rev, setRev] = useState(0);
  const optsKey = JSON.stringify(s.pullOpts);
  // 1. list the folders, take cached summaries
  useEffect(() => {
    let on = true;
    (async () => {
      setErr("");
      if (logDir) {
        try {
          const files = (await api.listDir(logDir, ["csv"])).map((f) => ({ ...f, ...logTime(f.name, f.modified) })).sort((a, b) => b.t - a.t);
          const cache = readCache();
          if (on) setLogs(files.map((f) => { const c = cache[f.path]; return c && c.k === `${f.size}|${f.modified}|${optsKey}` ? { ...f, sum: c.s } : f; }));
        } catch (e) { if (on) { setErr(errMsg(e)); setLogs([]); } }
      } else setLogs([]);
      if (binDir) {
        try {
          const files = (await api.listDir(binDir, ["bin"])).sort((a, b) => b.modified - a.modified);
          const ex = await api.pathsExist(files.map((f) => notePath(f.path)));
          const rows: BinRow[] = await Promise.all(files.map(async (f, i) => (ex[i] ? { ...f, note: await api.readText(notePath(f.path)).catch(() => undefined) } : f)));
          if (on) setBins(rows);
        } catch (e) { if (on) { setErr(errMsg(e)); setBins([]); } }
      } else setBins([]);
    })();
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logDir, binDir, optsKey, rev]);
  // 2. read the logs of the selected day that have no summary yet
  const todoKey = day ? logs.filter((r) => dayKey(r.t) === day && !r.sum && !r.err).map((r) => r.path).join("|") : "";
  useEffect(() => {
    if (!todoKey) { setBusy(""); return; }
    let on = true;
    (async () => {
      const todo = logs.filter((r) => dayKey(r.t) === day && !r.sum && !r.err);
      const cache = readCache();
      for (let i = 0; i < todo.length && on; i++) {
        const r = { ...todo[i] };
        setBusy(`Reading ${i + 1} / ${todo.length} logs of this day…`);
        try {
          const log = parseCSV(api.decodeLogText(await api.readFile(r.path)), r.name);
          r.sum = summarizeLog(log, s.pullOpts);
          cache[r.path] = { k: `${r.size}|${r.modified}|${optsKey}`, s: r.sum };
        } catch (e) { r.err = errMsg(e); }
        if (on) setLogs((ls) => ls.map((x) => (x.path === r.path ? r : x)));
      }
      writeCache(cache);
      if (on) setBusy("");
    })();
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todoKey]);
  return { logs, bins, busy, err, rescan: () => setRev((r) => r + 1) };
}

function FolderRow({ label, value, onPick, hint }: { label: string; value: string; onPick: (p: string) => void; hint: string }) {
  return (
    <div className="libdir">
      <span className="lbl">{label}</span>
      {value ? <span className="mono path" title={value}>{value}</span> : <span className="muted">{hint}</span>}
      <button className="btn sm" onClick={() => actions.run(async () => { const p = await api.pickFolder(`Choose the ${label.toLowerCase()}`, value || undefined); if (p) onPick(p); })}>{value ? "Change…" : "Choose folder…"}</button>
    </div>
  );
}

const CAR_HOST_KEY = "ms41u.carHost";

/**
 * "Import from car": copy the drives (and pulls without a drive file) from the in-car logger
 * into <log folder>/car over Wi-Fi. Already imported files are skipped.
 */
function CarImportRow({ onDone }: { onDone: () => void }) {
  const s = useStore();
  const [host, setHost] = useState(() => { try { return localStorage.getItem(CAR_HOST_KEY) || "ms41-logger.local"; } catch { return "ms41-logger.local"; } });
  const [busy, setBusy] = useState("");
  const run = () => actions.run(async () => {
    try { localStorage.setItem(CAR_HOST_KEY, host); } catch { /* ignore */ }
    if (!s.libDirs.logs) { s.notify("info", "Choose your log folder first", "Logs from the car are copied into a \"car\" folder inside it."); return; }
    setBusy("Asking the logger…");
    try {
      const { logs } = await api.carLogs(host);
      const drives = new Set(logs.filter((l) => l.kind === "drive").map((l) => l.name));
      // whole drives; pulls only when their drive file was not kept on the car
      const names = logs.filter((l) => !l.active && (l.kind === "drive" || (l.kind === "pull" && !(l.pull && drives.has(l.pull.drive))))).map((l) => l.name);
      const recording = logs.some((l) => l.active);
      if (!names.length) { s.notify("info", "Nothing to import", recording ? "The only drive is still being recorded." : "The logger has no logs yet."); return; }
      const dir = api.joinPath(s.libDirs.logs, "car");
      const before = new Set((await api.listDir(dir, ["csv"]).catch(() => [])).map((f) => `${f.name}|${f.size}`));
      setBusy(`Copying ${names.length} log${names.length === 1 ? "" : "s"}…`);
      await api.carDownload(host, names, dir);
      const after = await api.listDir(dir, ["csv"]).catch(() => []);
      const fresh = after.filter((f) => names.includes(f.name) && !before.has(`${f.name}|${f.size}`)).length;
      s.notify("ok", fresh ? `Imported ${fresh} log${fresh === 1 ? "" : "s"} from the car` : "Already up to date", recording ? "The drive being recorded right now is imported next time." : dir);
      onDone();
    } finally { setBusy(""); }
  });
  return (
    <div className="libdir">
      <span className="lbl">In-car logger</span>
      <input className="input mono" style={{ flex: 1, minWidth: 0, maxWidth: 320 }} value={host} onChange={(e) => setHost(e.target.value)} aria-label="In-car logger address" placeholder="ms41-logger.local" spellCheck={false} />
      <span className="muted" style={{ flex: 1, minWidth: 0 }}>{busy || "Raspberry Pi on your Wi-Fi"}</span>
      <button className="btn sm" disabled={!!busy || !host.trim()} onClick={run} title="Copy new drives from the in-car logger into the log folder">Import from car</button>
    </div>
  );
}

export function LibraryDialog() {
  const s = useStore();
  const close = () => s.setModal(null);
  const [day, setDay] = useState<string | null>(null);
  const lib = useLibrary(day);
  const days = useMemo(() => logDays(lib.logs), [lib.logs]);
  // start on the day of the open log, else the newest day with logs
  useEffect(() => {
    if (day || !days.length) return;
    const cur = s.logs[s.logIdx]?.path?.toLowerCase();
    const r = cur ? lib.logs.find((x) => x.path.toLowerCase() === cur) : null;
    setDay(r ? dayKey(r.t) : days[0].day);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days]);
  const [tab, setTab] = useState<"logs" | "bins">("logs");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [onlyPulls, setOnlyPulls] = useState(false);
  const mafV = s.settings.alarms.mafVolts;
  const openPaths = new Set(s.logs.map((l) => l.path?.toLowerCase()).filter(Boolean) as string[]);
  const match = (r: LogRow) => matchBin({ path: r.path, t: r.t }, lib.bins, s.binLinks);
  const logs = lib.logs.filter((r) => dayKey(r.t) === day && (!q || r.name.toLowerCase().includes(q.toLowerCase())) && (!onlyPulls || (r.sum?.pulls.length ?? 0) > 0));
  const dayLabel = (k: string) => fmtDay(new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10)).getTime());
  const pickDay = (d: string | null) => { setDay(d); setFocus(null); setSel(new Set()); };
  const fr = lib.logs.find((r) => r.path === focus) ?? null;
  const fb = tab === "bins" ? lib.bins.find((b) => b.path === focus) ?? lib.bins[0] ?? null : null;
  const open = (paths: string[]) => actions.run(async () => {
    const todo = paths.filter((p) => !openPaths.has(p.toLowerCase()));
    if (todo.length) await s.openLogs(todo);
    else if (paths.length) s.selectLog(s.logs.findIndex((l) => l.path?.toLowerCase() === paths[0].toLowerCase()));
    close();
    if (s.workspace === "tune") s.setWorkspace("analyze");
  });
  const toggle = (p: string) => { const n = new Set(sel); if (n.has(p)) n.delete(p); else n.add(p); setSel(n); };
  const logsFor = (b: BinRow) => lib.logs.filter((r) => match(r).bin?.path.toLowerCase() === b.path.toLowerCase()).length;

  return (
    <Modal onClose={close} labelledBy="libTitle" width={1180}>
      <div className="mhd">
        <div style={{ flex: 1 }}>
          <h2 id="libTitle">Logs &amp; tunes</h2>
          <p>Your log folder with the pulls of every drive, and your BIN folder with each tune's changelog. A log is matched to the newest BIN saved before it was recorded (or the one you pick).</p>
        </div>
        <Seg label="Show" value={tab} onChange={(t) => { setTab(t); setFocus(null); }} options={[
          { v: "logs", label: <>Logs <span className="kbd">{lib.logs.length}</span></> },
          { v: "bins", label: <>Tunes (BINs) <span className="kbd">{lib.bins.length}</span></> },
        ]} />
      </div>
      <div className="libdirs">
        <FolderRow label="Log folder" value={s.libDirs.logs} hint="where your RomRaider CSV logs are" onPick={(logs) => s.setLibDirs({ logs })} />
        <FolderRow label="BIN folder" value={s.libDirs.bins} hint="where your tune versions (.bin) are" onPick={(bins) => s.setLibDirs({ bins })} />
        {api.isTauri() && <CarImportRow onDone={lib.rescan} />}
        <div className="libdir">
          <span className="muted">{lib.busy || lib.err}</span>
          <span className="spacer" />
          <button className="btn sm quiet" onClick={lib.rescan} disabled={!s.libDirs.logs && !s.libDirs.bins}>↻ Rescan</button>
        </div>
      </div>
      <div className="libbody">
        {tab === "logs" ? (
          <>
            <nav className="libdays" aria-label="Days with logs">
              <label className="field" style={{ padding: "0 4px 6px" }}><span>Date</span>
                <input className="input" type="date" value={day ?? ""} onChange={(e) => pickDay(e.target.value || null)} aria-label="Pick a date" />
              </label>
              {days.map((d) => (
                <button key={d.day} className={"dayb" + (d.day === day ? " on" : "")} onClick={() => pickDay(d.day)}>
                  <span>{dayLabel(d.day)}</span><span className="kbd">{d.n}</span>
                </button>
              ))}
              {s.libDirs.logs && !days.length && <span className="muted" style={{ padding: 6 }}>No logs</span>}
            </nav>
            <div className="liblist">
              <div className="libtools">
                <label className="search" style={{ flex: 1 }}><Icon.search /><input placeholder="Filter by name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter logs" /></label>
                <label className="check"><input type="checkbox" checked={onlyPulls} onChange={(e) => setOnlyPulls(e.target.checked)} />only logs with pulls</label>
              </div>
              {!s.libDirs.logs && <div className="empty">Choose your log folder above. Until then, <button className="link" onClick={() => { close(); actions.browseLog(); }}>browse for a file</button>.</div>}
              {s.libDirs.logs && !lib.logs.length && !lib.busy && <div className="empty">No CSV logs in this folder.</div>}
              {s.libDirs.logs && lib.logs.length > 0 && !day && <div className="empty">Pick a day on the left; only that day's logs are read.</div>}
              {day && s.libDirs.logs && <div className="libday">{dayLabel(day)} · {logs.length} log{logs.length === 1 ? "" : "s"}{!days.some((d) => d.day === day) ? " — no logs on this day" : ""}</div>}
              {logs.map((r) => {
                    const m = match(r);
                    const isOpen = openPaths.has(r.path.toLowerCase());
                    const sm = r.sum;
                    return (
                      <div key={r.path} className={"librow" + (focus === r.path ? " on" : "")} onClick={() => setFocus(r.path)} onDoubleClick={() => open([r.path])}>
                        <input type="checkbox" checked={sel.has(r.path)} onChange={() => toggle(r.path)} onClick={(e) => e.stopPropagation()} aria-label={`Select ${r.name}`} />
                        <span className="mono tm" title={(r.fromName ? "start from the file name" : "file's modified time") + (sm ? ", end = start + log duration" : "")}>{hm(r.t)}{sm && sm.dur >= 60 ? `–${hm(r.t + sm.dur * 1000)}` : ""}</span>
                        <span className="nm mono" title={r.path}>{r.name.replace(/\.csv$/i, "")}{isOpen && <span className="pill info">open</span>}</span>
                        <span className="mono muted">{sm ? `${fmtNum(sm.dur, 0)} s` : r.err ? "⚠" : "…"}</span>
                        <span className="pulls">
                          {sm && !sm.pulls.length && <span className="muted">{sm.tpsMax < 50 ? "no full throttle" : "no pull"}</span>}
                          {sm?.pulls.slice(0, 4).map((p) => <span key={p.n} className={"pchip" + (p.knock < 0 ? " k" : "")} title={`Pull #${p.n}: ${fmtNum(p.dur, 1)} s${p.knock < 0 ? `, knock ${fmtNum(p.knock, 2)}°` : ""}`}>{r50(p.rpm0)}→{r50(p.rpm1)}</span>)}
                          {sm && sm.pulls.length > 4 && <span className="muted">+{sm.pulls.length - 4}</span>}
                        </span>
                        <span className={"mono" + (sm && sm.knock < 0 ? " bad" : " muted")}>{sm ? (sm.knock < 0 ? `${fmtNum(sm.knock, 2)}°` : "—") : ""}</span>
                        <span className={"mono" + (sm && sm.vmaf >= mafV ? " bad" : " muted")}>{sm && isFinite(sm.vmaf) ? `${fmtNum(sm.vmaf, 2)} V` : ""}</span>
                        <span className={"binchip " + m.how} title={m.bin ? `${m.how === "time" ? "Newest BIN saved before this log (by time)" : m.how === "recorded" ? "BIN that was open while recording" : "chosen by you"}: ${m.bin.path}` : "no BIN saved before this log"}>
                          {m.bin ? <>{m.how === "time" ? "⏱" : m.how === "recorded" ? "●" : "✎"} {m.bin.name.replace(/\.bin$/i, "")}</> : <span className="muted">—</span>}
                        </span>
                      </div>
                    );
                  })}
            </div>
            <aside className="libside">
              {fr ? <LogDetail r={fr} bins={lib.bins} onOpen={() => open([fr.path])} /> : <div className="empty">Click a log to see its pulls and the BIN it belongs to. Double-click opens it.</div>}
            </aside>
          </>
        ) : (
          <>
            <div className="liblist">
              {!s.libDirs.bins && <div className="empty">Choose your BIN folder above.</div>}
              {lib.bins.map((b) => {
                const isOpen = b.path.toLowerCase() === s.binPath.toLowerCase();
                const n = logsFor(b);
                return (
                  <div key={b.path} className={"librow bin" + (fb?.path === b.path ? " on" : "")} onClick={() => setFocus(b.path)}>
                    <span className="mono tm">{fmtDay(b.modified)} {hm(b.modified)}</span>
                    <span className="nm mono" title={b.path}>{b.name}{isOpen && <span className="pill info">open</span>}</span>
                    <span className="note">{b.note ? noteExcerpt(b.note) || "—" : <span className="muted">no changelog</span>}</span>
                    <span className="muted">{n ? `${n} log${n === 1 ? "" : "s"}` : ""}</span>
                  </div>
                );
              })}
            </div>
            <aside className="libside">
              {fb ? <BinDetail b={fb} logs={lib.logs.filter((r) => match(r).bin?.path.toLowerCase() === fb.path.toLowerCase())} onSaved={lib.rescan} onOpenLog={(p) => open([p])} onClose={close} /> : <div className="empty">No BINs.</div>}
            </aside>
          </>
        )}
      </div>
      <div className="mft">
        <button className="btn" onClick={() => { close(); actions.browseLog(); }}>Browse files…</button>
        <span className="spacer" />
        {tab === "logs" && sel.size > 0 && <button className="btn quiet" onClick={() => setSel(new Set())}>Clear selection</button>}
        <button className="btn" onClick={close}>Close</button>
        {tab === "logs" && <button className="btn primary" disabled={!sel.size && !fr} onClick={() => open(sel.size ? [...sel] : [fr!.path])}>{sel.size > 1 ? `Open ${sel.size} logs` : "Open log"}</button>}
      </div>
    </Modal>
  );
}

function LogDetail({ r, bins, onOpen }: { r: LogRow; bins: BinRow[]; onOpen: () => void }) {
  const s = useStore();
  const m = matchBin({ path: r.path, t: r.t }, bins, s.binLinks);
  const sm = r.sum;
  const bin = m.bin ? bins.find((b) => b.path.toLowerCase() === m.bin!.path.toLowerCase()) : null;
  const openWithBin = () => actions.run(async () => {
    if (!m.bin) return;
    if (s.hasEdits() && !(await api.confirmDialog("You have unsaved ROM changes. Open the other BIN anyway? The changes are lost.", "Open BIN"))) return;
    if (m.bin.path.toLowerCase() !== s.binPath.toLowerCase()) await s.openBin(m.bin.path);
    onOpen();
  });
  return (
    <div className="libdet">
      <b className="mono" style={{ wordBreak: "break-all" }}>{r.name}</b>
      <span className="muted">{fmtDay(r.t)} {hm(r.t)}{r.fromName ? "" : " (file time)"} · {sm ? `${fmtNum(sm.dur, 1)} s · ${sm.samples} samples` : r.err ?? "reading…"}</span>
      {sm && (
        <table className="ptab">
          <thead><tr><th>Pull</th><th>RPM</th><th>s</th><th>Knock</th><th>MAF V</th></tr></thead>
          <tbody>
            {sm.pulls.map((p) => (
              <tr key={p.n}><td>#{p.n}</td><td className="mono">{r50(p.rpm0)}→{r50(p.rpm1)}</td><td className="mono">{fmtNum(p.dur, 1)}</td>
                <td className={"mono" + (p.knock < 0 ? " bad" : "")}>{p.knock < 0 ? fmtNum(p.knock, 2) : "—"}</td>
                <td className={"mono" + (p.vmaf >= s.settings.alarms.mafVolts ? " bad" : "")}>{isFinite(p.vmaf) ? fmtNum(p.vmaf, 2) : "—"}</td></tr>
            ))}
            {!sm.pulls.length && <tr><td colSpan={5} className="muted">No full-throttle pull (max throttle {fmtNum(sm.tpsMax, 0)} %)</td></tr>}
          </tbody>
        </table>
      )}
      <div className="field">
        <span>Recorded with</span>
        <select className="input" value={s.binLinks[r.path]?.how === "manual" ? s.binLinks[r.path].bin : ""} onChange={(e) => s.setBinLink(r.path, e.target.value || null)} aria-label="BIN this log was recorded with">
          <option value="">{m.how === "recorded" ? `${m.bin!.name} (open while recording)` : m.bin ? `${m.bin.name} (by time)` : "— unknown —"}</option>
          {bins.map((b) => <option key={b.path} value={b.path}>{b.name}</option>)}
        </select>
        <span className="hint">{m.how === "time" ? "By time = the newest BIN saved before this log. If you flashed a different one, pick it here." : m.how === "manual" ? "Chosen by you." : m.how === "recorded" ? "This BIN was open in MS41 Utils while you recorded the log." : "No BIN in the BIN folder is older than this log."}</span>
      </div>
      {bin?.note && <div className="notebox"><div className="muted" style={{ fontSize: 11.5, fontWeight: 600 }}>CHANGELOG · {bin.name}</div><pre>{bin.note}</pre></div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button className="btn primary" onClick={onOpen}>Open log</button>
        {m.bin && m.bin.path.toLowerCase() !== s.binPath.toLowerCase() && <button className="btn" onClick={openWithBin} title={m.bin.path}>Open with {m.bin.name}</button>}
      </div>
    </div>
  );
}

function BinDetail({ b, logs, onSaved, onOpenLog, onClose }: { b: BinRow; logs: LogRow[]; onSaved: () => void; onOpenLog: (p: string) => void; onClose: () => void }) {
  const s = useStore();
  const [edit, setEdit] = useState<string | null>(null);
  useEffect(() => setEdit(null), [b.path]);
  const isOpen = b.path.toLowerCase() === s.binPath.toLowerCase();
  const save = () => actions.run(async () => { await api.writeText(notePath(b.path), edit ?? ""); setEdit(null); onSaved(); s.notify("ok", "Changelog saved", api.baseName(notePath(b.path))); });
  return (
    <div className="libdet">
      <b className="mono" style={{ wordBreak: "break-all" }}>{b.name}</b>
      <span className="muted">saved {fmtDay(b.modified)} {hm(b.modified)} · {fmtNum(b.size / 1024, 0)} KB</span>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {!isOpen && <button className="btn" onClick={() => actions.run(async () => { if (s.hasEdits() && !(await api.confirmDialog("You have unsaved ROM changes. Open this BIN anyway? The changes are lost.", "Open BIN"))) return; await s.openBin(b.path); onClose(); })}>Open BIN</button>}
        {!isOpen && s.bin && <button className="btn" onClick={() => actions.run(async () => { await s.openCompareBin(b.path); if (useStore.getState().cmp) s.setModal("bincompare"); })} title="Show what differs from the BIN you have open">Compare with open BIN</button>}
      </div>
      <div className="notebox">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span className="muted" style={{ fontSize: 11.5, fontWeight: 600, flex: 1 }}>CHANGELOG · {api.baseName(notePath(b.path))}</span>
          {edit == null ? <button className="btn sm" onClick={() => setEdit(b.note ?? `# ${b.name}\n\n`)}>{b.note ? "Edit" : "Write changelog"}</button>
            : <><button className="btn sm quiet" onClick={() => setEdit(null)}>Cancel</button><button className="btn sm primary" onClick={save}>Save</button></>}
        </div>
        {edit != null ? <textarea className="input notearea" value={edit} onChange={(e) => setEdit(e.target.value)} autoFocus />
          : b.note ? <pre>{b.note}</pre> : <span className="muted">No changelog yet. It is written automatically when you use Save copy.</span>}
      </div>
      {logs.length > 0 && (
        <div className="field">
          <span>Logs recorded with it</span>
          {logs.slice(0, 12).map((r) => <button key={r.path} className="link mono" style={{ textAlign: "left" }} onClick={() => onOpenLog(r.path)}>{fmtDay(r.t)} {hm(r.t)} · {r.name} {r.sum ? `· ${r.sum.pulls.length} pull${r.sum.pulls.length === 1 ? "" : "s"}` : ""}</button>)}
        </div>
      )}
    </div>
  );
}

/** Changelog of the BIN that is open (ROM chip › Changelog…). */
export function NotesDialog() {
  const s = useStore();
  const close = () => s.setModal(null);
  const path = s.binPath ? notePath(s.binPath) : "";
  const [text, setText] = useState<string | null>(null);
  const [exists, setExists] = useState(false);
  const loaded = useRef(false);
  useEffect(() => {
    if (!path || loaded.current) return;
    loaded.current = true;
    (async () => {
      const [ex] = await api.pathsExist([path]);
      setExists(!!ex);
      setText(ex ? await api.readText(path) : `# ${api.baseName(s.binPath)}\n\n`);
    })().catch((e) => s.notify("error", "Can't read the changelog", errMsg(e)));
  }, [path]);
  const save = () => actions.run(async () => { await api.writeText(path, text ?? ""); s.notify("ok", "Changelog saved", api.baseName(path)); close(); });
  return (
    <Modal onClose={close} labelledBy="notesTitle" width={760}>
      <div className="mhd"><div style={{ flex: 1 }}>
        <h2 id="notesTitle">Changelog · {api.baseName(s.binPath)}</h2>
        <p>Saved as <span className="mono">{api.baseName(path)}</span> next to the BIN{exists ? "" : " (new file)"}. Save copy adds an entry with the changed tables automatically.</p>
      </div></div>
      <div className="mbd">
        {text == null ? <span className="muted">Loading…</span> : <textarea className="input notearea" style={{ minHeight: 360 }} value={text} onChange={(e) => setText(e.target.value)} autoFocus />}
      </div>
      <div className="mft">
        <span className="spacer" />
        <button className="btn" onClick={close}>Cancel</button>
        <button className="btn primary" disabled={text == null} onClick={save}>Save changelog</button>
      </div>
    </Modal>
  );
}
