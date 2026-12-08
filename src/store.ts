import { create } from "zustand";
import * as api from "./lib/api.ts";
import { changedCells, detectRom, loadDefs, readTable, resolveRom, writeCells, writeSwitch, type CellEdit, type Defs, type Resolved, type TableModel } from "./lib/romdef.ts";
import { buildPollPlan, columnName, decodeParam, paramDecimals, parseLoggerDef, PRESET_NAMES, type LoggerDef, type LParam, type PollPlan } from "./lib/loggerdef.ts";
import { AFR_ERR, COL, csvHeader, csvRows, findCol, logDuration, parseCSV, toCSV, updateDerived, WB_COLUMN, type Log } from "./lib/log.ts";
import { DEFAULT_ALARMS, type AlarmSettings } from "./lib/alarms.ts";
import { DEFAULT_JUMPS, type JumpSettings } from "./lib/changes.ts";
import type { Sel } from "./lib/tableops.ts";
import { DEFAULT_FILTERS, FILTERS_VERSION, upgradeFilters, type DataFilter } from "./lib/filters.ts";
import { DEFAULT_AFR_TARGET, type Grid } from "./lib/tuning.ts";
import { applyCalc, DEFAULT_CALC, DEFAULT_VIEWS, migrateViews, parseViewsFile, viewsFile, VIEWS_LAYOUT, type CalcField, type View } from "./lib/views.ts";
import { DEFAULT_PULL, type PullOpts } from "./lib/pulls.ts";
import { AutoRecTrigger, DEFAULT_AUTOREC, type AutoRecSettings } from "./lib/autorec.ts";

// ------------------------------------------------------------------ persistence
const LS = {
  get: (k: string): string | null => {
    try { return localStorage.getItem("ms41u." + k); } catch { return null; }
  },
  set: (k: string, v: string | null) => {
    try { if (v == null) localStorage.removeItem("ms41u." + k); else localStorage.setItem("ms41u." + k, v); } catch { /* ignore */ }
  },
  json<T>(k: string, d: T): T {
    try { const s = LS.get(k); return s ? (JSON.parse(s) as T) : d; } catch { return d; }
  },
  setJson: (k: string, v: unknown) => LS.set(k, JSON.stringify(v)),
};

// ------------------------------------------------------------------ types
export type Workspace = "tune" | "analyze" | "live" | "compare";
/** One side of the Compare section: a BIN file and a log (path, or the name of an open unsaved log). */
export interface CmpSide { bin: string; log: string }
export type CmpShow = "values" | "afr" | "knock" | "hits";
export interface CmpWs {
  a: CmpSide; b: CmpSide;
  table: string; show: CmpShow; delta: boolean;
  tab: "maps" | "overview" | "pulls";
  knockStat: "min" | "mean"; minHits: number;
  /** Δ column for AFR error / knock / samples: the map change between the BINs, or the change in the log statistic */
  deltaOf: "map" | "log";
  /** table picker: every 2D/3D table instead of only the changed ones */
  allTables: boolean;
}
export const DEFAULT_CMPWS: CmpWs = { a: { bin: "", log: "" }, b: { bin: "", log: "" }, table: "Fuel Injection - Base", show: "values", delta: true, tab: "overview", knockStat: "min", minHits: 3, deltaOf: "map", allTables: false };
export type Screen = "loading" | "first" | "welcome" | "app";
export type Theme = "dark" | "light" | "daylight";
export type Modal = null | "save" | "params" | "settings" | "ports" | "bincompare" | "library" | "notes" | "paramcheck";
export type OvMode = "none" | "trace" | "hits" | "knock" | "afr" | "mean" | "min" | "max";
export interface Filter { ch: string; op: ">" | "<"; val: number }
export interface Overlay {
  mode: OvMode;
  ch: string; // for mean/min/max
  filters: Filter[];
  visOnly: boolean;
}
export interface Toast {
  id: number;
  kind: "info" | "ok" | "warn" | "error";
  title: string;
  body?: string;
  count: number;
  action?: { label: string; run: () => void };
}
export interface Recent { path: string; when: number; info?: string; missing?: boolean }
export interface Settings { alarms: AlarmSettings; jumps: JumpSettings; skipWelcome: boolean; autoRec: AutoRecSettings }
export interface LiveCfg {
  ecuPort: string;
  wbPort: string;
  ecuId: string;
  params: string[]; // param ids
  dtr: boolean;
  rts: boolean;
  windowS: number;
  // ---- display (Live / drive view)
  drive?: boolean;
  mapTable?: string;
  mapMode?: "values" | "hits" | "knock" | "afr" | "afrErr";
  /** samples per cell that count as "covered" */
  hitTarget?: number;
  /** tile keys: built-in ids or "ch:<column name>" */
  driveTiles?: string[];
  /** tiles of the normal Live view */
  rowTiles?: string[];
  tileSize?: "s" | "m" | "l";
  /** drive view tile panel width (px, tiles right) / height (px, tiles below) */
  tilesW?: number;
  tilesH?: number;
  tilesPos?: "auto" | "right" | "bottom";
  /** Live view map width */
  mapW?: "s" | "m" | "l";
  /** drive view: chart under the map, and its height (px) */
  driveChart?: boolean;
  driveChartH?: number;
  /** light mode: big value tiles only (no chart, no map), screen updated 4×/s — for battery */
  lite?: boolean;
}
export type ConnState = "off" | "connecting" | "connected" | "error";
export interface LiveState {
  running: boolean;
  conn: ConnState;
  wbState: "off" | "waiting" | "ok" | "error";
  ident: string;
  msgs: (api.LiveStatus & { at: number })[];
  params: LParam[];
  plan: PollPlan | null;
  hasWb: boolean;
  ecuPort: string | null;
  buffer: Log | null;
  recording: boolean;
  recIdx: number | null;
  recStart: number;
  pendingRecord: boolean;
  attempts: number;
  rate: number;
  /** single failed polls that recovered (since connect) */
  glitches: number;
  /** 0 none · 1 cable found · 2 bytes echo · 3 ECU answers · 4 logging */
  step: number;
  stepFail: number | null;
  hint: string;
  lastError: string;
  follow: boolean;
  hideAlarmUntil: number;
  /** connected to the simulator (DEMO-ECU / DEMO-AEM) */
  demo: boolean;
  /** the running recording was started by auto-record */
  autoRec: boolean;
}
/** Copied cells of a table with their positions; `tsv` is what went to the system clipboard. */
export interface CellClip { table: string; sx: number; sy: number; cells: CellEdit[]; tsv: string; from: string }
export type BinLink = { bin: string; how: "recorded" | "manual" };
interface Session { binPath: string; logPaths: string[]; workspace: Workspace; table: string; when: number }
/** A second BIN to compare the current one with (BIN compare). */
export interface CmpBin { bin: Uint8Array; path: string; romMatch: boolean }

