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


def encode_packet(dest: int, payload: int) -> int:
    return ((dest & 0x3) << 14) | (payload & 0x3FFF)


class RouterItem(uvm_sequence_item):
    def __init__(self, name="router_item", lane=0, dest=0, payload=0):
        super().__init__(name)
        self.lane = lane
        self.dest = dest
        self.payload = payload
        self.word = encode_packet(dest, payload)


class RouterTrafficSequence(uvm_sequence):
    def __init__(self, name="router_seq", count=30):
        super().__init__(name)
        self.count = count

    async def body(self):
        for i in range(self.count):
            lane = i % 2
            dest = 2 if (i % 9 == 0) else (i % 2)  # periodic drops + port0/port1 routing
            payload = (0x100 + i) & 0x3FFF
            item = RouterItem(f"pkt_{i}", lane=lane, dest=dest, payload=payload)
            await self.start_item(item)
            await self.finish_item(item)


class RouterDriver(uvm_driver):
    def build_phase(self):
        self.dut = ConfigDB().get(self, "", "DUT")

    async def run_phase(self):
        self.dut.s0_valid.value = 0
        self.dut.s1_valid.value = 0
        self.dut.s0_data.value = 0
        self.dut.s1_data.value = 0
        while True:
            item = await self.seq_item_port.get_next_item()
            await FallingEdge(self.dut.clk)
            if item.lane == 0:
                self.dut.s0_valid.value = 1
                self.dut.s0_data.value = item.word
                self.dut.s1_valid.value = 0
                while True:
                    await RisingEdge(self.dut.clk)
                    if int(self.dut.s0_ready.value) == 1:
                        break
                    await FallingEdge(self.dut.clk)
            else:
                self.dut.s1_valid.value = 1
                self.dut.s1_data.value = item.word
                self.dut.s0_valid.value = 0
                while True:
                    await RisingEdge(self.dut.clk)
                    if int(self.dut.s1_ready.value) == 1:
                        break
                    await FallingEdge(self.dut.clk)
            await FallingEdge(self.dut.clk)
            self.dut.s0_valid.value = 0
            self.dut.s1_valid.value = 0
            self.seq_item_port.item_done()


class RouterMonitor(uvm_monitor):
    def build_phase(self):
        self.dut = ConfigDB().get(self, "", "DUT")
        self.in_ap = uvm_analysis_port("in_ap", self)
        self.out_ap = uvm_analysis_port("out_ap", self)

    async def run_phase(self):
        await Timer(1, unit="ps")
        while int(self.dut.rst_n.value) == 0:
            await RisingEdge(self.dut.clk)
            await ReadOnly()

        while True:
            await FallingEdge(self.dut.clk)
            await ReadOnly()
            if int(self.dut.rst_n.value) == 0:
                continue
            if int(self.dut.s0_valid.value) and int(self.dut.s0_ready.value):
                self.in_ap.write(("in", int(self.dut.s0_data.value)))
            if int(self.dut.s1_valid.value) and int(self.dut.s1_ready.value):
                self.in_ap.write(("in", int(self.dut.s1_data.value)))
            if int(self.dut.m0_valid.value) and int(self.dut.m0_ready.value):
                self.out_ap.write((0, int(self.dut.m0_data.value)))
            if int(self.dut.m1_valid.value) and int(self.dut.m1_ready.value):
                self.out_ap.write((1, int(self.dut.m1_data.value)))


