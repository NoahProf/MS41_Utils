# Roadmap

Status: ✅ done · ⏳ / [ ] planned

## Priority: top 5

| # | Feature | Status | Why |
|---|---|---|---|
| 1 | Auto-record on full throttle + pull detection | ✅ | Saves the most time on every test drive |
| 2 | Live dashboard with alarms | ✅ | Safety while driving |
| 3 | MAF/fuel correction from logs | ✅ | Corrects a MAF table that reads too high or too low |
| 4 | BIN compare + tune notes | ✅ | Tracks which change did what |
| 5 | Read/clear fault codes (DS2) | ⏳ | Needed often, no INPA required |

## Logging

- ✅ **Auto-record (trigger):** *Auto-record on throttle* in Live (thresholds in Settings): starts at TPS ≥ x %, keeps the last seconds from the live buffer, stops after x s below; saves each pull into the log folder. Recordings started by hand are never stopped automatically.
- ✅ **Pull detection:** *⚑ Pulls* panel in Analyze: full-throttle pulls with RPM range and peaks (worst knock, min/max AFR, max load, max V_MAF); click to zoom, ⏮/⏭ on the timeline, send a pull to Compare.
- ✅ **Live dashboard:** large tiles (RPM, Load, Boost, IGN, Knock, AFR + target, V_MAF, ECT, IAT) in Drive and Lite view.
  - Alarms with color and sound: knock < 0, AFR > target + x under boost, V_MAF ≥ 4.95 V, ECT > limit, wideband lost.
  - Thresholds are configurable.
- [ ] **Markers:** a hotkey while logging sets a marker with a timestamp and optional text.
- ✅ **Calculated channels:** your own formulas (*ƒx Calculated fields* in Analyze), plus the built-in AFR error % and injector duty %.
- ✅ **Compare logs:** *Compare* view: two pulls or logs on top of each other, aligned by RPM (mean per 100 rpm) or time, with mean B − A per channel.
- ✅ **X-Y scatter:** any channel against any other, with a color channel (*Scatter plot* view).
- ✅ Log chart with cursor, pin, zoom; readout; RomRaider-compatible CSV.

## Tuning

- ✅ **BIN compare:** *ROM chip › Compare with another BIN…*: list of all tables that differ with Δ range, *≠ Compare* diff view in the grid, *Take from …* per table.
- ✅ **Tune history / notes:** every saved BIN gets a `.md` changelog with the changed tables, the logs it is based on and the earlier history; the library lists BINs with their note.
- [ ] **Row/column as a line chart:** below or next to the grid, showing bumps and jumps.
- ✅ **3D surface view:** *3D* in Tune's view switch: surface above the grid, drag to rotate, edits and the log cursor shown live.
- ✅ **Favorites:** ☆ favorites at the top of the table list; category icons in the table list. (The *Related* bar under the table name was removed: not useful in practice.)
- [ ] **Safety checks:** warnings for implausible values (timing above X° at high load, big jumps between neighboring cells, values at the storage limit).
- [ ] **Visible undo history:** jump to any step.
- ✅ **BIN compare in %:** *Δ abs | Δ %* switch in Tune (Diff and ≠ Compare) and in the BIN compare list; remembered.
- ✅ **Compare section (Ctrl 4):** A / B = BIN + log each (logs of that BIN picked automatically); *Overview* of all changed tables with Δ heat maps (blue less, orange more); *Maps* A | B | Δ with map values, AFR error, knock or samples from each log, linked selection and an area panel (samples, AFR error, knock steps per 10 s, worst knock, cylinder jumps); *Pulls* overlay.
- ✅ **Copy cells with position:** Ctrl C in an Analyze map or in Tune, Ctrl V in Tune puts the cells back into the same position.
- [ ] **Version chain:** V47 → V48 → V49 → V50 with the history of a single cell (which version changed it).
- ✅ **Diff colours:** Diff / ≠ Compare / Compare Δ cells are coloured by sign and size (blue less, orange more).
- [ ] **Export a comparison** as Markdown (notes, forum).
- ✅ **Close BIN:** *ROM chip › Close BIN* (asks when there are unsaved edits) and *Close compare BIN*.
- ✅ Editor: set/add/±%/interpolate/smooth, copy-paste, undo/redo, modified markers, revert, save BIN as copy.

## Analysis / correction suggestions

