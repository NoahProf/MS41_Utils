import { useEffect, useMemo, useState } from "react";
import * as api from "../lib/api.ts";
import { tableChanges } from "../lib/changes.ts";
import { logDuration } from "../lib/log.ts";
import { useStore, type Workspace } from "../store.ts";
import { actions } from "./hooks.ts";
import { ago, Icon, Menu, Seg, Shape, Tri, type ShapeKind } from "./ui.tsx";

export const fmtClock = (s: number) => {
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

/** ticks every second while `on` */
export function useTick(on: boolean, ms = 1000) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => set((x) => x + 1), ms);
    return () => clearInterval(t);
  }, [on, ms]);
}

export function useChanges() {
  const { resolved, bin, binOrig, tableNames, colMajor, settings } = useStore();
  return useMemo(
    () => (resolved && bin && binOrig && useStore.getState().hasEdits() ? tableChanges(resolved, tableNames, bin, binOrig, colMajor, settings.jumps) : []),
    [resolved, bin, binOrig, tableNames, colMajor, settings.jumps],
  );
}

/** Tables that differ between the current BIN and the compare BIN. */
export function useCmpChanges() {
  const { resolved, bin, cmp, tableNames, colMajor, settings } = useStore();
  return useMemo(
    () => (resolved && bin && cmp && cmp.bin.length === bin.length ? tableChanges(resolved, tableNames, bin, cmp.bin, colMajor, settings.jumps) : []),
    [resolved, bin, cmp, tableNames, colMajor, settings.jumps],
  );
}

export function connView(): { kind: ShapeKind; label: string; detail: string; cls: string } {
  const { live, liveCfg } = useStore.getState();
  const rate = live.rate ? `${live.rate.toFixed(1)} /s` : "";
  if (!live.running) return { kind: "off", label: "ECU not connected", detail: "", cls: "" };
  if (live.conn === "error") return { kind: "error", label: live.stepFail === 3 ? "No ECU answer" : "Connection problem", detail: `${live.ecuPort ?? ""} · retrying`, cls: "err" };
  if (live.conn === "connecting") return { kind: "connecting", label: "Connecting…", detail: live.ecuPort ?? liveCfg.wbPort, cls: "info" };
  const who = live.ecuPort ? live.ident.split(" ")[0] || "ECU" : "Wideband only";
  if (live.recording) return { kind: "recording", label: `Recording ${fmtClock((performance.now() - live.recStart) / 1000)}`, detail: [who, rate].filter(Boolean).join(" · "), cls: "ok" };
  return { kind: "connected", label: "Connected", detail: [who, rate].filter(Boolean).join(" · "), cls: "ok" };
}

