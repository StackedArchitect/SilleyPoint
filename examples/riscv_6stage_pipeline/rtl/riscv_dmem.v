`timescale 1ns/1ps
`include "riscv_defines.vh"

module riscv_dmem #(
  parameter WORDS = 1024
) (
  input         clk,
  input         rst_n,
  input  [31:0] addr,
  input  [31:0] wdata,
  input         mem_read,
  input         mem_write,
  input  [2:0]  mem_size,
  output reg [31:0] rdata,
  output reg    mmio_sig_valid,
  output reg [31:0] mmio_sig_data,
  output reg    mmio_halt,
  output reg [31:0] mmio_exit_code
);
  reg [31:0] mem [0:WORDS-1];
  integer i;

  localparam ADDR_W = $clog2(WORDS);
  wire [ADDR_W-1:0] word_idx;
  wire [1:0]        byte_off;
  wire              is_mmio_sig;
  wire              is_mmio_exit;
  wire              is_mmio;

  assign word_idx     = addr[ADDR_W+1:2];
  assign byte_off     = addr[1:0];
  assign is_mmio_sig  = (addr == `MMIO_SIG_ADDR);
  assign is_mmio_exit = (addr == `MMIO_EXIT_ADDR);
  assign is_mmio      = is_mmio_sig || is_mmio_exit;

  always @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      /* verilator lint_off BLKSEQ */
      for (i = 0; i < WORDS; i = i + 1) begin
        mem[i] = 32'd0;
      end
      /* verilator lint_on BLKSEQ */
      mmio_sig_valid <= 1'b0;
      mmio_sig_data  <= 32'd0;
      mmio_halt      <= 1'b0;
      mmio_exit_code <= 32'd0;
    end else if (mem_write) begin
      if (is_mmio_sig) begin
        mmio_sig_valid <= 1'b1;
        mmio_sig_data  <= wdata;
      end else if (is_mmio_exit) begin
        mmio_halt      <= 1'b1;
        mmio_exit_code <= wdata;
      end else begin
        case (mem_size)
          `MEM_BYTE: begin
            case (byte_off)
              2'b00: mem[word_idx][7:0]   <= wdata[7:0];
              2'b01: mem[word_idx][15:8]  <= wdata[7:0];
              2'b10: mem[word_idx][23:16] <= wdata[7:0];
              2'b11: mem[word_idx][31:24] <= wdata[7:0];
            endcase
          end
          `MEM_HALF: begin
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

  wire [31:0] raw_word;
  reg  [7:0]  sel_byte;
  wire [15:0] sel_half;

  assign raw_word = (!mem_read || is_mmio) ? 32'd0 : mem[word_idx];

  always @(*) begin
    case (byte_off)
      2'b00: sel_byte = raw_word[7:0];
      2'b01: sel_byte = raw_word[15:8];
      2'b10: sel_byte = raw_word[23:16];
      2'b11: sel_byte = raw_word[31:24];
    endcase
  end

  assign sel_half = byte_off[1] ? raw_word[31:16] : raw_word[15:0];

  always @(*) begin
    if (!mem_read) begin
      rdata = 32'd0;
    end else if (is_mmio_sig) begin
      rdata = mmio_sig_data;
    end else if (is_mmio_exit) begin
      rdata = mmio_exit_code;
    end else begin
      case (mem_size)
        `MEM_BYTE:  rdata = {{24{sel_byte[7]}}, sel_byte};
        `MEM_BYTEU: rdata = {24'd0, sel_byte};
        `MEM_HALF:  rdata = {{16{sel_half[15]}}, sel_half};
        `MEM_HALFU: rdata = {16'd0, sel_half};
        default:    rdata = raw_word;
      endcase
    end
  end
endmodule
