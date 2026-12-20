`timescale 1ns/1ps
`include "riscv_defines.vh"

module riscv_core_6stage (
  input         clk,
  input         rst_n,
  input         irq_ext,
  input         irq_timer,
  input         irq_sw,
  input         mmio_halt_in,
  // Instruction fetch interface (IF1 -> IMEM -> IF2)
  output [31:0] imem_addr,
  output        imem_stall,
  input  [31:0] imem_rdata,
  // Data memory interface (MEM stage)
  output [31:0] dmem_addr,
  output [31:0] dmem_wdata,
  output        dmem_read,
  output        dmem_write,
  output [2:0]  dmem_size,
  input  [31:0] dmem_rdata,
  // Observability & verification ports
  output        retire_valid,
  output [31:0] retire_pc,
  output [31:0] retire_instr,
  output [4:0]  retire_rd,
  output [31:0] retire_wdata,
  output        retire_reg_write,
  output        trap_valid_o,
  output [31:0] trap_pc_o,
  output [31:0] trap_cause_o,
  output        mret_retired_o,
  output reg    halted,
  output [31:0] csr_mstatus_o,
  output [31:0] csr_mie_o,
  output [31:0] csr_mtvec_o,
  output [31:0] csr_mscratch_o,
  output [31:0] csr_mepc_o,
  output [31:0] csr_mcause_o,
  output [31:0] csr_mtval_o,
  output [31:0] csr_mip_o,
  output [31:0] trap_cnt,
  output [31:0] mret_cnt,
  output reg [31:0] mcycle_cnt,
  output reg [31:0] minstret_cnt,
  output reg [31:0] hazard_stall_cnt,
  output reg [31:0] branch_flush_cnt,
  output reg [31:0] fwd_mem_cnt,
  output reg [31:0] fwd_wb_cnt,
  output [31:0] dbg_x10_a0,
  output [31:0] dbg_x11_a1,
  output [31:0] dbg_x12_a2
);
  // ---------------- Stage Pipeline Registers ----------------
  // IF1
  reg [31:0] if1_pc_q;
  reg        if1_valid_q;

  // IF2
  reg        if2_valid_q;
  reg [31:0] if2_pc_q;
  reg [31:0] if2_pc_plus4_q;

  // ID
  reg        id_valid_q;
  reg [31:0] id_pc_q;
  reg [31:0] id_pc_plus4_q;
  reg [31:0] id_instr_q;

  // EX
  reg        ex_valid_q;
  reg [31:0] ex_pc_q;
  reg [31:0] ex_pc_plus4_q;
  reg [31:0] ex_instr_q;
  reg [31:0] ex_rs1_val_q;
  reg [31:0] ex_rs2_val_q;
  reg [31:0] ex_imm_q;
  reg [4:0]  ex_rs1_q;
  reg [4:0]  ex_rs2_q;
  reg [4:0]  ex_rd_q;
  reg [3:0]  ex_alu_op_q;
  reg        ex_alu_src_a_pc_q;
  reg        ex_alu_src_b_imm_q;
  reg        ex_is_branch_q;
  reg        ex_is_jal_q;
  reg        ex_is_jalr_q;
  reg [2:0]  ex_funct3_q;
  reg        ex_mem_read_q;
  reg        ex_mem_write_q;
  reg [2:0]  ex_mem_size_q;
  reg        ex_reg_write_q;
  reg        ex_is_ecall_q;
  reg        ex_is_ebreak_q;
  reg        ex_is_mret_q;
  reg        ex_is_csr_q;
  reg [2:0]  ex_csr_op_q;
  reg [11:0] ex_csr_addr_q;
  reg        ex_illegal_instr_q;

  // MEM
  reg        mem_valid_q;
  reg [31:0] mem_pc_q;
  reg [31:0] mem_pc_plus4_q;
  reg [31:0] mem_instr_q;
  reg [31:0] mem_alu_res_q;
  reg [31:0] mem_store_data_q;
  reg [4:0]  mem_rd_q;
  reg        mem_mem_read_q;
  reg        mem_mem_write_q;
  reg [2:0]  mem_mem_size_q;
  reg        mem_reg_write_q;
  reg        mem_is_link_q;
  reg        mem_is_ecall_q;
  reg        mem_is_ebreak_q;
  reg        mem_is_mret_q;
  reg        mem_is_csr_q;
  reg [2:0]  mem_csr_op_q;
  reg [11:0] mem_csr_addr_q;
  reg [31:0] mem_csr_wdata_q;
  reg [31:0] mem_csr_zimm_q;
  reg        mem_illegal_instr_q;
  reg        mem_br_misaligned_q;
  reg [31:0] mem_bad_target_q;

  // WB
  reg        wb_valid_q;
  reg [31:0] wb_pc_q;
  reg [31:0] wb_instr_q;
  reg [31:0] wb_wdata_q;
  reg [4:0]  wb_rd_q;
  reg        wb_reg_write_q;
  reg        wb_is_mret_q;

  // Control wires
  wire        stall_if1;
  wire        stall_if2;
  wire        stall_id;
  wire        flush_if2;
  wire        flush_id;
  wire        flush_ex;
  wire        flush_mem;
  wire        load_use_hazard;
  wire [1:0]  fwd_a_sel;
  wire [1:0]  fwd_b_sel;
  wire        ex_branch_taken;
  wire [31:0] ex_branch_target;
  wire        ex_br_misaligned;

  wire [31:0] csr_rdata;
  wire        mem_has_exc;
  wire        irq_taken_mem;
  wire        trap_taken;
  wire        mret_taken;
  wire        trap_or_mret_taken;
  wire [31:0] trap_target;
  wire [31:0] trap_cause_now;
  wire        halt_ecall_legacy;

  wire        halt_req;
  assign halt_req = halted || mmio_halt_in || halt_ecall_legacy;

  // ================= STAGE 1: IF1 (Fetch Issue) =================
  assign imem_addr  = if1_pc_q;
  assign imem_stall = stall_if2;

  always @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      if1_pc_q    <= 32'd0;
      if1_valid_q <= 1'b1;
    end else if (halt_req) begin
      if1_valid_q <= 1'b0;
    end else if (trap_or_mret_taken) begin
      if1_pc_q    <= trap_target;
      if1_valid_q <= 1'b1;
    end else if (ex_branch_taken) begin
      // Aligned PC target (if misaligned, next MEM stage traps with exact target in mtval)
      if1_pc_q    <= ex_br_misaligned ? {ex_branch_target[31:2], 2'b00} : ex_branch_target;
      if1_valid_q <= 1'b1;
    end else if (!stall_if1) begin
      if1_pc_q    <= if1_pc_q + 32'd4;
      if1_valid_q <= 1'b1;
    end
  end

  // ================= STAGE 2: IF2 (Fetch Alignment) =================
  always @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      if2_valid_q    <= 1'b0;
      if2_pc_q       <= 32'd0;
      if2_pc_plus4_q <= 32'd0;
    end else if (halt_req || flush_if2) begin
      if2_valid_q    <= 1'b0;
      if2_pc_q       <= 32'd0;
      if2_pc_plus4_q <= 32'd0;
    end else if (!stall_if2) begin
      if2_valid_q    <= if1_valid_q;
      if2_pc_q       <= if1_pc_q;
      if2_pc_plus4_q <= if1_pc_q + 32'd4;
    end
  end

  // ================= STAGE 3: ID (Decode & Regfile Read) =================
  always @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      id_valid_q    <= 1'b0;
      id_pc_q       <= 32'd0;
      id_pc_plus4_q <= 32'd0;
      id_instr_q    <= 32'h00000013;
    end else if (halt_req || flush_id) begin
      id_valid_q    <= 1'b0;
      id_pc_q       <= 32'd0;
      id_pc_plus4_q <= 32'd0;
      id_instr_q    <= 32'h00000013;
    end else if (!stall_id) begin
      id_valid_q    <= if2_valid_q;
      id_pc_q       <= if2_pc_q;
      id_pc_plus4_q <= if2_pc_plus4_q;
      id_instr_q    <= imem_rdata;
    end
  end

  wire [4:0]  id_rs1, id_rs2, id_rd;
  wire [2:0]  id_funct3;
  wire        id_rs1_used, id_rs2_used;
  wire [31:0] id_imm;
  wire [3:0]  id_alu_op;
  wire        id_alu_src_a_pc, id_alu_src_b_imm;
  wire        id_is_branch, id_is_jal, id_is_jalr;
  wire        id_mem_read, id_mem_write, id_reg_write;
  wire [2:0]  id_mem_size;
  wire        id_is_ecall, id_is_ebreak, id_is_mret, id_is_csr;
  wire [2:0]  id_csr_op;
  wire [11:0] id_csr_addr;
  wire        id_illegal_instr;
  wire [31:0] id_rs1_rdata, id_rs2_rdata;

  riscv_decoder u_decoder (
    .instr         (id_instr_q),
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
    .is_ecall      (id_is_ecall),
    .is_ebreak     (id_is_ebreak),
    .is_mret       (id_is_mret),
    .is_csr        (id_is_csr),
    .csr_op        (id_csr_op),
    .csr_addr      (id_csr_addr),
    .illegal_instr (id_illegal_instr)
  );

  riscv_regfile u_regfile (
    .clk        (clk),
    .rst_n      (rst_n),
    .raddr1     (id_rs1),
    .raddr2     (id_rs2),
    .rdata1     (id_rs1_rdata),
    .rdata2     (id_rs2_rdata),
    .we         (wb_valid_q && wb_reg_write_q),
    .waddr      (wb_rd_q),
    .wdata      (wb_wdata_q),
    .dbg_x10_a0 (dbg_x10_a0),
    .dbg_x11_a1 (dbg_x11_a1),
    .dbg_x12_a2 (dbg_x12_a2)
  );

  // ================= HAZARD DETECTION UNIT =================
  riscv_hazard_unit u_hazard_unit (
    .id_valid         (id_valid_q),
    .id_rs1           (id_rs1),
    .id_rs2           (id_rs2),
    .id_rs1_used      (id_rs1_used),
    .id_rs2_used      (id_rs2_used),
    .ex_valid         (ex_valid_q),
    .ex_mem_read      (ex_mem_read_q),
    .ex_rd            (ex_rd_q),
    .branch_taken_ex  (ex_branch_taken),
    .trap_or_mret_mem (trap_or_mret_taken),
    .stall_if1        (stall_if1),
    .stall_if2        (stall_if2),
    .stall_id         (stall_id),
    .flush_if2        (flush_if2),
    .flush_id         (flush_id),
    .flush_ex         (flush_ex),
    .flush_mem        (flush_mem),
    .load_use_hazard  (load_use_hazard)
  );

  // ================= STAGE 4: EX (Forwarding + Execute + Branch) =================
  always @(posedge clk or negedge rst_n) begin
    if (!rst_n || halt_req || flush_ex) begin
      ex_valid_q         <= 1'b0;
      ex_pc_q            <= 32'd0;
      ex_pc_plus4_q      <= 32'd0;
      ex_instr_q         <= 32'h00000013;
      ex_rs1_val_q       <= 32'd0;
      ex_rs2_val_q       <= 32'd0;
      ex_imm_q           <= 32'd0;
      ex_rs1_q           <= 5'd0;
      ex_rs2_q           <= 5'd0;
      ex_rd_q            <= 5'd0;
      ex_alu_op_q        <= `ALU_ADD;
      ex_alu_src_a_pc_q  <= 1'b0;
      ex_alu_src_b_imm_q <= 1'b0;
      ex_is_branch_q     <= 1'b0;
      ex_is_jal_q        <= 1'b0;
      ex_is_jalr_q       <= 1'b0;
      ex_funct3_q        <= 3'd0;
      ex_mem_read_q      <= 1'b0;
      ex_mem_write_q     <= 1'b0;
      ex_mem_size_q      <= `MEM_WORD;
      ex_reg_write_q     <= 1'b0;
      ex_is_ecall_q      <= 1'b0;
      ex_is_ebreak_q     <= 1'b0;
      ex_is_mret_q       <= 1'b0;
      ex_is_csr_q        <= 1'b0;
      ex_csr_op_q        <= 3'd0;
      ex_csr_addr_q      <= 12'd0;
      ex_illegal_instr_q <= 1'b0;
    end else begin
      ex_valid_q         <= id_valid_q;
      ex_pc_q            <= id_pc_q;
      ex_pc_plus4_q      <= id_pc_plus4_q;
      ex_instr_q         <= id_instr_q;
      ex_rs1_val_q       <= id_rs1_rdata;
      ex_rs2_val_q       <= id_rs2_rdata;
      ex_imm_q           <= id_imm;
      ex_rs1_q           <= id_rs1;
      ex_rs2_q           <= id_rs2;
      ex_rd_q            <= id_rd;
      ex_alu_op_q        <= id_alu_op;
      ex_alu_src_a_pc_q  <= id_alu_src_a_pc;
      ex_alu_src_b_imm_q <= id_alu_src_b_imm;
      ex_is_branch_q     <= id_is_branch;
      ex_is_jal_q        <= id_is_jal;
      ex_is_jalr_q       <= id_is_jalr;
      ex_funct3_q        <= id_funct3;
      ex_mem_read_q      <= id_mem_read;
      ex_mem_write_q     <= id_mem_write;
      ex_mem_size_q      <= id_mem_size;
      ex_reg_write_q     <= id_reg_write;
      ex_is_ecall_q      <= id_is_ecall;
      ex_is_ebreak_q     <= id_is_ebreak;
      ex_is_mret_q       <= id_is_mret;
      ex_is_csr_q        <= id_is_csr;
      ex_csr_op_q        <= id_csr_op;
      ex_csr_addr_q      <= id_csr_addr;
      ex_illegal_instr_q <= id_illegal_instr;
    end
  end

  riscv_forwarding_unit u_forwarding_unit (
    .rs1_ex        (ex_rs1_q),
    .rs2_ex        (ex_rs2_q),
    .ex_valid      (ex_valid_q),
    .rd_mem        (mem_rd_q),
    .reg_write_mem (mem_reg_write_q && !mem_has_exc),
    .mem_valid     (mem_valid_q),
    .rd_wb         (wb_rd_q),
    .reg_write_wb  (wb_reg_write_q),
    .wb_valid      (wb_valid_q),
    .fwd_a_sel     (fwd_a_sel),
    .fwd_b_sel     (fwd_b_sel)
  );

  wire [31:0] mem_fwd_val;
  reg  [31:0] ex_rs1_fwd;
  reg  [31:0] ex_rs2_fwd;
  wire [31:0] ex_alu_op_a;
  wire [31:0] ex_alu_op_b;
  wire [31:0] ex_alu_res;
  wire        ex_raw_br_taken;
  wire        ex_raw_br_misaligned;

  assign mem_fwd_val = mem_is_csr_q ? csr_rdata : (mem_is_link_q ? mem_pc_plus4_q : mem_alu_res_q);

  always @(*) begin
    case (fwd_a_sel)
      `FWD_MEM: ex_rs1_fwd = mem_fwd_val;
      `FWD_WB:  ex_rs1_fwd = wb_wdata_q;
      default:  ex_rs1_fwd = ex_rs1_val_q;
    endcase

    case (fwd_b_sel)
      `FWD_MEM: ex_rs2_fwd = mem_fwd_val;
      `FWD_WB:  ex_rs2_fwd = wb_wdata_q;
      default:  ex_rs2_fwd = ex_rs2_val_q;
    endcase
  end

  assign ex_alu_op_a = ex_alu_src_a_pc_q  ? ex_pc_q  : ex_rs1_fwd;
  assign ex_alu_op_b = ex_alu_src_b_imm_q ? ex_imm_q : ex_rs2_fwd;

  riscv_alu u_alu (
    .op_a          (ex_alu_op_a),
    .op_b          (ex_alu_op_b),
    .alu_op        (ex_alu_op_q),
    .br_lhs        (ex_rs1_fwd),
    .br_rhs        (ex_rs2_fwd),
    .funct3        (ex_funct3_q),
    .is_branch     (ex_is_branch_q),
    .is_jal        (ex_is_jal_q),
    .is_jalr       (ex_is_jalr_q),
    .pc_ex         (ex_pc_q),
    .imm_ex        (ex_imm_q),
    .alu_res       (ex_alu_res),
    .br_taken      (ex_raw_br_taken),
    .br_target     (ex_branch_target),
    .br_misaligned (ex_raw_br_misaligned)
  );

  assign ex_branch_taken  = ex_valid_q && ex_raw_br_taken;
  assign ex_br_misaligned = ex_valid_q && ex_raw_br_misaligned;

  // ================= STAGE 5: MEM (Data Memory, CSRs & Trap Priority) =================
  always @(posedge clk or negedge rst_n) begin
    if (!rst_n || halt_req || flush_mem) begin
      mem_valid_q         <= 1'b0;
      mem_pc_q            <= 32'd0;
      mem_pc_plus4_q      <= 32'd0;
      mem_instr_q         <= 32'h00000013;
      mem_alu_res_q       <= 32'd0;
      mem_store_data_q    <= 32'd0;
      mem_rd_q            <= 5'd0;
      mem_mem_read_q      <= 1'b0;
      mem_mem_write_q     <= 1'b0;
      mem_mem_size_q      <= `MEM_WORD;
      mem_reg_write_q     <= 1'b0;
      mem_is_link_q       <= 1'b0;
      mem_is_ecall_q      <= 1'b0;
      mem_is_ebreak_q     <= 1'b0;
      mem_is_mret_q       <= 1'b0;
      mem_is_csr_q        <= 1'b0;
      mem_csr_op_q        <= 3'd0;
      mem_csr_addr_q      <= 12'd0;
      mem_csr_wdata_q     <= 32'd0;
      mem_csr_zimm_q      <= 32'd0;
      mem_illegal_instr_q <= 1'b0;
      mem_br_misaligned_q <= 1'b0;
      mem_bad_target_q    <= 32'd0;
    end else begin
      mem_valid_q         <= ex_valid_q;
      mem_pc_q            <= ex_pc_q;
      mem_pc_plus4_q      <= ex_pc_plus4_q;
      mem_instr_q         <= ex_instr_q;
      mem_alu_res_q       <= ex_alu_res;
      mem_store_data_q    <= ex_rs2_fwd;
      mem_rd_q            <= ex_rd_q;
      mem_mem_read_q      <= ex_mem_read_q;
      mem_mem_write_q     <= ex_mem_write_q;
      mem_mem_size_q      <= ex_mem_size_q;
      mem_reg_write_q     <= ex_reg_write_q;
      mem_is_link_q       <= (ex_is_jal_q || ex_is_jalr_q);
      mem_is_ecall_q      <= ex_is_ecall_q;
      mem_is_ebreak_q     <= ex_is_ebreak_q;
      mem_is_mret_q       <= ex_is_mret_q;
      mem_is_csr_q        <= ex_is_csr_q;
      mem_csr_op_q        <= ex_csr_op_q;
      mem_csr_addr_q      <= ex_csr_addr_q;
      mem_csr_wdata_q     <= ex_rs1_fwd;
      mem_csr_zimm_q      <= ex_imm_q;
      mem_illegal_instr_q <= ex_illegal_instr_q;
      mem_br_misaligned_q <= ex_br_misaligned;
      mem_bad_target_q    <= ex_branch_target;
    end
  end

  wire mem_addr_misaligned;
  wire mem_load_misaligned;
  wire mem_store_misaligned;

  assign mem_addr_misaligned =
    ((mem_mem_size_q == `MEM_HALF || mem_mem_size_q == `MEM_HALFU) && (mem_alu_res_q[0] != 1'b0)) ||
    ((mem_mem_size_q == `MEM_WORD) && (mem_alu_res_q[1:0] != 2'b00));
  assign mem_load_misaligned  = mem_mem_read_q && mem_addr_misaligned;
  assign mem_store_misaligned = mem_mem_write_q && mem_addr_misaligned;

  riscv_csr_trap u_csr_trap (
    .clk                  (clk),
    .rst_n                (rst_n),
    .halted               (halted),
    .irq_ext              (irq_ext),
    .irq_timer            (irq_timer),
    .irq_sw               (irq_sw),
    .mem_valid            (mem_valid_q),
    .mem_pc               (mem_pc_q),
    .mem_instr            (mem_instr_q),
    .mem_is_csr           (mem_is_csr_q),
    .mem_csr_op           (mem_csr_op_q),
    .mem_csr_addr         (mem_csr_addr_q),
    .mem_csr_wdata_rs1    (mem_csr_wdata_q),
    .mem_csr_zimm         (mem_csr_zimm_q),
    .mem_is_mret          (mem_is_mret_q),
    .mem_is_ecall         (mem_is_ecall_q),
    .mem_is_ebreak        (mem_is_ebreak_q),
    .mem_illegal_instr    (mem_illegal_instr_q),
    .mem_br_misaligned    (mem_br_misaligned_q),
    .mem_bad_target       (mem_bad_target_q),
    .mem_load_misaligned  (mem_load_misaligned),
    .mem_store_misaligned (mem_store_misaligned),
    .mem_dmem_addr        (mem_alu_res_q),
    .mcycle_in            (mcycle_cnt),
    .minstret_in          (minstret_cnt),
    .csr_rdata            (csr_rdata),
    .mem_has_exc          (mem_has_exc),
    .irq_taken_mem        (irq_taken_mem),
    .trap_taken           (trap_taken),
    .mret_taken           (mret_taken),
    .trap_or_mret_taken   (trap_or_mret_taken),
    .trap_target          (trap_target),
    .trap_cause_now       (trap_cause_now),
    .halt_ecall_legacy    (halt_ecall_legacy),
    .csr_mstatus_o        (csr_mstatus_o),
    .csr_mie_o            (csr_mie_o),
    .csr_mtvec_o          (csr_mtvec_o),
    .csr_mscratch_o       (csr_mscratch_o),
    .csr_mepc_o           (csr_mepc_o),
    .csr_mcause_o         (csr_mcause_o),
    .csr_mtval_o          (csr_mtval_o),
    .csr_mip_o            (csr_mip_o),
    .trap_cnt             (trap_cnt),
    .mret_cnt             (mret_cnt)
  );

  // Suppress memory side effects if MEM instruction faults or yields to an interrupt
  assign dmem_addr  = mem_alu_res_q;
  assign dmem_wdata = mem_store_data_q;
  assign dmem_read  = !halted && !mmio_halt_in && mem_valid_q && mem_mem_read_q && !trap_taken;
  assign dmem_write = !halted && !mmio_halt_in && mem_valid_q && mem_mem_write_q && !trap_taken;
  assign dmem_size  = mem_mem_size_q;

  assign trap_valid_o = trap_taken;
  assign trap_pc_o    = mem_pc_q;
  assign trap_cause_o = trap_cause_now;

  // ================= STAGE 6: WB (Writeback & Retire) =================
  reg [31:0] mem_wb_mux;
  always @(*) begin
    if (mem_is_csr_q) begin
      mem_wb_mux = csr_rdata;
    end else if (mem_mem_read_q) begin
      mem_wb_mux = dmem_rdata;
    end else if (mem_is_link_q) begin
      mem_wb_mux = mem_pc_plus4_q;
    end else begin
      mem_wb_mux = mem_alu_res_q;
    end
  end

  wire mem_commits;
  assign mem_commits = mem_valid_q && !trap_taken;

  always @(posedge clk or negedge rst_n) begin
    if (!rst_n || halted || mmio_halt_in) begin
      wb_valid_q     <= 1'b0;
      wb_pc_q        <= 32'd0;
      wb_instr_q     <= 32'h00000013;
      wb_wdata_q     <= 32'd0;
      wb_rd_q        <= 5'd0;
      wb_reg_write_q <= 1'b0;
      wb_is_mret_q   <= 1'b0;
    end else begin
      wb_valid_q     <= mem_commits;
      wb_pc_q        <= mem_pc_q;
      wb_instr_q     <= mem_instr_q;
      wb_wdata_q     <= mem_wb_mux;
      wb_rd_q        <= mem_rd_q;
      wb_reg_write_q <= mem_reg_write_q;
      wb_is_mret_q   <= mret_taken;
    end
  end

  assign retire_valid     = wb_valid_q;
  assign retire_pc        = wb_pc_q;
  assign retire_instr     = wb_instr_q;
  assign retire_rd        = wb_rd_q;
  assign retire_wdata     = wb_wdata_q;
  assign retire_reg_write = wb_reg_write_q;
  assign mret_retired_o   = wb_valid_q && wb_is_mret_q;

  // Performance & Hazard Observability Counters
  always @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      halted           <= 1'b0;
      mcycle_cnt       <= 32'd0;
      minstret_cnt     <= 32'd0;
      hazard_stall_cnt <= 32'd0;
      branch_flush_cnt <= 32'd0;
      fwd_mem_cnt      <= 32'd0;
      fwd_wb_cnt       <= 32'd0;
    end else if (!halted) begin
      mcycle_cnt <= mcycle_cnt + 32'd1;
      if (wb_valid_q) begin
        minstret_cnt <= minstret_cnt + 32'd1;
      end
      if (mmio_halt_in || halt_ecall_legacy) begin
        halted <= 1'b1;
      end
      if (load_use_hazard && !ex_branch_taken && !trap_or_mret_taken) begin
        hazard_stall_cnt <= hazard_stall_cnt + 32'd1;
      end
      if (ex_branch_taken && !trap_or_mret_taken) begin
        branch_flush_cnt <= branch_flush_cnt + 32'd1;
      end
      if (ex_valid_q && !trap_or_mret_taken && ((fwd_a_sel == `FWD_MEM) || (fwd_b_sel == `FWD_MEM))) begin
        fwd_mem_cnt <= fwd_mem_cnt + 32'd1;
      end
      if (ex_valid_q && !trap_or_mret_taken && ((fwd_a_sel == `FWD_WB) || (fwd_b_sel == `FWD_WB))) begin
        fwd_wb_cnt <= fwd_wb_cnt + 32'd1;
      end
    end
  end
endmodule