interface State {
  screen: Screen;
  workspace: Workspace;
  /** Compare section: the two sides and what is shown */
  cmpWs: CmpWs;
  setCmpWs: (p: Partial<CmpWs>) => void;
  /** log (path or name) → the BIN it was driven on, when chosen by hand in a correction page */
  logBase: Record<string, string>;
  setLogBase: (log: string, bin: string) => void;
  theme: Theme;
  /** whole-UI zoom factor, 1 = 100 % */
  uiScale: number;
  /** Live fullscreen: window fullscreen, app chrome hidden */
  fullscreen: boolean;
  setFullscreen: (on: boolean) => void;
  modal: Modal;
  settings: Settings;
  toasts: Toast[];
  recent: { roms: Recent[]; logs: Recent[] };
  welcome: { session: Session | null; edits: number; missing: string[] };
  setWorkspace: (w: Workspace) => void;
  setTheme: (t: Theme) => void;
  setUiScale: (f: number) => void;
  setModal: (m: Modal) => void;
  setSettings: (p: Partial<Settings>) => void;
  notify: (kind: Toast["kind"], title: string, body?: string, action?: Toast["action"]) => void;
  dismiss: (id: number) => void;
  /** compatibility: plain status text → toast */
  setStatus: (s: string) => void;
  continueSession: (withEdits: boolean) => Promise<void>;
  startFresh: () => void;
  // ---- ROM
  defs: Defs | null;
  defPath: string;
  resolved: Resolved | null;
  romId: string;
  romHits: string[];
  tableNames: string[];
  bin: Uint8Array | null;
  binOrig: Uint8Array | null;
  binPath: string;
  undo: { bin: Uint8Array; label: string }[];
  redo: { bin: Uint8Array; label: string }[];
  colMajor: boolean;
  sel: string;
  model: TableModel | null;
  origModel: TableModel | null;
  changed: Set<number>;
  selection: Sel | null;
  /** cells copied with their position (Ctrl C in Tune or an Analyze map): Ctrl V in Tune puts them back at the same cells */
  cellClip: CellClip | null;
  setCellClip: (c: CellClip | null) => void;
  diffView: boolean;
  mafCurve: boolean;
  /** diff / compare views show Δ in % of the other value instead of absolute */
  diffPct: boolean;
  // ---- BIN compare
  cmp: CmpBin | null;
  /** current table read from the compare BIN */
  cmpModel: TableModel | null;
  /** cells of the current table that differ from the compare BIN */
  cmpChanged: Set<number>;
  /** Tune grid shows Δ vs the compare BIN */
  cmpView: boolean;
  openCompareBin: (path: string) => Promise<void>;
  closeCompare: () => void;
  setCmpView: (v: boolean) => void;
  /** copy a table's bytes from the compare BIN into the current BIN (undoable) */
  takeFromCompare: (name?: string) => void;
  // ---- favorites
  favorites: string[];
  toggleFavorite: (name: string) => void;
  loadDef: (path: string) => Promise<void>;
  openBin: (path: string) => Promise<void>;
  /** close the open BIN (asks first when it has unsaved edits); also ends a BIN compare */
  closeBin: () => Promise<void>;
  setRom: (id: string) => void;
  selectTable: (name: string) => void;
  setColMajor: (v: boolean) => void;
  setSelection: (s: Sel | null) => void;
  setDiffView: (v: boolean) => void;
  setMafCurve: (v: boolean) => void;
  setDiffPct: (v: boolean) => void;
  applyEdits: (edits: CellEdit[], label: string) => void;
  setSwitchState: (i: number) => void;
  revertTable: (name?: string) => void;
  revertCells: (cells: Set<number>) => void;
  doUndo: () => void;
  doRedo: () => void;
  hasEdits: () => boolean;
  writeBin: (path: string) => Promise<void>;
  saveBinAs: () => Promise<void>;
  modifiedTables: () => string[];
  // ---- logs
  logs: Log[];
  logIdx: number;
  logRev: number;
  cursor: number;
  pinned: boolean;
  view: [number, number] | null;
  /** channels of the Log chart (flat; = laneGroups.flat()) */
  channels: string[];
  /** Log chart lanes: channels in one group share a lane (and a scale when the unit is the same) */
  laneGroups: string[][];
  setLaneGroups: (g: string[][]) => void;
  removeLane: (k: number) => void;
  /** move series `j` of lane `k` into its own lane below */
  splitLane: (k: number, j: number) => void;
  /** put the channels of lane `from` into lane `to` */
  mergeLanes: (from: number, to: number) => void;
  /** Log chart lane heights by lane (channel names joined with "|") */
  laneHeights: Record<string, number>;
  setLaneHeight: (key: string, h: number | null) => void;
  /** Log view: share of the width the chart gets next to the map (0.25 … 0.75) */
  logSplit: number;
  setLogSplit: (f: number) => void;
  wbLag: number;
  ov: Overlay;
  /** Tune has its own "Log on map" (default Off); Analyze uses `ov` */
  tuneOv: OvMode;
  setTuneOv: (m: OvMode) => void;
  axMap: Record<string, { x: string; y: string }>;
  openLogs: (paths: string[]) => Promise<void>;
  selectLog: (i: number) => void;
  closeLog: (i: number) => void;
  /** close every log except `i` (asks before dropping unsaved recordings) */
  closeOtherLogs: (i: number) => Promise<void>;
  setCursor: (i: number, pin?: boolean) => void;
  setPinned: (v: boolean) => void;
  setView: (v: [number, number] | null) => void;
  toggleChannel: (name: string) => void;
  defaultChannels: () => void;
  setWbLag: (n: number) => void;
  setOv: (p: Partial<Overlay>) => void;
  setAxMap: (table: string, m: { x: string; y: string }) => void;
  /** save as CSV; with `path` it writes there without asking */
  saveLog: (i: number, path?: string) => Promise<boolean>;
  // ---- saved views (Analyze)
  views: View[];
  viewId: string;
  calcFields: CalcField[];
  calcErrs: Record<string, string>;
  setViewId: (id: string) => void;
  saveView: (v: View) => void;
  removeView: (id: string) => void;
  moveView: (id: string, dir: -1 | 1) => void;
  resetViews: () => void;
  setCalcFields: (f: CalcField[]) => void;
  /** Log view: show the map panel next to the chart */
  logMap: boolean;
  setLogMap: (v: boolean) => void;
  /** charts: a dot per sample */
  showDots: boolean;
  setShowDots: (v: boolean) => void;
  /** Log view: samples table instead of "other channels at cursor" */
  sampleTable: boolean;
  setSampleTable: (v: boolean) => void;
  // ---- pulls
  pullOpts: PullOpts;
  setPullOpts: (p: Partial<PullOpts>) => void;
  pullPanel: boolean;
  setPullPanel: (v: boolean) => void;
  exportViews: () => Promise<void>;
  importViews: () => Promise<void>;
  // ---- data filters + AFR target (Analyze)
  dataFilters: DataFilter[];
  filtersOn: boolean;
  filterPanel: boolean;
  setDataFilters: (f: DataFilter[]) => void;
  setFiltersOn: (v: boolean) => void;
  setFilterPanel: (v: boolean) => void;
  afrTarget: Grid;
  setAfrTarget: (g: Grid | null) => void;
  // ---- logger
  ldef: LoggerDef | null;
  ldefPath: string;
  live: LiveState;
  liveCfg: LiveCfg;
  loadLoggerDef: (path: string) => Promise<void>;
  setLiveCfg: (p: Partial<LiveCfg>) => void;
  /** set the logged parameters; restarts a running session so they apply now. `show` = column names to add to the chart */
  applyLiveParams: (ids: string[], show?: { chart?: string[] }) => Promise<void>;
  /** ECU parameters of the current ECU id that can be logged but are not in the list */
  unloggedParams: () => LParam[];
  setLive: (p: Partial<LiveState>) => void;
  /** params: poll these ids instead of liveCfg.params · noWb: skip the wideband · quiet: leave chart channels alone */
  connect: (opts?: { wbOnly?: boolean; record?: boolean; demo?: boolean; params?: string[]; noWb?: boolean; quiet?: boolean }) => Promise<void>;
  // ---- library (log + BIN folders)
  libDirs: { logs: string; bins: string };
  setLibDirs: (p: Partial<{ logs: string; bins: string }>) => void;
  /** log path → BIN it was recorded with (recorded in the app, or chosen by hand) */
  binLinks: Record<string, BinLink>;
  setBinLink: (logPath: string, bin: string | null) => void;
  disconnect: () => Promise<void>;
  retry: () => Promise<void>;
  /** `preSec`: also take the last seconds from the live buffer (auto-record) */
  startRecording: (opts?: { preSec?: number; auto?: boolean }) => void;
  stopRecording: () => void;
  toggleRecording: () => void;
  markLog: (label?: string) => void;
  pushSample: (s: api.LiveSample) => void;
  pushStatus: (s: api.LiveStatus) => void;
  setIdent: (s: string) => void;
}

const MAX_UNDO = 300;
const BUFFER_MAX = 4000;
let toastId = 1;

const freshLive = (): LiveState => ({
  running: false, conn: "off", wbState: "off", ident: "", msgs: [], params: [], plan: null, hasWb: false, ecuPort: null,
  buffer: null, recording: false, recIdx: null, recStart: 0, pendingRecord: false, attempts: 0, rate: 0, glitches: 0,
  step: 0, stepFail: null, hint: "", lastError: "", follow: true, hideAlarmUntil: 0, demo: false, autoRec: false,
});
const autoRec = new AutoRecTrigger();

const emptyLog = (name: string, params: LParam[], wb: boolean, live: boolean): Log => {
  const log: Log = {
    name,
    t: [],
    cols: [
      ...params.map((p) => ({ name: columnName(p), data: [] as number[], decimals: paramDecimals(p) })),
      ...(wb ? [{ name: WB_COLUMN, data: [] as number[], decimals: 2 }] : []),
    ],
    base: 0,
    live,
    markers: [],
  };
  log.base = log.cols.length;
  return log;
};

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** Saved views (migrated to the current layout); built-in views added in later versions are appended once. */
function initViews(): View[] {
  const saved = LS.json<View[] | null>("views", null);
  const layout = +(LS.get("viewsLayout") || (saved ? 1 : VIEWS_LAYOUT));
  const builtinIds = DEFAULT_VIEWS.map((v) => v.id);
  const views = migrateViews(saved, layout);
  const seen = new Set(LS.json<string[]>("builtinsSeen", layout < 2 ? builtinIds : []));
  const fresh = DEFAULT_VIEWS.filter((v) => !seen.has(v.id) && !views.some((x) => x.id === v.id));
  LS.setJson("builtinsSeen", builtinIds);
  const out = [...views, ...fresh];
  if (saved && layout < VIEWS_LAYOUT) { LS.setJson("views", out); LS.set("viewsLayout", String(VIEWS_LAYOUT)); }
  return out;
}

