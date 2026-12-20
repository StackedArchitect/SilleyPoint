`timescale 1ns/1ps

module riscv_imem #(
  parameter WORDS = 1024,
  parameter HEX_FILE = "mem/hazard_suite.hex"
) (
  input         clk,
  input         stall_if2,
/* verilator lint_off UNUSEDSIGNAL */
  input  [31:0] addr,
  output reg [31:0] rdata,
  input         ext_we,
  input  [31:0] ext_waddr,
/* verilator lint_on UNUSEDSIGNAL */
  input  [31:0] ext_wdata
);
  reg [31:0] mem [0:WORDS-1];
  reg [8*256-1:0] runtime_hex;
  integer i;

  localparam ADDR_W = $clog2(WORDS);
  wire [ADDR_W-1:0] word_idx;
  wire [ADDR_W-1:0] ext_idx;

  assign word_idx = addr[ADDR_W+1:2];
  assign ext_idx  = ext_waddr[ADDR_W+1:2];

  initial begin
    rdata = 32'h00000013;
    for (i = 0; i < WORDS; i = i + 1) begin
      mem[i] = 32'h00000013;
    end
    runtime_hex = 0;
    if ($value$plusargs("HEX_FILE=%s", runtime_hex)) begin
      $readmemh(runtime_hex, mem);
    end else if (HEX_FILE != "") begin
      $readmemh(HEX_FILE, mem);
    end
  end

  always @(posedge clk) begin
    if (ext_we) begin
      mem[ext_idx] <= ext_wdata;
    end
    if (!stall_if2) begin
      rdata <= mem[word_idx];
    end
  end
endmodule
