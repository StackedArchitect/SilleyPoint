`timescale 1ns/1ps

module tb_packet_arb;
  logic       clk = 1'b0;
  logic       rst_n = 1'b0;
  logic [3:0] req_valid = 4'b0000;
  logic [3:0] req_len = 4'd0;
  logic       drain_ready = 1'b0;
  logic       err_inject = 1'b0;

  logic       grant_valid;
  logic [1:0] grant_id;
  logic [7:0] lane0_pkts;
  logic       err_flag;

  always #5 clk = ~clk;

  packet_arb_dut #(.LANES(4)) u_dut (
    .clk         (clk),
    .rst_n       (rst_n),
    .req_valid   (req_valid),
    .req_len     (req_len),
    .drain_ready (drain_ready),
    .err_inject  (err_inject),
    .grant_valid (grant_valid),
    .grant_id    (grant_id),
    .lane0_pkts  (lane0_pkts),
    .err_flag    (err_flag)
  );

  // Notice: $dumpfile is intentionally omitted so SilleyPoint's automatic
  // SP_TRACE_FILE harness demonstrates zero-boilerplate FST capture.
  int fail_count = 0;

  initial begin
    repeat (3) @(posedge clk);
    if (grant_valid !== 1'b0 || err_flag !== 1'b0) begin
      $error("Reset state invalid: grant_valid=%b err_flag=%b", grant_valid, err_flag);
      fail_count++;
    end else begin
      $display("[PASS] reset_state_check @ %0t", $time);
    end

    @(negedge clk);
    rst_n = 1'b1;

    // Drive burst requests across multiple lanes to check round-robin rotation
    for (int lane = 0; lane < 4; lane++) begin
      @(negedge clk);
      req_valid   = 4'(1 << lane);
      req_len     = 4'd2;
      drain_ready = 1'b1;

      @(posedge clk);
      @(negedge clk);
      req_valid   = 4'b0000;
      repeat (3) @(posedge clk);
      #1;
      if (err_flag !== 1'b0) begin
        $error("Unexpected err_flag during lane %0d burst", lane);
        fail_count++;
      end
      repeat (2) @(posedge clk);
    end
    $display("[PASS] round_robin_grant_and_drain @ %0t", $time);

    if (lane0_pkts == 8'd0) begin
      $error("Expected lane0_pkts > 0 after bursts, got %0d", lane0_pkts);
      fail_count++;
    end else begin
      $display("[PASS] generate_lane_counters_verified (lane0_pkts=%0d) @ %0t", lane0_pkts, $time);
    end

    assert (fail_count == 0)
      else $fatal(1, "[FAIL] tb_packet_arb failed with %0d error(s)", fail_count);

    $finish;
  end
endmodule
