`timescale 1ns/1ps

module riscv_hazard_unit (
  input  logic       id_valid,
  input  logic [4:0] id_rs1,
  input  logic [4:0] id_rs2,
  input  logic       id_rs1_used,
  input  logic       id_rs2_used,
  input  logic       ex_valid,
  input  logic       ex_mem_read,
  input  logic [4:0] ex_rd,
  input  logic       branch_taken_ex,
  output logic       stall_if1,
  output logic       stall_if2,
  output logic       stall_id,
  output logic       flush_if2,
  output logic       flush_id,
  output logic       flush_ex,
  output logic       load_use_hazard
);
  logic rs1_dep;
  logic rs2_dep;

  assign rs1_dep = id_rs1_used && (id_rs1 != 5'd0) && (id_rs1 == ex_rd);
  assign rs2_dep = id_rs2_used && (id_rs2 != 5'd0) && (id_rs2 == ex_rd);

  // Load-Use RAW hazard: Load currently in EX cannot produce memory data until MEM/WB edge.
  // Stall IF1/IF2/ID for 1 cycle and inject a bubble into ID/EX; WB->EX bypass resolves next cycle.
  assign load_use_hazard = id_valid && ex_valid && ex_mem_read && (ex_rd != 5'd0) && (rs1_dep || rs2_dep);

  // Branch/Jump taken in EX squashes 3 wrong-path instructions behind it in ID, IF2, and IF1.
  assign flush_if2 = branch_taken_ex;
  assign flush_id  = branch_taken_ex;
  assign flush_ex  = branch_taken_ex || load_use_hazard;

  assign stall_if1 = !branch_taken_ex && load_use_hazard;
  assign stall_if2 = !branch_taken_ex && load_use_hazard;
  assign stall_id  = !branch_taken_ex && load_use_hazard;
endmodule