export const useStore = create<State>((set, get) => {
  const recompute = (patch: Partial<State> = {}) => {
    const s = { ...get(), ...patch };
    let model: TableModel | null = null;
    let origModel: TableModel | null = null;
    let changed = new Set<number>();
    let cmpModel: TableModel | null = null;
    let cmpChanged = new Set<number>();
    if (s.resolved && s.bin && s.sel) {
      const t = s.resolved.tables.get(s.sel);
      if (t) {
        model = readTable(t, s.bin, s.colMajor);
        if (s.binOrig) {
          changed = changedCells(model, s.bin, s.binOrig);
          origModel = changed.size ? readTable(t, s.binOrig, s.colMajor) : model;
        }
        if (s.cmp && s.cmp.bin.length === s.bin.length) {
          cmpChanged = changedCells(model, s.bin, s.cmp.bin);
          cmpModel = readTable(t, s.cmp.bin, s.colMajor);
        }
      }
    }
    set({ ...patch, model, origModel, changed, cmpModel, cmpChanged });
  };

  const persistSession = () => {
    const s = get();
    if (!s.binPath || s.screen !== "app") return;
    const sess: Session = { binPath: s.binPath, logPaths: s.logs.filter((l) => l.path && !l.unsaved).map((l) => l.path!), workspace: s.workspace, table: s.sel, when: Date.now() };
    LS.setJson("session", sess);
  };
  const persistEdits = () => {
    const { bin, binOrig, binPath } = get();
    if (!bin || !binOrig) return;
    const diff: [number, number][] = [];
    for (let i = 0; i < bin.length; i++) if (bin[i] !== binOrig[i]) diff.push([i, bin[i]]);
    LS.setJson("edits", diff.length ? { binPath, diff } : null);
    if (!diff.length) LS.set("edits", null);
  };
  const addRecent = (kind: "roms" | "logs", path: string, info?: string) => {
    const r = get().recent;
    const list = [{ path, when: Date.now(), info }, ...r[kind].filter((x) => x.path.toLowerCase() !== path.toLowerCase())].slice(0, 8);
    const recent = { ...r, [kind]: list };
    LS.setJson("recent", recent);
    set({ recent });
  };

  const pickRom = (defs: Defs, bin: Uint8Array | null) => {
    const hits = bin ? detectRom(defs, bin) : [];
    return { hits, id: hits[0] || "" };
  };

  const applyRom = (id: string, patch: Partial<State> = {}) => {
    const s = { ...get(), ...patch };
    if (!s.defs || !id) return recompute({ ...patch, romId: id, resolved: null, tableNames: [] });
    const resolved = resolveRom(s.defs, id);
    const tableNames = [...resolved.tables.keys()].filter((n) => {
      const a = resolved.tables.get(n)!.attrs;
      return a.storageaddress && a.type;
    });
    const sel = tableNames.includes(s.sel) ? s.sel : tableNames.find((n) => n === "Ignition Timing - Base") || tableNames[0] || "";
    recompute({ ...patch, romId: id, resolved, tableNames, sel, selection: null });
  };

  const curLog = () => get().logs[get().logIdx] || null;
  /** derived channels + user calculated fields */
  const derive = (log: Log, from = 0, lag = get().wbLag) => {
    updateDerived(log, lag, from);
    return applyCalc(log, get().calcFields, from);
  };
  const persistViews = () => { LS.setJson("views", get().views); LS.set("viewsLayout", String(VIEWS_LAYOUT)); };
  const pushEdit = (bin: Uint8Array, label: string, newBin: Uint8Array) => {
    recompute({ bin: newBin, undo: [...get().undo, { bin, label }].slice(-MAX_UNDO), redo: [] });
    persistEdits();
  };

  const settings0 = LS.json<Settings>("settings", { alarms: DEFAULT_ALARMS, jumps: DEFAULT_JUMPS, skipWelcome: false, autoRec: DEFAULT_AUTOREC });

  return {
    screen: "loading",
    workspace: (LS.get("workspace") as Workspace) || "tune",
    cmpWs: { ...DEFAULT_CMPWS, ...LS.json<Partial<CmpWs>>("cmpWs", {}) },
    setCmpWs(p) { const cmpWs = { ...get().cmpWs, ...p }; LS.setJson("cmpWs", cmpWs); set({ cmpWs }); },
    logBase: LS.json<Record<string, string>>("logBase", {}),
    setLogBase(log, bin) { const logBase = { ...get().logBase }; if (bin) logBase[log] = bin; else delete logBase[log]; LS.setJson("logBase", logBase); set({ logBase }); },
    theme: (LS.get("theme") as Theme) || "dark",
    uiScale: clampScale(parseFloat(LS.get("uiScale") || "1")),
    fullscreen: false,
    setFullscreen(on) {
      if (on === get().fullscreen) return;
      set({ fullscreen: on });
      api.setFullscreen(on).finally(() => setTimeout(() => window.dispatchEvent(new Event("ms41-theme")), 80));
    },
    modal: null,
    settings: { alarms: { ...DEFAULT_ALARMS, ...settings0.alarms }, jumps: { ...DEFAULT_JUMPS, ...settings0.jumps }, skipWelcome: !!settings0.skipWelcome, autoRec: { ...DEFAULT_AUTOREC, ...settings0.autoRec } },
    toasts: [],
    recent: LS.json("recent", { roms: [], logs: [] }),
    welcome: { session: null, edits: 0, missing: [] },

    setWorkspace(w) {
      LS.set("workspace", w);
      set({ workspace: w });
      persistSession();
    },
    setTheme(theme) {
      LS.set("theme", theme);
      document.documentElement.dataset.theme = theme;
      set({ theme });
      window.dispatchEvent(new Event("ms41-theme"));
    },
    setUiScale(f) {
      const uiScale = clampScale(f);
      LS.set("uiScale", String(uiScale));
      set({ uiScale });
      applyUiScale(uiScale);
    },
    setModal: (modal) => set({ modal }),
    setSettings(p) {
      const settings = { ...get().settings, ...p };
      LS.setJson("settings", settings);
      set({ settings });
    },
    notify(kind, title, body, action) {
      const ts = get().toasts;
      const same = ts.find((t) => t.title === title && t.kind === kind);
      if (same) return set({ toasts: ts.map((t) => (t === same ? { ...t, count: t.count + 1, body: body ?? t.body, id: toastId++ } : t)) });
      set({ toasts: [...ts, { id: toastId++, kind, title, body, count: 1, action }].slice(-3) });
    },
    dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
    setStatus(s) {
      const err = /^⚠/.test(s);
      get().notify(err ? "error" : "info", s.replace(/^⚠\s*/, ""));
    },

    async continueSession(withEdits) {
      const w = get().welcome.session;
      if (!w) return set({ screen: "first" });
      const missing = new Set(get().welcome.missing);
      if (!missing.has(w.binPath)) {
        await get().openBin(w.binPath);
        const e = LS.json<{ binPath: string; diff: [number, number][] } | null>("edits", null);
        if (withEdits && e && e.binPath === w.binPath && get().bin) {
          const nb = get().bin!.slice();
          for (const [o, b] of e.diff) if (o < nb.length) nb[o] = b;
          pushEdit(get().bin!, "Restored unsaved edits", nb);
        } else if (!withEdits) LS.set("edits", null);
      }
      const logs = w.logPaths.filter((p) => !missing.has(p));
      if (logs.length) await get().openLogs(logs);
      if (w.table && get().tableNames.includes(w.table)) get().selectTable(w.table);
      const cp = LS.get("cmpPath");
      if (cp && get().bin) { try { await get().openCompareBin(cp); } catch { LS.set("cmpPath", null); } }
      set({ screen: "app", workspace: w.workspace || "tune" });
    },
    startFresh: () => set({ screen: get().bin ? "app" : "first" }),

    // ---------------------------------------------------------------- ROM
    defs: null,
    defPath: "",
    resolved: null,
    romId: "",
    romHits: [],
    tableNames: [],
    bin: null,
    binOrig: null,
    binPath: "",
    undo: [],
    redo: [],
    colMajor: false,
    sel: "",
    model: null,
    origModel: null,
    changed: new Set(),
    selection: null,
    cellClip: null,
    setCellClip: (cellClip) => set({ cellClip }),
    diffView: false,
    mafCurve: true,
    diffPct: LS.get("diffPct") === "1",
    cmp: null,
    cmpModel: null,
    cmpChanged: new Set(),
    cmpView: false,
    favorites: LS.json<string[]>("favorites", []),
    toggleFavorite(name) {
      const f = get().favorites;
      const favorites = f.includes(name) ? f.filter((x) => x !== name) : [...f, name];
      LS.setJson("favorites", favorites);
      set({ favorites });
    },
    async openCompareBin(path) {
      const { bin, defs, romId } = get();
      if (!bin) return get().notify("info", "Open your BIN first");
      if (path.toLowerCase() === get().binPath.toLowerCase()) return get().notify("info", "That's the BIN you have open", "Pick another file (e.g. an older version of your tune).");
      const cb = await api.readFile(path);
      if (cb.length !== bin.length) return get().notify("error", "Can't compare these files", `${api.baseName(path)} is ${cb.length} bytes, your BIN is ${bin.length} bytes.`);
      const romMatch = !defs || !romId || detectRom(defs, cb).includes(romId);
      recompute({ cmp: { bin: cb, path, romMatch }, cmpView: true, diffView: false });
      LS.set("cmpPath", path);
      if (!romMatch) get().notify("warn", "Different ROM id", `${api.baseName(path)} doesn't match ${romId}. Tables are read with the ${romId} definition, so the comparison may be wrong.`);
    },
    closeCompare() { LS.set("cmpPath", null); recompute({ cmp: null, cmpView: false }); },
    setCmpView: (cmpView) => set({ cmpView, ...(cmpView ? { diffView: false } : {}) }),
    takeFromCompare(name) {
      const { bin, cmp, resolved, colMajor } = get();
      const n = name || get().sel;
      if (!bin || !cmp || !resolved || !n) return;
      const model = readTable(resolved.tables.get(n)!, bin, colMajor);
      const len = model.storage ? model.sx * model.sy * model.storage.width : model.rawBytes?.length || 0;
      const a = model.storage ? model.storage.address : model.address ?? 0;
      if (!len) return;
      const nb = bin.slice();
      nb.set(cmp.bin.subarray(a, a + len), a);
      pushEdit(bin, `${n} from ${api.baseName(cmp.path)}`, nb);
    },

    async loadDef(path) {
      const txt = api.decodeText(await api.readFile(path));
      const defs = loadDefs(txt);
      LS.set("defPath", path);
      const { hits, id } = pickRom(defs, get().bin);
      applyRom(id, { defs, defPath: path, romHits: hits });
    },

    async openBin(path) {
      const bin = await api.readFile(path);
      LS.set("binPath", path);
      const patch: Partial<State> = { bin, binOrig: bin.slice(), binPath: path, undo: [], redo: [], screen: "app" };
      const c = get().cmp;
      if (c && (c.bin.length !== bin.length || c.path.toLowerCase() === path.toLowerCase())) Object.assign(patch, { cmp: null, cmpView: false });
      const defs = get().defs;
      if (defs) {
        const { hits, id } = pickRom(defs, bin);
        patch.romHits = hits;
        applyRom(id, patch);
        if (!hits.length) get().notify("warn", "No ROM id in the definition matches this BIN", "Pick one in the ROM menu — only if you are sure.");
      } else recompute(patch);
      addRecent("roms", path, get().romId ? `${get().romId}${get().defs?.byId[get().romId]?.info.submodel ? " — " + get().defs!.byId[get().romId].info.submodel : ""}` : undefined);
      persistSession();
    },

    async closeBin() {
      const { bin, binOrig, binPath } = get();
      if (!bin) return;
      let edited = 0;
      if (binOrig) for (let i = 0; i < bin.length; i++) if (bin[i] !== binOrig[i]) edited++;
      if (edited && !(await api.confirmDialog(`${api.baseName(binPath)} has unsaved edits (${edited} byte${edited === 1 ? "" : "s"}). Close it anyway?

Use Save a copy first to keep them.`, "Close BIN"))) return;
      LS.set("binPath", null);
      LS.set("edits", null);
      LS.set("cmpPath", null);
      LS.set("session", null);
      recompute({ bin: null, binOrig: null, binPath: "", undo: [], redo: [], cmp: null, cmpView: false, diffView: false, selection: null });
      get().notify("ok", `Closed ${api.baseName(binPath)}`, "Open another BIN from the ROM menu (Ctrl O).");
    },
    setRom: (id) => applyRom(id),
    selectTable: (name) => {
      recompute({ sel: name, selection: null });
      persistSession();
    },
    setColMajor: (v) => recompute({ colMajor: v }),
    setSelection: (selection) => set({ selection }),
    setDiffView: (diffView) => set({ diffView, ...(diffView ? { cmpView: false } : {}) }),
    setMafCurve: (mafCurve) => set({ mafCurve }),
    setDiffPct: (diffPct) => { LS.set("diffPct", diffPct ? "1" : "0"); set({ diffPct }); },

    applyEdits(edits, label) {
      const { bin, model } = get();
      if (!bin || !model || !edits.length) return;
      const r = writeCells(bin, model, edits);
      if (r.bin.length === bin.length && r.bin.every((b, i) => b === bin[i])) return; // nothing changes: no undo step
      pushEdit(bin, label, r.bin);
      if (r.clamped) get().notify("warn", `${r.clamped} cell${r.clamped > 1 ? "s" : ""} clamped to the storage range`, `${label}: the value can't be stored exactly in this table.`);
    },
    setSwitchState(i) {
      const { bin, model } = get();
      if (!bin || !model || model.kind !== "switch") return;
      pushEdit(bin, `Switch ${model.name}`, writeSwitch(bin, model, i));
    },
    revertTable(name) {
      const { bin, binOrig, resolved, colMajor } = get();
      const n = name || get().sel;
      if (!bin || !binOrig || !resolved || !n) return;
      const model = readTable(resolved.tables.get(n)!, bin, colMajor);
      const nb = bin.slice();
      const len = model.storage ? model.sx * model.sy * model.storage.width : model.rawBytes?.length || 0;
      const a = model.storage ? model.storage.address : model.address ?? 0;
      nb.set(binOrig.subarray(a, a + len), a);
      pushEdit(bin, `Revert ${n}`, nb);
    },
    revertCells(cells) {
      const { bin, binOrig, model, origModel } = get();
      if (!bin || !binOrig || !model || !origModel || !cells.size) return;
      const edits = [...cells].map((k) => ({ x: k % model.sx, y: Math.floor(k / model.sx), v: origModel.values[k] }));
      const r = writeCells(bin, model, edits);
      // write exact original bytes (no re-quantisation)
      if (model.storage) for (const e of edits) {
        const k = model.kind === "2D" ? e.x : model.colMajor ? e.x * model.sy + e.y : e.y * model.sx + e.x;
        const o = model.storage.address + k * model.storage.width;
        for (let b = 0; b < model.storage.width; b++) r.bin[o + b] = binOrig[o + b];
      }
      pushEdit(bin, `Revert ${cells.size} cell(s)`, r.bin);
    },
    doUndo() {
      const { undo, bin } = get();
      const last = undo[undo.length - 1];
      if (!last || !bin) return;
      recompute({ bin: last.bin, undo: undo.slice(0, -1), redo: [...get().redo, { bin, label: last.label }] });
      persistEdits();
      get().notify("info", `Undo: ${last.label}`);
    },
    doRedo() {
      const { redo, bin } = get();
      const last = redo[redo.length - 1];
      if (!last || !bin) return;
      recompute({ bin: last.bin, redo: redo.slice(0, -1), undo: [...get().undo, { bin, label: last.label }] });
      persistEdits();
      get().notify("info", `Redo: ${last.label}`);
    },
    hasEdits() {
      const { bin, binOrig } = get();
      if (!bin || !binOrig) return false;
      for (let i = 0; i < bin.length; i++) if (bin[i] !== binOrig[i]) return true;
      return false;
    },
    modifiedTables() {
      const { resolved, bin, binOrig, tableNames, colMajor } = get();
      if (!resolved || !bin || !binOrig || !get().hasEdits()) return [];
      return tableNames.filter((n) => {
        const m = readTable(resolved.tables.get(n)!, bin, colMajor);
        return m.kind !== "error" && changedCells(m, bin, binOrig).size > 0;
      });
    },
    async writeBin(path) {
      const { bin } = get();
      if (!bin) return;
      await api.writeFile(path, bin);
      const mods = get().modifiedTables();
      // the saved copy becomes the new baseline
      set({ binOrig: bin.slice(), binPath: path });
      recompute();
      LS.set("edits", null);
      LS.set("binPath", path);
      addRecent("roms", path, get().romId);
      persistSession();
      get().notify("ok", `Saved ${api.baseName(path)}`, `${mods.length} table${mods.length === 1 ? "" : "s"} changed. Flash it with your usual tool — checksums are not touched.`);
    },
    async saveBinAs() {
      const { bin, binPath } = get();
      if (!bin) return;
      const p = await api.pickSave("Save BIN as…", binPath.replace(/(\.bin)?$/i, "_mod.bin"), ["bin"]);
      if (!p) return;
      if (p.toLowerCase() === binPath.toLowerCase() && !(await api.confirmDialog("Overwrite the ORIGINAL bin file? Keeping a copy of the original is strongly recommended.")))
        return;
      await get().writeBin(p);
    },

    // ---------------------------------------------------------------- logs
    logs: [],
    logIdx: -1,
    logRev: 0,
    cursor: 0,
    pinned: false,
    view: null,
    channels: LS.json<string[][] | null>("lanes", null)?.flat() ?? LS.json<string[]>("channels", []),
    laneGroups: LS.json<string[][] | null>("lanes", null) ?? LS.json<string[]>("channels", []).map((c) => [c]),
    setLaneGroups(g) {
      const laneGroups = g.map((x) => [...new Set(x)]).filter((x) => x.length);
      LS.setJson("lanes", laneGroups);
      LS.setJson("channels", laneGroups.flat());
      set({ laneGroups, channels: laneGroups.flat() });
    },
    laneHeights: LS.json<Record<string, number>>("laneHeights", {}),
    setLaneHeight(key, h) {
      const laneHeights = { ...get().laneHeights };
      if (h == null) delete laneHeights[key]; else laneHeights[key] = Math.round(h);
      LS.setJson("laneHeights", laneHeights);
      set({ laneHeights });
    },
    logSplit: +(LS.get("logSplit") || 0.47),
    setLogSplit(f) { const logSplit = Math.max(0.25, Math.min(0.75, f)); LS.set("logSplit", logSplit.toFixed(3)); set({ logSplit }); },
    removeLane(k) { get().setLaneGroups(get().laneGroups.filter((_, i) => i !== k)); },
    splitLane(k, j) {
      const g = get().laneGroups.map((x) => [...x]);
      if (!g[k] || g[k].length < 2) return;
      const [name] = g[k].splice(j, 1);
      g.splice(k + 1, 0, [name]);
      get().setLaneGroups(g);
    },
    mergeLanes(from, to) {
      const g = get().laneGroups.map((x) => [...x]);
      if (from === to || !g[from] || !g[to]) return;
      g[to].push(...g[from]);
      get().setLaneGroups(g.filter((_, i) => i !== from));
    },
    wbLag: +(LS.get("wbLag") || 1),
    ov: { mode: "trace", ch: "", filters: [], visOnly: true },
    tuneOv: "none",
    setTuneOv: (tuneOv) => set({ tuneOv }),
    axMap: {},

    async openLogs(paths) {
      for (const p of paths) {
        const b = await api.readFile(p);
        const log = parseCSV(api.decodeLogText(b), api.baseName(p));
        log.path = p;
        derive(log);
        set({ logs: [...get().logs, log], screen: get().bin ? "app" : get().screen });
        get().selectLog(get().logs.length - 1);
        addRecent("logs", p, `${logDuration(log).toFixed(1)} s · ${log.t.length} samples`);
      }
      persistSession();
    },
    selectLog(i) {
      const log = get().logs[i];
      if (!log) return set({ logIdx: -1 });
      set({ logIdx: i, cursor: 0, pinned: false, view: [log.t[0] ?? 0, log.t[log.t.length - 1] ?? 1], logRev: get().logRev + 1 });
      if (!get().channels.some((c) => log.cols.some((x) => x.name === c))) get().defaultChannels();
    },
    closeLog(i) {
      // a crash copy outlives a plain close (no confirm there), so it's offered once more at
      // the next start; closing it after that recovery discards it for good
      const closing = get().logs[i];
      if (closing && (closing.recovered || !closing.t.length)) dropRecovery(closing);
      const logs = get().logs.filter((_, k) => k !== i);
      const live = get().live;
      set({ logs, live: { ...live, recIdx: live.recIdx === i ? null : live.recIdx !== null && live.recIdx > i ? live.recIdx - 1 : live.recIdx } });
      get().selectLog(Math.min(i, logs.length - 1));
      persistSession();
    },
    async closeOtherLogs(i) {
      const keep = get().logs[i];
      if (!keep) return;
      const others = get().logs.filter((l, k) => k !== i && !l.live);
      const unsaved = others.filter((l) => l.unsaved);
      if (unsaved.length && !(await api.confirmDialog(`${unsaved.length} of them ${unsaved.length === 1 ? "is a recording that isn't" : "are recordings that aren't"} saved. Close anyway?`, "Close other logs"))) return;
      const logs = get().logs.filter((l) => l === keep || l.live);
      const live = get().live;
      const recLog = live.recIdx != null ? get().logs[live.recIdx] : null;
      set({ logs, live: { ...live, recIdx: recLog ? logs.indexOf(recLog) : null } });
      get().selectLog(logs.indexOf(keep));
      persistSession();
      get().notify("ok", `Closed ${others.length} log${others.length === 1 ? "" : "s"}`, keep.name);
    },
    setCursor: (i, pin) => set(pin === undefined ? { cursor: i } : { cursor: i, pinned: pin }),
    setPinned: (pinned) => set({ pinned }),
    setView: (view) => set({ view }),
    toggleChannel(name) {
      const g = get().laneGroups;
      get().setLaneGroups(g.some((x) => x.includes(name)) ? g.map((x) => x.filter((n) => n !== name)) : [...g, [name]]);
    },
    defaultChannels() {
      const log = curLog() || get().live.buffer;
      if (!log) return;
      const out: string[] = [];
      for (const k of ["rpm", "load", "tps", "ign", "knock", "wb", "vmaf"] as (keyof typeof COL)[]) {
        const i = findCol(log, k);
        if (i >= 0 && !out.includes(log.cols[i].name)) out.push(log.cols[i].name);
      }
      if (log.cols.some((c) => c.name === AFR_ERR)) out.push(AFR_ERR);
      // AFR target shares the wideband lane
      const tg = findCol(log, "afrT"), wbI = findCol(log, "wb");
      const groups = out.map((n) => (wbI >= 0 && tg >= 0 && n === log.cols[wbI].name ? [n, log.cols[tg].name] : [n]));
      get().setLaneGroups(groups);
    },
    setWbLag(n) {
      LS.set("wbLag", String(n));
      for (const l of get().logs) derive(l, 0, n);
      set({ wbLag: n, logRev: get().logRev + 1 });
    },
    setOv: (p) => set({ ov: { ...get().ov, ...p } }),
    setAxMap: (table, m) => set({ axMap: { ...get().axMap, [table]: m } }),
    async saveLog(i, path) {
      const log = get().logs[i];
      if (!log) return false;
      const base = get().binPath ? api.dirName(get().binPath) : "";
      const name = log.path ? api.baseName(log.path) : log.demo ? `${log.name.replace(/\.csv$/i, "")}.csv` : `romraiderlog_${log.name.replace(/^live_/, "").replace(/\.csv$/i, "")}.csv`;
      const dir = get().libDirs.logs;
      const p = path ?? await api.pickSave("Save log as CSV", api.joinPath(api.lastDir("log") || dir || base, name), ["csv"]);
      if (!p) return false;
      await api.writeText(p, toCSV(log));
      log.path = p;
      log.unsaved = false;
      dropRecovery(log);
      // remember the BIN that was open while recording: the library shows it as "recorded with"
      if (log.binPath && !log.demo) {
        const binLinks = { ...get().binLinks, [p]: { bin: log.binPath, how: "recorded" as const } };
        LS.setJson("binLinks", binLinks);
        set({ binLinks });
      }
      log.name = api.baseName(p);
      set({ logRev: get().logRev + 1 });
      addRecent("logs", p, `${logDuration(log).toFixed(1)} s · ${log.t.length} samples`);
      persistSession();
      get().notify("ok", `Saved ${log.t.length} samples`, `${api.baseName(p)} · RomRaider CSV format`);
      return true;
    },

    // ---------------------------------------------------------------- saved views
    views: initViews(),
    dataFilters: (() => {
      const saved = LS.json<DataFilter[] | null>("filters", null);
      if (!saved) return DEFAULT_FILTERS;
      const up = upgradeFilters(saved, +(LS.get("filtersVer") ?? "1") || 1);
      LS.setJson("filters", up); LS.set("filtersVer", String(FILTERS_VERSION));
      return up;
    })(),
    filtersOn: LS.get("filtersOn") !== "0",
    filterPanel: LS.get("filterPanel") === "1",
    setDataFilters(dataFilters) { LS.setJson("filters", dataFilters); set({ dataFilters }); },
    setFiltersOn(filtersOn) { LS.set("filtersOn", filtersOn ? "1" : "0"); set({ filtersOn }); },
    setFilterPanel(filterPanel) { LS.set("filterPanel", filterPanel ? "1" : "0"); set({ filterPanel }); },
    afrTarget: LS.json<Grid>("afrTarget", DEFAULT_AFR_TARGET),
    setAfrTarget(g) { LS.setJson("afrTarget", g); set({ afrTarget: g ?? DEFAULT_AFR_TARGET }); if (!g) LS.set("afrTarget", null); },
    viewId: LS.get("viewId") || "map",
    logMap: LS.get("logMap") !== "0",
    setLogMap(logMap) { LS.set("logMap", logMap ? "1" : "0"); set({ logMap }); },
    showDots: LS.get("showDots") === "1",
    setShowDots(showDots) { LS.set("showDots", showDots ? "1" : "0"); set({ showDots }); },
    sampleTable: LS.get("sampleTable") === "1",
    setSampleTable(sampleTable) { LS.set("sampleTable", sampleTable ? "1" : "0"); set({ sampleTable }); },
    pullOpts: { ...DEFAULT_PULL, ...LS.json<Partial<PullOpts>>("pullOpts", {}) },
    setPullOpts(p) { const pullOpts = { ...get().pullOpts, ...p }; LS.setJson("pullOpts", pullOpts); set({ pullOpts }); },
    pullPanel: LS.get("pullPanel") === "1",
    setPullPanel(pullPanel) { LS.set("pullPanel", pullPanel ? "1" : "0"); set({ pullPanel }); },
    calcFields: LS.json<CalcField[]>("calc", DEFAULT_CALC),
    calcErrs: {},
    setViewId(viewId) {
      LS.set("viewId", viewId);
      set({ viewId });
    },
    saveView(v) {
      const vs = get().views;
      const i = vs.findIndex((x) => x.id === v.id);
      set({ views: i >= 0 ? vs.map((x) => (x.id === v.id ? v : x)) : [...vs, v] });
      persistViews();
    },
    removeView(id) {
      if (id === "map") return;
      const vs = get().views;
      const i = vs.findIndex((x) => x.id === id);
      const views = vs.filter((x) => x.id !== id);
      set({ views });
      if (get().viewId === id) get().setViewId(views[Math.max(0, i - 1)]?.id ?? "map");
      persistViews();
    },
    moveView(id, dir) {
      const vs = [...get().views];
      const i = vs.findIndex((x) => x.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= vs.length) return;
      [vs[i], vs[j]] = [vs[j], vs[i]];
      set({ views: vs });
      persistViews();
    },
    resetViews() {
      const have = new Set(get().views.map((v) => v.id));
      const missing = DEFAULT_VIEWS.filter((v) => !have.has(v.id));
      const views = get().views.map((v) => DEFAULT_VIEWS.find((d) => d.id === v.id) ?? v);
      set({ views: [...views, ...missing] });
      persistViews();
      get().notify("ok", "Built-in views restored", "Your own views were kept.");
    },
    setCalcFields(calcFields) {
      LS.setJson("calc", calcFields);
      set({ calcFields });
      let calcErrs: Record<string, string> = {};
      for (const l of [...get().logs, ...(get().live.buffer ? [get().live.buffer!] : [])]) calcErrs = { ...calcErrs, ...derive(l) };
      set({ calcErrs, logRev: get().logRev + 1 });
    },
    async exportViews() {
      const p = await api.pickSave("Export views", "ms41utils_views.json", ["json"]);
      if (!p) return;
      await api.writeText(p, viewsFile(get().views, get().calcFields));
      get().notify("ok", "Views exported", api.baseName(p));
    },
    async importViews() {
      const [p] = await api.pickFiles("Import views", ["json"]);
      if (!p) return;
      try {
        const { views, calc } = parseViewsFile(api.decodeText(await api.readFile(p)));
        const vs = [...get().views];
        for (const v of views) {
          const i = vs.findIndex((x) => x.id === v.id);
          if (i >= 0) vs[i] = v; else vs.push(v);
        }
        set({ views: vs });
        persistViews();
        const cf = [...get().calcFields];
        for (const c of calc) { const i = cf.findIndex((x) => x.name === c.name); if (i >= 0) cf[i] = c; else cf.push(c); }
        get().setCalcFields(cf);
        get().notify("ok", `Imported ${views.length} view${views.length === 1 ? "" : "s"}`, calc.length ? `and ${calc.length} calculated field${calc.length === 1 ? "" : "s"}` : undefined);
      } catch (e) {
        get().notify("error", "Could not import views", String((e as Error).message ?? e));
      }
    },

    // ---------------------------------------------------------------- logger
    ldef: null,
    ldefPath: "",
    live: freshLive(),
    liveCfg: { ecuPort: "", wbPort: "", ecuId: "SHINDE1", params: [], dtr: false, rts: false, windowS: 20, ...LS.json<Partial<LiveCfg>>("liveCfg", {}) },

    async loadLoggerDef(path) {
      const ldef = parseLoggerDef(api.decodeText(await api.readFile(path)));
      LS.set("ldefPath", path);
      const cfg = get().liveCfg;
      const ecuId = ldef.byEcu.has(cfg.ecuId) ? cfg.ecuId : ldef.ecuIds.includes("SHINDE1") ? "SHINDE1" : ldef.ecuIds[0];
      let params = cfg.params;
      const list = ldef.byEcu.get(ecuId) || [];
      if (!params.length) params = list.filter((p) => p.pollable && PRESET_NAMES.includes(p.name)).map((p) => p.id);
      set({ ldef, ldefPath: path });
      get().setLiveCfg({ ecuId, params });
    },
    setLiveCfg(p) {
      const liveCfg = { ...get().liveCfg, ...p };
      LS.setJson("liveCfg", liveCfg);
      set({ liveCfg });
    },
    unloggedParams() {
      const { ldef, liveCfg } = get();
      const all = ldef?.byEcu.get(liveCfg.ecuId) || [];
      return all.filter((p) => p.pollable && !liveCfg.params.includes(p.id));
    },
    async applyLiveParams(ids, show) {
      if (ids.length > 49) return get().notify("warn", "At most 49 parameters", "DS2 allows 49 per request. Remove one first.");
      get().setLiveCfg({ params: ids });
      const l = get().live;
      if (l.running && l.ecuPort) {
        const wasRec = l.recording;
        await get().retry();
        get().notify("ok", `Logging restarted with ${ids.length} parameters`, wasRec ? "The recording continues in a new log file." : undefined);
      }
      const buf = get().live.buffer;
      for (const n of show?.chart ?? []) if (!get().channels.includes(n) && (!buf || buf.cols.some((c) => c.name === n))) get().toggleChannel(n);
    },
    setLive: (p) => set({ live: { ...get().live, ...p } }),

    libDirs: { logs: "", bins: "", ...LS.json<Partial<{ logs: string; bins: string }>>("libDirs", {}) },
    setLibDirs(p) { const libDirs = { ...get().libDirs, ...p }; LS.setJson("libDirs", libDirs); set({ libDirs }); },
    binLinks: LS.json<Record<string, BinLink>>("binLinks", {}),
    setBinLink(logPath, bin) {
      const binLinks = { ...get().binLinks };
      if (bin) binLinks[logPath] = { bin, how: "manual" }; else delete binLinks[logPath];
      LS.setJson("binLinks", binLinks);
      set({ binLinks });
    },

    async connect(opts = {}) {
      const { ldef, liveCfg } = get();
      const demo = !!opts.demo;
      const ecu = demo ? "DEMO-ECU" : opts.wbOnly ? null : liveCfg.ecuPort || null;
      const wb = opts.noWb ? null : demo ? "DEMO-AEM" : liveCfg.wbPort || null;
      if (!ecu && !wb) {
        get().setModal("ports");
        return get().notify("info", "Pick a port first", "Choose the K+DCAN port for the ECU and/or the AEM wideband port.");
      }
      let params: LParam[] = [];
      if (ecu) {
        if (!ldef) return get().notify("error", "Load the logger definition first", "Settings › Definitions");
        const all = ldef.byEcu.get(liveCfg.ecuId) || [];
        params = (opts.params ?? liveCfg.params).map((id) => all.find((p) => p.id === id)).filter((p): p is LParam => !!p && p.pollable);
        if (!params.length) {
          get().setModal("params");
          return get().notify("info", "Select at least one parameter");
        }
      }
      const plan = ecu ? buildPollPlan(params) : null;
      set({
        live: {
          ...freshLive(), running: true, conn: ecu ? "connecting" : "connected", wbState: wb ? "waiting" : "off",
          params, plan, hasWb: !!wb, ecuPort: ecu, buffer: emptyLog("live", params, !!wb, true), demo,
          pendingRecord: !!opts.record, msgs: [{ level: "info", msg: "Starting…", at: Date.now() }],
        },
      });
      if (!opts.quiet && !get().channels.some((c) => get().live.buffer!.cols.some((x) => x.name === c))) get().defaultChannels();
      try {
        await api.startLogging({ ecuPort: ecu, entries: plan?.entries ?? [], wbPort: wb, dtr: liveCfg.dtr, rts: liveCfg.rts });
      } catch (e) {
        set({ live: { ...get().live, running: false, conn: "error", lastError: String(e), hint: String(e) } });
        get().notify("error", "Can't start logging", String(e));
      }
    },
    async disconnect() {
      if (get().live.recording) get().stopRecording();
      await api.stopLogging();
      set({ live: { ...get().live, running: false, conn: "off", wbState: "off", pendingRecord: false } });
    },
    async retry() {
      const rec = get().live.recording || get().live.pendingRecord;
      const wbOnly = !get().live.ecuPort && get().live.hasWb;
      const demo = get().live.demo;
      if (get().live.recording) get().stopRecording();
      await api.stopLogging();
      await get().connect({ record: rec, wbOnly, demo });
    },
    startRecording(opts) {
      const l = get().live;
      if (!l.running) return void get().connect({ record: true });
      if (l.recording) return;
      const log = emptyLog(`${l.demo ? "demo" : "live"}_${stamp()}`, l.params, l.hasWb, true);
      log.unsaved = true;
      log.demo = l.demo;
      log.binPath = get().binPath || undefined;
      // pre-roll: the seconds before the trigger, from the rolling live buffer
      const buf = l.buffer;
      if (opts?.preSec && buf && buf.t.length) {
        const tEnd = buf.t[buf.t.length - 1];
        let j0 = buf.t.length - 1;
        while (j0 > 0 && buf.t[j0 - 1] >= tEnd - opts.preSec) j0--;
        log.t0 = buf.t[j0];
        for (let j = j0; j < buf.t.length; j++) {
          log.t.push(buf.t[j] - log.t0);
          for (let k = 0; k < log.base; k++) log.cols[k].data.push(buf.cols[k].data[j]);
        }
        derive(log, 0);
      }
      const logs = [...get().logs, log];
      set({ logs, live: { ...l, recording: true, recIdx: logs.length - 1, recStart: performance.now(), pendingRecord: false, autoRec: !!opts?.auto } });
      if (!l.demo) startCrashCopy(log);
    },
    stopRecording() {
      const l = get().live;
      if (!l.recording) return set({ live: { ...l, pendingRecord: false } });
      const log = l.recIdx != null ? get().logs[l.recIdx] : null;
      set({ live: { ...l, recording: false, pendingRecord: false, autoRec: false } });
      stopCrashCopy();
      autoRec.active = false;
      if (log) {
        log.live = false;
        if (!log.t.length) {
          get().closeLog(l.recIdx!);
          return;
        }
        if (l.autoRec) {
          // auto-record: straight into the log folder, no dialog while driving
          const dir = get().libDirs.logs;
          const idx = get().logs.indexOf(log);
          if (get().settings.autoRec.autoSave && dir && !log.demo) {
            const name = `romraiderlog_${log.name.replace(/^live_/, "")}.csv`;
            void get().saveLog(idx, api.joinPath(dir, name));
          } else {
            get().notify("ok", `Auto-record: pull captured · ${log.t.length} samples`, log.demo ? "Demo recordings are not saved automatically." : "Set a log folder in the library to save pulls automatically.", { label: "Save CSV", run: () => get().saveLog(get().logs.indexOf(log)) });
          }
          return;
        }
        get().selectLog(l.recIdx!);
        get().notify("ok", `Recording stopped · ${log.t.length} samples`, "It's now the current log in Analyze. Save it to keep it.", { label: "Save CSV", run: () => get().saveLog(get().logs.indexOf(log)) });
      }
    },
    toggleRecording() {
      const l = get().live;
      if (l.recording || l.pendingRecord) get().stopRecording();
      else get().startRecording();
    },
    markLog(label = "Marker") {
      const l = get().live;
      const log = l.recIdx != null && l.recording ? get().logs[l.recIdx] : null;
      const t = l.buffer?.t[l.buffer.t.length - 1];
      if (!log || t == null) return get().notify("info", "Start recording to set markers");
      (log.markers ||= []).push({ t: t - (log.t0 ?? t), label });
      l.buffer!.markers = [...(l.buffer!.markers || []), { t, label }];
      set({ logRev: get().logRev + 1 });
      get().notify("ok", `Marked at ${t.toFixed(1)} s`, label);
    },
    pushSample(s) {
      const st = get();
      const l = st.live;
      if (!l.running || !l.buffer) return;
      const push = (log: Log, t0 = 0) => {
        log.t.push(s.t / 1000 - t0);
        l.params.forEach((p, k) => log.cols[k].data.push(s.data && l.plan ? decodeParam(p, s.data, l.plan.offsets[k]) : NaN));
        if (l.hasWb) log.cols[l.params.length].data.push(s.wb ?? NaN);
        derive(log, log.t.length - 1);
      };
      const buf = l.buffer;
      push(buf);
      if (buf.t.length > BUFFER_MAX * 1.2) {
        const cut = buf.t.length - BUFFER_MAX;
        buf.t.splice(0, cut);
        for (const c of buf.cols) c.data.splice(0, cut);
      }
      // a recording starts at 0 s like RomRaider's, not at the session clock
      const rec = l.recording && l.recIdx != null ? st.logs[l.recIdx] : null;
      if (rec) push(rec, (rec.t0 ??= s.t / 1000));
      const patch: Partial<LiveState> = {};
      if (s.data && l.conn !== "connected") Object.assign(patch, { conn: "connected", step: 4, stepFail: null, hint: "" });
      if (l.hasWb) {
        const ok = s.wb != null && isFinite(s.wb);
        if (ok && l.wbState !== "ok") patch.wbState = "ok";
      }
      if (Object.keys(patch).length) { set({ live: { ...l, ...patch } }); repaintLive(true); }
      else repaintLive(false);
      if (l.pendingRecord && (s.data || !l.ecuPort)) get().startRecording();
      // auto-record on throttle
      const ar = st.settings.autoRec;
      if (ar.on) {
        const ti = findCol(buf, "tps");
        const act = autoRec.step(s.t / 1000, ti >= 0 ? buf.cols[ti].data[buf.t.length - 1] : NaN, get().live.recording, ar);
        if (act === "start") get().startRecording({ preSec: ar.preSec, auto: true });
        else if (act === "stop" && get().live.autoRec) get().stopRecording();
      }
    },
    pushStatus(s) {
      const l = get().live;
      const msgs = [...l.msgs.slice(-80), { ...s, at: Date.now() }];
      const p: Partial<LiveState> = { msgs };
      const m = s.msg;
      if (/^Wideband/.test(m)) {
        if (/receiving|simulated/.test(m)) p.wbState = "ok";
        else if (/waiting/.test(m)) p.wbState = "waiting";
        else if (s.level === "error") p.wbState = "error";
      } else if (/^ECU: opening/.test(m)) {
        Object.assign(p, { conn: l.conn === "error" ? "error" : "connecting", step: 0 });
      } else if (/^ECU glitch/.test(m)) {
        // single missed answer, backend retries by itself; stay "connected"
      } else if (/ECU connected/.test(m)) {
        const r = /([\d.]+) samples\/s/.exec(m);
        const g = /(\d+) glitches/.exec(m);
        Object.assign(p, { conn: "connected", step: 4, stepFail: null, hint: "", lastError: "", attempts: 0, glitches: g ? +g[1] : 0, ...(r ? { rate: +r[1] } : {}) });
      } else if (s.level === "error" && /^ECU/.test(m)) {
        const retry = /retrying|reconnecting/.test(m);
        let step = 0, fail = 1, hint = "The cable can't be opened. Is it plugged in, and closed in RomRaider / INPA?";
        if (/no bytes received/.test(m)) { step = 1; fail = 2; hint = "Nothing comes back from the cable. Check that it's in K-line mode and plugged into the car."; }
        else if (/echo received but no ECU answer/.test(m)) { step = 2; fail = 3; hint = "The cable works, but the ECU isn't replying. Is the ignition on (key in position 2)?"; }
        else if (/rejected|Checksum|Unexpected address|set-address/.test(m)) { step = 2; fail = 3; hint = "The ECU answered with an error. Check the ECU id in Change port."; }
        else if (/connection lost|Timeout: incomplete/.test(m)) { step = 3; fail = 4; hint = "The connection dropped. Check the plug and the cable."; }
        else if (/expected \d+ data bytes/.test(m)) { get().notify("warn", "Unexpected answer length", m.replace(/^ECU: /, "")); set({ live: { ...l, msgs } }); return; }
        Object.assign(p, { conn: "error", step, stepFail: fail, hint, lastError: m.replace(/^ECU( init failed)?: /, ""), attempts: l.attempts + (retry ? 1 : 0) });
      }
      set({ live: { ...l, ...p } });
    },
    setIdent: (ident) => set({ live: { ...get().live, ident } }),
  };
});

