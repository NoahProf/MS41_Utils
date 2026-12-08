// Compare section: area statistics per side.
import { test } from "node:test";
import assert from "node:assert/strict";
import { overviewRank, regionStats, sampleDt } from "../src/lib/cmpws.ts";

test("compare section: area stats count samples, AFR error, knock steps and the loudest cylinder", () => {
  const m = { sx: 3, sy: 2, values: [10, 20, 30, 40, 50, 60], x: { values: [100, 200, 300] }, y: { values: [1000, 2000] } } as never;
  //        load  rpm  afr   knock  c1 c2
  const rows = [
    [200, 2000, 13.2, 0, 10, 10],    // in area (x 1, y 1): +10 % vs target 12
    [210, 1950, 12.0, -0.75, 10, 18], // in area, knock step, cylinder 2 jumped
    [300, 2000, 12.0, -0.75, 10, 18], // x 2: in area, no new step
    [100, 1000, 99, -1.5, 30, 18],    // outside the area: step but not counted
  ];
  const log = {
    name: "t", t: [0, 0.1, 0.2, 0.3], base: 6, live: false, markers: [],
    cols: ["Load", "RPM", "AFR", "Knock", "K1", "K2"].map((name, k) => ({ name, data: rows.map((r) => r[k]), decimals: 1 })),
  } as never;
  const st = regionStats({ log, m, xi: 0, yi: 1, sel: { x0: 1, y0: 1, x1: 2, y1: 1 }, wb: 2, lag: 0, target: () => 12, knock: 3, cyl: [4, 5] });
  assert.equal(st.n, 3);
  assert.equal(st.mapMean, 55);
  assert.ok(Math.abs(st.afrErr - 10 / 3) < 1e-9, "(+10 + 0 + 0) / 3");
  assert.equal(st.events, 1);
  assert.equal(st.worst, -0.75);
  assert.deepEqual(st.cyl, [0, 1]);
  assert.ok(Math.abs(st.secs - 0.3) < 1e-9);
  assert.ok(Math.abs(sampleDt([0, 0.1, 0.2, 0.5]) - 0.1) < 1e-9);
  assert.ok(overviewRank("Fuel Injection - Base") < overviewRank("MAF") && overviewRank("MAF") < overviewRank("Idle Speed Target"));
});
