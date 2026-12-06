# SilleyPoint Example Projects

Both designs under `examples/` are self-contained and ready to elaborate or simulate directly inside **SilleyPoint** with zero manual terminal setup.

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

## Running the Examples

1. Open `SilleyPoint/examples/` in VS Code (or click **Load Demo** right inside the SilleyPoint Setup panel).
2. Switch between `sample_axi_router` and `sample_fifo_uvm` using the **Project Profile** selector.
3. Click **Elaborate & Lint** to inspect the schematic immediately, or **Run Simulation** to run `pyuvm`, extract toggle heatmaps, and open VaporView.