export const UI_SCALES = [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5];
export function clampScale(f: number) {
  return isFinite(f) ? Math.min(2, Math.max(0.5, Math.round(f * 20) / 20)) : 1;
}
/** Apply the zoom, then let canvases redraw at the new size / pixel ratio. */
export function applyUiScale(f: number) {
  api.setZoom(f).finally(() => setTimeout(() => window.dispatchEvent(new Event("ms41-theme")), 50));
}
/** One step up / down the preset list (Ctrl + / Ctrl −). */
export function stepUiScale(dir: 1 | -1) {
  const s = useStore.getState();
  const next = dir > 0 ? UI_SCALES.find((x) => x > s.uiScale + 1e-6) : [...UI_SCALES].reverse().find((x) => x < s.uiScale - 1e-6);
  if (next != null) s.setUiScale(next);
}

// ---------------------------------------------------------------- live repaint rate
// Samples land in the buffers as they arrive (recording, crash copy and alarms see every one), but
// the screen is updated at a fixed rate: re-rendering the app for each of ~10–20 samples/s was
// ~33 % of the CPU on a Surface Pro 4, for no visible gain.
// The repaint runs right in the sample handler once enough time has passed, so at the car's
// ~9 samples/s every sample is drawn at once. A timer only flushes the last sample of a burst:
// WebView2 throttles timers (inactive window, power saving), so they must not pace the screen.
const LIVE_FPS = { normal: 15, lite: 4 } as const;
let repaintTimer: ReturnType<typeof setTimeout> | null = null;
let lastRepaint = 0;
function repaintLive(now: boolean) {
  const st = useStore.getState();
  const gap = 1000 / LIVE_FPS[st.liveCfg.lite ? "lite" : "normal"];
  const run = () => {
    if (repaintTimer) { clearTimeout(repaintTimer); repaintTimer = null; }
    lastRepaint = performance.now();
    useStore.setState({ logRev: useStore.getState().logRev + 1 });
  };
  const wait = lastRepaint + gap - performance.now();
  if (now || wait <= 0) { run(); return; }
  if (!repaintTimer) repaintTimer = setTimeout(run, wait);
}

