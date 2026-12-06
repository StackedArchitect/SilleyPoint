import random
from collections import deque

import cocotb
from cocotb.clock import Clock
from cocotb.triggers import FallingEdge, ReadOnly, RisingEdge, Timer
import pyuvm
from pyuvm import (
    ConfigDB,
    uvm_agent,
    uvm_analysis_port,
    uvm_driver,
    uvm_env,
    uvm_monitor,
    uvm_scoreboard,
    uvm_sequence,
    uvm_sequence_item,
    uvm_sequencer,
    uvm_test,
    uvm_tlm_analysis_fifo,
)


class FifoSeqItem(uvm_sequence_item):
    def __init__(self, name="fifo_item", wr_en=0, rd_en=0, wr_data=0):
        super().__init__(name)
        self.wr_en = wr_en
        self.rd_en = rd_en
        self.wr_data = wr_data
        self.rd_data = 0
        self.rd_valid = 0
        self.full = 0
        self.empty = 0
        self.count = 0

    def __str__(self):
        return (
            f"FifoSeqItem(wr={self.wr_en} data=0x{self.wr_data:02x}, "
            f"rd={self.rd_en} -> valid={self.rd_valid} rdata=0x{self.rd_data:02x}, "
            f"cnt={self.count} full={self.full} empty={self.empty})"
        )


class FifoDirectedSequence(uvm_sequence):
    async def body(self):
        # Push 4 entries
        for val in [0xA1, 0xB2, 0xC3, 0xD4]:
            item = FifoSeqItem("push", wr_en=1, rd_en=0, wr_data=val)
            await self.start_item(item)
            await self.finish_item(item)

        # Simultaneous read + write
        for val in [0xE5, 0xF6]:
            item = FifoSeqItem("sim_rw", wr_en=1, rd_en=1, wr_data=val)
            await self.start_item(item)
            await self.finish_item(item)

        # Drain remaining entries
        for _ in range(4):
            item = FifoSeqItem("pop", wr_en=0, rd_en=1, wr_data=0)
            await self.start_item(item)
            await self.finish_item(item)


class FifoRandomSequence(uvm_sequence):
    def __init__(self, name="random_seq", num_txns=60):
        super().__init__(name)
        self.num_txns = num_txns

    async def body(self):
        # Phase 1: Fill FIFO completely to hit full flag
        for i in range(18):
            item = FifoSeqItem(f"fill_{i}", wr_en=1, rd_en=0, wr_data=random.randint(0, 255))
            await self.start_item(item)
            await self.finish_item(item)

        # Phase 2: Mixed randomized traffic
        for i in range(self.num_txns):
            wr_en = random.choice([0, 1])
            rd_en = random.choice([0, 1])
            wr_data = random.randint(0, 255)
            item = FifoSeqItem(f"rand_{i}", wr_en=wr_en, rd_en=rd_en, wr_data=wr_data)
            await self.start_item(item)
            await self.finish_item(item)

        # Phase 3: Drain completely to hit empty flag
        for i in range(20):
            item = FifoSeqItem(f"drain_{i}", wr_en=0, rd_en=1, wr_data=0)
            await self.start_item(item)
            await self.finish_item(item)


class FifoDriver(uvm_driver):
    def build_phase(self):
        self.dut = ConfigDB().get(self, "", "DUT")

    async def run_phase(self):
        self.dut.wr_en.value = 0
        self.dut.rd_en.value = 0
        self.dut.wr_data.value = 0
        while True:
            item = await self.seq_item_port.get_next_item()
            await FallingEdge(self.dut.clk)
            self.dut.wr_en.value = item.wr_en
            self.dut.rd_en.value = item.rd_en
            self.dut.wr_data.value = item.wr_data
            await RisingEdge(self.dut.clk)
            self.seq_item_port.item_done()


class FifoMonitor(uvm_monitor):
    def build_phase(self):
        self.dut = ConfigDB().get(self, "", "DUT")
        self.ap = uvm_analysis_port("ap", self)

    async def run_phase(self):
        # Wait past initial reset assertion before sampling active cycles
        await Timer(1, unit="ps")
        while int(self.dut.rst_n.value) == 0:
            await RisingEdge(self.dut.clk)
            await ReadOnly()

        while True:
            await RisingEdge(self.dut.clk)
            await ReadOnly()
            if int(self.dut.rst_n.value) == 0:
                continue
            item = FifoSeqItem(
                "mon_item",
                wr_en=int(self.dut.wr_en.value),
                rd_en=int(self.dut.rd_en.value),
                wr_data=int(self.dut.wr_data.value),
            )
            item.rd_data = int(self.dut.rd_data.value)
            item.rd_valid = int(self.dut.rd_valid.value)
            item.full = int(self.dut.full.value)
            item.empty = int(self.dut.empty.value)
            item.count = int(self.dut.count.value)
            self.ap.write(item)


