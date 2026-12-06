<div align="center">
  <img src="docs/images/logo.png" alt="SilleyPoint Logo" width="128" height="128" />
  <h1>SilleyPoint</h1>
  <p><strong>Zero-CLI RTL Simulation, Block Schematics, and Smart VaporView Waveforms inside VS Code</strong></p>
  <p>
    <a href="https://github.com/StackedArchitect/SilleyPoint/actions/workflows/ci.yml"><img src="https://img.shields.io/badge/CI-Rust%20%2B%20TypeScript-blue?style=flat-square" alt="CI Status" /></a>
    <img src="https://img.shields.io/badge/version-0.1.0-teal?style=flat-square" alt="Version 0.1.0" />
    <img src="https://img.shields.io/badge/Verilator-%3E%3D5.036%20(5.054%20tested)-orange?style=flat-square" alt="Verilator" />
    <img src="https://img.shields.io/badge/cocotb%20%2B%20pyuvm-2.x%20%2F%205.x-purple?style=flat-square" alt="cocotb and pyuvm" />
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

- **No CLI Required**: Manage RTL sources, `+incdir+`, `-D`/`-G` overrides, `.f` filelists, testcases, and builds purely from the UI.
- **No Empty Waveforms**: A compiled Rust binary (`verif-analyzer`, powered by `wellen` + `rayon`) scores your design's signals and loads them into **VaporView** grouped by *Clocks & Resets*, *Top Module*, *FSM & Control*, and *Submodules & Interfaces*—while keeping your hand-picked debug signals safe in a **Pinned / Manual** group across re-runs.
- **No Blind Log Hunting**: View interactive ELK block schematics directly in VS Code, overlay live cursor values from VaporView onto pins and wires, export schematics to SVG/PNG, and jump from failing `pyuvm` assertions straight to the failure timestamp and failing Python/SystemVerilog line.

---

## Core Capabilities & Walkthrough

### 1. Project Setup, PC File Upload & Toolchain Health Doctor

Open any RTL folder—or an empty folder to upload local `.v` / `.sv` / `.svh` / `.py` / `.f` files via drag-and-drop or load one of the built-in demo projects (**AXI Stream Router** or **Sync FIFO UVM**).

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

- **Complex SystemVerilog AST Support**: Connects `interface` modport bundles (`merge_if`), unpacked arrays and sliced ports across `generate` loops (`gen_lanes[0]`, `gen_lanes[1]`), folds trivial alias assignments, and clusters datapath/combinational expressions cleanly.
- **Two Abstraction Levels**: Switch instantaneously between **Detailed RTL** (`always_ff`, `always_comb`, `FSM`, continuous assigns, submodules, interfaces) and **Structural** (top ports, submodules, and interfaces only).
- **Toggle Activity Heatmap**: Color-codes blocks and wires logarithmically by transition count from `.fst`/`.vcd` data, with dashed styling on zero-toggle dead paths.
- **Live Cursor Back-Annotation**: Scrub the cursor anywhere inside VaporView (`onDidSetMarker`) and watch pin/wire values update live across the schematic (`@ 180ns`, `16'hA401`).
- **One-Click Diagram Export**: Export the full schematic canvas as a standalone **SVG** vector diagram or `@2x` Retina **PNG** for design reviews and pull requests.

---

### 3. Grouped Relevant Nets & VaporView Auto-Population

Instead of dumping thousands of internal Verilator signals or leaving VaporView blank, SilleyPoint ranks every net using AST metadata and waveform transitions.

<p align="center">
  <img src="docs/images/relevant-nets-vaporview.png" alt="Relevant Nets Panel synced with Grouped VaporView Waveform Session" width="100%" />
</p>

- **Structured Wave Groups**: Automatically builds a `dump.vaporview.json` viewer state organized into:
  1. **Clocks & Resets** (always preserved and placed first)
  2. **Top Module (`<top>`)** primary handshakes and datapath ports
  3. **FSM & Control** state registers, valids, grants, and flags
  4. **Submodules & Interfaces** key child-hierarchy boundaries and `interface` channels
  5. **Relevant Internals** active multi-toggle registers/wires (filtering giant memories unless inspected)
- **Preserves Your Debug Layout**: Any signals you manually add inside VaporView are automatically retained in a **Pinned / Manual** group when you fix RTL and re-run tests.

---

### 4. Failure Diagnostics, Python Traceback Jump & Time-Jump

When verification fails, SilleyPoint surfaces everything needed to debug without grepping through scrollback:

