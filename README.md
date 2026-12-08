# MS41 Utils

A free desktop app for tuning and live-logging the **Siemens MS41** ECU (BMW M52, including Shinde MS41.3). It opens your BIN and your logs side by side, shows which map cells the engine really used, and suggests fuel, timing and MAF corrections from the log.

| Workspace | What it's for |
|---|---|
| **Tune** | Browse and edit tables as heat maps, with diff view, 3D view and MAF curve. Save as a new BIN copy. |
| **Analyze** | Show a log on top of the map, find knock and AFR errors per cell, and get suggested corrections. |
| **Live** | Log the ECU over the **DS2 K-line** (K+DCAN cable) and an **AEM UEGO wideband**, with big value tiles and alarms. |
| **Compare** | Before and after: two BINs, each with the log driven on it. |

There is also a headless [in-car logger](pi/SETUP.md) for a Raspberry Pi that records every drive without a laptop.

**📖 [Read the manual](docs/MANUAL.md)** for setup, a first tuning round step by step, all features and troubleshooting.

> ⚠ **Use at your own risk.** Wrong values can destroy an engine; check every change yourself. The app does **not flash** the ECU and does **not correct checksums**: use your usual flashing tool for that. Modified engine software may not be legal on public roads where you live.

## Screenshots

**Live:** recording with alarms for knock and a saturated MAF, and the map cells covered so far

![Live workspace while recording, with a knock alarm and the map position](docs/images/live.png)

**Analyze:** one pull from the log, and the map cells where the engine knocked

![Analyze workspace with log chart and knock per map cell](docs/images/analyze.png)

<details>
<summary><b>More screenshots</b>: Tune, fuel correction, Compare, in-car logger on the phone</summary>

**Tune:** edit a table; changed cells and large jumps are marked

![Tune workspace with selected and modified timing cells](docs/images/tune.png)

**Fuel correction:** measured AFR against the target, per map cell

![Fuel correction view with AFR error per cell](docs/images/fuel.png)

**Compare:** the same table in two BINs, and the difference

![Compare workspace with two timing maps and their difference](docs/images/compare.png)

**In-car logger:** the web page on the phone

<img src="docs/images/phone.png" width="300" alt="Phone page of the in-car logger during a pull">

</details>

The screenshots show simulated drives and made-up map values. Don't copy them into a real tune.

## What you need

- Windows 10 or 11
- A BIN read from your ECU
- The RomRaider **ECU and logger definition XMLs** for the MS41. They are not included; the RomRaider community provides them in its [forum](https://www.romraider.com/forum/).
- For live logging: a K+DCAN cable (FTDI), optionally an AEM UEGO wideband with serial output

Logs are read and written as **RomRaider-compatible CSV**.

## Install (Windows)

1. Download [**MS41-Utils-setup.exe**](https://github.com/NoahProf/MS41_Utils/releases/latest/download/MS41-Utils-setup.exe) and run it. The installer isn't signed, so Windows may show a blue "Windows protected your PC" window: *More info › Run anyway*.
2. Start the app and follow the checklist. No car at hand? *Live › ▶ Demo (no car)* simulates one.

## Build it yourself

1. Install [Rust](https://rustup.rs), [Node.js](https://nodejs.org) 22.6 or newer, and the Visual Studio 2022 **Build Tools** with the "Desktop development with C++" workload. WebView2 is already part of Windows 10/11.
2. Download this repository, open a terminal in its folder and run:

```powershell
npm install
npm run tauri build    # installer in target/release/bundle/nsis/
```

## Development

```powershell
npm run tauri dev         # app with hot reload
npm test                  # TypeScript tests
cargo test --workspace    # Rust tests
```

Some TypeScript tests need real definitions, a BIN and a log in the folder above the repository. They are skipped when the files aren't there. Please never commit BINs, logs or definitions.

### DS2 protocol (as in RomRaider)

```
init       12 04 00 16                      → 12 LL A0 <ascii id> CS
set addr   12 LL 0B 01 NN {type a3 a2 a1 a0}×NN CS   → 12 04 A0 B6
           type: 0 = byte, 1 = word, 2 = ADC (address < 0x1C)
poll       12 05 0B 00 1C                   → 12 LL A0 <data> CS
CS = XOR of all bytes. The K-line echoes every request; the echo is discarded.
```

### Project layout

```
crates/ms41-core/           shared Rust core (no Tauri): used by the app and the in-car logger
  ds2.rs                    DS2 framing (pure, unit tested)
  link.rs                   serial port + request/response with echo handling
  session.rs                logging threads → a Sink (app: Tauri events, logger: CSV)
  wideband.rs               AEM UEGO reader
  mock.rs                   simulated MS41 + AEM (DEMO ports)
  loggerdef.rs, expr.rs     logger definition + conversion formulas (same results as loggerdef.ts)
  csvlog.rs, pulls.rs       RomRaider CSV writer, streaming pull detection
crates/ms41-logger/         headless in-car logger: config, drive/pull files, web page
pi/                         Pi setup: SETUP.md, setup.sh (guided), config, systemd units, udev rules
src-tauri/src/session.rs    live session → events live-sample / live-status / live-ident
src-tauri/src/car.rs        Import from car (HTTP to the logger)
src-tauri/src/files.rs      file read/write, paths_exist
src/lib/romdef.ts           RomRaider ECU definition: inheritance, ROM detection, read/write, quantize
src/lib/loggerdef.ts        RomRaider logger definition: DS2 params, poll plan, decoding
src/lib/log.ts              CSV in/out, derived channels (AFR error %, injector duty)
src/lib/changes.ts          change summary per table, large-jump check, next version name
src/lib/params.ts           parameter groups, presets, expected sample rate
src/lib/alarms.ts           live alarm rules
src/lib/views.ts            saved Analyze views, calculated fields, bins, views file
src/lib/expr.ts             safe formula parser (calculated fields, data filters)
src/lib/filters.ts          data filters: built-ins, mask per log, time cut-outs
src/lib/tuning.ts           per-cell statistics, AFR target table, fuel/timing corrections
src/store.ts                app state (zustand): session, workspaces, toasts, live
src/draw/*                  canvas: heat-map grid, chart lanes, scatter plot, MAF curve
src/components/*            UI (Shell, Tune, Analyze, Views, Live, Dialogs, Start)
src/tokens.css              design tokens (from docs/design/tokens.css)
docs/MANUAL.md              user manual
docs/images/                screenshots (simulated data)
docs/design/                UI redesign handover
tests/*.test.ts             TS tests (use the definitions/BIN/log in ../ if present)
```

Plans and ideas: [ROADMAP.md](ROADMAP.md). Bug reports and pull requests are welcome. Remove your VIN from file names, logs and screenshots before you post them.

## License and credits

[GPL-3.0](LICENSE): free to use, change and share. If you distribute a changed version, you have to publish its source under the same license. There is no warranty.

Thanks to the [RomRaider](https://www.romraider.com) project and its MS41 community, whose definitions, file formats and DS2 work this app builds on. MS41 Utils is an independent project and is not affiliated with RomRaider, BMW, Siemens or AEM.
