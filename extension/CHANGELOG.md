# Changelog

All notable changes to **SilleyPoint** are documented in this file.

## [0.7.0] - 2026-12-20

- **Dual Pause/Play & Process-Group Pause/Resume**: Fixed the Schematic time-scrubber Play/Pause loop (serialized async stepping, VaporView self-echo suppression, `units` passed to `queryValuesAtTime`, clean stops at end-of-trace/tab switch/project switch) and added real `SIGSTOP`/`SIGCONT` simulation Run Pause/Resume (`#btnPauseRun`, active child `proc.pid` PGID tracking in `run_sim.py`).
- **Detailed Block-Level Schematic Lint (`lint.rs`, `run_sim.py`, `schematicRenderer.ts`)**: Defaulted hierarchy view to **Full Hier** (all modules & submodules expanded inline with scalable 320-node budget), mapped full `verilator --lint-only -Wall` diagnostics onto module/submodule blocks alongside raised AST hazard caps (16/node), rolled up subtree counts (`E/W/L/U/MDrv/CDC/Dead`), and added a click-to-drill **Block-Level Module & Lint Summary** table (`#btnLintMatrix`).
- **Build Speedups & External IP Hardening**: Fixed un-ccached `--binary` double compilation (using `--cc --exe --main` + parallel `make -j{jobs} OBJCACHE=ccache`), overlapped `--json-only` AST export in parallel with C++ compilation, eliminated duplicate `--timing` flags, added `silleypoint.bboxUnsupported` (`--bbox-sys --bbox-unsup`) for large FPGA/RF IP cores, raised drag-drop cap (`64 -> 512`), added `.vc` filelist dialog filter, and improved preset isolation across switching.
- **Pre-Launch Portability & Baseline Update**: Added platform/arch-aware `verif-analyzer` binary lookup (`darwin`/`linux`/`win32`), upgraded `examples/riscv_6stage_pipeline/` to pure IEEE 1364-2001 Verilog RV32I + Zicsr + M-mode Trap/ISR with dual lock-step SV & `pyuvm`/`cocotb` testbenches, and updated docs for `v0.7.0`.

## [0.6.1] - 2026-12-18

- **Vivado-Style Inline Hierarchy & Pipeline Register Routing (`schematicRenderer.ts`, `verif-analyzer 0.6.1`)**: Render nested sub-instances and sequential registers inline inside framed compound containers (`Inline Auto / +1 / +2 / Flat`) with `[+]`/`[-]` toggles, preserve `always_ff`/`always_latch`/`fsm` registers in **Structural** mode, split independent `always_comb` paths in `ast.rs`, fix sibling ELK port-ID collisions (`makeElkPortId`), and prevent overlapping staircase wire labels.
- **Consecutive Multi-Project Schematic & Viewport Fit Fix**: Reset `activeScopeId`, hierarchy expansion state, and `sim_out`/`sim_build` target metadata cleanly across consecutive projects (`viewProvider.ts`, `webview.js`, `run_sim.py`), match the active Top Module scope automatically, and prevent stale async ELK overwrites / 0x0 hidden-tab scale collapses.
- **Waveform Import & Sync to VaporView / Sync Nets Fix (`vaporviewBridge.ts`, `vaporview_session.rs`)**: Fixed `"1PicoSeconds"` time unit formatting, wait for VaporView's async `loadViewerState` WASM netlist population (`getViewerState` polling + WCP/API fallbacks), eliminate false `"synced"` states, and keep **Sync Nets** enabled cleanly via `latestWaveformPath`.
- **Zero Hardcoding**: Removed hardcoded ISA register ABI names from the Memory / Array Inspector so schematics, waveforms, and array views remain design-agnostic.

## [0.6.0] - 2026-12-17

- **Streamlined Studio UI**: Replaced stacked toolbar/stepper clutter with a sleek single-row Studio header, 2px progress bar, collapsible **Tools OK** health chip, segmented **`Auto | SV | Python`** runner switcher, separated **RTL Design** vs **Verification & Testbench** lists, and clean Build & Regression accordions.
- **Rust Parallel Workspace Pre-Scan & AST Caching (`verif-analyzer 0.6.0`, `run_sim.py`)**: Added multi-threaded `--scan <DIR>` RTL/TB/filelist indexing (`scanner.rs`) and `.verif_elab_sig` caching to skip unchanged Verilator AST elaborations.
- **Fixed Testbench Upload, Explorer Drag-Drop & Preset Isolation**: Scoped external/hidden/custom-TB files and saved configs cleanly per project preset, staged uploaded SV testbenches to `tb/` with automatic runner switching (including non-`tb_` custom module names), fixed `×` file unlinking across rescans, and added `vnd.code.uri-list` / `text/uri-list` VS Code Explorer drop support.
- **Fixed Cold-WSL Doctor & Auto-Venv Re-exec**: Raised WSL probe timeouts with fast venv detection, stopped caching failed Doctor reports, added `_ensure_venv_python()` automatic venv re-execution in `run_sim.py`, fixed unclosed card HTML around Regression Sweep Matrix, and fixed Console structural-wrapper coverage pills (`Tgl %` / `N/A`).