class RouterScoreboard(uvm_scoreboard):
    def build_phase(self):
        self.in_fifo = uvm_tlm_analysis_fifo("in_fifo", self)
        self.out_fifo = uvm_tlm_analysis_fifo("out_fifo", self)
        self.expected_p0 = deque()
        self.expected_p1 = deque()
        self.expected_drops = 0
        self.verified = 0

    async def run_phase(self):
        cocotb.start_soon(self._consume_inputs())
        while True:
            port, word = await self.out_fifo.get()
            exp_queue = self.expected_p0 if port == 0 else self.expected_p1
            # Wait briefly if out_fifo slightly races in_fifo in same delta
            if not exp_queue:
                await Timer(1, unit="ps")
            assert exp_queue, f"Unexpected packet 0x{word:04x} on port {port}"
            exp = exp_queue.popleft()
            assert word == exp, f"Port {port} mismatch: expected 0x{exp:04x}, got 0x{word:04x}"
            self.verified += 1

    async def _consume_inputs(self):
        while True:
            _, word = await self.in_fifo.get()
            dest = (word >> 14) & 0x3
            if dest == 0:
                self.expected_p0.append(word)
            elif dest == 1:
                self.expected_p1.append(word)
            else:
                self.expected_drops += 1

    def check_phase(self):
        dut = cocotb.top
        assert len(self.expected_p0) == 0, f"Unconsumed port0 packets: {len(self.expected_p0)}"
        assert len(self.expected_p1) == 0, f"Unconsumed port1 packets: {len(self.expected_p1)}"
        got_drops = int(dut.dropped_cnt.value)
        assert got_drops == self.expected_drops, (
            f"Drop count mismatch: expected {self.expected_drops}, got {got_drops}"
        )
        self.logger.info(
            f"RouterScoreboard verified {self.verified} routed packets and {got_drops} dropped packets."
        )


class RouterAgent(uvm_agent):
    def build_phase(self):
        self.seqr = uvm_sequencer("seqr", self)
        self.driver = RouterDriver("driver", self)
        self.monitor = RouterMonitor("monitor", self)

    def connect_phase(self):
        self.driver.seq_item_port.connect(self.seqr.seq_item_export)


class RouterEnv(uvm_env):
    def build_phase(self):
        self.agent = RouterAgent("agent", self)
        self.scoreboard = RouterScoreboard("scoreboard", self)

    def connect_phase(self):
        self.agent.monitor.in_ap.connect(self.scoreboard.in_fifo.analysis_export)
        self.agent.monitor.out_ap.connect(self.scoreboard.out_fifo.analysis_export)


class BaseRouterTest(uvm_test):
    def build_phase(self):
        ConfigDB().set(None, "*", "DUT", cocotb.top)
        self.env = RouterEnv("env", self)

    async def reset_and_ready(self, m0_ready=1, m1_ready=1):
        dut = cocotb.top
        cocotb.start_soon(Clock(dut.clk, 10, unit="ns").start())
        dut.rst_n.value = 0
        dut.s0_valid.value = 0
        dut.s1_valid.value = 0
        dut.s0_data.value = 0
        dut.s1_data.value = 0
        dut.m0_ready.value = m0_ready
        dut.m1_ready.value = m1_ready
        for _ in range(3):
            await RisingEdge(dut.clk)
        await FallingEdge(dut.clk)
        dut.rst_n.value = 1


@pyuvm.test()
class RouterRoutingTest(BaseRouterTest):
    async def run_phase(self):
        self.raise_objection()
        await self.reset_and_ready(1, 1)
        seq = RouterTrafficSequence("traffic_seq", count=24)
        await seq.start(self.env.agent.seqr)
        for _ in range(15):
            await RisingEdge(cocotb.top.clk)
        self.drop_objection()


@pyuvm.test()
class RouterBackpressureTest(BaseRouterTest):
    async def run_phase(self):
        self.raise_objection()
        await self.reset_and_ready(0, 0)

        async def toggle_ready():
            dut = cocotb.top
            while True:
                await FallingEdge(dut.clk)
                dut.m0_ready.value = random.choice([0, 1])
                dut.m1_ready.value = random.choice([0, 1])

        bg = cocotb.start_soon(toggle_ready())
        seq = RouterTrafficSequence("bp_seq", count=24)
        await seq.start(self.env.agent.seqr)
        bg.cancel()
        cocotb.top.m0_ready.value = 1
        cocotb.top.m1_ready.value = 1
        for _ in range(25):
            await RisingEdge(cocotb.top.clk)
        self.drop_objection()
