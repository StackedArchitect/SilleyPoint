`timescale 1ns/1ps

module axi_stream_router
    import router_pkg::*;
#(
    parameter int FIFO_DEPTH = 8
) (
    input  logic              clk,
    input  logic              rst_n,
    input  logic              s0_valid,
    output logic              s0_ready,
    input  logic [DATA_W-1:0] s0_data,
    input  logic              s1_valid,
    output logic              s1_ready,
    input  logic [DATA_W-1:0] s1_data,
    output logic              m0_valid,
    input  logic              m0_ready,
    output logic [DATA_W-1:0] m0_data,
    output logic              m1_valid,
    input  logic              m1_ready,
    output logic [DATA_W-1:0] m1_data,
    output logic [7:0]        dropped_cnt
);
    // Internal interface example
    axis_if #(.WIDTH(DATA_W)) merge_if (.clk(clk), .rst_n(rst_n));

    logic [1:0]        lane_out_valid;
    logic [1:0]        lane_out_ready;
    logic [DATA_W-1:0] lane_out_data [0:1];
    logic [1:0]        lane_full;
    logic [1:0]        lane_empty;

    logic [1:0] arb_grant;
    logic       arb_valid;

    // Deliberately unused spare debug signal to test dead-signal filtering
    logic [15:0] unused_spare_debug;

    logic [DATA_W-1:0] lane_in_data  [0:1];
    logic [1:0]        lane_in_valid;
    logic [1:0]        lane_in_ready;

    assign lane_in_valid[0] = s0_valid;
    assign lane_in_valid[1] = s1_valid;
    assign lane_in_data[0]  = s0_data;
    assign lane_in_data[1]  = s1_data;
    assign s0_ready         = lane_in_ready[0];
    assign s1_ready         = lane_in_ready[1];

    genvar gi;
    generate
        for (gi = 0; gi < 2; gi++) begin : gen_lanes
            pkt_fifo #(
                .WIDTH(DATA_W),
                .DEPTH(FIFO_DEPTH)
            ) u_fifo (
                .clk        (clk),
                .rst_n      (rst_n),
                .in_valid   (lane_in_valid[gi]),
                .in_ready   (lane_in_ready[gi]),
                .in_data    (lane_in_data[gi]),
                .out_valid  (lane_out_valid[gi]),
                .out_ready  (lane_out_ready[gi]),
                .out_data   (lane_out_data[gi]),
                .fifo_full  (lane_full[gi]),
                .fifo_empty (lane_empty[gi])
            );
        end
    endgenerate

    rr_arbiter u_arb (
        .clk         (clk),
        .rst_n       (rst_n),
        .req         (lane_out_valid),
        .out_ready   (merge_if.ready),
        .grant       (arb_grant),
        .grant_valid (arb_valid)
    );

    assign lane_out_ready[0] = arb_grant[0] && merge_if.ready;
    assign lane_out_ready[1] = arb_grant[1] && merge_if.ready;

    assign merge_if.valid = arb_valid;
    assign merge_if.data  = arb_grant[0] ? lane_out_data[0] : lane_out_data[1];

    packet_t merged_pkt;
    assign merged_pkt = packet_t'(merge_if.data);

    assign m0_valid       = merge_if.valid && (merged_pkt.dest == DEST_PORT0);
    assign m1_valid       = merge_if.valid && (merged_pkt.dest == DEST_PORT1);
    assign m0_data        = merge_if.data;
    assign m1_data        = merge_if.data;
    assign merge_if.ready = (merged_pkt.dest == DEST_PORT0) ? m0_ready :
                            (merged_pkt.dest == DEST_PORT1) ? m1_ready : 1'b1;

    always_ff @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            dropped_cnt        <= 8'd0;
            unused_spare_debug <= 16'hCAFE;
        end else if (merge_if.valid && merged_pkt.dest == DEST_DROP) begin
            dropped_cnt <= dropped_cnt + 8'd1;
        end
    end
endmodule
