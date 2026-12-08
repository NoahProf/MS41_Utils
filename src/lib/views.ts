// Saved Analyze views (like MegaLogViewer layouts): chart pages, scatter plots,
// histogram tables, plus user calculated fields.
import { AFR_ERR, INJ_DUTY, prettyName, resolveCol, type Col, type Log } from "./log.ts";
import { compile } from "./expr.ts";
import type { AlignBy } from "./compare.ts";

export interface ViewFilter { ch: string; op: ">" | "<"; val: number }

/** One graph = one lane; several channels can share it. Channel refs: "@wb", a column name or a friendly name. */
export interface Graph { ch: string[]; min?: number | null; max?: number | null; /** lane height in px */ h?: number | null }

interface Base {
  /** one line: what this view is for / when to use it */
  desc?: string;
}
export interface MapView extends Base { id: "map"; kind: "map"; name: string }
export interface ChartView extends Base { id: string; kind: "chart"; name: string; graphs: Graph[] }
export interface ScatterView extends Base { id: string; kind: "scatter"; name: string; x: string; y: string; z: string; filters: ViewFilter[]; visOnly: boolean }
export type HistStat = "mean" | "min" | "max" | "hits";
export interface HistView extends Base {
  id: string; kind: "table"; name: string;
  x: string; y: string; z: string; stat: HistStat;
  xBins: number[]; yBins: number[];
  filters: ViewFilter[]; visOnly: boolean;
  /** take both axes from this ROM table (overrides the bins) */
  axesFrom?: string;
  /** hide cells with fewer samples */
  minHits?: number;
}
export type FuelShow = "measured" | "target" | "error" | "current" | "suggested" | "change";
/** AFR correction (the AFR sheet of the tuning spreadsheet) */
export interface FuelView extends Base {
  id: string; kind: "fuel"; name: string;
  table: string; afr: string; targetFrom: "table" | "ecu";
  strength: number; minHits: number; show: FuelShow;
}
export type TimingShow = "knock" | "current" | "suggested" | "change";
/** Timing correction from knock (the Ignition sheet) */
export interface TimingView extends Base {
  id: string; kind: "timing"; name: string;
  table: string; knock: string; stat: "mean" | "min";
  strength: number; minHits: number; show: TimingShow;
}
export type MafShow = "curve" | "change";
/** MAF curve correction from the AFR error per MAF voltage */
export interface MafView extends Base {
  id: string; kind: "maf"; name: string;
  table: string; afr: string; targetFrom: "table" | "ecu";
  strength: number; minHits: number; smooth: number; show: MafShow;
}
/** Which part of which log: `log` = log name ("" = the current log); `pull` = pull number, 0 = whole log. */
export interface SegRef { log: string; pull: number }
/** Two logs / pulls on top of each other (before / after a change). */
export interface CompareView extends Base {
  id: string; kind: "compare"; name: string;
  by: AlignBy; a: SegRef; b: SegRef; ch: string[];
}
export type View = MapView | ChartView | ScatterView | HistView | FuelView | TimingView | MafView | CompareView;
export type ViewKind = View["kind"];

export interface CalcField { name: string; unit: string; expr: string; decimals?: number }

export const MAP_VIEW: MapView = {
  id: "map", kind: "map", name: "Log",
  desc: "Look around: the log over time, drawn on any ROM table (which cell the ECU used, hit count, knock, AFR error).",
};

const range = (a: number, b: number, s: number) => { const o: number[] = []; for (let v = a; v <= b + 1e-9; v += s) o.push(+v.toFixed(6)); return o; };

/** Default tabs: Log → Fuel → Timing → MAF → Compare. */
export const DEFAULT_VIEWS: View[] = [
  MAP_VIEW,
  {
    id: "fuel-tune", kind: "fuel", name: "Fuel", table: "Fuel Injection - Base", afr: "@wb", targetFrom: "table", strength: 0.7, minHits: 3, show: "error",
    desc: "Measured vs target AFR on the fuel map's own grid, and a suggested map you can apply.",
  },
  {
    id: "timing-tune", kind: "timing", name: "Timing", table: "Ignition Timing - Base", knock: "@knock", stat: "mean", strength: 1.1, minHits: 3, show: "knock",
    desc: "Knock per cell of the timing map, and a suggested map that removes timing where the ECU pulled it.",
  },
  {
    id: "maf-tune", kind: "maf", name: "MAF", table: "MAF", afr: "@wb", targetFrom: "table", strength: 0.7, minHits: 10, smooth: 2, show: "curve",
    desc: "AFR error per MAF voltage (closed loop against 14.7 incl. trims) and a suggested MAF curve you can apply.",
  },
  {
    id: "compare", kind: "compare", name: "Compare", by: "rpm", a: { log: "", pull: 1 }, b: { log: "", pull: 2 },
    ch: ["@wb", "@ign", "@knock", "@load", "@vmaf"],
    desc: "Did the change work? Two pulls on top of each other (before / after), lined up by RPM or by time.",
  },
];

