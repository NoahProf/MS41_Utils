// Logging parameter groups, presets and the expected DS2 sample rate.
import { buildPollPlan, PRESET_NAMES, type LParam } from "./loggerdef.ts";

export const GROUPS = ["Engine", "Fuel", "Ignition / Knock", "Sensors", "Adaptations", "Other"] as const;
export type Group = (typeof GROUPS)[number];

export function groupOf(p: LParam): Group {
  const s = `${p.name} ${p.desc}`.toLowerCase();
  if (/adapt|ltft|learn|integrator/.test(s)) return "Adaptations";
  if (/knock|ign|timing|dwell|spark/.test(s)) return "Ignition / Knock";
  if (/ipw|inject|fuel|stft|afr|lambda|o2|enrich/.test(s)) return "Fuel";
  if (/v_|volt|adc|sensor|temp|iat|ect|map\b|pressure|batt/.test(s)) return "Sensors";
  if (/rpm|load|maf|tps|throttle|vanos|idle|iacv|speed|vs\b/.test(s)) return "Engine";
  return "Other";
}

export const PRESETS: { name: string; names: string[] }[] = [
  { name: "Tuning preset", names: PRESET_NAMES },
  {
    name: "Knock hunt",
    names: ["..RPM", "..Load.x", "..Load", "..IGN", "..Knock", "Knock Retard - Global", "..TPS", "..IAT", "..ECT",
      "Knock Sensor Cylinder 1", "Knock Sensor Cylinder 2", "Knock Sensor Cylinder 3", "Knock Sensor Cylinder 4", "Knock Sensor Cylinder 5", "Knock Sensor Cylinder 6", ".V_MAF"],
  },
  {
    name: "Fueling",
    names: ["..RPM", "..Load", "..Load.x", "..MAF", "..MAF.x", ".V_MAF", "..IPW", "..IPW_Base", ".STFT1", ".STFT2", ".LTFT1", ".LTFT2", ".AFR_Target", "..TPS", "..IAT", "..ECT", ".V_Batt"],
  },
  { name: "Idle & warm-up", names: ["..RPM", "..ECT", "..IAT", ".IACV", ".IdleFT1", ".IdleFT2", "..IGN", ".STFT1", ".STFT2", ".V_Batt", "..TPS", "..Load"] },
];

export function presetIds(all: LParam[], names: string[], max = 49): string[] {
  return all.filter((p) => p.pollable && names.includes(p.name)).map((p) => p.id).slice(0, max);
}

/** Rough samples/s: 9600 baud 8E1 = 11 bits per byte, poll request 5 bytes + answer 4 + data, ~20 ms ECU turnaround. */
export function expectedRate(params: LParam[]): number {
  if (!params.length) return 0;
  const plan = buildPollPlan(params);
  const ms = ((5 + 4 + plan.dataLen) * 11 * 1000) / 9600 + 20;
  return 1000 / ms;
}

/**
 * What toggling `p` does to the selection `chosen`: extra (or saved) response bytes and the change in samples/s.
 * Unselected → adding it (rate goes down); selected → removing it (rate goes up). Channels sharing an already
 * polled address cost 0 bytes. Null when the comparison is meaningless (empty selection, or removing the last one).
 */
export function rateImpact(chosen: LParam[], p: LParam): { bytes: number; rate: number } | null {
  const selected = chosen.some((c) => c.id === p.id);
  const next = selected ? chosen.filter((c) => c.id !== p.id) : [...chosen, p];
  if (!chosen.length || !next.length) return null;
  const bytes = buildPollPlan(next).dataLen - buildPollPlan(chosen).dataLen;
  return { bytes, rate: expectedRate(next) - expectedRate(chosen) };
}
