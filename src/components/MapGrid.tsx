import { Fragment, useEffect, useRef, useState } from "react";
import { fmtNum, type TableModel } from "../lib/romdef.ts";
import type { Sel } from "../lib/tableops.ts";
import type { OverlayData } from "../draw/overlay.ts";
import { cellAt, drawTable, type TableGeom } from "../draw/table.ts";
import { useThemeTick } from "./hooks.ts";

export interface MapGridProps {
  m: TableModel;
  orig: TableModel | null;
  changed: Set<number>;
  jumps: Set<number>;
  overlay: OverlayData | null;
  cursor: [number, number] | null;
  diff?: boolean;
  /** diff: show Δ % instead of absolute */
  diffPct?: boolean;
  selection?: Sel | null;
  onSelection?: (s: Sel | null) => void;
  mini?: { w: number; h: number };
  fit?: { w: number; h: number };
  logName?: string;
  /** label for the `orig` values in the tooltip (default "Original") */
  origLabel?: string;
  /** cell hovered in a linked grid (Compare: A | B | Δ) — outlined here too */
  linkHover?: [number, number] | null;
  onHover?: (c: [number, number] | null) => void;
  /** right click on a cell */
  onCellMenu?: (c: [number, number], e: React.MouseEvent) => void;
  /** custom tooltip rows (replaces value/raw/overlay rows) */
  tipRows?: (k: number) => [string, React.ReactNode][];
}

export function MapGrid(p: MapGridProps) {
  const { m } = p;
  const can = useRef<HTMLCanvasElement>(null);
  const geo = useRef<TableGeom | null>(null);
  const [hover, setHover] = useState<[number, number] | null>(null);
  const drag = useRef(false);
  const theme = useThemeTick();

  useEffect(() => {
    if (!can.current) return;
    geo.current = drawTable(can.current, m, {
      overlay: p.overlay,
      cursor: p.cursor,
      selection: p.selection ?? null,
      changed: p.changed,
      jumps: p.jumps,
      hover: hover ?? p.linkHover ?? null,
      diff: p.diff && p.orig ? p.orig.values : null,
      diffPct: p.diffPct,
      mini: p.mini,
      fit: p.fit,
    });
  });
  void theme;

  useEffect(() => {
    const up = () => (drag.current = false);
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  const pos = (e: React.MouseEvent) => {
    const r = can.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };
  const onDown = (e: React.MouseEvent) => {
    if (!geo.current || !p.onSelection) return;
    const [x, y] = pos(e);
    const c = cellAt(geo.current, x, y);
    if (!c) return;
    e.preventDefault();
    (e.currentTarget.closest("[tabindex]") as HTMLElement | null)?.focus();
    drag.current = true;
    if (e.shiftKey && p.selection) p.onSelection({ ...p.selection, x1: c[0], y1: c[1] });
    else p.onSelection({ x0: c[0], y0: c[1], x1: c[0], y1: c[1] });
  };
  const onMove = (e: React.MouseEvent) => {
    if (!geo.current) return;
    const [x, y] = pos(e);
    const c = cellAt(geo.current, x, y, drag.current);
    if (drag.current && c && p.selection && p.onSelection) p.onSelection({ ...p.selection, x1: c[0], y1: c[1] });
    if (!c && hover) { setHover(null); p.onHover?.(null); }
    else if (c && (!hover || c[0] !== hover[0] || c[1] !== hover[1])) { setHover(c); p.onHover?.(c); }
  };

  // tooltip
  let tip: React.ReactNode = null;
  if (hover && geo.current && can.current && !p.mini) {
    const [x, y] = hover;
    const k = y * m.sx + x;
    const g = geo.current;
    const left0 = can.current.offsetLeft + g.lw + (x + 1) * g.cw + 10;
    const flip = left0 + 250 > (can.current.offsetParent as HTMLElement)?.clientWidth + ((can.current.offsetParent as HTMLElement)?.scrollLeft ?? 0);
    const left = flip ? can.current.offsetLeft + g.lw + x * g.cw - 250 : left0;
    const top = can.current.offsetTop + g.top + y * g.ch;
    const isMod = p.changed.has(k);
    const ov = p.overlay;
    const n = ov?.cnt ? ov.cnt[k] : 0;
    const st = m.storage;
    const rawHex = st ? "0x" + Math.max(0, m.raw[k]).toString(16).toUpperCase().padStart(st.width * 2, "0") : "";
    tip = (
      <div className="tip" style={{ left, top }} role="tooltip">
        <div className="th">
          {m.kind === "3D" && m.y ? `${m.y.labels[y]} ${shortUnit(m.y)} × ` : ""}
          {m.x ? `${m.x.labels[x]} ${shortUnit(m.x)}` : `#${x}`}
        </div>
        {p.tipRows ? <dl>{p.tipRows(k).map(([a, b]) => <Fragment key={a}><dt>{a}</dt><dd>{b}</dd></Fragment>)}</dl> : <dl>
          <dt>Value</dt><dd>{fmtNum(m.values[k], m.decimals)} {m.units}</dd>
          {isMod && p.orig && (
            <>
              <dt>{p.origLabel ?? "Original"}</dt>
              <dd>{fmtNum(p.orig.values[k], m.decimals)}<span className="delta">Δ {fmtDelta(m.values[k] - p.orig.values[k], m.decimals)}{Math.abs(p.orig.values[k]) > 1e-9 ? ` · ${fmtDelta(((m.values[k] - p.orig.values[k]) / Math.abs(p.orig.values[k])) * 100, 1)} %` : ""}</span></dd>
            </>
          )}
          {p.jumps.has(k) && <><dt>Check</dt><dd style={{ color: "var(--accent2)" }}>large jump vs neighbours</dd></>}
          {st && <><dt>Raw</dt><dd>{rawHex} · {m.raw[k]}</dd></>}
          {st && <><dt>Scaling</dt><dd style={{ fontSize: 11.5 }}>{st.expr}</dd></>}
          {ov && ov.cnt && <><dt>Log samples</dt><dd>{n}{p.logName ? <span className="muted"> in {p.logName}</span> : null}</dd></>}
          {ov && ov.stat && n > 0 && ov.kind !== "hits" && <><dt>{ov.kind === "knock" ? "Worst knock" : ov.kind === "afr" ? "AFR error (mean)" : "Log value"}</dt><dd>{fmtNum(ov.stat[k], 2)}{ov.kind === "afr" ? " %" : ov.kind === "knock" ? "°" : ""}</dd></>}
        </dl>}
      </div>
    );
  }
  return (
    <>
      <canvas ref={can} onMouseDown={onDown} onMouseMove={onMove} onMouseLeave={() => { setHover(null); p.onHover?.(null); }}
        onContextMenu={p.onCellMenu ? (e) => { const [x, y] = pos(e); const c = geo.current && cellAt(geo.current, x, y); if (c) { e.preventDefault(); setHover(null); p.onCellMenu!(c, e); } } : undefined} style={{ cursor: p.onSelection ? "cell" : "default" }} />
      {tip}
    </>
  );
}

const shortUnit = (a: { units: string; name: string }) => (/rpm|engine speed/i.test(a.name + a.units) ? "rpm" : (a.units || "").replace(/\s*\[.*\]$/, ""));
export const fmtDelta = (d: number, dec: number) => (d > 0 ? "+" : d < 0 ? "−" : "") + fmtNum(Math.abs(d), dec);
