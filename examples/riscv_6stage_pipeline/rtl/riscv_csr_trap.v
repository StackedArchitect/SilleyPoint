`timescale 1ns/1ps
`include "riscv_defines.vh"

module riscv_csr_trap (
  input         clk,
  input         rst_n,
  input         halted,
  input         irq_ext,
  input         irq_timer,
  input         irq_sw,
  input         mem_valid,
  input  [31:0] mem_pc,
  input  [31:0] mem_instr,
  input         mem_is_csr,
  input  [2:0]  mem_csr_op,
  input  [11:0] mem_csr_addr,
  input  [31:0] mem_csr_wdata_rs1,
  input  [31:0] mem_csr_zimm,
  input         mem_is_mret,
  input         mem_is_ecall,
  input         mem_is_ebreak,
  input         mem_illegal_instr,
  input         mem_br_misaligned,
  input  [31:0] mem_bad_target,
  input         mem_load_misaligned,
  input         mem_store_misaligned,
  input  [31:0] mem_dmem_addr,
  input  [31:0] mcycle_in,
  input  [31:0] minstret_in,
  output reg [31:0] csr_rdata,
  output        mem_has_exc,
  output        irq_taken_mem,
  output        trap_taken,
  output        mret_taken,
  output        trap_or_mret_taken,
  output reg [31:0] trap_target,
  output reg [31:0] trap_cause_now,
  output        halt_ecall_legacy,
  output [31:0] csr_mstatus_o,
  output [31:0] csr_mie_o,
  output [31:0] csr_mtvec_o,
  output [31:0] csr_mscratch_o,
  output [31:0] csr_mepc_o,
  output [31:0] csr_mcause_o,
  output [31:0] csr_mtval_o,
  output [31:0] csr_mip_o,
  output reg [31:0] trap_cnt,
  output reg [31:0] mret_cnt
);
  reg        mstatus_mie_q;
  reg        mstatus_mpie_q;
  reg        mie_msie_q;
  reg        mie_mtie_q;
  reg        mie_meie_q;
  reg        mip_msip_q;
  reg [29:0] mtvec_base_q;
  reg        mtvec_vectored_q;
  reg [31:0] mscratch_q;
  reg [29:0] mepc_hi_q;
  reg [31:0] mcause_q;
  reg [31:0] mtval_q;

  assign csr_mstatus_o  = {19'd0, 2'b11, 3'd0, mstatus_mpie_q, 3'd0, mstatus_mie_q, 3'd0};
  assign csr_mie_o      = {20'd0, mie_meie_q, 3'd0, mie_mtie_q, 3'd0, mie_msie_q, 3'd0};
  assign csr_mtvec_o    = {mtvec_base_q, 1'b0, mtvec_vectored_q};
  assign csr_mscratch_o = mscratch_q;
  assign csr_mepc_o     = {mepc_hi_q, 2'b00};
  assign csr_mcause_o   = mcause_q;
  assign csr_mtval_o    = mtval_q;
  assign csr_mip_o      = {20'd0, irq_ext, 3'd0, irq_timer, 3'd0, (irq_sw || mip_msip_q), 3'd0};

  // CSR Read & Legal Access Check
  reg csr_addr_known;
  always @(*) begin
    csr_addr_known = 1'b1;
    case (mem_csr_addr)
      `CSR_MSTATUS:  csr_rdata = csr_mstatus_o;
      `CSR_MISA:     csr_rdata = 32'h40000100; // RV32I
      `CSR_MIE:      csr_rdata = csr_mie_o;
      `CSR_MTVEC:    csr_rdata = csr_mtvec_o;
      `CSR_MSCRATCH: csr_rdata = mscratch_q;
      `CSR_MEPC:     csr_rdata = csr_mepc_o;
      `CSR_MCAUSE:   csr_rdata = mcause_q;
      `CSR_MTVAL:    csr_rdata = mtval_q;
      `CSR_MIP:      csr_rdata = csr_mip_o;
      `CSR_MCYCLE:   csr_rdata = mcycle_in;
      `CSR_MINSTRET: csr_rdata = minstret_in;
      `CSR_MHARTID:  csr_rdata = 32'd0;
      default: begin
        csr_rdata      = 32'd0;
        csr_addr_known = 1'b0;
      end
    endcase
  end

  wire [31:0] csr_operand;
  wire        csr_write_intent;
  wire        csr_is_readonly;
  reg  [31:0] csr_wval;

  assign csr_operand = mem_csr_op[2] ? mem_csr_zimm : mem_csr_wdata_rs1;
  assign csr_write_intent = (mem_csr_op == `CSR_RW) || (mem_csr_op == `CSR_RWI) || (csr_operand != 32'd0);
  assign csr_is_readonly  = (mem_csr_addr[11:10] == 2'b11) ||
                            (mem_csr_addr == `CSR_MCYCLE) ||
                            (mem_csr_addr == `CSR_MINSTRET);
  wire        csr_illegal;
  assign csr_illegal      = mem_is_csr && (!csr_addr_known || (csr_write_intent && csr_is_readonly));

  always @(*) begin
    case (mem_csr_op)
      `CSR_RW, `CSR_RWI: csr_wval = csr_operand;
      `CSR_RS, `CSR_RSI: csr_wval = csr_rdata | csr_operand;
      default:           csr_wval = csr_rdata & ~csr_operand;
    endcase
  end

  // Exception & Interrupt Priority Logic in MEM stage
  wire ecall_traps;
  assign ecall_traps       = mem_is_ecall && (csr_mtvec_o != 32'd0);
  assign halt_ecall_legacy = !halted && mem_valid && mem_is_ecall && (csr_mtvec_o == 32'd0);

  assign mem_has_exc = !halted && mem_valid && (
    mem_illegal_instr || csr_illegal || ecall_traps || mem_is_ebreak ||
    mem_br_misaligned || mem_load_misaligned || mem_store_misaligned
  );

  wire mei_pending;
  wire mti_pending;
  wire msi_pending;
  wire any_irq_pending;

  assign mei_pending     = mstatus_mie_q && mie_meie_q && irq_ext;
  assign msi_pending     = mstatus_mie_q && mie_msie_q && (irq_sw || mip_msip_q);
  assign mti_pending     = mstatus_mie_q && mie_mtie_q && irq_timer;
  assign any_irq_pending = mei_pending || msi_pending || mti_pending;

  // Interrupt pre-empts a non-faulting, non-CSR, non-MRET instruction in MEM before commit
  assign irq_taken_mem = !halted && mem_valid && !mem_has_exc && !halt_ecall_legacy &&
                         !mem_is_mret && !mem_is_csr && any_irq_pending;

  assign trap_taken         = mem_has_exc || irq_taken_mem;
  assign mret_taken         = !halted && mem_valid && !mem_has_exc && !irq_taken_mem && mem_is_mret;
  assign trap_or_mret_taken = trap_taken || mret_taken;

  reg [4:0]  trap_code;
  reg [31:0] trap_val;

  always @(*) begin
    trap_code = 5'd0;
    trap_val  = 32'd0;
    if (mem_has_exc) begin
      if (mem_illegal_instr || csr_illegal) begin
        trap_code = `CAUSE_ILLEGAL_INSTR;
        trap_val  = mem_instr;
      end else if (ecall_traps) begin
        trap_code = `CAUSE_ECALL_M;
        trap_val  = 32'd0;
      end else if (mem_is_ebreak) begin
        trap_code = `CAUSE_BREAKPOINT;
        trap_val  = mem_pc;
      end else if (mem_br_misaligned) begin
        trap_code = `CAUSE_MISALIGNED_FETCH;
        trap_val  = mem_bad_target;
      end else if (mem_load_misaligned) begin
        trap_code = `CAUSE_MISALIGNED_LOAD;
        trap_val  = mem_dmem_addr;
      end else begin
        trap_code = `CAUSE_MISALIGNED_STORE;
        trap_val  = mem_dmem_addr;
      end
      trap_cause_now = {1'b0, 26'd0, trap_code};
    end else begin
      if (mei_pending) begin
        trap_code = `IRQ_CAUSE_MEI;
      end else if (msi_pending) begin
        trap_code = `IRQ_CAUSE_MSI;
      end else begin
        trap_code = `IRQ_CAUSE_MTI;
      end
      trap_cause_now = {1'b1, 26'd0, trap_code};
    end
  end

  // Next PC on trap or MRET (supports Direct mode 00 & Vectored interrupt mode 01)
  always @(*) begin
    if (mret_taken) begin
      trap_target = {mepc_hi_q, 2'b00};
    end else if (irq_taken_mem && mtvec_vectored_q) begin
      trap_target = {mtvec_base_q, 2'b00} + {25'd0, trap_code, 2'b00};
    end else begin
      trap_target = {mtvec_base_q, 2'b00};
    end
  end

  // CSR sequential updates
  always @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      mstatus_mie_q    <= 1'b0;
      mstatus_mpie_q   <= 1'b0;
      mie_msie_q       <= 1'b0;
      mie_mtie_q       <= 1'b0;
      mie_meie_q       <= 1'b0;
      mip_msip_q       <= 1'b0;
      mtvec_base_q     <= 30'd0;
      mtvec_vectored_q <= 1'b0;
      mscratch_q       <= 32'd0;
      mepc_hi_q        <= 30'd0;
      mcause_q         <= 32'd0;
      mtval_q          <= 32'd0;
      trap_cnt         <= 32'd0;
      mret_cnt         <= 32'd0;
    end else if (!halted) begin
      if (trap_taken) begin
        mepc_hi_q      <= mem_pc[31:2];
        mcause_q       <= trap_cause_now;
        mtval_q        <= trap_val;
        mstatus_mpie_q <= mstatus_mie_q;
        mstatus_mie_q  <= 1'b0;
        trap_cnt       <= trap_cnt + 32'd1;
      end else if (mret_taken) begin
        mstatus_mie_q  <= mstatus_mpie_q;
        mstatus_mpie_q <= 1'b1;
        mret_cnt       <= mret_cnt + 32'd1;
      end else if (mem_valid && mem_is_csr && !csr_illegal && csr_write_intent) begin
        case (mem_csr_addr)
          `CSR_MSTATUS: begin
            mstatus_mie_q  <= csr_wval[3];
            mstatus_mpie_q <= csr_wval[7];
          end
          `CSR_MIE: begin
            mie_msie_q <= csr_wval[3];
            mie_mtie_q <= csr_wval[7];
            mie_meie_q <= csr_wval[11];
          end
          `CSR_MTVEC: begin
            mtvec_base_q     <= csr_wval[31:2];
            mtvec_vectored_q <= csr_wval[0];
          end
          `CSR_MSCRATCH: begin
            mscratch_q <= csr_wval;
          end
          `CSR_MEPC: begin
            mepc_hi_q <= csr_wval[31:2];
          end
          `CSR_MCAUSE: begin
            mcause_q <= csr_wval;
          end
          `CSR_MTVAL: begin
            mtval_q <= csr_wval;
          end
          `CSR_MIP: begin
            mip_msip_q <= csr_wval[3];
          end
          default: begin
            // MISA write ignored gracefully (WARL)
          end
        endcase
      end
    end
  end
endmodule
