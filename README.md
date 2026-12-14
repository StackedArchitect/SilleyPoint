<div align="center">
  <img src="docs/images/logo.png" alt="SilleyPoint Logo" width="128" height="128" />
  <h1>SilleyPoint</h1>
  <p><strong>Zero-CLI RTL Simulation, Block Schematics, and Smart VaporView Waveforms inside VS Code</strong></p>
  <p>
    <a href="https://github.com/StackedArchitect/SilleyPoint/actions/workflows/ci.yml"><img src="https://img.shields.io/badge/CI-Rust%20%2B%20TypeScript-blue?style=flat-square" alt="CI Status" /></a>
    <img src="https://img.shields.io/badge/version-0.5.0-teal?style=flat-square" alt="Version 0.5.0" />
    <img src="https://img.shields.io/badge/Verilator-%3E%3D5.020%20(5.054%20tested)-orange?style=flat-square" alt="Verilator" />
    <img src="https://img.shields.io/badge/cocotb%20%2B%20pyuvm%20%2B%20SV%20--binary-purple?style=flat-square" alt="cocotb pyuvm and SystemVerilog" />
    <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="MIT License" />
  </p>
</div>

**SilleyPoint** brings a complete SystemVerilog verification workflow directly into the VS Code sidebar and editor tabs—no terminal boilerplate, no brittle custom `Makefile` glue, and no manual signal hunting in blank waveform viewers.

Point it at your Verilog/SystemVerilog sources (or drop files from your computer), click **Run Simulation** (or press **Elaborate** for sub-second AST schematic extraction), and SilleyPoint compiles your design with Verilator, executes your `cocotb` or `pyuvm` testbenches, analyzes every net in native Rust, renders an interactive hierarchical block schematic inside VS Code, and populates **VaporView** with grouped, relevant DUT signals.

<p align="center">
  <img src="docs/images/workbench-axi-router.png" alt="SilleyPoint Split Workbench showing AXI Stream Router schematic, hierarchy tree, and RTL setup" width="100%" />
</p>

---

## Why SilleyPoint?

Most RTL verification setups split your attention across three disconnected worlds: Makefiles in a terminal, raw simulator logs, and a waveform viewer that opens completely empty after every run.

SilleyPoint closes that loop in one place:

- **No CLI Required**: Manage RTL sources, `+incdir+`, `-D`/`-G` overrides, `.f` filelists, uploaded RTL & `.py`/`.sv` testbenches (cocotb, pyuvm, or Pure SystemVerilog `verilator --binary --assert`), multi-seed / multi-parameter **Regression Matrices**, live auto-detected Top Module & submodule trees, and builds purely from the UI.
- **No Empty Waveforms**: A compiled Rust binary (`verif-analyzer`, powered by `wellen` + `rayon`) scores your design's signals, parses & merges Verilator `coverage.dat` (including `covergroup` and SVA `cover property` metrics), and loads VaporView grouped by *Clocks & Resets*, *Top Module*, *FSM & Control*, and *Submodules & Interfaces*—while keeping your hand-picked debug signals safe in a **Pinned / Manual** group across re-runs.
- **No Blind Log Hunting**: View interactive ELK block schematics with **Time-Scrubber** clock-edge playback, async ELK-routed **FSM State Diagrams** (with visit counts and entry timestamp jumps), **Cross-Hierarchy Traces**, **CDC** badges, **Structural Netlist Diffs** against pinned baselines, **Array Fold** stacks, AST hazard (`!`) badges, green/red/purple editor **Coverage & Coverpoint Gutters**, bidirectional **VaporView -> Schematic** selection (`onDidSelectSignal`), SVG/PNG export, and clickable `pyuvm`/SystemVerilog assertion Time-Jump links.

---

## Core Capabilities & Walkthrough

### 1. Project Setup, PC File Upload & Toolchain Health Doctor

Open any RTL folder—or drop/upload local `.v` / `.sv` / `.svh` / `.vh` / `.f` RTL files and `.py` `cocotb` / `pyuvm` testbenches directly from your computer—while SilleyPoint automatically detects the deepest Top Module and renders its live `Top -> Submodule -> Sub-submodule` tree.

