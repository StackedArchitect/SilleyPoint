`timescale 1ns/1ps

module riscv_regfile (
  input         clk,
  input         rst_n,
  input  [4:0]  raddr1,
  input  [4:0]  raddr2,
  output reg [31:0] rdata1,
  output reg [31:0] rdata2,
  input         we,
  input  [4:0]  waddr,
  input  [31:0] wdata,
  output [31:0] dbg_x10_a0,
  output [31:0] dbg_x11_a1,
  output [31:0] dbg_x12_a2
);
  reg [31:0] regs [0:31];
  integer i;

  always @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      /* verilator lint_off BLKSEQ */
      for (i = 0; i < 32; i = i + 1) begin
        regs[i] = 32'd0;
      end
      /* verilator lint_on BLKSEQ */
    end else if (we && (waddr != 5'd0)) begin
      regs[waddr] <= wdata;
    end
  end

  // Combinational read with same-cycle WB->ID bypass
  always @(*) begin
    if (raddr1 == 5'd0) begin
      rdata1 = 32'd0;
    end else if (we && (waddr == raddr1)) begin
      rdata1 = wdata;
    end else begin
      rdata1 = regs[raddr1];
    end

    if (raddr2 == 5'd0) begin
      rdata2 = 32'd0;
    end else if (we && (waddr == raddr2)) begin
      rdata2 = wdata;
    end else begin
      rdata2 = regs[raddr2];
    end
  end

  assign dbg_x10_a0 = regs[10];
  assign dbg_x11_a1 = regs[11];
  assign dbg_x12_a2 = regs[12];
endmodule