## [0.5.0] - 2026-12-14

- **Large-SoC Scaling & Engine Speedups (`verif-analyzer` `0.5.0`)**: Fixed sequential/reset `structural_edges` explosion, offloaded >40 `cross_traces` to lazy `cross_traces.json`, added deep-RAM (`>64` words) boundary sampling, raised caps (`5,000` nets / `10,000` `Ctrl+K` entries), compact JSON serialization (~6x smaller `analysis.json`), bounded async scanning & LRU parse cache, and `--threads N` Verilator support (`silleypoint.verilatorThreads`).
- **Data Files (`$readmemh`), Plusargs & Trace-on-Fail Sweeps**: Stage `.hex`/`.mem`/`.bin`/`.dat` images via Setup **+ Data**, drag-and-drop, `.f` filelists (`$(VAR)`/`${VAR}` expansion), or `$readmemh` Quick-Fix; set runtime **Plusargs** in Setup; run ultra-fast **Trace failed cells only** (`silleypoint.traceOnFailOnly`) regressions.
- **Schematic LOD, Pagination, Watch & Array Inspector**: Added zoom/edge-count Canvas LOD, paginated Nets (`silleypoint.maxRenderedSignals`), auto-collapsed deep Hierarchy Trees, **1-click `+ Wave Group`**, Live `@cursor` Watch strip, and **Register-File / Memory Array Inspector** (`x0`..`x31` ABI decoding), plus `examples/riscv_6stage_pipeline/` benchmark.

## [0.4.0] - 2026-12-13

- **Multi-Run Regression Matrix & Merged Coverage**: Sweep cartesian `Testcases x -G Parameters x Seeds` matrices from Setup (reusing compiled Verilator binaries per parameter set), merge `coverage.dat` across cells (`verilator_coverage --write`), and load any cell's schematic & waveform with one click.
- **Cross-Hierarchy Tracing, CDC Badges & Netlist Diff**: Trace net drivers/loads across submodule boundaries with clickable scope jumps, inspect highlighted Clock-Domain Crossing (`CDC`) wires & hazards, and pin netlist baselines (`Pin Base` / `Diff` overlay) across Elaborate and Sim runs.
- **Schematic Time-Scrubber & ELK FSM Diagrams**: Scrub clock edges and play live cursor values directly from the Schematic toolbar in sync with VaporView, and open Web-Worker ELK-routed FSM diagrams showing visit counts and clickable entry timestamps.
- **Default `--assert` & SVA/Covergroup Tracking**: Collect `cover property` and `covergroup` metrics (`v_user/*`) alongside Line/Toggle/Branch coverage with dedicated purple/amber RTL editor gutters and updated `sample_sv_tb` demo.

## [0.3.1] - 2026-12-13

- **Verilator `5.020+` & Ubuntu 24.04 CI Fix**: Added `--xml-only` AST-to-JSON bridge and `SP_COVERAGE_FILE` / `coverage.dat` `page=v_*` compatibility in `run_sim.py` and `verif-analyzer` (`coverage.rs`) so Pure-SV `--binary` simulation, `--coverage` overlays, FSM extraction, and `Elaborate & Lint` work cleanly on stock Ubuntu 24.04 `apt` Verilator (`5.020`), plus fixed `sp_sv_main.cpp` C++ compilation.

## [0.3.0] - 2026-12-10

- **Pure SystemVerilog `--binary` Runner**: Auto-switches between Python (`.py` cocotb/pyuvm) and Pure SV (`verilator --binary --assert`) testbenches while keeping the DUT as Top Module, capturing `dump.fst` automatically via `SP_TRACE_FILE`, parsing `[PASS]`/`[FAIL]`/`$fatal` into Test Results, and generating starter `tb_<mod>.sv` benches.
- **Verilator Coverage (`--coverage`)**: Full coverage pipeline in Rust (`verif-analyzer --cov`) with Schematic block overlays, Hierarchy Tree `%` badges, Console uncovered-line jump links, and toggleable green/red VS Code RTL editor gutters.
- **FSM State Diagrams, Array Fold & Hazard Checks**: Extracts enum FSM state machines (highlighting `@cursor` live state), collapses `generate for` arrays (`Array Fold`), inspects `logic_cluster` equations, marks clock pins, and flags `latch` / `multi_driver` / `undriven` / `dead_logic` hazards.
- **Bidirectional VaporView & Global `Ctrl+K`**: Clicking a signal in VaporView focuses it in the schematic (`onDidSelectSignal`), `Ctrl+K` indexes all lazy SoC scopes, header changes trigger rebuilds reliably, and Verilator 5.054 AST edge parsing is fixed.

