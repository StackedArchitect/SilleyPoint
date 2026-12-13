`timescale 1ns/1ps

module lane_counter #(
  parameter int WIDTH = 8
) (
  input  logic             clk,
  input  logic             rst_n,
  input  logic             inc_en,
  input  logic             clr,
  output logic [WIDTH-1:0] count_q
);
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      count_q <= '0;
    end else if (clr) begin
      count_q <= '0;
    end else if (inc_en) begin
      count_q <= count_q + {{(WIDTH-1){1'b0}}, 1'b1};
    end
  end
endmodule
