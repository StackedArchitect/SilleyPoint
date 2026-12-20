`timescale 1ns/1ps

module riscv_soc_top #(
  parameter IMEM_WORDS = 1024,
  parameter DMEM_WORDS = 1024,
  parameter HEX_FILE = "mem/hazard_suite.hex"
) (
  input         clk,
  input         rst_n,
  input         irq_ext,
  input         irq_timer,
  input         irq_sw,
  input         ext_imem_we,
  input  [31:0] ext_imem_waddr,
  input  [31:0] ext_imem_wdata,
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
  output        halted,
  output        mmio_sig_valid,
  output [31:0] mmio_sig_data,
  output [31:0] mmio_exit_code,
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
  output [31:0] mcycle_cnt,
  output [31:0] minstret_cnt,
  output [31:0] hazard_stall_cnt,
  output [31:0] branch_flush_cnt,
  output [31:0] fwd_mem_cnt,
  output [31:0] fwd_wb_cnt,
  output [31:0] dbg_x10_a0,
  output [31:0] dbg_x11_a1,
  output [31:0] dbg_x12_a2
);
  wire [31:0] imem_addr;
  wire        imem_stall;
  wire [31:0] imem_rdata;
  wire [31:0] dmem_addr;
  wire [31:0] dmem_wdata;
  wire        dmem_read;
  wire        dmem_write;
  wire [2:0]  dmem_size;
  wire [31:0] dmem_rdata;
  wire        mmio_halt;

  riscv_imem #(
    .WORDS    (IMEM_WORDS),
    .HEX_FILE (HEX_FILE)
  ) u_imem (
    .clk       (clk),
    .stall_if2 (imem_stall),
    .addr      (imem_addr),
    .rdata     (imem_rdata),
    .ext_we    (ext_imem_we),
    .ext_waddr (ext_imem_waddr),
    .ext_wdata (ext_imem_wdata)
  );

  riscv_dmem #(
    .WORDS (DMEM_WORDS)
  ) u_dmem (
    .clk            (clk),
    .rst_n          (rst_n),
    .addr           (dmem_addr),
    .wdata          (dmem_wdata),
    .mem_read       (dmem_read),
    .mem_write      (dmem_write),
    .mem_size       (dmem_size),
    .rdata          (dmem_rdata),
    .mmio_sig_valid (mmio_sig_valid),
    .mmio_sig_data  (mmio_sig_data),
    .mmio_halt      (mmio_halt),
    .mmio_exit_code (mmio_exit_code)
  );

  riscv_core_6stage u_core (
    .clk              (clk),
    .rst_n            (rst_n),
    .irq_ext          (irq_ext),
    .irq_timer        (irq_timer),
    .irq_sw           (irq_sw),
    .mmio_halt_in     (mmio_halt),
    .imem_addr        (imem_addr),
    .imem_stall       (imem_stall),
    .imem_rdata       (imem_rdata),
    .dmem_addr        (dmem_addr),
    .dmem_wdata       (dmem_wdata),
    .dmem_read        (dmem_read),
    .dmem_write       (dmem_write),
    .dmem_size        (dmem_size),
    .dmem_rdata       (dmem_rdata),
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
endmodule