<p align="center">
  <img src="docs/images/setup-doctor-validation.png" alt="SilleyPoint Setup Card, Preflight Quick-Fix Banner, Health Doctor, and Ordered RTL Sources" width="460" />
</p>

- **Dependency-Aware Compile Order**: SystemVerilog `package`, `interface`, and `module` files are automatically ordered cleanly (`PKG` → `IF` → `RTL` → `TOP`), with per-file checkboxes and `↑`/`↓` overrides.
- **Toolchain Health Doctor**: Automatically checks `verilator`, Python venvs (`cocotb`, `pyuvm`, `find_libpython`), `ccache`, `verif-analyzer`, and VaporView (`Lramseyer.vaporview`). Missing tools show a one-click **Install / Repair** button that bootstraps dependencies via the bundled `setup_toolchain.sh` script.
- **Preflight Quick-Fixes**: Detects missing `#delay` `--timing` flags, unresolved `` `include `` headers, duplicate modules, or missing testbenches before invoking Verilator.
- **Starter Testbench Generator**: Click the sparkle button (`✨`) to scaffold a runnable `pyuvm` (`uvm_env` + `uvm_driver` + `uvm_monitor` + `uvm_scoreboard`) or `cocotb` testbench directly from your top module's ports.
- **Shareable Profiles**: Save reproducible compile flags, defines, and relative file paths to `.silleypoint.json` for your team.

---

### 2. Interactive Block Schematic, Toggle Heatmap & Live Cursor Values

After running **Elaborate & Lint** (Verilator `--json-only` + Rust AST analysis, no testbench run needed) or full **Run Simulation**, SilleyPoint displays a pan-and-zoom hierarchical block schematic right inside VS Code or in a full-width **Split Workbench** editor tab.

<p align="center">
  <img src="docs/images/schematic-heatmap-live.png" alt="AXI Stream Router Schematic with Toggle Heatmap and Live VaporView Cursor Values" width="100%" />
</p>

- **Complex SystemVerilog AST Support**: Recurses cleanly through nested `generate for` / `generate if` scopes, recovers packed `struct` fields (`in_flit.valid`, `in_flit.payload`), resolves bidirectional whole-vector and partial-slice drivers (`bus` <-> `bus[7:0]`), labels constant tie-off pills (`1'b0`, `'hFF`), collapses `interface`/protocol bus bundles (`Bundles`), and clusters dense logic (`>18` blocks) into `logic_cluster` nodes instead of dropping blocks.
- **Worker-Backed Layout, Cone Tracing & Navigation**: Runs ELK graph layout asynchronously in a Web Worker (`elk-worker.min.js`), supports right-click & toolbar **Fan-In / Fan-Out** cone isolation and shortest-path tracing, **Clk/Rst Stubs** mode, floating **Minimap** panning, **Back/Forward** scope history, lazy on-demand scope loading (`sim_out/scopes/`), **`Ctrl+K` Quick-Find**, adaptive Light/Dark/High-Contrast SVG palettes, and resizable split panes.
- **Two Abstraction Levels & Activity Overlays**: Switch instantaneously between **Detailed RTL** (`always_ff`, `always_comb`, `always_mux`, `always_latch`, `FSM`, `initial`, continuous assigns, submodules, interfaces) and **Structural**, overlay logarithmic **Toggle Heatmaps** + dead-path highlighting, scrub **VaporView** live cursor values (`@cursor`) onto schematic pins, and export vector **SVG** or `@2x` **PNG**.

---

### 3. Grouped Relevant Nets & VaporView Auto-Population

Instead of dumping thousands of internal Verilator signals or leaving VaporView blank, SilleyPoint ranks every net using AST metadata and waveform transitions.

<p align="center">
  <img src="docs/images/relevant-nets-vaporview.png" alt="Relevant Nets Panel synced with Grouped VaporView Waveform Session" width="100%" />
</p>

- **Structured Wave Groups & Custom Radix**: Automatically builds a `dump.vaporview.json` viewer state organized into **Clocks & Resets**, **Top Module**, **FSM & Control**, **Submodules & Interfaces**, and **Relevant Internals**, with per-signal radix selection (`hex` / `bin` / `dec` / `signed`) right from the Nets panel and persistent **Watch-List** pins across re-runs.
- **Preserves Manual Layout & Respects Auto-Import Setting**: Hand-added VaporView signals remain safe inside **Pinned / Manual** across re-runs, and disabling `silleypoint.autoPopulateNets` reliably keeps custom viewer sessions untouched until you explicitly re-sync.

---

### 4. Failure Diagnostics, Python Traceback Jump & Time-Jump

When verification fails, SilleyPoint surfaces everything needed to debug without grepping through scrollback:

<p align="center">
  <img src="docs/images/console-timejump-diagnostics.png" alt="SilleyPoint Failure Time-Jump, Verilator and Python Traceback Diagnostics, and Console" width="100%" />
</p>

- **Test Result Time-Jump**: Click **Jump @ `<time>ns`** on any failing testcase to move VaporView's marker and zoom window straight to the failing window.
- **Unified Diagnostics**: Both Verilator `%Error` / `%Warning` messages and Python `cocotb` / `pyuvm` traceback lines (`PYTHON_TB`) appear in the Diagnostics panel and VS Code Problems tab—click any item to jump straight to that line in your editor.
- **Run-to-Run Signal & Structural Netlist Diff**: Pin any netlist (`Pin Base`) to compare subsequent Elaborate or Simulation builds structurally (`+NEW`, `~MOD`, `Diff` overlay) alongside signal toggle deltas (`--prev`) to catch missing logic or unexpected activity regressions immediately.
- **Multi-Run Regression Sweeps & Merged Coverage**: Configure cartesian **Testcases × Parameters (`-G`) × Seeds** matrices in Setup; SilleyPoint caches Verilator binaries per parameter set, executes cells cleanly, merges `coverage.dat` via `verilator_coverage --write`, and lets you click **Load** on any matrix row to inspect its schematic and waveform.

---

## How It Works Under the Hood

```mermaid
flowchart LR
    UI["VS Code Webview\n(Setup, Schematic, Nets, Console)"] -->|config & commands| Host["Extension Host (TypeScript)\nPreflight, RTL Parser, Process Control"]
    Host -->|WSL2 / Native Shell| Py["Python Runner (run_sim.py)\nSmart Venv Discovery + ccache Build"]
    Py -->|"-cc --trace-fst / --json-only"| Ver["Verilator + cocotb / pyuvm\ndump.fst + results.xml + design.tree.json"]
    Ver -->|"AST JSON + FST/VCD"| Rust["Rust verif-analyzer\n(wellen + rayon + serde_json)"]
    Rust -->|"analysis.json + dump.vaporview.json"| Host
    Host -->|"loadViewerState + WCP + Live Values"| VV["VaporView Extension\n(Waveform & Cursor Marker API)"]
    Host -->|"ELK Graph Data"| Elk["elkjs Interactive SVG Canvas\n+ Export SVG/PNG"]
