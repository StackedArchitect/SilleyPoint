<div align="center">
  <img src="docs/images/logo.png" alt="SilleyPoint Logo" width="128" height="128" />
  <h1>SilleyPoint</h1>
  <p><strong>Zero-CLI RTL Verification Studio, Block Schematics, and Grouped VaporView Waveforms inside VS Code</strong></p>
  <p>
    <a href="https://github.com/StackedArchitect/SilleyPoint/actions/workflows/ci.yml"><img src="https://img.shields.io/badge/CI-Rust%20%2B%20TypeScript-blue?style=flat-square" alt="CI Status" /></a>
    <img src="https://img.shields.io/badge/version-0.7.0-teal?style=flat-square" alt="Version 0.7.0" />
    <img src="https://img.shields.io/badge/Verilator-%3E%3D5.020%20(5.054%20tested)-orange?style=flat-square" alt="Verilator" />
    <img src="https://img.shields.io/badge/cocotb%20%2B%20pyuvm%20%2B%20SV%20--binary-purple?style=flat-square" alt="cocotb pyuvm and SystemVerilog" />
    <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="MIT License" />
  </p>
</div>

**SilleyPoint** brings a complete SystemVerilog verification studio directly into your VS Code workspace—whether you are opening a freshly cloned IP block, a multi-module SoC with `.f`/`.vc` filelists, or a blank scratch directory with uploaded `.sv` / `.py` files.

Point SilleyPoint at any RTL codebase, choose **SV (`verilator --binary --assert`)** or **Python (`cocotb` / `pyuvm`)**, and press **Run**. Native Rust tools (`verif-analyzer`, powered by `rayon` + `wellen`) index modules, analyze AST hierarchy and coverage, extract interactive ELK schematics with live `@cursor` values, and auto-populate **VaporView** with clean, grouped DUT waveforms—all without terminal boilerplate or hand-written `Makefile`s.

<p align="center">
  <img src="docs/images/workbench-riscv-6stage.png" alt="SilleyPoint Split Workbench showing the 6-stage RISC-V processor setup, coverage tree, time-scrubber, and interactive ELK block schematic" width="100%" />
</p>

---

## Why SilleyPoint?

Most RTL verification setups scatter your attention across shell Makefiles, raw build logs, unindexed netlists, and waveform viewers that open blank after every run.

SilleyPoint unifies the entire loop inside VS Code:

- **Works Seamlessly in Any RTL Codebase**: Drop files straight from VS Code Explorer or your desktop, upload `.py` (`cocotb` / `pyuvm`) or `.sv`/`.v` (`--binary`) testbenches, load `.f`/`.vc` filelists (`$(VAR)` expansion + `$readmemh` `.hex`/`.mem` staging), switch cleanly between isolated project profiles, and auto-detect the deepest DUT Top Module + submodule hierarchy (`Top -> Submodule -> Sub-submodule`).
- **Streamlined Studio UI**: Minimal top toolbar with live progress bar, one-click segmented **`Auto | SV | Python`** runner switcher, isolated **RTL Design** vs **Verification & Testbench** lists, collapsible **Tools OK** health chip, and clean accordions for Verilator flags & multi-seed regressions.
- **Rust-Accelerated Pre-Scan, AST, Lint & Waveform Engine**: `verif-analyzer 0.7.0` indexes large RTL/TB trees in parallel with `rayon`, overlaps AST extraction with parallel `ccache` C++ builds, maps `verilator --lint-only -Wall` + AST hazards onto every module/submodule block (**Full Hier** default + click-to-drill **Lint Summary** table), parses `coverage.dat` (including `covergroup` and SVA `cover property`), and ranks signals into structured **VaporView** groups while keeping manual signals safe in **Pinned / Manual**.
- **Deep Interactive Debug**: Explore **Full Hier / Inline Auto / +1 / +2 / Flat** compound hierarchy schematics (**Detailed RTL** & **Structural** with stage registers preserved), **Pause/Resume** (`SIGSTOP`/`SIGCONT`) on active jobs, serialized **Time-Scrubber** Play/Pause playback synced with VaporView, **Toggle Heatmaps**, **CDC** badges, **Pin Base** structural diffs, async **FSM Diagrams**, **Cross-Hierarchy Traces**, **Array Fold**, **Register-File / Memory Array Inspector**, inline **Coverage & Coverpoint Gutters**, bidirectional **VaporView -> Schematic** selection, SVG/PNG export, and clickable **Time-Jump** failures.

