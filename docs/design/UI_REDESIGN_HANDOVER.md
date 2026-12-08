# MS41 Utils — UI/UX redesign handover

> Historical document: the redesign described here is built. For using the app, see the [manual](../MANUAL.md).

This document turns the design canvas (not included) into build instructions for the existing React/Tauri frontend. It covers the information architecture, the screens, design tokens, component specs, interaction rules and a mapping from today's components to the new ones. Drop-in tokens are in [`tokens.css`](./tokens.css).

Status of the design: high-fidelity mockups with realistic sample data, dark (default) and light themes, Live also in a high-contrast "daylight" theme. No code has been changed yet.

---

## 1. Goals (from the brief)

- A tuner always knows **what they are looking at, what they changed, and whether the car is connected**, without the manual.
- Usable at the desk (1440×900, mouse + keyboard) and in the passenger seat (1366×768, bright sun, few clicks).
- Calm, professional. Color is used **only for state**:

| Color | Meaning |
|---|---|
| Blue | selection, info, the cursor |
| Orange | modified (unsaved edits) |
| Red | knock, error, alarms |
| Green | connected, OK |

- Never color alone: every state also has a shape (triangle, outline, ring, dashed box, icon + word).
- Saving writes a **new BIN copy**. The app never flashes and never changes checksums; the UI says so where it matters.

---

## 2. Information architecture

### One session, three workspaces

The session (definitions → ROM → log) is loaded once and shared. Workspaces are views on it; switching never reloads a file or loses an edit.

| Workspace | Shortcut | Uses | Content |
|---|---|---|---|
| **Tune** | Ctrl+1 | ROM (log optional) | Table browser · heat-map grid · selection inspector |
| **Log & Analyze** | Ctrl+2 | ROM + log | Map with log overlay **side by side** with the chart lanes |
| **Live** | Ctrl+3 | ROM, produces a log | Status, record button, value tiles, live chart + map overlay |

When a recording stops, it becomes the session's current log, so Analyze shows it immediately. Recording continues if the user switches to Tune or Analyze (the Live tab shows a green dot, and the "Logging active" banner stays).

### App shell (top to bottom)

1. **Title bar** (32 px): app mark, "MS41 Utils", file name + "• unsaved", window controls.
2. **Top bar** (52 px), always visible:
   - Workspace switch (segmented, with `^1 ^2 ^3` hints). Live gets a status dot while connected or recording.
   - **Session chips**: ROM chip (`tune_v14.bin` · `✓ SS1v2 — MS41.3` · orange "3 modified"), Log chip (file · duration · samples), ECU chip (status shape + word + detail). Each chip is a button that opens its file/connection menu.
   - **Save copy…** (`Ctrl S`): primary style when there are edits, quiet otherwise. Theme toggle, Settings.
3. **Persistent banner** (30–36 px), only when relevant:
   - Orange: "Unsaved changes in 3 tables (66 cells). Your original … stays untouched until you save a copy." + "Review changes".
   - Blue: "Logging active — 02:41 recorded, kept in memory until you save it."
   - Red: "Connection lost during recording — retrying, data so far is kept."
4. **Workspace body.**
5. **Toasts** top-right (not modal, max 3, repeats merge: "Knock ×3").

The old footer status line goes away. Its messages become toasts (results such as "Saved …", "2 cells clamped to storage range") or banners (persistent states).

---

## 3. Screens (artboards on the canvas)

