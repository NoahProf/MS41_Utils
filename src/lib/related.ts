// Table links: tables that belong together (fuel ↔ AFR target, ignition ↔ VANOS correction …),
// and icons for the table categories of the MS41 definition.

interface LinkGroup { label: string; match: RegExp[] }

/** A table that matches any pattern of a group is linked to every other table of that group. */
export const LINK_GROUPS: LinkGroup[] = [
  {
    label: "Base fuel",
    match: [/^Fuel Injection - Base$/, /^Fuel Injection - Base - VANOS Correction$/, /^WBO2 AFR Target$/, /^Fuel Injection - Open Loop Enrichment$/, /^Detection - Open Loop Enrichment$/, /^Fuel Injector - Dead Time/, /^MAF$/],
  },
  {
    label: "Base timing",
    match: [/^Ignition Timing - Base( 2)?$/, /^Ignition Timing - Base - /, /^Max\. Knock Retard/, /^Knock Retard - Step Size/, /^Knock Tables [XY] Axis/],
  },
  { label: "Map axes", match: [/^[XY] Axis - (Load|Engine Speed)$/, /^Fuel Injection - Base$/, /^Ignition Timing - Base$/] },
  { label: "MAF", match: [/^MAF( \(|$)/, /^MAF Mode/, /MAF \/ Load Limits/, /Mass Air Threshold for MAF Error/, /^MAF Plausibility/, /^Fuel Injection - Base$/] },
  { label: "Warm-up", match: [/^Fuel Injection - Warmup Enrichment/, /^Ignition Timing - Base - ECT\/IAT/] },
  { label: "Cranking", match: [/Cranking/] },
  { label: "Idle", match: [/^Ignition Timing - Idle/, /^Nominal Idle Speed/, /^IACV - ECT/] },
  { label: "Boost", match: [/^Boost PWM/, /^Boost Map \d/, /^Switched Boost Map/] },
  { label: "Rev limit", match: [/^Engine Speed Limiter/, /^IRRL/] },
  { label: "Tip-in", match: [/Increasing TPS/, /Increasing Load/] },
  { label: "Tip-out", match: [/Decreasing TPS/] },
  { label: "Fuel cut", match: [/^Fuel Cut/, /^Fuel Restore/] },
  { label: "FlexFuel", match: [/^FlexFuel/] },
  { label: "Speed density", match: [/^SD - /, /^MAP Sensor Scaling$/, /^AlphaN or MAF or Speed Density$/] },
  { label: "Closed loop", match: [/^Closed Loop/, /^STFT - /, /^Closed Loop Target$/, /^O2 Feedback/] },
];

export interface Related { name: string; why: string }

/**
 * Tables linked to `name`: from the groups above, then siblings with the same name prefix
 * ("Knock Detection Window - Start - Cylinder 1" ↔ "… Cylinder 2") when the groups find few.
 */
export function relatedTables(name: string, names: string[], max = 10): Related[] {
  const out: Related[] = [];
  const seen = new Set([name]);
  const add = (n: string, why: string) => { if (!seen.has(n)) { seen.add(n); out.push({ name: n, why }); } };
  for (const g of LINK_GROUPS) {
    if (!g.match.some((re) => re.test(name))) continue;
    for (const n of names) if (g.match.some((re) => re.test(n))) add(n, g.label);
  }
  if (out.length < 3) {
    const stem = (n: string) => n.replace(/\s*\(.*?\)\s*/g, " ").replace(/\s*-?\s*(Cylinder|Bank|Map) \d+$/i, "").split(" - ").slice(0, 2).join(" - ").trim();
    const st = stem(name);
    if (st.length > 3) for (const n of names) if (stem(n) === st) add(n, "Same family");
  }
  return out.slice(0, max);
}

// ------------------------------------------------------------------ category icons
export type CatIconKey =
  | "fuel" | "ignition" | "knock" | "decel" | "accel" | "dtc" | "o2" | "idle" | "lambda" | "adapt" | "limit"
  | "obd" | "valve" | "throttle" | "special" | "cat" | "boost" | "sensor" | "custom" | "vanos" | "scale"
  | "bits" | "flex" | "pressure" | "air" | "loop" | "axis" | "turbo" | "lamp" | "exhaust" | "check" | "ref" | "other";

const CAT_ICONS: [RegExp, CatIconKey][] = [
  [/custom/i, "custom"],
  [/reference|software limits/i, "ref"],
  [/axis/i, "axis"],
  [/diagnostic trouble|^dtc/i, "dtc"],
  [/readiness|obd/i, "obd"],
  [/adaptive/i, "adapt"],
  [/wideband/i, "lambda"],
  [/oxygen|o2/i, "o2"],
  [/closed loop/i, "loop"],
  [/flex/i, "flex"],
  [/rev limiter|limiter/i, "limit"],
  [/knock/i, "knock"],
  [/ignition/i, "ignition"],
  [/decel/i, "decel"],
  [/accel/i, "accel"],
  [/idle air control|iacv/i, "valve"],
  [/idle/i, "idle"],
  [/alpha ?n/i, "throttle"],
  [/catalyst/i, "cat"],
  [/boost/i, "boost"],
  [/forced induction/i, "turbo"],
  [/0-5v|sensor input/i, "sensor"],
  [/sensors? scaling/i, "scale"],
  [/control bits/i, "bits"],
  [/speed density/i, "pressure"],
  [/secondary air/i, "air"],
  [/cel|warn/i, "lamp"],
  [/muffler|exhaust/i, "exhaust"],
  [/checksum/i, "check"],
  [/vanos/i, "vanos"],
  [/special|threshold/i, "special"],
  [/fuel/i, "fuel"],
];

export function catIcon(category: string): CatIconKey {
  for (const [re, k] of CAT_ICONS) if (re.test(category)) return k;
  return "other";
}

/** "*** CUSTOM  MS41.3  FEATURES BELOW ***" → "Custom MS41.3 features" */
export function catLabel(category: string): string {
  const c = category.replace(/\*+/g, "").replace(/\s+/g, " ").trim();
  if (/^custom ms41\.3 features below$/i.test(c)) return "Custom MS41.3 features";
  if (/^reference only - software limits$/i.test(c)) return "Reference only: software limits";
  return c || "Other";
}
