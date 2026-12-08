// RomRaider logger definition (DS2 protocol): parameters per ECU id, address entries and raw → value conversion.
import { compileExpr, decimalsOf } from "./romdef.ts";
import { parseXml, walk, type XNode } from "./xml.ts";

export interface Conversion {
  units: string;
  expr: string;
  format: string;
  storagetype: string;
  endian: "big" | "little";
}
export interface LParam {
  id: string;
  name: string;
  desc: string;
  group: string;
  subgroup: string;
  address: number;
  bit: number | null;
  conv: Conversion;
  convs: Conversion[];
  /** bytes returned by the ECU */
  len: number;
  /** DS2 set-address type byte: 0 byte, 1 word, 2 ADC procedure */
  kind: number;
  /** supported by the 0x0B/0x01 set-address poll */
  pollable: boolean;
}
export interface LoggerDef {
  ecuIds: string[];
  byEcu: Map<string, LParam[]>;
  protocol: { baud: number; parity: string };
}

const sizeOf = (st: string) => (/int16/.test(st) ? 2 : /int32|float/.test(st) ? 4 : 1);

export function parseLoggerDef(xmlText: string): LoggerDef {
  const doc = parseXml(xmlText);
  const proto = walk(doc, "protocol").find((p) => p.attrs.id === "DS2");
  if (!proto) throw new Error("No DS2 <protocol> in this logger definition");
  const byEcu = new Map<string, LParam[]>();
  for (const ep of walk(proto, "ecuparam")) {
    const convs: Conversion[] = walk(ep, "conversion").map((c: XNode) => ({
      units: c.attrs.units || "",
      expr: c.attrs.expr || "x",
      format: c.attrs.format || "0.00",
      storagetype: (c.attrs.storagetype || "uint8").toLowerCase(),
      endian: (c.attrs.endian || "big").toLowerCase() === "little" ? "little" : "big",
    }));
    if (!convs.length) convs.push({ units: "", expr: "x", format: "0", storagetype: "uint8", endian: "big" });
    for (const ecu of ep.children.filter((c) => c.tag === "ecu")) {
      const addrNode = ecu.children.find((c) => c.tag === "address");
      if (!addrNode) continue;
      const address = parseInt(addrNode.text.trim().split(/\s+/)[0], 16);
      if (isNaN(address)) continue;
      const bit = addrNode.attrs.bit != null ? +addrNode.attrs.bit : null;
      const len = bit != null ? 1 : Math.max(+(addrNode.attrs.length || 1), sizeOf(convs[0].storagetype));
      const group = (ep.attrs.group || "").toLowerCase();
      const subgroup = (ep.attrs.subgroup || "").toLowerCase();
      const p: LParam = {
        id: ep.attrs.id,
        name: ep.attrs.name,
        desc: ep.attrs.desc || "",
        group,
        subgroup,
        address,
        bit,
        conv: convs[0],
        convs,
        len,
        kind: address < 0x1c ? 2 : len - 1,
        pollable: group === "0x0b" && subgroup === "0x01" && len <= 2,
      };
      for (const id of ecu.attrs.id.split(",").map((s) => s.trim()).filter(Boolean)) {
        if (!byEcu.has(id)) byEcu.set(id, []);
        byEcu.get(id)!.push(p);
      }
    }
  }
  return {
    ecuIds: [...byEcu.keys()].sort(),
    byEcu,
    protocol: { baud: +(proto.attrs.baud || 9600), parity: proto.attrs.parity || "2" },
  };
}

export const columnName = (p: LParam) => `${p.name} (${p.conv.units})`;
export const paramDecimals = (p: LParam) => decimalsOf(p.conv.format);

/** Unique DS2 address entries for a parameter set + where each parameter's bytes are in the response. */
export interface PollPlan {
  entries: { addr: number; kind: number; len: number }[];
  offsets: number[]; // per parameter, byte offset in response data
  dataLen: number;
}
export function buildPollPlan(params: LParam[]): PollPlan {
  const entries: PollPlan["entries"] = [];
  const key = new Map<string, number>(); // addr/kind -> byte offset
  const offsets: number[] = [];
  let off = 0;
  for (const p of params) {
    const k = `${p.address}/${p.kind}/${p.len}`;
    if (!key.has(k)) {
      key.set(k, off);
      entries.push({ addr: p.address, kind: p.kind, len: p.len });
      off += p.len;
    }
    offsets.push(key.get(k)!);
  }
  return { entries, offsets, dataLen: off };
}

/** Same decoding as RomRaider's EcuParameterConvertorImpl. */
export function decodeParam(p: LParam, data: number[] | Uint8Array, offset: number): number {
  if (offset + p.len > data.length) return NaN;
  let u = 0;
  for (let i = 0; i < p.len; i++) u = u * 256 + data[offset + i];
  if (p.bit != null) return (u >> p.bit) & 1 ? 1 : 0;
  if (p.conv.endian === "little" && p.len === 2) u = data[offset] + data[offset + 1] * 256;
  let x = u;
  const st = p.conv.storagetype;
  if (!st.startsWith("uint")) {
    if (p.len === 1 && x > 127) x -= 256;
    else if (p.len === 2 && x > 32767) x -= 65536;
  }
  return compileExpr(p.conv.expr)(x);
}

/** Preset matching the user's RomRaider logs, plus the recommended MS41.3 / knock channels. */
export const PRESET_NAMES = [
  "..ECT", "..IGN", "..IPW", "..Load", "..Load.x", "..MAF", "..MAF.x", "..RPM", ".IACV", ".STFT1", "..IAT", "..IPW_Base",
  "..Knock", "Knock Retard - Global", "..TPS", ".AFR_Target", ".LTFT1", ".LTFT2", ".STFT2", ".V_Batt", ".V_MAF", "/VS",
  "Knock Sensor Cylinder 1", "Knock Sensor Cylinder 2", "Knock Sensor Cylinder 3", "Knock Sensor Cylinder 4",
  "Knock Sensor Cylinder 5", "Knock Sensor Cylinder 6",
];
