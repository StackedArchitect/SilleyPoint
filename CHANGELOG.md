# Changelog

All notable changes to **SilleyPoint** are documented in this file.

## [0.6.1] - 2026-12-18

Consecutive multi-project isolation, Vivado-style inline compound hierarchy routing, full zero-hardcoding cleanup, and VaporView waveform/sync reliability release.

### Added
- **Vivado-Style Inline Hierarchy & Compound Block Routing (`schematicRenderer.ts`, `webview.js`, `viewProvider.ts`, `webview.css`)**:
  - Added recursive compound container layout (`elk.hierarchyHandling: "INCLUDE_CHILDREN"`, `"elk.portConstraints": "FIXED_SIDE"`, `elk.aspectRatio: "1.65"`) so top-level module schematics expand child sub-instances and sub-submodules inline inside framed blocks with `[+]`/`[-]` toggles and cycling **Inline Auto / +1 / +2 / Flat** toolbar control.
  - Added lazy child scope batching (`requestScopesBatch` / `scopesBatchData`) plus automatic top-module scope matching across project switches.
- **Structural Pipeline Stage & Boundary Preservation (`verif-analyzer` `0.6.1`, `ast.rs`, `schematic.rs`)**:
  - Updated `build_structural_projection` to retain sequential registers (`always_ff`, `always_latch`, `fsm`) alongside submodules and ports so pipelined designs show stage-to-stage register datapaths cleanly.
  - Added `unwrap_combinational_stmts` and `split_independent_comb_components` in `ast.rs` to separate disjoint combinational statements inside single `always_comb`/`always_mux` blocks and eliminate cross-coupled false pin routing and mismatched net/width labels.
- **Test Coverage (`extension/test/v061_suite.test.ts` + Rust unit test)**: Added regression checks for async VaporView session sync polling, non-hardcoded webview inspection, ELK port namespacing, Wire label collision avoidance, and structural sequential preservation.

### Fixed
- **Consecutive Second-Project Schematic & Viewport Fit Failure**:
  - Fixed `getActiveProjectRoot()` in `viewProvider.ts` not to overwrite another preset's `sim_out`, invalidated stale build/analysis state across preset/project switches, tracked `renderedTopModule`/`renderedProjectRoot` in `webview.js` to reset stale `activeScopeId` and hierarchy expansion state, added double-`rAF` refitting when transitioning into hidden tabs, and fixed stale async ELK render race overwrites via `renderedScopeId` tracking.
  - Updated `run_sim.py` `.verif_build_meta` tracking (`compile_top` and `top_module`) to clear stale `Vtop*`/`design.tree.json` artifacts when reusing `sim_build/` across different projects.
- **Missing Inter-Module Wires & Overlapping Labels (`schematicRenderer.ts`)**: Fixed global ELK port-ID collisions across sibling instances sharing pin names via `makeElkPortId(absNodeId, portId)` and added `pickBestLabelPos` bounding-box placement against nodes and previously placed edge labels.
- **Waveform Import & Sync to VaporView / Sync Nets**:
  - Fixed `"1PicoSeconds"` -> `"ps"` `displayTimeUnit` mapping in `vaporview_session.rs` and `vaporviewBridge.ts`.
  - Fixed false `"synced"` reporting and race conditions after `loadViewerState` (which returns before VaporView finishes async WASM netlist lookups) by polling `getViewerState`, focusing panels reliably before `vaporview.reloadFile`, normalizing `TOP.` WCP candidates, and keeping **Sync to VaporView** / **Sync Nets** active via `latestWaveformPath`.
- **Zero-Hardcoding Audit (`webview.js`)**: Removed the hardcoded ISA ABI register name table from the Memory / Array Inspector modal so memory rows display purely structural hex indices across any design.

## [0.6.0] - 2026-12-17

Reliability, speed, and UX overhaul featuring the **Streamlined Studio UI**, **Rust Parallel Workspace Pre-Scan**, **Strict Per-Preset Isolation**, **Seamless SV/Python Testbench Upload & Drag-Drop**, and **Cold-WSL Auto-Venv Doctor Fixes**.