---

## Core Capabilities & Walkthrough

### 1. Streamlined Setup, Testbench Upload & Project Isolation

Open any Verilog/SystemVerilog repository—or drag and drop local `.sv`, `.v`, `.svh`, `.vh`, `.f`/`.vc`, `.py`, and `.hex`/`.mem` files from VS Code Explorer or your computer. SilleyPoint classifies `PKG`, `IF`, `RTL`, `TOP`, `MEM`, and testbenches automatically into clean scoped lists and keeps every profile's files, DUT top, and testbench settings strictly isolated.

<p align="center">
  <img src="docs/images/setup-studio.png" alt="SilleyPoint v0.6 Streamlined Setup panel showing DUT Top hierarchy tree, RTL Design sources, mem/hazard_suite.hex staging, and segmented SystemVerilog/Python Verification panel" width="440" />
</p>

- **Effortless Dual-Flow Verification (`Auto | SV | Python`)**:
  - Uploading or dropping a `.py` testbench stages it cleanly, parses `@cocotb.test` / `@pyuvm.test` targets, and activates **Python (`cocotb` / `pyuvm`)**.
  - Uploading, dropping, or right-clicking an SV testbench (`tb_*.sv` or custom `*_verify.sv`) stages it into `tb/` cleanly, populates **SV Testbench Top Module**, and runs **`verilator --binary --assert`** (automatically attaching FST/VCD capture if `$dumpfile` is omitted).
- **Dependency-Aware Compile Ordering & Pruning**: Automatically orders `package -> interface -> rtl`, optionally excludes uninstantiated files outside the active hierarchy (`Compile reachable hierarchy only`), and surfaces right-click actions (`Set as DUT Top Module`, `Run as SV Testbench Top`, `Open RTL`).
- **Reliable Toolchain Doctor & Cold-WSL Boot**: Automatically discovers project `.venv`, `~/verif_venv`, `~/.venv`, and system Python interpreters—including automatic venv re-execution inside `run_sim.py`—with one-click **Install / Repair** (`setup_toolchain.sh`).
- **Starter Testbench Generator**: Click the sparkle icon (`✨`) or **New** to scaffold a runnable `pyuvm` (`uvm_env`/`driver`/`monitor`/`scoreboard`), `cocotb`, or `SystemVerilog (--binary)` testbench from detected DUT ports.

---

### 2. Interactive Block Schematic, Toggle Heatmap & Live Cursor Values

Click **Elaborate & Lint** (`☑`) for fast cached AST extraction (`design.tree.json`) without running simulation, or click **Run** to overlay live toggle heatmaps, Verilator code coverage, and live signal values directly onto your design schematic.

<p align="center">
  <img src="docs/images/schematic-heatmap-live.png" alt="Complex SoC Switch Schematic showing Toggle Heatmap, folded gen_lane[0..3] Array Fold block, packed struct bundle pins, clock-edge time scrubber, and minimap" width="100%" />
</p>

- **Full SystemVerilog Construct Fidelity**: Walks nested `generate for` / `generate if` scopes, unpacks packed `struct` fields (`in_flit.valid`, `in_flit.payload`), resolves bidirectional whole-vector <-> slice drivers (`bus` <-> `bus[7:0]`), shows constant tie-off pills (`1'b0`), collapses interface/struct pins (`Bundles`), folds generate arrays (`Array Fold`), and groups dense combinational clouds into inspectable `logic_cluster` nodes.
- **Worker-Backed Layout, Cone Isolation & Time-Scrubber**: Executes ELK routing inside a Web Worker (`elk-worker.min.js`) with **Fan-In / Fan-Out** cone tracing, **Clk Stubs**, **Minimap** navigation, lazy on-demand `sim_out/scopes/` loading, **`Ctrl+K` Quick-Find**, synchronized **Clock-Edge Scrubber** playback, **Memory / Register-File Inspector**, and **SVG / @2x PNG** export.

---

### 3. Grouped Relevant Nets & VaporView Auto-Population

`verif-analyzer` scores signals across AST structure, clocks, resets, enum FSM states, interfaces, and waveform toggle counts (`wellen`) so VaporView opens cleanly organized instead of dumping unsorted Verilator internals.

<p align="center">
  <img src="docs/images/relevant-nets-vaporview.png" alt="Relevant Nets panel with Sticky Live @cursor Watch chips, Clocks/FSM categories, per-signal radix overrides, and 1-click VaporView sync" width="460" />