export function TopBar() {
  const s = useStore();
  const changes = useChanges();
  const cmpCount = useCmpChanges().length;
  const log = s.logs[s.logIdx];
  useTick(s.live.running);
  const c = connView();
  const ids = s.defs ? [...s.romHits, ...s.defs.list.filter((i) => !s.romHits.includes(i))] : [];
  const sub = s.defs?.byId[s.romId]?.info.submodel;
  const ws: { v: Workspace; label: React.ReactNode }[] = [
    { v: "tune", label: <><Icon.tune /><span>Tune</span><span className="kbd">^1</span></> },
    { v: "analyze", label: <><Icon.analyze /><span>Analyze</span><span className="kbd">^2</span></> },
    {
      v: "live",
      label: <><Icon.live /><span>Live</span>{s.live.running && <span aria-label="ECU active" style={{ width: 8, height: 8, borderRadius: "50%", background: s.live.conn === "error" ? "var(--danger)" : "var(--ok)" }} />}<span className="kbd">^3</span></>,
    },
    { v: "compare", label: <><Icon.compare /><span>Compare</span><span className="kbd">^4</span></> },
  ];
  return (
    <header className="topbar">
      <div className="brand"><span className="mark" aria-hidden="true">41</span>MS41 Utils</div>
      <Seg lg label="Workspaces" value={s.workspace} onChange={s.setWorkspace} options={ws} />
      <div className="vsep" aria-hidden="true" />
      <div className="chips">
        <Menu
          className="romchip"
          button={(_o, t) => (
            <button className="chip" onClick={t} title={(s.binPath ? s.binPath + "\n" : "") + "Open, compare or save a BIN"}>
              <Icon.chip />
              {s.bin ? (
                <>
                  <span className="fname">{api.baseName(s.binPath)}</span>
                  {s.romId ? <span className="shrink" style={{ color: "var(--ok)", fontSize: 12, fontWeight: 600 }}>✓ {s.romId}{sub ? ` — ${sub.replace(/\s*\(.*\)\s*$/, "")}` : ""}</span> : <span className="pill err">ROM id?</span>}
                  {changes.length > 0 && <span className="pill mod"><Tri />{changes.length} modified</span>}
                  {s.cmp && <span className="pill info" title={`Comparing with ${api.baseName(s.cmp.path)}`}>≠ {cmpCount}</span>}
                </>
              ) : <span className="muted">No ROM open</span>}
              <span className="muted" aria-hidden="true">▾</span>
            </button>
          )}
        >
          {(close) => (
            <>
              <button className="mi" onClick={() => { close(); actions.openBin(); }}>Open BIN…<span className="sub kbd">Ctrl O</span></button>
              <button className="mi" disabled={!s.bin} onClick={() => { close(); s.setModal("save"); }}>Save a copy…<span className="sub kbd">Ctrl S</span></button>
              <button className="mi" disabled={!s.bin} onClick={() => { close(); actions.run(s.saveBinAs); }}>Save as… (any name)</button>
              <button className="mi" disabled={!s.bin} onClick={() => { close(); s.setModal("notes"); }}>Changelog…<span className="sub">.md next to the BIN</span></button>
              <button className="mi" disabled={!s.bin} onClick={() => { close(); actions.run(s.closeBin); }}>Close BIN<span className="sub">{s.bin ? api.baseName(s.binPath) : ""}</span></button>
              <button className="mi" onClick={() => { close(); s.setModal("library"); }}>Logs &amp; tunes library…</button>
              <hr />
              <button className="mi" disabled={!s.bin} onClick={() => { close(); actions.run(async () => { const [p] = await api.pickFiles("Compare with BIN", ["bin"], false, s.libDirs.bins); if (p) { await s.openCompareBin(p); if (useStore.getState().cmp) s.setModal("bincompare"); } }); }}>
                Compare with another BIN…<span className="sub">{s.cmp ? "replace" : "diff all tables"}</span>
              </button>
              {s.cmp && <button className="mi" onClick={() => { close(); s.setModal("bincompare"); }}>BIN compare: <span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{api.baseName(s.cmp.path)}</span><span className="sub">{cmpCount} tables differ</span></button>}
              {s.cmp && <button className="mi" onClick={() => { close(); s.closeCompare(); }}>Close compare BIN<span className="sub mono">{api.baseName(s.cmp.path)}</span></button>}
              {s.recent.roms.length > 0 && <><hr /><div className="mh">Recent ROMs</div></>}
              {s.recent.roms.slice(0, 6).map((r) => (
                <button key={r.path} className="mi" disabled={r.missing} title={r.path} onClick={() => { close(); actions.openRecent("roms", r.path); }}>
                  <span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{api.baseName(r.path)}</span><span className="sub">{r.missing ? "missing" : ago(r.when)}</span>
                </button>
              ))}
              {ids.length > 0 && <><hr /><div className="mh">ROM definition</div></>}
              {ids.slice(0, 8).map((id) => (
                <button key={id} className="mi" onClick={() => { close(); s.setRom(id); }}>
                  {id === s.romId ? "●" : "○"} {id}<span className="sub">{s.romHits.includes(id) ? "✓ matches BIN" : ""}</span>
                </button>
              ))}
              <hr />
              <button className="mi" onClick={() => { close(); s.setModal("settings"); }}>Definitions…</button>
            </>
          )}
        </Menu>
        <Menu
          className="logchip"
          button={(_o, t) => (
            <button className="chip" onClick={t} title={log?.path || ""}>
              <Icon.file />
              {log ? (
                <>
                  <span className="fname">{log.name}</span>
                  <span className="muted shrink" style={{ fontSize: 12 }}>{logDuration(log).toFixed(1)} s · {log.t.length} samples</span>
                  {log.unsaved && <span className="pill mod"><Tri />unsaved</span>}
                </>
              ) : <span className="muted">No log</span>}
              <span className="muted" aria-hidden="true">▾</span>
            </button>
          )}
        >
          {(close) => (
            <>
              <button className="mi" onClick={() => { close(); actions.openLog(); }}>Open log…<span className="sub kbd">Ctrl L</span></button>
              {log && <button className="mi" disabled={!!log.live} onClick={() => { close(); actions.run(() => s.saveLog(s.logIdx)); }}>Save as CSV…</button>}
              {log && <button className="mi" disabled={!!log.live} onClick={() => { close(); s.closeLog(s.logIdx); }}>Close this log</button>}
              {s.logs.length > 1 && <><hr /><div className="mh">Open logs</div></>}
              {s.logs.length > 1 && s.logs.map((l, i) => (
                <button key={i} className="mi" onClick={() => { close(); s.selectLog(i); }}>
                  {i === s.logIdx ? "●" : "○"} <span className="mono">{l.name}</span><span className="sub">{l.t.length}</span>
                </button>
              ))}
              {s.recent.logs.length > 0 && <><hr /><div className="mh">Recent logs</div></>}
              {s.recent.logs.slice(0, 6).map((r) => (
                <button key={r.path} className="mi" disabled={r.missing} title={r.path} onClick={() => { close(); actions.openRecent("logs", r.path); }}>
                  <span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{api.baseName(r.path)}</span><span className="sub">{r.missing ? "missing" : r.info}</span>
                </button>
              ))}
            </>
          )}
        </Menu>
        <button className={"chip conn " + c.cls} onClick={() => s.setWorkspace("live")} title="Open Live">
          <Shape kind={c.kind} />
          {s.live.running && s.live.demo && <span className="pill mod" title="Simulated ECU and wideband — not your car">DEMO</span>}
          <span style={{ fontWeight: 600, color: c.cls === "ok" ? "var(--ok)" : c.cls === "err" ? "var(--danger-text)" : c.cls === "info" ? "var(--accent)" : "var(--muted)" }}>{c.label}</span>
          {c.detail && <span className="muted" style={{ fontSize: 12 }}>{c.detail}</span>}
        </button>
      </div>
      <button className={"btn" + (changes.length ? " primary" : " quiet")} disabled={!s.bin} onClick={() => s.setModal("save")}>
        <Icon.save /><span>Save copy…</span><span className="kbd" style={changes.length ? { color: "inherit", opacity: 0.7 } : undefined}>Ctrl S</span>
      </button>
      <button className="btn icon" aria-label="Switch theme" title="Dark / light" onClick={() => s.setTheme(s.theme === "dark" ? "light" : "dark")}><Icon.theme /></button>
      <button className="btn icon" aria-label="Settings" title="Settings" onClick={() => s.setModal("settings")}><Icon.gear /></button>
    </header>
  );
}

