import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { catIcon, type CatIconKey } from "../lib/related.ts";

// ------------------------------------------------------------------ icons (stroke, currentColor)
const P = { width: 16, height: 16, viewBox: "0 0 16 16", "aria-hidden": true, fill: "none", stroke: "currentColor", strokeWidth: 1.4 } as const;
export const Icon = {
  tune: () => <svg {...P}><rect x="1.5" y="1.5" width="13" height="13" rx="1.5" /><path d="M1.5 6h13M1.5 10.5h13M6 1.5v13M10.5 1.5v13" /></svg>,
  analyze: () => <svg {...P}><path d="M1.5 12.5l3.5-5 3 3 3.5-6 3 4" /><path d="M1.5 14.5h13" /></svg>,
  live: () => <svg {...P}><circle cx="8" cy="8" r="2.2" /><path d="M4.2 11.8a5.4 5.4 0 0 1 0-7.6M11.8 4.2a5.4 5.4 0 0 1 0 7.6" /></svg>,
  chip: () => <svg {...P}><rect x="3" y="3" width="10" height="10" rx="1" /><path d="M6 1v2M10 1v2M6 13v2M10 13v2M1 6h2M1 10h2M13 6h2M13 10h2" /></svg>,
  file: () => <svg {...P}><path d="M3 1.5h7l3 3v10H3z" /><path d="M5 11l2-3 2 2 2-3" /></svg>,
  save: () => <svg {...P} strokeWidth={1.5}><path d="M2.5 2.5h9l2 2v9h-11z" /><path d="M5 2.5v4h5v-4M5 13.5v-4h6v4" /></svg>,
  theme: () => <svg {...P}><circle cx="8" cy="8" r="6" /><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" /></svg>,
  compare: () => <svg {...P}><rect x="1.5" y="2.5" width="5.5" height="11" rx="1" /><rect x="9" y="2.5" width="5.5" height="11" rx="1" /><path d="M7 8h2" /></svg>,
  // cog: 8 teeth around a hub
  gear: () => <svg {...P} strokeLinejoin="round"><path d="M12.85 6.14L14.75 6.57L14.75 9.43L12.85 9.86L12.75 10.12L13.79 11.76L11.76 13.79L10.12 12.75L9.86 12.85L9.43 14.75L6.57 14.75L6.14 12.85L5.88 12.75L4.24 13.79L2.21 11.76L3.25 10.12L3.15 9.86L1.25 9.43L1.25 6.57L3.15 6.14L3.25 5.88L2.21 4.24L4.24 2.21L5.88 3.25L6.14 3.15L6.57 1.25L9.43 1.25L9.86 3.15L10.12 3.25L11.76 2.21L13.79 4.24L12.75 5.88Z" /><circle cx="8" cy="8" r="2.2" /></svg>,
  search: () => <svg {...P} width={14} height={14} strokeWidth={1.6}><circle cx="7" cy="7" r="5" /><path d="M11 11l3.5 3.5" /></svg>,
  chev: () => <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className="chev"><path d="M3 1.5L6.5 5 3 8.5" stroke="currentColor" strokeWidth="1.5" fill="none" /></svg>,
  warn: (color = "var(--accent2)", size = 16) => (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={{ flex: "none" }}><path d="M8 1.5l7 13H1z" fill="none" stroke={color} strokeWidth="1.5" /><path d="M8 6v4M8 11.5v1.2" stroke={color} strokeWidth="1.5" /></svg>
  ),
  alert: (size = 16) => (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={{ flex: "none" }}><path d="M8 1.2l7.2 13.3H.8z" fill="var(--danger)" /><path d="M8 5.6v4.2M8 11.3v1.4" stroke="var(--bg)" strokeWidth="1.6" /></svg>
  ),
  ok: () => <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={{ flex: "none" }}><circle cx="8" cy="8" r="7" fill="var(--ok)" /><path d="M4.6 8.2l2.2 2.2 4.6-4.8" stroke="var(--bg)" strokeWidth="1.7" fill="none" /></svg>,
  info: () => <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={{ flex: "none" }}><circle cx="8" cy="8" r="7" fill="var(--accent)" /><path d="M8 7v4.5M8 4.6v1" stroke="var(--bg)" strokeWidth="1.7" /></svg>,
  chart: () => <svg width="40" height="40" viewBox="0 0 16 16" aria-hidden="true" style={{ fill: "none", stroke: "var(--line-strong)", strokeWidth: 1.1 }}><path d="M1.5 12.5l3.5-5 3 3 3.5-6 3 4" /><path d="M1.5 14.5h13" /></svg>,
};

