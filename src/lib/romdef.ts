// RomRaider ECU definition: inheritance resolution, ROM detection, table reading and writing.
import { decodeEntities, parseXml, walk, type XNode } from "./xml.ts";

export interface RomInfo {
  xmlid: string;
  internalidaddress?: string;
  internalidstring?: string;
  submodel?: string;
  [k: string]: string | undefined;
}
interface RomNode extends XNode {
  info: RomInfo;
}
export interface Defs {
  byId: Record<string, RomNode>;
  list: string[];
}
export interface Resolved {
  tables: Map<string, XNode>;
  chain: string[];
}

export function loadDefs(xmlText: string): Defs {
  const doc = parseXml(xmlText);
  const roms = walk(doc, "rom") as RomNode[];
  const byId: Record<string, RomNode> = {};
  const list: string[] = [];
  for (const r of roms) {
    const id = r.children.find((c) => c.tag === "romid");
    const info: RomInfo = { xmlid: "" };
    if (id) for (const c of id.children) info[c.tag] = decodeEntities(c.text.trim());
    if (info.xmlid && !byId[info.xmlid]) {
      r.info = info;
      byId[info.xmlid] = r;
      list.push(info.xmlid);
    }
  }
  if (!list.length) throw new Error("No <rom> with <xmlid> found — is this a RomRaider ECU definition?");
  return { byId, list };
}

function chainNodes(defs: Defs, id: string): RomNode[] {
  const out: RomNode[] = [];
  const seen = new Set<string>();
  for (let cur: string | undefined = id; cur; ) {
    if (seen.has(cur)) break;
    seen.add(cur);
    const r: RomNode | undefined = defs.byId[cur];
    if (!r) throw new Error(`Definition "${cur}" not found`);
    out.unshift(r);
    cur = r.attrs.base;
  }
  return out;
}

const clone = <T>(o: T): T => JSON.parse(JSON.stringify(o));

function mergeTable(base: XNode | undefined, over: XNode): XNode {
  const out: XNode = base ? clone(base) : { tag: "table", attrs: {}, children: [], text: "" };
  Object.assign(out.attrs, over.attrs);
  let stReset = false;
  let dataReset = false;
  for (const c of over.children) {
    if (c.tag === "scaling") {
      out.children = out.children.filter((x) => x.tag !== "scaling");
      out.children.push(clone(c));
    } else if (c.tag === "table") {
      const key = c.attrs.type || c.attrs.name;
      const i = out.children.findIndex((x) => x.tag === "table" && (x.attrs.type || x.attrs.name) === key);
      if (i >= 0) out.children[i] = mergeTable(out.children[i], c);
      else out.children.push(clone(c));
    } else if (c.tag === "description") {
      out.children = out.children.filter((x) => x.tag !== "description");
      out.children.push(clone(c));
    } else if (c.tag === "state") {
      if (!stReset) {
        out.children = out.children.filter((x) => x.tag !== "state");
        stReset = true;
      }
      out.children.push(clone(c));
    } else if (c.tag === "data") {
      if (!dataReset) {
        out.children = out.children.filter((x) => x.tag !== "data");
        dataReset = true;
      }
      out.children.push(clone(c));
    }
  }
  return out;
}

export function resolveRom(defs: Defs, id: string): Resolved {
  const ch = chainNodes(defs, id);
  const tables = new Map<string, XNode>();
  for (const r of ch)
    for (const t of r.children)
      if (t.tag === "table" && t.attrs.name) tables.set(t.attrs.name, mergeTable(tables.get(t.attrs.name), t));
  return { tables, chain: ch.map((r) => r.info.xmlid) };
}

export const hex = (s: string | number): number => parseInt(String(s).trim().replace(/^0x/i, ""), 16);

/** ROM ids whose internal id string matches the BIN; most specific (deepest inheritance) first. */
export function detectRom(defs: Defs, bin: Uint8Array): string[] {
  const hits: { id: string; depth: number; len: number }[] = [];
  for (const id of defs.list) {
    const i = defs.byId[id].info;
    if (!i.internalidaddress || !i.internalidstring) continue;
    const a = hex(i.internalidaddress);
    const s = i.internalidstring;
    if (isNaN(a) || a + s.length > bin.length) continue;
    let ok = true;
    for (let k = 0; k < s.length; k++)
      if (bin[a + k] !== s.charCodeAt(k)) {
        ok = false;
        break;
      }
    if (ok) {
      let depth = 0;
      try {
        depth = chainNodes(defs, id).length;
      } catch {
        /* ignore */
      }
      hits.push({ id, depth, len: s.length });
    }
  }
  hits.sort((p, q) => q.depth - p.depth || q.len - p.len);
  return hits.map((h) => h.id);
}