### Added
- **Rust Parallel Workspace Pre-Scan (`verif-analyzer` `0.6.0`, `scanner.rs`)**: Added `--scan <DIR>` (with `--extra-file` and `--defines`) using `rayon` to traverse and parse `.sv`, `.v`, `.svh`, `.vh`, `.f`/`.vc` filelists, `.hex`/`.mem` data files, and Python `cocotb`/`pyuvm` testbenches in parallel (~80–145ms across multi-project trees), bridged into `WorkspaceScanResult` via `rustScanToWorkspaceResult` and `runRustWorkspaceScanAsync`.
- **AST Elaboration Signature Caching (`run_sim.py`)**: Added `.verif_elab_sig` checks in `run_elaborate()` and `need_build` to reuse unchanged `design.tree.json` + `analysis.json` caches instantaneously on repeat Elaborate/Run cycles.
- **Streamlined Studio UI (`viewProvider.ts`, `webview.js`, `webview.css`)**:
  - Replaced stacked header chrome (`tooltipBar` + 6-box `pipelineStepper`) with a sleek single-row toolbar, inline **Tools OK** health chip, 2px progress bar, and crisp underline tabs.
  - Added segmented **`Auto | SV | Python`** switcher showing only the active flow's testbench controls (`#svTbSection` vs `#pyTbSection`), separated SV TB files (`#svTbFileList`) cleanly from **RTL Design**, collapsed advanced build & regression settings into accordions, and added **Run as SV Testbench Top** to the Hierarchy Tree context menu.
- **Test Coverage (`extension/test/v06_suite.test.ts` + Rust tests)**: Added `scanner.rs` multi-module/TB/filelist unit tests and `v06_suite.test.ts` checks for Rust scan conversion, `.vc` filelist scanning, dual-flow switching, and balanced Studio HTML structure, plus refreshed all README screenshots in `docs/images/`.

### Fixed
- **Cold-WSL Python / Health Doctor Failure**: Increased cold-boot WSL probe timeouts (`25s` / `20s`) in `wslBridge.ts` with fast `site-packages/cocotb` venv checks, prevented `globalState` from caching unhealthy Doctor failures, and added `_ensure_venv_python()` in `run_sim.py` (comparing `os.path.abspath` rather than symlink `realpath`) so bare `/usr/bin/python3` invocations automatically re-exec inside `~/verif_venv` / `.venv`.
- **Cross-Project State Bleed & File Removal**: Isolated `externalFilesByPreset`, `hiddenFilesByPreset`, `customTbFilesByPreset`, and `presetConfigs` per preset cleanly inside `viewProvider.ts`, reset `svTbTopModule` / `testFilePath` / `analysis` across profile switches, and persisted `×` file removals across rescans until **Reset**.
- **Testbench Upload & Explorer Drag-and-Drop**: Fixed `importLocalFiles` / `uploadTestbenchesFromPc` / `browseTestbench` to stage SV testbenches into `tb/`, track custom SV TB modules without requiring a `tb_` filename prefix, auto-switch `simMode` cleanly on `.py` or `.sv` upload, and support `application/vnd.code.uri-list` / `text/uri-list` drops from VS Code Explorer alongside file payloads.
- **UI HTML & Coverage Display Bugs**: Closed the unclosed `<div class="card">` before `regressionSetupCard` in `viewProvider.ts`, and fixed Console per-file coverage pills using `line_hits.length + line_misses.length` (`Tgl N%` / `N/A` for zero-line structural wrappers instead of contradictory `0%` + `100% lines covered`).

## [0.5.0] - 2026-12-14

Large-scale engine scaling (targeting 50k–100k+ signals & multi-hundred-scope SoCs) and verification-engineer productivity upgrades, validated end to end against a new 6-stage pipelined RV32I processor benchmark.

