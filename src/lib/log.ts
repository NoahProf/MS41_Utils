// Log data (RomRaider CSV compatible), column lookup and derived channels.

export interface Col {
  name: string;
  data: number[];
  derived?: boolean;
  /** user calculated field */
  calc?: boolean;
  decimals?: number;
}
export interface Log {
  name: string;
  /** seconds */
  t: number[];
  cols: Col[];
  /** number of non-derived columns */
  base: number;
  live?: boolean;
  path?: string;
  /** recorded in this session and not yet saved to CSV */
  unsaved?: boolean;
  /** BIN that was open while this log was recorded in the app */
  binPath?: string;
  /** recorded from the simulator (Live › Demo) */
  demo?: boolean;
  /** live recording: session time (s) of its first sample; rows are stored relative to it */
  t0?: number;
  /** crash copy on disk (written while recording); deleted once the log is saved */
  recoveryPath?: string;
  /** reopened from a crash copy after the app was closed or the PC lost power */
  recovered?: boolean;
  /** markers set while recording (seconds) */
  markers?: { t: number; label: string }[];
}

export function logDuration(l: Log): number {
  return l.t.length > 1 ? l.t[l.t.length - 1] - l.t[0] : 0;
}
export function logRate(l: Log): number {
  const d = logDuration(l);
  return d > 0 ? (l.t.length - 1) / d : 0;
}
export function knockEvents(l: Log): number {
  const k = findCol(l, "knock");
  if (k < 0) return 0;
  let n = 0, prev = false;
  for (const v of l.cols[k].data) { const now = v < 0; if (now && !prev) n++; prev = now; }
  return n;
}

export const WB_COLUMN = "AEM UEGO Wideband [9600 baud] (AFR Gasoline)";

export function parseCSV(text: string, name: string): Log {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) throw new Error("CSV has no data rows");
  const head = lines[0].split(",").map((h) => h.trim());
  const n = lines.length - 1;
  const cols: Col[] = head.map((h) => ({ name: h, data: new Array(n) }));
  for (let i = 0; i < n; i++) {
    const p = lines[i + 1].split(",");
    for (let c = 0; c < cols.length; c++) {
      const v = parseFloat(p[c]);
      cols[c].data[i] = isNaN(v) ? NaN : v;
    }
  }
  const ti = cols.findIndex((c) => /^time/i.test(c.name));
  const scale = ti >= 0 && /msec|ms\)/i.test(cols[ti].name) ? 1000 : 1;
  const t = ti >= 0 ? cols[ti].data.map((v) => v / scale) : [...Array(n)].map((_, i) => i);
  // the in-car logger's "Clock (local)" column is text (21:42:26.350), not a channel
  const rest = cols.filter((c, i) => i !== ti && !/^clock\b/i.test(c.name));
  return { name, t, cols: rest, base: rest.length };
}

export function toCSV(log: Log): string {
  return csvHeader(log) + csvRows(log, 0, log.t.length);
}
/** RomRaider CSV header line (with CRLF) */
export function csvHeader(log: Log): string {
  return "Time (msec)," + log.cols.slice(0, log.base).map((c) => c.name).join(",") + "\r\n";
}
/** Rows `from`…`to - 1`, each ending in CRLF; appending chunks gives the same file as `toCSV`. */
export function csvRows(log: Log, from: number, to: number): string {
  const cols = log.cols.slice(0, log.base);
  let out = "";
  for (let i = from; i < to; i++) {
    const row = [Math.round(log.t[i] * 1000).toString()];
    for (const c of cols) {
      const v = c.data[i];
      row.push(isFinite(v) ? v.toFixed(c.decimals ?? 2) : "");
    }
    out += row.join(",") + "\r\n";
  }
  return out;
}