// ---------------------------------------------------------------- storage

export type StorageType = "uint8" | "int8" | "uint16" | "int16" | "uint32" | "int32" | "float";
const WIDTH: Record<string, number> = { uint8: 1, int8: 1, uint16: 2, int16: 2, uint32: 4, int32: 4, float: 4 };
const RANGE: Record<string, [number, number]> = {
  uint8: [0, 255],
  int8: [-128, 127],
  uint16: [0, 65535],
  int16: [-32768, 32767],
  uint32: [0, 4294967295],
  int32: [-2147483648, 2147483647],
  float: [-3.4e38, 3.4e38],
};

function rd(dv: DataView, off: number, st: string, le: boolean): number {
  switch (st) {
    case "int8": return dv.getInt8(off);
    case "uint16": return dv.getUint16(off, le);
    case "int16": return dv.getInt16(off, le);
    case "uint32": return dv.getUint32(off, le);
    case "int32": return dv.getInt32(off, le);
    case "float": return dv.getFloat32(off, le);
    default: return dv.getUint8(off);
  }
}
function wr(dv: DataView, off: number, st: string, le: boolean, v: number) {
  switch (st) {
    case "int8": return dv.setInt8(off, v);
    case "uint16": return dv.setUint16(off, v, le);
    case "int16": return dv.setInt16(off, v, le);
    case "uint32": return dv.setUint32(off, v, le);
    case "int32": return dv.setInt32(off, v, le);
    case "float": return dv.setFloat32(off, v, le);
    default: return dv.setUint8(off, v);
  }
}

// RomRaider (JEP) functions used in definitions: BitWise(mask, x, op) with op 1 = AND, 2 = OR,
// 3 = XOR (switch parameters, e.g. "BitWise(8,x,1)/8"), and if(cond, a, b).
const BitWise = (a: number, b: number, op: number) => (op === 2 ? a | b : op === 3 ? a ^ b : a & b);
const jepIf = (c: unknown, a: number, b: number) => (c ? a : b);
const fcache: Record<string, (x: number) => number> = {};
/** Conversion expression → function. One that can't be compiled, or throws, gives NaN: a single
 *  bad parameter must never stop decoding the rest of a sample. */
export const compileExpr = (expr: string | undefined): ((x: number) => number) => {
  const e = expr && expr.trim() ? expr : "x";
  const hit = fcache[e];
  if (hit) return hit;
  let f: (x: number) => number;
  try {
    // `if` is reserved in JS
    const js = e.replace(/\bif\s*\(/g, "__if(");
    // eslint-disable-next-line no-new-func
    const raw = new Function("x", "BitWise", "__if", `return (${js});`) as (x: number, bw: typeof BitWise, i: typeof jepIf) => unknown;
    f = (x) => { try { return Number(raw(x, BitWise, jepIf)); } catch { return NaN; } };
  } catch {
    f = () => NaN;
  }
  return (fcache[e] = f);
};

const scal = (t: XNode) => (t.children.find((c) => c.tag === "scaling") || { attrs: {} as Record<string, string> }).attrs;
export const decimalsOf = (f?: string): number => {
  if (!f) return 2;
  const i = f.indexOf(".");
  return i < 0 ? 0 : f.length - i - 1;
};
const sub = (t: XNode, re: RegExp) => t.children.find((c) => c.tag === "table" && re.test(c.attrs.type || ""));

interface Storage {
  address: number;
  st: string;
  le: boolean;
  width: number;
  expr: string;
  toByte: string;
}
function storageOf(t: XNode, parent?: XNode): Storage {
  const st = t.attrs.storagetype || parent?.attrs.storagetype || "uint8";
  const le = (t.attrs.endian || parent?.attrs.endian || "big") === "little";
  const s = scal(t);
  return { address: hex(t.attrs.storageaddress), st, le, width: WIDTH[st] || 1, expr: s.expression || "x", toByte: s.to_byte || "x" };
}
function readArr(bin: Uint8Array, s: Storage, n: number): { raw: number[]; val: number[] } {
  if (isNaN(s.address)) throw new Error("no storage address");
  if (s.address + n * s.width > bin.byteLength)
    throw new Error(`address 0x${s.address.toString(16)} outside BIN (${bin.byteLength} bytes)`);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const f = compileExpr(s.expr);
  const raw: number[] = [];
  const val: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = rd(dv, s.address + i * s.width, s.st, s.le);
    raw.push(r);
    val.push(f(r));
  }
  return { raw, val };
}

