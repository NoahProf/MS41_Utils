import { useEffect, useState } from "react";
import * as api from "../lib/api.ts";
import { useStore } from "../store.ts";
import { actions } from "./hooks.ts";
import { ago, Shape } from "./ui.tsx";

function StartBar() {
  return (
    <header className="topbar">
      <div className="brand"><span className="mark" aria-hidden="true">41</span>MS41 Utils</div>
      <nav className="seg lg" aria-label="Workspaces">
        <button disabled>Tune</button><button disabled>Analyze</button><button disabled>Live</button>
      </nav>
      <div className="vsep" aria-hidden="true" />
      <div className="chips">
        <span className="chip" style={{ cursor: "default" }}><span className="muted">No ROM open</span></span>
        <span className="chip" style={{ cursor: "default" }}><span className="muted">No log</span></span>
        <span className="chip" style={{ cursor: "default" }}><Shape kind="off" /><span className="muted">ECU not connected</span></span>
      </div>
    </header>
  );
}

function RecentList({ kind }: { kind: "roms" | "logs" }) {
  const list = useStore((s) => s.recent[kind]);
  if (!list.length) return <p>Nothing yet. ROMs and logs you open appear here, and the last session reopens on its own next time.</p>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2, margin: "0 -8px" }}>
      {list.slice(0, 5).map((r) => (
        <button key={r.path} className={"recent" + (r.missing ? " missing" : "")} disabled={r.missing} title={r.path} onClick={() => actions.openRecent(kind, r.path)}>
          <span className="rn">{api.baseName(r.path)}</span>
          <span className="rw">{r.missing ? "missing" : ago(r.when)}</span>
          <span className="ri">{r.missing ? "File moved or deleted" : r.info || api.dirName(r.path)}</span>
        </button>
      ))}
    </div>
  );
}

/** Accept .xml / .bin / .csv dropped anywhere on the start screens (Tauri gives paths). */
function useDropPaths() {
  const [hot, setHot] = useState(false);
  useEffect(() => {
    let un: (() => void) | undefined;
    (async () => {
      try {
        const { getCurrentWebview } = await import("@tauri-apps/api/webview");
        un = await getCurrentWebview().onDragDropEvent(async (e) => {
          const p = e.payload as { type: string; paths?: string[] };
          if (p.type === "over" || p.type === "enter") setHot(true);
          else if (p.type === "leave") setHot(false);
          else if (p.type === "drop") {
            setHot(false);
            const s = useStore.getState();
            for (const path of p.paths || []) {
              if (/\.xml$/i.test(path)) {
                const txt = api.decodeText((await api.readFile(path)).slice(0, 4000));
                await (/<logger/i.test(txt) ? s.loadLoggerDef(path) : s.loadDef(path));
              } else if (/\.bin$/i.test(path)) await s.openBin(path);
              else if (/\.csv$/i.test(path)) await s.openLogs([path]);
            }
          }
        });
      } catch { /* not in tauri */ }
    })();
    return () => un?.();
  }, []);
  return hot;
}

export function FirstRun() {
  const s = useStore();
  const hot = useDropPaths();
  const defOk = !!s.defs, ldefOk = !!s.ldef;
  const step1 = defOk && ldefOk;
  return (
    <div className="app">
      <StartBar />
      <div className="start">
        <div className="inner">
          <main>
            <h1>Set up MS41 Utils</h1>
            <p className="lead">Three steps. Step 1 is a one-time setup — after that the app opens straight to your last session.</p>
            <ol className="steplist">
              <li className={"step" + (step1 ? " done" : "")}>
                <div className="n" aria-hidden="true">{step1 ? "✓" : 1}</div>
                <div className="c">
                  <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}><h2>Load definitions</h2><span className="muted">{(defOk ? 1 : 0) + (ldefOk ? 1 : 0)} of 2 done · remembered for next time</span></div>
                  <div className="row2">
                    <div className="t"><b>{defOk ? "✓ " : ""}ECU definition</b><span>{defOk ? <><span className="mono">{api.baseName(s.defPath)}</span> · {s.defs!.list.length} ROM definitions</> : "The RomRaider ECU definition XML, e.g. “MS41 ECU Definitions …xml”."}</span></div>
                    <button className={"btn" + (defOk ? "" : " primary")} onClick={actions.pickEcuDef}>{defOk ? "Change…" : "Choose ECU XML…"}</button>
                  </div>
                  <div className="row2">
                    <div className="t"><b>{ldefOk ? "✓ " : ""}Logger definition</b><span>{ldefOk ? <><span className="mono">{api.baseName(s.ldefPath)}</span> · {s.ldef!.ecuIds.length} ECU ids</> : "Usually the logger XML from the same RomRaider definitions pack. Needed for live logging."}</span></div>
                    <button className={"btn" + (ldefOk || !defOk ? "" : " primary")} onClick={actions.pickLoggerDef}>{ldefOk ? "Change…" : "Choose logger XML…"}</button>
                  </div>
                </div>
              </li>
              <li className={"step" + (defOk ? "" : " locked")}>
                <div className="n" aria-hidden="true">2</div>
                <div className="c">
                  <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}><h2>Open your ROM</h2><span className="muted">{defOk ? "the ECU definition is ready" : "available after the ECU definition"}</span></div>
                  <div className={"drop" + (hot ? " hot" : "")}>
                    <span>Drop a <span className="mono">.bin</span> here or</span>
                    <button className="btn primary" disabled={!defOk} onClick={actions.openBin}>Open BIN… <span className="kbd" style={{ color: "inherit" }}>Ctrl O</span></button>
                  </div>
                  <span className="hint">The ROM ID is detected for you, e.g. <span className="mono" style={{ color: "var(--ok)" }}>✓ SS1v2 — MS41.3</span>. Your file is never overwritten.</span>
                </div>
              </li>
              <li className={"step" + (defOk ? "" : " locked")}>
                <div className="n" aria-hidden="true">3</div>
                <div className="c">
                  <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}><h2>Add data (optional)</h2><span className="muted">or skip and just tune</span></div>
                  <div style={{ display: "flex", gap: 10 }}>
                    <button className="bigchoice" disabled={!defOk} onClick={actions.openLog}><b>Open a log</b><span>RomRaider CSV → Log &amp; Analyze</span></button>
                    <button className="bigchoice" disabled={!ldefOk} onClick={() => { s.setWorkspace("live"); useStore.setState({ screen: "app" }); }}><b>Connect to the car</b><span>K-line cable and/or AEM wideband → Live</span></button>
                  </div>
                </div>
              </li>
            </ol>
          </main>
          <aside className="side-cards">
            <section className="card"><h2>Recent files</h2><RecentList kind="roms" /></section>
            <section className="card"><h2>No car nearby?</h2><p>Live has <span className="mono">DEMO-ECU</span> and <span className="mono">DEMO-AEM</span> ports, so you can try recording at your desk.</p></section>
            <section className="card"><h2>Good to know</h2><p>Saving always writes a new BIN copy. MS41 Utils doesn't flash the ECU — use your usual flashing tool with the saved file.</p></section>
          </aside>
        </div>
      </div>
    </div>
  );
}

