`timescale 1ns/1ps

module riscv_dmem import riscv_pkg::*; #(
  parameter int WORDS = 1024
) (
  input  logic        clk,
  input  logic        rst_n,
  input  logic [31:0] addr,
  input  logic [31:0] wdata,
  input  logic        mem_read,
  input  logic        mem_write,
  input  mem_size_e   mem_size,
  output logic [31:0] rdata,
  output logic        mmio_sig_valid,
  output logic [31:0] mmio_sig_data
);
  logic [31:0] mem [0:WORDS-1];

  logic [$clog2(WORDS)-1:0] word_idx;
  logic [1:0]               byte_off;
  logic                     is_mmio;

  assign word_idx = addr[$clog2(WORDS)+1:2];
  assign byte_off = addr[1:0];
  assign is_mmio  = (addr == 32'h8000_0000);

  initial begin
    for (int i = 0; i < WORDS; i++) begin
      mem[i] = 32'd0;
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      mmio_sig_valid <= 1'b0;
      mmio_sig_data  <= 32'd0;
    end else if (mem_write) begin
      if (is_mmio) begin
        mmio_sig_valid <= 1'b1;
        mmio_sig_data  <= wdata;
      end else begin
        case (mem_size)
          MEM_BYTE: begin
            case (byte_off)
              2'b00: mem[word_idx][7:0]   <= wdata[7:0];
              2'b01: mem[word_idx][15:8]  <= wdata[7:0];
              2'b10: mem[word_idx][23:16] <= wdata[7:0];
              2'b11: mem[word_idx][31:24] <= wdata[7:0];
            endcase
          end
          MEM_HALF: begin
            if (byte_off[1]) begin
              mem[word_idx][31:16] <= wdata[15:0];
            end else begin
              mem[word_idx][15:0]  <= wdata[15:0];
            end
          end
          default: begin
            mem[word_idx] <= wdata;
          end
        endcase
      end
    end
  end

  logic [31:0] raw_word;
  logic [7:0]  sel_byte;
  logic [15:0] sel_half;

  assign raw_word = (!mem_read || is_mmio) ? 32'd0 : mem[word_idx];
  always_comb begin
    unique case (byte_off)
      2'b00: sel_byte = raw_word[7:0];
      2'b01: sel_byte = raw_word[15:8];
      2'b10: sel_byte = raw_word[23:16];
      2'b11: sel_byte = raw_word[31:24];
    endcase
  end
  assign sel_half = byte_off[1] ? raw_word[31:16] : raw_word[15:0];

  always_comb begin
    if (!mem_read) begin
      rdata = 32'd0;
    end else if (is_mmio) begin
      rdata = mmio_sig_data;
    end else begin
      unique case (mem_size)
        MEM_BYTE:  rdata = {{24{sel_byte[7]}}, sel_byte};
        MEM_BYTEU: rdata = {24'd0, sel_byte};
        MEM_HALF:  rdata = {{16{sel_half[15]}}, sel_half};
        MEM_HALFU: rdata = {16'd0, sel_half};
        default:   rdata = raw_word;
      endcase
    end
  end
endmodule