export function fmtNum(v: number | undefined | null, d: number): string {
  if (v == null || typeof v !== "number" || !isFinite(v)) return "—";
  return Math.abs(v) >= 10000 ? v.toFixed(0) : v.toFixed(d);
}

// ---------------------------------------------------------------- models

export interface AxisModel {
  name: string;
  units: string;
  decimals: number;
  logparam: string;
  isStatic: boolean;
  values: number[];
  labels: string[];
}
export interface SwitchState {
  name: string;
  bytes: number[];
}
export interface TableModel {
  name: string;
  type: string;
  category: string;
  units: string;
  decimals: number;
  fine: number;
  coarse: number;
  address: number | null;
  storagetype: string;
  desc: string;
  kind: "3D" | "2D" | "switch" | "error" | "unsupported";
  sx: number;
  sy: number;
  values: number[]; // row-major for display: values[y*sx+x]
  raw: number[];
  x?: AxisModel;
  y?: AxisModel;
  states?: SwitchState[];
  rawBytes?: number[];
  active?: number;
  error?: string;
  colMajor: boolean;
  storage?: Storage;
  isMAF?: boolean;
}

function axisModel(bin: Uint8Array, ax: XNode | undefined, n: number, parent: XNode): AxisModel | undefined {
  if (!ax) return undefined;
  const s = scal(ax);
  const m: AxisModel = {
    name: ax.attrs.name || "",
    units: s.units || "",
    decimals: decimalsOf(s.format),
    logparam: ax.attrs.logparam || "",
    isStatic: /Static/.test(ax.attrs.type || ""),
    values: [],
    labels: [],
  };
  if (m.isStatic) {
    const d = ax.children.filter((c) => c.tag === "data").map((c) => decodeEntities(c.text.trim()));
    m.labels = d;
    m.values = d.map(Number);
  } else {
    m.values = readArr(bin, storageOf(ax, parent), n).val;
    m.labels = m.values.map((v) => fmtNum(v, m.decimals));
  }
  return m;
}

export function readTable(t: XNode, bin: Uint8Array, colMajorPref = false): TableModel {
  const A = t.attrs;
  const s = scal(t);
  const m: TableModel = {
    name: A.name,
    type: A.type || "",
    category: A.category || "Other",
    units: s.units || "",
    decimals: decimalsOf(s.format),
    fine: parseFloat(s.fineincrement) || 0,
    coarse: parseFloat(s.coarseincrement) || 0,
    address: A.storageaddress ? hex(A.storageaddress) : null,
    storagetype: A.storagetype || "uint8",
    desc: decodeEntities((t.children.find((c) => c.tag === "description") || { text: "" }).text.trim()),
    kind: "unsupported",
    sx: 1,
    sy: 1,
    values: [],
    raw: [],
    colMajor: false,
  };
  try {
    if (m.type === "Switch") {
      m.kind = "switch";
      m.states = t.children
        .filter((c) => c.tag === "state")
        .map((c) => ({ name: c.attrs.name, bytes: (c.attrs.data || "").trim().split(/\s+/).map((h) => parseInt(h, 16)) }));
      const len = Math.max(1, ...m.states.map((x) => x.bytes.length));
      m.rawBytes = Array.from(bin.slice(m.address!, m.address! + len));
      m.active = m.states.findIndex((x) => x.bytes.length === m.rawBytes!.length && x.bytes.every((b, i) => b === m.rawBytes![i]));
      return m;
    }
    if (m.type === "3D") {
      const sx = +A.sizex || 1;
      const sy = +A.sizey || 1;
      m.kind = "3D";
      m.sx = sx;
      m.sy = sy;
      m.storage = storageOf(t);
      const { val, raw } = readArr(bin, m.storage, sx * sy);
      m.colMajor = !!colMajorPref !== (A.swapxy === "true");
      m.values = new Array(sx * sy);
      m.raw = new Array(sx * sy);
      for (let y = 0; y < sy; y++)
        for (let x = 0; x < sx; x++) {
          const k = m.colMajor ? x * sy + y : y * sx + x;
          m.values[y * sx + x] = val[k];
          m.raw[y * sx + x] = raw[k];
        }
      m.x = axisModel(bin, sub(t, /X Axis/), sx, t);
      m.y = axisModel(bin, sub(t, /Y Axis/), sy, t);
      m.isMAF = sx * sy === 256 && /MAF/i.test(m.name);
      return m;
    }
    if (m.type === "2D" || m.type === "1D") {
      const n = +A.sizey || +A.sizex || 1;
      m.kind = "2D";
      m.sx = n;
      m.sy = 1;
      m.storage = storageOf(t);
      const { val, raw } = readArr(bin, m.storage, n);
      m.values = val;
      m.raw = raw;
      m.x = axisModel(bin, sub(t, /Y Axis|X Axis/), n, t);
      return m;
    }
    m.error = `type "${m.type}" not supported`;
  } catch (e) {
    m.kind = "error";
    m.error = (e as Error).message;
  }
  return m;
}