### Added
- **Data / Memory Image Staging & `$readmemh` Support (`run_sim.py`, `rtlParser.ts`, `preflight.ts`, `viewProvider.ts`)**: Added Setup UI (`+ Data`, drag-and-drop, `.silleypoint.json` `dataFiles`) and automatic staging of `.hex`, `.mem`, `.bin`, and `.dat` memory/stimulus images into `sim_out/` before Vtop execution, plus `.hex`/`.mem` extraction and `$(VAR)` / `${VAR}` / `$(PWD)` expansion in `.f` filelists and a `$readmemh` preflight Quick-Fix.
- **Large-SoC Rust Engine Scaling (`verif-analyzer` `0.5.0`)**:
  - Prevented sequential/reset combinational projection blow-ups in `build_structural_projection()` (cutting redundant structural edges drastically across pipelined cores while keeping pure-combinational inter-submodule connections intact).
  - Offloaded large `cross_traces` maps (`>40` paths) into lazy-loaded `cross_traces.json` (`cross_traces_rel_path`), propagated `is_cdc` flags on `TraceHop`, raised exported net/index limits (`5,000` nets / `10,000` `Ctrl+K` entries), added deep-RAM boundary-sampled decoding (`depth > 64`), and switched `analysis.json` to compact serialization (reducing RISC-V `analysis.json` size by ~6x).
  - Added AST + waveform `MemoryArraySummary` extraction (`memory_arrays`) with FST naming templates (`elem_template`).
- **Pro Verification DX & Webview Scalability (`schematicRenderer.ts`, `viewProvider.ts`, `webview.js`)**:
  - **Schematic Zoom/Density LOD**: Automatically hides redundant wire labels when edges exceed `180` or zoom drops below `45%`, revealing labels cleanly on hover/selection with a compact viewport LOD indicator.
  - **Live `@cursor` Watch & Register-File / Memory Inspector**: Added a sticky Live `@cursor` Watch strip inside the Nets tab plus an interactive **Arrays (`N`)** inspector modal decoding register files (`x0 zero`..`x31 t6` for 32×32 RV32I files) and memory words directly at the active VaporView cursor.
  - **1-Click Scope Wave Group & Nets Pagination**: Added `+W` / `+ Wave Group` batch signal push (`addNetsBatchToVaporView`), paginated Nets rendering (`silleypoint.maxRenderedSignals` + **Load More**), auto-collapsed deep Hierarchy Trees (`>60` scopes), and Diagnostic **Block** jump links.
  - **Multithreaded Simulation & Trace-on-Fail-Only Sweeps**: Added `--threads N` (`silleypoint.verilatorThreads`, matched in `sp_sv_main.cpp`), editable runtime **Plusargs** in Setup, and two-phase **Trace failed cells only** (`silleypoint.traceOnFailOnly`) regressions that sweep fast with tracing disabled and automatically re-trace only failing cells.
- **6-Stage Pipelined RISC-V SoC Benchmark (`examples/riscv_6stage_pipeline/`)**: Added a modular RV32I core (`IF1 → IF2 → ID → EX → MEM → WB`) with EX/MEM/WB forwarding, load-use hazard stalling, branch-mispredict flushing, self-checking RV32I machine program (`mem/hazard_suite.hex`), SVA assertions/cover properties, Pure-SV `--binary` bench (Verilator `5.020+` and `5.054` tested), and `cocotb` bench, plus added `test/v05_suite.test.ts` and CI validation.

### Fixed
- Fixed `crossHierTraceBar` hop labels in `webview.js` to read `hop.node_label` / `hop.pin_name || hop.net_name` and added `requestCrossTrace` RPC for lazy-loaded `cross_traces.json` files.
- Fixed bounded async RTL directory scanning chunks and `8,000`-entry LRU eviction in `rtlParser.ts`.
- Normalized leading `.` prefixes on Verilator `5.020` waveform array scopes in `waveform.rs`.

## [0.4.0] - 2026-12-13

Regression sweep automation with merged coverage, cross-hierarchy signal tracing, clock-domain crossing (CDC) highlighting, structural netlist diffing, schematic time-scrubbing synced to VaporView, ELK-routed FSM diagrams, and default-on SystemVerilog SVA & coverpoint tracking.