// ---------------------------------------------------------------- crash copy of the recording
// Recordings live in memory until "Save CSV". While one runs, its rows are also appended (and
// fsynced) to <app data>/recovery/<name>.csv every few seconds, so a dead battery, Windows
// sleep or a crash loses only the last seconds. The next start offers to reopen it.

const CRASH_COPY_MS = 2000;
let crash: { log: Log; written: number; timer: ReturnType<typeof setInterval> } | null = null;
/** file operations run one after another: header before rows, delete after the last append */
let crashQ: Promise<unknown> = Promise.resolve();
let crashWarned = false;
const crashOp = (fn: () => Promise<unknown>) => (crashQ = crashQ.then(fn).catch((e) => {
  if (!crashWarned) useStore.getState().notify("warn", "No crash copy of this recording", `${e}. It's still in memory: save it when you stop.`);
  crashWarned = true;
}));

function flushCrashCopy() {
  const c = crash;
  if (!c?.log.recoveryPath) return;
  const n = c.log.t.length;
  if (n <= c.written) return;
  const text = csvRows(c.log, c.written, n);
  c.written = n;
  const p = c.log.recoveryPath;
  crashOp(() => api.appendText(p, text));
}

function startCrashCopy(log: Log) {
  stopCrashCopy();
  crashWarned = false;
  crash = { log, written: 0, timer: setInterval(flushCrashCopy, CRASH_COPY_MS) };
  crashOp(async () => {
    const p = api.joinPath(await api.recoveryDir(), `${log.name}.csv`);
    await api.writeText(p, csvHeader(log));
    log.recoveryPath = p;
  });
}