// ------------------------------------------------------------------ table category icons
const CAT_PATHS: Record<CatIconKey, ReactNode> = {
  fuel: <path d="M8 1.8c2.6 3.2 4.3 5.6 4.3 7.8a4.3 4.3 0 0 1-8.6 0C3.7 7.4 5.4 5 8 1.8z" />,
  ignition: <path d="M9.2 1.5L3.8 9h3.7l-1 5.5L12.2 7H8.4z" strokeLinejoin="round" />,
  knock: <path d="M1 8h2.4l1.6-4.5 2 9 2-9 2 9 1.6-4.5H15" strokeLinejoin="round" />,
  decel: <><path d="M2.5 4.5h4l3 7h4" /><path d="M11.5 9.5l2 2-2 2" /></>,
  accel: <><path d="M2.5 11.5h4l3-7h4" /><path d="M11.5 2.5l2 2-2 2" /></>,
  dtc: <><path d="M8 1.8l6.5 11.7h-13z" strokeLinejoin="round" /><path d="M8 6.2v3.4M8 11.2v.9" /></>,
  o2: <><circle cx="6.2" cy="7.5" r="4.5" /><path d="M11.4 11.3h2.8l-2.6 2.9h2.8" strokeLinejoin="round" /></>,
  idle: <><path d="M2.3 12a5.7 5.7 0 1 1 11.4 0" /><path d="M8 12L5.2 8.4" /><circle cx="8" cy="12" r=".9" fill="currentColor" /></>,
  lambda: <path d="M4 2h1.6L12 14M8.3 7.5L4.2 14" />,
  adapt: <><path d="M13 6.2A5 5 0 0 0 3.8 4.4M3 9.8a5 5 0 0 0 9.2 1.8" /><path d="M3.6 1.8v2.8h2.8M12.4 14.2v-2.8H9.6" /></>,
  limit: <><path d="M12.8 2v12" /><path d="M2 8h8M7.4 5.4L10 8l-2.6 2.6" /></>,
  obd: <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M5 8.2l2 2 4-4.2" /></>,
  valve: <><circle cx="8" cy="8" r="6" /><path d="M4.2 11.8l7.6-7.6" /><circle cx="8" cy="8" r="1" fill="currentColor" /></>,
  throttle: <><path d="M2 13.5h12M2 13.5L12 4" /><path d="M7.2 13.5a5.2 5.2 0 0 0-1.6-3.7" /></>,
  special: <><path d="M2 4.5h12M2 11.5h12" /><circle cx="5.5" cy="4.5" r="1.7" fill="var(--panel)" /><circle cx="10.5" cy="11.5" r="1.7" fill="var(--panel)" /></>,
  cat: <><rect x="1.5" y="4" width="13" height="8" rx="3" /><path d="M6 4v8M10 4v8M1.5 8h13" /></>,
  boost: <><path d="M2.3 12a5.7 5.7 0 1 1 11.4 0" /><path d="M8 12l3.2-4.4" /><path d="M8 3.6v1.2M3.9 6.3l.9.8M12.1 6.3l-.9.8" /></>,
  turbo: <><circle cx="8" cy="8" r="5.6" /><circle cx="8" cy="8" r="1.8" /><path d="M8 2.4v3.8M13.6 8H9.8M8 13.6V9.8M2.4 8h3.8" /></>,
  sensor: <><path d="M5.5 1.5v3M10.5 1.5v3" /><path d="M3.5 4.5h9v2.8a4.5 4.5 0 0 1-9 0z" /><path d="M8 11.8v2.7" /></>,
  scale: <><rect x="1.5" y="5" width="13" height="6" rx="1" /><path d="M4.5 5v2.4M7.5 5v3.4M10.5 5v2.4" /></>,
  custom: <path d="M8 1.5l1.5 5 5 1.5-5 1.5L8 14.5l-1.5-5-5-1.5 5-1.5z" strokeLinejoin="round" />,
  vanos: <><path d="M8 1.6c2.9 0 5 3.1 5 6.6a5 5 0 0 1-10 0c0-3.5 2.1-6.6 5-6.6z" /><circle cx="8" cy="9" r="1.6" /></>,
  bits: <><rect x="1.5" y="4.5" width="13" height="7" rx="3.5" /><circle cx="11" cy="8" r="2" fill="currentColor" /></>,
  flex: <><path d="M3 13c0-6 4-10 10.5-10.5C13 9 9 13 3 13z" strokeLinejoin="round" /><path d="M3 13l6.5-6.5" /></>,
  pressure: <><circle cx="8" cy="8" r="6" /><path d="M8 8l3-3M8 3.5v1M3.5 8h1M12.5 8h-1" /></>,
  air: <><path d="M1.5 6h8.2a2 2 0 1 0-2-2" /><path d="M1.5 10h10a2 2 0 1 1-2 2" /><path d="M1.5 8h5" /></>,
  loop: <><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" /><path d="M12.2 1.6v2.8H9.4" /></>,
  axis: <><path d="M2.5 2v11.5H14" /><path d="M5.5 13.5v-2M8.5 13.5v-2M11.5 13.5v-2M2.5 10.5h2M2.5 7.5h2M2.5 4.5h2" /></>,
  lamp: <><path d="M6 14h4M5.8 11.5h4.4" /><path d="M8 1.6a4.4 4.4 0 0 0-2.6 8V11.5h5.2V9.6A4.4 4.4 0 0 0 8 1.6z" /></>,
  exhaust: <path d="M1.5 6.5h8l3.5-2.2v7.4L9.5 9.5h-8z" strokeLinejoin="round" />,
  check: <path d="M6.2 2L4.8 14M11.2 2L9.8 14M2.5 5.5h11M2 10.5h11" />,
  ref: <><path d="M3 2.5h8a1.5 1.5 0 0 1 1.5 1.5v9.5H4.8A1.8 1.8 0 0 1 3 11.7z" /><path d="M3 11.7a1.8 1.8 0 0 1 1.8-1.8h7.7" /></>,
  other: <path d="M1.5 4h4.6l1.5 1.5h6.9v8h-13z" strokeLinejoin="round" />,
};
/** Icon for a table category of the definition (Fuel, Knock, VANOS …). */
export function CatIcon({ category }: { category: string }) {
  return <svg {...P} width={14} height={14} className="caticon">{CAT_PATHS[catIcon(category)]}</svg>;
}
export const Star = ({ on }: { on: boolean }) => (
  <svg {...P} width={14} height={14} fill={on ? "currentColor" : "none"}><path d="M8 1.8l1.9 4 4.3.5-3.2 2.9.9 4.3L8 11.3l-3.9 2.2.9-4.3-3.2-2.9 4.3-.5z" strokeLinejoin="round" /></svg>
);

