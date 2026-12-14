# SilleyPoint — RTL-to-GDS Verification Studio

Zero-terminal SystemVerilog & Verilog verification directly inside Visual Studio Code, powered by **Verilator**, **cocotb / pyuvm**, a native **Rust analyzer (`verif-analyzer`)**, **elkjs** interactive block schematics, and grouped **VaporView** auto-population.

> Full documentation, architecture walkthrough, and example projects live in the [SilleyPoint GitHub repository](https://github.com/StackedArchitect/SilleyPoint).

## Key Features

- **Zero-CLI Toolbar, Regression Matrix & Large-SoC Scaling**: Run Simulation (`cocotb`, `pyuvm`, or Pure SystemVerilog `verilator --binary --assert` with `--threads N` and runtime plusargs), stage `.hex`/`.mem`/`.bin` `$readmemh` data images cleanly, execute cartesian **Regression Sweeps (`Testcases x -G Params x Seeds`)** with shared Verilator build caching, **Trace failed cells only**, and merged `coverage.dat` reporting, Elaborate & Lint, Generate Starter `pyuvm`/`cocotb`/`sv` Testbench, Split Workbench Tab, Pop-Out Schematic, Open & Sync VaporView, and Toolchain Health Doctor.
- **Grouped VaporView Auto-Import, Watch & Memory Array Inspector**: Automatically populates VaporView (`Lramseyer.vaporview`) into grouped DUT signals, pushes entire schematic scopes with 1 click (**+ Wave Group**), scrubs clock-edge frames bidirectionally with VaporView, displays a sticky **Live `@cursor` Watch** strip and **Register-File / Memory Array Inspector** (`x0`..`x31` ABI decode), supports per-signal radix selection, and focuses schematic elements when clicking signals in VaporView.
- **Interactive Block Schematic (`elkjs`) with LOD, CDC, Netlist Diff & Coverage**: Renders Detailed RTL and Structural Only views asynchronously with zoom/edge-count **Canvas LOD**, `logic_cluster` equation inspection, Web-Worker **ELK-Routed FSM Diagrams**, lazy-loaded **Cross-Hierarchy Signal Traces**, **CDC** badges, **Pin Base / Netlist Diff** overlays, paginated Nets & auto-folded deep Hierarchy Trees, **Array Fold** stacks, Verilator **`--coverage` + SVA/Covergroup (`v_user/*`) overlays & editor gutters**, global `Ctrl+K` indexing (up to `10,000` entries), and **SVG / PNG (@2x)** export.
- **Unified Diagnostics & Time-Jump**: Click Verilator lint/compile errors or Python `cocotb`/`pyuvm` traceback lines to jump directly to source, or jump straight to a failing test's timestamp inside VaporView.
- **Cross-Platform Onboarding**: Auto-discovers `.venv`, `~/verif_venv`, `~/.venv`, and `PATH` Python interpreters on Windows WSL2, Linux, and macOS, with one-click **Install / Repair** toolchain bootstrapping, live RTL Auto Top-Module + submodule hierarchy tree, and drag-and-drop RTL + `.py` testbench upload.

## Quick Start

1. Install **SilleyPoint** (which automatically installs **VaporView** as a companion dependency).
2. Open any SystemVerilog/Verilog folder—or open an empty folder and upload/drop your `.v` / `.sv` RTL sources and `.py` (`cocotb`/`pyuvm`) or `.sv` (`--binary`) testbenches.
3. Click the **Heart (`Health Doctor`)** icon to confirm Verilator, cocotb, pyuvm, and `verif-analyzer` are ready (or click **Install / Repair** to bootstrap automatically).
4. Click **Play (`Run Simulation`)** or **Elaborate (`☑`)** to inspect your hierarchical block schematic and live grouped waveforms.

## License

MIT — see [LICENSE](LICENSE).
