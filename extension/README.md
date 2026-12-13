# SilleyPoint — RTL-to-GDS Verification Studio

Zero-terminal SystemVerilog & Verilog verification directly inside Visual Studio Code, powered by **Verilator**, **cocotb / pyuvm**, a native **Rust analyzer (`verif-analyzer`)**, **elkjs** interactive block schematics, and grouped **VaporView** auto-population.

> Full documentation, architecture walkthrough, and example projects live in the [SilleyPoint GitHub repository](https://github.com/StackedArchitect/SilleyPoint).

## Key Features

- **Zero-CLI Toolbar & 6-Stage Stepper**: Run Simulation (`cocotb`, `pyuvm`, or Pure SystemVerilog `verilator --binary`), Elaborate & Lint (`<200ms` AST schematic check without running tests), Clean Rebuild, Stop Process Tree, Generate Starter `pyuvm`/`cocotb`/`sv` Testbench, Split Workbench Tab, Pop-Out Schematic, Open & Sync VaporView, and Toolchain Health Doctor.
- **Grouped VaporView Auto-Import & Bidirectional Sync**: Automatically populates VaporView (`Lramseyer.vaporview`) into **Clocks & Resets**, **Top Module**, **FSM & Control**, and **Submodules & Interfaces** groups, supports per-signal radix selection (`hex`/`bin`/`dec`/`signed`), preserves pinned **Watch-List** & **Pinned / Manual** signals, and focuses schematic elements when clicking signals in VaporView (`onDidSelectSignal`).
- **Interactive Block Schematic (Web Worker `elkjs`) & Coverage**: Renders Detailed RTL and Structural Only views asynchronously in a Web Worker with `logic_cluster` equation inspection, interactive **FSM State Diagrams** (with live `@cursor` state highlight), collapsible **Array Fold** stacks (`gen_lane[0..3]`), AST hazard (`!`) badges (`latch`/`multi_driver`/`undriven`/`dead_logic`), Verilator **`--coverage` overlays + VS Code editor gutters**, global `Ctrl+K` indexing across lazy SoC scopes, Fan-In/Fan-Out cone tracing, Clk/Rst domain stubs, floating minimap, Toggle Heatmap, live VaporView cursor values (`@cursor`), adaptive themes, and **SVG / PNG (@2x)** export.
- **Unified Diagnostics & Time-Jump**: Click Verilator lint/compile errors or Python `cocotb`/`pyuvm` traceback lines to jump directly to source, or jump straight to a failing test's timestamp inside VaporView.
- **Cross-Platform Onboarding**: Auto-discovers `.venv`, `~/verif_venv`, `~/.venv`, and `PATH` Python interpreters on Windows WSL2, Linux, and macOS, with one-click **Install / Repair** toolchain bootstrapping, live RTL Auto Top-Module + submodule hierarchy tree, and drag-and-drop RTL + `.py` testbench upload.

## Quick Start

1. Install **SilleyPoint** (which automatically installs **VaporView** as a companion dependency).
2. Open any SystemVerilog/Verilog folder—or open an empty folder and upload/drop your `.v` / `.sv` RTL sources and `.py` (`cocotb`/`pyuvm`) or `.sv` (`--binary`) testbenches.
3. Click the **Heart (`Health Doctor`)** icon to confirm Verilator, cocotb, pyuvm, and `verif-analyzer` are ready (or click **Install / Repair** to bootstrap automatically).
4. Click **Play (`Run Simulation`)** or **Elaborate (`☑`)** to inspect your hierarchical block schematic and live grouped waveforms.

## License

MIT — see [LICENSE](LICENSE).