```

---

## Quick Start

### Prerequisites

| Tool | Recommended Version | Purpose |
| :--- | :--- | :--- |
| **VS Code** | `>= 1.95.0` | IDE host (installs **VaporView** `Lramseyer.vaporview` automatically via `extensionDependencies`) |
| **Verilator** | `>= 5.020` (Pure-SV/Elaborate), `>= 5.036` (`cocotb 2.x`, `5.054` tested) | RTL linting, AST JSON/XML emission, and FST/VCD simulation |
| **Python + cocotb / pyuvm** | Python `3.10+`, `cocotb >= 2.0`, `pyuvm >= 4.0` | Python testbench execution (`find-libpython` included) |
| **WSL2 (Windows users)** | Ubuntu 22.04 / 24.04 | Executes Linux Verilator & cocotb seamlessly from Windows VS Code |
| **Rust (`cargo`)** | Stable *(optional on x86_64 Linux/WSL2)* | Builds native `verif-analyzer` from `extension/rust/verif-analyzer` on macOS/ARM64 |

> **First-Time Toolchain Setup**: On Windows WSL2, Linux, or macOS, open SilleyPoint in the Activity Bar and click **Install / Repair** inside the **Toolchain Health Doctor** card (or run `Command Palette -> SilleyPoint: Install / Bootstrap RTL Toolchain`). No manual venv path tweaks needed—SilleyPoint auto-discovers `.venv`, `~/verif_venv`, `~/.venv`, and active `python3` installations.

### Try the Included Examples in 30 Seconds

1. Install **SilleyPoint** (from VSIX or Marketplace) alongside **VaporView**.
2. Open the `examples/` folder in VS Code (`File -> Open Folder... -> SilleyPoint/examples`)—featuring **`sample_axi_router`**, **`sample_fifo_uvm`**, **`complex_soc_switch`**, and **`sample_sv_tb`** (Pure SystemVerilog `--binary` + `--coverage`)—**or** open any empty folder and upload your own `.v` / `.sv` RTL sources and `.py` or `.sv` testbenches.
3. Select a project profile (`sample_sv_tb` demonstrates self-checking SV simulation, `--coverage` gutters, 4-state FSM diagram extraction, and 4-lane `Array Fold`; `complex_soc_switch` stresses 19 lazy scopes, structs, and dense logic clustering).
4. Click **Elaborate & Lint** (`☑`) to inspect the schematic immediately—or click **Run Simulation** (`▶`) to run `pyuvm`, `cocotb`, or Pure SV (`--binary`), overlay coverage/heatmaps, and open VaporView.

See [examples/README.md](examples/README.md) for architecture details on all four sample designs.

---

## Configuration Reference

Open VS Code Settings (`Ctrl+,`) and search for **`silleypoint`**:

| Setting | Default | Description |
| :--- | :--- | :--- |
| `silleypoint.wslDistro` | `"Ubuntu"` | WSL2 distro name on Windows hosts. |
| `silleypoint.pythonVenvPath` | `""` *(auto-detect)* | Explicit path to a Python venv containing `cocotb`/`pyuvm`. Leave blank to auto-detect workspace `.venv`, `~/verif_venv`, `~/.venv`, or `PATH`. |
| `silleypoint.verilatorBin` | `"verilator"` | Verilator binary name or absolute path inside WSL2/Linux/macOS. |
| `silleypoint.defaultTraceFormat` | `"fst"` | Default trace format (`"fst"` or `"vcd"`). |
| `silleypoint.autoOpenVaporView` | `true` | Automatically open/reload VaporView when simulation finishes. |
| `silleypoint.autoPopulateNets` | `true` | Automatically import grouped relevant DUT nets into VaporView. |
| `silleypoint.preserveCustomNets` | `true` | Keep hand-added VaporView signals inside **Pinned / Manual** across re-runs. |
| `silleypoint.maxSignals` | `40` | Soft cap (`5`–`300`) for automatic VaporView netlist population. |
| `silleypoint.simulationTimeoutSec` | `120` | Hard simulation timeout in seconds (`0` disables timeout). |
| `silleypoint.traceStructs` | `true` | Pass `--trace-structs` to Verilator for packed struct and enum visibility. |
| `silleypoint.traceDepth` | `0` | Limit Verilator waveform trace hierarchy depth (`0` = unlimited). |
| `silleypoint.traceMaxArray` | `0` | Limit maximum unpacked array elements traced (`0` = default). |
| `silleypoint.enableTiming` | `false` | Pass `--timing` for delay-containing SystemVerilog (`#`, `wait`, `fork`). |
| `silleypoint.defaultSimMode` | `"auto"` | Default testbench runner mode (`"auto"`, `"python"`, or `"sv_binary"`). |
| `silleypoint.enableCoverage` | `false` | Collect Verilator line/toggle/branch/SVA coverage (`--coverage`) and overlay results. |
| `silleypoint.coverageGutter` | `true` | Highlight covered/uncovered RTL lines and coverpoints directly in VS Code editor gutters. |
| `silleypoint.enableAssertions` | `true` | Enable SystemVerilog assertions (`--assert`) and SVA/covergroup tracking in Verilator builds. |
| `silleypoint.playbackIntervalMs` | `350` | Clock-edge step delay (`80`–`3000` ms) when playing schematic live values across simulation time. |
| `silleypoint.verilatorThreads` | `0` | Verilator simulation thread count (`--threads N` for Pure-SV builds; `0` = single-threaded default). |
| `silleypoint.traceOnFailOnly` | `false` | Run regression sweeps without waveforms first, automatically re-running only failed cells with tracing enabled. |
| `silleypoint.maxRenderedSignals` | `500` | Initial paginated row limit in the Nets & Watch panel before clicking **Load More**. |