### Added
- **Multi-Run Regression Matrix & Merged Coverage (`regressionRunner.ts`, `run_sim.py`)**: Added Setup sweep configurator (`Testcases / Files x Parameter Matrix x Seeds` with configurable concurrency and `.silleypoint.json` persistence) that caches shared Verilator builds across identical `-G` parameter sets, merges per-run `coverage.dat` files via `verilator_coverage --write`, and renders a live Console Regression Matrix where clicking **Load** opens any cell's schematic and waveform.
- **Cross-Hierarchy Signal Tracing & CDC Highlighting (`trace.rs`, `schematic.rs`)**: Computed multi-hop upstream driver and downstream load chains across parent/submodule boundaries, surfaced clickable cross-hierarchy trace chips below the schematic inspector, and highlighted clock-domain crossing edges (`is_cdc`, `CDC clk_a -> clk_b` badges + hazards) directly on the schematic canvas and SVG/PNG exports.
- **Structural Netlist Diff & Pinned Baselines (`diff.rs`)**: Added `Pin Base` / `Unpin` baseline snapshots (`sim_out/.baseline/`) and a **Diff** schematic overlay (emerald `+NEW` / amber `~MOD` blocks & edges, plus Hierarchy Tree `~Δ`/`+NEW` pills and Console Structural Diff summaries across both Elaborate and Simulation modes).
- **Schematic Clock-Edge Time-Scrubber & ELK-Routed FSM Diagrams (`waveform.rs`, `schematicRenderer.ts`)**: Extracted primary clock rising edges and FSM state visit histograms/timestamps in Rust, adding a schematic transport bar (`|<`, `<`, `Play/Pause`, `>`, `>|`, ns slider) synced to VaporView (`setVaporViewCursorTime`) and asynchronous ELK-routed FSM diagrams with state hit counts and clickable `@<time>ns` jump pills.
- **SVA (`--assert`) & Functional Coverage (`coverage.rs`, `editorDecorations.ts`)**: Enabled `--assert` by default for both Pure-SV and Python builds (`silleypoint.enableAssertions`), extracted `t="user"` / `page="v_user/*"` SVA `cover property` and `covergroup` metrics alongside code coverage, added purple/amber RTL editor coverpoint gutters, added SVA assertions/cover properties to `examples/sample_sv_tb/`, and bundled `sample_sv_tb` into `extension/resources/demos/`.
- **Clean Architecture & Test Coverage**: Extracted editor gutter logic into `src/editorDecorations.ts` and sweep orchestration into `src/regressionRunner.ts`, plus added `test/v04_suite.test.ts` and expanded Rust unit tests.

## [0.3.1] - 2026-12-13

Verilator `5.020+` compatibility and Ubuntu 24.04 CI fix.

### Fixed
- **Verilator `5.020` AST XML-to-JSON Fallback**: Added `--xml-only` AST conversion in `run_sim.py` (`_convert_verilator_xml_to_json`) for Verilator builds before `5.022` (such as Ubuntu 24.04 `apt` Verilator `5.020`) that lack `--json-only` / `--json-only-meta-output`, preserving module hierarchy, `enumdtype` FSM graphs, `generate` arrays, and pin/wire connectivity.
- **Verilator `5.020` `coverage.dat` & `sp_sv_main.cpp` Compatibility**: Updated `coverage.rs` to infer coverage categories from `page=v_line/*`, `v_toggle/*`, and `v_branch/*` and strip leading `.` hierarchy prefixes in Verilator `5.020` `coverage.dat` files; removed `statsPrintSummary()` and switched to `SP_COVERAGE_FILE` / version-gated `+verilator+coverage+file+` so Pure-SV `--binary` + `--coverage` compiles and passes CI cleanly on Ubuntu `24.04`.
- **Health Doctor Advisory**: Added a clear diagnostic note when `cocotb 2.x` runs against Verilator `< 5.036` while confirming Pure-SV and Elaborate support on `5.020+`.

## [0.3.0] - 2026-12-10

Pure SystemVerilog simulation (`verilator --binary`), end-to-end Verilator coverage overlays & editor gutters, interactive FSM state diagrams, generate-array folding, AST/lint hazard checks, and bidirectional VaporView integration.

