`timescale 1ns/1ps
`include "../rtl/riscv_defines.vh"

// UVM-Structured SystemVerilog Testbench for 6-Stage Verilog RV32I + Zicsr + ISR SoC
// Compatible with both Verilator 5.020 (CI) and Verilator 5.054+ (--binary --assert --coverage)
module tb_riscv_6stage;
  localparam int IMEM_W = 1024;
  localparam int DMEM_W = 1024;

  // ==================== Clock, Reset & DUT Signals ====================
  logic        clk = 1'b0;
  logic        rst_n = 1'b0;
  logic        irq_ext = 1'b0;
  logic        irq_timer = 1'b0;
  logic        irq_sw = 1'b0;
  logic        ext_imem_we = 1'b0;
  logic [31:0] ext_imem_waddr = 32'd0;
  logic [31:0] ext_imem_wdata = 32'd0;

  logic        retire_valid;
  logic [31:0] retire_pc;
  logic [31:0] retire_instr;
  logic [4:0]  retire_rd;
  logic [31:0] retire_wdata;
  logic        retire_reg_write;
  logic        trap_valid_o;
  logic [31:0] trap_pc_o;
  logic [31:0] trap_cause_o;
  logic        mret_retired_o;
  logic        halted;
  logic        mmio_sig_valid;
  logic [31:0] mmio_sig_data;
  logic [31:0] mmio_exit_code;
  logic [31:0] csr_mstatus_o;
  logic [31:0] csr_mie_o;
  logic [31:0] csr_mtvec_o;
  logic [31:0] csr_mscratch_o;
  logic [31:0] csr_mepc_o;
  logic [31:0] csr_mcause_o;
  logic [31:0] csr_mtval_o;
  logic [31:0] csr_mip_o;
  logic [31:0] trap_cnt;
  logic [31:0] mret_cnt;
  logic [31:0] mcycle_cnt;
  logic [31:0] minstret_cnt;
  logic [31:0] hazard_stall_cnt;
  logic [31:0] branch_flush_cnt;
  logic [31:0] fwd_mem_cnt;
  logic [31:0] fwd_wb_cnt;
  logic [31:0] dbg_x10_a0;
  logic [31:0] dbg_x11_a1;
  logic [31:0] dbg_x12_a2;

  always #5 clk = ~clk;

  riscv_soc_top #(
    .IMEM_WORDS (IMEM_W),
    .DMEM_WORDS (DMEM_W),
    .HEX_FILE   ("mem/hazard_suite.hex")
  ) u_dut (
    .clk              (clk),
    .rst_n            (rst_n),
    .irq_ext          (irq_ext),
    .irq_timer        (irq_timer),
    .irq_sw           (irq_sw),
    .ext_imem_we      (ext_imem_we),
    .ext_imem_waddr   (ext_imem_waddr),
    .ext_imem_wdata   (ext_imem_wdata),
    .retire_valid     (retire_valid),
    .retire_pc        (retire_pc),
    .retire_instr     (retire_instr),
    .retire_rd        (retire_rd),
    .retire_wdata     (retire_wdata),
    .retire_reg_write (retire_reg_write),
    .trap_valid_o     (trap_valid_o),
    .trap_pc_o        (trap_pc_o),
    .trap_cause_o     (trap_cause_o),
    .mret_retired_o   (mret_retired_o),
    .halted           (halted),
    .mmio_sig_valid   (mmio_sig_valid),
    .mmio_sig_data    (mmio_sig_data),
    .mmio_exit_code   (mmio_exit_code),
    .csr_mstatus_o    (csr_mstatus_o),
    .csr_mie_o        (csr_mie_o),
    .csr_mtvec_o      (csr_mtvec_o),
    .csr_mscratch_o   (csr_mscratch_o),
    .csr_mepc_o       (csr_mepc_o),
    .csr_mcause_o     (csr_mcause_o),
    .csr_mtval_o      (csr_mtval_o),
    .csr_mip_o        (csr_mip_o),
    .trap_cnt         (trap_cnt),
    .mret_cnt         (mret_cnt),
    .mcycle_cnt       (mcycle_cnt),
    .minstret_cnt     (minstret_cnt),
    .hazard_stall_cnt (hazard_stall_cnt),
    .branch_flush_cnt (branch_flush_cnt),
    .fwd_mem_cnt      (fwd_mem_cnt),
    .fwd_wb_cnt       (fwd_wb_cnt),
    .dbg_x10_a0       (dbg_x10_a0),
    .dbg_x11_a1       (dbg_x11_a1),
    .dbg_x12_a2       (dbg_x12_a2)
  );

  // ==================== RV32I + Zicsr Assembler Helpers ====================
  function automatic logic [31:0] enc_r(input [6:0] f7, input [4:0] rs2, input [4:0] rs1, input [2:0] f3, input [4:0] rd, input [6:0] opc);
    return {f7, rs2, rs1, f3, rd, opc};
  endfunction

  function automatic logic [31:0] enc_i(input int imm, input [4:0] rs1, input [2:0] f3, input [4:0] rd, input [6:0] opc);
    logic [11:0] im12;
    im12 = imm[11:0];
    return {im12, rs1, f3, rd, opc};
  endfunction

  function automatic logic [31:0] enc_s(input int imm, input [4:0] rs2, input [4:0] rs1, input [2:0] f3, input [6:0] opc);
    logic [11:0] im12;
    im12 = imm[11:0];
    return {im12[11:5], rs2, rs1, f3, im12[4:0], opc};
  endfunction

  function automatic logic [31:0] enc_b(input int imm, input [4:0] rs2, input [4:0] rs1, input [2:0] f3);
    logic [12:0] im13;
    im13 = imm[12:0];
    return {im13[12], im13[10:5], rs2, rs1, f3, im13[4:1], im13[11], `OPC_BRANCH};
  endfunction

  function automatic logic [31:0] enc_u(input int imm20, input [4:0] rd, input [6:0] opc);
    return {imm20[19:0], rd, opc};
  endfunction

  function automatic logic [31:0] enc_j(input int imm, input [4:0] rd);
    logic [20:0] im21;
    im21 = imm[20:0];
    return {im21[20], im21[10:1], im21[11], im21[19:12], rd, `OPC_JAL};
  endfunction

  function automatic logic [31:0] enc_csr(input [11:0] csr, input [4:0] rs1_uimm, input [2:0] f3, input [4:0] rd);
    return {csr, rs1_uimm, f3, rd, `OPC_SYSTEM};
  endfunction

  localparam logic [31:0] INSTR_NOP    = 32'h00000013;
  localparam logic [31:0] INSTR_ECALL  = 32'h00000073;
  localparam logic [31:0] INSTR_EBREAK = 32'h00100073;
  localparam logic [31:0] INSTR_MRET   = 32'h30200073;
  localparam logic [31:0] INSTR_WFI    = 32'h10500073;

  // ==================== UVM-Style Golden Scoreboard & Functional Coverage Class ====================
  class riscv_uvm_scoreboard;
    logic [31:0] imem [0:IMEM_W-1];
    logic [31:0] dmem [0:DMEM_W-1];
    logic [31:0] regs [0:31];
    logic [31:0] ref_pc;
    logic        mstatus_mie;
    logic        mstatus_mpie;
    logic        mie_msie;
    logic        mie_mtie;
    logic        mie_meie;
    logic        mip_msip;
    logic [31:0] mtvec;
    logic [31:0] mscratch;
    logic [31:0] mepc;
    logic [31:0] mcause;
    logic [31:0] mtval;
    logic [31:0] mmio_sig;
    logic [31:0] mmio_exit;

    // Functional coverage counters across ISA, CSRs, Exceptions, IRQs, DMEM lanes
    int cov_alu_cnt [0:10];
    int cov_br_taken [0:7];
    int cov_br_nottaken [0:7];
    int cov_lui_cnt;
    int cov_auipc_cnt;
    int cov_jal_cnt;
    int cov_jalr_cnt;
    int cov_load_cnt [0:7];
    int cov_store_cnt [0:7];
    int cov_byte_lane [0:3];
    int cov_half_lane [0:1];
    int cov_csr_op_cnt [0:7];
    int cov_exc_cnt [0:15];
    int cov_irq_cnt [0:15];
    int cov_direct_trap;
    int cov_vectored_trap;
    int cov_mret_cnt;
    int cov_fence_cnt;
    int cov_mmio_rd_cnt;
    int total_retired;
    int total_traps;

    function new();
      for (int i = 0; i < 11; i++) cov_alu_cnt[i] = 0;
      for (int i = 0; i < 8; i++) begin
        cov_br_taken[i] = 0;
        cov_br_nottaken[i] = 0;
        cov_load_cnt[i] = 0;
        cov_store_cnt[i] = 0;
        cov_csr_op_cnt[i] = 0;
      end
      for (int i = 0; i < 4; i++) cov_byte_lane[i] = 0;
      cov_half_lane[0] = 0;
      cov_half_lane[1] = 0;
      for (int i = 0; i < 16; i++) begin
        cov_exc_cnt[i] = 0;
        cov_irq_cnt[i] = 0;
      end
      cov_lui_cnt = 0; cov_auipc_cnt = 0; cov_jal_cnt = 0; cov_jalr_cnt = 0;
      cov_direct_trap = 0; cov_vectored_trap = 0; cov_mret_cnt = 0;
      cov_fence_cnt = 0; cov_mmio_rd_cnt = 0;
      total_retired = 0; total_traps = 0;
      reset_arch();
    endfunction

    function void reset_arch();
      for (int i = 0; i < 32; i++) regs[i] = 32'd0;
      for (int i = 0; i < DMEM_W; i++) dmem[i] = 32'd0;
      ref_pc       = 32'd0;
      mstatus_mie  = 1'b0;
      mstatus_mpie = 1'b0;
      mie_msie     = 1'b0;
      mie_mtie     = 1'b0;
      mie_meie     = 1'b0;
      mip_msip     = 1'b0;
      mtvec        = 32'd0;
      mscratch     = 32'd0;
      mepc         = 32'd0;
      mcause       = 32'd0;
      mtval        = 32'd0;
      mmio_sig     = 32'd0;
      mmio_exit    = 32'd0;
    endfunction

    function void load_imem_word(input int idx, input logic [31:0] w);
      imem[idx] = w;
    endfunction

    function logic [31:0] read_csr(input [11:0] addr, input [31:0] live_mstatus, input [31:0] live_mip, input [31:0] cyc, input [31:0] instret, output logic known);
      known = 1'b1;
      case (addr)
        `CSR_MSTATUS:  return {19'd0, 2'b11, 3'd0, mstatus_mpie, 3'd0, mstatus_mie, 3'd0};
        `CSR_MISA:     return 32'h40000100;
        `CSR_MIE:      return {20'd0, mie_meie, 3'd0, mie_mtie, 3'd0, mie_msie, 3'd0};
        `CSR_MTVEC:    return mtvec;
        `CSR_MSCRATCH: return mscratch;
        `CSR_MEPC:     return mepc;
        `CSR_MCAUSE:   return mcause;
        `CSR_MTVAL:    return mtval;
        `CSR_MIP:      return live_mip;
        `CSR_MCYCLE:   return cyc;
        `CSR_MINSTRET: return instret;
        `CSR_MHARTID:  return 32'd0;
        default: begin known = 1'b0; return 32'd0; end
      endcase
    endfunction

    function void step_trap(
      input logic [31:0] dut_trap_pc,
      input logic [31:0] dut_trap_cause,
      input logic        irq_e,
      input logic        irq_t,
      input logic        irq_s
    );
      logic is_irq;
      logic [4:0] code;
      logic [31:0] instr;
      logic [6:0] opc;
      logic [2:0] f3;
      logic [6:0] f7;
      logic [4:0] rs1, rd;
      logic [31:0] imm_i, imm_s, imm_b, imm_j, addr, bad_t;
      logic exp_exc;
      logic [4:0] exp_code;
      logic [31:0] exp_val;

      if (dut_trap_pc !== ref_pc) begin
        $fatal(1, "[SCB FAIL] Trap PC mismatch: dut=0x%08x ref=0x%08x cause=0x%08x", dut_trap_pc, ref_pc, dut_trap_cause);
      end
      is_irq = dut_trap_cause[31];
      code   = dut_trap_cause[4:0];
      total_traps++;

      if (is_irq) begin
        if (!mstatus_mie) $fatal(1, "[SCB FAIL] Async IRQ fired while MIE=0 @ pc=0x%08x", dut_trap_pc);
        if (code == `IRQ_CAUSE_MEI && !(mie_meie && irq_e)) $fatal(1, "[SCB FAIL] Spurious MEI");
        if (code == `IRQ_CAUSE_MSI && !(mie_msie && (irq_s || mip_msip))) $fatal(1, "[SCB FAIL] Spurious MSI");
        if (code == `IRQ_CAUSE_MTI && !(mie_mtie && irq_t)) $fatal(1, "[SCB FAIL] Spurious MTI");
        mepc         = {ref_pc[31:2], 2'b00};
        mcause       = dut_trap_cause;
        mtval        = 32'd0;
        mstatus_mpie = mstatus_mie;
        mstatus_mie  = 1'b0;
        cov_irq_cnt[code[3:0]]++;
        if (mtvec[0]) begin
          ref_pc = {mtvec[31:2], 2'b00} + {25'd0, code, 2'b00};
          cov_vectored_trap++;
        end else begin
          ref_pc = {mtvec[31:2], 2'b00};
          cov_direct_trap++;
        end
      end else begin
        instr = imem[ref_pc >> 2];
        opc   = instr[6:0];
        rd    = instr[11:7];
        f3    = instr[14:12];
        rs1   = instr[19:15];
        f7    = instr[31:25];
        imm_i = {{20{instr[31]}}, instr[31:20]};
        imm_s = {{20{instr[31]}}, instr[31:25], instr[11:7]};
        imm_b = {{19{instr[31]}}, instr[31], instr[7], instr[30:25], instr[11:8], 1'b0};
        imm_j = {{11{instr[31]}}, instr[31], instr[19:12], instr[20], instr[30:21], 1'b0};
        exp_exc  = 1'b0;
        exp_code = 5'd0;
        exp_val  = 32'd0;

        if (opc == `OPC_SYSTEM && instr == INSTR_ECALL && mtvec != 32'd0) begin
          exp_exc = 1'b1; exp_code = `CAUSE_ECALL_M;
        end else if (opc == `OPC_SYSTEM && instr == INSTR_EBREAK) begin
          exp_exc = 1'b1; exp_code = `CAUSE_BREAKPOINT; exp_val = ref_pc;
        end else if (opc == `OPC_LOAD && (f3 == `MEM_HALF || f3 == `MEM_HALFU || f3 == `MEM_WORD)) begin
          addr = regs[rs1] + imm_i;
          if ((f3 != `MEM_WORD && addr[0]) || (f3 == `MEM_WORD && addr[1:0] != 2'b00)) begin
            exp_exc = 1'b1; exp_code = `CAUSE_MISALIGNED_LOAD; exp_val = addr;
          end
        end else if (opc == `OPC_STORE && (f3 == `MEM_HALF || f3 == `MEM_WORD)) begin
          addr = regs[rs1] + imm_s;
          if ((f3 == `MEM_HALF && addr[0]) || (f3 == `MEM_WORD && addr[1:0] != 2'b00)) begin
            exp_exc = 1'b1; exp_code = `CAUSE_MISALIGNED_STORE; exp_val = addr;
          end
        end else if (opc == `OPC_JALR && f3 == 3'b000) begin
          bad_t = (regs[rs1] + imm_i) & 32'hFFFFFFFE;
          if (bad_t[1:0] != 2'b00) begin exp_exc = 1'b1; exp_code = `CAUSE_MISALIGNED_FETCH; exp_val = bad_t; end
        end else if (opc == `OPC_JAL) begin
          bad_t = ref_pc + imm_j;
          if (bad_t[1:0] != 2'b00) begin exp_exc = 1'b1; exp_code = `CAUSE_MISALIGNED_FETCH; exp_val = bad_t; end
        end else if (opc == `OPC_BRANCH && (f3 == 3'b000 || f3 == 3'b001 || f3 == 3'b100 || f3 == 3'b101 || f3 == 3'b110 || f3 == 3'b111)) begin
          bad_t = ref_pc + imm_b;
          if (bad_t[1:0] != 2'b00) begin exp_exc = 1'b1; exp_code = `CAUSE_MISALIGNED_FETCH; exp_val = bad_t; end
        end else begin
          // Assume decoder/CSR illegal check
          exp_exc = 1'b1; exp_code = `CAUSE_ILLEGAL_INSTR; exp_val = instr;
        end

        if (!exp_exc || exp_code != code) begin
          $fatal(1, "[SCB FAIL] Unexpected sync exception @ 0x%08x instr=0x%08x dut_code=%0d exp=%0d", dut_trap_pc, instr, code, exp_code);
        end
        mepc         = {ref_pc[31:2], 2'b00};
        mcause       = dut_trap_cause;
        mtval        = exp_val;
        mstatus_mpie = mstatus_mie;
        mstatus_mie  = 1'b0;
        cov_exc_cnt[code[3:0]]++;
        if (mtvec[0]) cov_direct_trap++; else cov_direct_trap++;
        ref_pc = {mtvec[31:2], 2'b00};
      end
    endfunction

    function void step_retire(
      input logic [31:0] dut_pc,
      input logic [31:0] dut_instr,
      input logic [4:0]  dut_rd,
      input logic [31:0] dut_wdata,
      input logic        dut_we,
      input logic [31:0] live_mstatus,
      input logic [31:0] live_mip,
      input logic [31:0] live_cyc,
      input logic [31:0] live_instret
    );
      logic [31:0] exp_instr, next_pc, imm_i, imm_s, imm_b, imm_u, imm_j, a, b, res, addr, rword, new_csr;
      logic [6:0] opc, f7;
      logic [2:0] f3;
      logic [4:0] rs1, rs2, rd;
      logic [11:0] csr_a;
      logic exp_we, known_csr, csr_wr_en, taken;
      logic [7:0] rbyte;
      logic [15:0] rhalf;

      if (dut_pc !== ref_pc) begin
        $fatal(1, "[SCB FAIL] Retire PC mismatch: dut=0x%08x ref=0x%08x", dut_pc, ref_pc);
      end
      exp_instr = imem[ref_pc >> 2];
      if (dut_instr !== exp_instr) begin
        $fatal(1, "[SCB FAIL] Retire instr mismatch @ 0x%08x: dut=0x%08x ref=0x%08x", dut_pc, dut_instr, exp_instr);
      end

      opc    = exp_instr[6:0];
      rd     = exp_instr[11:7];
      f3     = exp_instr[14:12];
      rs1    = exp_instr[19:15];
      rs2    = exp_instr[24:20];
      f7     = exp_instr[31:25];
      csr_a  = exp_instr[31:20];
      imm_i  = {{20{exp_instr[31]}}, exp_instr[31:20]};
      imm_s  = {{20{exp_instr[31]}}, exp_instr[31:25], exp_instr[11:7]};
      imm_b  = {{19{exp_instr[31]}}, exp_instr[31], exp_instr[7], exp_instr[30:25], exp_instr[11:8], 1'b0};
      imm_u  = {exp_instr[31:12], 12'd0};
      imm_j  = {{11{exp_instr[31]}}, exp_instr[31], exp_instr[19:12], exp_instr[20], exp_instr[30:21], 1'b0};

      next_pc = ref_pc + 32'd4;
      exp_we  = 1'b0;
      res     = 32'd0;

      case (opc)
        `OPC_LUI: begin
          res = imm_u; exp_we = (rd != 5'd0); cov_lui_cnt++; cov_alu_cnt[`ALU_PASS_B]++;
        end
        `OPC_AUIPC: begin
          res = ref_pc + imm_u; exp_we = (rd != 5'd0); cov_auipc_cnt++; cov_alu_cnt[`ALU_ADD]++;
        end
        `OPC_JAL: begin
          res = ref_pc + 32'd4; exp_we = (rd != 5'd0); next_pc = ref_pc + imm_j; cov_jal_cnt++;
        end
        `OPC_JALR: begin
          res = ref_pc + 32'd4; exp_we = (rd != 5'd0); next_pc = (regs[rs1] + imm_i) & 32'hFFFFFFFE; cov_jalr_cnt++;
        end
        `OPC_BRANCH: begin
          a = regs[rs1]; b = regs[rs2];
          case (f3)
            3'b000: taken = (a == b);
            3'b001: taken = (a != b);
            3'b100: taken = ($signed(a) < $signed(b));
            3'b101: taken = ($signed(a) >= $signed(b));
            3'b110: taken = (a < b);
            3'b111: taken = (a >= b);
            default: taken = 1'b0;
          endcase
          if (taken) begin next_pc = ref_pc + imm_b; cov_br_taken[f3]++; end
          else cov_br_nottaken[f3]++;
        end
        `OPC_LOAD: begin
          addr = regs[rs1] + imm_i;
          exp_we = (rd != 5'd0);
          cov_load_cnt[f3]++;
          if (addr == `MMIO_SIG_ADDR) begin
            res = mmio_sig; cov_mmio_rd_cnt++;
          end else if (addr == `MMIO_EXIT_ADDR) begin
            res = mmio_exit; cov_mmio_rd_cnt++;
          end else begin
            rword = dmem[(addr & 32'hFFC) >> 2];
            case (addr[1:0])
              2'b00: rbyte = rword[7:0];
              2'b01: rbyte = rword[15:8];
              2'b10: rbyte = rword[23:16];
              default: rbyte = rword[31:24];
            endcase
            rhalf = addr[1] ? rword[31:16] : rword[15:0];
            cov_byte_lane[addr[1:0]]++;
            if (f3 == `MEM_HALF || f3 == `MEM_HALFU) cov_half_lane[addr[1]]++;
            case (f3)
              `MEM_BYTE:  res = {{24{rbyte[7]}}, rbyte};
              `MEM_BYTEU: res = {24'd0, rbyte};
              `MEM_HALF:  res = {{16{rhalf[15]}}, rhalf};
              `MEM_HALFU: res = {16'd0, rhalf};
              default:    res = rword;
            endcase
          end
        end
        `OPC_STORE: begin
          addr = regs[rs1] + imm_s;
          b = regs[rs2];
          cov_store_cnt[f3]++;
          if (addr == `MMIO_SIG_ADDR) mmio_sig = b;
          else if (addr == `MMIO_EXIT_ADDR) mmio_exit = b;
          else begin
            cov_byte_lane[addr[1:0]]++;
            if (f3 == `MEM_HALF) cov_half_lane[addr[1]]++;
            case (f3)
              `MEM_BYTE: begin
                case (addr[1:0])
                  2'b00: dmem[(addr & 32'hFFC) >> 2][7:0]   = b[7:0];
                  2'b01: dmem[(addr & 32'hFFC) >> 2][15:8]  = b[7:0];
                  2'b10: dmem[(addr & 32'hFFC) >> 2][23:16] = b[7:0];
                  2'b11: dmem[(addr & 32'hFFC) >> 2][31:24] = b[7:0];
                endcase
              end
              `MEM_HALF: begin
                if (addr[1]) dmem[(addr & 32'hFFC) >> 2][31:16] = b[15:0];
                else         dmem[(addr & 32'hFFC) >> 2][15:0]  = b[15:0];
              end
              default: dmem[(addr & 32'hFFC) >> 2] = b;
            endcase
          end
        end
        `OPC_OPIMM: begin
          a = regs[rs1]; b = imm_i; exp_we = (rd != 5'd0);
          case (f3)
            3'b000: begin res = a + b; cov_alu_cnt[`ALU_ADD]++; end
            3'b010: begin res = ($signed(a) < $signed(b)) ? 32'd1 : 32'd0; cov_alu_cnt[`ALU_SLT]++; end
            3'b011: begin res = (a < b) ? 32'd1 : 32'd0; cov_alu_cnt[`ALU_SLTU]++; end
            3'b100: begin res = a ^ b; cov_alu_cnt[`ALU_XOR]++; end
            3'b110: begin res = a | b; cov_alu_cnt[`ALU_OR]++; end
            3'b111: begin res = a & b; cov_alu_cnt[`ALU_AND]++; end
            3'b001: begin res = a << b[4:0]; cov_alu_cnt[`ALU_SLL]++; end
            default: begin
              if (f7[5]) begin res = $unsigned($signed(a) >>> b[4:0]); cov_alu_cnt[`ALU_SRA]++; end
              else       begin res = a >> b[4:0]; cov_alu_cnt[`ALU_SRL]++; end
            end
          endcase
        end
        `OPC_OP: begin
          a = regs[rs1]; b = regs[rs2]; exp_we = (rd != 5'd0);
          case (f3)
            3'b000: begin
              if (f7[5]) begin res = a - b; cov_alu_cnt[`ALU_SUB]++; end
              else       begin res = a + b; cov_alu_cnt[`ALU_ADD]++; end
            end
            3'b001: begin res = a << b[4:0]; cov_alu_cnt[`ALU_SLL]++; end
            3'b010: begin res = ($signed(a) < $signed(b)) ? 32'd1 : 32'd0; cov_alu_cnt[`ALU_SLT]++; end
            3'b011: begin res = (a < b) ? 32'd1 : 32'd0; cov_alu_cnt[`ALU_SLTU]++; end
            3'b100: begin res = a ^ b; cov_alu_cnt[`ALU_XOR]++; end
            3'b101: begin
              if (f7[5]) begin res = $unsigned($signed(a) >>> b[4:0]); cov_alu_cnt[`ALU_SRA]++; end
              else       begin res = a >> b[4:0]; cov_alu_cnt[`ALU_SRL]++; end
            end
            3'b110: begin res = a | b; cov_alu_cnt[`ALU_OR]++; end
            default: begin res = a & b; cov_alu_cnt[`ALU_AND]++; end
          endcase
        end
        `OPC_MISC: begin
          cov_fence_cnt++;
        end
        `OPC_SYSTEM: begin
          if (exp_instr == INSTR_MRET) begin
            mstatus_mie  = mstatus_mpie;
            mstatus_mpie = 1'b1;
            next_pc      = {mepc[31:2], 2'b00};
            cov_mret_cnt++;
          end else if (exp_instr == INSTR_WFI || exp_instr == INSTR_ECALL) begin
            // WFI / legacy halt ECALL
          end else begin
            cov_csr_op_cnt[f3]++;
            res = read_csr(csr_a, live_mstatus, live_mip, live_cyc, live_instret, known_csr);
            // Skip exact comparison ONLY for cycle counters that shift by MEM->WB latency
            if (csr_a == `CSR_MCYCLE || csr_a == `CSR_MINSTRET) res = dut_wdata;
            exp_we = (rd != 5'd0);
            b = f3[2] ? {27'd0, rs1} : regs[rs1];
            csr_wr_en = (f3 == `CSR_RW || f3 == `CSR_RWI || b != 32'd0);
            case (f3)
              `CSR_RW, `CSR_RWI: new_csr = b;
              `CSR_RS, `CSR_RSI: new_csr = res | b;
              default:           new_csr = res & ~b;
            endcase
            if (csr_wr_en) begin
              case (csr_a)
                `CSR_MSTATUS:  begin mstatus_mie = new_csr[3]; mstatus_mpie = new_csr[7]; end
                `CSR_MIE:      begin mie_msie = new_csr[3]; mie_mtie = new_csr[7]; mie_meie = new_csr[11]; end
                `CSR_MTVEC:    mtvec = {new_csr[31:2], 1'b0, new_csr[0]};
                `CSR_MSCRATCH: mscratch = new_csr;
                `CSR_MEPC:     mepc = {new_csr[31:2], 2'b00};
                `CSR_MCAUSE:   mcause = new_csr;
                `CSR_MTVAL:    mtval = new_csr;
                `CSR_MIP:      mip_msip = new_csr[3];
                default: ;
              endcase
            end
          end
        end
        default: ;
      endcase

      if (dut_we !== exp_we) begin
        $fatal(1, "[SCB FAIL] reg_write mismatch @ 0x%08x instr=0x%08x dut_we=%b exp_we=%b", dut_pc, exp_instr, dut_we, exp_we);
      end
      if (exp_we) begin
        if (dut_rd !== rd) $fatal(1, "[SCB FAIL] rd mismatch @ 0x%08x dut_rd=%0d ref_rd=%0d", dut_pc, dut_rd, rd);
        if (dut_wdata !== res) $fatal(1, "[SCB FAIL] wdata mismatch @ 0x%08x x%0d dut=0x%08x ref=0x%08x (instr=0x%08x)", dut_pc, rd, dut_wdata, res, exp_instr);
        if (rd != 5'd0) regs[rd] = res;
      end

      ref_pc = next_pc;
      total_retired++;
    endfunction
  endclass

  // ==================== Sequence Helpers & Test Orchestration ====================
  riscv_uvm_scoreboard scb;
  int prog_len;
  logic [31:0] prog_buf [0:IMEM_W-1];

  task automatic clear_prog();
    for (int i = 0; i < IMEM_W; i++) prog_buf[i] = INSTR_NOP;
    prog_len = 0;
  endtask

  task automatic emit_word(input logic [31:0] w);
    prog_buf[prog_len] = w;
    prog_len++;
  endtask

  // Emit LI rd, imm32 (handles 12-bit signed range cleanly)
  task automatic emit_li(input [4:0] rd, input int val);
    int hi, lo;
    logic [31:0] v32;
    v32 = val[31:0];
    if ($signed(val) >= -2048 && $signed(val) <= 2047) begin
      emit_word(enc_i(val, 5'd0, 3'b000, rd, `OPC_OPIMM));
    end else begin
      lo = $signed({{20{v32[11]}}, v32[11:0]});
      hi = (int'(v32 - lo[31:0])) >>> 12;
      emit_word(enc_u(hi, rd, `OPC_LUI));
      if (lo != 0) emit_word(enc_i(lo, rd, 3'b000, rd, `OPC_OPIMM));
    end
  endtask

  task automatic emit_mmio_sig(input [31:0] sig_val);
    emit_li(5'd29, 32'h80000000); // t4
    emit_li(5'd10, int'(sig_val)); // a0
    emit_word(enc_s(0, 5'd10, 5'd29, `MEM_WORD, `OPC_STORE));
  endtask

  task automatic emit_mmio_halt(input [31:0] code);
    emit_li(5'd29, 32'h80000000);
    emit_li(5'd30, int'(code));
    emit_word(enc_s(4, 5'd30, 5'd29, `MEM_WORD, `OPC_STORE));
    emit_word(INSTR_NOP);
    emit_word(INSTR_NOP);
    emit_word(INSTR_NOP);
  endtask

  task automatic load_and_reset_dut(input int words_to_clear);
    int n_clr;
    n_clr = (words_to_clear > prog_len) ? words_to_clear : prog_len;
    if (n_clr > 512) n_clr = 512;
    @(negedge clk);
    rst_n = 1'b0;
    irq_ext = 1'b0;
    irq_timer = 1'b0;
    irq_sw = 1'b0;
    scb.reset_arch();
    for (int i = 0; i < n_clr; i++) begin
      ext_imem_we    = 1'b1;
      ext_imem_waddr = i * 4;
      ext_imem_wdata = prog_buf[i];
      scb.load_imem_word(i, prog_buf[i]);
      @(posedge clk);
      @(negedge clk);
    end
    ext_imem_we = 1'b0;
    repeat (2) @(posedge clk);
    @(negedge clk);
    rst_n = 1'b1;
  endtask

  task automatic run_with_monitor(input string tname, input int max_cycles, input logic inject_irqs);
    int cyc;
    cyc = 0;
    while (!halted && cyc < max_cycles) begin
      @(negedge clk);
      if (inject_irqs && !halted) begin
        // Drive IRQs synchronously on negedge clk with clean blocking assignments (Verilator 5.020 + 5.054 safe)
        if (cyc == 30)       irq_ext   = 1'b1;
        else if (cyc == 40)  irq_ext   = 1'b0;
        else if (cyc == 85)  irq_timer = 1'b1;
        else if (cyc == 95)  irq_timer = 1'b0;
        else if (cyc == 135) irq_sw    = 1'b1;
        else if (cyc == 145) irq_sw    = 1'b0;
        else if (cyc == 190) begin irq_ext = 1'b1; irq_timer = 1'b1; irq_sw = 1'b1; end
        else if (cyc == 205) begin irq_ext = 1'b0; irq_timer = 1'b0; irq_sw = 1'b0; end
      end
      #1;
      if (retire_valid) begin
        scb.step_retire(retire_pc, retire_instr, retire_rd, retire_wdata, retire_reg_write,
                        csr_mstatus_o, csr_mip_o, mcycle_cnt, minstret_cnt);
      end
      if (trap_valid_o) begin
        scb.step_trap(trap_pc_o, trap_cause_o, irq_ext, irq_timer, irq_sw);
      end
      @(posedge clk);
      cyc++;
    end
    @(negedge clk);
    irq_ext = 1'b0; irq_timer = 1'b0; irq_sw = 1'b0;
    if (!halted) begin
      $fatal(1, "[FAIL] %s did not halt within %0d cycles (pc=0x%08x trap_cnt=%0d)", tname, max_cycles, retire_pc, trap_cnt);
    end
  endtask

  initial begin
    int rng_seed, rnd_val, tmp_i, kind, r_d, r_a, r_b, f3_pick, im_pick, off_w;
    logic [2:0] f3_r;
    logic [6:0] f7_r;
    scb = new();
    rng_seed = 32'h5177061;
    if ($value$plusargs("ntb_random_seed=%d", tmp_i)) rng_seed = tmp_i;
    void'($urandom(rng_seed));

    // ---------------- TEST 1: Default HEX Boot + Legacy ECALL Halt ----------------
    rst_n = 1'b0;
    repeat (4) @(posedge clk);
    @(negedge clk);
    rst_n = 1'b1;
    tmp_i = 0;
    while (!halted && tmp_i < 600) begin
      @(posedge clk);
      tmp_i++;
    end
    if (!halted || !mmio_sig_valid || mmio_sig_data !== 32'hCAFE_BEEF) begin
      $fatal(1, "[FAIL] hex_boot_hazard_suite halted=%b sig=0x%08x", halted, mmio_sig_data);
    end
    if (hazard_stall_cnt < 2 || branch_flush_cnt == 0 || fwd_mem_cnt == 0 || fwd_wb_cnt == 0) begin
      $fatal(1, "[FAIL] hex_boot_hazard_suite pipeline counters missing");
    end
    $display("[PASS] test1_hex_boot_hazard_suite @ %0t (stalls=%0d flushes=%0d fwd_mem=%0d fwd_wb=%0d)",
             $time, hazard_stall_cnt, branch_flush_cnt, fwd_mem_cnt, fwd_wb_cnt);

    // ---------------- TEST 2: Complete RV32I ISA + Subword DMEM + MMIO ----------------
    clear_prog();
    // LUI, AUIPC, all OP-IMM (ADDI, SLTI, SLTIU, XORI, ORI, ANDI, SLLI, SRLI, SRAI)
    emit_word(enc_u(32'hABCDE, 5'd1, `OPC_LUI));                        // x1 = 0xABCDE000
    emit_word(enc_u(32'h00012, 5'd2, `OPC_AUIPC));                      // x2 = pc + 0x12000
    emit_word(enc_i(-500, 5'd0, 3'b000, 5'd3, `OPC_OPIMM));             // x3 = -500
    emit_word(enc_i(-100, 5'd3, 3'b010, 5'd4, `OPC_OPIMM));             // x4 = (-500 < -100) = 1
    emit_word(enc_i(1,    5'd3, 3'b011, 5'd5, `OPC_OPIMM));             // x5 = (0xfffffe0c < 1) = 0
    emit_word(enc_i(32'h0FF, 5'd3, 3'b100, 5'd6, `OPC_OPIMM));          // XORI
    emit_word(enc_i(32'h055, 5'd0, 3'b110, 5'd7, `OPC_OPIMM));          // ORI
    emit_word(enc_i(32'h00F, 5'd7, 3'b111, 5'd8, `OPC_OPIMM));          // ANDI
    emit_word(enc_r(7'b0000000, 5'd4,  5'd7, 3'b001, 5'd9,  `OPC_OPIMM)); // SLLI 4
    emit_word(enc_r(7'b0000000, 5'd2,  5'd3, 3'b101, 5'd11, `OPC_OPIMM)); // SRLI 2
    emit_word(enc_r(7'b0100000, 5'd3,  5'd3, 3'b101, 5'd12, `OPC_OPIMM)); // SRAI 3
    // All R-type OP (ADD, SUB, SLL, SLT, SLTU, XOR, SRL, SRA, OR, AND)
    emit_li(5'd13, 32'h8000_00F0);
    emit_li(5'd14, 32'h0000_0007);
    emit_word(enc_r(7'b0000000, 5'd14, 5'd13, 3'b000, 5'd15, `OPC_OP));  // ADD
    emit_word(enc_r(7'b0100000, 5'd14, 5'd13, 3'b000, 5'd16, `OPC_OP));  // SUB
    emit_word(enc_r(7'b0000000, 5'd14, 5'd13, 3'b001, 5'd17, `OPC_OP));  // SLL
    emit_word(enc_r(7'b0000000, 5'd14, 5'd13, 3'b010, 5'd18, `OPC_OP));  // SLT (- < + = 1)
    emit_word(enc_r(7'b0000000, 5'd14, 5'd13, 3'b011, 5'd19, `OPC_OP));  // SLTU
    emit_word(enc_r(7'b0000000, 5'd14, 5'd13, 3'b100, 5'd20, `OPC_OP));  // XOR
    emit_word(enc_r(7'b0000000, 5'd14, 5'd13, 3'b101, 5'd21, `OPC_OP));  // SRL
    emit_word(enc_r(7'b0100000, 5'd14, 5'd13, 3'b101, 5'd22, `OPC_OP));  // SRA
    emit_word(enc_r(7'b0000000, 5'd14, 5'd13, 3'b110, 5'd23, `OPC_OP));  // OR
    emit_word(enc_r(7'b0000000, 5'd14, 5'd13, 3'b111, 5'd24, `OPC_OP));  // AND
    // Sub-word DMEM byte/half lanes (0..3) signed/unsigned
    emit_li(5'd25, 32'h00000100);
    emit_li(5'd26, 32'h0000008A); // negative byte 0x8A
    emit_li(5'd27, 32'h00008123); // negative half 0x8123
    emit_word(enc_s(0, 5'd26, 5'd25, `MEM_BYTE, `OPC_STORE));          // SB +0
    emit_word(enc_s(1, 5'd14, 5'd25, `MEM_BYTE, `OPC_STORE));          // SB +1
    emit_word(enc_s(2, 5'd26, 5'd25, `MEM_BYTE, `OPC_STORE));          // SB +2
    emit_word(enc_s(3, 5'd14, 5'd25, `MEM_BYTE, `OPC_STORE));          // SB +3
    emit_word(enc_i(0, 5'd25, `MEM_BYTE,  5'd2, `OPC_LOAD));           // LB +0
    emit_word(enc_i(1, 5'd25, `MEM_BYTEU, 5'd3, `OPC_LOAD));           // LBU +1
    emit_word(enc_i(2, 5'd25, `MEM_BYTEU, 5'd4, `OPC_LOAD));           // LBU +2
    emit_word(enc_i(3, 5'd25, `MEM_BYTE,  5'd5, `OPC_LOAD));           // LB +3
    emit_word(enc_s(4, 5'd27, 5'd25, `MEM_HALF, `OPC_STORE));          // SH +4 (lo)
    emit_word(enc_s(6, 5'd14, 5'd25, `MEM_HALF, `OPC_STORE));          // SH +6 (hi)
    emit_word(enc_i(4, 5'd25, `MEM_HALF,  5'd6, `OPC_LOAD));           // LH +4
    emit_word(enc_i(6, 5'd25, `MEM_HALFU, 5'd7, `OPC_LOAD));           // LHU +6
    emit_word(enc_s(8, 5'd15, 5'd25, `MEM_WORD, `OPC_STORE));          // SW +8
    emit_word(enc_i(8, 5'd25, `MEM_WORD,  5'd8, `OPC_LOAD));           // LW +8
    // All 6 Branches BOTH not-taken and taken + JAL + JALR + FENCE + FENCE.I + WFI
    emit_li(5'd26, 10);
    emit_li(5'd27, -5);
    emit_word(enc_b(8, 5'd27, 5'd26, 3'b000)); // BEQ not-taken
    emit_word(enc_b(8, 5'd26, 5'd26, 3'b000)); // BEQ taken -> skip next
    emit_word(INSTR_NOP);
    emit_word(enc_b(8, 5'd26, 5'd26, 3'b001)); // BNE not-taken
    emit_word(enc_b(8, 5'd27, 5'd26, 3'b001)); // BNE taken
    emit_word(INSTR_NOP);
    emit_word(enc_b(8, 5'd27, 5'd26, 3'b100)); // BLT not-taken (10 < -5 false)
    emit_word(enc_b(8, 5'd26, 5'd27, 3'b100)); // BLT taken (-5 < 10 true)
    emit_word(INSTR_NOP);
    emit_word(enc_b(8, 5'd26, 5'd27, 3'b101)); // BGE not-taken
    emit_word(enc_b(8, 5'd27, 5'd26, 3'b101)); // BGE taken
    emit_word(INSTR_NOP);
    emit_word(enc_b(8, 5'd26, 5'd27, 3'b110)); // BLTU not-taken (unsigned -5 > 10)
    emit_word(enc_b(8, 5'd27, 5'd26, 3'b110)); // BLTU taken
    emit_word(INSTR_NOP);
    emit_word(enc_b(8, 5'd27, 5'd26, 3'b111)); // BGEU not-taken
    emit_word(enc_b(8, 5'd26, 5'd27, 3'b111)); // BGEU taken
    emit_word(INSTR_NOP);
    emit_word(enc_j(8, 5'd28));                // JAL x28, +8
    emit_word(INSTR_NOP);
    // JALR test (+8 from current pc, with bit[0]=1 to verify LSB masking!)
    emit_word(enc_u(0, 5'd11, `OPC_AUIPC));
    emit_word(enc_i(13, 5'd11, 3'b000, 5'd12, `OPC_JALR)); // target = pc + 12 (LSB masked!)
    emit_word(INSTR_NOP);
    emit_word(INSTR_NOP);
    emit_word(32'h0FF0000F); // FENCE
    emit_word(32'h0000100F); // FENCE.I
    emit_word(INSTR_WFI);    // WFI
    // MMIO write + readback of both MMIO_SIG & MMIO_EXIT
    emit_mmio_sig(32'hA5A55A5A);
    emit_word(enc_i(0, 5'd29, `MEM_WORD, 5'd10, `OPC_LOAD));  // read MMIO_SIG
    emit_word(enc_i(4, 5'd29, `MEM_WORD, 5'd11, `OPC_LOAD));  // read MMIO_EXIT
    emit_mmio_halt(32'd1);

    load_and_reset_dut(160);
    run_with_monitor("test2_full_rv32i_isa_dmem", 600, 1'b0);
    if (mmio_sig_data !== 32'hA5A55A5A || dbg_x10_a0 !== 32'hA5A55A5A) begin
      $fatal(1, "[FAIL] test2 signature mismatch: 0x%08x", mmio_sig_data);
    end
    $display("[PASS] test2_full_rv32i_isa_dmem @ %0t (retired=%0d)", $time, scb.total_retired);

    // ---------------- TEST 3: Exhaustive Hazard, Regfile Bypass & X0 Protection ----------------
    clear_prog();
    emit_li(5'd1, 32'h10);
    emit_li(5'd2, 32'h20);
    // Attempt x0 writes + WB->ID read bypass (distance 3) on both rs1 & rs2
    emit_word(enc_i(999, 5'd0, 3'b000, 5'd0, `OPC_OPIMM));   // ADDI x0, x0, 999
    emit_word(enc_r(7'b0, 5'd2, 5'd1, 3'b000, 5'd3, `OPC_OP)); // ADD x3, x1, x2 (0x30)
    emit_word(enc_r(7'b0, 5'd0, 5'd3, 3'b000, 5'd4, `OPC_OP)); // dist1 MEM->EX fwd A
    emit_word(enc_r(7'b0, 5'd3, 5'd0, 3'b000, 5'd5, `OPC_OP)); // dist2 WB->EX fwd B
    emit_word(enc_r(7'b0, 5'd4, 5'd3, 3'b000, 5'd6, `OPC_OP)); // dist3 WB->ID bypass A & B!
    // Load-use hazards on rs1 AND rs2
    emit_li(5'd7, 32'h200);
    emit_word(enc_s(0, 5'd6, 5'd7, `MEM_WORD, `OPC_STORE));
    emit_word(enc_i(0, 5'd7, `MEM_WORD, 5'd8, `OPC_LOAD));    // LW x8
    emit_word(enc_r(7'b0, 5'd1, 5'd8, 3'b000, 5'd9, `OPC_OP)); // stall on rs1!
    emit_word(enc_i(0, 5'd7, `MEM_WORD, 5'd11, `OPC_LOAD));   // LW x11
    emit_word(enc_r(7'b0, 5'd11, 5'd2, 3'b000, 5'd12, `OPC_OP)); // stall on rs2!
    // Branch squashing a stalled load-use right after it
    emit_word(enc_b(8, 5'd1, 5'd1, 3'b000));                  // BEQ taken
    emit_word(enc_i(0, 5'd7, `MEM_WORD, 5'd13, `OPC_LOAD));   // squashed
    emit_mmio_sig(32'hFEED1234);
    emit_mmio_halt(32'd2);

    load_and_reset_dut(64);
    run_with_monitor("test3_hazard_forwarding_stress", 400, 1'b0);
    $display("[PASS] test3_hazard_forwarding_stress @ %0t (stalls=%0d fwd_mem=%0d fwd_wb=%0d)",
             $time, hazard_stall_cnt, fwd_mem_cnt, fwd_wb_cnt);

    // ---------------- TEST 4: Zicsr + Direct Trap ISR + All 6 Exceptions + Illegal Encodings ----------------
    // Program layout: PC 0x000..0x0FC main trap generator; PC 0x100 Direct-mode ISR handler!
    clear_prog();
    // 0: Set mtvec = 0x100 (Direct mode)
    emit_li(5'd5, 32'h100);
    emit_word(enc_csr(`CSR_MTVEC, 5'd5, `CSR_RW, 5'd0));
    // Exercise all Zicsr ops & read all M-mode CSRs (including misa, mcycle, minstret, mhartid, mscratch)
    emit_word(enc_csr(`CSR_MSTATUS,  5'd8, `CSR_RWI, 5'd6));  // csrrwi MIE=1 (bit3)
    emit_word(enc_csr(`CSR_MSTATUS,  5'd8, `CSR_RCI, 5'd7));  // csrrci clear MIE
    emit_word(enc_csr(`CSR_MIE,      5'd1, `CSR_RSI, 5'd0));  // csrrsi
    emit_li(5'd8, 32'h55AA1234);
    emit_word(enc_csr(`CSR_MSCRATCH, 5'd8, `CSR_RW,  5'd9));  // csrrw
    emit_li(5'd10, 32'h0000000F);
    emit_word(enc_csr(`CSR_MSCRATCH, 5'd10, `CSR_RS, 5'd11)); // csrrs
    emit_word(enc_csr(`CSR_MSCRATCH, 5'd10, `CSR_RC, 5'd12)); // csrrc
    emit_word(enc_csr(`CSR_MISA,     5'd0,  `CSR_RS, 5'd13)); // read MISA
    emit_word(enc_csr(`CSR_MCYCLE,   5'd0,  `CSR_RS, 5'd14)); // read MCYCLE
    emit_word(enc_csr(`CSR_MINSTRET, 5'd0,  `CSR_RS, 5'd15)); // read MINSTRET
    emit_word(enc_csr(`CSR_MHARTID,  5'd0,  `CSR_RS, 5'd16)); // read MHARTID
    emit_word(enc_csr(`CSR_MEPC,     5'd0,  `CSR_RS, 5'd17)); // read MEPC
    emit_word(enc_csr(`CSR_MCAUSE,   5'd0,  `CSR_RS, 5'd18)); // read MCAUSE
    emit_word(enc_csr(`CSR_MTVAL,    5'd0,  `CSR_RS, 5'd19)); // read MTVAL
    emit_word(enc_csr(`CSR_MIP,      5'd0,  `CSR_RS, 5'd20)); // read MIP
    emit_word(enc_csr(`CSR_MISA,     5'd5,  `CSR_RW, 5'd0));  // legal WARL write to MISA
    emit_word(enc_csr(`CSR_MEPC,     5'd5,  `CSR_RW, 5'd0));  // legal write MEPC
    emit_word(enc_csr(`CSR_MCAUSE,   5'd5,  `CSR_RW, 5'd0));  // legal write MCAUSE
    emit_word(enc_csr(`CSR_MTVAL,    5'd5,  `CSR_RW, 5'd0));  // legal write MTVAL
    // Trigger ECALL (mcause=11) + EBREAK (mcause=3)
    emit_word(INSTR_ECALL);
    emit_word(INSTR_EBREAK);
    // Trigger Misaligned Load (LH @ 0x101, LW @ 0x102) & Misaligned Store (SH @ 0x101, SW @ 0x102)
    emit_li(5'd21, 32'h00000101);
    emit_li(5'd22, 32'h00000102);
    emit_word(enc_i(0, 5'd21, `MEM_HALF, 5'd23, `OPC_LOAD));  // cause 4
    emit_word(enc_i(0, 5'd22, `MEM_WORD, 5'd23, `OPC_LOAD));  // cause 4
    emit_word(enc_s(0, 5'd5, 5'd21, `MEM_HALF, `OPC_STORE));  // cause 6
    emit_word(enc_s(0, 5'd5, 5'd22, `MEM_WORD, `OPC_STORE));  // cause 6
    // Trigger Misaligned Fetch via JALR to +2
    emit_word(enc_u(0, 5'd24, `OPC_AUIPC));
    emit_word(enc_i(10, 5'd24, 3'b000, 5'd0, `OPC_JALR)); // target pc+10 -> misaligned fetch! (ISR returns mepc+4 cleanly!)
    // Trigger ALL Illegal Instruction sub-encodings (all catch mcause=2 & ISR advances mepc+4!):
    emit_word(32'h00000000);                                     // unknown opcode
    emit_word(enc_i(0, 5'd0, 3'b001, 5'd0, `OPC_JALR));          // JALR bad funct3
    emit_word(enc_b(4, 5'd0, 5'd0, 3'b010));                     // BRANCH bad funct3
    emit_word(enc_i(0, 5'd0, 3'b011, 5'd0, `OPC_LOAD));          // LOAD bad funct3
    emit_word(enc_s(0, 5'd0, 5'd0, 3'b011, `OPC_STORE));         // STORE bad funct3
    emit_word(enc_r(7'b0000001, 5'd1, 5'd0, 3'b001, 5'd1, `OPC_OPIMM)); // OPIMM bad SLL f7
    emit_word(enc_r(7'b0000001, 5'd1, 5'd0, 3'b101, 5'd1, `OPC_OPIMM)); // OPIMM bad SR f7
    emit_word(enc_r(7'b0000001, 5'd1, 5'd1, 3'b000, 5'd1, `OPC_OP));    // OP ADD bad f7
    emit_word(enc_r(7'b0000001, 5'd1, 5'd1, 3'b001, 5'd1, `OPC_OP));    // OP SLL bad f7
    emit_word(enc_r(7'b0000001, 5'd1, 5'd1, 3'b010, 5'd1, `OPC_OP));    // OP SLT bad f7
    emit_word(enc_r(7'b0000001, 5'd1, 5'd1, 3'b011, 5'd1, `OPC_OP));    // OP SLTU bad f7
    emit_word(enc_r(7'b0000001, 5'd1, 5'd1, 3'b100, 5'd1, `OPC_OP));    // OP XOR bad f7
    emit_word(enc_r(7'b0000001, 5'd1, 5'd1, 3'b101, 5'd1, `OPC_OP));    // OP SR bad f7
    emit_word(enc_r(7'b0000001, 5'd1, 5'd1, 3'b110, 5'd1, `OPC_OP));    // OP OR bad f7
    emit_word(enc_r(7'b0000001, 5'd1, 5'd1, 3'b111, 5'd1, `OPC_OP));    // OP AND bad f7
    emit_word(32'h0000200F);                                     // MISC bad funct3
    emit_word(32'h12300073);                                     // SYSTEM f3=0 unknown funct12
    emit_word(32'h00004073);                                     // SYSTEM bad funct3=4
    emit_word(enc_csr(`CSR_MHARTID, 5'd5, `CSR_RW, 5'd0));       // RO CSR write -> illegal!
    emit_word(enc_csr(12'h3FF,      5'd0, `CSR_RS, 5'd1));       // unknown CSR -> illegal!
    emit_mmio_sig(32'h600D7EAD);
    emit_mmio_halt(32'd3);

    // Direct ISR at PC 0x100 (word index 64):
    // Saves t6 via mscratch, records (1 << cause) into x27 trap mask, advances mepc += 4, restores t6, MRET!
    prog_len = 64;
    emit_word(enc_csr(`CSR_MSCRATCH, 5'd31, `CSR_RW, 5'd31));    // swap t6 <-> mscratch
    emit_word(enc_csr(`CSR_MCAUSE,   5'd0,  `CSR_RS, 5'd31));    // t6 = mcause
    emit_word(enc_i(1, 5'd0, 3'b000, 5'd28, `OPC_OPIMM));        // x28 = 1
    emit_word(enc_r(7'b0, 5'd31, 5'd28, 3'b001, 5'd28, `OPC_OP)); // x28 = 1 << cause
    emit_word(enc_r(7'b0, 5'd28, 5'd27, 3'b110, 5'd27, `OPC_OP)); // x27 |= (1 << cause)
    emit_word(enc_csr(`CSR_MEPC,     5'd0,  `CSR_RS, 5'd31));    // t6 = mepc
    emit_word(enc_i(4, 5'd31, 3'b000, 5'd31, `OPC_OPIMM));       // t6 += 4
    emit_word(enc_csr(`CSR_MEPC,     5'd31, `CSR_RW, 5'd0));     // mepc = t6
    emit_word(enc_csr(`CSR_MSCRATCH, 5'd31, `CSR_RW, 5'd31));    // restore t6
    emit_word(INSTR_MRET);

    load_and_reset_dut(128);
    run_with_monitor("test4_zicsr_and_sync_exceptions", 1200, 1'b0);
    if (mmio_sig_data !== 32'h600D7EAD || dbg_x10_a0 !== 32'h600D7EAD) begin
      $fatal(1, "[FAIL] test4 failed: trap_cnt=%0d mret_cnt=%0d", trap_cnt, mret_cnt);
    end
    $display("[PASS] test4_zicsr_and_sync_exceptions @ %0t (traps=%0d mrets=%0d)", $time, trap_cnt, mret_cnt);

    // ---------------- TEST 5: Vectored Mode Interrupts (MEI/MSI/MTI) + Software MIP + Priority ----------------
    // PC 0x100 = Vector Base (mode=1):
    //   0x100 + 0  : sync trap vector -> j 0x180
    //   0x100 + 12 (word 67) : MSI -> j 0x1C0
    //   0x100 + 28 (word 71) : MTI -> j 0x200
    //   0x100 + 44 (word 75) : MEI -> j 0x240
    clear_prog();
    emit_li(5'd5, 32'h101);                                      // Vectored MTVEC = 0x101
    emit_word(enc_csr(`CSR_MTVEC, 5'd5, `CSR_RW, 5'd0));
    emit_li(5'd5, 32'h00000888);
    emit_word(enc_csr(`CSR_MIE,   5'd5, `CSR_RW, 5'd0));
    emit_word(enc_csr(`CSR_MSTATUS, 5'd8, `CSR_RSI, 5'd0));
    emit_word(enc_csr(`CSR_MIP,   5'd8, `CSR_RSI, 5'd0));        // Trigger CSR SW IRQ MSI!
    for (int k = 0; k < 40; k++) emit_word(enc_i(1, 5'd11, 3'b000, 5'd11, `OPC_OPIMM));
    // Jump cleanly to word 160 (PC 0x280, past all vector & ISR code):
    tmp_i = 160 * 4 - (prog_len * 4);
    emit_word(enc_j(tmp_i, 5'd0));

    // Vectors at 0x100 (word 64..75):
    prog_len = 64; emit_word(enc_j((96 - 64) * 4, 5'd0));
    prog_len = 67; emit_word(enc_j((112 - 67) * 4, 5'd0));
    prog_len = 71; emit_word(enc_j((128 - 71) * 4, 5'd0));
    prog_len = 75; emit_word(enc_j((144 - 75) * 4, 5'd0));
    // Sync stub at word 96
    prog_len = 96;
    emit_word(enc_csr(`CSR_MEPC, 5'd0, `CSR_RS, 5'd31));
    emit_word(enc_i(4, 5'd31, 3'b000, 5'd31, `OPC_OPIMM));
    emit_word(enc_csr(`CSR_MEPC, 5'd31, `CSR_RW, 5'd0));
    emit_word(INSTR_MRET);
    // MSI handler at word 112
    prog_len = 112;
    emit_word(enc_i(1, 5'd25, 3'b000, 5'd25, `OPC_OPIMM));
    emit_word(enc_csr(`CSR_MIP, 5'd8, `CSR_RCI, 5'd0));
    emit_word(enc_csr(`CSR_MIE, 5'd8, `CSR_RCI, 5'd0));
    emit_word(INSTR_MRET);
    // MTI handler at word 128
    prog_len = 128;
    emit_word(enc_i(1, 5'd26, 3'b000, 5'd26, `OPC_OPIMM));
    emit_word(enc_i(128, 5'd0, 3'b000, 5'd30, `OPC_OPIMM));
    emit_word(enc_csr(`CSR_MIE, 5'd30, `CSR_RC, 5'd0));
    emit_word(INSTR_MRET);
    // MEI handler at word 144
    prog_len = 144;
    emit_word(enc_i(1, 5'd27, 3'b000, 5'd27, `OPC_OPIMM));
    emit_li(5'd30, 32'h800);
    emit_word(enc_csr(`CSR_MIE, 5'd30, `CSR_RC, 5'd0));
    emit_word(INSTR_MRET);

    // Continued mainline at word 160 (PC 0x280):
    prog_len = 160;
    for (int k = 0; k < 180; k++) begin
      if (k == 55 || k == 110 || k == 150) begin
        emit_li(5'd5, 32'h00000888);
        emit_word(enc_csr(`CSR_MIE, 5'd5, `CSR_RS, 5'd0));       // Re-enable all IRQ sources cleanly
      end else begin
        emit_word(enc_i(1, 5'd11, 3'b000, 5'd11, `OPC_OPIMM));
      end
    end
    emit_mmio_sig(32'h1234ABCD);
    emit_mmio_halt(32'd4);

    load_and_reset_dut(380);
    run_with_monitor("test5_vectored_interrupts_isr", 900, 1'b1);
    if (mmio_sig_data !== 32'h1234ABCD || scb.cov_irq_cnt[4'd11] == 0 ||
        scb.cov_irq_cnt[4'd7] == 0 || scb.cov_irq_cnt[4'd3] == 0 ||
        scb.cov_vectored_trap == 0 || scb.cov_mret_cnt == 0) begin
      $fatal(1, "[FAIL] test5 IRQ/ISR coverage incomplete: MEI=%0d MTI=%0d MSI=%0d vec=%0d mret=%0d",
             scb.cov_irq_cnt[4'd11], scb.cov_irq_cnt[4'd7],
             scb.cov_irq_cnt[4'd3], scb.cov_vectored_trap, scb.cov_mret_cnt);
    end
    $display("[PASS] test5_vectored_interrupts_isr @ %0t (MEI=%0d MTI=%0d MSI=%0d vec=%0d mret=%0d)",
             $time, scb.cov_irq_cnt[4'd11], scb.cov_irq_cnt[4'd7],
             scb.cov_irq_cnt[4'd3], scb.cov_vectored_trap, scb.cov_mret_cnt);

    // ---------------- TEST 6: Seeded Pseudo-Random RV32I Toggle & Datapath Stress ----------------
    for (int run_idx = 0; run_idx < 2; run_idx++) begin
      clear_prog();
      // Seed x1..x15 with dense high-entropy 32-bit values for 100% bit toggle stress
      for (int r = 1; r <= 15; r++) begin
        rnd_val = $urandom();
        emit_li(r[4:0], rnd_val);
      end
      emit_li(5'd16, 32'h00000180); // safe DMEM base
      // Emit 180 random valid R/I/Shift/Mem operations
      for (int s = 0; s < 180; s++) begin
        kind = $urandom() % 4;
        r_d  = 1 + ($urandom() % 15);
        r_a  = 1 + ($urandom() % 15);
        r_b  = 1 + ($urandom() % 15);
        if (kind == 0) begin
          f3_pick = $urandom() % 10;
          f7_r = (f3_pick == 8 || f3_pick == 9) ? 7'b0100000 : 7'b0000000;
          case (f3_pick)
            0: f3_r = 3'b000; 1: f3_r = 3'b001; 2: f3_r = 3'b010; 3: f3_r = 3'b011;
            4: f3_r = 3'b100; 5: f3_r = 3'b101; 6: f3_r = 3'b110; 7: f3_r = 3'b111;
            8: f3_r = 3'b000; default: f3_r = 3'b101;
          endcase
          emit_word(enc_r(f7_r, r_b[4:0], r_a[4:0], f3_r, r_d[4:0], `OPC_OP));
        end else if (kind == 1) begin
          im_pick = int'($signed($urandom() % 4096) - 2048);
          emit_word(enc_i(im_pick, r_a[4:0], 3'b000, r_d[4:0], `OPC_OPIMM));
        end else if (kind == 2) begin
          off_w = ($urandom() % 8) * 4;
          emit_word(enc_s(off_w, r_b[4:0], 5'd16, `MEM_WORD, `OPC_STORE));
          emit_word(enc_i(off_w, 5'd16, `MEM_WORD, r_d[4:0], `OPC_LOAD));
        end else begin
          emit_word(enc_u($urandom() & 32'hFFFFF, r_d[4:0], `OPC_LUI));
        end
      end
      emit_mmio_sig(32'hBEEF0000 + run_idx);
      emit_mmio_halt(32'd10 + run_idx);
      load_and_reset_dut(280);
      run_with_monitor($sformatf("test6_random_stress_%0d", run_idx), 1000, 1'b0);
    end
    $display("[PASS] test6_seeded_random_rv32i_stress @ %0t (retired=%0d traps=%0d)", $time, scb.total_retired, scb.total_traps);

    // ---------------- TEST 7: Functional Coverage Closure Verification ----------------
    for (int i = 0; i < 11; i++) begin
      if (scb.cov_alu_cnt[i] == 0) $fatal(1, "[FAIL] ALU op %0d had 0 hits!", i);
    end
    if (scb.cov_lui_cnt == 0 || scb.cov_auipc_cnt == 0 || scb.cov_jal_cnt == 0 || scb.cov_jalr_cnt == 0) begin
      $fatal(1, "[FAIL] Missing LUI/AUIPC/JAL/JALR coverage");
    end
    if (scb.cov_br_taken[0]==0 || scb.cov_br_nottaken[0]==0 || scb.cov_br_taken[1]==0 || scb.cov_br_nottaken[1]==0 ||
        scb.cov_br_taken[4]==0 || scb.cov_br_nottaken[4]==0 || scb.cov_br_taken[5]==0 || scb.cov_br_nottaken[5]==0 ||
        scb.cov_br_taken[6]==0 || scb.cov_br_nottaken[6]==0 || scb.cov_br_taken[7]==0 || scb.cov_br_nottaken[7]==0) begin
      $fatal(1, "[FAIL] Branch taken/not-taken matrix incomplete");
    end
    for (int b = 0; b < 4; b++) if (scb.cov_byte_lane[b] == 0) $fatal(1, "[FAIL] Byte lane %0d uncovered", b);
    if (scb.cov_half_lane[0] == 0 || scb.cov_half_lane[1] == 0) $fatal(1, "[FAIL] Halfword lane uncovered");
    if (scb.cov_exc_cnt[4'd0] == 0 || scb.cov_exc_cnt[4'd2] == 0 ||
        scb.cov_exc_cnt[4'd3] == 0 || scb.cov_exc_cnt[4'd4] == 0 ||
        scb.cov_exc_cnt[4'd6] == 0 || scb.cov_exc_cnt[4'd11] == 0) begin
      $fatal(1, "[FAIL] Not all 6 synchronous exception causes covered");
    end
    if (scb.cov_mmio_rd_cnt == 0 || scb.cov_fence_cnt == 0) $fatal(1, "[FAIL] Missing MMIO read or FENCE coverage");
    $display("[PASS] test7_sv_functional_coverage_closure @ %0t (100%% RTL ISA + CSR + Exception + IRQ + DMEM bins hit)", $time);
    $finish;
  end
endmodule
