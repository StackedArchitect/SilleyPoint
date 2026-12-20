`timescale 1ns/1ps
`include "../rtl/riscv_defines.vh"

// Bound SystemVerilog Assertions & Functional Coverpoints Monitor for riscv_core_6stage
module riscv_sva_monitor (
  input        clk,
  input        rst_n,
  input        halted,
  input        ex_valid_q,
  input [3:0]  ex_alu_op_q,
  input        ex_alu_src_a_pc_q,
  input        ex_is_branch_q,
  input        ex_is_jal_q,
  input        ex_is_jalr_q,
  input        ex_branch_taken,
  input        ex_br_misaligned,
  input [1:0]  fwd_a_sel,
  input [1:0]  fwd_b_sel,
  input        load_use_hazard,
  input        mem_valid_q,
  input        mem_mem_read_q,
  input        mem_mem_write_q,
  input [2:0]  mem_mem_size_q,
  input        mem_is_csr_q,
  input [2:0]  mem_csr_op_q,
  input        mem_has_exc,
  input        irq_taken_mem,
  input        trap_taken,
  input        mret_taken,
  input        trap_or_mret_taken,
  input [31:0] trap_target,
/* verilator lint_off UNUSEDSIGNAL */
  input [31:0] trap_cause_now,
  input [31:0] csr_mtvec_o,
/* verilator lint_on UNUSEDSIGNAL */
  input        dmem_read,
  input        dmem_write,
  input [31:0] if1_pc_q,
  input        retire_valid,
  input        retire_reg_write,
  input [4:0]  retire_rd
);
  reg        prev_trap_or_mret;
  reg [31:0] prev_trap_target;

  always @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      prev_trap_or_mret <= 1'b0;
      prev_trap_target  <= 32'd0;
    end else begin
      prev_trap_or_mret <= trap_or_mret_taken && !halted;
      prev_trap_target  <= trap_target;

      if (!halted) begin
        // --- Pipeline Hazard & Forwarding Coverpoints ---
        cov_fwd_mem_ex:  cover (ex_valid_q && (fwd_a_sel == `FWD_MEM || fwd_b_sel == `FWD_MEM));
        cov_fwd_wb_ex:   cover (ex_valid_q && (fwd_a_sel == `FWD_WB  || fwd_b_sel == `FWD_WB));
        cov_load_stall:  cover (load_use_hazard);
        cov_ctrl_flush:  cover (ex_branch_taken);

        // --- Full RV32I Functional Coverpoints ---
        cov_lui_auipc:   cover (ex_valid_q && ((ex_alu_op_q == `ALU_PASS_B) || ex_alu_src_a_pc_q));
        cov_alu_shifts:  cover (ex_valid_q && (ex_alu_op_q == `ALU_SLL || ex_alu_op_q == `ALU_SRL || ex_alu_op_q == `ALU_SRA));
        cov_alu_cmp:     cover (ex_valid_q && (ex_alu_op_q == `ALU_SLT || ex_alu_op_q == `ALU_SLTU));
        cov_branch_op:   cover (ex_valid_q && ex_is_branch_q);
        cov_jal_jalr:    cover (ex_valid_q && (ex_is_jal_q || ex_is_jalr_q));
        cov_mem_subword: cover (mem_valid_q && (mem_mem_read_q || mem_mem_write_q) && (mem_mem_size_q != `MEM_WORD));

        // --- Zicsr, Sync Exceptions, Interrupts & ISR Control Coverpoints ---
        cov_csr_inst:      cover (mem_valid_q && mem_is_csr_q && (mem_csr_op_q != 3'd0));
        cov_trap_sync_exc: cover (mem_has_exc);
        cov_trap_irq_mei:  cover (irq_taken_mem && (trap_cause_now[4:0] == `IRQ_CAUSE_MEI));
        cov_trap_irq_mti:  cover (irq_taken_mem && (trap_cause_now[4:0] == `IRQ_CAUSE_MTI));
        cov_trap_irq_msi:  cover (irq_taken_mem && (trap_cause_now[4:0] == `IRQ_CAUSE_MSI));
        cov_mret_ret:      cover (mret_taken);
        cov_trap_direct:   cover (trap_taken && (csr_mtvec_o[0] == 1'b0));
        cov_trap_vectored: cover (irq_taken_mem && (csr_mtvec_o[0] == 1'b1));

        // --- Architectural Safety Assertions ---
        assert_x0_never_writes: assert (!(retire_valid && retire_reg_write && (retire_rd == 5'd0)));
        assert_trap_no_dmem_side_effect: assert (!(trap_taken && (dmem_read || dmem_write)));
        assert_irq_cause_msb: assert (!irq_taken_mem || trap_cause_now[31]);
        if (prev_trap_or_mret) begin
          assert_trap_redirect_pc: assert (if1_pc_q == prev_trap_target);
        end
        if (ex_br_misaligned && !trap_or_mret_taken) begin
          cov_fetch_misaligned_ex: cover (ex_valid_q);
        end
      end
    end
  end
endmodule

bind riscv_core_6stage riscv_sva_monitor u_sva_monitor (
  .clk               (clk),
  .rst_n             (rst_n),
  .halted            (halted),
  .ex_valid_q        (ex_valid_q),
  .ex_alu_op_q       (ex_alu_op_q),
  .ex_alu_src_a_pc_q (ex_alu_src_a_pc_q),
  .ex_is_branch_q    (ex_is_branch_q),
  .ex_is_jal_q       (ex_is_jal_q),
  .ex_is_jalr_q      (ex_is_jalr_q),
  .ex_branch_taken   (ex_branch_taken),
  .ex_br_misaligned  (ex_br_misaligned),
  .fwd_a_sel         (fwd_a_sel),
  .fwd_b_sel         (fwd_b_sel),
  .load_use_hazard   (load_use_hazard),
  .mem_valid_q       (mem_valid_q),
  .mem_mem_read_q    (mem_mem_read_q),
  .mem_mem_write_q   (mem_mem_write_q),
  .mem_mem_size_q    (mem_mem_size_q),
  .mem_is_csr_q      (mem_is_csr_q),
  .mem_csr_op_q      (mem_csr_op_q),
  .mem_has_exc       (mem_has_exc),
  .irq_taken_mem     (irq_taken_mem),
  .trap_taken        (trap_taken),
  .mret_taken        (mret_taken),
  .trap_or_mret_taken(trap_or_mret_taken),
  .trap_target       (trap_target),
  .trap_cause_now    (trap_cause_now),
  .csr_mtvec_o       (csr_mtvec_o),
  .dmem_read         (dmem_read),
  .dmem_write        (dmem_write),
  .if1_pc_q          (if1_pc_q),
  .retire_valid      (retire_valid),
  .retire_reg_write  (retire_reg_write),
  .retire_rd         (retire_rd)
);
