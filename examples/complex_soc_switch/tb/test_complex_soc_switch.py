import cocotb
from cocotb.clock import Clock
from cocotb.triggers import FallingEdge, ReadOnly, RisingEdge


@cocotb.test()
async def test_complex_soc_switch_lanes(dut):
    """Stress-verify generate lanes, packed struct packing, non-ANSI child pipe, and dense LUT."""
    cocotb.start_soon(Clock(dut.clk, 10, unit="ns").start())

    dut.rst_n.value = 0
    dut.in_flit.value = 0
    dut.out_ready.value = 1
    for _ in range(4):
        await RisingEdge(dut.clk)
    await FallingEdge(dut.clk)
    dut.rst_n.value = 1

    # Packed flit_t layout: {valid (bit 10), dst (bits 9:8), payload (bits 7:0)}
    for dst in range(4):
        payload = 0xA0 + dst * 0x11
        packed_val = (1 << 10) | ((dst & 0x3) << 8) | (payload & 0xFF)
        await FallingEdge(dut.clk)
        dut.in_flit.value = packed_val
        await RisingEdge(dut.clk)
        await FallingEdge(dut.clk)
        await ReadOnly()
        assert (int(dut.lane_valid_o.value) >> dst) & 1 == 1, f"Lane {dst} did not pulse valid"
        assert int(dut.out_data_o.value) == payload, (
            f"Expected payload 0x{payload:02x} for dst={dst}, got 0x{int(dut.out_data_o.value):02x}"
        )

    await FallingEdge(dut.clk)
    dut.in_flit.value = 0
    for _ in range(4):
        await RisingEdge(dut.clk)