/** Ready-made views for "+ New view" (they used to be default tabs). */
export const TEMPLATES: View[] = [
  {
    id: "fueling", kind: "chart", name: "Fueling", desc: "AFR vs target, fuel trims and injectors over time.",
    graphs: [
      { ch: ["@wb", "@afrT"] }, { ch: [AFR_ERR] }, { ch: ["@stft1", "@stft2"] }, { ch: ["@ltft1", "@ltft2"] },
      { ch: ["@ipw", INJ_DUTY] }, { ch: ["@rpm"] }, { ch: ["@load"] }, { ch: ["@tps"] },
    ],
  },
  {
    id: "knock", kind: "chart", name: "Knock & timing", desc: "Ignition, knock retard and temperatures over time.",
    graphs: [{ ch: ["@rpm"] }, { ch: ["@load"] }, { ch: ["@ign"] }, { ch: ["@knock"] }, { ch: ["@tps"] }, { ch: ["@iat", "@ect"] }],
  },
  {
    id: "maf", kind: "chart", name: "MAF signals", desc: "MAF voltage, air mass and load over time; look for saturation at 4.95 V.",
    graphs: [{ ch: ["@vmaf"] }, { ch: ["@maf"] }, { ch: ["@load"] }, { ch: ["@rpm"] }, { ch: ["@wb", "@afrT"] }],
  },
  {
    id: "afr-scatter", kind: "scatter", name: "AFR vs RPM", desc: "AFR against RPM at full throttle, coloured by load.",
    x: "@rpm", y: "@wb", z: "@load", filters: [{ ch: "@tps", op: ">", val: 70 }], visOnly: false,
  },
  {
    id: "maf-hist", kind: "table", name: "AFR error by MAF V", desc: "Mean AFR error per MAF voltage as a histogram table (no suggestion).",
    x: "@vmaf", y: "", z: AFR_ERR, stat: "mean", xBins: range(1, 5, 0.25), yBins: [], filters: [], visOnly: false,
  },
];

// ------------------------------------------------------------------ saved views: migration
/** Layout version of the saved views. 1: map first + 8 built-ins · 2: MAF first · 3: Log first, MAF after Timing. */
export const VIEWS_LAYOUT = 4;

/** The MAF tab as shipped up to layout 3 (an unchanged copy becomes the MAF correction page). */
const OLD_MAF_TABLE: View = {
  id: "maf-table", kind: "table", name: "MAF",
  desc: "Mean AFR error per MAF voltage: shows where the MAF curve reads too high or too low (a wrong curve shifts every fuel cell).",
  x: "@vmaf", y: "", z: AFR_ERR, stat: "mean", xBins: range(1, 5, 0.25), yBins: [], filters: [], visOnly: false,
};

/** The v1 built-ins as they were shipped (an unchanged copy is dropped on upgrade). */
const LEGACY_V1: Record<string, object> = {
  fueling: { ...TEMPLATES[0], name: "Fueling", desc: undefined },
  knock: { ...TEMPLATES[1], name: "Knock & timing", desc: undefined },
  maf: { ...TEMPLATES[2], name: "MAF", desc: undefined },
  "afr-scatter": { ...TEMPLATES[3], name: "AFR vs RPM", desc: undefined },
  "afr-table": { id: "afr-table", kind: "table", name: "AFR by RPM × Load", x: "@load", y: "@rpm", z: "@wb", stat: "mean", xBins: [], yBins: [], filters: [], visOnly: false, axesFrom: "Fuel Injection - Base", minHits: 1 },
};
/** The built-in tabs of layout 3 (before the MAF correction page). */
const DEFAULTS_V3 = (): View[] => DEFAULT_VIEWS.map((v) => (v.kind === "maf" ? OLD_MAF_TABLE : v));
/** v1 names of built-ins that are still built-in (renamed only if the user kept the old name) */
const V1_NAMES: Record<string, string> = { "maf-table": "AFR error by MAF V", "fuel-tune": "Fuel correction", "timing-tune": "Timing correction" };

