# MS41 Utils manual

How to set up the app, log your car, and go from a log to a better map. New here? Read sections 1 to 4. The rest is reference.

1. [Before you start](#1-before-you-start)
2. [Install and set up](#2-install-and-set-up)
3. [Try it without a car](#3-try-it-without-a-car)
4. [Your first tuning round](#4-your-first-tuning-round)
5. [Reference](#5-reference): [Tune](#tune) · [Logs & tunes library](#logs--tunes-library) · [Analyze](#analyze) · [Compare](#compare) · [Live](#live) · [Settings](#settings) · [Keyboard](#keyboard)
6. [In-car logger](#6-in-car-logger-raspberry-pi)
7. [Troubleshooting](#7-troubleshooting)
8. [Your files and privacy](#8-your-files-and-privacy)
9. [Glossary](#9-glossary)

## 1. Before you start

> ⚠ **Wrong fuel or timing values can destroy an engine.** The suggestions in this app are arithmetic on your log, not advice: they know nothing about your fuel, your hardware or a faulty sensor. Check every change yourself. Log on a closed road or a dyno, and let a passenger operate the laptop.

**What the app does not do:** it does not read or flash the ECU's memory and does not correct checksums. You need a separate tool to read the BIN from your ECU and to flash the changed one. Keep an untouched copy of your original BIN.

**What you need**

| For | You need |
|---|---|
| Viewing and editing maps | A BIN read from your MS41, and a RomRaider **ECU definition** (XML) that knows your software version |
| Looking at logs | RomRaider CSV logs (or logs recorded with this app) |
| Logging the car | A RomRaider **logger definition** (XML) and a K+DCAN USB cable with an FTDI chip |
| Fuel and MAF corrections | A wideband. Live reads the AEM UEGO serial output directly |

The definitions are not part of this project. They are made by the RomRaider community: see the MS41 section of the [RomRaider forum](https://www.romraider.com/forum/) (you may need an account to download).

## 2. Install and set up

Follow [Install](../README.md#install-windows) in the README. On the first start, a checklist guides you:

1. **Load definitions.** *Choose ECU XML…* and *Choose logger XML…*. The app remembers both; change them later in *Settings › Definitions*.
2. **Open your ROM.** Drop your `.bin` on the window or press *Open BIN…*. The app detects the ROM ID and shows it in green at the top, e.g. `✓ SS1v2`. If it shows **ROM id?**, see [Troubleshooting](#7-troubleshooting).
3. **Add data (optional).** *Open a log* or *Connect to the car*.

From then on the app starts with *Welcome back*, where you continue your last session including unsaved edits.

Two more things worth doing once:

- Open the library (`Ctrl L`) and choose your **log folder** and **BIN folder**. The app can then match each log to the BIN it was driven on.
- Set the **latency timer** of your cable to 1 ms ([Cable tips](#cable-tips)).

## 3. Try it without a car

With the logger definition loaded, go to **Live** (`Ctrl 3`) and press **▶ Demo (no car)**. A simulated ECU and wideband repeat a 75-second drive with full-throttle pulls and some knock. Press `Space` to record, `Space` again to stop, then open **Analyze** (`Ctrl 2`) to look at the recording.

A **DEMO** badge shows while the simulator runs. Never base a change to your real map on a demo log.

## 4. Your first tuning round

The loop is always the same: **log → look → change a little → save a copy → flash → log again.**

1. **Open the BIN that is flashed in the car** (`Ctrl O`). The corrections are only right if the app knows which map the log was driven on.
2. **Connect.** In Live, press *Change port*, choose the K+DCAN cable and the wideband, then *Save & connect*. The ignition must be on (key in position 2).
3. **Choose parameters.** *Parameters › Tuning preset* is a good start. *Check values* tells you which parameters your ECU really delivers.
4. **Warm the engine up, then record** with `Space`, or tick *Auto-record on throttle*. Save with `Ctrl S`.
5. **Look at the log first.** In *Analyze › Log*, check for knock (red bars), a lean mixture under load, and MAF voltage at its limit (red band). Fix mechanical or sensor problems before touching maps.
6. **Work in this order:** **MAF** (if the AFR error follows MAF voltage), then **Fuel**, then **Timing**. A MAF change moves every fuel cell, so take a new log before you correct fuel.
7. **Check *Log ran on*** at the top of the correction tab: it must name the BIN that was flashed while you drove.
8. **Check the AFR target** in the *Fuel* tab. The suggestion aims for exactly these values, so they have to suit your engine and fuel.
9. **Apply, then review.** *Apply* writes the suggestion into the open BIN (undo with `Ctrl Z`). In Tune, press `D` to see what changed, and smooth out single cells that stick out.
10. **Save a copy** (`Ctrl S`). Write down what you changed and why; it goes into the changelog next to the BIN.
11. **Flash the copy** with your flashing tool, which must also correct the checksums.
12. **Log again and compare** (`Ctrl 4`): A = old BIN + old log, B = new BIN + new log. Did the AFR error or the knock get smaller?

Small steps make it clear which change did what. Change fuel *or* timing in one round, not both.

## 5. Reference

### Tune

![Tune workspace](images/tune.png)

- **Select** cells by clicking, dragging or Shift-clicking. Arrows move the selection, Shift+arrows extend it. The **inspector** on the right only appears when cells are selected; Esc clears.
- **Change values:** *Set to* (Enter; the preview shows what will actually be stored, e.g. "Will store 4.50 — nearest 0.375° step"), *Add*, *Scale %*, *Fine step* (`+`/`−`, Shift = coarse; never smaller than the table's resolution).
- **Shape:** Interpolate ↔ `H`, ↕ `V`, 2D `B`, Smooth `S`. Copy/paste with `Ctrl C`/`Ctrl V` (tab-separated, works with Excel).
- **What changed:** modified cells get an orange triangle. An orange ring marks a **large jump** (an edit that moved a cell more than 3° timing or 10 % fuel away from its neighbours; configurable in Settings). Use **Diff** (`D`) to show Δ instead of values. *Revert table…* or *Revert N cells in selection*. *Only modified* in the browser lists every changed table.
- **Table list:** every category has its own icon. Star a table (☆ next to its name) to keep it in **Favorites** at the top of the list.
- **BIN compare:** *ROM chip › Compare with another BIN…* opens a second file (an older tune, or stock). The dialog lists every table that differs, with cell count and Δ range; *Take from …* copies one table back (undo with Ctrl Z). In Tune the view switch gets **≠ Compare**: cells show Δ = this BIN − the other one (or **Δ %** with the *Δ abs | Δ %* switch, also in the list), and the tooltip shows both values. *ROM chip › Close compare BIN* ends it, *Close BIN* closes the open file. The table list gets a **≠** filter. The compare file is remembered for the next session.
- **MAF tables:** *Curve | Table | Diff*. The curve shows the original dashed, edits in orange, the saturation band and a histogram of log samples per voltage.
- **Save copy…** (`Ctrl S`): suggests the next version name (`tune_v14.bin` → `tune_v15.bin`), lists every changed table with its range and a Revert button, and asks you to confirm large changes. Overwriting the original is only possible via *ROM chip › Save as…* with an extra confirmation.

### Logs & tunes library

*Open log…* (`Ctrl L`, the log button in Analyze or the log chip) opens the library instead of the file dialog. Choose your **log folder** and **BIN folder** once (subfolders two levels deep are included):

- **Pick a day first:** the left column lists every day that has logs (with the count), plus a date field. Only the logs of the selected day are read and analyzed (results are cached), so large folders open fast. It starts on the day of the open log, else the newest day.
- **Logs** of that day: time (from the RomRaider file name, else the file time), length, every **pull with its RPM range** (red outline = knock), worst knock, max MAF voltage and the BIN it belongs to. Tick several and *Open*, or double-click one. *Only logs with pulls* hides cruising logs.
- **Which BIN:** `●` = the BIN that was open while you recorded it in the app; `⏱` = the newest BIN saved before the log (by time: the file can't tell which one was flashed); `✎` = chosen by you in *Recorded with*. *Open with tune_v14.bin* loads both.
- **Tunes (BINs):** every BIN with the first line of its changelog and how many logs belong to it; open it, compare it with the open BIN, or write/edit its changelog.
- **Changelog:** `tune_v15.md` next to `tune_v15.bin`. *Save copy* asks what you changed and why, and writes the note, the changed tables and the history of the BIN it was based on. *ROM chip › Changelog…* edits it.
- *Browse files…* still opens the normal file dialog.
- **Import from car:** copies new drives from the [in-car logger](#6-in-car-logger-raspberry-pi) over Wi-Fi into `<log folder>/car` (enter its address once, e.g. `ms41-logger.local`). Files already imported are skipped; the drive being recorded is fetched next time.

### Analyze

![Analyze workspace](images/analyze.png)

Analyze has **view tabs** (like MegaLogViewer layouts). The default tabs are Log, Fuel, Timing, MAF and Compare; a line under the tabs says what the current view is for. Every change is saved automatically. Switch views with `Ctrl PgUp`/`Ctrl PgDn`.

| Tab | What it's for |
|---|---|
| ▦ **Log** | The chart over time, with the log drawn on any ROM table in a side panel (*▦ Map* shows/hides it; described below). |
| ⛽ **Fuel** | The tuning spreadsheet built in, on the ROM's Load × RPM grid: *AFR measured* (mean per cell, with WB lag) · *AFR target* (your table, editable, paste from Excel; or the ECU's AFR_Target channel) · *AFR error %* · *Fuel map* · *Suggested map* = map × (1 + (measured / target − 1) × strength) · *Change %*. Strength 0.7 and min. 3 samples per cell by default. *Apply* writes the suggestion into the fuel table (undo with Ctrl Z). |
| ⚡ **Timing** | *Knock measured* (mean or worst per cell) → *Suggested map* = map + knock × strength (1.1). Only removes timing. |
| 〽 **MAF** | AFR error per MAF voltage (closed loop against 14.7 incl. STFT, open loop against the target) and a suggested MAF curve with smoothing, min samples per point and *Apply*. A MAF change moves every fuel cell, so re-check Fuel after a new log. |
| ⇄ **Compare** | Did the change work? Two pulls or logs on top of each other (see below). |

Suggestions are computed from the BIN the log ran on (*Log ran on*, see the end of [Compare](#compare)), not from your edits, so applying twice gives the same result.

**+ New view** offers templates (*Fueling*, *Knock & timing*, *MAF signals*, *AFR vs RPM*) and empty views of every kind: 〰 *Chart* (graphs over time, up to 6 channels per graph; channels with the same unit share one scale), ⁘ *Scatter plot* (one channel against another, coloured by a third), ▤ *Histogram table* (average / min / max / count per X×Y cell), ⇄ *Compare*, ⛽ *Fuel* and ⚡ *Timing correction*. *⋯* renames, duplicates, moves, deletes, **exports/imports views to a JSON file**, and restores the built-ins. Views from older versions are upgraded once: built-ins you never changed become templates, your own and changed views are kept after the workflow tabs.

**⚑ Pulls** (side panel): the log split into full-throttle pulls. The trigger is *Auto* by default: throttle ≥ 92 % of the log's highest throttle (never below 60 %), because the TPS may read e.g. 76 % at full throttle; *Fixed %* is also available. A pull lasts ≥ 0.8 s; dips under 0.4 s (gear changes) don't split it. **Only pulls** / **Only this pull** make Fuel, Timing, MAF, maps and tables use just those samples (a data filter; the `[Pull]` channel is available in filter formulas); *Use whole log* undoes it. Each pull shows its RPM range, length and peaks: worst knock (×events), richest/leanest AFR, max load, max MAF voltage (red at the saturation limit). Selecting a pull (click it, or ⏮ / ⏭ on the timeline) zooms to it and **focuses** it: only that pull is used and the rest of the log is grey; time cuts that would hide it are switched off. Moving to another pull focuses that one, *All* ends the focus. Click a peak to jump there, or send it to Compare *as A* / *as B*. The timeline marks pulls in orange and has ⏮ / ⏭ to step through them.

**⇄ Compare:** A (before) and B (after) are each a log (any open log) and a pull or the whole log. *Line up by RPM* averages each channel per 100 rpm, so pulls of different length or gear line up at the same engine speed; *by time* starts both at 0 s. One lane per channel (add/remove at the top); hover reads A, B and Δ; drag zooms. The bottom row shows the mean B − A of every channel over the range both cover.

**⧩ Data filters** (side panel) cut samples out of every Analyze view (when most of the zoomed window is cut out, a note above the view says which filter does it, with a one-click remove): maps, tables, scatter plots and the corrections; charts show them dimmed. Built-in: *Open loop (from BIN)* / *Closed loop (from BIN)* (the `[Loop]` channel: open loop when load is above the BIN's *Detection - Open Loop Enrichment*, RPM below *Closed Loop - Minimum RPM*, coolant below the closed-loop minimum, or the wideband shows fuel cut; off by default), *AFR out of range* (< 9 or > 18, e.g. 99.9 during fuel cut), *Decel / fuel cut*, *Off throttle*, *Throttle transient*, *Cold engine*, *Idle*. Each filter is a formula (`[Throttle] < 2 and [RPM] > 1300`) and can be edited; add your own, or zoom the chart and use **✂ Cut out the zoomed time** or **◧ Keep only the zoomed time**. With WB lag, a sample also counts as cut out when the AFR sample it reads is.

**ƒx Calculated fields:** your own channels from a formula, e.g. `[AFR wideband] / 14.7` (Lambda) or `if([Throttle] > 70, [MAF], NaN)`. Channels are named in brackets, by friendly name or RomRaider name (`[TPS]`). Operators `+ − * / ^ < > <= >=`; functions `abs min max sqrt round if prev delta`. Calculated fields appear in every view but are not written into the CSV.

Channel names are shown in plain language (`..IGN` → *Ignition*, the AEM column → *AFR wideband*); hover a name to see the original.

#### Log (chart + map)

- **Logs:** the log button in the tab bar (also the log chip in the top bar, or `Ctrl L`) opens, switches, saves and closes logs, and *Close other logs* keeps only the current one.
- **Resize:** drag a lane's bottom edge to make it taller or flatter (double-click the edge for the natural height); drag the divider between chart and map (double-click resets).
- **Lanes:** drag a lane's name onto another lane to put both channels on one axis (channels with the same unit share one scale); click a name inside a shared lane to give it its own lane again; × removes a lane.
- **Moving through the log:** wheel zooms, Shift+wheel or a sideways wheel scrolls, **middle mouse drag or Ctrl + drag** moves the log. The same works on the timeline (there the wheel scrolls; at *All* it zooms in).
- **Table pickers** only list tables whose axes are logged channels (the map picker has *Show all tables*); the histogram's *Axes from* lists each distinct grid once (e.g. *Load 20 × RPM 20 · Fuel Injection - Base +3*).
- **Chart:** every lane has its own colour and shows *min · avg · max* of the zoomed time (cut-out samples left out). **• Samples** draws a dot per logged sample when zoomed in; **▤ Table** shows every sample of the zoomed time as rows (cursor row follows the chart, click a row to move the cursor, *all channels* for every column).

- **Table:** the dropdown in the map header (grouped by category, favorites first) lists tables whose axes are logged; tick *all* for every table.
- **Show log on map:** Off · Trace · Hit count · **Knock (min)** · **AFR error (mean)** · **Channel…**, which adds a *Channel* field (any logged channel) and a *Min / Mean / Max* switch. The legend explains the colours in words.
- **Axes from:** picked automatically (e.g. `Load.x`, `RPM`); change them if needed.
- **Only samples where:** filter conditions such as `TPS > 70 %`, optionally limited to the zoomed time.
- **Chart:** hover moves the cursor, click pins it (Esc unpins), ←/→ step while pinned, drag or wheel zooms, Shift+wheel pans, double-click resets. The overview strip shows the whole log. Knock appears as red bars, the AFR target as a dashed line, and MAF ≥ 4.95 V as a red band.

### Compare

![Compare workspace](images/compare.png)

**A** (before) and **B** (after) are each a BIN plus a log. The log list of a side shows the logs recorded with that BIN first (from the library: recorded in the app, linked by hand, or by time); the newest one is picked automatically.

- **Overview:** every table that differs between A and B, fuel / ignition / MAF first, with a small heat map per table: blue = less in B, orange = more, stronger = bigger (Δ abs or Δ %). Click one to open it side by side.
- **Maps:** the same table as **A | B | Δ** (the table list shows only the tables that differ, *All tables* shows every one). Hovering a cell outlines it in all three maps. *Δ shows*: **Map change** (how the table changed: with *Knock* on the timing map you see whether the cells that knocked were changed, with *AFR error* the fuel map) or **Log change** (B − A of the statistic). *Show*: map values, AFR error, knock (worst / mean) or samples per cell from each side's log (with the data filters and min samples). Cells the BIN change touched are outlined. Selecting cells selects them in all three maps; the panel below then compares that area: map mean, samples, time in the area, AFR error, knock steps per 10 s, worst knock and which cylinder had the biggest knock-sensor jump.
- **Pulls:** the pull overlay (two pulls or logs on top of each other, by RPM or time).

**Writing in Compare:** when A's or B's BIN is the open one, that side can be written (undo with Ctrl Z, nothing is saved until *Save copy*). Select cells, then use the row under the area table or **right-click** a cell:
- *Fuel / Timing suggestion*: from the other side's map and log: fuel = map × (1 + AFR error × strength), timing = map + knock × strength (only cells that knocked); strength from your Fuel / Timing tab, min samples from the toolbar.
- *Take … values*: copy the other BIN's cells. *Set*: type a value.
- *Show in Tune*: opens the table in Tune with the cell selected.

Typical: A = V49 + the log driven on it, B = V50 (open) → write the suggestion from V49's log straight into V50.

*BIN compare › Open in Compare section* starts it with the compare BIN as A and the open BIN as B.

**Fuel / Timing / MAF in Analyze use the BIN the log ran on** (*Log ran on*: recorded with it, linked, or the newest library BIN saved before the log; you can pick another). The suggestion is computed from that map and *Apply* / copy write it into the open BIN, so a V49 log gives a correct suggestion while V50 is open.

Copy cells with their position: select cells in the fuel or timing map (or the suggested map) in Analyze, Ctrl C, then Ctrl V in Tune puts them into the same cells of that table, wherever the selection is. Ctrl C in Tune does the same between BINs.

### Live

![Live workspace](images/live.png)

| Setting | Value |
|---|---|
| ECU | DS2, K-line, **9600 baud 8E1**, ECU address `0x12` |
| Cable | K+DCAN USB (FTDI) in **K-line mode** |
| Wideband | AEM UEGO serial output, **9600 8N1**, one AFR value per line |

0. **Demo:** *▶ Demo (no car)* connects to a simulated MS41 + AEM (a 75 s drive with idle, 2nd/3rd/4th-gear pulls with knock, cruise and decel, full throttle reading 75.7 %). A **DEMO** badge shows in Live and the top bar; recordings are named `demo_…`.
1. **Change port:** pick the ECU port (K+DCAN) and the wideband port (AEM). Either is optional.
2. **Parameters:** grouped and searchable, with presets (Tuning, Knock hunt, Fueling, Idle & warm-up) and your own presets. The counter shows 28 / 49 and the expected samples per second.
3. **Connect**, then **Start recording** (`Space`). Recording continues when you switch to Tune or Analyze. When you stop, the recording becomes the current log in Analyze; save it as CSV (`Ctrl S` in Live).
4. **Auto-record on throttle** (tick it under the record button; thresholds in Settings): starts at TPS ≥ x % with the seconds before it, stops x s after you lift, and saves each pull into the log folder.
5. **Alarms** (configurable in Settings, optional beep): knock, lean under boost, MAF saturated, coolant hot, wideband lost. Use **Mark in log** (`M`) to set a marker. Other keys: `P` pause view, `F` follow, `R` retry.
6. If the connection fails, Live shows a step check (cable found → bytes echo → ECU answers → logging) with a one-line fix and retries automatically. **Record wideband only** works without the ECU.

**No car at hand?** Choose `DEMO-ECU` and `DEMO-AEM`. A simulated MS41 speaks real DS2 frames and repeats a 3000→6500 rpm pull. The **☀ Daylight** button switches to a high-contrast theme for bright sunlight.

#### Cable tips

- **FTDI latency:** Device Manager → *Ports (COM & LPT)* → your K+DCAN port → *Port Settings* → *Advanced* → set **Latency Timer to 1 ms**. With the default of 16 ms, the sample rate drops noticeably.
- The **E36 with the round 20-pin diagnostic plug** needs a 20-pin→OBD adapter. With an OBD2 socket in the cabin, pins **7 and 8** usually have to be bridged.
- Some K+DCAN cables switch mode via DTR/RTS (in *Change port*).
- Only one program can use the cable: close RomRaider/INPA first.

### Settings

The gear in the top right corner.

| Group | What you can change |
|---|---|
| Display | Interface size from 50 to 200 % (`Ctrl +` / `Ctrl −`, `Ctrl 0` resets) |
| Definitions | The ECU and logger definition files |
| Live alarms | Limits for knock, MAF voltage, lean mixture under load and coolant temperature; beep on or off |
| Auto-record | Throttle threshold, seconds kept before and after, automatic saving. Full throttle reads below 100 % on many cars (e.g. 75.7 %), so set the threshold a bit under your own maximum. |
| Large-change check | How far a cell may move away from its neighbours before the app warns |
| Start | Skip the *Welcome back* screen |

### Keyboard

| Key | Action |
|---|---|
| Ctrl 1 / 2 / 3 / 4 | Tune · Analyze · Live · Compare |
| Ctrl PgUp / PgDn | Analyze: previous / next view |
| Ctrl F · Ctrl O · Ctrl L | Search tables · Open BIN · Open log |
| Ctrl S | Save copy… (Live: save recording) |
| Ctrl Z / Ctrl Y · Ctrl C / Ctrl V | Undo / redo · copy / paste |
| Enter · + / − · H V B S · D · Esc | Set to · fine step (Shift = coarse) · interpolate / smooth · diff · clear |
| Space · M · P / F · R | Live: record · marker · pause / follow · retry |

## 6. In-car logger (Raspberry Pi)

`ms41-logger` runs on a Raspberry Pi in the car and logs every drive without a laptop. Its web page shows live values on your phone, and *Import from car* in the library copies the drives to your PC.

- Parts: [pi/partsList.md](../pi/partsList.md)
- Installation with a guided script, and daily use: [pi/SETUP.md](../pi/SETUP.md)
- Try it on your PC: `cargo run -p ms41-logger -- --demo`, then open http://localhost:8080

The web page has no login: anyone in the same network can see, download and delete logs. Use it only in your own password-protected network.

## 7. Troubleshooting

### Files

| Problem | What to do |
|---|---|
| **ROM id?** instead of a green ROM ID | The definition doesn't know this BIN. Load an ECU definition that includes your software version. You can pick a definition by hand in the ROM chip menu, but a wrong one shows and writes wrong values. |
| *No `<rom>` with `<xmlid>` found* | That file isn't an ECU definition. You probably chose the logger XML. |
| *Save copy* stays grey | The name is the same as the original file, or you haven't ticked *I've looked at the large changes*. |
| The correction tabs suggest little or nothing | Too few samples per cell, or a data filter cuts them out. Check *⧩ Data filters* (cold engine, transients and deceleration are cut out by default) and *Min samples per cell*. |
| The suggestion looks completely wrong | Check *Log ran on*, the AFR target table and the wideband channel. |

### Connection

When Live can't connect, it shows four steps and marks the one that fails. *Show details* lists the raw messages.

| Failing step | Likely cause |
|---|---|
| **Cable found** | Cable not plugged in, wrong port, or another program (RomRaider, INPA) is using it. |
| **Bytes echo back** | The cable isn't in K-line mode or isn't plugged into the car. Some cables need DTR or RTS set in *Change port*. |
| **ECU answers** | Ignition off, pins 7 and 8 not bridged, a missing 20-pin adapter, or the wrong ECU id in *Change port*. |
| **Logging** | The connection dropped: check the plug and the cable. |

| Problem | What to do |
|---|---|
| Few samples per second | Set the latency timer to 1 ms and log fewer parameters. The picker shows what each one costs. |
| A parameter shows nothing | Run *Check values*: not every ECU delivers every parameter. |
| Wideband: no data | Check the port, and that no other program uses it. The app expects 9600 baud 8N1 with one AFR value per line. |
| The laptop died while recording | Start the app again: it offers to reopen the recording. At most the last few seconds are missing. |

Still stuck? Open an issue on GitHub with your ECU software version, the cable, and the text from *Show details*. **Remove your VIN first**, see below.

## 8. Your files and privacy

- The app works offline. It only uses the network when you press *Import from car*, to talk to your own logger.
- *Save copy* never overwrites the BIN you opened. Only *ROM chip › Save as…* can, after asking.
- The changelog is a text file next to the BIN: `tune_v15.md` belongs to `tune_v15.bin`.
- **Before you share files:** many tools put your **VIN** into the BIN's file name, and the app copies that name into the changelog. A full ECU read can also contain the VIN. Check file names, changelogs and screenshots before you post them.

## 9. Glossary

| Term | Meaning |
|---|---|
| **AFR** | Air-fuel ratio. 14.7 is the chemically balanced mixture for petrol; lower is richer, higher is leaner. |
| **BIN / ROM** | The file with the ECU's maps. |
| **Closed / open loop** | Closed: the ECU corrects the mixture with the oxygen sensors. Open: it uses the maps without that correction, e.g. at full throttle. |
| **Definition** | XML file that says where each table is in the BIN (ECU definition), or where each live value is in the ECU (logger definition). |
| **DS2 / K-line** | BMW's older diagnostic protocol, and the single wire it runs on. |
| **Knock** | Uncontrolled combustion. The ECU answers by retarding the timing, shown as negative degrees. |
| **Load** | Air per stroke in mg. Together with RPM it selects the cell in the fuel and timing maps. |
| **MAF** | Mass air flow sensor. Near 5 V it is saturated: the ECU can't see any more air. |
| **Pull** | A run at full throttle through the rev range. |
| **STFT** | Short-term fuel trim, the ECU's current closed-loop correction. |
| **WB lag** | Delay between combustion and the wideband reading. The app shifts the AFR samples by it. |