### Added
- **Unified Pure SystemVerilog & Python Runner (`verilator --binary`)**: Automatically detects self-checking SV testbenches (`tb_*.sv`, `initial` stimulus/clocks, `$finish`/`$fatal`) vs Python `.py` testbenches (`Auto` / `Python` / `Pure SV --binary` selector) while keeping the DUT as the schematic Top Module. Synthesizes `results.xml` test cases from `[PASS]`/`[FAIL]`/`$error`/`$fatal` output, automatically injects an `SP_TRACE_FILE` FST/VCD harness when `$dumpfile` is omitted, and adds a **SystemVerilog (`--binary`)** starter testbench generator.
- **Verilator Code & Toggle Coverage (`--coverage`)**: Added `extension/rust/verif-analyzer/src/coverage.rs` (`verilator --coverage` + `coverage.dat` parser) feeding Line/Toggle/Branch breakdowns into Console **Code & Toggle Coverage**, per-scope `%` badges in Hierarchy Tree, green/amber/red **Coverage** overlay mode on Schematic blocks (and SVG/PNG exports), and toggleable green/red **Coverage Gutters** directly inside VS Code RTL editors.
- **Interactive FSM Diagrams, Gen-Array Folding & Cluster Inspection**: Added Verilator 5.054 `sentreep` (`POS`/`NEG` edge) and enum transition extraction to render interactive **FSM State Diagrams** (highlighting live `@cursor` states), collapsible **Array Fold** stacks for `generate for` instances (`gen_lane[0..3]`), expandable **Logic Cluster** equation inspection, D-FF clock triangle pins, and **`!`** hazard pills (`latch`, `multi_driver`, `undriven`, `dead_logic`).
- **Bidirectional VaporView & Global `Ctrl+K`**: Subscribed to `VaporView.onDidSelectSignal` to jump and highlight schematic blocks/nets directly when clicking signals in VaporView, and added cross-scope Rust `quick_index` indexing so `Ctrl+K` finds modules and blocks even inside unloaded lazy `scopes/*.json` partitions.
- **Pure-SV Example (`examples/sample_sv_tb/`) & CI Verification**: Added self-checking arbiter DUT + Pure-SV testbench + `.silleypoint.json` profile, updated `examples/README.md`, and extended GitHub Actions CI with an automated Verilator `--binary --coverage` + `verif-analyzer --cov` E2E check.

### Fixed
- Fixed Verilator 5.054 AST `sentreep` / `"POS"` / `"NEG"` edge detection and `PACKARRAYDTYPE` field propagation in `ast.rs`, plus inverted `!rst_n` active-low reset polarity in `extract_fsm_graph`.
- Fixed header-change cache misses by hashing `.svh`/`.vh`/`.v`/`.sv` include/lib directories in `compute_build_signature`, ignored comments when checking `$dumpfile` or `hasTimingConstructs`, removed redundant `--bbox-sys`/`--bbox-unsup` omissions, made `stop()` process termination non-blocking, fixed minimap `mousemove`/`mouseup` listener cleanup, prevented stale `analysis` display after Top Module changes, and suppressed spurious `--timing` warnings in Pure-SV mode while surfacing `no-sv-tb` Quick-Fixes cleanly.

## [0.2.2] - 2026-12-08

Startup latency overhaul, mid-level codebase scaling optimizations, reachable-only Verilator pruning, and interactive sub-submodule hierarchy UX.