## [0.2.2] - 2026-12-08

- **Fast Non-Blocking Boot**: Eliminated blocking `wsl.exe` calls and synchronous directory walks during VS Code startup using async scanning, cached Health Doctor, and async WSL/Python resolution.
- **Reachable-Only Compilation**: Automatically prunes uninstantiated/unused RTL files outside the active `Top Module` hierarchy before Verilator compile/elaborate (`[UNUSED]` badges + toggle).
- **Sub-Submodule Folding & Right-Click Top Selection**: Click submodule rows to expand nested sub-submodules, fold/expand nested scopes in Schematic Tree, and right-click any RTL Tree module or file to manually set `Top Module`.
- **Mid-Level Codebase Scaling**: Added mtime/define parse caching, slim Webview IPC payloads, and bounded `8,192`-signal chunked FST/VCD analysis in Rust (`verif-analyzer`).

## [0.2.1] - 2026-12-08

- **Live RTL Auto Top-Module Detector & Pre-Sim Hierarchy Tree**: Automatically ranks the deepest hierarchy root across selected/uploaded RTL files and renders an interactive `Top -> Submodule -> Sub-submodule` tree inside the RTL Sources card (with `Auto`/manual lock and click-to-open RTL lines).
- **Dedicated Testbench Upload**: Added **Upload TB (.py)**, drag-and-drop testbench/helper upload dropzone, and multi-`.py` selector/remove controls inside the Testbenches card.
- **SoC Parser & Preset Fixes**: Fixed `generate` instantiation scanning (`end` / `: label`), false `--timing` triggers on parameterized `#(8)` instances, nested subproject preset discovery, extension-source scan filtering, and removed built-in demo buttons from the RTL Sources list.

## [0.2.0] - 2026-12-08

Full-scale SystemVerilog netlist fidelity, Web Worker schematics, interactive cone tracing, and VaporView reliability upgrade:
- **Zero-Truncation AST & Netlist (`verif-analyzer`)**: 2-pass `varp` + generate-local scoping, `STRUCTDTYPE` bitfield recovery (`STRUCTSEL`/`MEMBERSEL`), constant input tie-off pills (`1'b0`), bidirectional vector/slice driver lookup, `logic_cluster` grouping replacing the 20-block limit, cycle-guarded hierarchy with lazy on-demand `sim_out/scopes/` loading, semantic block classification (`FF`, `LATCH`, `MUX`, `FSM`, `COMB`, `INIT`), and multi-scope pre-sim relevance synthesis.
- **Worker ELK Layout & Interactive Schematic UX**: Asynchronous `elk-worker.min.js` Web Worker layout, Fan-In/Fan-Out cone isolation & shortest-path tracing, **Clk/Rst Stubs** mode, collapsible **Bundles**, floating **Minimap**, **Back/Forward** scope history, pin-level RTL jump, and adaptive Light/Dark/High-Contrast SVG palettes.
- **UI/UX, VaporView & Preflight**: `Ctrl+K` **Quick-Find**, resizable splitters, per-signal VaporView radix (`hex`/`bin`/`dec`/`signed`), persistent Watch-List stars, fixed `autoPopulateNets: false` & Nets category pills, non-ANSI/modport/`` `ifdef ``/nested-`.f` parser upgrades, CPU-scaled `make`, and `--trace-depth`/`--trace-max-array` settings.

## [0.1.0] - 2026-12-07

First public release of **SilleyPoint — RTL-to-GDS Verification Studio**.

### Added
- Zero-CLI verification sidebar & Split Workbench with 6-stage pipeline progress stepper and hover tooltips.
- Native Rust Verilator AST + `wellen` waveform analyzer (`verif-analyzer`) with SV interface (`VARXREF`) routing and `SEL`/`ARRAYSEL` slice fan-in.
- Interactive `elkjs` block schematic viewer with Detailed RTL vs Structural modes, Toggle Heatmap, Live Cursor Value overlays, hierarchy tree drawer, and standalone SVG / @2x PNG export.
- Grouped VaporView (`Lramseyer.vaporview`) auto-population preserving custom debug signals in **Pinned / Manual**.
- Cross-platform Python venv auto-discovery (`setup_toolchain.sh` 1-click installer), Toolchain Health Doctor, Elaborate & Lint mode, clickable Verilator + Python traceback links, Failure Time-Jump, Run-to-Run Signal Diff, and one-click built-in demo loader.
