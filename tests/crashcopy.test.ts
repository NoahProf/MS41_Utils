import { test } from "node:test";
import assert from "node:assert/strict";
import { csvHeader, csvRows, parseCSV, toCSV, type Log } from "../src/lib/log.ts";

test("crash copy appended in chunks equals the saved CSV", () => {
  const log: Log = {
    name: "x", t: [0, 0.05, 0.1, 0.15, 0.2], base: 2,
    cols: [{ name: "RPM (RPM)", data: [800, 810, NaN, 830, 840], decimals: 0 }, { name: "AFR", data: [14.7, 14.6, 14.5, 14.4, 14.3] }, { name: "derived", data: [1, 2, 3, 4, 5], derived: true }],
  };
  const chunked = csvHeader(log) + csvRows(log, 0, 2) + csvRows(log, 2, 2) + csvRows(log, 2, 5);
  assert.equal(chunked, toCSV(log));
  const back = parseCSV(chunked, "x.csv");
  assert.equal(back.t.length, 5);
  assert.ok(Number.isNaN(back.cols[0].data[2]));
});

test("RomRaider expression functions; bad expressions give NaN instead of throwing", async () => {
  const { compileExpr } = await import("../src/lib/romdef.ts");
  assert.equal(compileExpr("BitWise(8,x,1)/8")(0b1000), 1);
  assert.equal(compileExpr("BitWise(8,x,1)/8")(0b0111), 0);
  assert.equal(compileExpr("!BitWise(1,x,1)")(2), 1);
  assert.equal(compileExpr("if(BitWise(896,x,1)>0,1,0)")(128), 1);
  assert.equal(compileExpr("if(BitWise(896,x,1)>0,1,0)")(127), 0);
  assert.equal(compileExpr("x*0.25")(8), 2);
  assert.ok(Number.isNaN(compileExpr("Nope(x)")(1)));
  assert.ok(Number.isNaN(compileExpr("x +* 2")(1)));
});
