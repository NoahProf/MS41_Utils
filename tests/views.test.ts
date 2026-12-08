// Saved views, calculated fields and friendly channel names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compile } from "../src/lib/expr.ts";
import { parseCSV, prettyName, resolveCol, updateDerived, AFR_ERR, type Log } from "../src/lib/log.ts";
import { applyCalc, autoBins, DEFAULT_VIEWS, TEMPLATES, parseBins, parseViewsFile, viewFilter, viewsFile, type ChartView } from "../src/lib/views.ts";

const mkLog = (): Log => ({
  name: "t", t: [0, 1, 2, 3],
  cols: [
    { name: "..RPM (RPM)", data: [1000, 2000, 3000, 4000] },
    { name: "AEM UEGO Wideband [9600 baud] (AFR Gasoline)", data: [14.7, 13.5, 12.0, 11.8] },
    { name: "..TPS (%)", data: [0, 20, 80, 100] },
    { name: ".AFR_Target (AFR)", data: [14.7, 14.7, 12, 12] },
  ],
  base: 4,
});

test("expressions: precedence, functions, comparisons, errors", () => {
  const log = mkLog();
  const get = (r: string) => { const i = resolveCol(log, r); return i >= 0 ? log.cols[i].data : null; };
  assert.equal(compile("1 + 2 * 3 ^ 2", get)(0), 19);
  assert.equal(compile("-(2 + 3) * 2", get)(0), -10);
  assert.equal(compile("[RPM] / 1000", get)(2), 3);
  assert.equal(compile("[AFR wideband] / 14.7", get)(0), 1);
  assert.equal(compile("max([TPS], 50)", get)(1), 50);
  assert.ok(Number.isNaN(compile("if([TPS] > 70, [RPM], NaN)", get)(1)));
  assert.equal(compile("if([TPS] > 70, [RPM], NaN)", get)(3), 4000);
  assert.equal(compile("delta([RPM])", get)(2), 1000);
  assert.equal(compile("[..RPM (RPM)] >= 2000", get)(1), 1);
  assert.throws(() => compile("[Nope] * 2", get), /Unknown channel \[Nope\]/);
  assert.throws(() => compile("1 +", get), /end/);
  assert.throws(() => compile("foo(1)", get), /Unknown function/);
  assert.throws(() => compile("2 $ 3", get), /Unexpected/);
});

test("friendly names and channel refs", () => {
  assert.deepEqual(prettyName("AEM UEGO Wideband [9600 baud] (AFR Gasoline)"), { name: "AFR wideband", unit: "AFR" });
  assert.equal(prettyName("..IGN (°BTDC)").name, "Ignition");
  assert.equal(prettyName(".STFT2 (%)").name, "Short trim 2");
  assert.equal(prettyName("..Knock (° Cor)").name, "Knock retard");
  assert.equal(prettyName("Lambda (λ)").name, "Lambda");
  const log = mkLog();
  assert.equal(resolveCol(log, "@wb"), 1);
  assert.equal(resolveCol(log, "@afrT"), 3);
  assert.equal(resolveCol(log, "AFR target"), 3);
  assert.equal(resolveCol(log, "..TPS (%)"), 2);
  assert.equal(resolveCol(log, "@nope"), -1);
});

test("calculated fields are added, updated, removed and report errors", () => {
  const log = mkLog();
  let errs = applyCalc(log, [{ name: "Lambda", unit: "λ", expr: "[AFR wideband] / 14.7", decimals: 3 }]);
  assert.deepEqual(errs, {});
  const lam = log.cols.find((c) => c.name === "Lambda (λ)")!;
  assert.ok(lam.calc && lam.derived);
  assert.ok(Math.abs(lam.data[2] - 12 / 14.7) < 1e-9);
  // a field can use an earlier one
  errs = applyCalc(log, [
    { name: "Lambda", unit: "λ", expr: "[AFR wideband] / 14.7" },
    { name: "Rich", unit: "flag", expr: "[Lambda] < 0.9" },
  ]);
  assert.deepEqual(errs, {});
  assert.deepEqual(log.cols.find((c) => c.name === "Rich (flag)")!.data, [0, 0, 1, 1]);
  errs = applyCalc(log, [{ name: "Bad", unit: "", expr: "[Missing] + 1" }]);
  assert.match(errs.Bad, /Unknown channel/);
  assert.equal(log.cols.filter((c) => c.calc).length, 0, "old fields removed, broken field not added");
  assert.equal(log.base, 4, "calculated fields never go into the CSV");
});

test("bins and filters", () => {
  assert.deepEqual(parseBins("3, 1;2  4.5 x"), [1, 2, 3, 4.5]);
  const b = autoBins([1.02, 2.4, 3.3, 4.97], 12);
  assert.ok(b[0] <= 1.02 && b[b.length - 1] >= 4.97 && b.length >= 8 && b.length <= 20);
  assert.deepEqual(autoBins([NaN]), []);
  const log = mkLog();
  const pass = viewFilter(log, [{ ch: "@tps", op: ">", val: 70 }]);
  assert.deepEqual([0, 1, 2, 3].filter(pass), [2, 3]);
});

test("views file round trip; map view is never exported", () => {
  const txt = viewsFile(DEFAULT_VIEWS, [{ name: "Lambda", unit: "λ", expr: "[AFR wideband]/14.7" }]);
  const { views, calc } = parseViewsFile(txt);
  assert.equal(views.length, DEFAULT_VIEWS.length - 1);
  assert.ok(views.every((v) => v.kind !== "map"));
  assert.equal(calc.length, 1);
  assert.throws(() => parseViewsFile('{"views": []}'), /Not an MS41 Utils views file/);
});

test("built-in views resolve against the real log", () => {
  const dir = fileURLToPath(new URL("../../", import.meta.url));
  const f = existsSync(dir) ? readdirSync(dir).find((n) => /^romraiderlog_.*\.csv$/i.test(n)) : undefined;
  if (!f) return;
  const log = parseCSV(new TextDecoder("windows-1252").decode(readFileSync(dir + f)), f);
  updateDerived(log, 1);
  const fuel = TEMPLATES.find((v) => v.id === "fueling") as ChartView;
  const missing = fuel.graphs.flatMap((g) => g.ch).filter((r) => resolveCol(log, r) < 0);
  // RomRaider logs have no derived injector duty unless IPW+RPM exist; everything else must resolve
  assert.deepEqual(missing.filter((r) => r !== AFR_ERR && !/duty/i.test(r)), []);
  assert.ok(resolveCol(log, "@wb") >= 0, "wideband column found");
  assert.equal(prettyName(log.cols[resolveCol(log, "@wb")].name).name, "AFR wideband");
});
