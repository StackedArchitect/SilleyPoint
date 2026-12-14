`timescale 1ns/1ps

module riscv_alu import riscv_pkg::*; (
  input  logic [31:0] op_a,
  input  logic [31:0] op_b,
  input  alu_op_e     alu_op,
  input  logic [31:0] br_lhs,
  input  logic [31:0] br_rhs,
  input  logic [2:0]  funct3,
  input  logic        is_branch,
  input  logic        is_jal,
  input  logic        is_jalr,
  input  logic [31:0] pc_ex,
  input  logic [31:0] imm_ex,
  output logic [31:0] alu_res,
  output logic        br_taken,
  output logic [31:0] br_target
);
  always_comb begin
    unique case (alu_op)
      ALU_ADD:    alu_res = op_a + op_b;
      ALU_SUB:    alu_res = op_a - op_b;
      ALU_SLL:    alu_res = op_a << op_b[4:0];
      ALU_SLT:    alu_res = ($signed(op_a) < $signed(op_b)) ? 32'd1 : 32'd0;
      ALU_SLTU:   alu_res = (op_a < op_b) ? 32'd1 : 32'd0;
      ALU_XOR:    alu_res = op_a ^ op_b;
      ALU_SRL:    alu_res = op_a >> op_b[4:0];
      ALU_SRA:    alu_res = $unsigned($signed(op_a) >>> op_b[4:0]);
      ALU_OR:     alu_res = op_a | op_b;
      ALU_AND:    alu_res = op_a & op_b;
      ALU_PASS_B: alu_res = op_b;
      default:    alu_res = 32'd0;
    endcase
  end

  logic cond_met;
  always_comb begin
    unique case (funct3)
      3'b000:  cond_met = (br_lhs == br_rhs);                    // BEQ
      3'b001:  cond_met = (br_lhs != br_rhs);                    // BNE
      3'b100:  cond_met = ($signed(br_lhs) < $signed(br_rhs));   // BLT
      3'b101:  cond_met = ($signed(br_lhs) >= $signed(br_rhs));  // BGE
      3'b110:  cond_met = (br_lhs < br_rhs);                     // BLTU
      3'b111:  cond_met = (br_lhs >= br_rhs);                    // BGEU
      default: cond_met = 1'b0;
    endcase
  end

  assign br_taken  = is_jal || is_jalr || (is_branch && cond_met);
  assign br_target = is_jalr ? ((br_lhs + imm_ex) & 32'hFFFF_FFFE) : (pc_ex + imm_ex);
endmodule
