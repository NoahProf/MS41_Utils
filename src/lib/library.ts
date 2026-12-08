// Log / BIN library: per-log summaries (pulls, peaks), recording times, which BIN a log belongs
// to, and the changelog file next to each BIN.
import { findCol, logDuration, type Log } from "./log.ts";
import { detectPulls, DEFAULT_PULL, type PullOpts } from "./pulls.ts";

export interface FileInfo { name: string; path: string; size: number; modified: number }

export interface PullSummary { n: number; rpm0: number; rpm1: number; dur: number; knock: number; vmaf: number }
export interface LogSummary {
  samples: number;
  dur: number;
  pulls: PullSummary[];
  /** worst knock retard in the whole log (0 = none) */
  knock: number;
  vmaf: number;
  rpmMax: number;
  /** throttle max (shows if the log has a full-throttle part at all) */
  tpsMax: number;
}

const maxOf = (d: number[] | undefined) => { let m = -Infinity; if (d) for (const v of d) if (v > m) m = v; return m; };
const minOf = (d: number[] | undefined) => { let m = Infinity; if (d) for (const v of d) if (v < m) m = v; return m; };

export function summarizeLog(log: Log, opts: PullOpts = DEFAULT_PULL): LogSummary {
  const col = (k: Parameters<typeof findCol>[1]) => { const i = findCol(log, k); return i >= 0 ? log.cols[i].data : undefined; };
  const kn = minOf(col("knock"));
  return {
    samples: log.t.length,
    dur: logDuration(log),
    pulls: detectPulls(log, opts).map((p) => ({ n: p.n, rpm0: p.rpmStart, rpm1: p.rpmMax, dur: p.t1 - p.t0, knock: p.knockMin, vmaf: p.vmafMax })),
    knock: isFinite(kn) ? Math.min(0, kn) : 0,
    vmaf: maxOf(col("vmaf")),
    rpmMax: maxOf(col("rpm")),
    tpsMax: maxOf(col("tps")),
  };
}

/**
 * When a log was recorded (ms since 1970, local time): RomRaider's file name
 * "romraiderlog_20261115_143541.csv" (also "live_…" / "demo_…"), else the file's modified time.
 */
export function logTime(name: string, modified: number): { t: number; fromName: boolean } {
  // RomRaider / app: 20261120_173412 · in-car logger: 2026-11-20_1734(_drive|_pull01)
  const m = /(\d{4})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})/.exec(name) || /(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})?/.exec(name);
  if (m) {
    const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime();
    if (isFinite(t)) return { t, fromName: true };
  }
  return { t: modified, fromName: false };
}

export interface BinMatch { bin: FileInfo | null; how: "recorded" | "manual" | "time" | "none" }

/**
 * Which BIN a log was probably recorded with: a known link (recorded in the app / chosen by hand),
 * else the newest BIN saved before the log started. "By time" only means the BIN existed then;
 * whether it was flashed, the file can't tell.
 */
export function matchBin(log: { path: string; t: number }, bins: FileInfo[], links: Record<string, { bin: string; how: "recorded" | "manual" }> = {}): BinMatch {
  const l = links[log.path];
  if (l) {
    const b = bins.find((x) => x.path.toLowerCase() === l.bin.toLowerCase());
    return { bin: b ?? { name: l.bin.replace(/^.*[\\/]/, ""), path: l.bin, size: 0, modified: 0 }, how: l.how };
  }
  let best: FileInfo | null = null;
  for (const b of bins) if (b.modified <= log.t && (!best || b.modified > best.modified)) best = b;
  return best ? { bin: best, how: "time" } : { bin: null, how: "none" };
}

/** tune_v15.bin → tune_v15.md (the changelog next to the BIN) */
export const notePath = (binPath: string) => binPath.replace(/\.bin$/i, "") + ".md";

/** First line of a changelog that says something (skips the title and the "Saved …" line). */
export function noteExcerpt(md: string): string {
  for (const raw of md.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || l.startsWith("#") || /^saved /i.test(l) || /^_.*_$/.test(l)) continue;
    return l.replace(/^[-*]\s*/, "");
  }
  return "";
}

export interface NoteInput { file: string; base: string; when: Date; note: string; changes: { name: string; cells: number; range: string }[]; logs?: string[] }

/** Log names that corrections were applied from ("Fuel correction from x.csv" in the undo labels). */
export function sourceLogs(labels: string[]): string[] {
  const out: string[] = [];
  for (const l of labels) { const m = / from (.+)$/.exec(l); if (m && !out.includes(m[1])) out.push(m[1]); }
  return out;
}
/** Changelog text written next to a saved BIN. */
export function noteMarkdown(n: NoteInput): string {
  const p = (x: number) => String(x).padStart(2, "0");
  const d = n.when;
  const lines = [
    `# ${n.file}`,
    "",
    `Saved ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())} · based on ${n.base}`,
    "",
    n.note.trim() || "_No note._",
    "",
    "## Changed tables",
    "",
    ...(n.changes.length ? n.changes.map((c) => `- ${c.name}: ${c.cells} cell${c.cells === 1 ? "" : "s"}, ${c.range}`) : ["- none"]),
    "",
    ...(n.logs?.length ? ["## Based on logs", "", ...n.logs.map((l) => `- ${l}`), ""] : []),
  ];
  return lines.join("\n");
}

/** Local calendar day of a time: "2026-11-15" */
export function dayKey(t: number): string {
  const d = new Date(t);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Days that have logs, newest first, with how many logs each. */
export function logDays(logs: { t: number }[]): { day: string; n: number }[] {
  const m = new Map<string, number>();
  for (const l of logs) { const k = dayKey(l.t); m.set(k, (m.get(k) ?? 0) + 1); }
  return [...m].map(([day, n]) => ({ day, n })).sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

/**
 * The BIN a log was driven on: the one open while it was recorded in the app, a link set by hand,
 * else the newest library BIN saved before the log started; null when nothing matches.
 */
export function logBinPath(
  log: { path?: string; binPath?: string; t: number },
  bins: FileInfo[],
  links: Record<string, { bin: string; how: "recorded" | "manual" }> = {},
): { path: string; how: "recorded" | "manual" | "time" } | null {
  if (log.binPath) return { path: log.binPath, how: "recorded" };
  if (log.path) {
    const m = matchBin({ path: log.path, t: log.t }, bins, links);
    if (m.bin && m.how !== "none") return { path: m.bin.path, how: m.how };
  }
  return null;
}
