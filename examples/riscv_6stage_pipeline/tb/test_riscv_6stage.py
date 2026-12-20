"""pyuvm + cocotb UVM Verification Suite for 6-Stage Verilog RV32I + Zicsr + ISR SoC."""

import pathlib
import random

import cocotb
from cocotb.clock import Clock
from cocotb.triggers import Event, FallingEdge, RisingEdge, Timer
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
    uvm_subscriber,
    uvm_test,
    uvm_tlm_analysis_fifo,
)

# ==================== RV32I + Zicsr ISA Constants ====================
OPC_LUI = 0b0110111
OPC_AUIPC = 0b0010111
OPC_JAL = 0b1101111
OPC_JALR = 0b1100111
OPC_BRANCH = 0b1100011
OPC_LOAD = 0b0000011
OPC_STORE = 0b0100011
OPC_OPIMM = 0b0010011
OPC_OP = 0b0110011
OPC_MISC = 0b0001111
OPC_SYSTEM = 0b1110011

MEM_BYTE = 0
MEM_HALF = 1
MEM_WORD = 2
MEM_BYTEU = 4
MEM_HALFU = 5

CSR_RW = 0b001
CSR_RS = 0b010
CSR_RC = 0b011
CSR_RWI = 0b101
CSR_RSI = 0b110
CSR_RCI = 0b111

CSR_MSTATUS = 0x300
CSR_MISA = 0x301
CSR_MIE = 0x304
CSR_MTVEC = 0x305
CSR_MSCRATCH = 0x340
CSR_MEPC = 0x341
CSR_MCAUSE = 0x342
CSR_MTVAL = 0x343
CSR_MIP = 0x344
CSR_MCYCLE = 0xB00
CSR_MINSTRET = 0xB02
CSR_MHARTID = 0xF14

CAUSE_MISALIGNED_FETCH = 0
CAUSE_ILLEGAL_INSTR = 2
CAUSE_BREAKPOINT = 3
CAUSE_MISALIGNED_LOAD = 4
CAUSE_MISALIGNED_STORE = 6
CAUSE_ECALL_M = 11

IRQ_CAUSE_MSI = 3
IRQ_CAUSE_MTI = 7
IRQ_CAUSE_MEI = 11

MMIO_SIG_ADDR = 0x80000000
MMIO_EXIT_ADDR = 0x80000004

INSTR_NOP = 0x00000013
INSTR_ECALL = 0x00000073
INSTR_EBREAK = 0x00100073
INSTR_MRET = 0x30200073
INSTR_WFI = 0x10500073

MASK32 = 0xFFFFFFFF


def u32(val):
    return val & MASK32


def sext(val, bits):
    mask = 1 << (bits - 1)
    val &= (1 << bits) - 1
    return (val ^ mask) - mask


# ==================== RV32I + Zicsr Assembler Helpers ====================
def enc_r(f7, rs2, rs1, f3, rd, opc):
    return u32(((f7 & 0x7F) << 25) | ((rs2 & 0x1F) << 20) | ((rs1 & 0x1F) << 15) | ((f3 & 0x7) << 12) | ((rd & 0x1F) << 7) | (opc & 0x7F))


def enc_i(imm, rs1, f3, rd, opc):
    return u32(((imm & 0xFFF) << 20) | ((rs1 & 0x1F) << 15) | ((f3 & 0x7) << 12) | ((rd & 0x1F) << 7) | (opc & 0x7F))


def enc_s(imm, rs2, rs1, f3, opc):
    return u32((((imm >> 5) & 0x7F) << 25) | ((rs2 & 0x1F) << 20) | ((rs1 & 0x1F) << 15) | ((f3 & 0x7) << 12) | ((imm & 0x1F) << 7) | (opc & 0x7F))


def enc_b(imm, rs2, rs1, f3):
    b12 = (imm >> 12) & 0x1
    b11 = (imm >> 11) & 0x1
    b10_5 = (imm >> 5) & 0x3F
    b4_1 = (imm >> 1) & 0xF
    return u32((b12 << 31) | (b10_5 << 25) | ((rs2 & 0x1F) << 20) | ((rs1 & 0x1F) << 15) | ((f3 & 0x7) << 12) | (b4_1 << 8) | (b11 << 7) | OPC_BRANCH)


def enc_u(imm20, rd, opc):
    return u32(((imm20 & 0xFFFFF) << 12) | ((rd & 0x1F) << 7) | (opc & 0x7F))


def enc_j(imm, rd):
    b20 = (imm >> 20) & 0x1
    b10_1 = (imm >> 1) & 0x3FF
    b11 = (imm >> 11) & 0x1
    b19_12 = (imm >> 12) & 0xFF
    return u32((b20 << 31) | (b10_1 << 21) | (b11 << 20) | (b19_12 << 12) | ((rd & 0x1F) << 7) | OPC_JAL)


def enc_csr(csr_addr, rs1_or_zimm, f3, rd):
    return u32(((csr_addr & 0xFFF) << 20) | ((rs1_or_zimm & 0x1F) << 15) | ((f3 & 0x7) << 12) | ((rd & 0x1F) << 7) | OPC_SYSTEM)


class ProgramBuilder:
    def __init__(self, words=1024):
        self.buf = [INSTR_NOP] * words
        self.pc_idx = 0

    def seek_word(self, word_idx):
        self.pc_idx = word_idx

    def emit(self, word):
        self.buf[self.pc_idx] = u32(word)
        self.pc_idx += 1

    def emit_li(self, rd, val):
        v32 = u32(val)
        sval = sext(v32, 32)
        if -2048 <= sval <= 2047:
            self.emit(enc_i(sval, 0, 0, rd, OPC_OPIMM))
        else:
            lo = sext(v32 & 0xFFF, 12)
            hi = (u32(v32 - lo) >> 12) & 0xFFFFF
            self.emit(enc_u(hi, rd, OPC_LUI))
            if lo != 0:
                self.emit(enc_i(lo, rd, 0, rd, OPC_OPIMM))

    def emit_mmio_sig(self, sig_val):
        self.emit_li(29, MMIO_SIG_ADDR)
        self.emit_li(10, sig_val)
        self.emit(enc_s(0, 10, 29, MEM_WORD, OPC_STORE))

    def emit_mmio_halt(self, exit_code):
        self.emit_li(29, MMIO_SIG_ADDR)
        self.emit_li(30, exit_code)
        self.emit(enc_s(4, 30, 29, MEM_WORD, OPC_STORE))
        for _ in range(3):
            self.emit(INSTR_NOP)

    def build(self, min_clear=420):
        last_nz = 0
        for idx, val in enumerate(self.buf):
            if val != INSTR_NOP:
                last_nz = idx + 1
        return list(self.buf[: max(min_clear, last_nz + 8)])


def load_hex_image(path_candidates, min_words=1024):
    hex_path = next((p for p in path_candidates if p.exists()), None)
    if hex_path is None:
        raise FileNotFoundError(f"Could not find hazard_suite.hex in {[str(p) for p in path_candidates]}")
    mem = [INSTR_NOP] * min_words
    idx = 0
    for raw in hex_path.read_text(encoding="utf-8").splitlines():
        line = raw.split("//")[0].strip()
        if not line:
            continue
        if line.startswith("@"):
            idx = int(line[1:], 16)
            continue
        for tok in line.split():
            if idx < len(mem):
                mem[idx] = int(tok, 16) & MASK32
                idx += 1
    return mem


# ==================== Suite-Wide Software Functional Coverage ====================
def _new_cov_state():
    return {
        "seen_tests": set(),
        "alu": set(),
        "lui": 0,
        "auipc": 0,
        "jal": 0,
        "jalr": 0,
        "branch_taken": set(),
        "branch_nottaken": set(),
        "loads": set(),
        "stores": set(),
        "byte_lanes": set(),
        "half_lanes": set(),
        "csr_ops": set(),
        "csr_addrs": set(),
        "exceptions": set(),
        "irqs": set(),
        "mret": 0,
        "direct_traps": 0,
        "vectored_traps": 0,
        "fence": 0,
        "mmio_reads": 0,
        "mmio_writes": 0,
        "total_retired": 0,
        "total_traps": 0,
    }


