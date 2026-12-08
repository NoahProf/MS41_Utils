import { useEffect } from "react";
import { ParamCheckDialog } from "./components/ParamCheck.tsx";
import * as api from "./lib/api.ts";
import { applyUiScale, restoreSession, stepUiScale, useStore } from "./store.ts";
import { Banners, Toasts, TopBar } from "./components/Shell.tsx";
import { TuneView } from "./components/Tune.tsx";
import { AnalyzeView } from "./components/Analyze.tsx";
import { LiveView } from "./components/Live.tsx";
import { CompareView } from "./components/Compare.tsx";
import { FirstRun, WelcomeBack } from "./components/Start.tsx";
import { BinCompareDialog, ParamPicker, PortsDialog, SaveCopyDialog, SettingsDialog } from "./components/Dialogs.tsx";
import { actions } from "./components/hooks.ts";
import { LibraryDialog, NotesDialog } from "./components/Library.tsx";

// one-time init (StrictMode runs effects twice in development)
let initDone = false;
function initOnce() {
  if (initDone) return;
  initDone = true;
  restoreSession().then(async () => {
    // `ms41-utils --demo [--record]`: straight into Live with the simulator (benchmarking the Live view)
    const args = await api.launchArgs();
    if (!args.includes("--demo")) return;
    const s = useStore.getState();
    if (s.screen === "welcome") await s.continueSession(true);
    useStore.setState({ screen: "app" });
    s.setWorkspace("live");
    // --lite / --full pick the view for this run only (not saved)
    if (args.includes("--lite") || args.includes("--full")) useStore.setState({ liveCfg: { ...useStore.getState().liveCfg, lite: args.includes("--lite"), ...(args.includes("--full") ? { drive: false } : {}) } });
    await useStore.getState().connect({ demo: true, record: args.includes("--record") });
  });
  api.onLive(
    (smp) => useStore.getState().pushSample(smp),
    (st) => useStore.getState().pushStatus(st),
    (id) => useStore.getState().setIdent(id),
  );
  api.guardClose(() => {
    const s = useStore.getState();
    const parts: string[] = [];
    if (s.hasEdits()) parts.push("unsaved ROM changes");
    if (s.live.recording) parts.push("a recording in progress");
    else if (s.logs.some((l) => l.unsaved)) parts.push("a recording that isn't saved");
    return parts.length ? `You have ${parts.join(" and ")}. Close MS41 Utils anyway?` : null;
  });
}

export default function App() {
  const screen = useStore((s) => s.screen);
  const workspace = useStore((s) => s.workspace);
  const modal = useStore((s) => s.modal);
  const binPath = useStore((s) => s.binPath);
  const bin = useStore((s) => s.bin);
  const fullscreen = useStore((s) => s.fullscreen);
  const fs = fullscreen && screen === "app" && workspace === "live";
  useEffect(() => { if (fullscreen && workspace !== "live") useStore.getState().setFullscreen(false); }, [fullscreen, workspace]);

  useEffect(() => {
    document.documentElement.dataset.theme = useStore.getState().theme;
    if (useStore.getState().uiScale !== 1) applyUiScale(useStore.getState().uiScale);
    if (!api.isTauri()) {
      useStore.setState({ screen: "first" });
      useStore.getState().notify("warn", "Not running inside Tauri", "Start with `npm run tauri dev` — file and serial access need the desktop app.");
      return;
    }
    initOnce();
  }, []);

  // window title: file + unsaved
  const undoLen = useStore((s) => s.undo.length);
  useEffect(() => {
    const dirty = useStore.getState().hasEdits();
    api.setWindowTitle(binPath ? `${api.baseName(binPath)}${dirty ? " • unsaved" : ""} — MS41 Utils` : "MS41 Utils");
  }, [binPath, bin, undoLen]);

  // global shortcuts
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const s = useStore.getState();
      if (!(e.ctrlKey || e.metaKey)) return;
      // UI scale works everywhere, also inside dialogs
      if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") { stepUiScale(1); e.preventDefault(); return; }
      if (e.key === "-" || e.code === "NumpadSubtract") { stepUiScale(-1); e.preventDefault(); return; }
      if (e.key === "0" || e.code === "Numpad0") { s.setUiScale(1); e.preventDefault(); return; }
      if (s.modal) return;
      const key = e.key.toLowerCase();
      const typing = /INPUT|TEXTAREA/.test((document.activeElement as HTMLElement)?.tagName || "");
      if (["1", "2", "3", "4"].includes(key) && s.screen === "app") { s.setWorkspace((["tune", "analyze", "live", "compare"] as const)[+key - 1]); e.preventDefault(); return; }
      if (key === "o") { actions.openBin(); e.preventDefault(); return; }
      if (key === "l") { actions.openLog(); e.preventDefault(); return; }
      if (key === "s" && s.screen === "app") {
        e.preventDefault();
        if (s.workspace === "live" && s.logs.some((l) => l.unsaved && !l.live)) actions.run(() => s.saveLog(s.logs.findIndex((l) => l.unsaved && !l.live)));
        else if (s.bin) s.setModal("save");
        return;
      }
      if (key === "f" && s.screen === "app") {
        if (s.workspace !== "tune") s.setWorkspace("tune");
        setTimeout(() => (document.getElementById("table-search") as HTMLInputElement | null)?.focus(), 0);
        e.preventDefault();
        return;
      }
      if (typing) return;
      if (key === "z" && !e.shiftKey) { s.doUndo(); e.preventDefault(); }
      else if (key === "y" || (key === "z" && e.shiftKey)) { s.doRedo(); e.preventDefault(); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  if (screen === "loading") return <div className="app"><div className="empty" style={{ margin: "auto" }}>Loading…</div></div>;
  return (
    <>
      {screen === "first" && <FirstRun />}
      {screen === "welcome" && <WelcomeBack />}
      {screen === "app" && (
        <div className="app">
          {!fs && <TopBar />}
          {!fs && <Banners />}
          {workspace === "tune" && <TuneView />}
          {workspace === "analyze" && <AnalyzeView />}
          {workspace === "live" && <LiveView />}
          {workspace === "compare" && <CompareView />}
        </div>
      )}
      {modal === "save" && <SaveCopyDialog />}
      {modal === "params" && <ParamPicker />}
      {modal === "ports" && <PortsDialog />}
      {modal === "settings" && <SettingsDialog />}
      {modal === "bincompare" && <BinCompareDialog />}
      {modal === "library" && <LibraryDialog />}
      {modal === "notes" && <NotesDialog />}
      {modal === "paramcheck" && <ParamCheckDialog />}
      <Toasts />
    </>
  );
}
