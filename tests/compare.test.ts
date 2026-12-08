// Pull detection, log compare, table links, category icons and the Analyze view migration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseCSV, type Log } from "../src/lib/log.ts";
import { DEFAULT_PULL, detectPulls, pullChannel, pullLabel, pullThreshold, type PullOpts } from "../src/lib/pulls.ts";
import { computeMask, cutRange, DEFAULT_FILTERS, pullKeep, timeCut, timeKeep } from "../src/lib/filters.ts";
const FIXED: PullOpts = { ...DEFAULT_PULL, mode: "fixed", tps: 70, minDur: 1 };
import { meanDiff, segmentSeries, valueAt } from "../src/lib/compare.ts";
import { catIcon, catLabel, relatedTables } from "../src/lib/related.ts";
import { DEFAULT_VIEWS, MAP_VIEW, migrateViews, sameView, TEMPLATES, type View } from "../src/lib/views.ts";

/** 10 Hz log: idle, pull 1 (2 s, with a 0.2 s shift dip), cruise, pull 2 (1.5 s, knock), a 0.5 s blip. */
function mkLog(): Log {
  const t: number[] = [], tps: number[] = [], rpm: number[] = [], wb: number[] = [], kn: number[] = [], vm: number[] = [], load: number[] = [];
  const seg = (dur: number, f: (k: number) => [number, number, number, number, number, number]) => {
    const n = Math.round(dur * 10);
    for (let k = 0; k < n; k++) { const [a, b, c, d, e, l] = f(k); t.push(t.length / 10); tps.push(a); rpm.push(b); wb.push(c); kn.push(d); vm.push(e); load.push(l); }
  };
  seg(1, () => [0, 900, 14.7, 0, 1.2, 150]);
  seg(1, (k) => [90, 2500 + k * 200, 12.5 - k * 0.05, 0, 3 + k * 0.1, 600 + k]);
  seg(0.2, () => [10, 4300, 99.9, 0, 2, 300]); // shift: throttle dip + fuel cut reading
  seg(1, (k) => [95, 3500 + k * 250, 12.0, 0, 4.0 + k * 0.1, 700]);
  seg(2, () => [20, 3000, 14.7, 0, 2.2, 300]);
  seg(1.5, (k) => [100, 3000 + k * 200, 11.8, k === 5 || k === 6 ? -1.5 : k === 9 ? -0.75 : 0, 4.5, 800]);
  seg(1, () => [0, 2000, 14.7, 0, 1.5, 150]);
  seg(0.5, () => [100, 2500, 13, 0, 3, 400]); // blip: too short
  seg(1, () => [0, 1500, 14.7, 0, 1.5, 150]);
  return {
    name: "mk", t, base: 6,
    cols: [
      { name: "..TPS (%)", data: tps }, { name: "..RPM (RPM)", data: rpm }, { name: "AEM UEGO Wideband [9600 baud] (AFR Gasoline)", data: wb },
      { name: "..Knock (° Cor)", data: kn }, { name: ".V_MAF (VDC)", data: vm }, { name: "..Load (mg/stroke)", data: load },
    ],
  };
}