| Artboard | What it shows |
|---|---|
| Overview | The IA above, as a diagram |
| First run | Checklist ① definitions (ECU def ✓, logger def pending) → ② open BIN (drop zone, locked until ①) → ③ open log / connect (optional). Side cards: Recent files (empty), DEMO ports, "saves a copy, never flashes" |
| Welcome back | "Continue last session" card (ROM, log, workspace + table, unsaved edits kept), recent ROMs, recent logs, a missing file with "Locate…" |
| Tune (dark / light) | Ignition Timing — Main (Part Load), 20×20, a 4×4 selection, 16 modified cells, 2 large-jump cells, hover tooltip, inspector |
| Tune — MAF curve | 256-point curve (kg/h vs V), original dashed, modified range orange, selected points, saturation band ≥ 4.95 V, log hit histogram, table strip below |
| Save copy | Modal over Tune: file name (v14 → v15), list of changed tables with ranges and Revert, large-change warning + acknowledgement checkbox, "doesn't flash" note |
| Log & Analyze | Map with overlay "Knock (min)", plain-language overlay controls, crosshair at the pinned cursor, trace; 7 chart lanes with values at the cursor, overview strip, "other channels at cursor" |
| Interaction notes | Shortcuts and rules (section 6) |
| Live | Connected + recording, knock alarm banner, 8 tiles (Knock in alarm state), last-20 s chart, mini map overlay |
| Live — daylight | Same screen, high-contrast light theme for sunlight |
| Live — error (1366×768) | "No answer from the ECU" + one-line fix, Retry/auto-retry, connection check steps, wideband OK, "Record wideband only", empty chart state |
| Parameter picker | Modal: counter 28/49 with bar, expected sample rate, presets, search, groups with counts, params with description and unit |
| Component sheet | Buttons, inputs, selects, pills, heat-map cell states (dark + light), chart lane, tiles, banners, toasts |

---

## 4. Design tokens

See [`tokens.css`](./tokens.css). Existing variable names (`--bg`, `--panel`, `--panel2`, `--fg`, `--muted`, `--line`, `--accent`, `--accent2`, `--danger`, `--ok`, `--trace`) are kept so current code keeps working; new ones are added.

### Type

- UI: **Inter** (fallback `system-ui, "Segoe UI"`), 13–14 px body, 12 px minimum.
- Numbers: **JetBrains Mono** (fallback `Consolas`), always `font-variant-numeric: tabular-nums`, **12 px minimum in grids**. Live tiles 44 px, Live timer 34 px.
- Bundle the fonts locally (WOFF2 in `src/assets/fonts`); the app runs offline.

### Spacing and shape

- 4 px base. Panels pad 12–16 px. Gaps 6/8/10/12.
- Radius: controls 6–7 px, cards 10–12 px, pills 999 px.
- Control heights: 28 (segmented items), 32–34 (desk), 44 (large desk actions), 60–64 (Live record button).

### Heat-map ramp (replaces `heat()` in `src/draw/util.ts`)

Five stops, chosen so they never look like a state color (no pure blue, orange, red or green):

| | 0 (low) | 1 | 2 | 3 | 4 (high) |
|---|---|---|---|---|---|
| Dark | `#2E2A5A` | `#1F4E6E` | `#256F68` | `#6E7E3A` | `#B89A45` |
| Light | `#D9D2F4` | `#BCD9EC` | `#B7E1D0` | `#DCE5A8` | `#F1CE86` |

Text color per cell is **whichever of `#F3F5F8` / `#0B0E12` has more contrast** against the fill, so numbers stay readable everywhere:

```ts
const RAMP = isDark()
  ? ["#2E2A5A", "#1F4E6E", "#256F68", "#6E7E3A", "#B89A45"]
  : ["#D9D2F4", "#BCD9EC", "#B7E1D0", "#DCE5A8", "#F1CE86"];

export function heat(t: number): string {
  if (!isFinite(t)) return css("--panel2");
  const u = Math.max(0, Math.min(1, t)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(u));
  return mixHex(RAMP[i], RAMP[i + 1], u - i);
}

export function textOn(bg: string): string {
  const L = relLuminance(bg); // WCAG relative luminance
  const white = 1.05 / (L + 0.05);
  const black = (L + 0.05) / (relLuminance("#0B0E12") + 0.05);
  return white >= black ? "#F3F5F8" : "#0B0E12";
}
```

