`timescale 1ns/1ps

module riscv_hazard_unit (
  input  id_valid,
  input  [4:0] id_rs1,
  input  [4:0] id_rs2,
  input  id_rs1_used,
  input  id_rs2_used,
  input  ex_valid,
  input  ex_mem_read,
  input  [4:0] ex_rd,
  input  branch_taken_ex,
  input  trap_or_mret_mem,
  output stall_if1,
  output stall_if2,
  output stall_id,
  output flush_if2,
  output flush_id,
  output flush_ex,
  output flush_mem,
  output load_use_hazard
);
  wire rs1_dep;
  wire rs2_dep;

  assign rs1_dep = id_rs1_used && (id_rs1 != 5'd0) && (id_rs1 == ex_rd);
  assign rs2_dep = id_rs2_used && (id_rs2 != 5'd0) && (id_rs2 == ex_rd);

  assign load_use_hazard = id_valid && ex_valid && ex_mem_read && (ex_rd != 5'd0) && (rs1_dep || rs2_dep);

  // MEM-stage trap or MRET overrides younger EX branch and stalls cleanly
  assign flush_mem = trap_or_mret_mem;
  assign flush_ex  = trap_or_mret_mem || branch_taken_ex || load_use_hazard;
  assign flush_id  = trap_or_mret_mem || branch_taken_ex;
  assign flush_if2 = trap_or_mret_mem || branch_taken_ex;

  assign stall_if1 = !trap_or_mret_mem && !branch_taken_ex && load_use_hazard;
  assign stall_if2 = !trap_or_mret_mem && !branch_taken_ex && load_use_hazard;
  assign stall_id  = !trap_or_mret_mem && !branch_taken_ex && load_use_hazard;
endmodule
