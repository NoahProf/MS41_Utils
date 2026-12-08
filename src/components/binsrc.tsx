// Where BIN bytes and log ↔ BIN links come from: shared by the Compare section and the Analyze
// correction pages (which compute their suggestion from the BIN the log was driven on).
import { useEffect, useMemo, useState } from "react";
import { useStore } from "../store.ts";
import * as api from "../lib/api.ts";
import type { Log } from "../lib/log.ts";
import { readTable, type TableModel } from "../lib/romdef.ts";
import { logBinPath, logTime, matchBin } from "../lib/library.ts";
export { matchBin };
import { actions, errMsg } from "./hooks.ts";

const binCache = new Map<string, Uint8Array>();
/** A BIN's bytes: the open BIN (with edits), the compare BIN, or read from disk (cached). */
export function useBin(path: string): { bin: Uint8Array | null; err: string } {
  const s = useStore();
  const [, setTick] = useState(0);
  const [err, setErr] = useState("");
  const direct = !path ? null : path === s.binPath ? s.bin : s.cmp && s.cmp.path === path ? s.cmp.bin : binCache.get(path) ?? null;
  useEffect(() => {
    if (!path || direct) return;
    let on = true;
    setErr("");
    api.readFile(path).then((b) => { binCache.set(path, b); if (on) setTick((t) => t + 1); }).catch((e) => on && setErr(errMsg(e)));
    return () => { on = false; };
  }, [path, direct]);
  return { bin: direct, err };
}

export const logKey = (l: Log) => l.path ?? l.name;

/** BINs and logs in the library folders (for the pickers and the automatic log choice). */
export function useLibrary() {
  const dirs = useStore((s) => s.libDirs);
  const [lib, setLib] = useState<{ bins: { name: string; path: string; size: number; modified: number }[]; logs: { name: string; path: string; t: number }[] }>({ bins: [], logs: [] });
  useEffect(() => {
    let on = true;
    (async () => {
      const bins = dirs.bins ? await api.listDir(dirs.bins, ["bin"]).catch(() => []) : [];
      const logs = dirs.logs ? (await api.listDir(dirs.logs, ["csv"]).catch(() => [])).map((f) => ({ name: f.name, path: f.path, t: logTime(f.name, f.modified).t })) : [];
      if (on) setLib({ bins: bins.sort((a, b) => b.modified - a.modified), logs: logs.sort((a, b) => b.t - a.t) });
    })();
    return () => { on = false; };
  }, [dirs.bins, dirs.logs]);
  return lib;
}

/** Logs that belong to a BIN: open logs recorded with it, then library logs matched to it (link or time). */
export function logsForBin(bin: string, logs: Log[], lib: ReturnType<typeof useLibrary>, links: Record<string, { bin: string; how: "recorded" | "manual" }>): { key: string; label: string; open: boolean }[] {
  const out: { key: string; label: string; open: boolean }[] = [];
  const low = bin.toLowerCase();
  for (const l of logs) if (!l.demo && ((l.binPath ?? "").toLowerCase() === low || (l.path && links[l.path]?.bin.toLowerCase() === low))) out.push({ key: logKey(l), label: api.baseName(l.path ?? l.name), open: true });
  for (const f of lib.logs) {
    if (out.some((o) => o.key === f.path)) continue;
    const m = matchBin(f, lib.bins, links);
    if (m.bin && m.bin.path.toLowerCase() === low) out.push({ key: f.path, label: f.name + (m.how === "time" ? " (by time)" : ""), open: logs.some((l) => l.path === f.path) });
  }
  return out;
}


