# SilleyPoint Example Projects

All three designs under `examples/` are self-contained and ready to elaborate or simulate directly inside **SilleyPoint** with zero manual terminal setup.

## 1. `sample_axi_router/` — Dual-Lane AXI-Stream Router

Demonstrates multi-file SystemVerilog hierarchy, packages, interfaces, generate blocks, round-robin arbitration, and `.f` filelists.

- **Top Module**: `axi_stream_router` ([`rtl/axi_stream_router.sv`](sample_axi_router/rtl/axi_stream_router.sv))
- **Sources**:
  - `rtl/router_pkg.sv` — shared packet types and widths
  - `rtl/axis_if.sv` — SystemVerilog `interface` (`merge_if`) with modports
  - `rtl/pkt_fifo.sv` — parameterized skid/packet FIFO instantiated across `gen_lanes[0]` and `gen_lanes[1]`
  - `rtl/rr_arbiter.sv` — FSM round-robin arbiter
  - `files.f` — simulator filelist consumed cleanly by SilleyPoint
- **Verification**: [`tb/test_axi_router.py`](sample_axi_router/tb/test_axi_router.py) (`pyuvm` packet routing & backpressure suite)

## 2. `sample_fifo_uvm/` — Parameterized Synchronous FIFO

Ideal lightweight starting design showing single-module RTL verification with full UVM methodology.

- **Top Module**: `sync_fifo` ([`rtl/sync_fifo.sv`](sample_fifo_uvm/rtl/sync_fifo.sv))
- **Features Verified**: Full/empty/almost flags, pointer wrap-around, synchronous reset, enum state tracking (`fifo_state_t`), and scoreboard reference checks.
- **Verification**: [`tb/test_sync_fifo.py`](sample_fifo_uvm/tb/test_sync_fifo.py) (`pyuvm` driver, monitor, reference model & scoreboard)

## 3. `complex_soc_switch/` — Multi-Lane SystemVerilog SoC Stress Benchmark

Built to exercise **SilleyPoint v0.2** scaling and netlist extraction features end to end without truncation.

- **Top Module**: `complex_soc_switch` ([`rtl/complex_soc_switch.sv`](complex_soc_switch/rtl/complex_soc_switch.sv))
- **Sources & Features Exercised**:
  - `rtl/soc_pkg.sv` — packed structs (`flit_t`), enums, parameters, and `-DSOC_SIM=1` macros
  - `rtl/soc_axis_if.sv` — SystemVerilog `interface` arrays with `modport`s
  - `rtl/legacy_pipe_stage.v` — legacy Verilog-2001 non-ANSI module + constant tie-off (`1'b0`) + whole-vector to slice fan-in
  - `rtl/dense_scoreboard_lut.sv` — >25 combinational & sequential logic blocks exercising semantic `logic_cluster` grouping
  - Nested `generate for` / `generate if` lanes (19 total hierarchy scopes) and nested `.f` filelist ([`files.f`](complex_soc_switch/files.f) -> [`rtl/files_rtl.f`](complex_soc_switch/rtl/files_rtl.f))
- **Verification**: [`tb/test_complex_soc_switch.py`](complex_soc_switch/tb/test_complex_soc_switch.py) (`cocotb` packet routing, backpressure & scoreboard stress)

## Running the Examples

1. Open `SilleyPoint/examples/` in VS Code (or click **Load Demo** right inside the SilleyPoint Setup panel).
2. Switch between `sample_axi_router`, `sample_fifo_uvm`, and `complex_soc_switch` using the **Project Profile** selector.
3. Click **Elaborate & Lint** to inspect the schematic immediately, or **Run Simulation** to run `cocotb` / `pyuvm`, extract toggle heatmaps, and open VaporView.