- ✅ **MAF correction from logs:** *MAF* tab: AFR error per MAF voltage (closed loop against 14.7 incl. STFT, open loop against the target, with WB lag) → suggested curve, smoothing, min samples per point, kept rising, Apply. The old histogram is a template (*AFR error by MAF V*).
- ✅ **Fuel map correction:** *Fuel correction* view (measured vs target per cell → suggested map, Apply).
- ✅ **Knock → timing suggestion:** *Timing correction* view (not per cylinder yet).
- ✅ Log-to-map stats (hits, min/mean/max per cell), MAF curve view with a saturation warning.
- ✅ Analyze views (chart, scatter, histogram table), calculated fields, data filters.
- ✅ Timeline on every Analyze view: wheel scrolls through the log, peak values in the window are clickable.
- ✅ 1-axis tables (e.g. dead time vs battery) in *Map + log* drawn as a curve with samples per point.

## Analyze cleanup: ideas from other tuning tools

**Problem:** Analyze has 9 tabs, several overlap, and it's unclear what some are for. So far only RomRaider and MegaLogViewer were used as references.

**The common core of every serious tool** is one loop: *log → filter → stats per table cell → correction → apply*.
- HP Tuners (VCM Scanner): histograms on the exact axes of a table, "paste special → multiply %" into the tune.
- TunerStudio VE Analyze, Link PCLink, Haltech NSP: auto-tune, the same loop automated (live or from a log), with filters and WB lag.
- MAFScaling (open source, Subaru/Mitsubishi): the same loop for MAF-based ECUs (closed and open loop). *AFR error by MAF V* is only the MAF-ECU version of this, not a general tool.

**Worth taking from other tools:**

| Feature | Seen in | Why | Status |
|---|---|---|---|
| Overlay two logs (before/after), aligned by time or RPM | MoTeC i2, Datazap | Answers "did my change work?" | ✅ *Compare* view |
| Virtual dyno: estimated power/torque from RPM over time + gearing | Virtual Dyno, Datazap | Simplest before/after comparison for the turbo | ⏳ |
| Pulls list with peaks per pull | COBB AP Manager, Datazap | Find the interesting part of a long log fast | ✅ *⚑ Pulls* panel |
| BIN compare + table links | TunerPro RT, HP Tuners | Tracks what changed | ✅ BIN compare, related tables |
| Math channels, worksheets/layouts | MoTeC i2, MegaLogViewer | — | ✅ built |

**Plan:**
- [ ] Research these tools properly (docs, screenshots of their workflows) and write a comparison before deciding.
- ✅ Reduce the default tabs to the workflow: **MAF** → **Fuel** → **Timing** → **Log** (chart + map as a side panel) → **Compare**. Generic tools (chart, scatter, histogram) and the old chart views are under *+ New view* (templates).
- ✅ Drop *AFR by RPM × Load* as a default view (it repeats the "AFR measured" column of *Fuel correction*).
- ✅ Give every view a one-line "what this is for / when to use it" (line under the tabs).

## ECU functions over DS2 (no flashing)

- [ ] Read/clear fault codes.
- [ ] Read/reset adaptations (fuel adaptations after tuning changes).

---

## Always-on logger in the car (Raspberry Pi)

**Idea:** a small computer in the car logs on **every** drive by itself, in the background, without a laptop. At home the logs land in the app.

**Status:** ✅ stage 1 built: `crates/ms41-core`, `crates/ms41-logger`, web page, *Import from car*, Pi setup in [pi/SETUP.md](pi/SETUP.md). Runs in the car since December 2026 (Pi Zero 2 W, drives up to 50 min, about 10 samples/s with 28 parameters).

**Feasibility:** good. The Rust backend (`ds2.rs`, `link.rs`, `wideband.rs`, the polling loop) has no Tauri dependency and also runs on Linux/ARM. The K+DCAN (FTDI) and AEM adapters work on the Pi as `/dev/ttyUSB*`.

### Architecture

```
ms41-core      (Rust lib)  DS2, serial, AEM, poll loop, CSV writer, pull trigger
├── ms41-utils  (Tauri)    desktop app, as now
└── ms41-logger (binary)   headless on the Pi: systemd service, config file
```

- **Steps:**
  1. ✅ Move the backend into a Cargo workspace with a `ms41-core` crate.
  2. ✅ Add a `ms41-logger` binary with a TOML config (ports, parameters, trigger).
  3. ✅ Port the logger definition, conversion formulas, CSV format and pull detection from TypeScript to Rust (the app decoded in the frontend), tested against the same values as `tests/core.test.ts`.