<p align="center">
  <img src="docs/images/console-timejump-diagnostics.png" alt="SilleyPoint Failure Time-Jump, Verilator and Python Traceback Diagnostics, and Console" width="100%" />
</p>

- **Test Result Time-Jump**: Click **Jump @ `<time>ns`** on any failing testcase to move VaporView's marker and zoom window straight to the failing window.
- **Unified Diagnostics**: Both Verilator `%Error` / `%Warning` messages and Python `cocotb` / `pyuvm` traceback lines (`PYTHON_TB`) appear in the Diagnostics panel and VS Code Problems tab—click any item to jump straight to that line in your editor.
- **Run-to-Run Signal Diff**: Compare toggle activity across consecutive runs (`--prev`) to catch newly dead logic or unexpected bus activity regressions immediately.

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
| **Verilator** | `>= 5.036` (`5.054` tested) | RTL linting, `--json-only` AST emission, and FST/VCD simulation |
| **Python + cocotb / pyuvm** | Python `3.10+`, `cocotb >= 2.0`, `pyuvm >= 4.0` | Python testbench execution (`find-libpython` included) |
| **WSL2 (Windows users)** | Ubuntu 22.04 / 24.04 | Executes Linux Verilator & cocotb seamlessly from Windows VS Code |
| **Rust (`cargo`)** | Stable *(optional on x86_64 Linux/WSL2)* | Builds native `verif-analyzer` from `extension/rust/verif-analyzer` on macOS/ARM64 |

> **First-Time Toolchain Setup**: On Windows WSL2, Linux, or macOS, open SilleyPoint in the Activity Bar and click **Install / Repair** inside the **Toolchain Health Doctor** card (or run `Command Palette -> SilleyPoint: Install / Bootstrap RTL Toolchain`). No manual venv path tweaks needed—SilleyPoint auto-discovers `.venv`, `~/verif_venv`, `~/.venv`, and active `python3` installations.

### Try the Included Examples in 30 Seconds

1. Install **SilleyPoint** (from VSIX or Marketplace) alongside **VaporView**.
2. Open the `examples/` folder in VS Code (`File -> Open Folder... -> SilleyPoint/examples`), **or** open any empty folder and click **Load AXI Router Demo** in the Setup panel.
3. Select either **`sample_axi_router`** or **`sample_fifo_uvm`** in **Project Profile**.
4. Click **Elaborate & Lint** (`☑`) to inspect the schematic immediately—or click **Run Simulation** (`▶`) to run the `pyuvm` regression, generate `dump.fst`, render the interactive schematic, and populate VaporView.

See [examples/README.md](examples/README.md) for architecture details on both sample designs.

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
| `silleypoint.enableTiming` | `false` | Pass `--timing` for delay-containing SystemVerilog (`#`, `wait`, `fork`). |

---

## Repository Structure

```text
SilleyPoint/
├── .github/workflows/ci.yml           # Rust cargo tests, TypeScript checks, VSIX check, Ubuntu runner check
├── docs/images/                       # Brand logo & README screenshots
├── examples/
│   ├── README.md                      # Walkthrough of sample designs & testbenches
│   ├── sample_fifo_uvm/               # Parameterized Sync FIFO + pyuvm scoreboard verification
│   └── sample_axi_router/             # Dual-lane AXI-Stream Router + package + SV interface + FSM arbiter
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

SilleyPoint `v0.1` focuses on fast pre-silicon RTL linting, verification, structural introspection, and waveform synchronization. Planned milestones include:

- **v0.2**: Pure SystemVerilog self-checking testbench execution (`verilator --binary`) without requiring Python, plus Verilator toggle/line coverage badges right in the Schematic tree.
- **v0.3**: Yosys synthesis & pre-PnR gate-level schematic preview inside the Workbench tab.
- **v0.4**: OpenLane / OpenROAD RTL-to-GDSII run profiles, PPA metrics tracking, and timing critical-path visualization.

---

## Contributing & License

Contributions, bug reports, and new example designs are welcome—see [CONTRIBUTING.md](CONTRIBUTING.md).

Released under the [MIT License](LICENSE). Built on top of [Verilator](https://verilator.org/), [cocotb](https://www.cocotb.org/), [pyuvm](https://github.com/pyuvm/pyuvm), [wellen](https://github.com/ekiwi/wellen), [elkjs](https://github.com/kieler/elkjs), and [VaporView](https://marketplace.visualstudio.com/items?itemName=Lramseyer.vaporview).
