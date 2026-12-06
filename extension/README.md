# SilleyPoint — RTL-to-GDS Verification Studio

Zero-terminal SystemVerilog & Verilog verification directly inside Visual Studio Code, powered by **Verilator**, **cocotb / pyuvm**, a native **Rust analyzer (`verif-analyzer`)**, **elkjs** interactive block schematics, and grouped **VaporView** auto-population.

> Full documentation, architecture walkthrough, and example projects live in the [SilleyPoint GitHub repository](https://github.com/StackedArchitect/SilleyPoint).

## Key Features

- **Zero-CLI Toolbar & 6-Stage Stepper**: Run Simulation, Elaborate & Lint (`<200ms` AST schematic check without running tests), Clean Rebuild, Stop Process Tree, Generate Starter `pyuvm`/`cocotb` Testbench, Split Workbench Tab, Pop-Out Schematic, Open & Sync VaporView, and Toolchain Health Doctor.
- **Grouped VaporView Auto-Import**: Automatically populates VaporView (`Lramseyer.vaporview`) into **Clocks & Resets**, **Top Module**, **FSM & Control**, and **Submodules & Interfaces** groups—preserving hand-added signals in **Pinned / Manual** across re-runs.
- **Interactive Block Schematic (`elkjs`)**: Renders Detailed RTL and Structural Only views with SystemVerilog `interface` conduits, `generate` slice fan-in, Toggle Heatmap coloring, live VaporView cursor value overlays (`@cursor`), O(1) hover-path highlighting, hierarchy tree navigation, and **SVG / PNG (@2x)** export.
- **Unified Diagnostics & Time-Jump**: Click Verilator lint/compile errors or Python `cocotb`/`pyuvm` traceback lines to jump directly to source, or jump straight to a failing test's timestamp inside VaporView.
- **Cross-Platform Onboarding**: Auto-discovers `.venv`, `~/verif_venv`, `~/.venv`, and `PATH` Python interpreters on Windows WSL2, Linux, and macOS, with one-click **Install / Repair** toolchain bootstrapping and built-in starter demos (`sample_axi_router`, `sample_fifo_uvm`).

## Quick Start

1. Install **SilleyPoint** (which automatically installs **VaporView** as a companion dependency).
2. Open any SystemVerilog/Verilog folder—or open an empty folder and click **Load AXI Router Demo** / **Load FIFO UVM Demo** in the SilleyPoint Setup panel.
3. Click the **Heart (`Health Doctor`)** icon to confirm Verilator, cocotb, pyuvm, and `verif-analyzer` are ready (or click **Install / Repair** to bootstrap automatically).
4. Click **Play (`Run Simulation`)** or **Elaborate (`☑`)** to inspect your hierarchical block schematic and live grouped waveforms.

## License

MIT — see [LICENSE](LICENSE).