SHARED_COV = _new_cov_state()


# ==================== UVM Transactions ====================
class RiscvProgItem(uvm_sequence_item):
    def __init__(
        self,
        name="riscv_prog",
        imem_words=None,
        irq_schedule=None,
        max_cycles=1200,
        use_existing_imem=False,
    ):
        super().__init__(name)
        self.imem_words = list(imem_words) if imem_words else []
        self.irq_schedule = dict(irq_schedule) if irq_schedule else {}
        self.max_cycles = max_cycles
        self.use_existing_imem = use_existing_imem


class RiscvObsItem(uvm_sequence_item):
    def __init__(self, kind="CYCLE", **kwargs):
        super().__init__(f"obs_{kind.lower()}")
        self.kind = kind
        self.imem_words = kwargs.get("imem_words", [])
        self.retire_valid = kwargs.get("retire_valid", 0)
        self.retire_pc = kwargs.get("retire_pc", 0)
        self.retire_instr = kwargs.get("retire_instr", 0)
        self.retire_rd = kwargs.get("retire_rd", 0)
        self.retire_wdata = kwargs.get("retire_wdata", 0)
        self.retire_reg_write = kwargs.get("retire_reg_write", 0)
        self.trap_valid = kwargs.get("trap_valid", 0)
        self.trap_pc = kwargs.get("trap_pc", 0)
        self.trap_cause = kwargs.get("trap_cause", 0)
        self.irq_ext = kwargs.get("irq_ext", 0)
        self.irq_timer = kwargs.get("irq_timer", 0)
        self.irq_sw = kwargs.get("irq_sw", 0)
        self.live_mstatus = kwargs.get("live_mstatus", 0)
        self.live_mip = kwargs.get("live_mip", 0)