### Added
- **Fast Non-Blocking Startup Boot**: Removed synchronous filesystem scans and blocking `wsl.exe spawnSync()` Python/Doctor probes from VS Code extension activation (`activate()`), using cached Health Doctor state (`globalState`), asynchronous `fs.promises` RTL scanning, and async cached WSL/Python discovery.
- **Reachable-Closure Compilation (`Exclude uninstantiated / unused modules`)**: Transitive dependency solver (`computeReachableCompileFiles`) filters Verilator & preflight inputs down to checked files reachable from the active `Top Module` (modules, interfaces, transitive packages, `.vlt`), tagging unreferenced checked files as `[UNUSED]`.
- **Sub-Submodule Tree Folding & Right-Click Top Selection**: Clicking submodule nodes in the RTL Module Tree now expands/collapses sub-submodules cleanly (double-click or `↗` jumps to source), Schematic Tree drawers support collapsible nested scopes, and right-clicking RTL Tree nodes or RTL File rows exposes **Set as Top Module (Manual)** and **Reset to Auto-Detect Top**.
- **Mid-Level Scaling Upgrades**: Added `mtime`/size/define file parse caching (`rtlParseCache`), slim Webview IPC module summaries, and bounded chunked (`8,192`-signal batch `load_signals_multi_threaded` + `unload_signals`) FST/VCD processing in `waveform.rs`.

## [0.2.1] - 2026-12-08

Reliability and Setup UX upgrade fixing SoC hierarchy parsing and adding dedicated Testbench upload and live pre-simulation module-tree inspection.

### Added
- **Live Auto Top-Module Detector & Module Hierarchy Tree**: Automatically detects the deepest un-instantiated root module across checked/uploaded RTL sources (`Auto` toggle + manual lock override) and renders an interactive pre-simulation **Top → Submodule → Sub-submodule** tree inside the RTL card (with click-to-open RTL line, `[MISS]` unresolved indicators, and 1-click `Set Top` on secondary roots).
- **Dedicated Testbenches (.py) Upload Section**: Added **Upload TB**, **Browse**, **Open**, drag-and-drop `.py` upload dropzone (supporting single/multi `.py` testbenches and helper modules with Copy-to-`tb/` vs Link-in-place), extra helper `PYTHONPATH` wiring, and per-file remove/select actions.
- **Setup Reset & Workspace Schema Migration**: Added a **Reset** action in Project Profile and automatic workspace state migration so stale pre-fix top-module caches reset cleanly.

### Fixed
- Fixed `extractInstantiations()` missing child modules (`legacy_pipe_stage`, `tap_monitor`, `pkt_fifo`) inside `generate` blocks after `end` or `: label`, which previously caused SoC builds to mis-detect leaf modules as top.
- Fixed `hasTimingConstructs` false positive on parameterized module/interface instantiations such as `soc_axis_if #(8)`.
- Fixed `detectProjectPresets()` collapsing nested example subdirectories when opened from the repository root, and excluded extension host internals (`extension/`) from RTL/Python scans.
- Removed built-in demo quickstart buttons from the RTL Sources & Upload card so Setup starts cleanly from workspace or user-uploaded files.

## [0.2.0] - 2026-12-08

Major upgrade focused on full-scale SystemVerilog netlist fidelity, non-blocking large-SoC schematics, interactive debug exploration, and VaporView sync reliability.

### Added
- **Full-Scale AST & Netlist Extraction (`verif-analyzer`)**:
  - 2-pass `varp` resolution with `__BRA__`/`__KET__` normalization across nested `generate for` / `generate if` / `generate case` scopes.
  - Packed `struct` bitfield recovery (`STRUCTDTYPE` + `STRUCTSEL` / `MEMBERSEL`) and constant input tie-off pills (`1'b0`, `'hFF`, etc.).
  - Semantic block classification for `always_ff`, `always_comb`, `always_mux`, `always_latch`, `logic_cluster`, `cont_assign`, `initial`, and `fsm`.
  - Bidirectional whole-vector <-> partial-slice driver matching (`bus` <-> `bus[7:0]`).
- **Zero-Truncation Schematics & Lazy Scope Loading**:
  - Replaced silent `MAX_LOGIC_BLOCKS` (20) truncation with semantic `logic_cluster` grouping; removed 150-scope and depth-12 caps in favor of cycle-guarded hierarchy up to depth 64 and on-demand `sim_out/scopes/*.json` loading alongside `scope_manifest`.
  - Multi-scope pre-sim signal relevance synthesis (`Elaborate & Lint`) spanning child modules, interfaces, and generate blocks.
