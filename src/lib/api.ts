// Bridge to the Rust backend (Tauri commands + events).
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open, save, ask } from "@tauri-apps/plugin-dialog";

export const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function readFile(path: string): Promise<Uint8Array> {
  const buf = await invoke<ArrayBuffer>("read_file", { path });
  return new Uint8Array(buf);
}
export const writeFile = (path: string, data: Uint8Array) => invoke<void>("write_file", { path, data: Array.from(data) });
export const writeText = (path: string, text: string) => invoke<void>("write_text", { path, text });

/** append + fsync (crash copy of a recording) */
export const appendText = (path: string, text: string) => invoke<void>("append_text", { path, text });
export const removeFile = (path: string) => invoke<void>("remove_file", { path });
export const launchArgs = () => invoke<string[]>("launch_args").catch(() => [] as string[]);
/** app-data folder for crash copies of recordings, created if needed */
export const recoveryDir = () => invoke<string>("recovery_dir");

export const pathsExist = (paths: string[]) => (paths.length ? invoke<boolean[]>("paths_exist", { paths }) : Promise.resolve([]));

export async function setWindowTitle(title: string) {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setTitle(title);
  } catch {
    document.title = title;
  }
}

export async function setFullscreen(on: boolean) {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setFullscreen(on);
  } catch {
    try { if (on) await document.documentElement.requestFullscreen(); else if (document.fullscreenElement) await document.exitFullscreen(); } catch { /* ignore */ }
  }
}

/** Scale the whole UI (native webview zoom; CSS zoom outside Tauri). */
export async function setZoom(factor: number) {
  try {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    await getCurrentWebview().setZoom(factor);
    document.documentElement.style.removeProperty("zoom");
  } catch {
    document.documentElement.style.setProperty("zoom", String(factor));
  }
}

/** Ask before closing; `shouldBlock` returns a question or null. */
export async function guardClose(shouldBlock: () => string | null) {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const w = getCurrentWindow();
    return await w.onCloseRequested(async (e) => {
      const q = shouldBlock();
      if (!q) return;
      e.preventDefault();
      if (await ask(q, { title: "MS41 Utils", kind: "warning", okLabel: "Close anyway", cancelLabel: "Stay" })) await w.destroy();
    });
  } catch {
    return () => {};
  }
}

export const dirName = (p: string) => p.replace(/[\\/][^\\/]*$/, "");
export const joinPath = (dir: string, name: string) => (dir ? dir.replace(/[\\/]$/, "") + (dir.includes("/") && !dir.includes("\\") ? "/" : "\\") + name : name);

export const decodeText =(b: Uint8Array, enc = "utf-8") => new TextDecoder(enc).decode(b);
/** Log CSVs: RomRaider writes Windows-1252, this app and the Pi logger write UTF-8. Valid UTF-8 wins;
 *  reading UTF-8 as 1252 turns "°" into "Â°", and column names then no longer match views. */
export function decodeLogText(b: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(b);
  } catch {
    return new TextDecoder("windows-1252").decode(b);
  }
}

// Last folder per kind of file, so the BIN dialog doesn't open in the logs folder and so on
// (left alone, Windows reuses one folder for every dialog of the app).
export type FileKind = "bin" | "log" | "def" | "views";
const KIND_BY_EXT: Record<string, FileKind> = { bin: "bin", csv: "log", xml: "def", json: "views" };
const kindOf = (exts: string[]) => KIND_BY_EXT[exts[0]?.toLowerCase()];
export function lastDir(kind: FileKind | undefined): string {
  if (!kind) return "";
  try { return localStorage.getItem(`ms41.dir.${kind}`) || ""; } catch { return ""; }
}
function rememberDir(kind: FileKind | undefined, file: string | null | undefined) {
  if (!kind || !file) return;
  try { localStorage.setItem(`ms41.dir.${kind}`, dirName(file)); } catch { /* ignore */ }
}

/** Open dialog; starts in the last folder used for this file type, else `fallbackDir`. */
export async function pickFiles(title: string, exts: string[], multiple = false, fallbackDir = ""): Promise<string[]> {
  const kind = kindOf(exts);
  const start = lastDir(kind) || fallbackDir;
  const r = await open({ title, multiple, defaultPath: start || undefined, filters: [{ name: exts.join("/"), extensions: exts }] });
  if (!r) return [];
  const out = Array.isArray(r) ? r : [r];
  rememberDir(kind, out[0]);
  return out;
}
/** Save dialog; a bare file name starts in the last folder used for this file type. */
export async function pickSave(title: string, defaultPath: string, exts: string[]): Promise<string | null> {
  const kind = kindOf(exts);
  const dir = lastDir(kind);
  const start = !/[\\/]/.test(defaultPath) && dir ? joinPath(dir, defaultPath) : defaultPath;
  const p = await save({ title, defaultPath: start, filters: [{ name: exts.join("/"), extensions: exts }] });
  rememberDir(kind, p);
  return p;
}
/** Files in a folder (two levels deep) with one of the extensions. */
export const listDir = (path: string, exts: string[]) => invoke<{ name: string; path: string; size: number; modified: number }[]>("list_dir", { path, exts });
export async function pickFolder(title: string, defaultPath?: string): Promise<string | null> {
  const r = await open({ title, directory: true, defaultPath });
  return typeof r === "string" ? r : null;
}
export const readText = async (path: string, enc = "utf-8") => decodeText(await readFile(path), enc);
export const confirmDialog = (msg: string, title = "MS41 Utils") => ask(msg, { title, kind: "warning" });

export interface PortInfo {
  name: string;
  desc: string;
}
export const listPorts = () => invoke<PortInfo[]>("list_ports");

export interface StartConfig {
  ecuPort: string | null;
  entries: { addr: number; kind: number; len: number }[];
  wbPort: string | null;
  wbBaud?: number;
  dtr: boolean;
  rts: boolean;
}
export const startLogging = (cfg: StartConfig) => invoke<void>("start_logging", { cfg });
export const stopLogging = () => invoke<void>("stop_logging");

export interface LiveSample {
  t: number;
  data: number[] | null;
  wb: number | null;
}
export interface LiveStatus {
  level: "info" | "ok" | "warn" | "error";
  msg: string;
}
export async function onLive(
  sample: (s: LiveSample) => void,
  status: (s: LiveStatus) => void,
  ident: (s: string) => void,
): Promise<UnlistenFn> {
  const u1 = await listen<LiveSample>("live-sample", (e) => sample(e.payload));
  const u2 = await listen<LiveStatus>("live-status", (e) => status(e.payload));
  const u3 = await listen<string>("live-ident", (e) => ident(e.payload));
  return () => {
    u1();
    u2();
    u3();
  };
}

export const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

// ---- in-car logger (ms41-logger on the Raspberry Pi) ----
export interface CarLog {
  name: string;
  kind: "drive" | "pull" | "other";
  size: number;
  modified: number;
  /** being recorded right now */
  active: boolean;
  pull?: { drive: string; label: string; knock_events: number; knock_min: number };
}
export const carLogs = (host: string) => invoke<{ dir: string; logs: CarLog[] }>("car_logs", { host });
/** Download into `dir`; files already there with the same size are skipped. Returns local paths. */
export const carDownload = (host: string, names: string[], dir: string) => invoke<string[]>("car_download", { host, names, dir });