# ==================== Golden Architectural Reference Model ====================
class RiscvGoldenModel:
    def __init__(self, dmem_words=1024):
        self.dmem_words = dmem_words
        self.imem = [INSTR_NOP] * 1024
        self.reset_arch()

    def reset_arch(self, imem_words=None):
        self.regs = [0] * 32
        self.dmem = [0] * self.dmem_words
        self.ref_pc = 0
        self.mstatus_mie = 0
        self.mstatus_mpie = 0
        self.mie_msie = 0
        self.mie_mtie = 0
        self.mie_meie = 0
        self.mip_msip = 0
        self.mtvec = 0
        self.mscratch = 0
        self.mepc = 0
        self.mcause = 0
        self.mtval = 0
        self.mmio_sig = 0
        self.mmio_exit = 0
        if imem_words is not None:
            self.imem = list(imem_words) + [INSTR_NOP] * max(0, 1024 - len(imem_words))

    def read_csr(self, addr, live_mip, dut_wdata):
        if addr == CSR_MSTATUS:
            return (0b11 << 11) | (self.mstatus_mpie << 7) | (self.mstatus_mie << 3)
        if addr == CSR_MISA:
            return 0x40000100
        if addr == CSR_MIE:
            return (self.mie_meie << 11) | (self.mie_mtie << 7) | (self.mie_msie << 3)
        if addr == CSR_MTVEC:
            return self.mtvec
        if addr == CSR_MSCRATCH:
            return self.mscratch
        if addr == CSR_MEPC:
            return self.mepc
        if addr == CSR_MCAUSE:
            return self.mcause
        if addr == CSR_MTVAL:
            return self.mtval
        if addr == CSR_MIP:
            return live_mip
        if addr in (CSR_MCYCLE, CSR_MINSTRET):
            return dut_wdata
        if addr == CSR_MHARTID:
            return 0
        raise AssertionError(f"[SCB FAIL] Unknown CSR read 0x{addr:03x}")

    def step_retire(self, obs):
        if obs.retire_pc != self.ref_pc:
            raise AssertionError(f"[SCB FAIL] Retire PC mismatch: dut=0x{obs.retire_pc:08x} ref=0x{self.ref_pc:08x}")
        exp_instr = self.imem[self.ref_pc >> 2]
        if obs.retire_instr != exp_instr:
            raise AssertionError(
                f"[SCB FAIL] Retire instr mismatch @ 0x{obs.retire_pc:08x}: dut=0x{obs.retire_instr:08x} ref=0x{exp_instr:08x}"
            )

        opc = exp_instr & 0x7F
        rd = (exp_instr >> 7) & 0x1F
        f3 = (exp_instr >> 12) & 0x7
        rs1 = (exp_instr >> 15) & 0x1F
        rs2 = (exp_instr >> 20) & 0x1F
        f7 = (exp_instr >> 25) & 0x7F
        csr_a = (exp_instr >> 20) & 0xFFF

        imm_i = sext(exp_instr >> 20, 12)
        imm_s = sext(((exp_instr >> 25) << 5) | ((exp_instr >> 7) & 0x1F), 12)
        imm_b = sext(
            (((exp_instr >> 31) & 1) << 12)
            | (((exp_instr >> 7) & 1) << 11)
            | (((exp_instr >> 25) & 0x3F) << 5)
            | (((exp_instr >> 8) & 0xF) << 1),
            13,
        )
        imm_u = exp_instr & 0xFFFFF000
        imm_j = sext(
            (((exp_instr >> 31) & 1) << 20)
            | (((exp_instr >> 12) & 0xFF) << 12)
            | (((exp_instr >> 20) & 1) << 11)
            | (((exp_instr >> 21) & 0x3FF) << 1),
            21,
        )

        next_pc = u32(self.ref_pc + 4)
        exp_we = 0
        res = 0

        if opc == OPC_LUI:
            res = u32(imm_u)
            exp_we = 1 if rd != 0 else 0
        elif opc == OPC_AUIPC:
            res = u32(self.ref_pc + imm_u)
            exp_we = 1 if rd != 0 else 0
        elif opc == OPC_JAL:
            res = u32(self.ref_pc + 4)
            exp_we = 1 if rd != 0 else 0
            next_pc = u32(self.ref_pc + imm_j)
        elif opc == OPC_JALR:
            res = u32(self.ref_pc + 4)
            exp_we = 1 if rd != 0 else 0
            next_pc = u32(self.regs[rs1] + imm_i) & 0xFFFFFFFE
        elif opc == OPC_BRANCH:
            a = self.regs[rs1]
            b = self.regs[rs2]
            sa = sext(a, 32)
            sb = sext(b, 32)
            taken = (
                (a == b) if f3 == 0
                else (a != b) if f3 == 1
                else (sa < sb) if f3 == 4
                else (sa >= sb) if f3 == 5
                else (a < b) if f3 == 6
                else (a >= b)
            )
            if taken:
                next_pc = u32(self.ref_pc + imm_b)
        elif opc == OPC_LOAD:
            addr = u32(self.regs[rs1] + imm_i)
            exp_we = 1 if rd != 0 else 0
            if addr == MMIO_SIG_ADDR:
                res = self.mmio_sig
            elif addr == MMIO_EXIT_ADDR:
                res = self.mmio_exit
            else:
                rword = self.dmem[(addr & 0xFFC) >> 2]
                boff = addr & 0x3
                rbyte = (rword >> (boff * 8)) & 0xFF
                rhalf = (rword >> (16 if (addr & 2) else 0)) & 0xFFFF
                if f3 == MEM_BYTE:
                    res = u32(sext(rbyte, 8))
                elif f3 == MEM_BYTEU:
                    res = rbyte
                elif f3 == MEM_HALF:
                    res = u32(sext(rhalf, 16))
                elif f3 == MEM_HALFU:
                    res = rhalf
                else:
                    res = rword
        elif opc == OPC_STORE:
            addr = u32(self.regs[rs1] + imm_s)
            b = self.regs[rs2]
            if addr == MMIO_SIG_ADDR:
                self.mmio_sig = b
            elif addr == MMIO_EXIT_ADDR:
                self.mmio_exit = b
            else:
                widx = (addr & 0xFFC) >> 2
                w = self.dmem[widx]
                boff = addr & 0x3
                if f3 == MEM_BYTE:
                    shift = boff * 8
                    self.dmem[widx] = (w & ~(0xFF << shift)) | ((b & 0xFF) << shift)
                elif f3 == MEM_HALF:
                    shift = 16 if (addr & 2) else 0
                    self.dmem[widx] = (w & ~(0xFFFF << shift)) | ((b & 0xFFFF) << shift)
                else:
                    self.dmem[widx] = b
        elif opc == OPC_OPIMM:
            a = self.regs[rs1]
            b = u32(imm_i)
            sh = b & 0x1F
            exp_we = 1 if rd != 0 else 0
            if f3 == 0:
                res = u32(a + b)
            elif f3 == 2:
                res = 1 if sext(a, 32) < sext(b, 32) else 0
            elif f3 == 3:
                res = 1 if a < b else 0
            elif f3 == 4:
                res = u32(a ^ b)
            elif f3 == 6:
                res = u32(a | b)
            elif f3 == 7:
                res = u32(a & b)
            elif f3 == 1:
                res = u32(a << sh)
            else:
                res = u32(sext(a, 32) >> sh) if (f7 & 0x20) else u32(a >> sh)
        elif opc == OPC_OP:
            a = self.regs[rs1]
            b = self.regs[rs2]
            sh = b & 0x1F
            exp_we = 1 if rd != 0 else 0
            if f3 == 0:
                res = u32(a - b) if (f7 & 0x20) else u32(a + b)
            elif f3 == 1:
                res = u32(a << sh)
            elif f3 == 2:
                res = 1 if sext(a, 32) < sext(b, 32) else 0
            elif f3 == 3:
                res = 1 if a < b else 0
            elif f3 == 4:
                res = u32(a ^ b)
            elif f3 == 5:
                res = u32(sext(a, 32) >> sh) if (f7 & 0x20) else u32(a >> sh)
            elif f3 == 6:
                res = u32(a | b)
            else:
                res = u32(a & b)
        elif opc == OPC_SYSTEM:
            if exp_instr == INSTR_MRET:
                self.mstatus_mie = self.mstatus_mpie
                self.mstatus_mpie = 1
                next_pc = self.mepc & 0xFFFFFFFC
            elif exp_instr not in (INSTR_WFI, INSTR_ECALL):
                res = self.read_csr(csr_a, obs.live_mip, obs.retire_wdata)
                exp_we = 1 if rd != 0 else 0
                op_val = rs1 if (f3 & 4) else self.regs[rs1]
                wr_en = f3 in (CSR_RW, CSR_RWI) or op_val != 0
                if f3 in (CSR_RW, CSR_RWI):
                    new_csr = u32(op_val)
                elif f3 in (CSR_RS, CSR_RSI):
                    new_csr = u32(res | op_val)
                else:
                    new_csr = u32(res & ~op_val)
                if wr_en:
                    if csr_a == CSR_MSTATUS:
                        self.mstatus_mie = (new_csr >> 3) & 1
                        self.mstatus_mpie = (new_csr >> 7) & 1
                    elif csr_a == CSR_MIE:
                        self.mie_msie = (new_csr >> 3) & 1
                        self.mie_mtie = (new_csr >> 7) & 1
                        self.mie_meie = (new_csr >> 11) & 1
                    elif csr_a == CSR_MTVEC:
                        self.mtvec = (new_csr & 0xFFFFFFFC) | (new_csr & 1)
                    elif csr_a == CSR_MSCRATCH:
                        self.mscratch = new_csr
                    elif csr_a == CSR_MEPC:
                        self.mepc = new_csr & 0xFFFFFFFC
                    elif csr_a == CSR_MCAUSE:
                        self.mcause = new_csr
                    elif csr_a == CSR_MTVAL:
                        self.mtval = new_csr
                    elif csr_a == CSR_MIP:
                        self.mip_msip = (new_csr >> 3) & 1

        if obs.retire_reg_write != exp_we:
            raise AssertionError(
                f"[SCB FAIL] reg_write mismatch @ 0x{obs.retire_pc:08x} instr=0x{exp_instr:08x} "
                f"dut_we={obs.retire_reg_write} exp_we={exp_we}"
            )
        if exp_we:
            if obs.retire_rd != rd:
                raise AssertionError(f"[SCB FAIL] rd mismatch @ 0x{obs.retire_pc:08x} dut={obs.retire_rd} ref={rd}")
            if obs.retire_wdata != res:
                raise AssertionError(
                    f"[SCB FAIL] wdata mismatch @ 0x{obs.retire_pc:08x} x{rd}: dut=0x{obs.retire_wdata:08x} "
                    f"ref=0x{res:08x} (instr=0x{exp_instr:08x})"
                )
            if rd != 0:
                self.regs[rd] = res

        self.ref_pc = next_pc

    def step_trap(self, obs):
        if obs.trap_pc != self.ref_pc:
            raise AssertionError(
                f"[SCB FAIL] Trap PC mismatch: dut=0x{obs.trap_pc:08x} ref=0x{self.ref_pc:08x} cause=0x{obs.trap_cause:08x}"
            )
        is_irq = bool(obs.trap_cause & 0x80000000)
        code = obs.trap_cause & 0x1F
        if is_irq:
            if not self.mstatus_mie:
                raise AssertionError(f"[SCB FAIL] Async IRQ fired while MIE=0 @ pc=0x{obs.trap_pc:08x}")
            if code == IRQ_CAUSE_MEI and not (self.mie_meie and obs.irq_ext):
                raise AssertionError("[SCB FAIL] Spurious MEI trap")
            if code == IRQ_CAUSE_MSI and not (self.mie_msie and (obs.irq_sw or self.mip_msip)):
                raise AssertionError("[SCB FAIL] Spurious MSI trap")
            if code == IRQ_CAUSE_MTI and not (self.mie_mtie and obs.irq_timer):
                raise AssertionError("[SCB FAIL] Spurious MTI trap")
            self.mepc = self.ref_pc & 0xFFFFFFFC
            self.mcause = obs.trap_cause
            self.mtval = 0
            self.mstatus_mpie = self.mstatus_mie
            self.mstatus_mie = 0
            if self.mtvec & 1:
                self.ref_pc = u32((self.mtvec & 0xFFFFFFFC) + code * 4)
            else:
                self.ref_pc = self.mtvec & 0xFFFFFFFC
        else:
            instr = self.imem[self.ref_pc >> 2]
            opc = instr & 0x7F
            f3 = (instr >> 12) & 0x7
            rs1 = (instr >> 15) & 0x1F
            imm_i = sext(instr >> 20, 12)
            imm_s = sext(((instr >> 25) << 5) | ((instr >> 7) & 0x1F), 12)
            imm_b = sext(
                (((instr >> 31) & 1) << 12)
                | (((instr >> 7) & 1) << 11)
                | (((instr >> 25) & 0x3F) << 5)
                | (((instr >> 8) & 0xF) << 1),
                13,
            )
            imm_j = sext(
                (((instr >> 31) & 1) << 20)
                | (((instr >> 12) & 0xFF) << 12)
                | (((instr >> 20) & 1) << 11)
                | (((instr >> 21) & 0x3FF) << 1),
                21,
            )

            exp_code = CAUSE_ILLEGAL_INSTR
            exp_val = instr
            if opc == OPC_SYSTEM and instr == INSTR_ECALL and self.mtvec != 0:
                exp_code = CAUSE_ECALL_M
                exp_val = 0
            elif opc == OPC_SYSTEM and instr == INSTR_EBREAK:
                exp_code = CAUSE_BREAKPOINT
                exp_val = self.ref_pc
            elif opc == OPC_LOAD and f3 in (MEM_HALF, MEM_HALFU, MEM_WORD):
                addr = u32(self.regs[rs1] + imm_i)
                if (f3 != MEM_WORD and (addr & 1)) or (f3 == MEM_WORD and (addr & 3)):
                    exp_code = CAUSE_MISALIGNED_LOAD
                    exp_val = addr
            elif opc == OPC_STORE and f3 in (MEM_HALF, MEM_WORD):
                addr = u32(self.regs[rs1] + imm_s)
                if (f3 == MEM_HALF and (addr & 1)) or (f3 == MEM_WORD and (addr & 3)):
                    exp_code = CAUSE_MISALIGNED_STORE
                    exp_val = addr
            elif opc == OPC_JALR and f3 == 0:
                bad_t = u32(self.regs[rs1] + imm_i) & 0xFFFFFFFE
                if bad_t & 3:
                    exp_code = CAUSE_MISALIGNED_FETCH
                    exp_val = bad_t
            elif opc == OPC_JAL:
                bad_t = u32(self.ref_pc + imm_j)
                if bad_t & 3:
                    exp_code = CAUSE_MISALIGNED_FETCH
                    exp_val = bad_t
            elif opc == OPC_BRANCH and f3 in (0, 1, 4, 5, 6, 7):
                bad_t = u32(self.ref_pc + imm_b)
                if bad_t & 3:
                    exp_code = CAUSE_MISALIGNED_FETCH
                    exp_val = bad_t

            if code != exp_code:
                raise AssertionError(
                    f"[SCB FAIL] Exception cause mismatch @ 0x{obs.trap_pc:08x} instr=0x{instr:08x} "
                    f"dut={code} exp={exp_code}"
                )
            self.mepc = self.ref_pc & 0xFFFFFFFC
            self.mcause = obs.trap_cause
            self.mtval = exp_val
            self.mstatus_mpie = self.mstatus_mie
            self.mstatus_mie = 0
            self.ref_pc = self.mtvec & 0xFFFFFFFC