export const Tri = ({ color }: { color?: string }) => <span className="tri" style={color ? { color } : undefined} aria-hidden="true" />;
export type ShapeKind = "off" | "connecting" | "connected" | "recording" | "error";
export const Shape = ({ kind, label }: { kind: ShapeKind; label?: string }) => <span className={"shape " + kind} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;

// ------------------------------------------------------------------ popover menu
export function Menu({ button, children, align = "left", className = "" }: { button: (open: boolean, toggle: () => void) => ReactNode; children: (close: () => void) => ReactNode; align?: "left" | "right"; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", h);
    window.addEventListener("keydown", k);
    return () => { window.removeEventListener("mousedown", h); window.removeEventListener("keydown", k); };
  }, [open]);
  // keep the menu inside the window: limit its height to the free space and open upward if there is more room above
  const menu = useRef<HTMLDivElement>(null);
  // Placed with position: fixed from the button's rect, so a parent with overflow: hidden (the top bar
  // chips) can't clip it away.
  const [fit, setFit] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!open) { setFit(null); return; }
    const place = () => {
      const b = ref.current?.getBoundingClientRect();
      if (!b) return;
      const W = window.innerWidth, H = window.innerHeight;
      const below = H - b.bottom - 14, above = b.top - 14;
      const need = menu.current?.scrollHeight ?? 0;
      const up = need > below && above > below;
      const w = menu.current?.offsetWidth ?? 260;
      const st: CSSProperties = {
        position: "fixed", right: "auto", maxHeight: Math.max(120, up ? above : below), overflowY: "auto",
        ...(up ? { top: "auto", bottom: H - b.top + 6 } : { top: b.bottom + 6, bottom: "auto" }),
      };
      // align to the button's left (or right) edge, kept inside the window
      const left = align === "right" ? b.right - w : b.left;
      st.left = Math.max(8, Math.min(left, W - w - 8));
      setFit(st);
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [open, align]);
  return (
    <div className={"menu-wrap " + className} ref={ref}>
      {button(open, () => setOpen(!open))}
      {open && (
        <div ref={menu} className={"menu " + (align === "right" ? "right" : "")} role="menu"
          style={fit ?? { visibility: "hidden" }}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ modal
export function Modal({ onClose, labelledBy, width, children }: { onClose: () => void; labelledBy: string; width?: number; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby={labelledBy} style={width ? { width } : undefined}>
        {children}
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ segmented
export function Seg<T extends string>({ value, options, onChange, label, lg }: { value: T; options: { v: T; label: ReactNode; title?: string; disabled?: boolean }[]; onChange: (v: T) => void; label: string; lg?: boolean }) {
  return (
    <div className={"seg" + (lg ? " lg" : "")} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.v} role="radio" aria-checked={o.v === value} className={o.v === value ? "on" : ""} title={o.title} disabled={o.disabled} onClick={() => onChange(o.v)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const ago = (t: number) => {
  const s = (Date.now() - t) / 1000;
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  const d = new Date(t);
  const today = new Date();
  const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === today.toDateString()) return `Today, ${hm}`;
  const y = new Date(today.getTime() - 86400000);
  if (d.toDateString() === y.toDateString()) return `Yesterday, ${hm}`;
  return d.toLocaleDateString([], { day: "numeric", month: "short" }) + `, ${hm}`;
};
