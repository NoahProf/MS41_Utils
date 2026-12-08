// Live alarm rules (thresholds from Settings).
import { colByName, findCol, WB_COLUMN, type Log } from "./log.ts";

export interface AlarmSettings {
  knockDeg: number; // alarm when knock < -knockDeg (0 = any retard)
  leanAfrOver: number; // AFR above target by this much …
  leanMinLoad: number; // … while load ≥ this (mg/stroke)
  mafVolts: number; // MAF saturated at ≥
  ectMax: number; // °C
  sound: boolean;
}
export const DEFAULT_ALARMS: AlarmSettings = { knockDeg: 0, leanAfrOver: 0.8, leanMinLoad: 600, mafVolts: 4.95, ectMax: 110, sound: false };

export type AlarmKind = "KNOCK" | "LEAN" | "MAF SATURATED" | "HOT" | "WIDEBAND LOST";
export interface Alarm {
  kind: AlarmKind;
  text: string;
  channel: "knock" | "afr" | "maf" | "ect" | "wb";
}

const at = (log: Log, i: number, ci: number) => (ci >= 0 ? log.cols[ci].data[i] : NaN);

export function evalAlarms(log: Log | null, i: number, s: AlarmSettings, wbExpected: boolean): Alarm[] {
  if (!log || i < 0 || i >= log.t.length) return [];
  const out: Alarm[] = [];
  const rpm = at(log, i, findCol(log, "rpm"));
  const knock = at(log, i, findCol(log, "knock"));
  if (knock < -s.knockDeg) out.push({ kind: "KNOCK", channel: "knock", text: `${knock.toFixed(2)}° at ${isFinite(rpm) ? Math.round(rpm).toLocaleString("en-US") : "?"} rpm` });
  const wb = at(log, i, colByName(log, WB_COLUMN) >= 0 ? colByName(log, WB_COLUMN) : findCol(log, "wb"));
  const tg = at(log, i, findCol(log, "afrT"));
  const load = at(log, i, findCol(log, "load"));
  if (isFinite(wb) && isFinite(tg) && wb < 20 && load >= s.leanMinLoad && wb > tg + s.leanAfrOver)
    out.push({ kind: "LEAN", channel: "afr", text: `AFR ${wb.toFixed(1)} vs target ${tg.toFixed(1)} at load ${Math.round(load)}` });
  const vmaf = at(log, i, findCol(log, "vmaf"));
  if (vmaf >= s.mafVolts) out.push({ kind: "MAF SATURATED", channel: "maf", text: `MAF ${vmaf.toFixed(2)} V — the ECU can't see more air` });
  const ect = at(log, i, findCol(log, "ect"));
  if (ect > s.ectMax) out.push({ kind: "HOT", channel: "ect", text: `Coolant ${ect.toFixed(0)} °C` });
  if (wbExpected && !isFinite(wb)) out.push({ kind: "WIDEBAND LOST", channel: "wb", text: "No AFR data from the wideband for over 1 s" });
  return out;
}

let audio: AudioContext | null = null;
export function beep() {
  try {
    audio = audio || new AudioContext();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = 880;
    g.gain.value = 0.08;
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + 0.18);
  } catch {
    /* no audio */
  }
}
