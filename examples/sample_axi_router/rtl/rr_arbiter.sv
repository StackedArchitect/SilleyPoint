`timescale 1ns/1ps

module rr_arbiter (
    input  logic       clk,
    input  logic       rst_n,
    input  logic [1:0] req,
    input  logic       out_ready,
    output logic [1:0] grant,
    output logic       grant_valid
);
    typedef enum logic [1:0] {
        ARB_IDLE   = 2'b00,
        ARB_GRANT0 = 2'b01,
        ARB_GRANT1 = 2'b10
    } arb_state_t;

    arb_state_t arb_state;
    logic       last_winner;

    always_comb begin
        grant       = 2'b00;
        grant_valid = 1'b0;
        if (req[0] && (!req[1] || last_winner == 1'b1)) begin
            grant       = 2'b01;
            grant_valid = 1'b1;
        end else if (req[1]) begin
            grant       = 2'b10;
            grant_valid = 1'b1;
        end
    end

    always_ff @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            last_winner <= 1'b1;
            arb_state   <= ARB_IDLE;
        end else begin
            if (grant_valid && out_ready) begin
                if (grant[0]) begin
                    last_winner <= 1'b0;
                    arb_state   <= ARB_GRANT0;
                end else if (grant[1]) begin
                    last_winner <= 1'b1;
                    arb_state   <= ARB_GRANT1;
                end
            end else if (!grant_valid) begin
                arb_state <= ARB_IDLE;
            end
        end
    end
endmodule