</p>

- **Structured Groups & Live Watch**: Organizes waves into **Clocks & Resets**, **Top Module**, **FSM & Control**, **Submodules & Interfaces**, and **Relevant Internals**, keeps pinned watch signals inside the sticky **Live `@cursor` Watch** bar and **Pinned / Manual** group, supports per-signal radix switching (`hex` / `bin` / `dec` / `signed`), and pushes entire schematic scopes via **+ Wave Group** (`+W`).

---

### 4. Test Results, Coverage Breakdown, Diagnostics & Time-Jump

Debug failing tests or coverage gaps in seconds directly inside the Console tab and editor gutters:

<p align="center">
  <img src="docs/images/console-timejump-diagnostics.png" alt="SilleyPoint Console showing PASS testcase Time-Jump buttons and Verilator Line, Toggle, Branch, and SVA Coverage breakdown" width="460" />
</p>

- **Time-Jump & Unified Diagnostics**: Click **Jump @ `<time>ns`** on any test result to move VaporView's marker directly to that testcase's window. Verilator `%Error`/`%Warning` diagnostics and Python `cocotb`/`pyuvm` tracebacks populate VS Code's Problems view and Console with click-to-line navigation.
- **Coverage Overlays & Editor Gutters**: Displays Line, Toggle, Branch, and **SVA / Covergroup (`v_user/*`)** coverage bars per file (distinguishing executable lines from pure structural wrappers), highlights covered/uncovered RTL lines in editor gutters, and supports multi-seed / multi-parameter **Regression Matrix** sweeps with shared Verilator build caching and merged `coverage.dat`.

---

## Architecture Overview

```mermaid
flowchart LR
    UI["VS Code Webview\n(Streamlined Studio Setup, Schematic, Nets, Console)"] -->|config & actions| Host["Extension Host (TypeScript)\nPreset Isolation, Preflight, RTL/TB Manager"]
    Host -->|"--scan (parallel rayon pre-scan)"| RustScan["verif-analyzer 0.6.1\nParallel SV/V/PY/Filelist Indexer"]
    Host -->|WSL2 / Native Shell| Py["Python Runner (run_sim.py)\nAuto-Venv Re-exec, .verif_elab_sig Cache, ccache Build"]
    Py -->|"-cc / --binary --trace-fst / --coverage"| Ver["Verilator + cocotb / pyuvm\ndump.fst + coverage.dat + results.xml + design.tree.json"]
    Ver -->|"AST + FST/VCD + cov"| Rust["verif-analyzer 0.6.1\n(wellen + rayon + serde_json)"]
    Rust -->|"analysis.json + scopes/ + dump.vaporview.json"| Host
    Host -->|"loadViewerState + WCP + Live Values"| VV["VaporView Extension\n(Waveform & Cursor Marker API)"]
    Host -->|"ELK Worker Layout"| Elk["elkjs Interactive SVG Canvas\n+ Export SVG/PNG"]
```

---

## Quick Start

### Prerequisites

| Tool | Recommended Version | Purpose |
| :--- | :--- | :--- |
| **VS Code** | `>= 1.95.0` | IDE host (installs **VaporView** `Lramseyer.vaporview` automatically via `extensionDependencies`) |
| **Verilator** | `>= 5.020` (Pure-SV/Elaborate), `>= 5.036` (`cocotb 2.x`, `5.054` tested) | RTL linting, AST JSON/XML emission, `--binary` & VPI simulation, coverage |
| **Python + cocotb / pyuvm** | Python `3.10+`, `cocotb >= 2.0`, `pyuvm >= 4.0` | Python testbench execution (`find-libpython` included) |
| **WSL2 (Windows hosts)** | Ubuntu 22.04 / 24.04 | Executes Linux Verilator & Python verification seamlessly from Windows VS Code |
| **Rust (`cargo`)** | Stable *(pre-bundled on x86_64 Linux/WSL2)* | Builds `verif-analyzer` from `extension/rust/verif-analyzer` on macOS/ARM64 |

> **One-Click Toolchain Bootstrap**: Open the **SilleyPoint** sidebar, click the **Tools** chip in the top-right header, and click **Install / Repair** if anything is missing (`setup_toolchain.sh` configures Verilator dependencies, Python venv, `cocotb`, `pyuvm`, `ccache`, and `verif-analyzer`).

### Running the Included Examples or Your Own Codebase