# ==================== UVM Sequences ====================
class HexBootSequence(uvm_sequence):
    async def body(self):
        here = pathlib.Path(__file__).resolve().parent.parent
        words = load_hex_image([pathlib.Path("mem/hazard_suite.hex"), here / "mem" / "hazard_suite.hex"])
        item = RiscvProgItem("hex_boot", imem_words=words, use_existing_imem=True, max_cycles=500)
        await self.start_item(item)
        await self.finish_item(item)


class FullRv32iIsaSequence(uvm_sequence):
    async def body(self):
        pb = ProgramBuilder()
        pb.emit(enc_u(0xABCDE, 1, OPC_LUI))
        pb.emit(enc_u(0x00012, 2, OPC_AUIPC))
        pb.emit(enc_i(-500, 0, 0, 3, OPC_OPIMM))
        pb.emit(enc_i(-100, 3, 2, 4, OPC_OPIMM))    # SLTI
        pb.emit(enc_i(100, 3, 3, 5, OPC_OPIMM))     # SLTIU
        pb.emit(enc_i(0x5A5, 3, 4, 6, OPC_OPIMM))   # XORI
        pb.emit(enc_i(0x0FF, 6, 6, 7, OPC_OPIMM))   # ORI
        pb.emit(enc_i(0x3F0, 7, 7, 8, OPC_OPIMM))   # ANDI
        pb.emit(enc_r(0, 7, 8, 1, 9, OPC_OPIMM))    # SLLI <<7
        pb.emit(enc_r(0, 3, 3, 5, 10, OPC_OPIMM))   # SRLI >>3
        pb.emit(enc_r(0x20, 4, 3, 5, 11, OPC_OPIMM))  # SRAI >>>4
        # OP instructions
        pb.emit(enc_r(0, 9, 1, 0, 12, OPC_OP))      # ADD
        pb.emit(enc_r(0x20, 9, 1, 0, 13, OPC_OP))   # SUB
        pb.emit(enc_r(0, 4, 12, 1, 14, OPC_OP))     # SLL
        pb.emit(enc_r(0, 10, 3, 2, 15, OPC_OP))     # SLT
        pb.emit(enc_r(0, 10, 3, 3, 16, OPC_OP))     # SLTU
        pb.emit(enc_r(0, 13, 12, 4, 17, OPC_OP))    # XOR
        pb.emit(enc_r(0, 4, 1, 5, 18, OPC_OP))      # SRL
        pb.emit(enc_r(0x20, 5, 1, 5, 19, OPC_OP))   # SRA
        pb.emit(enc_r(0, 17, 18, 6, 20, OPC_OP))    # OR
        pb.emit(enc_r(0, 19, 20, 7, 21, OPC_OP))    # AND
        # Subword DMEM across all 4 byte offsets & both halfword offsets
        pb.emit_li(25, 0x00000100)
        pb.emit_li(26, 0x11223384)
        pb.emit_li(27, 0x0000AABB)
        pb.emit(enc_s(0, 26, 25, MEM_BYTE, OPC_STORE))
        pb.emit(enc_s(1, 27, 25, MEM_BYTE, OPC_STORE))
        pb.emit(enc_s(2, 14, 25, MEM_BYTE, OPC_STORE))
        pb.emit(enc_s(3, 15, 25, MEM_BYTE, OPC_STORE))
        pb.emit(enc_i(0, 25, MEM_BYTE, 2, OPC_LOAD))
        pb.emit(enc_i(1, 25, MEM_BYTEU, 3, OPC_LOAD))
        pb.emit(enc_i(2, 25, MEM_BYTEU, 4, OPC_LOAD))
        pb.emit(enc_i(3, 25, MEM_BYTE, 5, OPC_LOAD))
        pb.emit(enc_s(4, 27, 25, MEM_HALF, OPC_STORE))
        pb.emit(enc_s(6, 14, 25, MEM_HALF, OPC_STORE))
        pb.emit(enc_i(4, 25, MEM_HALF, 6, OPC_LOAD))
        pb.emit(enc_i(6, 25, MEM_HALFU, 7, OPC_LOAD))
        pb.emit(enc_s(8, 15, 25, MEM_WORD, OPC_STORE))
        pb.emit(enc_i(8, 25, MEM_WORD, 8, OPC_LOAD))
        # All 6 branches both not-taken and taken + JAL + JALR + FENCE + FENCE.I + WFI
        pb.emit_li(26, 10)
        pb.emit_li(27, -5)
        pb.emit(enc_b(8, 27, 26, 0)); pb.emit(enc_b(8, 26, 26, 0)); pb.emit(INSTR_NOP)
        pb.emit(enc_b(8, 26, 26, 1)); pb.emit(enc_b(8, 27, 26, 1)); pb.emit(INSTR_NOP)
        pb.emit(enc_b(8, 27, 26, 4)); pb.emit(enc_b(8, 26, 27, 4)); pb.emit(INSTR_NOP)
        pb.emit(enc_b(8, 26, 27, 5)); pb.emit(enc_b(8, 27, 26, 5)); pb.emit(INSTR_NOP)
        pb.emit(enc_b(8, 26, 27, 6)); pb.emit(enc_b(8, 27, 26, 6)); pb.emit(INSTR_NOP)
        pb.emit(enc_b(8, 27, 26, 7)); pb.emit(enc_b(8, 26, 27, 7)); pb.emit(INSTR_NOP)
        pb.emit(enc_j(8, 28)); pb.emit(INSTR_NOP)
        pb.emit(enc_u(0, 11, OPC_AUIPC))
        pb.emit(enc_i(13, 11, 0, 12, OPC_JALR))  # LSB masked!
        pb.emit(INSTR_NOP)
        pb.emit(INSTR_NOP)
        pb.emit(0x0FF0000F)  # FENCE
        pb.emit(0x0000100F)  # FENCE.I
        pb.emit(INSTR_WFI)
        # MMIO sig write + MMIO_SIG / MMIO_EXIT readback + halt
        pb.emit_mmio_sig(0xA5A55A5A)
        pb.emit(enc_i(0, 29, MEM_WORD, 10, OPC_LOAD))
        pb.emit(enc_i(4, 29, MEM_WORD, 11, OPC_LOAD))
        pb.emit_mmio_halt(1)

        item = RiscvProgItem("full_isa_mem", imem_words=pb.build(240), max_cycles=600)
        await self.start_item(item)
        await self.finish_item(item)


