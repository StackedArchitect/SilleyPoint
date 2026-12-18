# SilleyPoint — Zero-CLI RTL Verification Studio

SystemVerilog and Verilog verification directly inside Visual Studio Code, powered by **Verilator**, **cocotb / pyuvm**, a parallel **Rust workspace indexer & AST/waveform analyzer (`verif-analyzer 0.6.1`)**, **elkjs** interactive block schematics, and grouped **VaporView** waveforms.

> Full documentation, screenshots, and all five example designs live in the [SilleyPoint GitHub repository](https://github.com/StackedArchitect/SilleyPoint).

## Key Features (`v0.6.1`)

- **Vivado-Style Inline Hierarchy & Pipeline Schematics**: Render nested submodule instances and sub-submodules inline (`Inline Auto / +1 / +2 / Flat` with `[+]`/`[-]` toggles), preserve `always_ff`/`always_latch`/`fsm` registers in **Structural** mode, avoid overlapping edge labels, and reset scopes cleanly when switching consecutive projects.
- **Streamlined Studio UI & Isolated Profiles**: Compact single-row header with live progress strip, collapsible **Tools OK** health chip, per-preset file/config isolation, accordion settings (`Build & Waveform Options`, `Regression Sweep Matrix`), and segmented **`Auto | SV | Python`** flow switching.
- **Seamless Upload & Any-Repo Verification**: Drop `.sv`, `.v`, `.svh`, `.f`/`.vc`, `.py`, or `.hex`/`.mem` files straight from VS Code Explorer or desktop; uploading `.py` (`cocotb`/`pyuvm`) or `.sv` (`verilator --binary --assert`) testbenches automatically stages them into `tb/`, detects custom TB modules, and activates the right runner.
- **Rust Parallel Indexing & Cached Builds**: `verif-analyzer --scan` indexes large RTL trees with `rayon`, `.verif_elab_sig` caches unchanged AST elaborations, and `run_sim.py` automatically discovers and re-execs inside project/home Python virtualenvs (`cocotb`/`pyuvm`/`find-libpython`).
- **Grouped VaporView Auto-Import, Watch & Memory Inspector**: Populates VaporView (`Lramseyer.vaporview`) into structured DUT signal groups, pushes scopes in 1 click (**+ Wave Group**), displays a sticky **Live `@cursor` Watch** strip and **Register-File / Memory Array Inspector**, supports per-signal radix overrides, and syncs bidirectionally with the schematic.
- **Interactive Block Schematic (`elkjs`) with Coverage, Diff & Heatmaps**: Renders Detailed RTL & Structural views with zoom LOD, Web-Worker ELK FSM diagrams, Cross-Hierarchy signal traces, CDC badges, Pin Base netlist diffs, Toggle Heatmaps, Verilator **`--coverage` + SVA (`v_user/*`) overlays & editor gutters**, `Ctrl+K` quick-find, and **SVG / PNG (@2x)** export.

## Quick Start

1. Install **SilleyPoint** (companion extension **VaporView** is installed automatically via `extensionDependencies`).
2. Open any Verilog/SystemVerilog project—or open `examples/` from the repository and pick any profile (`sample_fifo_uvm`, `sample_axi_router`, `complex_soc_switch`, `sample_sv_tb`, `riscv_6stage_pipeline`).
3. Click the **Tools** health chip in the top-right header to verify Verilator, cocotb, pyuvm, and `verif-analyzer` (or click **Install / Repair** for automated setup).
4. Choose **Auto**, **SV**, or **Python** in **Verification & Testbench**, and click **Run** (or **Elaborate** `☑` for instant schematic inspection).

## License

MIT — see [LICENSE](LICENSE).
