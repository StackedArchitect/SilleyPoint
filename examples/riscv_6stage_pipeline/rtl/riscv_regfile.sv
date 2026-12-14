`timescale 1ns/1ps

module riscv_regfile (
  input  logic        clk,
  input  logic        rst_n,
  input  logic [4:0]  raddr1,
  input  logic [4:0]  raddr2,
  output logic [31:0] rdata1,
  output logic [31:0] rdata2,
  input  logic        we,
  input  logic [4:0]  waddr,
  input  logic [31:0] wdata,
  output logic [31:0] dbg_x10_a0,
  output logic [31:0] dbg_x11_a1,
  output logic [31:0] dbg_x12_a2
);
  // Architectural register file x0..x31
  logic [31:0] regs [0:31];

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int i = 0; i < 32; i++) begin
        regs[i] = 32'd0;
      end
    end else if (we && (waddr != 5'd0)) begin
      regs[waddr] <= wdata;
    end
  end

  // Combinational read with same-cycle WB->ID bypass (dist=3 hazard resolution)
  always_comb begin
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
