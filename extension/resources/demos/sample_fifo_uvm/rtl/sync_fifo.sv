`timescale 1ns/1ps

module sync_fifo #(
    parameter int DATA_WIDTH = 8,
    parameter int DEPTH      = 16
) (
    input  logic                        clk,
    input  logic                        rst_n,
    input  logic                        wr_en,
    input  logic [DATA_WIDTH-1:0]       wr_data,
    input  logic                        rd_en,
    output logic [DATA_WIDTH-1:0]       rd_data,
    output logic                        rd_valid,
    output logic                        full,
    output logic                        empty,
    output logic                        almost_full,
    output logic                        almost_empty,
    output logic [$clog2(DEPTH):0]      count
);

    localparam int ADDR_WIDTH = $clog2(DEPTH);

    typedef enum logic [1:0] {
        ST_EMPTY  = 2'b00,
        ST_ACTIVE = 2'b01,
        ST_FULL   = 2'b10
    } fifo_state_t;

    logic [DATA_WIDTH-1:0] mem [0:DEPTH-1];
    logic [ADDR_WIDTH-1:0] wr_ptr;
    logic [ADDR_WIDTH-1:0] rd_ptr;
    logic [ADDR_WIDTH:0]   fifo_count;
    fifo_state_t           state;

    logic do_write;
    logic do_read;

    assign full         = (fifo_count == DEPTH[ADDR_WIDTH:0]);
    assign empty        = (fifo_count == '0);
    assign almost_full  = (fifo_count >= (DEPTH[ADDR_WIDTH:0] - 1));
    assign almost_empty = (fifo_count <= 1);
    assign count        = fifo_count;

    assign do_write = wr_en && (!full || rd_en);
    assign do_read  = rd_en && !empty;

    always_comb begin
        if (empty) begin
            state = ST_EMPTY;
        end else if (full) begin
            state = ST_FULL;
        end else begin
            state = ST_ACTIVE;
        end
    end

    always_ff @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            wr_ptr     <= '0;
            rd_ptr     <= '0;
            fifo_count <= '0;
            rd_data    <= '0;
            rd_valid   <= 1'b0;
        end else begin
            rd_valid <= 1'b0;

            if (do_write) begin
                mem[wr_ptr] <= wr_data;
                wr_ptr      <= (wr_ptr == ADDR_WIDTH'(DEPTH - 1)) ? '0 : (wr_ptr + 1'b1);
            end

            if (do_read) begin
                rd_data  <= mem[rd_ptr];
                rd_valid <= 1'b1;
                rd_ptr   <= (rd_ptr == ADDR_WIDTH'(DEPTH - 1)) ? '0 : (rd_ptr + 1'b1);
            end

            case ({do_write, do_read})
                2'b10:   fifo_count <= fifo_count + 1'b1;
                2'b01:   fifo_count <= fifo_count - 1'b1;
                default: fifo_count <= fifo_count;
            endcase
        end
    end

endmodule
