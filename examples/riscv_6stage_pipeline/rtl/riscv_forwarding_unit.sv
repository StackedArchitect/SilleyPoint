`timescale 1ns/1ps

module riscv_forwarding_unit import riscv_pkg::*; (
  input  logic [4:0] rs1_ex,
  input  logic [4:0] rs2_ex,
  input  logic       ex_valid,
  input  logic [4:0] rd_mem,
  input  logic       reg_write_mem,
  input  logic       mem_valid,
  input  logic [4:0] rd_wb,
  input  logic       reg_write_wb,
  input  logic       wb_valid,
  output fwd_sel_e   fwd_a_sel,
  output fwd_sel_e   fwd_b_sel
);
  // Priority: MEM->EX (distance 1, newest in-flight) > WB->EX (distance 2) > ID/EX register
  always_comb begin
    fwd_a_sel = FWD_NONE;
    if (ex_valid && (rs1_ex != 5'd0)) begin
      if (mem_valid && reg_write_mem && (rd_mem != 5'd0) && (rd_mem == rs1_ex)) begin
        fwd_a_sel = FWD_MEM;
      end else if (wb_valid && reg_write_wb && (rd_wb != 5'd0) && (rd_wb == rs1_ex)) begin
        fwd_a_sel = FWD_WB;
      end
    end

    fwd_b_sel = FWD_NONE;
    if (ex_valid && (rs2_ex != 5'd0)) begin
      if (mem_valid && reg_write_mem && (rd_mem != 5'd0) && (rd_mem == rs2_ex)) begin
        fwd_b_sel = FWD_MEM;
      end else if (wb_valid && reg_write_wb && (rd_wb != 5'd0) && (rd_wb == rs2_ex)) begin
        fwd_b_sel = FWD_WB;
      end
    end
  end
endmodule