test("pulls: throttle runs, shift dips merged, short blips ignored, peaks", () => {
  const log = mkLog();
  const ps = detectPulls(log, FIXED);
  assert.equal(ps.length, 2);
  const [a, b] = ps;
  assert.equal(a.n, 1);
  assert.ok(Math.abs(a.t0 - 1) < 1e-9 && Math.abs(a.t1 - 3.1) < 1e-9, `pull 1 spans the shift: ${a.t0}–${a.t1}`);
  assert.equal(a.rpmStart, 2500);
  assert.equal(a.rpmMax, 5750);
  assert.equal(a.afrMax, 12.5, "99.9 during the shift is not an AFR reading");
  assert.equal(a.afrMin, 12.0);
  assert.equal(a.knockMin, 0);
  assert.equal(a.knockEvents, 0);
  assert.equal(b.knockMin, -1.5);
  assert.equal(b.knockEvents, 2);
  assert.equal(b.vmafMax, 4.5);
  assert.equal(log.cols[3].data[b.at.knock], -1.5, "peak index points at the worst knock");
  assert.match(pullLabel(b), /^#2 · 3000→5800 rpm · 1\.4 s$/);
  // settings: a lower threshold finds the cruise too, a longer minimum drops pull 2
  assert.equal(detectPulls(log, { ...FIXED, tps: 15 }).length, 1, "at 15 % the cruise (20 %) joins both pulls into one");
  assert.equal(detectPulls(log, { ...FIXED, minDur: 1.6 }).length, 1);
  assert.deepEqual(detectPulls({ ...log, cols: log.cols.slice(1) }), [], "no throttle channel → no pulls");
});

test("pulls: auto threshold follows the log's max throttle (WOT reads ~76 % on this car)", () => {
  // WOT = 76 %, ramps through 68–74 %
  const tps = [0, 40, 68, 74, 76, 76, 76, 76, 76, 76, 76, 76, 69, 20, 0, 50, 65, 65, 65, 65, 65, 65, 65, 65, 65, 0];
  const log: Log = { name: "a", t: tps.map((_, i) => i / 10), base: 1, cols: [{ name: "..TPS (%)", data: tps }] };
  assert.equal(pullThreshold(log).max, 76);
  assert.equal(pullThreshold(log).tps, 69.9);
  const ps = detectPulls(log);
  assert.equal(ps.length, 1, "the 65 % part-throttle run is not a pull");
  assert.equal(ps[0].i0, 3);
  assert.equal(ps[0].i1, 11);
  assert.equal(detectPulls(log, FIXED).length, 0, "fixed 70 % with a 1 s minimum would miss it");
  // a log that never gets near WOT has no pulls in auto mode (floor 60 %)
  const low: Log = { ...log, cols: [{ name: "..TPS (%)", data: tps.map((v) => Math.min(v, 55)) }] };
  assert.equal(pullThreshold(low).tps, 60);
  assert.equal(detectPulls(low).length, 0);
});

test("filters: keep only pulls, one pull, or a time range", () => {
  const log = mkLog();
  const pc = pullChannel(log, FIXED);
  const out = DEFAULT_FILTERS.find((f) => f.id === "outside-pulls")!;
  const r = computeMask(log, [{ ...out, on: true }], FIXED);
  assert.ok(pc.every((p, i) => (p === 0) === (r.mask[i] === 1)), "outside pulls = cut out");
  const only2 = computeMask(log, [pullKeep(2)], FIXED);
  assert.ok(pc.every((p, i) => (p === 2) === (only2.mask[i] === 0)));
  const keep = computeMask(log, [timeKeep(1, 2)]);
  assert.ok(log.t.every((t, i) => (t >= 1 && t <= 2) === (keep.mask[i] === 0)));
  assert.deepEqual(cutRange(timeCut(76.3, 81.1)), [76.3, 81.1]);
  assert.equal(cutRange(timeKeep(1, 2)), null);
});

test("compare: time and RPM alignment, interpolation, mean difference", () => {
  const log = mkLog();
  const [p1, p2] = detectPulls(log, FIXED);
  const A = { log, i0: p1.i0, i1: p1.i1 }, B = { log, i0: p2.i0, i1: p2.i1 };
  const ta = segmentSeries(A, 2, "time");
  assert.equal(ta.x[0], 0);
  assert.equal(ta.x.length, p1.i1 - p1.i0 + 1);
  const ra = segmentSeries(A, 2, "rpm", 100);
  assert.ok(ra.x.every((x, i) => i === 0 || x > ra.x[i - 1]), "RPM bins ascending");
  assert.ok(ra.x.every((x) => x % 100 === 0));
  const rb = segmentSeries(B, 2, "rpm", 100);
  assert.equal(valueAt(rb, 3000), 11.8);
  assert.ok(Number.isNaN(valueAt(rb, 100)), "outside the data → NaN");
  assert.equal(valueAt({ x: [0, 10], y: [0, 100] }, 2.5), 25);
  const d = meanDiff({ x: [0, 1, 2, 3], y: [10, 10, 10, 10] }, { x: [1, 2, 3, 4], y: [12, 12, 12, 12] });
  assert.equal(d.diff, 2);
  assert.equal(d.from, 1);
  assert.equal(d.to, 3);
  assert.equal(meanDiff({ x: [0, 1], y: [1, 1] }, { x: [5, 6], y: [1, 1] }).n, 0, "no overlap");
});

const DIR = new URL("../../", import.meta.url);
const logs = (() => { try { return readdirSync(fileURLToPath(DIR)).filter((n) => /^romraiderlog_.*\.csv$/i.test(n)); } catch { return []; } })();
test("pulls in the real logs: inside the log, sane peaks", { skip: !logs.length && "no logs next to the app" }, () => {
  let total = 0;
  for (const n of logs) {
    const f = new URL(n, DIR);
    if (!existsSync(f)) continue;
    const log = parseCSV(new TextDecoder("windows-1252").decode(readFileSync(f)), n);
    for (const p of detectPulls(log)) {
      total++;
      assert.ok(p.i0 <= p.i1 && p.i1 < log.t.length);
      assert.ok(p.t1 - p.t0 >= DEFAULT_PULL.minDur);
      assert.ok(!(p.afrMin < 9) && !(p.afrMax > 18), `${n} #${p.n}: AFR ${p.afrMin}–${p.afrMax}`);
      assert.ok(p.knockMin <= 0);
    }
  }
  assert.ok(total >= 0);
});

const NAMES = [
  "Fuel Injection - Base", "Fuel Injection - Base - VANOS Correction", "WBO2 AFR Target", "MAF", "Fuel Injector - Dead Time / Latency",
  "Ignition Timing - Base", "Ignition Timing - Base 2", "Ignition Timing - Base - VANOS Correction", "Max. Knock Retard",
  "Knock Detection Window - Start - Cylinder 1", "Knock Detection Window - Start - Cylinder 2", "Knock Detection Window - Start - Cylinder 3",
  "Boost PWM - Nominal - Map 1", "Boost PWM - Nominal - Map 2", "Boost PWM - Knock Compensation", "Nominal Idle Speed",
];
test("table links: fuel ↔ AFR target, ignition ↔ VANOS correction, siblings", () => {
  const fuel = relatedTables("Fuel Injection - Base", NAMES).map((r) => r.name);
  assert.ok(fuel.includes("WBO2 AFR Target"));
  assert.ok(fuel.includes("Fuel Injection - Base - VANOS Correction"));
  assert.ok(fuel.includes("MAF"));
  assert.ok(!fuel.includes("Fuel Injection - Base"), "not linked to itself");
  assert.ok(relatedTables("WBO2 AFR Target", NAMES).some((r) => r.name === "Fuel Injection - Base"), "links work both ways");
  const ign = relatedTables("Ignition Timing - Base", NAMES).map((r) => r.name);
  assert.ok(ign.includes("Ignition Timing - Base - VANOS Correction") && ign.includes("Ignition Timing - Base 2") && ign.includes("Max. Knock Retard"));
  const kw = relatedTables("Knock Detection Window - Start - Cylinder 1", NAMES).map((r) => r.name);
  assert.deepEqual(kw, ["Knock Detection Window - Start - Cylinder 2", "Knock Detection Window - Start - Cylinder 3"]);
  assert.ok(relatedTables("Boost PWM - Nominal - Map 1", NAMES).some((r) => r.name === "Boost PWM - Knock Compensation"));
  assert.deepEqual(relatedTables("Something Else", NAMES), []);
});

test("category icons and labels", () => {
  const cases: [string, string][] = [
    ["Fuel", "fuel"], ["Ignition Timing", "ignition"], ["Knock", "knock"], ["Deceleration", "decel"], ["Acceleration", "accel"],
    ["Diagnostic Trouble Codes", "dtc"], ["Oxygen Sensors", "o2"], ["Wideband O2", "lambda"], ["Adaptive Fuel Learning", "adapt"],
    ["Limiters", "limit"], ["Ignition Retard Rev Limiter", "limit"], ["OBD2 Readiness Monitors", "obd"], ["Idle Air Control Valve", "valve"],
    ["Idle Speed Regulation", "idle"], ["AlphaN", "throttle"], ["Catalyst Heating", "cat"], ["Boost Control PWM", "boost"],
    ["Forced Induction", "turbo"], ["0-5V Sensor Inputs", "sensor"], ["Sensors Scaling", "scale"], ["Control Bits", "bits"],
    ["FlexFuel", "flex"], ["Speed Density", "pressure"], ["Secondary Air Pump", "air"], ["Closed Loop", "loop"],
    ["Fuel / Ignition Timing - Axis", "axis"], ["CEL Flash - Warn Conditions", "lamp"], ["Muffler Flap", "exhaust"], ["Checksum", "check"],
    ["VANOS", "vanos"], ["Special Functions/Thresholds", "special"], ["*** CUSTOM  MS41.3  FEATURES BELOW ***", "custom"],
    ["*** REFERENCE ONLY - Software Limits ***", "ref"], ["Switched Ignition Retard", "ignition"], ["Whatever", "other"],
  ];
  for (const [c, k] of cases) assert.equal(catIcon(c), k, c);
  assert.equal(catLabel("*** CUSTOM  MS41.3  FEATURES BELOW ***"), "Custom MS41.3 features");
  assert.equal(catLabel("Fuel"), "Fuel");
});

test("views: workflow defaults, v1 → v2 migration keeps user work", () => {
  assert.deepEqual(DEFAULT_VIEWS.map((v) => v.name), ["Log", "Fuel", "Timing", "MAF", "Compare"]);
  assert.ok(DEFAULT_VIEWS.every((v) => v.desc && v.desc.length > 20), "every built-in says what it's for");
  assert.ok(!DEFAULT_VIEWS.some((v) => v.id === "afr-table"), "AFR by RPM × Load is gone");
  assert.deepEqual(migrateViews(null, 1).map((v) => v.id), DEFAULT_VIEWS.map((v) => v.id));

  // a v1 save: untouched built-ins, an edited Knock chart, a renamed fuel view, an own view
  const knockEdited = { ...TEMPLATES[1], name: "Knock & timing", desc: undefined, graphs: [{ ch: ["@knock"] }] };
  const v1: View[] = [
    { ...TEMPLATES[0], name: "Fueling", desc: undefined } as View,
    knockEdited as View,
    { ...TEMPLATES[2], name: "MAF", desc: undefined } as View,
    { ...TEMPLATES[3], name: "AFR vs RPM", desc: undefined } as View,
    { id: "afr-table", kind: "table", name: "AFR by RPM × Load", x: "@load", y: "@rpm", z: "@wb", stat: "mean", xBins: [], yBins: [], filters: [], visOnly: false, axesFrom: "Fuel Injection - Base", minHits: 1 },
    { id: "fuel-tune", kind: "fuel", name: "My fuel", table: "Fuel Injection - Base", afr: "@wb", targetFrom: "table", strength: 0.5, minHits: 3, show: "error" },
    { id: "timing-tune", kind: "timing", name: "Timing correction", table: "Ignition Timing - Base", knock: "@knock", stat: "mean", strength: 1.1, minHits: 3, show: "knock" },
    { id: "maf-table", kind: "table", name: "AFR error by MAF V", x: "@vmaf", y: "", z: "AFR error % (WB/target−1)", stat: "mean", xBins: [1, 2], yBins: [], filters: [], visOnly: false },
    { id: "own1", kind: "scatter", name: "Mine", x: "@rpm", y: "@ign", z: "", filters: [], visOnly: false },
  ];
  const m = migrateViews(v1, 1);
  // the user changed the MAF histogram (bins), so it stays and the MAF correction page comes after it
  assert.deepEqual(m.map((v) => v.id), ["map", "fuel-tune", "timing-tune", "maf-table", "maf-tune", "compare", "knock", "own1"]);
  const byId = (id: string) => m.find((v) => v.id === id)!;
  assert.equal(m[3].name, "MAF", "renamed: the user kept the old name");
  assert.deepEqual((m[3] as { xBins: number[] }).xBins, [1, 2], "settings kept");
  assert.equal(m[1].name, "My fuel", "a name the user chose stays");
  assert.equal((m[1] as { strength: number }).strength, 0.5);
  assert.equal(m[2].name, "Timing");
  assert.ok(sameView(byId("knock"), knockEdited), "edited built-in kept as is");
  // v2: saved order kept, map placeholder replaced by the current map view
  const v3 = migrateViews([byId("compare"), { ...MAP_VIEW, name: "old" }, byId("own1")], 3);
  assert.deepEqual(v3.map((v) => v.id), ["compare", "map", "maf-tune", "own1"], "v3: saved order kept (+ the new MAF page once)");
  assert.equal(v3[1].name, "Log");
  assert.equal(migrateViews([byId("own1")], 3)[0].id, "map", "map view is always there");
  // v2 → v3: Log first, MAF behind Timing, the rest in the user's order
  const v2 = [m[3], m[1], m[2], { ...MAP_VIEW }, byId("compare"), byId("own1")] as View[];
  assert.deepEqual(migrateViews(v2, 2).map((v) => v.id), ["map", "fuel-tune", "timing-tune", "maf-table", "maf-tune", "compare", "own1"]);
  // v3 → v4: an unchanged MAF histogram tab becomes the MAF correction page in place
  const oldMaf = { id: "maf-table", kind: "table", name: "MAF", desc: "Mean AFR error per MAF voltage: shows where the MAF curve reads too high or too low (a wrong curve shifts every fuel cell).", x: "@vmaf", y: "", z: "AFR error % (WB/target−1)", stat: "mean", xBins: [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4, 4.25, 4.5, 4.75, 5], yBins: [], filters: [], visOnly: false } as View;
  assert.deepEqual(migrateViews([MAP_VIEW, m[1], m[2], oldMaf, byId("compare")], 3).map((v) => v.id), ["map", "fuel-tune", "timing-tune", "maf-tune", "compare"]);
  assert.deepEqual(migrateViews([MAP_VIEW, byId("own1")], 3).map((v) => v.id), ["map", "maf-tune", "own1"], "added once if missing");
  assert.equal(migrateViews(DEFAULT_VIEWS, 4).filter((v) => v.kind === "maf").length, 1, "current layout untouched");
});

test("table pickers: only tables whose axes are logged", { skip: !(logs.length && existsSync(new URL("MS41 ECU Definitions v0.46.2_modified.xml", DIR))) && "needs the definition, a BIN and a log" }, async () => {
  const { loadDefs, resolveRom, detectRom } = await import("../src/lib/romdef.ts");
  const { loggedTables } = await import("../src/lib/mapping.ts");
  const binName = readdirSync(fileURLToPath(DIR)).find((n) => /SHINDE1.*\.bin$/i.test(n));
  if (!binName) return;
  const defs = loadDefs(readFileSync(new URL("MS41 ECU Definitions v0.46.2_modified.xml", DIR), "utf8"));
  const bin = new Uint8Array(readFileSync(new URL(binName, DIR)));
  const resolved = resolveRom(defs, detectRom(defs, bin)[0]);
  const log = parseCSV(new TextDecoder("windows-1252").decode(readFileSync(new URL(logs[0], DIR))), logs[0]);
  const all = loggedTables(resolved, bin, false, null);
  const got = loggedTables(resolved, bin, false, log);
  assert.ok(got.length > 0 && got.length < all.length, `${got.length} of ${all.length}`);
  assert.equal(got[0], "Fuel Injection - Base");
  assert.ok(got.includes("Ignition Timing - Base"));
  assert.ok(!got.includes("MAF"), "MAF has a static voltage axis, nothing logged feeds it");
  // a saved axis choice makes a table count as logged
  const ex = all.find((n) => !got.includes(n))!;
  const rpm = log.cols.find((c) => /RPM/.test(c.name))!.name;
  assert.ok(loggedTables(resolved, bin, false, log, ["3D"], { [ex]: { x: rpm, y: rpm } }).includes(ex));
});
