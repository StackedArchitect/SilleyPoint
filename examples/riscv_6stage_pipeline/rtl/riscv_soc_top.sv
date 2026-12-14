`timescale 1ns/1ps

module riscv_soc_top import riscv_pkg::*; #(
  parameter int IMEM_WORDS = 1024,
  parameter int DMEM_WORDS = 1024,
  parameter string HEX_FILE = "mem/hazard_suite.hex"
) (
  input  logic        clk,
  input  logic        rst_n,
  output logic        retire_valid,
  output logic [31:0] retire_pc,
  output logic [31:0] retire_instr,
  output logic [4:0]  retire_rd,
  output logic [31:0] retire_wdata,
  output logic        halted_ecall,
  output logic        mmio_sig_valid,
  output logic [31:0] mmio_sig_data,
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
  logic [31:0] imem_addr;
  logic        imem_stall;
  logic [31:0] imem_rdata;
  logic [31:0] dmem_addr;
  logic [31:0] dmem_wdata;
  logic        dmem_read;
  logic        dmem_write;
  mem_size_e   dmem_size;
  logic [31:0] dmem_rdata;

  riscv_imem #(
    .WORDS    (IMEM_WORDS),
    .HEX_FILE (HEX_FILE)
  ) u_imem (
    .clk       (clk),
    .stall_if2 (imem_stall),
    .addr      (imem_addr),
    .rdata     (imem_rdata)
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
    .mmio_sig_data  (mmio_sig_data)
  );

  riscv_core_6stage u_core (
    .clk              (clk),
    .rst_n            (rst_n),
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
    .halted_ecall     (halted_ecall),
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
