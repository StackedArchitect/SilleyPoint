`timescale 1ns/1ps
`include "riscv_defines.vh"

module riscv_forwarding_unit (
  input  [4:0]     rs1_ex,
  input  [4:0]     rs2_ex,
  input            ex_valid,
  input  [4:0]     rd_mem,
  input            reg_write_mem,
  input            mem_valid,
  input  [4:0]     rd_wb,
  input            reg_write_wb,
  input  wb_valid,
  output reg [1:0] fwd_a_sel,
  output reg [1:0] fwd_b_sel
);
  always @(*) begin
    fwd_a_sel = `FWD_NONE;
    if (ex_valid && (rs1_ex != 5'd0)) begin
      if (mem_valid && reg_write_mem && (rd_mem != 5'd0) && (rd_mem == rs1_ex)) begin
        fwd_a_sel = `FWD_MEM;
      end else if (wb_valid && reg_write_wb && (rd_wb != 5'd0) && (rd_wb == rs1_ex)) begin
        fwd_a_sel = `FWD_WB;
      end
    end

    fwd_b_sel = `FWD_NONE;
    if (ex_valid && (rs2_ex != 5'd0)) begin
      if (mem_valid && reg_write_mem && (rd_mem != 5'd0) && (rd_mem == rs2_ex)) begin
        fwd_b_sel = `FWD_MEM;
      end else if (wb_valid && reg_write_wb && (rd_wb != 5'd0) && (rd_wb == rs2_ex)) begin
        fwd_b_sel = `FWD_WB;
      end
    end
  end
endmodule