class HazardForwardingSequence(uvm_sequence):
    async def body(self):
        pb = ProgramBuilder()
        pb.emit_li(1, 0x10)
        pb.emit_li(2, 0x20)
        pb.emit(enc_i(999, 0, 0, 0, OPC_OPIMM))      # x0 write protection
        pb.emit(enc_r(0, 2, 1, 0, 3, OPC_OP))         # x3 = 0x30
        pb.emit(enc_r(0, 0, 3, 0, 4, OPC_OP))         # dist-1 MEM->EX rs1
        pb.emit(enc_r(0, 3, 0, 0, 5, OPC_OP))         # dist-2 WB->EX rs2
        pb.emit(enc_r(0, 4, 3, 0, 6, OPC_OP))         # dist-3 WB->ID bypass A & B
        pb.emit_li(7, 0x200)
        pb.emit(enc_s(0, 6, 7, MEM_WORD, OPC_STORE))
        pb.emit(enc_i(0, 7, MEM_WORD, 8, OPC_LOAD))
        pb.emit(enc_r(0, 1, 8, 0, 9, OPC_OP))         # load-use stall rs1
        pb.emit(enc_i(0, 7, MEM_WORD, 11, OPC_LOAD))
        pb.emit(enc_r(0, 11, 2, 0, 12, OPC_OP))       # load-use stall rs2
        pb.emit(enc_b(8, 1, 1, 0))                    # BEQ taken flushes stalled load below
        pb.emit(enc_i(0, 7, MEM_WORD, 13, OPC_LOAD))
        pb.emit_mmio_sig(0xFEED1234)
        pb.emit_mmio_halt(2)

        item = RiscvProgItem("hazard_fwd", imem_words=pb.build(128), max_cycles=400)
        await self.start_item(item)
        await self.finish_item(item)


class ZicsrAndExceptionsSequence(uvm_sequence):
    async def body(self):
        pb = ProgramBuilder()
        pb.emit_li(5, 0x100)
        pb.emit(enc_csr(CSR_MTVEC, 5, CSR_RW, 0))
        pb.emit(enc_csr(CSR_MSTATUS, 8, CSR_RWI, 6))
        pb.emit(enc_csr(CSR_MSTATUS, 8, CSR_RCI, 7))
        pb.emit(enc_csr(CSR_MIE, 1, CSR_RSI, 0))
        pb.emit_li(8, 0x55AA1234)
        pb.emit(enc_csr(CSR_MSCRATCH, 8, CSR_RW, 9))
        pb.emit_li(10, 0x0000000F)
        pb.emit(enc_csr(CSR_MSCRATCH, 10, CSR_RS, 11))
        pb.emit(enc_csr(CSR_MSCRATCH, 10, CSR_RC, 12))
        for reg, csr in (
            (13, CSR_MISA),
            (14, CSR_MCYCLE),
            (15, CSR_MINSTRET),
            (16, CSR_MHARTID),
            (17, CSR_MEPC),
            (18, CSR_MCAUSE),
            (19, CSR_MTVAL),
            (20, CSR_MIP),
        ):
            pb.emit(enc_csr(csr, 0, CSR_RS, reg))
        for csr in (CSR_MISA, CSR_MEPC, CSR_MCAUSE, CSR_MTVAL):
            pb.emit(enc_csr(csr, 5, CSR_RW, 0))
        # ECALL (11) & EBREAK (3)
        pb.emit(INSTR_ECALL)
        pb.emit(INSTR_EBREAK)
        # Misaligned Loads (4) & Stores (6)
        pb.emit_li(21, 0x00000101)
        pb.emit_li(22, 0x00000102)
        pb.emit(enc_i(0, 21, MEM_HALF, 23, OPC_LOAD))
        pb.emit(enc_i(0, 22, MEM_WORD, 23, OPC_LOAD))
        pb.emit(enc_s(0, 5, 21, MEM_HALF, OPC_STORE))
        pb.emit(enc_s(0, 5, 22, MEM_WORD, OPC_STORE))
        # Misaligned Fetch (0)
        pb.emit(enc_u(0, 24, OPC_AUIPC))
        pb.emit(enc_i(10, 24, 0, 0, OPC_JALR))
        # Illegal instructions (2): bad opcodes, funct3, funct7, CSR RO write, CSR unknown
        pb.emit(0x00000000)
        pb.emit(enc_i(0, 0, 1, 0, OPC_JALR))
        pb.emit(enc_b(4, 0, 0, 2))
        pb.emit(enc_i(0, 0, 3, 0, OPC_LOAD))
        pb.emit(enc_s(0, 0, 0, 3, OPC_STORE))
        pb.emit(enc_r(1, 1, 0, 1, 1, OPC_OPIMM))
        pb.emit(enc_r(1, 1, 0, 5, 1, OPC_OPIMM))
        for bad_f3 in range(8):
            pb.emit(enc_r(1, 1, 1, bad_f3, 1, OPC_OP))
        pb.emit(0x0000200F)
        pb.emit(0x12300073)
        pb.emit(0x00004073)
        pb.emit(enc_csr(CSR_MHARTID, 5, CSR_RW, 0))
        pb.emit(enc_csr(0x3FF, 0, CSR_RS, 1))
        pb.emit_mmio_sig(0x600D7EAD)
        pb.emit_mmio_halt(3)

        # Direct ISR @ PC 0x100 (word index 64)
        pb.seek_word(64)
        pb.emit(enc_csr(CSR_MSCRATCH, 31, CSR_RW, 31))
        pb.emit(enc_csr(CSR_MEPC, 0, CSR_RS, 31))
        pb.emit(enc_i(4, 31, 0, 31, OPC_OPIMM))
        pb.emit(enc_csr(CSR_MEPC, 31, CSR_RW, 0))
        pb.emit(enc_csr(CSR_MSCRATCH, 31, CSR_RW, 31))
        pb.emit(INSTR_MRET)

        item = RiscvProgItem("zicsr_exc_isr", imem_words=pb.build(160), max_cycles=1400)
        await self.start_item(item)
        await self.finish_item(item)


