import pathlib
import cocotb
from cocotb.clock import Clock
from cocotb.triggers import RisingEdge


@cocotb.test()
async def test_riscv_6stage_hazard_suite(dut):
    """Run the RV32I hazard/forwarding program and validate stalls, flushes & MMIO pass signature."""
    cocotb.start_soon(Clock(dut.clk, 10, unit="ns").start())
    dut.rst_n.value = 0
    for _ in range(4):
        await RisingEdge(dut.clk)
    dut.rst_n.value = 1

    cycles = 0
    while int(dut.halted_ecall.value) == 0 and cycles < 400:
        await RisingEdge(dut.clk)
        cycles += 1

    assert int(dut.halted_ecall.value) == 1, f"CPU did not halt within 400 cycles (pc=0x{int(dut.retire_pc.value):08x})"
    assert int(dut.mmio_sig_valid.value) == 1
    sig = int(dut.mmio_sig_data.value)
    assert sig == 0xCAFEBEEF, f"Unexpected MMIO signature 0x{sig:08x} (expected 0xCAFEBEEF)"
    assert int(dut.hazard_stall_cnt.value) >= 2, f"Expected load-use stalls >= 2, got {int(dut.hazard_stall_cnt.value)}"
    assert int(dut.branch_flush_cnt.value) > 0, "Expected branch/jump control-hazard flushes"
    assert int(dut.fwd_mem_cnt.value) > 0, "Expected MEM->EX forwarding activations"
    assert int(dut.fwd_wb_cnt.value) > 0, "Expected WB->EX forwarding activations"
    assert int(dut.dbg_x10_a0.value) == 0xCAFEBEEF
    assert int(dut.dbg_x11_a1.value) == 85
    assert int(dut.dbg_x12_a2.value) == 15

    # Verify x0 stayed zero & regfile values are populated
    assert int(dut.u_core.u_regfile.regs[0].value) == 0
    assert int(dut.u_core.u_regfile.regs[9].value) == 42
    assert int(dut.u_core.u_regfile.regs[16].value) == 15