- **On the Pi:**
  - ✅ Logs every drive and saves pulls (auto-trigger, 2 s before/after) and whole drives as CSV; oldest logs are deleted at a size limit.
  - ✅ Writes one file per drive, e.g. `2026-11-20_1734_drive.csv` / `_pull01.csv`, plus `pulls.jsonl` with a summary per pull.
  - ✅ A small web page over Wi-Fi: live values, status, logs to download, *Pause* for INPA (polling, no WebSocket needed).
- **Sync:** ✅ the app fetches the logs from the Pi (*Logs & tunes › Import from car*). Upload to a NAS: not built; `rsync` from the Pi in a systemd timer would do.
- **Next:** summer heat, wideband adapter sometimes not registered at startup, ignition-sense shutdown, auto pull threshold (share of max throttle like the app).

### Hardware

| Part | Note |
|---|---|
| Raspberry Pi Zero 2 W or Pi 4 | Zero 2 W is enough and uses little power |
| 12 V → 5 V buck converter, ≥ 3 A | Must handle the voltage dip during cranking |
| **Shutdown on ignition off** | Ignition sense on a GPIO plus a power HAT, UPS or supercap that keeps the Pi running for ~10 s while it shuts down cleanly. Otherwise the SD card gets **corrupted** |
| Real-time clock (DS3231, I²C) | No Wi-Fi in the car means no NTP: without an RTC, drive file names get the wrong date and time |
| USB hub (OTG) | The Zero 2 W has one USB data port; K+DCAN + AEM need two |
| SD card: "high endurance" type | Mount the system partition **read-only** and write logs to a separate partition with `fsync` after each pull |
| K+DCAN (FTDI) + AEM USB-serial | Fixed names via udev rules (by FTDI serial number); set `latency_timer` = 1 ms via sysfs |
| Housing / mounting | Interior heat in summer; mount away from direct sun |

### Platform choice: Pi vs ESP32 vs STM32 vs Arduino

| | Raspberry Pi Zero 2 W | ESP32 (e.g. ESP32-S3) | STM32 | Arduino (Uno/Nano) |
|---|---|---|---|---|
| Reuse the code | ✅ Rust backend directly | ⚠ `ds2.rs` reusable (no OS dependency), rest is new firmware | ⚠ like ESP32 | ❌ |
| Existing cables (K+DCAN USB, AEM adapter) | ✅ plug in | ❌ needs a K-line transceiver + level shifter | ❌ same | ❌ |
| Startup time | ❌ 20–40 s | ✅ < 1 s | ✅ < 1 s | ✅ |
| Ignition off | ❌ must shut down cleanly (SD card) | ✅ cutting power is fine | ✅ | ✅ |
| Power draw | ~1–2 W | ~0.3–0.5 W, deep sleep ≈ 0 | very low | very low |
| Wi-Fi (sync, live view on phone) | ✅ | ✅ built in | ❌ extra module needed | ❌ |
| Serial ports (ECU + AEM) | ✅ USB | ✅ 3 hardware UARTs | ✅ many | ❌ Uno: 1 UART, used for USB |
| Development effort | low | medium | high | not worth it |

**Decision: two stages.**

1. **Prototype on a Pi Zero 2 W:** reuses the Rust backend and existing cables, so results come quickly. You find out what's really needed (trigger, parameters, sync). Accepted downsides: the boot time and the power board for a clean shutdown.
2. **Permanent install on an ESP32:** instant start, no shutdown problem, low power, Wi-Fi built in. Needs a small board with:
   - a **K-line transceiver** (e.g. L9637D) between the 12 V K-line and the 3.3 V UART
   - a **level shifter for the AEM** (e.g. MAX3232). The AEM's serial output is usually RS-232 level, so **never connect it directly**
   - microSD
   - a 12 V → 5 V/3.3 V converter

   Firmware in Rust (esp-rs); `ds2.rs` can be reused as a pure protocol module.

Not chosen:
- **Arduino:** too little RAM (Uno: 2 KB), one UART, no Wi-Fi. The Mega would work but has no advantage over an ESP32.
- **STM32:** robust, but no Wi-Fi and more effort. Only worth it with your own PCB and maximum robustness as the goal.

### Points to watch

- **One tester on the K-line at a time:** while the Pi is logging, INPA or the laptop can't talk to the ECU at the same time. Plan a "pause logger" switch, or use the laptop app as a client of the Pi.
- **Power draw with ignition off:** the Pi must switch off completely, or into standby that draws almost nothing.
- **Alternative:** an ESP32 with a K-line transceiver (e.g. L9637D) and an SD card. It's cheaper and needs less power, but the Rust code can't be reused directly, so it's more work.