// ------------------------------------------------------------------ the BIN a log was driven on
export type LogBinHow = "chosen" | "recorded" | "manual" | "time" | "open";
/** The BIN a log ran on: your choice, else recorded with / linked / by time, else the open BIN. */
export function useLogBin(log: Log | null): { path: string; how: LogBinHow } {
  const s = useStore();
  const lib = useLibrary();
  return useMemo(() => {
    if (!log) return { path: s.binPath, how: "open" as const };
    const chosen = s.logBase[logKey(log)];
    if (chosen) return { path: chosen, how: "chosen" as const };
    const t = log.path ? logTime(api.baseName(log.path), 0).t : 0;
    const m = logBinPath({ path: log.path, binPath: log.binPath, t }, lib.bins, s.binLinks);
    return m ? { path: m.path, how: m.how } : { path: s.binPath, how: "open" as const };
  }, [log, s.logBase, s.binLinks, s.binPath, lib.bins]);
}

const sameFile = (a: string, b: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * A 3D table read from the BIN the log ran on (`orig`, the base of the suggestions) and from the
 * open BIN with its edits (`cur`, where Apply writes). Falls back to the open BIN as opened.
 */
export function useBaseTable(name: string, log: Log | null): { orig: TableModel | null; cur: TableModel | null; basePath: string; how: LogBinHow; other: boolean; err: string } {
  const { resolved, bin, binOrig, binPath, colMajor } = useStore();
  const lb = useLogBin(log);
  const other = !sameFile(lb.path, binPath) && !!lb.path;
  const ext = useBin(other ? lb.path : "");
  return useMemo(() => {
    const t = resolved?.tables.get(name);
    const none = { orig: null, cur: null, basePath: lb.path, how: lb.how, other, err: ext.err };
    if (!t || !bin) return none;
    try {
      const cur = readTable(t, bin, colMajor);
      if (cur.kind !== "3D" || !cur.x || !cur.y) return none;
      const baseBin = other && ext.bin && ext.bin.length === bin.length ? ext.bin : binOrig ?? bin;
      const usedOther = baseBin === ext.bin && other;
      const orig = readTable(t, baseBin, colMajor);
      return { orig, cur, basePath: usedOther ? lb.path : binPath, how: usedOther ? lb.how : ("open" as const), other: usedOther, err: other && !usedOther ? ext.err || (ext.bin ? "different file size" : "") : "" };
    } catch { return none; }
  }, [resolved, bin, binOrig, binPath, colMajor, name, lb.path, lb.how, other, ext.bin, ext.err]);
}

const HOW: Record<LogBinHow, string> = { chosen: "chosen", recorded: "recorded with it", manual: "linked", time: "by time", open: "open BIN as opened" };

/** "Log ran on [V49 ▾] → Apply writes into V50" for the correction pages. */
export function BaseBinPicker({ log, basePath, how, other, err }: { log: Log; basePath: string; how: LogBinHow; other: boolean; err: string }) {
  const s = useStore();
  const lib = useLibrary();
  const opts = useMemo(() => {
    const ps = [basePath, s.binPath, ...lib.bins.map((b) => b.path), ...s.recent.roms.map((r) => r.path)].filter(Boolean);
    return [...new Map(ps.map((p) => [p.toLowerCase(), p])).values()];
  }, [basePath, s.binPath, lib.bins, s.recent.roms]);
  const key = logKey(log);
  const set = (p: string) => s.setLogBase(key, p);
  const pick = () => actions.run(async () => { const [p] = await api.pickFiles("BIN this log was driven on", ["bin"], false, s.libDirs.bins); if (p) set(p); });
  return (
    <span className="basebin" title="The suggestion is computed from the map the log was driven on; Apply / copy write it into the open BIN">
      Log ran on
      <select className="input chsel" value={basePath} onChange={(e) => (e.target.value === "__pick" ? pick() : e.target.value === "__auto" ? set("") : set(e.target.value))} aria-label="BIN the log ran on">
        {opts.map((p) => <option key={p} value={p}>{api.baseName(p)}{sameFile(p, s.binPath) ? " (open)" : ""}</option>)}
        {how === "chosen" && <option value="__auto">Detect automatically</option>}
        <option value="__pick">Other file…</option>
      </select>
      <span className="muted">{HOW[how]}</span>
      {other && <span className="pill info">→ writes into {api.baseName(s.binPath)}</span>}
      {err && <span className="pill mod" title={err}>can't use it: {errMsg(err)}</span>}
    </span>
  );
}