const stable = (v: unknown): string => {
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + stable(o[k])).join(",") + "}";
  }
  return JSON.stringify(v);
};
export const sameView = (a: unknown, b: unknown) => stable(a) === stable(b);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * Saved views → current layout. Upgrading from v1 drops built-ins the user never changed
 * (they are templates now), renames the remaining built-ins and puts the workflow tabs first.
 * The user's own views and changed built-ins are kept, after the workflow tabs.
 */
export function migrateViews(saved: View[] | null, layout: number): View[] {
  if (!saved) return DEFAULT_VIEWS.map(clone);
  const valid = saved.filter((v) => v && typeof v.name === "string" && typeof v.kind === "string");
  return toLayout4(migrate3(valid, layout), layout);
}

/** Layout 4: the MAF histogram tab becomes the MAF correction page (kept as well if the user changed it). */
function toLayout4(out: View[], layout: number): View[] {
  if (layout >= 4 || out.some((v) => v.kind === "maf")) return out;
  const maf = clone(DEFAULT_VIEWS.find((v) => v.kind === "maf")!);
  const i = out.findIndex((v) => v.id === "maf-table");
  if (i >= 0 && (sameView(out[i], OLD_MAF_TABLE) || sameView(out[i], { ...OLD_MAF_TABLE, name: "AFR error by MAF V" }))) return out.map((v, k) => (k === i ? maf : v));
  if (i >= 0) return [...out.slice(0, i + 1), maf, ...out.slice(i + 1)];
  const after = ["timing-tune", "fuel-tune", "map"].map((id) => out.findIndex((v) => v.id === id)).find((k) => k >= 0) ?? out.length - 1;
  return [...out.slice(0, after + 1), maf, ...out.slice(after + 1)];
}

function migrate3(valid: View[], layout: number): View[] {
  if (layout < 2) {
    let vs = valid.filter((v) => v.kind !== "map" && !(LEGACY_V1[v.id] && sameView(v, LEGACY_V1[v.id])));
    vs = vs.map((v) => {
      const d = DEFAULTS_V3().find((x) => x.id === v.id);
      return d && V1_NAMES[v.id] === v.name ? ({ ...v, name: d.name, desc: d.desc } as View) : v;
    });
    const v3 = DEFAULTS_V3();
    const builtin = v3.map((d) => (d.kind === "map" ? MAP_VIEW : vs.find((v) => v.id === d.id) ?? clone(d)));
    return [...builtin, ...vs.filter((v) => !v3.some((d) => d.id === v.id))];
  }
  let out = valid.map((v) => (v.kind === "map" ? MAP_VIEW : v));
  if (!out.some((v) => v.kind === "map")) out.unshift(MAP_VIEW);
  if (layout < 3) {
    // Log goes first, MAF moves behind Timing (or Fuel)
    out = [MAP_VIEW, ...out.filter((v) => v.kind !== "map")];
    const maf = out.find((v) => v.id === "maf-table");
    if (maf) {
      out = out.filter((v) => v !== maf);
      const after = ["timing-tune", "fuel-tune", "map"].map((id) => out.findIndex((v) => v.id === id)).find((k) => k >= 0) ?? 0;
      out.splice(after + 1, 0, maf);
    }
  }
  return out;
}

export const DEFAULT_CALC: CalcField[] = [
  { name: "Lambda", unit: "λ", expr: "[AFR wideband] / 14.7", decimals: 3 },
];

export const newId = () => Math.random().toString(36).slice(2, 9);

export function blankView(kind: Exclude<ViewKind, "map">, name: string): View {
  if (kind === "compare") return { id: newId(), kind, name, by: "rpm", a: { log: "", pull: 1 }, b: { log: "", pull: 2 }, ch: ["@wb", "@ign", "@knock", "@load"] };
  if (kind === "maf") return { id: newId(), kind, name, table: "MAF", afr: "@wb", targetFrom: "table", strength: 0.7, minHits: 10, smooth: 2, show: "curve" };
  if (kind === "fuel") return { id: newId(), kind, name, table: "Fuel Injection - Base", afr: "@wb", targetFrom: "table", strength: 0.7, minHits: 3, show: "error" };
  if (kind === "timing") return { id: newId(), kind, name, table: "Ignition Timing - Base", knock: "@knock", stat: "mean", strength: 1.1, minHits: 3, show: "knock" };
  if (kind === "chart") return { id: newId(), kind, name, graphs: [{ ch: ["@rpm"] }, { ch: ["@wb", "@afrT"] }] };
  if (kind === "scatter") return { id: newId(), kind, name, x: "@rpm", y: "@load", z: "@wb", filters: [], visOnly: false };
  return { id: newId(), kind, name, x: "@load", y: "@rpm", z: "@wb", stat: "mean", xBins: [], yBins: [], filters: [], visOnly: false, axesFrom: "Fuel Injection - Base", minHits: 1 };
}

