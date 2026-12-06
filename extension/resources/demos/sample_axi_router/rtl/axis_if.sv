`timescale 1ns/1ps

interface axis_if #(
    parameter int WIDTH = 16
) (
    input logic clk,
    input logic rst_n
);
    logic             valid;
    logic             ready;
    logic [WIDTH-1:0] data;

    modport master (
        output valid, data,
        input  ready
    );

    modport slave (
        input  valid, data,
        output ready
    );
endinterface
