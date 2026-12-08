package soc_pkg;
  typedef struct packed {
    logic       valid;
    logic [1:0] dst;
    logic [7:0] payload;
  } flit_t;

  typedef enum logic [1:0] {
    ARB_IDLE  = 2'd0,
    ARB_GRANT = 2'd1,
    ARB_DRAIN = 2'd2,
    ARB_ERR   = 2'd3
  } arb_state_t;

`ifdef SYNTHESIS
  localparam int LANE_COUNT = 8;
`else
  localparam int LANE_COUNT = 4;
`endif
endpackage
