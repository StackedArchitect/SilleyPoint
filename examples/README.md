# SilleyPoint Example Projects

All five designs under `examples/` are self-contained and ready to elaborate or simulate directly inside **SilleyPoint** with zero manual terminal setup.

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

## 4. `sample_sv_tb/` — Pure SystemVerilog Self-Checking Arbiter (`--binary` + Coverage + SVA)

Showcases **SilleyPoint v0.3 / v0.4** native Pure SystemVerilog (`verilator --binary --assert`) simulation alongside FSM extraction, parameterized generate array folding (`Array Fold`), Verilator line/toggle + SVA `cover property` functional coverage, and a ready-to-run multi-seed regression configuration.

- **DUT Top Module**: `packet_arb_dut` ([`rtl/packet_arb_dut.sv`](sample_sv_tb/rtl/packet_arb_dut.sv))
- **SV Testbench Top**: `tb_packet_arb` ([`tb/tb_packet_arb.sv`](sample_sv_tb/tb/tb_packet_arb.sv))
- **Sources & Features Exercised**:
  - `rtl/packet_arb_dut.sv` — 4-state `arb_state_t` FSM (including an intentionally unvisited `ST_ERR` recovery branch and `cov_err_recovered` coverpoint to highlight red/amber editor gutters), round-robin priority arbiter, and active SVA `assert` / `cover property (p_grant_drain)` checks
  - `rtl/lane_counter.sv` — parameterized `gen_lane[0..3]` counter array demonstrating **Array Fold** collapsing
  - `tb/tb_packet_arb.sv` — self-checking SystemVerilog testbench omitting `$dumpfile` to demonstrate automatic `SP_TRACE_FILE` FST waveform capture
  - `.silleypoint.json` — preconfigured with `"simMode": "sv_binary"`, `"enableCoverage": true`, `"enableAssertions": true`, and a multi-seed `"regressionSpec"` sweep

## 5. `riscv_6stage_pipeline/` — Pure Verilog-2001 6-Stage RV32I + Zicsr + ISR SoC

Baseline reference microprocessor written in **pure synthesizable IEEE 1364-2001 Verilog (`.v` / `.vh`)** with complete M-mode privilege/interrupt handling and **two full lock-step verification environments** achieving ~100% code and functional coverage.

- **DUT Top Module**: `riscv_soc_top` ([`rtl/riscv_soc_top.v`](riscv_6stage_pipeline/rtl/riscv_soc_top.v))
- **SV Testbench Top**: `tb_riscv_6stage` ([`tb/tb_riscv_6stage.sv`](riscv_6stage_pipeline/tb/tb_riscv_6stage.sv)) • **pyuvm / cocotb TB**: [`tb/test_riscv_6stage.py`](riscv_6stage_pipeline/tb/test_riscv_6stage.py)
- **Sources & Features Exercised**:
  - `rtl/riscv_core_6stage.v` — Pure Verilog-2001 6-stage pipeline (`IF1 → IF2 → ID → EX → MEM → WB`) with EX/MEM/WB forwarding (`riscv_forwarding_unit.v`), load-use stalling + branch/trap flushing (`riscv_hazard_unit.v`), and `ext_imem_*` dynamic host program upload
  - `rtl/riscv_csr_trap.v` — Full **Zicsr** (`CSRRW/RS/RC/RWI/RSI/RCI`) + Machine-mode CSRs (`mstatus`, `misa`, `mie`, `mtvec` Direct & Vectored modes, `mscratch`, `mepc`, `mcause`, `mtval`, `mip`, `mcycle`, `minstret`, `mhartid`), synchronous exception priority (`illegal_instr`, `ECALL`, `EBREAK`, `misaligned_fetch/load/store`), interrupt priority (`MEI > MSI > MTI`), and `MRET`
  - `rtl/riscv_regfile.v`, `riscv_imem.v`, `riscv_dmem.v`, `riscv_decoder.v`, `riscv_alu.v`, `riscv_defines.vh` — Complete RV32I base ISA, subword DMEM (`LB/LBU/LH/LHU/LW/SB/SH/SW` across all byte/half lanes), MMIO signature/exit registers (`0x8000_0000`/`0x8000_0004`), and `$readmemh("mem/hazard_suite.hex")` boot ROM
  - `tb/riscv_sva_monitor.sv` — External bound SystemVerilog assertion & covergroup monitor (`bind riscv_core_6stage riscv_sva_monitor`) shared across BOTH SV and Python runs
  - `tb/tb_riscv_6stage.sv` & `tb/test_riscv_6stage.py` — UVM-structured SystemVerilog TB and `pyuvm` + `cocotb` TB, each with a lock-step RV32I+Zicsr+ISR scoreboard verifying directed ISA, hazard/forwarding, direct/vectored traps/IRQs, and seeded random stress tests

## Running the Examples (`v0.6.0` Streamlined Studio)

1. Open `SilleyPoint/examples/` in VS Code (or drop any of the example folders directly onto the **RTL Design** dropzone).
2. Switch cleanly between `sample_axi_router`, `sample_fifo_uvm`, `complex_soc_switch`, `sample_sv_tb`, and `riscv_6stage_pipeline` using the top **Project Profile** bar—each profile maintains isolated RTL files, Top Module, and SV/Python testbench selections.
3. Toggle between **SV (`verilator --binary`)** and **Python (`cocotb` / `pyuvm`)** using the segmented switcher inside **Verification & Testbench** (`riscv_6stage_pipeline` includes both!), click **Elaborate** (`☑`) for sub-second AST schematic inspection, or click **Run** to execute verification and populate VaporView.