/** Byte offset of cell (x, y) in the BIN. */
export function cellOffset(m: TableModel, x: number, y: number): number {
  const s = m.storage!;
  const k = m.kind === "2D" ? x : m.colMajor ? x * m.sy + y : y * m.sx + x;
  return s.address + k * s.width;
}

export interface CellEdit {
  x: number;
  y: number;
  v: number;
}

/** Write physical values into a copy of the BIN. Values are quantised by to_byte and clamped to the storage range. */
export function writeCells(bin: Uint8Array, m: TableModel, edits: CellEdit[]): { bin: Uint8Array; clamped: number } {
  const s = m.storage;
  if (!s) throw new Error("Table is not editable");
  const out = bin.slice();
  const dv = new DataView(out.buffer);
  const toByte = compileExpr(s.toByte);
  const [lo, hi] = RANGE[s.st] || [0, 255];
  let clamped = 0;
  for (const e of edits) {
    let r = toByte(e.v);
    if (!isFinite(r)) continue;
    if (s.st !== "float") r = Math.round(r);
    if (r < lo || r > hi) {
      clamped++;
      r = Math.min(hi, Math.max(lo, r));
    }
    wr(dv, cellOffset(m, e.x, e.y), s.st, s.le, r);
  }
  return { bin: out, clamped };
}

/** What a value becomes once stored (quantised + clamped), and the table's resolution. */
export function quantize(m: TableModel, v: number): { stored: number; clamped: boolean; step: number } {
  const s = m.storage;
  if (!s) return { stored: v, clamped: false, step: 0 };
  const f = compileExpr(s.expr);
  const toByte = compileExpr(s.toByte);
  const [lo, hi] = RANGE[s.st] || [0, 255];
  let r = toByte(v);
  if (s.st !== "float") r = Math.round(r);
  const clamped = r < lo || r > hi;
  r = Math.min(hi, Math.max(lo, r));
  return { stored: f(r), clamped, step: Math.abs(f(1) - f(0)) };
}

export function writeSwitch(bin: Uint8Array, m: TableModel, stateIdx: number): Uint8Array {
  const st = m.states?.[stateIdx];
  if (!st || m.address == null) throw new Error("Invalid switch state");
  const out = bin.slice();
  st.bytes.forEach((b, i) => (out[m.address! + i] = b));
  return out;
}

/** Number of cells whose bytes differ from the original BIN. */
export function changedCells(m: TableModel, cur: Uint8Array, orig: Uint8Array): Set<number> {
  const out = new Set<number>();
  if (!m.storage) {
    if (m.kind === "switch" && m.address != null && m.rawBytes)
      for (let i = 0; i < m.rawBytes.length; i++) if (cur[m.address + i] !== orig[m.address + i]) out.add(0);
    return out;
  }
  const w = m.storage.width;
  for (let y = 0; y < m.sy; y++)
    for (let x = 0; x < m.sx; x++) {
      const o = cellOffset(m, x, y);
      for (let b = 0; b < w; b++)
        if (cur[o + b] !== orig[o + b]) {
          out.add(y * m.sx + x);
          break;
        }
    }
  return out;
}