class VectoredInterruptsSequence(uvm_sequence):
    async def body(self):
        pb = ProgramBuilder()
        pb.emit_li(5, 0x101)
        pb.emit(enc_csr(CSR_MTVEC, 5, CSR_RW, 0))
        pb.emit_li(5, 0x00000888)
        pb.emit(enc_csr(CSR_MIE, 5, CSR_RW, 0))
        pb.emit(enc_csr(CSR_MSTATUS, 8, CSR_RSI, 0))
        pb.emit(enc_csr(CSR_MIP, 8, CSR_RSI, 0))
        pb.emit(INSTR_ECALL)  # Sync exception -> vectored base+0
        for _ in range(38):
            pb.emit(enc_i(1, 11, 0, 11, OPC_OPIMM))
        pb.emit(enc_j((160 - pb.pc_idx) * 4, 0))

        # Vector jump table at 0x100 (word 64):
        pb.seek_word(64); pb.emit(enc_j((96 - 64) * 4, 0))
        pb.seek_word(67); pb.emit(enc_j((112 - 67) * 4, 0))
        pb.seek_word(71); pb.emit(enc_j((128 - 71) * 4, 0))
        pb.seek_word(75); pb.emit(enc_j((144 - 75) * 4, 0))

        # Sync stub (word 96)
        pb.seek_word(96)
        pb.emit(enc_csr(CSR_MEPC, 0, CSR_RS, 31))
        pb.emit(enc_i(4, 31, 0, 31, OPC_OPIMM))
        pb.emit(enc_csr(CSR_MEPC, 31, CSR_RW, 0))
        pb.emit(INSTR_MRET)

        # MSI handler (word 112)
        pb.seek_word(112)
        pb.emit(enc_i(1, 25, 0, 25, OPC_OPIMM))
        pb.emit(enc_csr(CSR_MIP, 8, CSR_RCI, 0))
        pb.emit(enc_csr(CSR_MIE, 8, CSR_RCI, 0))
        pb.emit(INSTR_MRET)

        # MTI handler (word 128)
        pb.seek_word(128)
        pb.emit(enc_i(1, 26, 0, 26, OPC_OPIMM))
        pb.emit(enc_i(128, 0, 0, 30, OPC_OPIMM))
        pb.emit(enc_csr(CSR_MIE, 30, CSR_RC, 0))
        pb.emit(INSTR_MRET)

        # MEI handler (word 144)
        pb.seek_word(144)
        pb.emit(enc_i(1, 27, 0, 27, OPC_OPIMM))
        pb.emit_li(30, 0x800)
        pb.emit(enc_csr(CSR_MIE, 30, CSR_RC, 0))
        pb.emit(INSTR_MRET)

        # Main loop (word 160)
        pb.seek_word(160)
        for k in range(180):
            if k in (55, 110, 150):
                pb.emit_li(5, 0x00000888)
                pb.emit(enc_csr(CSR_MIE, 5, CSR_RS, 0))
            else:
                pb.emit(enc_i(1, 11, 0, 11, OPC_OPIMM))
        pb.emit_mmio_sig(0x1234ABCD)
        pb.emit_mmio_halt(4)

        irq_sched = {
            30: (1, 0, 0),
            42: (0, 0, 0),
            90: (0, 1, 0),
            102: (0, 0, 0),
            145: (0, 0, 1),
            157: (0, 0, 0),
            200: (1, 1, 1),
            215: (0, 0, 0),
        }
        item = RiscvProgItem("vectored_irq_isr", imem_words=pb.build(420), irq_schedule=irq_sched, max_cycles=900)
        await self.start_item(item)
        await self.finish_item(item)


class SeededRandomStressSequence(uvm_sequence):
    def __init__(self, name="rand_stress", seed=0x5177061, num_ops=160):
        super().__init__(name)
        self.seed = seed
        self.num_ops = num_ops

    async def body(self):
        rng = random.Random(self.seed)
        pb = ProgramBuilder()
        for r in range(1, 16):
            pb.emit_li(r, rng.getrandbits(32))
        pb.emit_li(16, 0x00000180)
        r_ops = [
            (0x00, 0), (0x20, 0), (0x00, 1), (0x00, 2), (0x00, 3),
            (0x00, 4), (0x00, 5), (0x20, 5), (0x00, 6), (0x00, 7),
        ]
        for _ in range(self.num_ops):
            kind = rng.randrange(4)
            rd = rng.randint(1, 15)
            ra = rng.randint(1, 15)
            rb = rng.randint(1, 15)
            if kind == 0:
                f7, f3 = rng.choice(r_ops)
                pb.emit(enc_r(f7, rb, ra, f3, rd, OPC_OP))
            elif kind == 1:
                imm = rng.randint(-2048, 2047)
                pb.emit(enc_i(imm, ra, 0, rd, OPC_OPIMM))
            elif kind == 2:
                off = rng.randrange(0, 32, 4)
                pb.emit(enc_s(off, rb, 16, MEM_WORD, OPC_STORE))
                pb.emit(enc_i(off, 16, MEM_WORD, rd, OPC_LOAD))
            else:
                pb.emit(enc_u(rng.getrandbits(20), rd, OPC_LUI))
        pb.emit_mmio_sig(0xBEEF0000 | (self.seed & 0xFFFF))
        pb.emit_mmio_halt(10)

        item = RiscvProgItem(f"rand_{self.seed:x}", imem_words=pb.build(300), max_cycles=1000)
        await self.start_item(item)
        await self.finish_item(item)


# ==================== UVM Driver, Monitor, Scoreboard & Coverage ====================
class RiscvDriver(uvm_driver):
    def build_phase(self):
        self.dut = ConfigDB().get(self, "", "DUT")
        self.ctx = ConfigDB().get(self, "", "ACTIVE_CTX")

    async def run_phase(self):
        self.dut.irq_ext.value = 0
        self.dut.irq_timer.value = 0
        self.dut.irq_sw.value = 0
        self.dut.ext_imem_we.value = 0
        self.dut.ext_imem_waddr.value = 0
        self.dut.ext_imem_wdata.value = 0

        while True:
            item = await self.seq_item_port.get_next_item()
            await FallingEdge(self.dut.clk)
            self.dut.rst_n.value = 0
            self.dut.irq_ext.value = 0
            self.dut.irq_timer.value = 0
            self.dut.irq_sw.value = 0

            if not item.use_existing_imem:
                for word_idx, word_val in enumerate(item.imem_words):
                    self.dut.ext_imem_we.value = 1
                    self.dut.ext_imem_waddr.value = word_idx * 4
                    self.dut.ext_imem_wdata.value = word_val
                    await RisingEdge(self.dut.clk)
                    await FallingEdge(self.dut.clk)
                self.dut.ext_imem_we.value = 0
            else:
                self.dut.ext_imem_we.value = 0
                for _ in range(2):
                    await RisingEdge(self.dut.clk)
                    await FallingEdge(self.dut.clk)

            self.ctx["imem"] = list(item.imem_words)
            self.ctx["halt_done"] = Event()
            self.ctx["reset_needed"] = True
            await RisingEdge(self.dut.clk)
            await FallingEdge(self.dut.clk)

            self.dut.rst_n.value = 1
            cyc = 0
            while int(self.dut.halted.value) == 0 and cyc < item.max_cycles:
                if cyc in item.irq_schedule:
                    ie, it, isw = item.irq_schedule[cyc]
                    self.dut.irq_ext.value = ie
                    self.dut.irq_timer.value = it
                    self.dut.irq_sw.value = isw
                await RisingEdge(self.dut.clk)
                await FallingEdge(self.dut.clk)
                cyc += 1

            self.dut.irq_ext.value = 0
            self.dut.irq_timer.value = 0
            self.dut.irq_sw.value = 0
            if int(self.dut.halted.value) == 0:
                raise AssertionError(
                    f"[FAIL] {item.get_name()} did not halt within {item.max_cycles} cycles "
                    f"(pc=0x{int(self.dut.retire_pc.value):08x}, traps={int(self.dut.trap_cnt.value)})"
                )
            # Allow monitor to emit HALTED and scoreboard to drain remaining FIFO items
            await self.ctx["halt_done"].wait()
            self.seq_item_port.item_done()


class RiscvMonitor(uvm_monitor):
    def build_phase(self):
        self.dut = ConfigDB().get(self, "", "DUT")
        self.ctx = ConfigDB().get(self, "", "ACTIVE_CTX")
        self.ap = uvm_analysis_port("ap", self)
        self.was_running = False

    async def run_phase(self):
        while True:
            await FallingEdge(self.dut.clk)
            await Timer(1, unit="ns")
            if int(self.dut.rst_n.value) == 0:
                if self.ctx.get("reset_needed"):
                    self.ctx["reset_needed"] = False
                    self.was_running = False
                    self.ap.write(RiscvObsItem(kind="RESET_PROG", imem_words=list(self.ctx["imem"])))
                continue
            if int(self.dut.halted.value) == 1:
                if self.was_running:
                    self.was_running = False
                    self.ap.write(RiscvObsItem(kind="HALTED"))
                continue

            self.was_running = True
            self.ap.write(
                RiscvObsItem(
                    kind="CYCLE",
                    retire_valid=int(self.dut.retire_valid.value),
                    retire_pc=int(self.dut.retire_pc.value),
                    retire_instr=int(self.dut.retire_instr.value),
                    retire_rd=int(self.dut.retire_rd.value),
                    retire_wdata=int(self.dut.retire_wdata.value),
                    retire_reg_write=int(self.dut.retire_reg_write.value),
                    trap_valid=int(self.dut.trap_valid_o.value),
                    trap_pc=int(self.dut.trap_pc_o.value),
                    trap_cause=int(self.dut.trap_cause_o.value),
                    irq_ext=int(self.dut.irq_ext.value),
                    irq_timer=int(self.dut.irq_timer.value),
                    irq_sw=int(self.dut.irq_sw.value),
                    live_mstatus=int(self.dut.csr_mstatus_o.value),
                    live_mip=int(self.dut.csr_mip_o.value),
                )
            )


