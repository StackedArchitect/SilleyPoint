`timescale 1ns/1ps

module riscv_imem #(
  parameter int WORDS = 1024,
  parameter string HEX_FILE = "mem/hazard_suite.hex"
) (
  input  logic        clk,
  input  logic        stall_if2,
  input  logic [31:0] addr,
  output logic [31:0] rdata
);
  logic [31:0] mem [0:WORDS-1];
  string runtime_hex;

  initial begin
    for (int i = 0; i < WORDS; i++) begin
      mem[i] = 32'h0000_0013; // NOP
    end
    if ($value$plusargs("HEX_FILE=%s", runtime_hex)) begin
      $readmemh(runtime_hex, mem);
    end else if (HEX_FILE != "") begin
      $readmemh(HEX_FILE, mem);
    end
  end

  logic [$clog2(WORDS)-1:0] word_idx;
  assign word_idx = addr[$clog2(WORDS)+1:2];

  // Registered synchronous instruction memory read matching IF1 -> IF2 timing
  always_ff @(posedge clk) begin
    if (!stall_if2) begin
      rdata <= mem[word_idx];
    end
  end
endmodule