Overlay ramps (Analyze / Live) use their own scales and a legend:

- **Knock (min)**: none `#2A323D` · −0.75° `#5A2A2E` · −1.50° `#8A2E33` · ≤ −2.25° `#C2363D`, white bold text.
- **AFR error (mean)**: diverging, rich = blue side, lean = red side, neutral grey at 0. Legend says "rich" / "lean" in words.
- **Hit count**: single-hue grey → white (log scale, as today).
- **No samples**: diagonal hatching (`repeating-linear-gradient(135deg, panel 0 3px, panel+1 3px 6px)`), no number.

---

## 5. Components

Chrome is standard React; grids and charts stay on canvas (`src/draw/*`).

### Heat-map grid (canvas — `drawTable`)

- Cell 39×29 px at 1440 wide (20 columns fit beside a 264 px browser and a 296 px inspector). Number: 12 px mono, 2 decimals for 0.375° tables (use the definition's decimals elsewhere). Modified cells use weight 600.
- Axis labels: column header row with the axis name ("Load (mg/stroke) →"), row header column ("RPM ↓"). The hovered row and column headers are highlighted (bold + raised background).
- Gridlines: `rgba(0,0,0,.35)` dark / `rgba(255,255,255,.75)` light, 1 px.

| State | Drawing |
|---|---|
| Normal | ramp fill, best-contrast text |
| Hover | 2 px inset outline in `--fg` |
| Selected | one 2 px blue outline around the whole selection + 1 px `--bg` halo, 16 % blue fill over the cells, 8 px handle bottom-right |
| Modified | orange right-angle triangle, 9 px, top-right (as today) + bold number |
| Large jump | orange 5 px ring bottom-left (plus the modified triangle) |
| Log cursor cell | 2 px dashed white (dark) / near-black (light) box + blue crosshair lines + blue dot at the exact sample position |
| No samples (overlay) | hatching, empty |
| Diff view (`D`) | shows Δ instead of the value; unchanged cells dimmed, changed cells orange-tinted fill + triangle |

Replace today's amber `--cursor` with the blue cursor + dashed cell box (amber reads as "modified").

**Hover tooltip** (HTML, positioned next to the cell, flips left near the edge): `6250 rpm × 1600 mg/stroke` · Value · Original + Δ (only if modified) · Raw (hex, decimal, scaling) · Log samples in this cell.

### Selection inspector (React, right, 296 px)

Appears only when cells are selected; Esc clears the selection and hides it.

1. Header: "Selection · 16 cells", axis ranges, Min / Mean / Max.
2. Change values: **Set to** (Enter), **Add**, **Scale %**, **Fine step** −/+ buttons showing the step size and key. Under "Set to": "Will store 4.50 — nearest 0.375° step" (live preview of snapping/clamping).
3. Shape: Interpolate ↔ (H), ↕ (V), 2D (B), Smooth (S). Copy/paste hint (Excel).
4. Warnings card (orange) for large jumps, with "Select them" / "It's intended".
5. Footer: "Revert N modified cells in selection", last undo step + `Ctrl Z`.

For 2D tables the ↕ and 2D actions are hidden (as today). Switch tables keep the radio list, styled as large selectable rows.

### Table browser (React, left, 264 px)

Search (`Ctrl F`), filter segmented **All 312 / Only modified 3**, collapsible categories with counts and an orange square when they contain modified tables, table rows with a type tag (`3D`/`2D`/`SW`) and modified-cell count. Footer: definitions status + "Change".

### Overlay controls (Analyze)

Plain language, three rows:

- **Show log on map**: `Off | Trace | Hit count | Knock (min) | AFR error (mean) | More ▾` (More = any channel × min/mean/max).
- **Axes from**: `Load ← Load (mg/stroke) ✓ auto` · `RPM ← Engine speed ✓ auto` · Change…
- **Only samples where**: filter chip `Throttle (TPS) > 70 % ×` · `+ condition` · ☑ "and inside the zoomed time (38.2–46.0 s)" · right-aligned "**88** of 552 samples".

A legend row under the grid always explains the current colors in words.

### Chart lanes (canvas — `logchart.ts`)

- Lane label column 128 px: channel name, **value at cursor** (16 px mono), unit. Range top-right of the plot (12 px).
- Cursor: 2 px blue line. Pinned: blue flag "pinned 45.36 s". Hover moves the cursor; the map crosshair follows.
- Danger zones as a red band behind the line (MAF ≥ 4.95 V). Knock drawn as red bars below 0.
- AFR target as a dashed line in the AFR lane.
- Overview strip above the lanes (whole log, zoom window highlighted, drag to zoom).

### Live

- **Status block**: big shape + word ("Connected" 28 px), one line with ECU id, port, samples/s, wideband state. Error state: red border, title + **one-line fix**, Retry (R) + Change port, auto-retry countdown, step check "Cable found → Bytes echo → ECU answers → Logging".
- **Record**: 64 px button, ● Start / ■ Stop (`Space`), timer 34 px mono, samples and rate.
- **Value tiles** (8): RPM, Load, Boost, Ignition, Knock, AFR, AFR target, MAF (with a bar and a marker at 4.95 V). Value 44 px mono.
- **Alarm tile**: 3 px red border + red tint + warning icon + word (KNOCK / LEAN / MAF SATURATED) + context line. Alarm banner under the status repeats the event in a sentence with "Mark in log" / "Hide 30 s". No flashing or blinking.
- Bottom: last-N-seconds chart (following; "Pause view P") and a mini map overlay (no numbers at that size; hover for values).

### Parameter picker (modal)

Counter "28 / 49" with bar and the expected sample rate; presets as chips (Tuning preset, Knock hunt, Fueling, Idle & warm-up, Clear all); search; groups with `selected/total` (Engine, Fuel, Ignition / Knock, Sensors, Adaptations, Other); rows with checkbox, name, description, unit. Unpollable params stay visible but disabled with the reason in the row. Footer: Save as preset…, "Applies at the next Start", Cancel, "Use 28 parameters".

### Save copy (modal)

File name prefilled with the next version (`tune_v14.bin` → `tune_v15.bin`; fall back to today's `_mod.bin` if there is no version number), Change folder…, list of changed tables (cells, value range, Revert), large-change warnings with a required acknowledgement checkbox, "MS41 Utils doesn't flash / doesn't change checksums" note, Cancel (Esc) / Save copy (Enter). Overwriting the original stays possible only via "Save as…" with today's extra confirm.

### Buttons, pills, banners, toasts

See the Component sheet artboard. Primary = inverted neutral (`--fg` background), not blue. Status pills: Disconnected (hollow circle), Connecting (open ring), Connected (filled circle), Recording (filled square), Error (triangle).

---

## 6. Interaction rules

### Keyboard

| Key | Action |
|---|---|
| Ctrl 1 / 2 / 3 | Tune · Analyze · Live |
| Ctrl F | Search tables |
| Ctrl O / Ctrl L | Open BIN / open log |
| Ctrl S | Save copy… (Live: save recording) |
| Ctrl Z / Ctrl Y | Undo / redo (as today) |
| Ctrl C / Ctrl V | Copy / paste TSV (as today) |
| Arrows, Shift+arrows | Move / extend selection (as today) |
| Enter | Focus "Set to"; Enter again applies |
| + / − | Fine step; **Shift = coarse step (as today)** |
| H · V · B · S | Interpolate ↔ · ↕ · 2D · Smooth |
| D | Diff view |
| Esc | Clear selection / unpin cursor / close modal |
| Space | Live: start/stop recording |
| P / F | Live: pause view / follow again |
| R | Live: retry connection |

Note: the Interaction notes artboard lists "Shift + / − = ±1 %". Keep today's behavior (Shift = coarse step) instead; ±% lives in the inspector.

### Mouse

- Grid: click, drag, Shift+click to select (as today).
- Chart: hover moves the cursor; click pins (click again or Esc unpins); ←/→ step one sample while pinned; drag across lanes zooms; wheel zooms around the pointer, Shift+wheel pans; double-click resets zoom.

### Safety

- Large-jump check: timing > 3°, fuel > 10 % vs neighbours (configurable). Shown in the grid (ring), the inspector and the save dialog.
- Clamping: keep the current clamp behavior; announce it as a toast and as a preview under "Set to".
- Closing with unsaved ROM edits or an unsaved recording asks first (today: ROM only).
- Alerts never take focus and never block input.

---

## 7. Mapping to the current code

| Today | New |
|---|---|
| `App.tsx` grid `TableList | center | side(tabs Values/Live)` + footer | Shell with title bar, `TopBar`, `Banner`, workspace router (`tune` / `analyze` / `live`), `ToastHost` |
| `Toolbar.tsx` (ECU def / Logger def / Open BIN / Open log(s) buttons) | `TopBar` with session chips; file actions move into chip menus, the first-run checklist and Settings › Definitions |
| `TableList.tsx` | `TableBrowser` (search, All/Only modified, counts, type tags) |
| `TablePanel.tsx` edit bar (always visible) | `MapHeader` (title, chips, Values/Diff, Log on map, Revert table) + `SelectionInspector` (only with a selection) |
| `TablePanel.tsx` overlay labels `X ←`, `Y ←`, `Overlay`, `Filter`, `zoomed range` | `OverlayControls` (Analyze), plain language as in section 5 |
| `TablePanel.tsx` "curve view" checkbox | View segmented `Curve | Table | Diff` for MAF tables |
| `LogPanel.tsx` | Analyze right column: header, overview strip, lanes, "other channels at cursor" (replaces `Readout.tsx`) |
| `LivePanel.tsx` (side tab) | Live workspace: `ConnectionStatus`, `RecordControl`, `ValueTiles`, `AlarmBanner`, chart + mini overlay; port settings, DTR/RTS, ECU id and window length move into a "Change port" popover; parameter list moves into `ParamPicker` modal |
| `status` string in the store | `notify({kind, title, body, action})` for toasts + derived banner state (`hasEdits`, `live.running`, connection errors) |
| `saveBinAs()` | Opens `SaveCopyDialog` first, then the existing file picker/write |
| `restoreSession()` | Also restores workspace, table, cursor and (new) unsaved edits; drives the Welcome back screen |
| `--cursor` (amber) | Blue cursor + dashed cell box |
| `heat()` | New ramp + `textOn()` (section 4) |

New store fields: `workspace`, `diffView`, `toasts`, `jumpWarnings` (computed per table), `ackLargeChanges`, `liveAlarms` (thresholds from settings).

---

## 8. Not in the design yet (from ROADMAP.md 🎨)

These were not drawn and should get a pass before building them:

- **Auto-record trigger + pull detection** (Live record control: an "Auto" mode with trigger condition; Analyze: list of pulls with peak values).
- **Tune notes / history** (could live in the Save copy dialog as an optional note field).
- **Markers while logging** (fits next to "Mark in log" in the alarm banner).
- **Configurable alarm thresholds and sound** (Settings › Alarms).
- **Fault codes / adaptations** (probably a fourth area or a Live sub-view).

## 9. Assumptions to check

- The MAF curve shape, table names, parameter names and the raw scaling in the tooltip are sample data.
- DEMO ports are drawn as "DEMO"; the real names are `DEMO-ECU` / `DEMO-AEM`.
- "Boost" and "AFR target" tiles assume those channels exist in the logger definition (or are calculated).
- Expected sample rate in the parameter picker needs a simple estimate from the poll plan size.