---

## Repository Structure

```text
SilleyPoint/
├── .github/workflows/ci.yml           # Rust cargo tests, TypeScript checks, VSIX check, Ubuntu runner check
├── docs/images/                       # Brand logo & README screenshots
├── examples/
│   ├── README.md                      # Walkthrough of sample designs & testbenches
│   ├── sample_fifo_uvm/               # Parameterized Sync FIFO + pyuvm scoreboard verification
│   ├── sample_axi_router/             # Dual-lane AXI-Stream Router + package + SV interface + FSM arbiter
│   ├── complex_soc_switch/            # Multi-lane SoC stress benchmark (generates, structs, non-ANSI .v, dense LUT)
│   ├── riscv_6stage_pipeline/         # 6-stage RV32I CPU with forwarding, hazard stalling & .hex program image
│   └── sample_sv_tb/                  # Pure SystemVerilog --binary + --coverage arbiter, FSM & Array Fold example
├── extension/
│   ├── media/                         # Webview UI (HTML/JS/CSS), codicons, ELK bundle & PNG/SVG icons
│   ├── resources/
│   │   ├── demos/                     # Clean bundled copies of built-in quickstart demos
│   │   ├── run_sim.py                 # Verilator + cocotb/pyuvm execution & Doctor/Elaborate orchestrator
│   │   └── setup_toolchain.sh         # One-click WSL2 / Linux / macOS toolchain bootstrap
│   ├── rust/verif-analyzer/           # Native Rust AST + FST/VCD analyzer crate (wellen + rayon)
│   └── src/                           # VS Code extension host TypeScript implementation
├── CHANGELOG.md
├── CONTRIBUTING.md
└── LICENSE                            # MIT
```