function stopCrashCopy() {
  if (!crash) return;
  clearInterval(crash.timer);
  flushCrashCopy();
  crash = null;
}

function dropRecovery(log: Log) {
  crashOp(async () => {
    const p = log.recoveryPath;
    if (!p) return;
    log.recoveryPath = undefined;
    await api.removeFile(p);
  });
}

/** Offer recordings that never got saved (app closed, PC died or slept while recording). */
async function offerRecovery() {
  let files: { name: string; path: string; size: number; modified: number }[] = [];
  try { files = (await api.listDir(await api.recoveryDir(), ["csv"])).sort((a, b) => a.modified - b.modified); } catch { return; }
  const found: Log[] = [];
  for (const f of files) {
    try {
      const log = parseCSV(api.decodeLogText(await api.readFile(f.path)), f.name);
      log.unsaved = true;
      log.recovered = true;
      log.recoveryPath = f.path;
      log.name = f.name.replace(/\.csv$/i, "");
      found.push(log);
    } catch {
      // header only: the recording never got a sample
      api.removeFile(f.path).catch(() => {});
    }
  }
  if (!found.length) return;
  // opened right away: the "Recording not saved yet" banner then offers Save CSV
  const st = useStore.getState();
  for (const log of found) { updateDerived(log, st.wbLag, 0); applyCalc(log, st.calcFields, 0); }
  useStore.setState({ logs: [...useStore.getState().logs, ...found] });
  useStore.getState().selectLog(useStore.getState().logs.length - 1);
  const secs = found.reduce((a, l) => a + logDuration(l), 0);
  useStore.getState().notify(
    "warn",
    found.length === 1 ? "Recovered an unsaved recording" : `Recovered ${found.length} unsaved recordings`,
    `MS41 Utils stopped while recording (closed, crash, or the PC lost power). ${Math.round(secs)} s kept, open in Analyze. Save as CSV to keep; closing it discards the crash copy.`,
  );
}

