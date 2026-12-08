// Auto-record trigger and MAF curve correction.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AutoRecTrigger, DEFAULT_AUTOREC } from "../src/lib/autorec.ts";
import { mafStats, mafSuggestion } from "../src/lib/tuning.ts";

test("auto-record: starts above the threshold, stops after the hold time, leaves manual recordings alone", () => {
  const s = { ...DEFAULT_AUTOREC, on: true, above: 70, postSec: 2 };
  const tr = new AutoRecTrigger();
  assert.equal(tr.step(0, 10, false, s), null);
  assert.equal(tr.step(1, 75, false, s), "start");
  assert.equal(tr.step(1.1, 76, true, s), null);
  assert.equal(tr.step(2, 40, true, s), null, "gear change dip");
  assert.equal(tr.step(2.5, 76, true, s), null, "back on throttle");
  assert.equal(tr.step(4.4, 20, true, s), null, "1.9 s below");
  assert.equal(tr.step(4.6, 20, true, s), "stop", "2.1 s below");
  // a manual recording is never stopped
  const t2 = new AutoRecTrigger();
  assert.equal(t2.step(0, 10, true, s), null);
  assert.equal(t2.step(10, 10, true, s), null);
  // off: nothing happens
  assert.equal(new AutoRecTrigger().step(0, 99, false, { ...s, on: false }), null);
  assert.equal(new AutoRecTrigger().step(0, NaN, false, s), null, "no TPS, no start");
});

/** Log at one MAF voltage with a fixed AFR (open loop, target 12) and optionally closed loop with STFT. */
function fake(n: number, v: number, afr: number, stft = 0) {
  return { vmaf: Array(n).fill(v), afr: Array(n).fill(afr), stft: Array(n).fill(stft) };
}

test("MAF: lean open loop raises the curve, closed loop uses 14.7 incl. trim, saturation and min samples respected", () => {
  const orig = Array.from({ length: 256 }, (_, i) => i * 4); // rising curve
  // 2.5 V exactly hits point 128; AFR 13.2 vs target 12 → +10 % lean
  const a = fake(40, 2.5, 13.2);
  const st = mafStats({ ...a, stft: null, target: () => 12, lag: 0 });
  assert.equal(st.used, 40);
  assert.ok(Math.abs(st.f[128] - 1.1) < 1e-9);
  const sug = mafSuggestion(orig, st, 1, 10, 0, 4.95);
  assert.ok(Math.abs(sug.v[128] - orig[128] * 1.1) < 1e-6, "+10 % kg/h at a lean point");
  assert.ok(sug.cells.has(128));
  assert.ok(sug.monoFixed > 0, "following points are raised so the curve keeps rising");
  for (let k = 1; k < 256; k++) assert.ok(sug.v[k] >= sug.v[k - 1], `rising at ${k}`);
  assert.equal(sug.v[127], orig[127], "points before are untouched");
  // closed loop: AFR 14.7 with STFT +5 % → the ECU had to add 5 % → MAF reads 5 % low
  const c = fake(40, 2.5, 14.7, 5);
  const sc = mafStats({ ...c, target: () => 12, lag: 0 });
  assert.equal(sc.closed, 40);
  assert.ok(Math.abs(sc.f[128] - 1.05) < 1e-9);
  // strength 0.5 → half the change
  assert.ok(Math.abs(mafSuggestion(orig, sc, 0.5, 10, 0, 4.95).delta[128] - 2.5) < 1e-6);
  // too few samples → no change
  assert.equal(mafSuggestion(orig, mafStats({ ...fake(5, 2.5, 13.2), stft: null, target: () => 12, lag: 0 }), 1, 10, 0, 4.95).cells.size, 0);
  // at / above saturation → no change
  assert.equal(mafSuggestion(orig, mafStats({ ...fake(40, 4.98, 13.2), stft: null, target: () => 12, lag: 0 }), 1, 10, 0, 4.95).cells.size, 0);
  // AFR out of range (fuel cut 99.9) is ignored
  assert.equal(mafStats({ ...fake(40, 2.5, 99.9), stft: null, target: () => 12, lag: 0 }).used, 0);
});

