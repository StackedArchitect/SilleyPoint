interface soc_axis_if #(
  parameter int DATA_W = 8
) (
  input logic clk,
  input logic rst_n
);
  logic              tvalid;
  logic              tready;
  logic [DATA_W-1:0] tdata;
  logic              tlast;

  modport master (
    input  clk,
    input  rst_n,
    output tvalid,
    input  tready,
    output tdata,
    output tlast
  );

  modport slave (
    input  clk,
    input  rst_n,
    input  tvalid,
    output tready,
    input  tdata,
    input  tlast
  );
endinterface
