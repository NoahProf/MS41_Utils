import { useEffect, useMemo, useState } from "react";
import * as api from "../lib/api.ts";
import { nextVersionName, type TableChange } from "../lib/changes.ts";
import { catLabel } from "../lib/related.ts";
import { noteMarkdown, notePath, sourceLogs } from "../lib/library.ts";
import { expectedRate, groupOf, GROUPS, PRESETS, presetIds, rateImpact, type Group } from "../lib/params.ts";
import { DEFAULT_ALARMS } from "../lib/alarms.ts";
import { DEFAULT_AUTOREC } from "../lib/autorec.ts";
import { DEFAULT_JUMPS } from "../lib/changes.ts";
import { UI_SCALES, useStore } from "../store.ts";
import { useChanges, useCmpChanges } from "./Shell.tsx";
import { actions, errMsg } from "./hooks.ts";
import { CatIcon, Icon, Modal, Seg, Tri } from "./ui.tsx";
import { fmtDelta } from "./MapGrid.tsx";

// ------------------------------------------------------------------ save copy
/** C:\Users\me\Tunes\E36\ → …\Tunes\E36\ */
function shortDir(d: string) {
  const sep = d.includes("\\") ? "\\" : "/";
  const p = d.split(/[\\/]/).filter(Boolean);
  return (p.length > 2 ? "…" + sep + p.slice(-2).join(sep) : d) + sep;
}

/** "−1.50 … +0.75°" / "+4.0 %" for a table change; `mode` forces absolute or percent (auto: % for fuel-type tables) */
export function changeRange(c: TableChange, mode: "auto" | "abs" | "pct" = "auto") {
  if (c.kind === "switch") return "switch changed";
  const pct = isFinite(c.pctMin) && (mode === "pct" || (mode === "auto" && /fuel|inject|maf|enrich/i.test(c.name + c.category)));
  if (pct) return c.pctMin === c.pctMax ? `${fmtDelta(c.pctMin, 1)} %` : `${fmtDelta(c.pctMin, 1)} … ${fmtDelta(c.pctMax, 1)} %`;
  const u = /°/.test(c.units) ? "°" : ` ${c.units}`;
  return c.dMin === c.dMax ? `${fmtDelta(c.dMin, c.decimals)}${u}` : `${fmtDelta(c.dMin, c.decimals)} … ${fmtDelta(c.dMax, c.decimals)}${u}`;
}

