// Core library tests. Real-file tests use the definitions/BIN/log one folder up (../) and are skipped if absent.
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { changedCells, detectRom, loadDefs, readTable, resolveRom, writeCells, writeSwitch } from "../src/lib/romdef.ts";
import { buildPollPlan, decodeParam, parseLoggerDef, type LParam } from "../src/lib/loggerdef.ts";
import { parseCSV, toCSV, updateDerived, AFR_ERR } from "../src/lib/log.ts";
import { opInterp, opMul, pasteTSV } from "../src/lib/tableops.ts";
import { frac, interp } from "../src/lib/mapping.ts";
import { rateImpact } from "../src/lib/params.ts";

const DIR = new URL("../../", import.meta.url);
const f = (n: string) => new URL(n, DIR);
const ECU = f("MS41 ECU Definitions v0.46.2_modified.xml");
const LOG = f("MS41 Logger Definitions_modifed.xml");
// first SHINDE1 bin / a 196-sample RomRaider log in ../ (names not hard-coded: they can contain a VIN)
const pick = (re: RegExp) => {
  try {
    const n = readdirSync(fileURLToPath(DIR)).filter((x) => re.test(x)).sort()[0];
    return n ? f(n) : f("__missing__");
  } catch {
    return f("__missing__");
  }
};
const BIN = pick(/SHINDE1.*\.bin$/i);
const CSV = pick(/^romraiderlog_.*_140929\.csv$/i);
const have = existsSync(ECU) && existsSync(BIN);

test("ROM: detect SS1v2 and read known values", { skip: !have }, () => {
  const defs = loadDefs(readFileSync(ECU, "utf8"));
  const bin = new Uint8Array(readFileSync(BIN));
  const hits = detectRom(defs, bin);
  assert.equal(hits[0], "SS1v2");
  const r = resolveRom(defs, "SS1v2");
  assert.deepEqual(r.chain, ["BMWMS41BASE", "ID12_BASE", "SS1v0", "SS1v2"]);
  const ign = readTable(r.tables.get("Ignition Timing - Base")!, bin);
  assert.equal(ign.sx, 20);
  assert.equal(ign.values[9 * 20 + 13].toFixed(2), "4.15"); // 4200 rpm / 1200 mg
  assert.equal(ign.x!.labels[13], "1200");
  assert.equal(ign.y!.labels[9], "4200");
  const maf = readTable(r.tables.get("MAF")!, bin);
  assert.ok(maf.isMAF);
  assert.equal(maf.values[255].toFixed(1), "1310.4");
  const sw = readTable(r.tables.get("AlphaN or MAF or Speed Density")!, bin);
  assert.equal(sw.states![sw.active!].name, "MAF Mode");
});

test("ROM: write cells round-trip, quantisation, clamp, changed set", { skip: !have }, () => {
  const defs = loadDefs(readFileSync(ECU, "utf8"));
  const bin = new Uint8Array(readFileSync(BIN));
  const r = resolveRom(defs, "SS1v2");
  const t = r.tables.get("Ignition Timing - Base")!;
  const m = readTable(t, bin);
  const { bin: b2, clamped } = writeCells(bin, m, [{ x: 13, y: 15, v: 7.0 }, { x: 0, y: 0, v: 999 }]);
  assert.equal(clamped, 1);
  const m2 = readTable(t, b2);
  assert.ok(Math.abs(m2.values[15 * 20 + 13] - 7.0) <= 0.375 / 2 + 1e-9, "quantised to 0.375° steps");
  assert.deepEqual([...changedCells(m2, b2, bin)].sort((a, b) => a - b), [0, 15 * 20 + 13]);
  assert.equal(bin[0x3cde], new Uint8Array(readFileSync(BIN))[0x3cde], "original untouched");
  // multiply 16-bit table
  const maf = readTable(r.tables.get("MAF")!, bin);
  const all = { x0: 0, y0: 0, x1: 15, y1: 15 };
  const b3 = writeCells(bin, maf, opMul(maf, all, 36)).bin;
  const maf3 = readTable(r.tables.get("MAF")!, b3);
  assert.ok(Math.abs(maf3.values[255] / maf.values[255] - 1.36) < 0.001);
  // switch
  const swT = r.tables.get("AlphaN or MAF or Speed Density")!;
  const sw = readTable(swT, bin);
  const b4 = writeSwitch(bin, sw, 0);
  assert.equal(readTable(swT, b4).active, 0);
});