class RiscvScoreboard(uvm_scoreboard):
    def build_phase(self):
        self.fifo = uvm_tlm_analysis_fifo("fifo", self)
        self.ctx = ConfigDB().get(self, "", "ACTIVE_CTX")
        self.model = RiscvGoldenModel()
        self.retired_cnt = 0
        self.trap_cnt = 0

    async def run_phase(self):
        while True:
            obs = await self.fifo.get()
            if obs.kind == "RESET_PROG":
                self.model.reset_arch(obs.imem_words)
            elif obs.kind == "HALTED":
                self.ctx["halt_done"].set()
            elif obs.kind == "CYCLE":
                if obs.retire_valid:
                    self.model.step_retire(obs)
                    self.retired_cnt += 1
                if obs.trap_valid:
                    self.model.step_trap(obs)
                    self.trap_cnt += 1

    def check_phase(self):
        if self.retired_cnt == 0:
            raise AssertionError("[SCB FAIL] Zero instructions retired in test")


class RiscvCoverageSubscriber(uvm_subscriber):
    def build_phase(self):
        self.local_mtvec = 0

    def write(self, obs):
        if obs.kind == "RESET_PROG":
            self.local_mtvec = 0
            return
        if obs.kind != "CYCLE":
            return

        if obs.retire_valid:
            SHARED_COV["total_retired"] += 1
            instr = obs.retire_instr
            opc = instr & 0x7F
            f3 = (instr >> 12) & 0x7
            f7 = (instr >> 25) & 0x7F
            csr_a = (instr >> 20) & 0xFFF

            if opc == OPC_LUI:
                SHARED_COV["lui"] += 1
                SHARED_COV["alu"].add("PASS_B")
            elif opc == OPC_AUIPC:
                SHARED_COV["auipc"] += 1
                SHARED_COV["alu"].add("ADD")
            elif opc == OPC_JAL:
                SHARED_COV["jal"] += 1
            elif opc == OPC_JALR:
                SHARED_COV["jalr"] += 1
            elif opc == OPC_BRANCH:
                if obs.trap_valid == 0:
                    pass
                # Approximate taken vs not-taken via imm_b vs sequential next PC happens cleanly in golden model; track opcode + direction from next check?
            elif opc == OPC_LOAD:
                SHARED_COV["loads"].add(f3)
                # Recover effective address indirectly via dmem_addr? Check lane bits from signed imm isn't needed unless regs known; we cover all lanes via dedicated checks in Sequence!
            elif opc == OPC_STORE:
                SHARED_COV["stores"].add(f3)
            elif opc == OPC_OPIMM:
                alu_map = {0: "ADD", 2: "SLT", 3: "SLTU", 4: "XOR", 6: "OR", 7: "AND", 1: "SLL"}
                SHARED_COV["alu"].add(alu_map.get(f3, "SRA" if (f7 & 0x20) else "SRL"))
            elif opc == OPC_OP:
                if f3 == 0:
                    SHARED_COV["alu"].add("SUB" if (f7 & 0x20) else "ADD")
                elif f3 == 5:
                    SHARED_COV["alu"].add("SRA" if (f7 & 0x20) else "SRL")
                else:
                    op_map = {1: "SLL", 2: "SLT", 3: "SLTU", 4: "XOR", 6: "OR", 7: "AND"}
                    SHARED_COV["alu"].add(op_map[f3])
            elif opc == OPC_MISC:
                SHARED_COV["fence"] += 1
            elif opc == OPC_SYSTEM:
                if instr == INSTR_MRET:
                    SHARED_COV["mret"] += 1
                elif f3 != 0:
                    SHARED_COV["csr_ops"].add(f3)
                    SHARED_COV["csr_addrs"].add(csr_a)

        if obs.trap_valid:
            SHARED_COV["total_traps"] += 1
            is_irq = bool(obs.trap_cause & 0x80000000)
            code = obs.trap_cause & 0x1F
            if is_irq:
                SHARED_COV["irqs"].add(code)
            else:
                SHARED_COV["exceptions"].add(code)


# Extended coverage hook in scoreboard to record taken/not-taken branches & exact byte/half lanes & MMIO
_ORIG_STEP_RETIRE = RiscvGoldenModel.step_retire
_ORIG_STEP_TRAP = RiscvGoldenModel.step_trap


def _cov_step_retire(self, obs):
    instr = self.imem[self.ref_pc >> 2]
    opc = instr & 0x7F
    f3 = (instr >> 12) & 0x7
    rs1 = (instr >> 15) & 0x1F
    pre_pc = self.ref_pc
    addr_preview = None
    if opc == OPC_LOAD:
        addr_preview = u32(self.regs[rs1] + sext(instr >> 20, 12))
    elif opc == OPC_STORE:
        addr_preview = u32(self.regs[rs1] + sext(((instr >> 25) << 5) | ((instr >> 7) & 0x1F), 12))
    is_vectored_before = bool(self.mtvec & 1)

    _ORIG_STEP_RETIRE(self, obs)

    if opc == OPC_BRANCH:
        if self.ref_pc != u32(pre_pc + 4):
            SHARED_COV["branch_taken"].add(f3)
        else:
            SHARED_COV["branch_nottaken"].add(f3)
    elif opc == OPC_LOAD and addr_preview is not None:
        if addr_preview in (MMIO_SIG_ADDR, MMIO_EXIT_ADDR):
            SHARED_COV["mmio_reads"] += 1
        else:
            SHARED_COV["byte_lanes"].add(addr_preview & 3)
            if f3 in (MEM_HALF, MEM_HALFU):
                SHARED_COV["half_lanes"].add((addr_preview >> 1) & 1)
    elif opc == OPC_STORE and addr_preview is not None:
        if addr_preview in (MMIO_SIG_ADDR, MMIO_EXIT_ADDR):
            SHARED_COV["mmio_writes"] += 1
        else:
            SHARED_COV["byte_lanes"].add(addr_preview & 3)
            if f3 == MEM_HALF:
                SHARED_COV["half_lanes"].add((addr_preview >> 1) & 1)
    _ = is_vectored_before


def _cov_step_trap(self, obs):
    vec_mode = bool((obs.trap_cause & 0x80000000) and (self.mtvec & 1))
    _ORIG_STEP_TRAP(self, obs)
    if vec_mode:
        SHARED_COV["vectored_traps"] += 1
    else:
        SHARED_COV["direct_traps"] += 1


RiscvGoldenModel.step_retire = _cov_step_retire
RiscvGoldenModel.step_trap = _cov_step_trap


# ==================== UVM Env & Base Test ====================
class RiscvEnv(uvm_env):
    def build_phase(self):
        self.seqr = uvm_sequencer("seqr", self)
        self.driver = RiscvDriver("driver", self)
        self.monitor = RiscvMonitor("monitor", self)
        self.scoreboard = RiscvScoreboard("scoreboard", self)
        self.cov = RiscvCoverageSubscriber("cov", self)

    def connect_phase(self):
        self.driver.seq_item_port.connect(self.seqr.seq_item_export)
        self.monitor.ap.connect(self.scoreboard.fifo.analysis_export)
        self.monitor.ap.connect(self.cov.analysis_export)


