`timescale 1ns/1ps
`include "riscv_defines.vh"

module riscv_alu (
  input  [31:0] op_a,
  input  [31:0] op_b,
  input  [3:0]  alu_op,
  input  [31:0] br_lhs,
  input  [31:0] br_rhs,
  input  [2:0]  funct3,
  input         is_branch,
  input         is_jal,
  input         is_jalr,
  input  [31:0] pc_ex,
  input  [31:0] imm_ex,
  output reg [31:0] alu_res,
  output        br_taken,
  output [31:0] br_target,
  output        br_misaligned
);
  always @(*) begin
    case (alu_op)
      `ALU_ADD:    alu_res = op_a + op_b;
      `ALU_SUB:    alu_res = op_a - op_b;
      `ALU_SLL:    alu_res = op_a << op_b[4:0];
      `ALU_SLT:    alu_res = ($signed(op_a) < $signed(op_b)) ? 32'd1 : 32'd0;
      `ALU_SLTU:   alu_res = (op_a < op_b) ? 32'd1 : 32'd0;
      `ALU_XOR:    alu_res = op_a ^ op_b;
      `ALU_SRL:    alu_res = op_a >> op_b[4:0];
      `ALU_SRA:    alu_res = $unsigned($signed(op_a) >>> op_b[4:0]);
      `ALU_OR:     alu_res = op_a | op_b;
      `ALU_AND:    alu_res = op_a & op_b;
      default:     alu_res = op_b; // Includes ALU_PASS_B (LUI) without dead branch
    endcase
  end

  reg cond_met;
  always @(*) begin
    case (funct3)
      3'b000:  cond_met = (br_lhs == br_rhs);
      3'b001:  cond_met = (br_lhs != br_rhs);
      3'b100:  cond_met = ($signed(br_lhs) < $signed(br_rhs));
      3'b101:  cond_met = ($signed(br_lhs) >= $signed(br_rhs));
      3'b110:  cond_met = (br_lhs < br_rhs);
      3'b111:  cond_met = (br_lhs >= br_rhs);
      default: cond_met = 1'b0;
    endcase
  end

  wire [31:0] target_calc;
  assign target_calc   = is_jalr ? ((br_lhs + imm_ex) & 32'hFFFFFFFE) : (pc_ex + imm_ex);
  assign br_taken      = is_jal || is_jalr || (is_branch && cond_met);
  assign br_misaligned = br_taken && (target_calc[1:0] != 2'b00);
  assign br_target     = target_calc;
endmodule
