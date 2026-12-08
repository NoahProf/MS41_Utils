// Logic added with the UI redesign: change summaries, jump checks, file names, parameter groups, alarms.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { changedCells, loadDefs, readTable, resolveRom, writeCells, quantize } from "../src/lib/romdef.ts";
import { jumpCells, nextVersionName, tableChanges, DEFAULT_JUMPS } from "../src/lib/changes.ts";
import { parseLoggerDef } from "../src/lib/loggerdef.ts";
import { expectedRate, groupOf, PRESETS, presetIds } from "../src/lib/params.ts";
import { evalAlarms, DEFAULT_ALARMS } from "../src/lib/alarms.ts";
import { knockEvents, type Log } from "../src/lib/log.ts";

const DIR = new URL("../../", import.meta.url);
const f = (n: string) => new URL(n, DIR);
const pick = (re: RegExp) => {
  try { const n = readdirSync(fileURLToPath(DIR)).filter((x) => re.test(x)).sort()[0]; return n ? f(n) : f("__missing__"); } catch { return f("__missing__"); }
};
const ECU = f("MS41 ECU Definitions v0.46.2_modified.xml");
const LOGDEF = f("MS41 Logger Definitions_modifed.xml");
const BIN = pick(/SHINDE1.*\.bin$/i);
const have = existsSync(ECU) && existsSync(BIN);

test("next version name", () => {
  assert.equal(nextVersionName("tune_v14.bin"), "tune_v15.bin");
  assert.equal(nextVersionName("tune_v09.bin"), "tune_v10.bin");
  assert.equal(nextVersionName("rev7.bin"), "rev8.bin");
  assert.equal(nextVersionName("stock.bin"), "stock_mod.bin");
  assert.equal(nextVersionName("ms41_SHINDE1_partial_X_V42.bin"), "ms41_SHINDE1_partial_X_V43.bin");
});

test("quantize preview: 0.375° timing steps and clamping", { skip: !have }, () => {
  const defs = loadDefs(readFileSync(ECU, "utf8"));
  const bin = new Uint8Array(readFileSync(BIN));
  const m = readTable(resolveRom(defs, "SS1v2").tables.get("Ignition Timing - Base")!, bin);
  const q = quantize(m, 4.6);
  assert.equal(q.step, 0.375);
  assert.ok(Math.abs(q.stored - 4.6) <= 0.1875 + 1e-9);
  assert.equal(quantize(m, 999).clamped, true);
});

test("jump check + change summary on the timing map", { skip: !have }, () => {
  const defs = loadDefs(readFileSync(ECU, "utf8"));
  const bin = new Uint8Array(readFileSync(BIN));
  const r = resolveRom(defs, "SS1v2");
  const t = r.tables.get("Ignition Timing - Base")!;
  const m = readTable(t, bin);
  // drop one cell at 6500 rpm / 1200 mg by 4° → jump vs neighbours
  const k = 15 * 20 + 13;
  const b2 = writeCells(bin, m, [{ x: 13, y: 15, v: m.values[k] - 4 }]).bin;
  const m2 = readTable(t, b2);
  const ch = changedCells(m2, b2, bin);
  assert.deepEqual([...jumpCells(m2, ch, DEFAULT_JUMPS, m.values)], [k]);
  // small change in a flat area (5400 rpm / 200 mg) → no jump
  const kf = 12 * 20 + 4;
  const b3 = writeCells(bin, m, [{ x: 4, y: 12, v: m.values[kf] - 0.75 }]).bin;
  const m3 = readTable(t, b3);
  assert.equal(jumpCells(m3, changedCells(m3, b3, bin), DEFAULT_JUMPS, m.values).size, 0);
  // raising a cell toward its neighbour (gradient shrinks) is never a jump
  const b4 = writeCells(bin, m, [{ x: 13, y: 15, v: m.values[k] + 0.75 }]).bin;
  const m4 = readTable(t, b4);
  assert.equal(jumpCells(m4, changedCells(m4, b4, bin), DEFAULT_JUMPS, m.values).size, 0);
  const sum = tableChanges(r, ["Ignition Timing - Base", "MAF"], b2, bin, false);
  assert.equal(sum.length, 1);
  assert.equal(sum[0].cells, 1);
  assert.equal(sum[0].jumps, 1);
  assert.deepEqual(sum[0].jumpRows, ["6500"]);
  assert.ok(sum[0].dMin <= -3.8 && sum[0].dMin >= -4.2);
});

test("parameter groups, presets and expected rate", { skip: !existsSync(LOGDEF) }, () => {
  const ld = parseLoggerDef(readFileSync(LOGDEF, "utf8"));
  const ps = ld.byEcu.get("SHINDE1")!;
  const by = (n: string) => ps.find((p) => p.name === n)!;
  assert.equal(groupOf(by("..Knock")), "Ignition / Knock");
  assert.equal(groupOf(by("..IPW")), "Fuel");
  assert.equal(groupOf(by("..RPM")), "Engine");
  assert.equal(groupOf(by(".V_MAF")), "Sensors");
  for (const p of PRESETS) assert.ok(presetIds(ps, p.names).length >= 8, p.name);
  const tuning = presetIds(ps, PRESETS[0].names).map((id) => ps.find((p) => p.id === id)!);
  const rate = expectedRate(tuning);
  assert.ok(rate > 8 && rate < 20, `rate ${rate}`);
  assert.ok(expectedRate(tuning.slice(0, 5)) > rate);
});

test("alarms + knock events", () => {
  const log: Log = {
    name: "x", t: [0, 0.1, 0.2], base: 6,
    cols: [
      { name: "..RPM (RPM)", data: [6000, 6400, 6410] },
      { name: "..Knock (° Cor)", data: [0, -0.75, -2.25] },
      { name: "..Load (mg/stroke)", data: [1200, 1200, 1200] },
      { name: "AEM UEGO Wideband [9600 baud] (AFR Gasoline)", data: [11, 11, 12.6] },
      { name: ".AFR_Target (AFR)", data: [11.4, 11.4, 11.4] },
      { name: ".V_MAF (VDC)", data: [4.5, 4.9, 4.98] },
    ],
  };
  const a = evalAlarms(log, 2, DEFAULT_ALARMS, true).map((x) => x.kind);
  assert.deepEqual(a, ["KNOCK", "LEAN", "MAF SATURATED"]);
  assert.deepEqual(evalAlarms(log, 0, DEFAULT_ALARMS, true), []);
  assert.equal(evalAlarms(log, 1, { ...DEFAULT_ALARMS, knockDeg: 1 }, true).length, 0);
  assert.equal(knockEvents(log), 1);
});