export function WelcomeBack() {
  const s = useStore();
  const w = s.welcome.session!;
  const missing = new Set(s.welcome.missing);
  const romMissing = missing.has(w.binPath);
  const [skip, setSkip] = useState(s.settings.skipWelcome);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Enter" && !romMissing && document.activeElement?.tagName !== "BUTTON") go(true); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });
  const go = (edits: boolean) => {
    if (skip !== s.settings.skipWelcome) s.setSettings({ skipWelcome: skip });
    actions.run(() => s.continueSession(edits));
  };
  const wsName = { tune: "Tune", analyze: "Analyze", live: "Live", compare: "Compare" }[w.workspace] || "Tune";
  return (
    <div className="app">
      <StartBar />
      <div className="start">
        <div className="inner">
          <main style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <h1>Welcome back</h1>
            <section className="card" aria-label="Last session" style={{ padding: 20, gap: 14 }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}><h2 style={{ fontSize: 17 }}>Continue last session</h2><span className="muted">{ago(w.when)}</span></div>
              <div className="kv">
                <span>ROM</span><span><span className="mono">{api.baseName(w.binPath)}</span>{romMissing ? <span className="pill err" style={{ marginLeft: 8 }}>missing</span> : null}</span>
                <span>Log</span><span>{w.logPaths.length ? w.logPaths.map((p) => <span key={p} className="mono" style={{ marginRight: 10, textDecoration: missing.has(p) ? "line-through" : undefined }}>{api.baseName(p)}</span>) : <span className="muted">none</span>}</span>
                <span>Where you were</span><span>{wsName} › {w.table || "—"}</span>
                {s.welcome.edits > 0 && <><span>Unsaved edits</span><span><span className="pill mod">{s.welcome.edits} changed byte{s.welcome.edits === 1 ? "" : "s"}</span> <span className="muted">kept from last time — still not written to disk</span></span></>}
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <button className="btn primary lg" disabled={romMissing} onClick={() => go(true)}>Continue <span className="kbd" style={{ color: "inherit" }}>Enter</span></button>
                {s.welcome.edits > 0 && <button className="btn lg" disabled={romMissing} onClick={() => go(false)}>Open without the edits</button>}
                <span className="spacer" />
                <label className="check"><input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />Skip this screen next time</label>
              </div>
            </section>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn" onClick={actions.openBin}>Open BIN… <span className="kbd">Ctrl O</span></button>
              <button className="btn" onClick={() => { actions.openLog(); }}>Open log… <span className="kbd">Ctrl L</span></button>
              <button className="btn" onClick={() => { s.setWorkspace("live"); s.startFresh(); }} disabled={!s.bin && !s.ldef}>Connect to the car</button>
            </div>
            <div className="muted" style={{ fontSize: 13 }}>
              Definitions loaded: <span className="mono">{api.baseName(s.defPath)}</span>{s.ldefPath ? <>, <span className="mono">{api.baseName(s.ldefPath)}</span></> : null} · <button className="link" onClick={() => s.setModal("settings")}>Change</button>
            </div>
          </main>
          <aside className="side-cards">
            <section className="card"><h2>Recent ROMs</h2><RecentList kind="roms" /></section>
            <section className="card"><h2>Recent logs</h2><RecentList kind="logs" /></section>
          </aside>
        </div>
      </div>
    </div>
  );
}