- **Worker ELK Layout & Interactive Schematic UX**:
  - Offloaded ELK graph layout to a Web Worker (`elk-worker.min.js`) with adaptive Light / Dark / High-Contrast VS Code SVG palettes.
  - Added right-click & toolbar Fan-In / Fan-Out cone isolation & shortest-path tracing, **Clk/Rst Stubs** mode, collapsible bus **Bundles**, floating **Minimap** with drag panning, **Back/Forward** scope history, and pin-level RTL jump-to-line.
- **UI/UX, VaporView & Preflight Scaling**:
  - Unified `Ctrl+K` **Quick-Find** across scopes, schematic blocks, and relevant nets.
  - Resizable Hierarchy Tree & Workbench splitters persisted in webview state, filterable Simulation Console pills, per-signal VaporView radix (`hex`/`bin`/`dec`/`signed`), and persistent Watch-List stars.
  - Non-ANSI Verilog ports, `interface.modport` ports, `` `ifdef ``/`` `ifndef `` conditional filtering, balanced nested `#(...)` / positional / arrayed instantiations, topological compile ordering, nested `.f`/`-F` filelists, CPU-scaled `make -j<nproc>`, and `--trace-depth` / `--trace-max-array` settings.
- **SoC Stress Benchmark**: Added [`examples/complex_soc_switch/`](examples/complex_soc_switch/) exercising multi-lane nested generates, structs, modports, non-ANSI leaf `.v`, nested `.f` filelists, and >25 combinational/sequential logic blocks.

### Fixed
- Fixed `silleypoint.autoPopulateNets: false` being overridden by `forcePopulate: true` inside `runSimulation()`.
- Fixed Nets panel category filter pills (`clk_rst`, `io`, `fsm_ctrl`, `internal`) to match Rust analyzer category values (`clock`/`reset`, `primary_io`, `fsm`/`control`, `internal`/`submodule_io`).
- Fixed `resolve_analyzer_bin()` and `setup_toolchain.sh` version checks so stale `0.1.0` `verif-analyzer` binaries in `~/.local/bin` never shadow updated extension builds.

## [0.1.0] - 2026-12-07

First public release of **SilleyPoint — RTL-to-GDS Verification Studio**.

### Added
- **Zero-CLI Verification Sidebar & Split Workbench**: Top icon toolbar with hover descriptions, 6-stage pipeline progress stepper (`Verilate` → `AST` → `Build` → `Sim` → `Analyze` → `Wave`), toggleable RTL source checkboxes with automatic compile ordering (`package` → `interface` → `module`), and one-click starter demos (`sample_axi_router`, `sample_fifo_uvm`).
- **Native Rust Analyzer (`verif-analyzer`)**: Built with `wellen` + `rayon` + `serde_json` to parse Verilator `--json-only` AST trees and FST/VCD waveforms in tens of milliseconds, computing toggle activity, identifying zero-toggle dead signals, and generating `dump.vaporview.json` session files.
- **Interactive ELK Block Schematic Viewer**: Renders Detailed RTL and Structural Only views inside VS Code, with full SystemVerilog interface (`VARXREF`) conduits, sliced array/vector fan-in (`SEL` / `ARRAYSEL`), rounded orthogonal wire routing with directional arrowheads, Toggle Heatmap mode, Live Cursor Value overlays, O(1) hover-path highlighting, hierarchy tree drawer, and standalone **SVG / PNG (@2x)** export.
- **Structured VaporView Integration**: Automatically organizes selected clocks, resets, primary ports, FSM registers, and submodule/interface handshakes into collapsible VaporView groups while preserving user-added signals in a **Pinned / Manual** group across simulation re-runs.
- **Verification Ergonomics**: Toolchain Health Doctor + 1-click WSL2/Linux/macOS bootstrap (`setup_toolchain.sh`), auto-discovered Python virtual environments, fast pre-sim **Elaborate & Lint**, preflight validation quick-fixes, clickable Verilator + Python/cocotb/pyuvm traceback diagnostics, **Jump to Failure Timestamp** in VaporView, Run-to-Run Signal Diff, and shareable `.silleypoint.json` project profiles.
