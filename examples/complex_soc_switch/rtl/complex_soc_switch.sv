module tap_monitor (
  input  logic clk,
  input  logic rst_n,
  input  logic sig_i,
  output logic pulse_o
);
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) pulse_o <= 1'b0;
    else pulse_o <= sig_i;
  end
endmodule

module complex_soc_switch
  import soc_pkg::*;
(
  input  logic        clk,
  input  logic        rst_n,
  input  flit_t       in_flit,
  input  logic        out_ready,
  output logic [LANE_COUNT-1:0] lane_valid_o,
  output logic [7:0]  out_data_o,
  output logic [7:0]  slice_lo_o,
  output logic        parity_o
);
  arb_state_t state_q;
  logic [15:0] status_bus;
  logic [7:0]  lane_data [LANE_COUNT];
  logic        agg_parity;

  // SystemVerilog interface conduit
  soc_axis_if #(8) m_axis_if (
    .clk(clk),
    .rst_n(rst_n)
  );

  // Colliding local wire names inside generate loop + non-ANSI child + 1'b0 tie-off
  generate
    for (genvar i = 0; i < LANE_COUNT; i = i + 1) begin : g_lane
      logic loc_en;
      always_comb begin
        loc_en = in_flit.valid && (in_flit.dst == 2'(i));
      end

      legacy_pipe_stage u_pipe (
        .clk(clk),
        .rst_n(rst_n),
        .tie_zero(1'b0),
        .in_valid(loc_en),
        .in_data(in_flit.payload),
        .out_valid(lane_valid_o[i]),
        .out_data(lane_data[i])
      );
    end
  endgenerate

  // 12 monitor scopes (pushes total scope count > 16 to trigger lazy scopes/ manifest)
  logic [11:0] mon_pulses;
  generate
    for (genvar m = 0; m < 12; m = m + 1) begin : g_mon
      tap_monitor u_mon (
        .clk(clk),
        .rst_n(rst_n),
        .sig_i(in_flit.valid),
        .pulse_o(mon_pulses[m])
      );
    end
  endgenerate

  // Multi-block dense submodule
  logic [15:0] dense_agg;
  dense_scoreboard_lut u_dense (
    .clk(clk),
    .rst_n(rst_n),
    .data_i(in_flit.payload),
    .valid_i(in_flit.valid),
    .agg_o(dense_agg),
    .parity_o(agg_parity)
  );

  // FSM controlling interface conduit
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      state_q <= ARB_IDLE;
      status_bus <= 16'd0;
    end else begin
      status_bus <= dense_agg ^ {4'd0, mon_pulses};
      unique case (state_q)
        ARB_IDLE:  state_q <= in_flit.valid ? ARB_GRANT : ARB_IDLE;
        ARB_GRANT: state_q <= out_ready ? ARB_DRAIN : ARB_GRANT;
        ARB_DRAIN: state_q <= ARB_IDLE;
        default:   state_q <= ARB_ERR;
      endcase
    end
  end

  always_comb begin
    m_axis_if.tvalid = |lane_valid_o;
    m_axis_if.tready = out_ready;
    m_axis_if.tlast  = (state_q == ARB_DRAIN);
    case (in_flit.dst)
      2'd0: m_axis_if.tdata = lane_data[0];
      2'd1: m_axis_if.tdata = lane_data[1];
      2'd2: m_axis_if.tdata = lane_data[2];
      2'd3: m_axis_if.tdata = lane_data[3];
    endcase
  end

  assign out_data_o = m_axis_if.tdata;
  // Whole-vector status_bus sliced down to partial byte output
  assign slice_lo_o = status_bus[7:0];
  assign parity_o   = agg_parity ^ (^status_bus[15:8]);
endmodule