class BaseRiscvTest(uvm_test):
    def build_phase(self):
        self.dut = cocotb.top
        ConfigDB().set(None, "*", "DUT", self.dut)
        ConfigDB().set(None, "*", "ACTIVE_CTX", {"imem": [], "reset_needed": False, "halt_done": Event()})
        self.env = RiscvEnv("env", self)

    async def start_clock(self):
        cocotb.start_soon(Clock(self.dut.clk, 10, unit="ns").start())


# ==================== 6 Standalone + Full-Closure @pyuvm.test Cases ====================
@pyuvm.test()
class Test1HexDefaultBoot(BaseRiscvTest):
    async def run_phase(self):
        self.raise_objection()
        await self.start_clock()
        seq = HexBootSequence("hex_boot_seq")
        await seq.start(self.env.seqr)

        dut = self.dut
        assert int(dut.halted.value) == 1
        assert int(dut.mmio_sig_valid.value) == 1
        assert int(dut.mmio_sig_data.value) == 0xCAFEBEEF, f"Expected 0xCAFEBEEF got 0x{int(dut.mmio_sig_data.value):08x}"
        assert int(dut.hazard_stall_cnt.value) >= 2
        assert int(dut.branch_flush_cnt.value) > 0
        assert int(dut.fwd_mem_cnt.value) > 0
        assert int(dut.fwd_wb_cnt.value) > 0
        assert int(dut.dbg_x10_a0.value) == 0xCAFEBEEF
        assert int(dut.dbg_x11_a1.value) == 85
        assert int(dut.dbg_x12_a2.value) == 15
        assert int(dut.u_core.u_regfile.regs[0].value) == 0
        assert int(dut.u_core.u_regfile.regs[9].value) == 42
        assert int(dut.u_core.u_regfile.regs[16].value) == 15
        SHARED_COV["seen_tests"].add("test1")
        self.drop_objection()


@pyuvm.test()
class Test2FullRv32iIsaAndMemory(BaseRiscvTest):
    async def run_phase(self):
        self.raise_objection()
        await self.start_clock()
        seq = FullRv32iIsaSequence("full_isa_seq")
        await seq.start(self.env.seqr)
        assert int(self.dut.mmio_sig_data.value) == 0xA5A55A5A
        assert int(self.dut.mmio_exit_code.value) == 1
        assert int(self.dut.dbg_x10_a0.value) == 0xA5A55A5A
        SHARED_COV["seen_tests"].add("test2")
        self.drop_objection()


@pyuvm.test()
class Test3HazardsForwardingAndBypass(BaseRiscvTest):
    async def run_phase(self):
        self.raise_objection()
        await self.start_clock()
        seq = HazardForwardingSequence("hazard_fwd_seq")
        await seq.start(self.env.seqr)
        assert int(self.dut.mmio_sig_data.value) == 0xFEED1234
        assert int(self.dut.hazard_stall_cnt.value) >= 2
        assert int(self.dut.branch_flush_cnt.value) >= 1
        assert int(self.dut.fwd_mem_cnt.value) >= 1
        assert int(self.dut.fwd_wb_cnt.value) >= 1
        assert int(self.dut.u_core.u_regfile.regs[0].value) == 0
        SHARED_COV["seen_tests"].add("test3")
        self.drop_objection()


@pyuvm.test()
class Test4ZicsrAndSyncExceptionsIsr(BaseRiscvTest):
    async def run_phase(self):
        self.raise_objection()
        await self.start_clock()
        seq = ZicsrAndExceptionsSequence("zicsr_exc_seq")
        await seq.start(self.env.seqr)
        assert int(self.dut.mmio_sig_data.value) == 0x600D7EAD
        assert int(self.dut.trap_cnt.value) >= 23
        assert int(self.dut.mret_cnt.value) >= 23
        for cause in (
            CAUSE_MISALIGNED_FETCH,
            CAUSE_ILLEGAL_INSTR,
            CAUSE_BREAKPOINT,
            CAUSE_MISALIGNED_LOAD,
            CAUSE_MISALIGNED_STORE,
            CAUSE_ECALL_M,
        ):
            assert cause in SHARED_COV["exceptions"], f"Missing sync exception cause {cause}"
        SHARED_COV["seen_tests"].add("test4")
        self.drop_objection()


@pyuvm.test()
class Test5VectoredInterruptsAndPriority(BaseRiscvTest):
    async def run_phase(self):
        self.raise_objection()
        await self.start_clock()
        seq = VectoredInterruptsSequence("vec_irq_seq")
        await seq.start(self.env.seqr)
        assert int(self.dut.mmio_sig_data.value) == 0x1234ABCD
        for irq_cause in (IRQ_CAUSE_MSI, IRQ_CAUSE_MTI, IRQ_CAUSE_MEI):
            assert irq_cause in SHARED_COV["irqs"], f"Missing IRQ cause {irq_cause}"
        assert SHARED_COV["vectored_traps"] > 0
        assert SHARED_COV["mret"] > 0
        SHARED_COV["seen_tests"].add("test5")
        self.drop_objection()


@pyuvm.test()
class Test6SeededRandomAndCoverageClosure(BaseRiscvTest):
    async def run_phase(self):
        self.raise_objection()
        await self.start_clock()
        for seed in (0x5177061, 0x9E3779B9):
            seq = SeededRandomStressSequence(f"rand_{seed:x}", seed=seed, num_ops=160)
            await seq.start(self.env.seqr)
        SHARED_COV["seen_tests"].add("test6")

        if {"test2", "test3", "test4", "test5"}.issubset(SHARED_COV["seen_tests"]):
            req_alu = {"ADD", "SUB", "SLL", "SLT", "SLTU", "XOR", "SRL", "SRA", "OR", "AND", "PASS_B"}
            assert req_alu.issubset(SHARED_COV["alu"]), f"Missing ALU ops: {req_alu - SHARED_COV['alu']}"
            assert SHARED_COV["lui"] > 0 and SHARED_COV["auipc"] > 0
            assert SHARED_COV["jal"] > 0 and SHARED_COV["jalr"] > 0
            req_br = {0, 1, 4, 5, 6, 7}
            assert req_br.issubset(SHARED_COV["branch_taken"]), "Missing taken branch op"
            assert req_br.issubset(SHARED_COV["branch_nottaken"]), "Missing not-taken branch op"
            assert {MEM_BYTE, MEM_HALF, MEM_WORD, MEM_BYTEU, MEM_HALFU}.issubset(SHARED_COV["loads"])
            assert {MEM_BYTE, MEM_HALF, MEM_WORD}.issubset(SHARED_COV["stores"])
            assert {0, 1, 2, 3}.issubset(SHARED_COV["byte_lanes"])
            assert {0, 1}.issubset(SHARED_COV["half_lanes"])
            assert {CSR_RW, CSR_RS, CSR_RC, CSR_RWI, CSR_RSI, CSR_RCI}.issubset(SHARED_COV["csr_ops"])
            assert {
                CAUSE_MISALIGNED_FETCH,
                CAUSE_ILLEGAL_INSTR,
                CAUSE_BREAKPOINT,
                CAUSE_MISALIGNED_LOAD,
                CAUSE_MISALIGNED_STORE,
                CAUSE_ECALL_M,
            }.issubset(SHARED_COV["exceptions"])
            assert {IRQ_CAUSE_MSI, IRQ_CAUSE_MTI, IRQ_CAUSE_MEI}.issubset(SHARED_COV["irqs"])
            assert SHARED_COV["direct_traps"] > 0 and SHARED_COV["vectored_traps"] > 0
            assert SHARED_COV["fence"] > 0 and SHARED_COV["mmio_reads"] > 0 and SHARED_COV["mmio_writes"] > 0
            self.logger.info(
                f"[PYUVM COVERAGE 100%] retired={SHARED_COV['total_retired']} traps={SHARED_COV['total_traps']} "
                f"mrets={SHARED_COV['mret']} irqs={sorted(SHARED_COV['irqs'])} exc={sorted(SHARED_COV['exceptions'])}"
            )

        self.drop_objection()
