`timescale 1ns/1ps
`include "riscv_defines.vh"

module riscv_decoder (
  input  [31:0]     instr,
  output [4:0]      rs1,
  output [4:0]      rs2,
  output [4:0]      rd,
  output [2:0]      funct3,
  output reg        rs1_used,
  output reg        rs2_used,
  output reg [31:0] imm,
  output reg [3:0]  alu_op,
  output reg        alu_src_a_pc,
  output reg        alu_src_b_imm,
  output reg        is_branch,
  output reg        is_jal,
  output reg        is_jalr,
  output reg        mem_read,
  output reg        mem_write,
  output reg [2:0]  mem_size,
  output reg        reg_write,
  output reg        is_ecall,
  output reg        is_ebreak,
  output reg        is_mret,
  output reg        is_csr,
  output reg [2:0]  csr_op,
  output [11:0]     csr_addr,
  output reg        illegal_instr
);
  wire [6:0] opcode;
  wire [6:0] funct7;

  assign opcode   = instr[6:0];
  assign rd       = instr[11:7];
  assign funct3   = instr[14:12];
  assign rs1      = instr[19:15];
  assign rs2      = instr[24:20];
  assign funct7   = instr[31:25];
  assign csr_addr = instr[31:20];

  wire [31:0] imm_i;
  wire [31:0] imm_s;
  wire [31:0] imm_b;
  wire [31:0] imm_u;
  wire [31:0] imm_j;
  wire [31:0] imm_z;

  assign imm_i = {{20{instr[31]}}, instr[31:20]};
  assign imm_s = {{20{instr[31]}}, instr[31:25], instr[11:7]};
  assign imm_b = {{19{instr[31]}}, instr[31], instr[7], instr[30:25], instr[11:8], 1'b0};
  assign imm_u = {instr[31:12], 12'd0};
  assign imm_j = {{11{instr[31]}}, instr[31], instr[19:12], instr[20], instr[30:21], 1'b0};
  assign imm_z = {27'd0, instr[19:15]};

  always @(*) begin
    rs1_used      = 1'b0;
    rs2_used      = 1'b0;
    imm           = 32'd0;
    alu_op        = `ALU_ADD;
    alu_src_a_pc  = 1'b0;
    alu_src_b_imm = 1'b0;
    is_branch     = 1'b0;
    is_jal        = 1'b0;
    is_jalr       = 1'b0;
    mem_read      = 1'b0;
    mem_write     = 1'b0;
    mem_size      = `MEM_WORD;
    reg_write     = 1'b0;
    is_ecall      = 1'b0;
    is_ebreak     = 1'b0;
    is_mret       = 1'b0;
    is_csr        = 1'b0;
    csr_op        = 3'd0;
    illegal_instr = 1'b0;

    case (opcode)
      `OPC_LUI: begin
        imm           = imm_u;
        alu_op        = `ALU_PASS_B;
        alu_src_b_imm = 1'b1;
        reg_write     = (rd != 5'd0);
      end

      `OPC_AUIPC: begin
        imm           = imm_u;
        alu_op        = `ALU_ADD;
        alu_src_a_pc  = 1'b1;
        alu_src_b_imm = 1'b1;
        reg_write     = (rd != 5'd0);
      end

      `OPC_JAL: begin
        imm       = imm_j;
        is_jal    = 1'b1;
        reg_write = (rd != 5'd0);
      end

      `OPC_JALR: begin
        if (funct3 == 3'b000) begin
          rs1_used  = 1'b1;
          imm       = imm_i;
          is_jalr   = 1'b1;
          reg_write = (rd != 5'd0);
        end else begin
          illegal_instr = 1'b1;
        end
      end

      `OPC_BRANCH: begin
        rs1_used = 1'b1;
        rs2_used = 1'b1;
        imm      = imm_b;
        case (funct3)
          3'b000, 3'b001, 3'b100, 3'b101, 3'b110, 3'b111: begin
            is_branch = 1'b1;
          end
          default: begin
            illegal_instr = 1'b1;
          end
        endcase
      end

      `OPC_LOAD: begin
        rs1_used = 1'b1;
        imm      = imm_i;
        alu_op   = `ALU_ADD;
        alu_src_b_imm = 1'b1;
        mem_size = funct3;
        case (funct3)
          `MEM_BYTE, `MEM_HALF, `MEM_WORD, `MEM_BYTEU, `MEM_HALFU: begin
            mem_read  = 1'b1;
            reg_write = (rd != 5'd0);
          end
          default: begin
            illegal_instr = 1'b1;
          end
        endcase
      end

      `OPC_STORE: begin
        rs1_used = 1'b1;
        rs2_used = 1'b1;
        imm      = imm_s;
        alu_op   = `ALU_ADD;
        alu_src_b_imm = 1'b1;
        mem_size = funct3;
        case (funct3)
          `MEM_BYTE, `MEM_HALF, `MEM_WORD: begin
            mem_write = 1'b1;
          end
          default: begin
            illegal_instr = 1'b1;
          end
        endcase
      end

      `OPC_OPIMM: begin
        rs1_used      = 1'b1;
        imm           = imm_i;
        alu_src_b_imm = 1'b1;
        case (funct3)
          3'b000: begin alu_op = `ALU_ADD;  reg_write = (rd != 5'd0); end
          3'b010: begin alu_op = `ALU_SLT;  reg_write = (rd != 5'd0); end
          3'b011: begin alu_op = `ALU_SLTU; reg_write = (rd != 5'd0); end
          3'b100: begin alu_op = `ALU_XOR;  reg_write = (rd != 5'd0); end
          3'b110: begin alu_op = `ALU_OR;   reg_write = (rd != 5'd0); end
          3'b111: begin alu_op = `ALU_AND;  reg_write = (rd != 5'd0); end
          3'b001: begin
            if (funct7 == 7'b0000000) begin
              alu_op    = `ALU_SLL;
              reg_write = (rd != 5'd0);
            end else begin
              illegal_instr = 1'b1;
            end
          end
          3'b101: begin
            if (funct7 == 7'b0000000) begin
              alu_op    = `ALU_SRL;
              reg_write = (rd != 5'd0);
            end else if (funct7 == 7'b0100000) begin
              alu_op    = `ALU_SRA;
              reg_write = (rd != 5'd0);
            end else begin
              illegal_instr = 1'b1;
            end
          end
        endcase
      end

      `OPC_OP: begin
        rs1_used = 1'b1;
        rs2_used = 1'b1;
        case (funct3)
          3'b000: begin
            if (funct7 == 7'b0000000) begin
              alu_op    = `ALU_ADD;
              reg_write = (rd != 5'd0);
            end else if (funct7 == 7'b0100000) begin
              alu_op    = `ALU_SUB;
              reg_write = (rd != 5'd0);
            end else begin
              illegal_instr = 1'b1;
            end
          end
          3'b001: begin
            if (funct7 == 7'b0000000) begin alu_op = `ALU_SLL;  reg_write = (rd != 5'd0); end
            else illegal_instr = 1'b1;
          end
          3'b010: begin
            if (funct7 == 7'b0000000) begin alu_op = `ALU_SLT;  reg_write = (rd != 5'd0); end
            else illegal_instr = 1'b1;
          end
          3'b011: begin
            if (funct7 == 7'b0000000) begin alu_op = `ALU_SLTU; reg_write = (rd != 5'd0); end
            else illegal_instr = 1'b1;
          end
          3'b100: begin
            if (funct7 == 7'b0000000) begin alu_op = `ALU_XOR;  reg_write = (rd != 5'd0); end
            else illegal_instr = 1'b1;
          end
          3'b101: begin
            if (funct7 == 7'b0000000) begin alu_op = `ALU_SRL;  reg_write = (rd != 5'd0); end
            else if (funct7 == 7'b0100000) begin alu_op = `ALU_SRA; reg_write = (rd != 5'd0); end
            else illegal_instr = 1'b1;
          end
          3'b110: begin
            if (funct7 == 7'b0000000) begin alu_op = `ALU_OR;   reg_write = (rd != 5'd0); end
            else illegal_instr = 1'b1;
          end
          3'b111: begin
            if (funct7 == 7'b0000000) begin alu_op = `ALU_AND;  reg_write = (rd != 5'd0); end
            else illegal_instr = 1'b1;
          end
        endcase
      end

      `OPC_MISC: begin
        if (funct3 == 3'b000 || funct3 == 3'b001) begin
          // FENCE / FENCE.I execute in order without side effects
          alu_op = `ALU_ADD;
        end else begin
          illegal_instr = 1'b1;
        end
      end

      `OPC_SYSTEM: begin
        if (funct3 == 3'b000) begin
          if (instr == 32'h00000073) begin
            is_ecall = 1'b1;
          end else if (instr == 32'h00100073) begin
            is_ebreak = 1'b1;
          end else if (instr == 32'h30200073) begin
            is_mret = 1'b1;
          end else if (instr == 32'h10500073) begin
            alu_op = `ALU_ADD; // WFI treated as clean legal cycle yield
          end else begin
            illegal_instr = 1'b1;
          end
        end else if (funct3 == `CSR_RW || funct3 == `CSR_RS || funct3 == `CSR_RC) begin
          is_csr    = 1'b1;
          csr_op    = funct3;
          rs1_used  = 1'b1;
          reg_write = (rd != 5'd0);
        end else if (funct3 == `CSR_RWI || funct3 == `CSR_RSI || funct3 == `CSR_RCI) begin
          is_csr    = 1'b1;
          csr_op    = funct3;
          imm       = imm_z;
          reg_write = (rd != 5'd0);
        end else begin
          illegal_instr = 1'b1;
        end
      end

      default: begin
        illegal_instr = 1'b1;
      end
    endcase
  end
endmodule