test("MAF: samples are split between the two neighbouring points; smoothing averages by weight", () => {
  const orig = Array.from({ length: 256 }, (_, i) => 10 + i * 4);
  const v = (128.25 * 5) / 256; // a quarter of the way from point 128 to 129
  const st = mafStats({ vmaf: Array(100).fill(v), afr: Array(100).fill(13.2), stft: null, target: () => 12, lag: 0 });
  assert.ok(Math.abs(st.w[128] - 75) < 1e-9 && Math.abs(st.w[129] - 25) < 1e-9);
  const sm = mafSuggestion(orig, st, 1, 10, 2, 4.95);
  assert.ok(sm.cells.has(128) && sm.cells.has(129));
  assert.equal(sm.v[127], orig[127], "no data at 127 → unchanged");
  assert.ok(Math.abs(sm.delta[128] - 10) < 1e-6, "same error on both points → smoothing keeps +10 %");
});

test("loop filter: [Loop] from the BIN thresholds, fuel cut from the wideband, new filters added once", async () => {
  const { loopChannel } = await import("../src/lib/loop.ts");
  const { computeMask, DEFAULT_FILTERS, upgradeFilters } = await import("../src/lib/filters.ts");
  const m = { olLoad: { x: [1000, 3000, 5000], v: [400, 300, 0] }, minRpm: 640, minEctIdle: { x: [0, 90], v: [50, 50] }, minEctAbove: { x: [0, 90], v: [45, 45] }, closedTps: 1.9, from: [] };
  const mk = (rows: number[][]) => ({
    name: "t", t: rows.map((_, i) => i * 0.1), base: 5, live: false, markers: [],
    cols: ["RPM", "..Load (mg/stroke)", "..TPS (%)", "..ECT (°C)", "AEM UEGO Wideband (AFR)"].map((name, k) => ({ name, data: rows.map((r) => r[k]), decimals: 1 })),
  });
  //            rpm   load  tps  ect  afr
  const log = mk([
    [2000, 200, 10, 85, 14.7], // closed: below the 350 threshold at 2000 rpm
    [2000, 500, 60, 85, 12.0], // open: load above threshold
    [500, 100, 0, 85, 14.7],   // open: below min rpm
    [6000, 100, 20, 85, 14.7], // open: threshold 0 above 5000 rpm
    [2500, 150, 0, 85, 14.7],  // closed throttle, fuelled → closed
    [2500, 100, 0, 85, 99.9],  // fuel cut (wideband free air) → open
    [2000, 200, 10, 30, 14.7], // cold → open (ECT at start was 85, so this is just an odd sample: below 45)
  ]);
  assert.deepEqual(loopChannel(log as never, m, 0), [1, 0, 0, 0, 1, 0, 0]);
  const open = DEFAULT_FILTERS.find((f) => f.id === "open-loop")!;
  // the filter looks 3 samples ahead for the wideband (its lag): the sample before the fuel cut counts as open too
  assert.deepEqual([...computeMask(log as never, [{ ...open, on: true }], undefined, m).mask], [0, 1, 1, 1, 1, 1, 1]);
  assert.ok("skip" in computeMask(log as never, [{ ...open, on: true }]).per["open-loop"], "no BIN → filter is skipped with a reason");
  const saved = DEFAULT_FILTERS.filter((f) => !/loop/.test(f.id));
  const up = upgradeFilters(saved, 1);
  assert.deepEqual(up.slice(-2).map((f) => f.id), ["open-loop", "closed-loop"]);
  assert.equal(upgradeFilters(saved, 2).length, saved.length, "deleted later → not added again");
});

test("copy with position: selected cells keep x/y", async () => {
  const { selectionCells } = await import("../src/lib/tableops.ts");
  const m = { sx: 3, sy: 2, values: [1, 2, 3, 4, 5, 6] } as never;
  assert.deepEqual(selectionCells(m, { x0: 2, y0: 1, x1: 1, y1: 0 }), [{ x: 1, y: 0, v: 2 }, { x: 2, y: 0, v: 3 }, { x: 1, y: 1, v: 5 }, { x: 2, y: 1, v: 6 }]);
});
