`timescale 1ns/1ps

module riscv_core_6stage import riscv_pkg::*; (
  input  logic        clk,
  input  logic        rst_n,
  // Instruction fetch interface (IF1 -> IMEM -> IF2)
  output logic [31:0] imem_addr,
  output logic        imem_stall,
  input  logic [31:0] imem_rdata,
  // Data memory interface (MEM stage)
  output logic [31:0] dmem_addr,
  output logic [31:0] dmem_wdata,
  output logic        dmem_read,
  output logic        dmem_write,
  output mem_size_e   dmem_size,
  input  logic [31:0] dmem_rdata,
  // Observability & verification counters
  output logic        retire_valid,
  output logic [31:0] retire_pc,
  output logic [31:0] retire_instr,
  output logic [4:0]  retire_rd,
  output logic [31:0] retire_wdata,
  output logic        halted_ecall,
  output logic [31:0] mcycle_cnt,
  output logic [31:0] minstret_cnt,
  output logic [31:0] hazard_stall_cnt,
  output logic [31:0] branch_flush_cnt,
  output logic [31:0] fwd_mem_cnt,
  output logic [31:0] fwd_wb_cnt,
  output logic [31:0] dbg_x10_a0,
  output logic [31:0] dbg_x11_a1,
  output logic [31:0] dbg_x12_a2
);
  // ---------------- Stage Pipeline Registers ----------------
  logic [31:0] if1_pc_q;
  logic        if1_valid_q;
  if2_reg_t    if2_q;
  id_reg_t     id_q;
  ex_reg_t     ex_q;
  mem_reg_t    mem_q;
  wb_reg_t     wb_q;

  // Hazard & forwarding control wires
  logic        stall_if1;
  logic        stall_if2;
  logic        stall_id;
  logic        flush_if2;
  logic        flush_id;
  logic        flush_ex;
  logic        load_use_hazard;

  fwd_sel_e    fwd_a_sel;
  fwd_sel_e    fwd_b_sel;

  logic        ex_branch_taken;
  logic [31:0] ex_branch_target;

  // ================= STAGE 1: IF1 (Fetch Issue) =================
  assign imem_addr  = if1_pc_q;
  assign imem_stall = stall_if2;

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      if1_pc_q    <= 32'd0;
      if1_valid_q <= 1'b1;
    end else if (halted_ecall) begin
      if1_valid_q <= 1'b0;
    end else if (ex_branch_taken) begin
      if1_pc_q    <= ex_branch_target;
      if1_valid_q <= 1'b1;
    end else if (!stall_if1) begin
      if1_pc_q    <= if1_pc_q + 32'd4;
      if1_valid_q <= 1'b1;
    end
  end

  // ================= STAGE 2: IF2 (Fetch Alignment) =================
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      if2_q <= '0;
    end else if (halted_ecall || flush_if2) begin
      if2_q <= '0;
    end else if (!stall_if2) begin
      if2_q.valid    <= if1_valid_q;
      if2_q.pc       <= if1_pc_q;
      if2_q.pc_plus4 <= if1_pc_q + 32'd4;
    end
  end

  // ================= STAGE 3: ID (Decode & Regfile Read) =================
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      id_q <= '0;
    end else if (halted_ecall || flush_id) begin
      id_q <= '0;
    end else if (!stall_id) begin
      id_q.valid    <= if2_q.valid;
      id_q.pc       <= if2_q.pc;
      id_q.pc_plus4 <= if2_q.pc_plus4;
      id_q.instr    <= imem_rdata;
    end
  end

  logic [4:0]  id_rs1, id_rs2, id_rd;
  logic [2:0]  id_funct3;
  logic        id_rs1_used, id_rs2_used;
  logic [31:0] id_imm;
  alu_op_e     id_alu_op;
  logic        id_alu_src_a_pc, id_alu_src_b_imm;
  logic        id_is_branch, id_is_jal, id_is_jalr;
  logic        id_mem_read, id_mem_write, id_reg_write, id_is_ecall;
  mem_size_e   id_mem_size;
  logic [31:0] id_rs1_rdata, id_rs2_rdata;

  riscv_decoder u_decoder (
    .instr         (id_q.instr),
    .rs1           (id_rs1),
    .rs2           (id_rs2),
    .rd            (id_rd),
    .funct3        (id_funct3),
    .rs1_used      (id_rs1_used),
    .rs2_used      (id_rs2_used),
    .imm           (id_imm),
    .alu_op        (id_alu_op),
    .alu_src_a_pc  (id_alu_src_a_pc),
    .alu_src_b_imm (id_alu_src_b_imm),
    .is_branch     (id_is_branch),
    .is_jal        (id_is_jal),
    .is_jalr       (id_is_jalr),
    .mem_read      (id_mem_read),
    .mem_write     (id_mem_write),
    .mem_size      (id_mem_size),
    .reg_write     (id_reg_write),
    .is_ecall      (id_is_ecall)
  );

  riscv_regfile u_regfile (
    .clk        (clk),
    .rst_n      (rst_n),
    .raddr1     (id_rs1),
    .raddr2     (id_rs2),
    .rdata1     (id_rs1_rdata),
    .rdata2     (id_rs2_rdata),
    .we         (wb_q.valid && wb_q.reg_write),
    .waddr      (wb_q.rd),
    .wdata      (wb_q.wdata),
    .dbg_x10_a0 (dbg_x10_a0),
    .dbg_x11_a1 (dbg_x11_a1),
    .dbg_x12_a2 (dbg_x12_a2)
  );

  // ================= HAZARD DETECTION UNIT =================
  riscv_hazard_unit u_hazard_unit (
    .id_valid        (id_q.valid),
    .id_rs1          (id_rs1),
    .id_rs2          (id_rs2),
    .id_rs1_used     (id_rs1_used),
    .id_rs2_used     (id_rs2_used),
    .ex_valid        (ex_q.valid),
    .ex_mem_read     (ex_q.mem_read),
    .ex_rd           (ex_q.rd),
    .branch_taken_ex (ex_branch_taken),
    .stall_if1       (stall_if1),
    .stall_if2       (stall_if2),
    .stall_id        (stall_id),
    .flush_if2       (flush_if2),
    .flush_id        (flush_id),
    .flush_ex        (flush_ex),
    .load_use_hazard (load_use_hazard)
  );

  // ================= STAGE 4: EX (Forwarding + Execute + Branch) =================
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      ex_q <= '0;
    end else if (halted_ecall || flush_ex) begin
      ex_q <= '0;
    end else begin
      ex_q.valid         <= id_q.valid;
      ex_q.pc            <= id_q.pc;
      ex_q.pc_plus4      <= id_q.pc_plus4;
      ex_q.instr         <= id_q.instr;
      ex_q.rs1_val       <= id_rs1_rdata;
      ex_q.rs2_val       <= id_rs2_rdata;
      ex_q.imm           <= id_imm;
      ex_q.rs1           <= id_rs1;
      ex_q.rs2           <= id_rs2;
      ex_q.rd            <= id_rd;
      ex_q.alu_op        <= id_alu_op;
      ex_q.alu_src_a_pc  <= id_alu_src_a_pc;
      ex_q.alu_src_b_imm <= id_alu_src_b_imm;
      ex_q.is_branch     <= id_is_branch;
      ex_q.is_jal        <= id_is_jal;
      ex_q.is_jalr       <= id_is_jalr;
      ex_q.funct3        <= id_funct3;
      ex_q.mem_read      <= id_mem_read;
      ex_q.mem_write     <= id_mem_write;
      ex_q.mem_size      <= id_mem_size;
      ex_q.reg_write     <= id_reg_write;
      ex_q.is_ecall      <= id_is_ecall;
    end
  end

  riscv_forwarding_unit u_forwarding_unit (
    .rs1_ex        (ex_q.rs1),
    .rs2_ex        (ex_q.rs2),
    .ex_valid      (ex_q.valid),
    .rd_mem        (mem_q.rd),
    .reg_write_mem (mem_q.reg_write),
    .mem_valid     (mem_q.valid),
    .rd_wb         (wb_q.rd),
    .reg_write_wb  (wb_q.reg_write),
    .wb_valid      (wb_q.valid),
    .fwd_a_sel     (fwd_a_sel),
    .fwd_b_sel     (fwd_b_sel)
  );

  logic [31:0] mem_fwd_val;
  logic [31:0] ex_rs1_fwd;
  logic [31:0] ex_rs2_fwd;
  logic [31:0] ex_alu_op_a;
  logic [31:0] ex_alu_op_b;
  logic [31:0] ex_alu_res;
  logic        ex_raw_br_taken;

  assign mem_fwd_val = mem_q.is_link ? mem_q.pc_plus4 : mem_q.alu_res;

  always_comb begin
    unique case (fwd_a_sel)
      FWD_MEM: ex_rs1_fwd = mem_fwd_val;
      FWD_WB:  ex_rs1_fwd = wb_q.wdata;
      default: ex_rs1_fwd = ex_q.rs1_val;
    endcase

    unique case (fwd_b_sel)
      FWD_MEM: ex_rs2_fwd = mem_fwd_val;
      FWD_WB:  ex_rs2_fwd = wb_q.wdata;
      default: ex_rs2_fwd = ex_q.rs2_val;
    endcase
  end

  assign ex_alu_op_a = ex_q.alu_src_a_pc  ? ex_q.pc  : ex_rs1_fwd;
  assign ex_alu_op_b = ex_q.alu_src_b_imm ? ex_q.imm : ex_rs2_fwd;

  riscv_alu u_alu (
    .op_a      (ex_alu_op_a),
    .op_b      (ex_alu_op_b),
    .alu_op    (ex_q.alu_op),
    .br_lhs    (ex_rs1_fwd),
    .br_rhs    (ex_rs2_fwd),
    .funct3    (ex_q.funct3),
    .is_branch (ex_q.is_branch),
    .is_jal    (ex_q.is_jal),
    .is_jalr   (ex_q.is_jalr),
    .pc_ex     (ex_q.pc),
    .imm_ex    (ex_q.imm),
    .alu_res   (ex_alu_res),
    .br_taken  (ex_raw_br_taken),
    .br_target (ex_branch_target)
  );

  assign ex_branch_taken = ex_q.valid && ex_raw_br_taken;

  // ================= STAGE 5: MEM (Data Memory Access) =================
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      mem_q <= '0;
    end else if (halted_ecall) begin
      mem_q <= '0;
    end else begin
      mem_q.valid      <= ex_q.valid;
      mem_q.pc         <= ex_q.pc;
      mem_q.pc_plus4   <= ex_q.pc_plus4;
      mem_q.instr      <= ex_q.instr;
      mem_q.alu_res    <= ex_alu_res;
      mem_q.store_data <= ex_rs2_fwd; // captures forwarded store value safely
      mem_q.rd         <= ex_q.rd;
      mem_q.mem_read   <= ex_q.mem_read;
      mem_q.mem_write  <= ex_q.mem_write;
      mem_q.mem_size   <= ex_q.mem_size;
      mem_q.reg_write  <= ex_q.reg_write;
      mem_q.is_link    <= (ex_q.is_jal || ex_q.is_jalr);
      mem_q.is_ecall   <= ex_q.is_ecall;
    end
  end

  assign dmem_addr  = mem_q.alu_res;
  assign dmem_wdata = mem_q.store_data;
  assign dmem_read  = mem_q.valid && mem_q.mem_read;
  assign dmem_write = mem_q.valid && mem_q.mem_write;
  assign dmem_size  = mem_q.mem_size;

  // ================= STAGE 6: WB (Writeback & Retire) =================
  logic [31:0] mem_wb_mux;
  always_comb begin
    if (mem_q.mem_read) begin
      mem_wb_mux = dmem_rdata;
    end else if (mem_q.is_link) begin
      mem_wb_mux = mem_q.pc_plus4;
    end else begin
      mem_wb_mux = mem_q.alu_res;
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      wb_q <= '0;
    end else if (halted_ecall) begin
      wb_q <= '0;
    end else begin
      wb_q.valid     <= mem_q.valid;
      wb_q.pc        <= mem_q.pc;
      wb_q.instr     <= mem_q.instr;
      wb_q.wdata     <= mem_wb_mux;
      wb_q.rd        <= mem_q.rd;
      wb_q.reg_write <= mem_q.reg_write;
      wb_q.is_ecall  <= mem_q.is_ecall;
    end
  end

  assign retire_valid = wb_q.valid;
  assign retire_pc    = wb_q.pc;
  assign retire_instr = wb_q.instr;
  assign retire_rd    = wb_q.rd;
  assign retire_wdata = wb_q.wdata;

  // Performance & Hazard Observability Counters
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      halted_ecall     <= 1'b0;
      mcycle_cnt       <= 32'd0;
      minstret_cnt     <= 32'd0;
      hazard_stall_cnt <= 32'd0;
      branch_flush_cnt <= 32'd0;
      fwd_mem_cnt      <= 32'd0;
      fwd_wb_cnt       <= 32'd0;
    end else if (!halted_ecall) begin
      mcycle_cnt <= mcycle_cnt + 32'd1;
      if (wb_q.valid) begin
        minstret_cnt <= minstret_cnt + 32'd1;
        if (wb_q.is_ecall) begin
          halted_ecall <= 1'b1;
        end
      end
      if (load_use_hazard && !ex_branch_taken) begin
        hazard_stall_cnt <= hazard_stall_cnt + 32'd1;
      end
      if (ex_branch_taken) begin
        branch_flush_cnt <= branch_flush_cnt + 32'd1;
      end
      if (ex_q.valid && ((fwd_a_sel == FWD_MEM) || (fwd_b_sel == FWD_MEM))) begin
        fwd_mem_cnt <= fwd_mem_cnt + 32'd1;
      end
      if (ex_q.valid && ((fwd_a_sel == FWD_WB) || (fwd_b_sel == FWD_WB))) begin
        fwd_wb_cnt <= fwd_wb_cnt + 32'd1;
      end
    end
  end

  // SVA functional coverage & invariant assertions (--assert + --coverage)
  always_ff @(posedge clk) begin
    if (rst_n && !halted_ecall) begin
      cov_fwd_mem_ex:  cover (ex_q.valid && (fwd_a_sel == FWD_MEM || fwd_b_sel == FWD_MEM));
      cov_fwd_wb_ex:   cover (ex_q.valid && (fwd_a_sel == FWD_WB  || fwd_b_sel == FWD_WB));
      cov_load_stall:  cover (load_use_hazard);
      cov_ctrl_flush:  cover (ex_branch_taken);
      assert_x0_zero:  assert (!(wb_q.valid && wb_q.reg_write && (wb_q.rd == 5'd0)));
    end
  end
endmodule
