import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getMask, type FilterResult } from "../lib/filters.ts";
import { loopModel, type LoopModel } from "../lib/loop.ts";
import type { Log } from "../lib/log.ts";
import * as api from "../lib/api.ts";
import { useStore } from "../store.ts";

/** Observe an element's content size. Returns a callback ref, so it also works for elements that mount later. */
export function useSize<T extends HTMLElement>(): [(el: T | null) => void, { w: number; h: number }, React.MutableRefObject<T | null>] {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const ro = useRef<ResizeObserver | null>(null);
  const el = useRef<T | null>(null);
  const ref = useCallback((node: T | null) => {
    ro.current?.disconnect();
    el.current = node;
    if (!node) return;
    const measure = (w: number, h: number) => setSize((s) => (s.w === Math.floor(w) && s.h === Math.floor(h) ? s : { w: Math.floor(w), h: Math.floor(h) }));
    // measure right away (layout is ready at commit), then follow changes
    const cs = getComputedStyle(node);
    const pad = (a: string, b: string) => (parseFloat(cs.getPropertyValue(a)) || 0) + (parseFloat(cs.getPropertyValue(b)) || 0);
    measure(node.clientWidth - pad("padding-left", "padding-right"), node.clientHeight - pad("padding-top", "padding-bottom"));
    requestAnimationFrame(() => measure(node.clientWidth - pad("padding-left", "padding-right"), node.clientHeight - pad("padding-top", "padding-bottom")));
    ro.current = new ResizeObserver(([e]) => measure(e.contentRect.width, e.contentRect.height));
    ro.current.observe(node);
  }, []);
  useEffect(() => () => ro.current?.disconnect(), []);
  return [ref, size, el];
}

/** Re-render on theme / font changes so canvases pick up new colours. */
export function useThemeTick(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const f = () => setN((x) => x + 1);
    window.addEventListener("ms41-theme", f);
    document.fonts?.ready.then(f);
    return () => window.removeEventListener("ms41-theme", f);
  }, []);
  return n;
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** File actions shared by the top bar, first run, welcome back and shortcuts. */
export const actions = {
  run(f: () => Promise<unknown>) {
    f().catch((e) => useStore.getState().notify("error", "Something went wrong", errMsg(e)));
  },
  openBin() {
    actions.run(async () => { const [p] = await api.pickFiles("Open ROM", ["bin"], false, useStore.getState().libDirs.bins); if (p) await useStore.getState().openBin(p); });
  },
  /** Log library (folder view with pulls per log); falls back to the file dialog from there */
  openLog() {
    useStore.getState().setModal("library");
  },
  browseLog() {
    actions.run(async () => { const ps = await api.pickFiles("Open RomRaider log(s)", ["csv"], true, useStore.getState().libDirs.logs); if (ps.length) await useStore.getState().openLogs(ps); });
  },
  pickEcuDef() {
    actions.run(async () => { const [p] = await api.pickFiles("ECU definition (RomRaider XML)", ["xml"]); if (p) { await useStore.getState().loadDef(p); useStore.getState().notify("ok", "ECU definition loaded", api.baseName(p)); } });
  },
  pickLoggerDef() {
    actions.run(async () => { const [p] = await api.pickFiles("Logger definition (RomRaider XML)", ["xml"]); if (p) { await useStore.getState().loadLoggerDef(p); useStore.getState().notify("ok", "Logger definition loaded", api.baseName(p)); } });
  },
  openRecent(kind: "roms" | "logs", path: string) {
    actions.run(async () => {
      const s = useStore.getState();
      if (kind === "roms") await s.openBin(path);
      else await s.openLogs([path]);
    });
  },
};

/** Closed/open-loop thresholds of the BIN as opened (the map the log was recorded with). */
export function useLoopModel(): LoopModel | null {
  const resolved = useStore((s) => s.resolved);
  const bin = useStore((s) => s.binOrig ?? s.bin);
  const colMajor = useStore((s) => s.colMajor);
  return useMemo(() => loopModel(resolved, bin, colMajor), [resolved, bin, colMajor]);
}

/** Samples cut out by the Analyze data filters (null = filters off). */
export function useMask(log: Log | null): FilterResult | null {
  const dataFilters = useStore((s) => s.dataFilters);
  const filtersOn = useStore((s) => s.filtersOn);
  const logRev = useStore((s) => s.logRev);
  const pullOpts = useStore((s) => s.pullOpts);
  const loop = useLoopModel();
  return useMemo(() => (log && filtersOn && log.t.length ? getMask(log, dataFilters, logRev, pullOpts, loop) : null), [log, dataFilters, filtersOn, logRev, pullOpts, loop]);
}
