// Log / BIN library: recording times, BIN matching, changelog text, log summaries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseCSV } from "../src/lib/log.ts";
import { logTime, matchBin, noteExcerpt, noteMarkdown, notePath, summarizeLog, type FileInfo } from "../src/lib/library.ts";

test("recording time from RomRaider / app file names, else the file time", () => {
  const a = logTime("romraiderlog_20261115_143541.csv", 1);
  assert.ok(a.fromName);
  const d = new Date(a.t);
  assert.deepEqual([d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()], [2026, 11, 15, 14, 35, 41]);
  assert.ok(logTime("demo_20261116_090102.csv", 1).fromName);
  assert.deepEqual(logTime("my pull.csv", 12345), { t: 12345, fromName: false });
  // in-car logger names
  for (const n of ["2026-11-20_1734_drive.csv", "2026-11-20_1734-2_pull03.csv"]) {
    const c = new Date(logTime(n, 1).t);
    assert.deepEqual([c.getFullYear(), c.getMonth() + 1, c.getDate(), c.getHours(), c.getMinutes()], [2026, 11, 20, 17, 34], n);
  }
});

const at = (s: string) => new Date(s).getTime();
const bin = (name: string, when: string): FileInfo => ({ name, path: "C:\\tunes\\" + name, size: 32768, modified: at(when) });
const BINS = [bin("tune_v13.bin", "2026-11-14T18:00"), bin("tune_v14.bin", "2026-11-15T13:00"), bin("tune_v15.bin", "2026-11-15T14:00")];

test("BIN matching: newest BIN saved before the log; links win", () => {
  assert.equal(matchBin({ path: "a.csv", t: at("2026-11-15T13:58") }, BINS).bin?.name, "tune_v14.bin");
  assert.equal(matchBin({ path: "a.csv", t: at("2026-11-15T14:35") }, BINS).bin?.name, "tune_v15.bin");
  assert.equal(matchBin({ path: "a.csv", t: at("2026-11-15T14:35") }, BINS).how, "time");
  assert.deepEqual(matchBin({ path: "a.csv", t: at("2026-11-01T10:00") }, BINS), { bin: null, how: "none" });
  const links = { "a.csv": { bin: "c:\\TUNES\\tune_v13.bin", how: "manual" as const } };
  const m = matchBin({ path: "a.csv", t: at("2026-11-15T14:35") }, BINS, links);
  assert.equal(m.bin?.name, "tune_v13.bin", "path compare ignores case (Windows)");
  assert.equal(m.how, "manual");
  assert.equal(matchBin({ path: "b.csv", t: 0 }, [], { "b.csv": { bin: "D:\\old\\x.bin", how: "recorded" } }).bin?.name, "x.bin", "linked BIN outside the folder still shows");
});

test("changelog file next to the BIN", () => {
  assert.equal(notePath("C:\\tunes\\tune_v15.bin"), "C:\\tunes\\tune_v15.md");
  const md = noteMarkdown({
    file: "tune_v15.bin", base: "tune_v14.bin", when: new Date(2026, 10, 16, 9, 5), note: "−4 % fuel at high load",
    changes: [{ name: "Fuel Injection - Base", cells: 12, range: "−4.0 %" }, { name: "Ignition Timing - Base", cells: 1, range: "−0.75°" }],
  });
  assert.match(md, /^# tune_v15\.bin\n\nSaved 2026-11-16 09:05 · based on tune_v14\.bin\n\n−4 % fuel at high load\n/);
  assert.match(md, /- Fuel Injection - Base: 12 cells, −4\.0 %/);
  assert.match(md, /- Ignition Timing - Base: 1 cell, −0\.75°/);
  assert.equal(noteExcerpt(md), "−4 % fuel at high load");
  assert.equal(noteExcerpt(noteMarkdown({ file: "x.bin", base: "y.bin", when: new Date(), note: "", changes: [] })), "none", "no note: first list line");
});

const DIR = new URL("../../", import.meta.url);
const logs = (() => { try { return readdirSync(fileURLToPath(DIR)).filter((n) => /^romraiderlog_.*\.csv$/i.test(n)); } catch { return []; } })();
test("summaries of the real logs", { skip: !logs.length && "no logs next to the app" }, () => {
  for (const n of logs) {
    const log = parseCSV(new TextDecoder("windows-1252").decode(readFileSync(new URL(n, DIR))), n);
    const s = summarizeLog(log);
    assert.equal(s.samples, log.t.length);
    assert.ok(s.knock <= 0 && s.tpsMax <= 100);
    assert.ok(s.pulls.every((p) => p.rpm1 >= p.rpm0 && p.dur > 0));
    // the logs that never reach full throttle have no pulls
    if (s.tpsMax < 62) assert.equal(s.pulls.length, 0, n);
  }
});

test("days with logs, newest first (only that day is read)", async () => {
  const { dayKey, logDays } = await import("../src/lib/library.ts");
  assert.equal(dayKey(new Date(2026, 10, 15, 23, 59).getTime()), "2026-11-15");
  assert.equal(dayKey(new Date(2026, 0, 5, 0, 1).getTime()), "2026-01-05");
  const t = (d: number, h: number) => new Date(2026, 10, d, h).getTime();
  assert.deepEqual(logDays([{ t: t(14, 9) }, { t: t(15, 13) }, { t: t(15, 14) }, { t: t(2, 8) }]), [
    { day: "2026-11-15", n: 2 }, { day: "2026-11-14", n: 1 }, { day: "2026-11-02", n: 1 },
  ]);
});

test("changelog: source logs from the applied corrections", async () => {
  const { sourceLogs, noteMarkdown } = await import("../src/lib/library.ts");
  assert.deepEqual(sourceLogs(["Set 3 cells", "Fuel correction from romraiderlog_a.csv", "Timing correction from romraiderlog_a.csv", "MAF correction from b.csv"]), ["romraiderlog_a.csv", "b.csv"]);
  const md = noteMarkdown({ file: "v2.bin", base: "v1.bin", when: new Date(2026, 10, 29, 18, 0), note: "x", changes: [], logs: ["a.csv"] });
  assert.match(md, /## Based on logs\n\n- a\.csv/);
  assert.doesNotMatch(noteMarkdown({ file: "v2.bin", base: "v1.bin", when: new Date(), note: "", changes: [] }), /Based on logs/);
});

test("the BIN a log ran on: recorded with, link, else newest BIN saved before the log", async () => {
  const { logBinPath } = await import("../src/lib/library.ts");
  const bins = [{ name: "v48.bin", path: "C:/t/v48.bin", size: 1, modified: 100 }, { name: "v49.bin", path: "C:/t/v49.bin", size: 1, modified: 200 }, { name: "v50.bin", path: "C:/t/v50.bin", size: 1, modified: 400 }];
  assert.deepEqual(logBinPath({ binPath: "C:/t/v48.bin", path: "C:/l/a.csv", t: 300 }, bins), { path: "C:/t/v48.bin", how: "recorded" });
  assert.deepEqual(logBinPath({ path: "C:/l/a.csv", t: 300 }, bins), { path: "C:/t/v49.bin", how: "time" }, "v50 was saved after the log");
  assert.deepEqual(logBinPath({ path: "C:/l/a.csv", t: 300 }, bins, { "C:/l/a.csv": { bin: "C:/t/v48.bin", how: "manual" } })?.how, "manual");
  assert.equal(logBinPath({ t: 300 }, bins), null, "unsaved log without a BIN");
});
