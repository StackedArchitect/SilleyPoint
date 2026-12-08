// Stress module with >20 procedural blocks to exercise semantic logic_cluster grouping
module dense_scoreboard_lut (
  input  logic        clk,
  input  logic        rst_n,
  input  logic [7:0]  data_i,
  input  logic        valid_i,
  output logic [15:0] agg_o,
  output logic        parity_o
);
  logic [7:0] stage_bits;
  logic [7:0] xor_bits;
  logic [5:0] flag_bank;

  genvar g;
  generate
    for (g = 0; g < 8; g = g + 1) begin : g_pipe
      always_ff @(posedge clk or negedge rst_n) begin
        if (!rst_n) stage_bits[g] <= 1'b0;
        else if (valid_i) stage_bits[g] <= data_i[g];
      end

      always_comb begin
        xor_bits[g] = stage_bits[g] ^ valid_i;
      end
    end
  endgenerate

  // 6 additional procedural flag blocks (>22 total blocks in scope)
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) flag_bank[0] <= 1'b0; else flag_bank[0] <= stage_bits[0] & valid_i;
  end
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) flag_bank[1] <= 1'b0; else flag_bank[1] <= stage_bits[1] & valid_i;
  end
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) flag_bank[2] <= 1'b0; else flag_bank[2] <= stage_bits[2] | xor_bits[2];
  end
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) flag_bank[3] <= 1'b0; else flag_bank[3] <= stage_bits[3] | xor_bits[3];
  end
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) flag_bank[4] <= 1'b0; else flag_bank[4] <= stage_bits[4] ^ xor_bits[4];
  end
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) flag_bank[5] <= 1'b0; else flag_bank[5] <= stage_bits[5] ^ xor_bits[5];
  end

  always_comb begin
    agg_o = {xor_bits, {2'b00, flag_bank}};
    parity_o = ^stage_bits;
  end
endmodule