/** Load definitions, then show First run or Welcome back. */
export async function restoreSession() {
  await restoreSessionInner();
  await offerRecovery();
}
async function restoreSessionInner() {
  const s = useStore.getState();
  document.documentElement.dataset.theme = s.theme;
  const tryLoad = async (key: string, fn: (p: string) => Promise<void>) => {
    const p = LS.get(key);
    if (!p) return;
    try { await fn(p); } catch (e) { console.warn("restore", key, e); }
  };
  await tryLoad("defPath", s.loadDef);
  await tryLoad("ldefPath", s.loadLoggerDef);
  const sess = LS.json<Session | null>("session", null);
  // recent files: mark missing
  const rec = useStore.getState().recent;
  try {
    const all = [...rec.roms, ...rec.logs];
    const ex = await api.pathsExist(all.map((r) => r.path));
    const mark = (list: Recent[], off: number) => list.map((r, i) => ({ ...r, missing: !ex[off + i] }));
    useStore.setState({ recent: { roms: mark(rec.roms, 0), logs: mark(rec.logs, rec.roms.length) } });
  } catch { /* ignore */ }
  if (!useStore.getState().defs || !sess?.binPath) return useStore.setState({ screen: "first" });
  const paths = [sess.binPath, ...sess.logPaths];
  let ex: boolean[] = paths.map(() => true);
  try { ex = await api.pathsExist(paths); } catch { /* ignore */ }
  const missing = paths.filter((_, i) => !ex[i]);
  const e = LS.json<{ binPath: string; diff: [number, number][] } | null>("edits", null);
  const edits = e && e.binPath === sess.binPath ? e.diff.length : 0;
  useStore.setState({ welcome: { session: sess, edits, missing } });
  if (useStore.getState().settings.skipWelcome && !missing.includes(sess.binPath)) await useStore.getState().continueSession(true);
  else useStore.setState({ screen: "welcome" });
}

// dev builds only: lets DevTools scripts read the live state (screen-update benchmarks)
if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) (window as unknown as { __store: typeof useStore }).__store = useStore;