1. Install **SilleyPoint** alongside **VaporView**.
2. Open **any RTL repository**—or open `SilleyPoint/examples/` to explore all 5 built-in benchmarks (**`sample_fifo_uvm`**, **`sample_axi_router`**, **`complex_soc_switch`**, **`sample_sv_tb`**, and **`riscv_6stage_pipeline`**).
3. Switch flows seamlessly with the **`Auto | SV | Python`** pill switcher, drag/upload `.sv` or `.py` testbenches if adding your own checks, click **Elaborate** (`☑`) to inspect the schematic immediately, or click **Run** to execute verification and inspect grouped waveforms.

See [examples/README.md](examples/README.md) for architecture details on all five sample designs.

---

## Configuration Reference

Open VS Code Settings (`Ctrl+,`) and search for **`silleypoint`**:

| Setting | Default | Description |
| :--- | :--- | :--- |
| `silleypoint.wslDistro` | `"Ubuntu"` | WSL2 distro name on Windows hosts. |
| `silleypoint.pythonVenvPath` | `""` *(auto-detect)* | Explicit Python venv path containing `cocotb`/`pyuvm`. Leave blank to auto-detect project `.venv`, `~/verif_venv`, `~/.venv`, or `PATH`. |
| `silleypoint.verilatorBin` | `"verilator"` | Verilator binary name or absolute path inside WSL2/Linux/macOS. |
| `silleypoint.defaultTraceFormat` | `"fst"` | Default trace format (`"fst"` or `"vcd"`). |
| `silleypoint.autoOpenVaporView` | `true` | Automatically open/reload VaporView after simulation finishes. |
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
| `silleypoint.traceOnFailOnly` | `false` | Run regression sweeps without waveforms first, re-running only failed cells with tracing enabled. |
| `silleypoint.maxRenderedSignals` | `500` | Initial paginated row limit in the Nets & Watch panel before clicking **Load More**. |

---

## Repository Structure

```text
SilleyPoint/
├── .github/workflows/ci.yml           # Rust cargo tests, TypeScript checks, VSIX check, Ubuntu runner E2E
├── docs/images/                       # Brand logo & v0.6 Studio screenshots
├── examples/
│   ├── README.md                      # Walkthrough of all 5 sample designs & testbenches
│   ├── sample_fifo_uvm/               # Parameterized Sync FIFO + pyuvm scoreboard verification
│   ├── sample_axi_router/             # Dual-lane AXI-Stream Router + package + SV interface + FSM arbiter
│   ├── complex_soc_switch/            # Multi-lane SoC stress benchmark (generates, structs, non-ANSI .v, dense LUT)
│   ├── sample_sv_tb/                  # Pure SystemVerilog --binary + --coverage arbiter, FSM & Array Fold example
│   └── riscv_6stage_pipeline/         # 6-stage RV32I CPU with forwarding, hazard stalling & .hex program image
├── extension/
│   ├── media/                         # Streamlined Studio UI (webview.js/css), ELK bundle & icons
│   ├── resources/
│   │   ├── demos/                     # Clean bundled demo sources
│   │   ├── run_sim.py                 # Verilator + cocotb/pyuvm orchestrator, auto-venv re-exec & AST cache
│   │   └── setup_toolchain.sh         # One-click WSL2 / Linux / macOS toolchain bootstrap
│   ├── rust/verif-analyzer/           # Native Rust --scan indexer + AST + FST/VCD analyzer (rayon + wellen)
│   ├── src/                           # VS Code extension host TypeScript implementation
│   └── test/                          # v0.2–v0.6 TypeScript test suites
├── CHANGELOG.md
├── CONTRIBUTING.md
└── LICENSE                            # MIT
```

---

## Roadmap (Toward RTL-to-GDS)

SilleyPoint `v0.6.1` delivers Vivado-style **Inline Compound Hierarchy Schematics** (with preserved pipeline stage registers in Structural mode), **Consecutive Multi-Project & Preset Isolation**, **Reliable VaporView Import & Sync**, **Streamlined Studio UI**, **Rust Parallel Workspace Pre-Scan (`verif-analyzer --scan`)**, and **Cold-WSL Auto-Venv Doctor Repair**. Next milestones on the RTL-to-GDS roadmap:

- **v0.7**: Yosys synthesis & pre-PnR gate-level schematic preview inside the Workbench tab.
- **v0.8**: OpenLane / OpenROAD RTL-to-GDSII run profiles, PPA metrics tracking, and timing critical-path visualization.
