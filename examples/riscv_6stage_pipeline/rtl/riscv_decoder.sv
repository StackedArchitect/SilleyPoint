`timescale 1ns/1ps

module riscv_decoder import riscv_pkg::*; (
  input  logic [31:0] instr,
  output logic [4:0]  rs1,
  output logic [4:0]  rs2,
  output logic [4:0]  rd,
  output logic [2:0]  funct3,
  output logic        rs1_used,
  output logic        rs2_used,
  output logic [31:0] imm,
  output alu_op_e     alu_op,
  output logic        alu_src_a_pc,
  output logic        alu_src_b_imm,
  output logic        is_branch,
  output logic        is_jal,
  output logic        is_jalr,
  output logic        mem_read,
  output logic        mem_write,
  output mem_size_e   mem_size,
  output logic        reg_write,
  output logic        is_ecall
);
  opcode_e opcode;
  logic [6:0] funct7;

  assign opcode = opcode_e'(instr[6:0]);
  assign rd     = instr[11:7];
  assign funct3 = instr[14:12];
  assign rs1    = instr[19:15];
  assign rs2    = instr[24:20];
  assign funct7 = instr[31:25];

  logic [31:0] imm_i;
  logic [31:0] imm_s;
  logic [31:0] imm_b;
  logic [31:0] imm_u;
  logic [31:0] imm_j;

  assign imm_i = {{20{instr[31]}}, instr[31:20]};
  assign imm_s = {{20{instr[31]}}, instr[31:25], instr[11:7]};
  assign imm_b = {{19{instr[31]}}, instr[31], instr[7], instr[30:25], instr[11:8], 1'b0};
  assign imm_u = {instr[31:12], 12'd0};
  assign imm_j = {{11{instr[31]}}, instr[31], instr[19:12], instr[20], instr[30:21], 1'b0};

  always_comb begin
    rs1_used      = 1'b0;
    rs2_used      = 1'b0;
    imm           = 32'd0;
    alu_op        = ALU_ADD;
    alu_src_a_pc  = 1'b0;
    alu_src_b_imm = 1'b0;
    is_branch     = 1'b0;
    is_jal        = 1'b0;
    is_jalr       = 1'b0;
    mem_read      = 1'b0;
    mem_write     = 1'b0;
    mem_size      = MEM_WORD;
    reg_write     = 1'b0;
    is_ecall      = 1'b0;

    case (opcode)
      OPC_LUI: begin
        imm           = imm_u;
        alu_op        = ALU_PASS_B;
        alu_src_b_imm = 1'b1;
        reg_write     = (rd != 5'd0);
      end

      OPC_AUIPC: begin
        imm           = imm_u;
        alu_op        = ALU_ADD;
        alu_src_a_pc  = 1'b1;
        alu_src_b_imm = 1'b1;
        reg_write     = (rd != 5'd0);
      end

      OPC_JAL: begin
        imm           = imm_j;
        is_jal        = 1'b1;
        reg_write     = (rd != 5'd0);
      end

      OPC_JALR: begin
        rs1_used      = 1'b1;
        imm           = imm_i;
        is_jalr       = 1'b1;
        reg_write     = (rd != 5'd0);
      end

      OPC_BRANCH: begin
        rs1_used      = 1'b1;
        rs2_used      = 1'b1;
        imm           = imm_b;
        is_branch     = 1'b1;
      end

      OPC_LOAD: begin
        rs1_used      = 1'b1;
        imm           = imm_i;
        alu_op        = ALU_ADD;
        alu_src_b_imm = 1'b1;
        mem_read      = 1'b1;
        mem_size      = mem_size_e'(funct3);
        reg_write     = (rd != 5'd0);
      end

      OPC_STORE: begin
        rs1_used      = 1'b1;
        rs2_used      = 1'b1;
        imm           = imm_s;
        alu_op        = ALU_ADD;
        alu_src_b_imm = 1'b1;
        mem_write     = 1'b1;
        mem_size      = mem_size_e'(funct3);
      end

      OPC_OPIMM: begin
        rs1_used      = 1'b1;
        imm           = imm_i;
        alu_src_b_imm = 1'b1;
        reg_write     = (rd != 5'd0);
        case (funct3)
          3'b000: alu_op = ALU_ADD;
          3'b010: alu_op = ALU_SLT;
          3'b011: alu_op = ALU_SLTU;
          3'b100: alu_op = ALU_XOR;
          3'b110: alu_op = ALU_OR;
          3'b111: alu_op = ALU_AND;
          3'b001: alu_op = ALU_SLL;
          3'b101: alu_op = funct7[5] ? ALU_SRA : ALU_SRL;
          default: alu_op = ALU_ADD;
        endcase
      end

      OPC_OP: begin
        rs1_used      = 1'b1;
        rs2_used      = 1'b1;
        reg_write     = (rd != 5'd0);
        case (funct3)
          3'b000: alu_op = funct7[5] ? ALU_SUB : ALU_ADD;
          3'b001: alu_op = ALU_SLL;
          3'b010: alu_op = ALU_SLT;
          3'b011: alu_op = ALU_SLTU;
          3'b100: alu_op = ALU_XOR;
          3'b101: alu_op = funct7[5] ? ALU_SRA : ALU_SRL;
          3'b110: alu_op = ALU_OR;
          3'b111: alu_op = ALU_AND;
          default: alu_op = ALU_ADD;
        endcase
      end

      OPC_SYSTEM: begin
        if (instr == 32'h0000_0073) begin
          is_ecall = 1'b1;
        end
      end

      default: begin
        // Treat unknown/NOP cleanly as harmless bubble
      end
    endcase
  end
endmodule
