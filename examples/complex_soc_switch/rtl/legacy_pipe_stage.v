// Legacy non-ANSI Verilog leaf module (tests non-ANSI parser + tie-off pills)
module legacy_pipe_stage(
  clk,
  rst_n,
  tie_zero,
  in_valid,
  in_data,
  out_valid,
  out_data
);
  input clk;
  input rst_n;
  input tie_zero;
  input in_valid;
  input [7:0] in_data;
  output reg out_valid;
  output reg [7:0] out_data;

  always @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      out_valid <= 1'b0;
      out_data  <= 8'd0;
    end else begin
      out_valid <= in_valid & ~tie_zero;
      if (in_valid) begin
        out_data <= in_data;
      end
    end
  end
endmodule
