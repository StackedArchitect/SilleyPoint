`timescale 1ns/1ps

package router_pkg;
    parameter int DATA_W = 16;

    typedef enum logic [1:0] {
        DEST_PORT0 = 2'b00,
        DEST_PORT1 = 2'b01,
        DEST_DROP  = 2'b10
    } route_dest_e;

    typedef struct packed {
        logic [1:0]  dest;
        logic [13:0] payload;
    } packet_t;
endpackage
