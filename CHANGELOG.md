# Changelog

All notable changes to **SilleyPoint** are documented in this file.

## [0.1.0] - 2026-12-07

First public release of **SilleyPoint — RTL-to-GDS Verification Studio**.

### Added
- **Zero-CLI Verification Sidebar & Split Workbench**: Top icon toolbar with hover descriptions, 6-stage pipeline progress stepper (`Verilate` → `AST` → `Build` → `Sim` → `Analyze` → `Wave`), toggleable RTL source checkboxes with automatic compile ordering (`package` → `interface` → `module`), and one-click starter demos (`sample_axi_router`, `sample_fifo_uvm`).
- **Native Rust Analyzer (`verif-analyzer`)**: Built with `wellen` + `rayon` + `serde_json` to parse Verilator `--json-only` AST trees and FST/VCD waveforms in tens of milliseconds, computing toggle activity, identifying zero-toggle dead signals, and generating `dump.vaporview.json` session files.
- **Interactive ELK Block Schematic Viewer**: Renders Detailed RTL and Structural Only views inside VS Code, with full SystemVerilog interface (`VARXREF`) conduits, sliced array/vector fan-in (`SEL` / `ARRAYSEL`), rounded orthogonal wire routing with directional arrowheads, Toggle Heatmap mode, Live Cursor Value overlays, O(1) hover-path highlighting, hierarchy tree drawer, and standalone **SVG / PNG (@2x)** export.
- **Structured VaporView Integration**: Automatically organizes selected clocks, resets, primary ports, FSM registers, and submodule/interface handshakes into collapsible VaporView groups while preserving user-added signals in a **Pinned / Manual** group across simulation re-runs.
- **Verification Ergonomics**: Toolchain Health Doctor + 1-click WSL2/Linux/macOS bootstrap (`setup_toolchain.sh`), auto-discovered Python virtual environments, fast pre-sim **Elaborate & Lint**, preflight validation quick-fixes, clickable Verilator + Python/cocotb/pyuvm traceback diagnostics, **Jump to Failure Timestamp** in VaporView, Run-to-Run Signal Diff, and shareable `.silleypoint.json` project profiles.