export function Banners() {
  const s = useStore();
  const changes = useChanges();
  useTick(s.live.recording);
  const cells = changes.reduce((a, c) => a + c.cells, 0);
  const unsavedRec = s.logs.findIndex((l) => l.unsaved && !l.live);
  const out: React.ReactNode[] = [];
  if (s.live.recording && s.live.conn === "error")
    out.push(
      <div key="lost" className="banner err" role="alert">
        {Icon.alert(14)}<span><strong>Connection lost during recording</strong> — retrying, the data so far is kept.</span>
      </div>,
    );
  else if (s.live.recording) {
    const rec = s.live.recIdx != null ? s.logs[s.live.recIdx] : null;
    out.push(
      <div key="rec" className="banner info" role="status">
        <Shape kind="recording" />
        <span><strong>Logging active</strong> — {fmtClock((performance.now() - s.live.recStart) / 1000)} recorded{rec ? ` (${rec.t.length} samples)` : ""}, kept in memory until you save it.</span>
        <span className="spacer" />
        {s.workspace !== "live" && <span className="muted">Switching workspaces keeps recording</span>}
      </div>,
    );
  }
  if (unsavedRec >= 0 && !s.live.recording)
    out.push(
      <div key="unrec" className="banner info" role="status">
        <Icon.info />
        <span><strong>Recording not saved yet</strong> — {s.logs[unsavedRec].t.length} samples in memory.</span>
        <span className="spacer" />
        <button className="btn sm" onClick={() => actions.run(() => s.saveLog(unsavedRec))}>Save CSV…</button>
      </div>,
    );
  if (changes.length)
    out.push(
      <div key="mod" className="banner mod" role="status">
        <Tri />
        <span>
          <strong>Unsaved changes in {changes.length} table{changes.length > 1 ? "s" : ""}</strong> ({cells} cells). Your original <span className="mono">{api.baseName(s.binPath)}</span> stays untouched until you save a copy.
        </span>
        <span className="spacer" />
        <button className="btn sm" onClick={() => s.setModal("save")}>Review changes</button>
      </div>,
    );
  return <>{out}</>;
}

export function Toasts() {
  const { toasts, dismiss } = useStore();
  useEffect(() => {
    const timers = toasts.map((t) => setTimeout(() => dismiss(t.id), t.kind === "error" ? 9000 : t.action ? 8000 : 4500));
    return () => timers.forEach(clearTimeout);
  }, [toasts, dismiss]);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={"toast " + t.kind} role={t.kind === "error" ? "alert" : "status"}>
          <span className="ic">{t.kind === "error" ? Icon.alert(16) : t.kind === "warn" ? Icon.warn() : t.kind === "ok" ? <Icon.ok /> : <Icon.info />}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="tt">{t.title}{t.count > 1 ? ` ×${t.count}` : ""}</div>
            {t.body && <div className="tb">{t.body}</div>}
            {t.action && <button className="link" style={{ marginTop: 6 }} onClick={() => { t.action!.run(); dismiss(t.id); }}>{t.action.label}</button>}
          </div>
          <button className="x" aria-label="Dismiss" onClick={() => dismiss(t.id)}>×</button>
        </div>
      ))}
    </div>
  );
}