export const COL: Record<string, RegExp[]> = {
  rpm: [/\bRPM\b/i, /engine speed/i],
  load: [/load\.x/i, /\.\.load\b/i, /\bload\b/i],
  ign: [/\.\.IGN\b/i, /ignition|timing/i],
  knock: [/\.\.Knock\b/i, /knock retard - global/i, /knock/i],
  wb: [/wideband|UEGO/i],
  afrT: [/AFR_Target|AFR target/i],
  vmaf: [/V_MAF/i],
  maf: [/MAF\.x/i, /\.\.MAF\b/i],
  tps: [/\bTPS\b/i, /throttle/i],
  iat: [/\bIAT\b/i],
  ect: [/\bECT\b/i],
  vbat: [/V_Batt/i, /battery/i],
  ipw: [/\.\.IPW \(/i],
  vss: [/\/VS\b|vehicle speed|VSS/i],
  stft1: [/STFT1\b/i],
  stft2: [/STFT2\b/i],
  ltft1: [/LTFT1\b/i],
  ltft2: [/LTFT2\b/i],
};

/** Plain-language names for the RomRaider MS41 parameter names ("..IGN" → "Ignition"). */
const FRIENDLY: [RegExp, string, string?][] = [
  [/^AFR_Target$/i, "AFR target"],
  [/^ECT$/i, "Coolant temp"],
  [/^IAT$/i, "Intake air temp"],
  [/^IGN$/i, "Ignition"],
  [/^IPW$/i, "Injector pulse"],
  [/^IPW_Base$/i, "Inj. pulse (base)"],
  [/^MAF$/i, "Air mass"],
  [/^V_MAF$/i, "MAF voltage"],
  [/^IACV$/i, "Idle valve"],
  [/^STFT(\d)$/i, "Short trim $1"],
  [/^LTFT(\d)$/i, "Long trim $1"],
  [/^IdleFT(\d)$/i, "Idle trim $1"],
  [/^Knock$/i, "Knock retard"],
  [/^TPS$/i, "Throttle"],
  [/^V_Batt$/i, "Battery"],
  [/^VS$/i, "Speed"],
];

/** "..RPM (RPM)" → { name: "RPM", unit: "RPM" }; "AEM UEGO Wideband [9600 baud] (AFR Gasoline)" → "AFR wideband" */
export function prettyName(col: string): { name: string; unit: string } {
  const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(col);
  let name = (m ? m[1] : col).replace(/^[./]+/, "").trim();
  let unit = m ? m[2] : "";
  if (/wideband|uego/i.test(name)) return { name: "AFR wideband", unit: "AFR" };
  for (const [re, nice, u] of FRIENDLY) {
    if (re.test(name)) { name = name.replace(re, nice); if (u) unit = u; break; }
  }
  return { name: name || col, unit };
}

/** Resolve a channel reference: "@wb" (a COL key), an exact column name, or a friendly name. */
export function resolveCol(log: Log | null, ref: string): number {
  if (!log || !ref) return -1;
  if (ref.startsWith("@")) return ref.slice(1) in COL ? findCol(log, ref.slice(1)) : -1;
  const i = log.cols.findIndex((c) => c.name === ref);
  if (i >= 0) return i;
  const r = ref.toLowerCase();
  const j = log.cols.findIndex((c) => prettyName(c.name).name.toLowerCase() === r);
  if (j >= 0) return j;
  // RomRaider short name: "TPS" for "..TPS (%)"
  return log.cols.findIndex((c) => c.name.replace(/\s*\([^()]*\)\s*$/, "").replace(/^[./]+/, "").trim().toLowerCase() === r);
}

export function findCol(log: Log, key: keyof typeof COL | RegExp[]): number {
  const res = Array.isArray(key) ? key : COL[key];
  for (const re of res) {
    const i = log.cols.findIndex((c) => re.test(c.name) && !c.derived);
    if (i >= 0) return i;
  }
  return -1;
}
export const colByName = (log: Log | null, name: string | null | undefined): number =>
  !log || !name ? -1 : log.cols.findIndex((c) => c.name === name);

export const AFR_ERR = "AFR error % (WB/target−1)";
export const INJ_DUTY = "Injector duty % (derived)";

/** (Re)compute derived columns from index `from` (default: all). */
export function updateDerived(log: Log, wbLag: number, from = 0) {
  const n = log.t.length;
  const wb = findCol(log, "wb");
  const tg = findCol(log, "afrT");
  const ipw = findCol(log, "ipw");
  const rpm = findCol(log, "rpm");
  const ensure = (name: string): Col => {
    let c = log.cols.find((x) => x.name === name);
    if (!c) {
      c = { name, data: [], derived: true, decimals: 2 };
      log.cols.push(c);
    }
    c.data.length = n;
    return c;
  };
  const lag = Math.max(0, Math.min(20, wbLag | 0));
  if (wb >= 0 && tg >= 0) {
    const d = ensure(AFR_ERR).data;
    const a = log.cols[wb].data;
    const b = log.cols[tg].data;
    for (let i = Math.max(0, from - lag); i < n; i++) {
      const w = a[Math.min(n - 1, i + lag)];
      d[i] = w > 20 || w < 7 || !(b[i] > 0) ? NaN : (w / b[i] - 1) * 100;
    }
  }
  if (ipw >= 0 && rpm >= 0) {
    const d = ensure(INJ_DUTY).data;
    const a = log.cols[ipw].data;
    const r = log.cols[rpm].data;
    for (let i = from; i < n; i++) d[i] = r[i] > 0 ? (a[i] / (120000 / r[i])) * 100 : NaN;
  }
}

export function lowerBound(a: number[], v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}
