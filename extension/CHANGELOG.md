# Changelog

All notable changes to **SilleyPoint** are documented in this file.

## [0.1.0] - 2026-12-07

First public release of **SilleyPoint — RTL-to-GDS Verification Studio**.

### Added
- Zero-CLI verification sidebar & Split Workbench with 6-stage pipeline progress stepper and hover tooltips.
- Native Rust Verilator AST + `wellen` waveform analyzer (`verif-analyzer`) with SV interface (`VARXREF`) routing and `SEL`/`ARRAYSEL` slice fan-in.
- Interactive `elkjs` block schematic viewer with Detailed RTL vs Structural modes, Toggle Heatmap, Live Cursor Value overlays, hierarchy tree drawer, and standalone SVG / @2x PNG export.
- Grouped VaporView (`Lramseyer.vaporview`) auto-population preserving custom debug signals in **Pinned / Manual**.
- Cross-platform Python venv auto-discovery (`setup_toolchain.sh` 1-click installer), Toolchain Health Doctor, Elaborate & Lint mode, clickable Verilator + Python traceback links, Failure Time-Jump, Run-to-Run Signal Diff, and one-click built-in demo loader.
