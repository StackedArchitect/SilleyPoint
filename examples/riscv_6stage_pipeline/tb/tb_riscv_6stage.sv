`timescale 1ns/1ps

module tb_riscv_6stage;
  logic        clk = 1'b0;
  logic        rst_n = 1'b0;

  logic        retire_valid;
  logic [31:0] retire_pc;
  logic [31:0] retire_instr;
  logic [4:0]  retire_rd;
  logic [31:0] retire_wdata;
  logic        halted_ecall;
  logic        mmio_sig_valid;
  logic [31:0] mmio_sig_data;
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

  riscv_soc_top u_dut (
    .clk              (clk),
    .rst_n            (rst_n),
    .retire_valid     (retire_valid),
    .retire_pc        (retire_pc),
    .retire_instr     (retire_instr),
    .retire_rd        (retire_rd),
    .retire_wdata     (retire_wdata),
    .halted_ecall     (halted_ecall),
    .mmio_sig_valid   (mmio_sig_valid),
    .mmio_sig_data    (mmio_sig_data),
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

  int cycles = 0;

  initial begin
    repeat (4) @(posedge clk);
    @(negedge clk);
    rst_n = 1'b1;

    while (!halted_ecall && cycles < 400) begin
      @(posedge clk);
      cycles++;
    end

    if (!halted_ecall) begin
      $fatal(1, "[FAIL] Core did not reach ECALL halt within 400 cycles (last retire_pc=0x%08x)", retire_pc);
    end
    $display("[PASS] core_halted_at_ecall @ %0t (cycles=%0d, minstret=%0d)", $time, mcycle_cnt, minstret_cnt);

    if (!mmio_sig_valid || mmio_sig_data !== 32'hCAFE_BEEF) begin
      $fatal(1, "[FAIL] MMIO signature mismatch: valid=%b data=0x%08x (expected 0xCAFEBEEF)", mmio_sig_valid, mmio_sig_data);
    end
    $display("[PASS] hazard_and_forwarding_program_passed (sig=0x%08x) @ %0t", mmio_sig_data, $time);

    if (hazard_stall_cnt < 32'd2 || branch_flush_cnt == 32'd0 || fwd_mem_cnt == 32'd0 || fwd_wb_cnt == 32'd0) begin
      $fatal(1, "[FAIL] Expected forwarding & hazard events did not trigger: stalls=%0d flushes=%0d fwd_mem=%0d fwd_wb=%0d",
             hazard_stall_cnt, branch_flush_cnt, fwd_mem_cnt, fwd_wb_cnt);
    end
    $display("[PASS] pipeline_events_verified (stalls=%0d flushes=%0d fwd_mem=%0d fwd_wb=%0d) @ %0t",
             hazard_stall_cnt, branch_flush_cnt, fwd_mem_cnt, fwd_wb_cnt, $time);

    if (dbg_x10_a0 !== 32'hCAFE_BEEF || dbg_x11_a1 !== 32'd85 || dbg_x12_a2 !== 32'd15) begin
      $fatal(1, "[FAIL] Final register state mismatch: a0=0x%08x a1=%0d a2=%0d", dbg_x10_a0, dbg_x11_a1, dbg_x12_a2);
    end
    $display("[PASS] final_registers_verified (a0=0x%08x a1=%0d a2=%0d) @ %0t", dbg_x10_a0, dbg_x11_a1, dbg_x12_a2, $time);

    $finish;
  end
endmodule