export function SaveCopyDialog() {
  const s = useStore();
  const changes = useChanges();
  const close = () => s.setModal(null);
  const dir = api.dirName(s.binPath);
  const [name, setName] = useState(() => nextVersionName(api.baseName(s.binPath)));
  const [folder, setFolder] = useState(dir);
  const [exists, setExists] = useState(false);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [writeNote, setWriteNote] = useState(true);
  // logs this version is based on: open logs, the ones corrections were applied from ticked
  const openLogs = useMemo(() => [...new Set(s.logs.filter((l) => !l.demo).map((l) => (l.path ? api.baseName(l.path) : l.name)))], [s.logs]);
  const [srcLogs, setSrcLogs] = useState<string[]>(() => { const fromEdits = sourceLogs(s.undo.map((u) => u.label)); return fromEdits.length ? fromEdits : openLogs.slice(-1); });
  const logChoices = [...new Set([...srcLogs, ...openLogs])];
  const path = api.joinPath(folder, name.endsWith(".bin") ? name : name + ".bin");
  const jumps = changes.filter((c) => c.jumps > 0);
  const cells = changes.reduce((a, c) => a + c.cells, 0);
  useEffect(() => {
    let on = true;
    api.pathsExist([path]).then(([e]) => on && setExists(!!e)).catch(() => {});
    return () => { on = false; };
  }, [path]);
  const sameAsOriginal = path.toLowerCase() === s.binPath.toLowerCase();
  const canSave = !busy && name.trim() && !sameAsOriginal && (!jumps.length || ack);
  const save = async () => {
    if (!canSave) return;
    if (exists && !(await api.confirmDialog(`${api.baseName(path)} already exists. Replace it?`))) return;
    setBusy(true);
    try {
      // changelog: this entry, then the history of the BIN it was based on
      const md = writeNote ? noteMarkdown({ file: api.baseName(path), base: api.baseName(s.binPath), when: new Date(), note, changes: changes.map((c) => ({ name: c.name, cells: c.cells, range: changeRange(c) })), logs: srcLogs }) : "";
      let prev = "";
      if (writeNote) { const [ex] = await api.pathsExist([notePath(s.binPath)]); if (ex) prev = await api.readText(notePath(s.binPath)).catch(() => ""); }
      await s.writeBin(path);
      if (writeNote) await api.writeText(notePath(path), md + (prev ? "\n---\n\n" + prev : ""));
      close();
    } catch (e) { s.notify("error", "Save failed", errMsg(e)); } finally { setBusy(false); }
  };
  const range = changeRange;
  return (
    <Modal onClose={close} labelledBy="saveTitle">
      <div className="mhd">
        <div style={{ flex: 1 }}>
          <h2 id="saveTitle">Save a copy of your ROM</h2>
          <p>This writes a <strong style={{ color: "var(--fg)" }}>new file</strong>. Your original <span className="mono">{api.baseName(s.binPath)}</span> is not changed.</p>
        </div>
      </div>
      <div className="mbd" onKeyDown={(e) => { if (e.key === "Enter" && !/BUTTON|TEXTAREA/.test((e.target as HTMLElement).tagName)) save(); }}>
        <label className="field">
          <span>Save as</span>
          <div style={{ display: "flex", gap: 8 }}>
            <div className="unitbox" style={{ flex: 1, height: 38, border: "1.5px solid var(--accent)", paddingLeft: 10 }}>
              <span className="mono muted" style={{ whiteSpace: "nowrap" }} title={folder}>{shortDir(folder)}</span>
              <input autoFocus value={name} onChange={(e) => setName(e.target.value)} style={{ textAlign: "left", fontWeight: 600 }} aria-label="File name" />
            </div>
            <button className="btn" onClick={async () => { const p = await api.pickSave("Choose folder and name", path, ["bin"]); if (p) { setFolder(api.dirName(p)); setName(api.baseName(p)); } }}>Change folder…</button>
          </div>
          <span className="hint">
            {sameAsOriginal ? <span style={{ color: "var(--danger-text)" }}>That's your original file — pick another name (or use “Save as…” in the ROM menu to overwrite on purpose).</span>
              : exists ? <span style={{ color: "var(--accent2)" }}>A file with this name exists and would be replaced.</span>
              : name === nextVersionName(api.baseName(s.binPath)) && /_mod\.bin$/.test(name) === false ? `Name suggested from the original. A file with this name doesn't exist yet.` : "A file with this name doesn't exist yet."}
          </span>
        </label>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <h3 style={{ fontSize: 13, fontWeight: 600 }}>What changed · {changes.length} table{changes.length === 1 ? "" : "s"}, {cells} cells</h3>
          {changes.length > 0 && <button className="link" onClick={() => { s.setDiffView(true); s.setWorkspace("tune"); close(); }}>Open Diff view</button>}
        </div>
        {changes.length === 0 ? <div className="hint">No changes — the copy will be identical to the original.</div> : (
          <ul style={{ listStyle: "none", margin: 0, padding: 0, border: "1px solid var(--line)", borderRadius: 10, overflow: "hidden" }}>
            {changes.map((c, i) => (
              <li key={c.name} style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8, borderTop: i ? "1px solid var(--line)" : 0, background: c.jumps ? "var(--panel2)" : undefined }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Tri color="var(--accent2)" />
                  <button className="link" style={{ color: "var(--fg)", fontSize: 14, fontWeight: 600, flex: 1, textAlign: "left" }} onClick={() => { s.selectTable(c.name); s.setWorkspace("tune"); close(); }}>{c.category} › {c.name}</button>
                  <span className="muted" style={{ fontSize: 12.5 }}>{c.cells} {c.kind === "switch" ? "" : "cells"}</span>
                  <span className="mono" style={{ fontSize: 12.5, width: 150, textAlign: "right" }}>{range(c)}</span>
                  <button className="btn sm" onClick={() => s.revertTable(c.name)}>Revert</button>
                </div>
                {c.jumps > 0 && (
                  <div className="warncard" style={{ marginLeft: 19, flexDirection: "row", alignItems: "center" }}>
                    {Icon.warn()}
                    <span style={{ flex: 1 }}>Large change: {c.jumps} cell{c.jumps > 1 ? "s" : ""}{c.jumpRows.length ? ` at ${c.jumpRows.slice(0, 3).join(", ")} rpm` : ""} now sit more than {/°/.test(c.units) ? `${s.settings.jumps.timingDeg}°` : `${s.settings.jumps.fuelPct} %`} away from their neighbours.</span>
                    <button className="link" onClick={() => { s.selectTable(c.name); s.setWorkspace("tune"); close(); }}>Show cells</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <label className="field">
          <span>What did you change, and why? <span className="muted" style={{ fontWeight: 400 }}>(changelog)</span></span>
          <textarea className="input notearea" style={{ minHeight: 70 }} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. −4 % fuel 4000–6000 rpm high load (was 10.5 AFR), timing −0.75° at 5800 where it knocked" />
          <label className="check" style={{ color: "var(--muted)" }}><input type="checkbox" checked={writeNote} onChange={(e) => setWriteNote(e.target.checked)} />Write <span className="mono">{api.baseName(notePath(path))}</span> next to the BIN (with the list of changed tables and the earlier history)</label>
        </label>
        {writeNote && logChoices.length > 0 && (
          <div className="field">
            <span>Based on logs <span className="muted" style={{ fontWeight: 400 }}>(written into the changelog)</span></span>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 14px" }}>
              {logChoices.map((l) => (
                <label key={l} className="check" style={{ fontSize: 12.5 }}>
                  <input type="checkbox" checked={srcLogs.includes(l)} onChange={(e) => setSrcLogs(e.target.checked ? [...srcLogs, l] : srcLogs.filter((x) => x !== l))} /><span className="mono">{l}</span>
                </label>
              ))}
            </div>
          </div>
        )}
        {jumps.length > 0 && <label className="check"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />I've looked at the large change{jumps.length > 1 ? "s" : ""}</label>}
      </div>
      <div className="mft">
        <span style={{ flex: 1, fontSize: 12.5, color: "var(--muted)", lineHeight: 1.4 }}>MS41 Utils doesn't flash and doesn't change checksums. Use your flashing tool with <span className="mono">{name}</span>.</span>
        <button className="btn" onClick={close}>Cancel <span className="kbd">Esc</span></button>
        <button className="btn primary" disabled={!canSave} onClick={save}>{busy ? "Saving…" : "Save copy"} <span className="kbd" style={{ color: "inherit", opacity: 0.7 }}>Enter</span></button>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ BIN compare
export function BinCompareDialog() {
  const s = useStore();
  const diffs = useCmpChanges();
  const close = () => s.setModal(null);
  const [q, setQ] = useState("");
  const cmpName = s.cmp ? api.baseName(s.cmp.path) : "";
  const cur = api.baseName(s.binPath);
  const list = diffs.filter((c) => !q || (c.name + " " + c.category).toLowerCase().includes(q.toLowerCase()));
  const cells = diffs.reduce((a, c) => a + c.cells, 0);
  const pick = () => actions.run(async () => { const [p] = await api.pickFiles("Compare with BIN", ["bin"], false, s.libDirs.bins); if (p) await s.openCompareBin(p); });
  const open = (name: string) => { s.selectTable(name); s.setCmpView(true); s.setWorkspace("tune"); close(); };
  const mode = s.diffPct ? "pct" : "abs";
  return (
    <Modal onClose={close} labelledBy="cmpTitle" width={820}>
      <div className="mhd">
        <div style={{ flex: 1 }}>
          <h2 id="cmpTitle">BIN compare</h2>
          <p>{s.cmp
            ? <>Every table that differs between <span className="mono" style={{ color: "var(--fg)" }}>{cur}</span> (open, with your edits) and <span className="mono" style={{ color: "var(--fg)" }}>{cmpName}</span>. Δ = {cur} − {cmpName}.</>
            : <>Pick a second BIN (an older version of your tune, or the stock file) to see which tables changed and by how much.</>}</p>
        </div>
      </div>
      <div className="mbd">
        {!s.cmp ? (
          <div className="drop"><span>No compare BIN yet.</span><button className="btn primary" onClick={pick}>Choose BIN…</button></div>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <h3 style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>{diffs.length ? `${diffs.length} table${diffs.length === 1 ? "" : "s"} differ · ${cells} cells` : "The files have identical tables."}</h3>
              {!s.cmp.romMatch && <span className="pill mod">{cmpName} doesn't match ROM id {s.romId}</span>}
              {diffs.length > 0 && <Seg label="Difference as" value={mode} onChange={(v) => s.setDiffPct(v === "pct")} options={[{ v: "abs", label: "Δ abs" }, { v: "pct", label: "Δ %" }]} />}
              {diffs.length > 6 && <label className="search" style={{ width: 220 }}><Icon.search /><input placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter tables" /></label>}
            </div>
            {list.length > 0 && (
              <ul className="cmplist">
                {list.map((c) => (
                  <li key={c.name}>
                    <CatIcon category={c.category} />
                    <button className="link" onClick={() => open(c.name)} title="Open in Tune with the difference shown">
                      <span className="muted">{catLabel(c.category)} ›</span> {c.name}
                    </button>
                    <span className="muted">{c.cells}{c.kind === "switch" ? "" : " cells"}</span>
                    <span className="mono rng">{changeRange(c, mode)}</span>
                    <button className="btn sm" title={`Copy this table from ${cmpName} into your BIN (undo with Ctrl Z)`} onClick={() => s.takeFromCompare(c.name)}>Take from {cmpName.replace(/\.bin$/i, "").slice(0, 14)}</button>
                  </li>
                ))}
              </ul>
            )}
            <div className="hint">“Take from …” copies that table into your BIN, so you can undo one change while keeping the rest. Nothing is saved until you use Save copy.</div>
          </>
        )}
      </div>
      <div className="mft">
        {s.cmp && <button className="btn" onClick={pick}>Compare with another…</button>}
        {s.cmp && <button className="btn" onClick={() => { s.setCmpWs({ a: { ...s.cmpWs.a, bin: s.cmp!.path }, b: { ...s.cmpWs.b, bin: s.binPath }, tab: "overview" }); s.setWorkspace("compare"); close(); }} title="Side by side with logs, overview of all changes">Open in Compare section</button>}
        {s.cmp && <button className="btn quiet" onClick={() => { s.closeCompare(); close(); }}>Stop comparing</button>}
        <span className="spacer" />
        <button className="btn primary" onClick={close}>Close <span className="kbd" style={{ color: "inherit", opacity: 0.7 }}>Esc</span></button>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ parameter picker
export function ParamPicker() {
  const s = useStore();
  const close = () => s.setModal(null);
  const all = useMemo(() => (s.ldef ? s.ldef.byEcu.get(s.liveCfg.ecuId) || [] : []), [s.ldef, s.liveCfg.ecuId]);
  const [selIds, setSelIds] = useState<Set<string>>(() => new Set(s.liveCfg.params));
  const [q, setQ] = useState("");
  const [group, setGroup] = useState<Group | "All">("All");
  const [custom, setCustom] = useState<{ name: string; ids: string[] }[]>(() => { try { return JSON.parse(localStorage.getItem("ms41u.customPresets") || "[]"); } catch { return []; } });
  const [presetName, setPresetName] = useState<string | null>(null);
  const chosen = all.filter((p) => selIds.has(p.id) && p.pollable);
  const rate = expectedRate(chosen);
  const groups = GROUPS.map((g) => ({ g, total: all.filter((p) => groupOf(p) === g).length, sel: chosen.filter((p) => groupOf(p) === g).length })).filter((x) => x.total);
  const shown = all.filter((p) => (group === "All" || groupOf(p) === group) && (!q || `${p.name} ${p.desc} ${p.id}`.toLowerCase().includes(q.toLowerCase())));
  const toggle = (id: string) => {
    const n = new Set(selIds);
    if (n.has(id)) n.delete(id);
    else if (chosen.length >= 49) return s.notify("warn", "At most 49 parameters", "DS2 allows 49 per request. Remove one first.");
    else n.add(id);
    setSelIds(n);
  };
  const isPreset = (ids: string[]) => ids.length === chosen.length && ids.every((i) => selIds.has(i));
  if (!s.ldef)
    return (
      <Modal onClose={close} labelledBy="ppTitle" width={560}>
        <div className="mhd"><h2 id="ppTitle">Logging parameters</h2></div>
        <div className="mbd"><p className="muted">Load the logger definition first.</p><button className="btn primary" onClick={() => { close(); actions.pickLoggerDef(); }}>Choose logger XML…</button></div>
      </Modal>
    );
  return (
    <Modal onClose={close} labelledBy="ppTitle" width={1000}>
      <div className="pp" style={{ display: "flex", flexDirection: "column", height: "min(740px, calc(100vh - 100px))" }}>
        <div className="mhd">
          <div style={{ flex: 1 }}>
            <h2 id="ppTitle">Logging parameters</h2>
            <p>Fewer parameters give more samples per second. With {chosen.length}: about <strong className="mono" style={{ color: "var(--fg)" }}>{rate.toFixed(1)}</strong> /s.</p>
          </div>
          <div style={{ width: 200, display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-end" }}>
            <span className="mono" style={{ fontSize: 22, fontWeight: 700 }}>{chosen.length} <span className="muted" style={{ fontWeight: 500 }}>/ 49</span></span>
            <div className="meter" style={{ width: 200 }}><i style={{ width: `${(chosen.length / 49) * 100}%` }} /></div>
          </div>
          <button className="btn icon" aria-label="Close" onClick={close}>×</button>
        </div>
        <div style={{ padding: "12px 24px", display: "flex", alignItems: "center", gap: 8, borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
          <span className="muted" style={{ fontSize: 13, marginRight: 4 }}>Presets</span>
          {[...PRESETS.map((p) => ({ name: p.name, ids: presetIds(all, p.names) })), ...custom].map((p) => (
            <button key={p.name} className={"btn sm" + (isPreset(p.ids) ? " primary" : "")} style={{ borderRadius: 999 }} onClick={() => setSelIds(new Set(p.ids))}>{isPreset(p.ids) ? "✓ " : ""}{p.name}</button>
          ))}
          <button className="btn sm quiet" onClick={() => setSelIds(new Set())}>Clear all</button>
          <span className="spacer" />
          <label className="search" style={{ width: 260 }}><Icon.search /><input placeholder={`Search ${all.length} parameters`} aria-label="Search parameters" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        </div>
        <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
          <nav className="groups" aria-label="Groups">
            <button className={group === "All" ? "on" : ""} onClick={() => setGroup("All")}>All<span className="c">{chosen.length}/{all.length}</span></button>
            {groups.map((g) => <button key={g.g} className={group === g.g ? "on" : ""} onClick={() => setGroup(g.g)}>{g.g}<span className="c" style={{ color: g.sel ? "var(--fg)" : undefined }}>{g.sel}/{g.total}</span></button>)}
          </nav>
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
            <div style={{ height: 40, flex: "none", display: "flex", alignItems: "center", gap: 10, padding: "0 18px", borderBottom: "1px solid var(--line)", fontSize: 13 }}>
              <strong>{group}</strong><span className="muted">{shown.filter((p) => selIds.has(p.id)).length} of {shown.length} selected</span>
              <span className="spacer" />
              <button className="link" onClick={() => { const n = new Set(selIds); for (const p of shown) if (p.pollable && n.size < 49) n.add(p.id); setSelIds(n); }}>Select all shown</button>
            </div>
            <ul className="plist" style={{ listStyle: "none", margin: 0 }}>
              {shown.map((p) => (
                <li key={p.id}>
                  <label className={"prow" + (selIds.has(p.id) ? " on" : "") + (p.pollable ? "" : " dis")} title={`${p.id} · 0x${p.address.toString(16).toUpperCase()}${p.bit != null ? " bit " + p.bit : ""}`}>
                    <input type="checkbox" checked={selIds.has(p.id)} disabled={!p.pollable} onChange={() => toggle(p.id)} style={{ width: 17, height: 17, accentColor: "var(--accent)", flex: "none" }} />
                    <span style={{ flex: 1, display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
                      <span className="pn">{p.name}</span>
                      <span className="pd">{p.pollable ? p.desc : `Not available in this logger (group ${p.group}) · ${p.desc}`}</span>
                    </span>
                    <span className="pu">{p.conv.units}</span>
                    {p.pollable && (() => {
                      const im = rateImpact(chosen, p);
                      if (!im) return <span className="pr" />;
                      const sel = selIds.has(p.id);
                      const free = im.bytes === 0;
                      const tip = free
                        ? "Shares an address that is already polled: no extra bytes"
                        : `${sel ? "Removing" : "Adding"} this ${sel ? "saves" : "costs"} ${Math.abs(im.bytes)} byte${Math.abs(im.bytes) === 1 ? "" : "s"} per sample: ${im.rate >= 0 ? "+" : "−"}${Math.abs(im.rate).toFixed(2)} samples/s`;
                      return (
                        <span className={"pr" + (free ? " free" : sel ? " gain" : "")} title={tip}>
                          {free ? "free" : `${im.rate >= 0 ? "+" : "−"}${Math.abs(im.rate).toFixed(1)}/s`}
                        </span>
                      );
                    })()}
                  </label>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <div className="mft">
          {presetName == null ? (
            <button className="btn" onClick={() => setPresetName("")}>Save as preset…</button>
          ) : (
            <form style={{ display: "flex", gap: 6 }} onSubmit={(e) => {
              e.preventDefault();
              const name = presetName.trim();
              if (!name) return;
              const list = [...custom.filter((c) => c.name !== name), { name, ids: chosen.map((p) => p.id) }];
              try { localStorage.setItem("ms41u.customPresets", JSON.stringify(list)); } catch { /* ignore */ }
              setCustom(list);
              setPresetName(null);
              s.notify("ok", `Preset “${name}” saved`);
            }}>
              <input className="input" autoFocus placeholder="Preset name" value={presetName} onChange={(e) => setPresetName(e.target.value)} style={{ width: 160 }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setPresetName(null); } }} />
              <button className="btn" type="submit">Save</button>
            </form>
          )}
          <span style={{ flex: 1, fontSize: 13 }} className="muted">{s.live.running ? "Logging restarts with the new parameters." : "Applies at the next Connect."}</span>
          <button className="btn" onClick={() => s.setModal("paramcheck")} title="Poll every ECU parameter and see which ones deliver values">Check values…</button>
          <button className="btn" onClick={close}>Cancel</button>
          <button className="btn primary" onClick={() => { close(); s.applyLiveParams(chosen.map((p) => p.id)); }}>Use {chosen.length} parameters</button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ ports
export function PortsDialog() {
  const s = useStore();
  const close = () => s.setModal(null);
  const [ports, setPorts] = useState<api.PortInfo[]>([]);
  const [cfg, setCfg] = useState(s.liveCfg);
  const refresh = () => api.listPorts().then(setPorts).catch((e) => s.notify("error", "Can't list ports", errMsg(e)));
  useEffect(() => { refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const opt = (p: api.PortInfo) => <option key={p.name} value={p.name}>{p.name}{p.desc ? ` · ${p.desc}` : ""}</option>;
  const apply = async (reconnect: boolean) => {
    s.setLiveCfg(cfg);
    close();
    if (reconnect) { if (s.live.running) await s.disconnect(); await s.connect(); }
  };
  return (
    <Modal onClose={close} labelledBy="portTitle" width={600}>
      <div className="mhd"><div style={{ flex: 1 }}><h2 id="portTitle">Connection</h2><p>K-line cable for the ECU (DS2, 9600 8E1) and the AEM wideband (9600 8N1). Either one is optional.</p></div></div>
      <div className="mbd">
        <label className="field"><span>ECU port (K+DCAN cable)</span>
          <select className="input" value={cfg.ecuPort} onChange={(e) => setCfg({ ...cfg, ecuPort: e.target.value })}>
            <option value="">— none (wideband only) —</option>{ports.filter((p) => p.name !== "DEMO-AEM").map(opt)}
          </select>
        </label>
        <label className="field"><span>Wideband port (AEM)</span>
          <select className="input" value={cfg.wbPort} onChange={(e) => setCfg({ ...cfg, wbPort: e.target.value })}>
            <option value="">— none —</option>{ports.filter((p) => p.name !== "DEMO-ECU").map(opt)}
          </select>
        </label>
        <div style={{ display: "flex", gap: 16, alignItems: "flex-end", flexWrap: "wrap" }}>
          <button className="btn sm" onClick={refresh}>↻ Refresh ports</button>
          {s.ldef && (
            <label className="field" style={{ flex: 1 }}><span>ECU id (logger definition)</span>
              <select className="input" value={cfg.ecuId} onChange={(e) => setCfg({ ...cfg, ecuId: e.target.value })}>{s.ldef.ecuIds.map((id) => <option key={id}>{id}</option>)}</select>
            </label>
          )}
          <label className="field" style={{ width: 120 }}><span>Chart window</span>
            <div className="unitbox"><input type="number" min={5} max={600} value={cfg.windowS} onChange={(e) => setCfg({ ...cfg, windowS: +e.target.value || 20 })} /><span>s</span></div>
          </label>
        </div>
        <div style={{ display: "flex", gap: 18 }}>
          <label className="check" title="Some K+DCAN cables switch mode via DTR/RTS"><input type="checkbox" checked={cfg.dtr} onChange={(e) => setCfg({ ...cfg, dtr: e.target.checked })} />DTR</label>
          <label className="check"><input type="checkbox" checked={cfg.rts} onChange={(e) => setCfg({ ...cfg, rts: e.target.checked })} />RTS</label>
        </div>
        <div className="card" style={{ background: "var(--sunken)" }}>
          <h2>Tips</h2>
          <p>Set the FTDI <b>Latency Timer to 1 ms</b> (Device Manager › port › Advanced) for more samples per second. E36 with an OBD socket: pins 7 and 8 usually need to be bridged. Close RomRaider/INPA — only one program can use the cable.</p>
        </div>
      </div>
      <div className="mft">
        <span className="spacer" />
        <button className="btn" onClick={close}>Cancel</button>
        <button className="btn" onClick={() => apply(false)}>Save</button>
        <button className="btn primary" onClick={() => apply(true)} disabled={!cfg.ecuPort && !cfg.wbPort}>{s.live.running ? "Save & reconnect" : "Save & connect"}</button>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ settings
export function SettingsDialog() {
  const s = useStore();
  const close = () => s.setModal(null);
  const [a, setA] = useState(s.settings.alarms);
  const [j, setJ] = useState(s.settings.jumps);
  const [skip, setSkip] = useState(s.settings.skipWelcome);
  const [ar, setAr] = useState(s.settings.autoRec);
  const numIn = (v: number, set: (n: number) => void, unit: string, step = 0.1) => (
    <div className="unitbox"><input type="number" step={step} value={v} onChange={(e) => set(parseFloat(e.target.value))} /><span>{unit}</span></div>
  );
  return (
    <Modal onClose={close} labelledBy="setTitle" width={640}>
      <div className="mhd"><h2 id="setTitle" style={{ flex: 1 }}>Settings</h2><button className="btn icon" aria-label="Close" onClick={close}>×</button></div>
      <div className="mbd">
        <div className="settings-grid">
          <h3>Display</h3>
          <div className="field" style={{ gridColumn: "1 / -1" }}>
            <span>Interface size · {Math.round(s.uiScale * 100)} %</span>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <div className="seg" role="group" aria-label="Interface size">
                {UI_SCALES.map((f) => <button key={f} className={Math.abs(s.uiScale - f) < 1e-6 ? "on" : ""} onClick={() => s.setUiScale(f)}>{Math.round(f * 100)} %</button>)}
              </div>
              <input type="range" min={50} max={200} step={5} value={Math.round(s.uiScale * 100)} onChange={(e) => s.setUiScale(+e.target.value / 100)} style={{ flex: 1, minWidth: 120, accentColor: "var(--accent)" }} aria-label="Interface size in percent" />
            </div>
            <span>Applies immediately and is remembered. Shortcuts: Ctrl + / Ctrl − / Ctrl 0 (reset).</span>
          </div>
          <h3>Definitions</h3>
          <div className="field"><span>ECU definition</span><span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis" }} title={s.defPath}>{s.defPath ? api.baseName(s.defPath) : "not loaded"}</span><button className="btn sm" onClick={actions.pickEcuDef}>Choose…</button></div>
          <div className="field"><span>Logger definition</span><span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis" }} title={s.ldefPath}>{s.ldefPath ? api.baseName(s.ldefPath) : "not loaded"}</span><button className="btn sm" onClick={actions.pickLoggerDef}>Choose…</button></div>
          <h3>Live alarms</h3>
          <label className="field"><span>Knock: alarm when retard exceeds</span>{numIn(a.knockDeg, (n) => setA({ ...a, knockDeg: n }), "° (0 = any)", 0.25)}</label>
          <label className="field"><span>MAF saturated at</span>{numIn(a.mafVolts, (n) => setA({ ...a, mafVolts: n }), "V", 0.01)}</label>
          <label className="field"><span>Lean: AFR above target by</span>{numIn(a.leanAfrOver, (n) => setA({ ...a, leanAfrOver: n }), "AFR")}</label>
          <label className="field"><span>… only above load</span>{numIn(a.leanMinLoad, (n) => setA({ ...a, leanMinLoad: n }), "mg/stroke", 10)}</label>
          <label className="field"><span>Coolant too hot above</span>{numIn(a.ectMax, (n) => setA({ ...a, ectMax: n }), "°C", 1)}</label>
          <label className="check" style={{ alignSelf: "end" }}><input type="checkbox" checked={a.sound} onChange={(e) => setA({ ...a, sound: e.target.checked })} />Beep on new alarms</label>
          <h3>Auto-record</h3>
          <label className="check" style={{ gridColumn: "1 / -1" }}><input type="checkbox" checked={ar.on} onChange={(e) => setAr({ ...ar, on: e.target.checked })} />Start recording by itself when the throttle goes above the threshold (Live)</label>
          <label className="field"><span>Start when TPS ≥</span>{numIn(ar.above, (n) => setAr({ ...ar, above: n }), "%", 1)}</label>
          <label className="field"><span>Keep the time before it</span>{numIn(ar.preSec, (n) => setAr({ ...ar, preSec: Math.max(0, n) }), "s", 0.5)}</label>
          <label className="field"><span>Stop after TPS stayed below for</span>{numIn(ar.postSec, (n) => setAr({ ...ar, postSec: Math.max(0.2, n) }), "s", 0.5)}</label>
          <label className="check" style={{ alignSelf: "end" }}><input type="checkbox" checked={ar.autoSave} onChange={(e) => setAr({ ...ar, autoSave: e.target.checked })} />Save each pull into the log folder</label>
          <span className="muted" style={{ gridColumn: "1 / -1", fontSize: 12.5 }}>Full throttle reads below 100 % on many cars (e.g. 75.7 %): set the threshold a bit under your WOT value. Recordings you start by hand are never stopped automatically.{s.libDirs.logs ? "" : " No log folder is set yet (Library), so pulls are kept open unsaved."}</span>
          <h3>Large-change check (Tune / Save)</h3>
          <label className="field"><span>Timing tables: jump vs neighbours above</span>{numIn(j.timingDeg, (n) => setJ({ ...j, timingDeg: n }), "°", 0.25)}</label>
          <label className="field"><span>Fuel tables: jump vs neighbours above</span>{numIn(j.fuelPct, (n) => setJ({ ...j, fuelPct: n }), "%", 1)}</label>
          <h3>Start</h3>
          <label className="check" style={{ gridColumn: "1 / -1" }}><input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />Skip the Welcome back screen and continue the last session</label>
        </div>
      </div>
      <div className="mft">
        <button className="btn quiet" onClick={() => { setA(DEFAULT_ALARMS); setJ(DEFAULT_JUMPS); setAr(DEFAULT_AUTOREC); }}>Reset to defaults</button>
        <span className="spacer" />
        <button className="btn" onClick={close}>Cancel</button>
        <button className="btn primary" onClick={() => { s.setSettings({ alarms: a, jumps: j, skipWelcome: skip, autoRec: ar }); close(); }}>Save</button>
      </div>
    </Modal>
  );
}