/** Readable label for a channel ref, using the log when possible. */
export function refLabel(log: Log | null, ref: string): string {
  if (!ref) return "—";
  const i = resolveCol(log, ref);
  if (i >= 0 && log) return prettyName(log.cols[i].name).name;
  return ref.startsWith("@") ? ref.slice(1) : prettyName(ref).name;
}

/** n evenly spaced "nice" bin centres covering the channel's range. */
export function autoBins(d: number[], n = 12): number[] {
  let lo = Infinity, hi = -Infinity;
  for (const v of d) if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!isFinite(lo)) return [];
  if (hi === lo) return [lo];
  const raw = (hi - lo) / (n - 1);
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * p).find((s) => s >= raw) ?? raw;
  const a = Math.floor(lo / step) * step;
  return range(a, Math.ceil(hi / step) * step, step);
}

export const parseBins = (s: string): number[] =>
  s.split(/[\s,;]+/).map((x) => parseFloat(x)).filter((v) => isFinite(v)).sort((a, b) => a - b);

export const calcColName = (f: CalcField) => `${f.name} (${f.unit || "calc"})`;

/** (Re)compute user calculated fields on `log` from index `from`. Returns errors by field name. */
export function applyCalc(log: Log, fields: CalcField[], from = 0): Record<string, string> {
  const errs: Record<string, string> = {};
  const n = log.t.length;
  // drop columns of fields that no longer exist
  const want = new Set(fields.map(calcColName));
  log.cols = log.cols.filter((c) => !c.calc || want.has(c.name));
  for (const f of fields) {
    const name = calcColName(f);
    try {
      const fn = compile(f.expr, (ref) => {
        const i = resolveCol(log, ref);
        return i >= 0 && log.cols[i].name !== name ? log.cols[i].data : null;
      });
      let c: Col | undefined = log.cols.find((x) => x.name === name);
      let start = from;
      if (!c) { c = { name, data: [], derived: true, calc: true, decimals: f.decimals ?? 2 }; log.cols.push(c); start = 0; }
      c.decimals = f.decimals ?? 2;
      c.data.length = n;
      for (let i = Math.max(0, start - 1); i < n; i++) { const v = fn(i); c.data[i] = isFinite(v) ? v : NaN; }
    } catch (e) {
      errs[f.name] = (e as Error).message;
      log.cols = log.cols.filter((c) => c.name !== name);
    }
  }
  return errs;
}

/** Sample filter for scatter/table views. */
export function viewFilter(log: Log, filters: ViewFilter[]): (i: number) => boolean {
  const fs = filters.map((f) => ({ d: log.cols[resolveCol(log, f.ch)]?.data, op: f.op, v: f.val })).filter((f) => f.d && isFinite(f.v));
  if (!fs.length) return () => true;
  return (i) => fs.every((f) => (f.op === ">" ? f.d![i] > f.v : f.d![i] < f.v));
}

/** Validate an imported views file. */
export function parseViewsFile(text: string): { views: View[]; calc: CalcField[] } {
  const j = JSON.parse(text);
  if (!j || j.format !== "ms41utils-views" || !Array.isArray(j.views)) throw new Error("Not an MS41 Utils views file");
  const views = (j.views as View[]).filter((v) => v && typeof v.name === "string" && ["chart", "scatter", "table", "fuel", "timing", "maf", "compare"].includes(v.kind));
  const calc = Array.isArray(j.calc) ? (j.calc as CalcField[]).filter((c) => c && typeof c.name === "string" && typeof c.expr === "string") : [];
  return { views, calc };
}
export const viewsFile = (views: View[], calc: CalcField[]) =>
  JSON.stringify({ format: "ms41utils-views", version: 1, views: views.filter((v) => v.kind !== "map"), calc }, null, 2);
