// Data filters, per-cell statistics and the "Tuning V1" spreadsheet maths.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compile } from "../src/lib/expr.ts";
import { parseCSV, updateDerived, type Log } from "../src/lib/log.ts";
import { computeMask, DEFAULT_FILTERS, logGetter, timeCut } from "../src/lib/filters.ts";
import { cellStats, DEFAULT_AFR_TARGET, fuelSuggestion, parseGridTSV, sampleGrid, targetFor, timingSuggestion } from "../src/lib/tuning.ts";

const mkLog = (): Log => ({
  name: "t", t: [10, 10.1, 10.2, 10.3, 10.4, 10.5],
  cols: [
    { name: "..RPM (RPM)", data: [900, 2500, 4000, 4000, 3000, 2000] },
    { name: "..TPS (%)", data: [0, 0, 80, 82, 84, 1] },
    { name: "AEM UEGO Wideband [9600 baud] (AFR Gasoline)", data: [14.7, 99.9, 12.1, 11.9, 12.0, 14.7] },
    { name: "..ECT (°C)", data: [90, 90, 90, 90, 90, 90] },
  ],
  base: 4,
});

test("and / or / not / time in formulas", () => {
  const log = mkLog();
  const get = logGetter(log);
  assert.equal(compile("1 and 0 or 1", get)(0), 1);
  assert.equal(compile("not ([TPS] > 50)", get)(2), 0);
  assert.equal(compile("[TPS] < 2 && [RPM] > 1300", get)(1), 1);
  assert.equal(compile("!([RPM] > 1000) || [TPS] > 90", get)(0), 1);
  assert.equal(compile("[TPS] > 90", get)(4), 0);
  assert.ok(Math.abs(compile("time", get)(3) - 0.3) < 1e-9, "time starts at 0");
  assert.equal(compile("[RPM] > 1000 and [RPM] < 3000", get)(4), 0);
});

test("built-in data filters cut out decel, bad AFR and transients", () => {
  const log = mkLog();
  const r = computeMask(log, DEFAULT_FILTERS);
  // 1: decel (TPS 0, 2500 rpm) and AFR 99.9 · 2: throttle jump 0→80 · 5: throttle 100→1
  assert.deepEqual([...r.mask], [0, 1, 1, 0, 0, 1]);
  assert.equal(r.excluded, 3);
  assert.deepEqual(r.per["afr-range"], { n: 1 });
  assert.ok(!("afr-range" in r.per && "skip" in r.per["afr-range"]));
  assert.equal(r.per["off-throttle"], undefined, "filters that are off do not run");
  const missing = computeMask(log, [{ id: "x", name: "x", expr: "[Boost] > 1", on: true }]);
  assert.match((missing.per.x as { skip: string }).skip, /not in this log/);
  const cut = timeCut(0.15, 0.35);
  assert.deepEqual([...computeMask(log, [cut]).mask], [0, 0, 1, 1, 0, 0]);
});

test("cell statistics: nearest cell, filter, lag, std dev", () => {
  const xd = [55, 70, 160, 160, 160], yd = [500, 500, 3000, 3000, 3000];
  const v = [14, 15, 12, 13, 14];
  const cs = cellStats(xd, yd, [50, 75, 150], [450, 3000], v);
  assert.equal(cs.n[0], 1); // 55 → 50
  assert.equal(cs.n[1], 1); // 70 → 75
  assert.equal(cs.n[3 + 2], 3);
  assert.equal(cs.mean[5], 13);
  assert.equal(cs.min[5], 12); assert.equal(cs.max[5], 14);
  assert.ok(Math.abs(cs.sd[5] - 1) < 1e-9);
  const f = cellStats(xd, yd, [50, 75, 150], [450, 3000], v, { pass: (i) => i !== 2, lag: 1 });
  // sample 3 takes value of sample 4; sample 4 has no later sample → itself
  assert.equal(f.n[5], 2); assert.equal(f.mean[5], 14);
});

test("fuel correction matches the spreadsheet (3000 rpm, 330 mg/stroke)", () => {
  // Tuning V1.xlsx: IPW 2.0087 ms, AFR measured 14.93, target 14.6, corrFact 0.7 → 2.040481486
  const s = fuelSuggestion([2.0087], Float64Array.of(14.93), Int32Array.of(5), [14.6], 0.7, 3);
  assert.ok(Math.abs(s.v[0] - 2.040481486) < 1e-6, String(s.v[0]));
  assert.ok(s.cells.has(0));
  assert.ok(Math.abs(s.delta[0] - 1.5822) < 1e-3);
  const few = fuelSuggestion([2.0087], Float64Array.of(14.93), Int32Array.of(2), [14.6], 0.7, 3);
  assert.equal(few.cells.size, 0, "not enough samples");
});

test("timing correction matches the spreadsheet (4600 rpm, 1020/1200 mg/stroke)", () => {
  // Ignition sheet: 7.15° with knock −0.08 → 7.062; 3.775° with −0.26 → 3.489 (factor 1.1)
  const s = timingSuggestion([7.15, 3.775, 10], Float64Array.of(-0.08, -0.26, 0), Int32Array.of(4, 4, 9), 1.1, 3);
  assert.ok(Math.abs(s.v[0] - 7.062) < 1e-9 && Math.abs(s.v[1] - 3.489) < 1e-9);
  assert.equal(s.v[2], 10, "no knock → unchanged, timing is never added");
  assert.deepEqual([...s.cells], [0, 1]);
});

test("AFR target table: default, lookup, paste from Excel", () => {
  const g = DEFAULT_AFR_TARGET;
  assert.equal(g.x.length, 20); assert.equal(g.y.length, 20);
  assert.equal(sampleGrid(g, 330, 3000), 14.6);
  assert.equal(sampleGrid(g, 1200, 6500), 11.5);
  assert.equal(sampleGrid(g, 455, 3000), 13.75); // halfway 410→500 = 14 → 13.5
  assert.equal(targetFor(g, [50, 2000], [450])[1], 11);
  const tsv = "\t50\t75\n450\t14,6\t14.5\n800\t14.2\t14.0\n";
  assert.deepEqual(parseGridTSV(tsv), { x: [50, 75], y: [450, 800], v: [14.6, 14.5, 14.2, 14] });
  assert.equal(parseGridTSV("garbage"), null);
});

test("filters on the real log", () => {
  const dir = fileURLToPath(new URL("../../", import.meta.url));
  const f = existsSync(dir) ? readdirSync(dir).find((n) => /^romraiderlog_.*\.csv$/i.test(n)) : undefined;
  if (!f) return;
  const log = parseCSV(new TextDecoder("windows-1252").decode(readFileSync(dir + f)), f);
  updateDerived(log, 1);
  const r = computeMask(log, DEFAULT_FILTERS);
  for (const fl of DEFAULT_FILTERS.filter((x) => x.on)) assert.ok(r.per[fl.id] && "n" in r.per[fl.id], `${fl.name} runs on a RomRaider log`);
  assert.ok(r.excluded < log.t.length, "not everything is cut out");
});
