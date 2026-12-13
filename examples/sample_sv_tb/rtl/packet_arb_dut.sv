`timescale 1ns/1ps

module packet_arb_dut #(
  parameter int LANES = 4
) (
  input  logic             clk,
  input  logic             rst_n,
  input  logic [LANES-1:0] req_valid,
  input  logic [3:0]       req_len,
  input  logic             drain_ready,
  input  logic             err_inject,
  output logic             grant_valid,
  output logic [1:0]       grant_id,
  output logic [7:0]       lane0_pkts,
  output logic             err_flag
);
  typedef enum logic [1:0] {
    ST_IDLE  = 2'd0,
    ST_GRANT = 2'd1,
    ST_DRAIN = 2'd2,
    ST_ERR   = 2'd3
  } arb_state_t;

  arb_state_t state_q;
  logic [1:0] next_rr_q;
  logic [3:0] rem_words_q;
  logic [LANES-1:0] lane_inc;
  logic [7:0] lane_counts [LANES];

  // Combinational priority grant starting from next_rr_q
  logic       cand_hit;
  logic [1:0] cand_id;
  always_comb begin
    cand_hit = 1'b0;
    cand_id  = next_rr_q;
    for (int k = 0; k < LANES; k++) begin
      logic [1:0] idx;
      idx = next_rr_q + 2'(k);
      if (!cand_hit && req_valid[idx]) begin
        cand_hit = 1'b1;
        cand_id  = idx;
      end
    end
  end

  // Parameterized generate array of per-lane packet counters (triggers Array Fold)
  genvar g;
  generate
    for (g = 0; g < LANES; g++) begin : gen_lane
      assign lane_inc[g] = (state_q == ST_GRANT) && (grant_id == 2'(g));
      lane_counter #(.WIDTH(8)) u_cnt (
        .clk     (clk),
        .rst_n   (rst_n),
        .inc_en  (lane_inc[g]),
        .clr     (1'b0),
        .count_q (lane_counts[g])
      );
    end
  endgenerate

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      state_q     <= ST_IDLE;
      grant_valid <= 1'b0;
      grant_id    <= 2'd0;
      next_rr_q   <= 2'd0;
      rem_words_q <= 4'd0;
      err_flag    <= 1'b0;
    end else begin
      case (state_q)
        ST_IDLE: begin
          grant_valid <= 1'b0;
          if (err_inject) begin
            state_q  <= ST_ERR;
            err_flag <= 1'b1;
          end else if (cand_hit) begin
            grant_valid <= 1'b1;
            grant_id    <= cand_id;
            rem_words_q <= (req_len == 4'd0) ? 4'd1 : req_len;
            state_q     <= ST_GRANT;
          end
        end

        ST_GRANT: begin
          if (err_inject) begin
            state_q     <= ST_ERR;
            err_flag    <= 1'b1;
            grant_valid <= 1'b0;
          end else if (drain_ready) begin
            if (rem_words_q <= 4'd1) begin
              grant_valid <= 1'b0;
              next_rr_q   <= grant_id + 2'd1;
              state_q     <= ST_DRAIN;
            end else begin
              rem_words_q <= rem_words_q - 4'd1;
            end
          end
        end

        ST_DRAIN: begin
          state_q <= ST_IDLE;
        end

        ST_ERR: begin
          // Deliberately unvisited during happy-path run to highlight coverage gutters
          grant_valid <= 1'b0;
          err_flag    <= 1'b1;
          if (!err_inject) begin
            state_q  <= ST_IDLE;
            err_flag <= 1'b0;
          end
        end

        default: begin
          state_q <= ST_IDLE;
        end
      endcase
    end
  end

  assign lane0_pkts = lane_counts[0];

  // SVA assertions and functional cover properties (--assert + --coverage)
  always_ff @(posedge clk) begin
    if (rst_n) begin
      cov_grant_active: cover (grant_valid && drain_ready);
      cov_err_recovered: cover (state_q == ST_ERR && !err_inject);
      assert_no_grant_on_err: assert (!(grant_valid && err_flag));
    end
  end

  property p_grant_drain;
    @(posedge clk) disable iff (!rst_n) (grant_valid && drain_ready);
  endproperty
  cp_grant_drain: cover property (p_grant_drain);
endmodule