class FifoScoreboard(uvm_scoreboard):
    def build_phase(self):
        self.fifo = uvm_tlm_analysis_fifo("fifo", self)
        self.model = deque()
        self.depth = 16
        self.checked_reads = 0
        self.total_cycles = 0

    async def run_phase(self):
        while True:
            item = await self.fifo.get()
            self.total_cycles += 1

            # Predict RTL state update for this rising edge
            can_read = item.rd_en == 1 and len(self.model) > 0
            can_write = item.wr_en == 1 and (len(self.model) < self.depth or item.rd_en == 1)

            expected_rdata = self.model.popleft() if can_read else None
            if can_write:
                self.model.append(item.wr_data)

            # Check registered read output captured in ReadOnly after posedge
            if expected_rdata is not None:
                assert item.rd_valid == 1, "Expected rd_valid=1 after valid read"
                assert item.rd_data == expected_rdata, (
                    f"Data mismatch: expected 0x{expected_rdata:02x}, "
                    f"got 0x{item.rd_data:02x}"
                )
                self.checked_reads += 1
            else:
                assert item.rd_valid == 0, f"Unexpected rd_valid=1 (data=0x{item.rd_data:02x})"

            # Check count and flags after posedge update
            assert item.count == len(self.model), (
                f"Count mismatch: RTL={item.count}, model={len(self.model)}"
            )
            assert item.full == (1 if len(self.model) == self.depth else 0), "full flag mismatch"
            assert item.empty == (1 if len(self.model) == 0 else 0), "empty flag mismatch"

    def report_phase(self):
        self.logger.info(
            f"Scoreboard summary: {self.total_cycles} cycles observed, "
            f"{self.checked_reads} reads verified with zero errors."
        )


class FifoAgent(uvm_agent):
    def build_phase(self):
        self.seqr = uvm_sequencer("seqr", self)
        self.driver = FifoDriver("driver", self)
        self.monitor = FifoMonitor("monitor", self)

    def connect_phase(self):
        self.driver.seq_item_port.connect(self.seqr.seq_item_export)


class FifoEnv(uvm_env):
    def build_phase(self):
        self.agent = FifoAgent("agent", self)
        self.scoreboard = FifoScoreboard("scoreboard", self)

    def connect_phase(self):
        self.agent.monitor.ap.connect(self.scoreboard.fifo.analysis_export)


class BaseFifoTest(uvm_test):
    def build_phase(self):
        ConfigDB().set(None, "*", "DUT", cocotb.top)
        self.env = FifoEnv("env", self)

    async def reset_dut(self):
        dut = cocotb.top
        cocotb.start_soon(Clock(dut.clk, 10, unit="ns").start())
        dut.rst_n.value = 0
        dut.wr_en.value = 0
        dut.rd_en.value = 0
        dut.wr_data.value = 0
        for _ in range(3):
            await RisingEdge(dut.clk)
        await FallingEdge(dut.clk)
        dut.rst_n.value = 1


@pyuvm.test()
class FifoSmokeTest(BaseFifoTest):
    async def run_phase(self):
        self.raise_objection()
        await self.reset_dut()
        seq = FifoDirectedSequence("directed_seq")
        await seq.start(self.env.agent.seqr)
        dut = cocotb.top
        await FallingEdge(dut.clk)
        dut.wr_en.value = 0
        dut.rd_en.value = 0
        await RisingEdge(dut.clk)
        await RisingEdge(dut.clk)
        self.drop_objection()


@pyuvm.test()
class FifoRandomizedStressTest(BaseFifoTest):
    async def run_phase(self):
        self.raise_objection()
        await self.reset_dut()
        seq = FifoRandomSequence("random_seq", num_txns=60)
        await seq.start(self.env.agent.seqr)
        dut = cocotb.top
        await FallingEdge(dut.clk)
        dut.wr_en.value = 0
        dut.rd_en.value = 0
        await RisingEdge(dut.clk)
        await RisingEdge(dut.clk)
        self.drop_objection()
