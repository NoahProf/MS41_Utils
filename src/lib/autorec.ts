// Auto-record: start a recording when the throttle goes above a threshold (with the seconds
// before it from the live buffer), stop it a few seconds after the throttle drops again.

export interface AutoRecSettings {
  on: boolean;
  /** start when TPS ≥ this (%) */
  above: number;
  /** seconds before the trigger copied from the live buffer */
  preSec: number;
  /** stop after TPS stayed below the threshold this long (s) */
  postSec: number;
  /** save the CSV into the log folder automatically when it stops */
  autoSave: boolean;
}
export const DEFAULT_AUTOREC: AutoRecSettings = { on: false, above: 70, preSec: 3, postSec: 2, autoSave: true };

export type AutoRecAction = "start" | "stop" | null;

/** Trigger state machine. Only recordings it started itself are stopped automatically. */
export class AutoRecTrigger {
  private lastAbove = -Infinity;
  /** true while a recording started by the trigger is running */
  active = false;

  reset() {
    this.lastAbove = -Infinity;
    this.active = false;
  }

  /** `t` in seconds, `tps` in %, `recording` = a recording (manual or auto) is running. */
  step(t: number, tps: number, recording: boolean, s: AutoRecSettings): AutoRecAction {
    if (!s.on) {
      this.active = false;
      return null;
    }
    if (!recording) this.active = false;
    const above = isFinite(tps) && tps >= s.above;
    if (above) this.lastAbove = t;
    if (!recording && above) {
      this.active = true;
      return "start";
    }
    if (recording && this.active && !above && t - this.lastAbove > s.postSec) {
      this.active = false;
      return "stop";
    }
    return null;
  }
}