---

## Roadmap (Toward RTL-to-GDS)

SilleyPoint `v0.5` brings **Large-SoC Engine Scaling** (`verif-analyzer 0.5.0`, lazy `cross_traces.json`, deep-RAM sampling, bounded async scanning, Canvas LOD, paginated Nets/Trees), **`$readmemh` `.hex`/`.mem` Data Staging**, **Live `@cursor` Watch & Register-File / Memory Array Inspector**, **1-Click Scope Wave Groups**, **`--threads N` + Plusargs**, **Trace-on-Fail-Only Regressions**, and the **6-Stage Pipelined RV32I Core** benchmark. Planned next milestones toward RTL-to-GDS include:

- **v0.6**: Yosys synthesis & pre-PnR gate-level schematic preview inside the Workbench tab.
- **v0.7**: OpenLane / OpenROAD RTL-to-GDSII run profiles, PPA metrics tracking, and timing critical-path visualization.

---

## Contributing & License

Contributions, bug reports, and new example designs are welcome—see [CONTRIBUTING.md](CONTRIBUTING.md).

Released under the [MIT License](LICENSE). Built on top of [Verilator](https://verilator.org/), [cocotb](https://www.cocotb.org/), [pyuvm](https://github.com/pyuvm/pyuvm), [wellen](https://github.com/ekiwi/wellen), [elkjs](https://github.com/kieler/elkjs), and [VaporView](https://marketplace.visualstudio.com/items?itemName=Lramseyer.vaporview).
