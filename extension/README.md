# SilleyPoint — RTL-to-GDS Verification Studio

Zero-terminal SystemVerilog & Verilog verification directly inside Visual Studio Code, powered by **Verilator**, **cocotb / pyuvm**, a native **Rust analyzer (`verif-analyzer`)**, **elkjs** interactive block schematics, and grouped **VaporView** auto-population.

> Full documentation, architecture walkthrough, and example projects live in the [SilleyPoint GitHub repository](https://github.com/StackedArchitect/SilleyPoint).

## Key Features

- **Zero-CLI Toolbar & 6-Stage Stepper**: Run Simulation, Elaborate & Lint (`<200ms` AST schematic check without running tests), Clean Rebuild, Stop Process Tree, Generate Starter `pyuvm`/`cocotb` Testbench, Split Workbench Tab, Pop-Out Schematic, Open & Sync VaporView, and Toolchain Health Doctor.
- **Grouped VaporView Auto-Import, Custom Radix & Watch-List**: Automatically populates VaporView (`Lramseyer.vaporview`) into **Clocks & Resets**, **Top Module**, **FSM & Control**, and **Submodules & Interfaces** groups, supports per-signal radix selection (`hex`/`bin`/`dec`/`signed`), preserves pinned **Watch-List** & **Pinned / Manual** signals, and respects `autoPopulateNets: false`.
- **Interactive Block Schematic (Web Worker `elkjs`)**: Renders Detailed RTL and Structural Only views asynchronously in a Web Worker with `logic_cluster` grouping (zero 20-block truncation), lazy on-demand SoC scope loading, bidirectional vector/slice routing, packed `struct` & `1'b0` tie-off resolution, collapsible bus bundles, Fan-In/Fan-Out cone tracing, Clk/Rst domain stubs, floating minimap, Back/Forward history, `Ctrl+K` Quick-Find, Toggle Heatmap, live VaporView cursor overlays (`@cursor`), adaptive Light/Dark/High-Contrast themes, and **SVG / PNG (@2x)** export.
- **Unified Diagnostics & Time-Jump**: Click Verilator lint/compile errors or Python `cocotb`/`pyuvm` traceback lines to jump directly to source, or jump straight to a failing test's timestamp inside VaporView.
- **Cross-Platform Onboarding**: Auto-discovers `.venv`, `~/verif_venv`, `~/.venv`, and `PATH` Python interpreters on Windows WSL2, Linux, and macOS, with one-click **Install / Repair** toolchain bootstrapping, live RTL Auto Top-Module + submodule hierarchy tree, and drag-and-drop RTL + `.py` testbench upload.

## Quick Start

1. Install **SilleyPoint** (which automatically installs **VaporView** as a companion dependency).
2. Open any SystemVerilog/Verilog folder—or open an empty folder and upload/drop your `.v` / `.sv` RTL sources and `.py` `cocotb` / `pyuvm` testbenches.
3. Click the **Heart (`Health Doctor`)** icon to confirm Verilator, cocotb, pyuvm, and `verif-analyzer` are ready (or click **Install / Repair** to bootstrap automatically).
4. Click **Play (`Run Simulation`)** or **Elaborate (`☑`)** to inspect your hierarchical block schematic and live grouped waveforms.

## License

MIT — see [LICENSE](LICENSE).