test("Logger def: SHINDE1 params, poll plan and decoding", { skip: !existsSync(LOG) }, () => {
  const ld = parseLoggerDef(readFileSync(LOG, "utf8"));
  const ps = ld.byEcu.get("SHINDE1")!;
  assert.ok(ps.length > 80);
  const by = (n: string) => ps.find((p) => p.name === n)!;
  const rpm = by("..RPM"), tps = by("..TPS"), vmaf = by(".V_MAF"), knock = by("..Knock"), loadx = by("..Load.x");
  assert.equal(rpm.address, 0xda2a);
  assert.equal(rpm.kind, 1);
  assert.equal(tps.address, 0xe8d0);
  assert.equal(tps.kind, 0);
  assert.equal(vmaf.kind, 2, "ADC procedure for address < 0x1C");
  assert.equal(loadx.address, 0xe80a);
  const plan = buildPollPlan([rpm, tps, vmaf, knock, rpm]);
  assert.equal(plan.entries.length, 4, "duplicates removed");
  assert.equal(plan.dataLen, 2 + 1 + 2 + 1);
  const data = [0x19, 0x0f /* 6415 */, 193 /* 75.7% */, 0x00, 0xff /* 255*.01952 */, 126 /* -0.75 */, 0x19, 0x0f];
  assert.equal(decodeParam(rpm, data, plan.offsets[0]), 6415);
  assert.equal(decodeParam(tps, data, plan.offsets[1]).toFixed(1), "75.7");
  assert.equal(decodeParam(vmaf, data, plan.offsets[2]).toFixed(2), "4.98");
  assert.equal(decodeParam(knock, data, plan.offsets[3]), -0.75);
  assert.equal(plan.offsets[4], 0);
  const bitP = ps.find((p) => p.bit != null) as LParam;
  assert.equal(bitP.len, 1);
  assert.equal(decodeParam(bitP, [1 << bitP.bit!], 0), 1);
});

test("Logger def: per-parameter sample-rate impact", { skip: !existsSync(LOG) }, () => {
  const ps = parseLoggerDef(readFileSync(LOG, "utf8")).byEcu.get("SHINDE1")!;
  const by = (n: string) => ps.find((p) => p.name === n)!;
  const chosen = [by("..RPM"), by("..TPS"), by("SW - A/C (High load)")];
  const add = rateImpact(chosen, by(".V_MAF"))!;
  assert.equal(add.bytes, 2);
  assert.ok(add.rate < 0, "adding costs rate");
  const rm = rateImpact(chosen, by("..RPM"))!;
  assert.equal(rm.bytes, -2);
  assert.ok(rm.rate > 0, "removing gains rate");
  assert.equal(rateImpact(chosen, by("SW - Theft Deterrent System"))!.bytes, 0, "another bit of the same 0xFD18 byte is free");
  assert.equal(rateImpact([], by("..RPM")), null);
  assert.equal(rateImpact([by("..RPM")], by("..RPM")), null);
});

test("Log: parse RomRaider CSV, derived channels, CSV round trip", { skip: !existsSync(CSV) }, () => {
  const log = parseCSV(readFileSync(CSV, "latin1"), "x.csv");
  assert.equal(log.t.length, 196);
  assert.ok(log.cols.some((c) => /Wideband/.test(c.name)));
  updateDerived(log, 1);
  assert.ok(log.cols.some((c) => c.name === AFR_ERR));
  const again = parseCSV(toCSV(log), "y.csv");
  assert.equal(again.t.length, 196);
  assert.equal(again.cols.length, log.base);
  assert.equal(again.t[92].toFixed(3), log.t[92].toFixed(3));
});

test("Table ops: interpolation and paste", () => {
  const m = { sx: 3, sy: 2, values: [0, 5, 10, 10, 0, 30], x: { values: [0, 1, 4] }, y: { values: [0, 1] }, decimals: 1 } as never;
  const h = opInterp(m, { x0: 0, y0: 0, x1: 2, y1: 0 }, "h");
  assert.deepEqual(h.map((e) => e.v), [0, 2.5, 10]); // axis-weighted (1/4 of the way)
  const v = opInterp(m, { x0: 0, y0: 0, x1: 0, y1: 1 }, "v");
  assert.deepEqual(v.map((e) => e.v), [0, 10]);
  const p = pasteTSV(m, { x0: 1, y0: 0, x1: 1, y1: 0 }, "1\t2\n3\t4");
  assert.deepEqual(p, [{ x: 1, y: 0, v: 1 }, { x: 2, y: 0, v: 2 }, { x: 1, y: 1, v: 3 }, { x: 2, y: 1, v: 4 }]);
  assert.equal(frac([0, 1, 4], 2.5), 1.5);
  assert.equal(interp(m, 0.5, 0), 2.5);
});

test("Log: the in-car logger's Clock (local) column is skipped, not a channel", () => {
  const csv = "Time (msec),Clock (local),..RPM (RPM)\r\n0,21:42:26.350,800\r\n100,21:42:26.450,820\r\n";
  const log = parseCSV(csv, "2026-12-02_2142_drive.csv");
  assert.deepEqual(log.cols.map((c) => c.name), ["..RPM (RPM)"]);
  assert.deepEqual(log.t, [0, 0.1]);
  assert.deepEqual(log.cols[0].data, [800, 820]);
});
