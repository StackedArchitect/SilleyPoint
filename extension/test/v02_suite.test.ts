import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Module from "node:module";

// Lightweight mock for `vscode` when running Node unit tests outside VS Code host
let mockVaporViewExt: unknown = undefined;
const origLoad = (Module as unknown as { _load: (req: string, parent: unknown, isMain: boolean) => unknown })._load;
(Module as unknown as { _load: (req: string, parent: unknown, isMain: boolean) => unknown })._load = function (
  request: string,
  parent: unknown,
  isMain: boolean
) {
  if (request === "vscode") {
    return {
      ViewColumn: { Beside: 2 },
      Uri: { file: (p: string) => ({ fsPath: p, toString: () => `file://${p}` }) },
      extensions: { getExtension: () => mockVaporViewExt },
      commands: { executeCommand: async () => ({}) },
      workspace: { getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) },
      window: { tabGroups: { all: [] } },
      DiagnosticSeverity: { Error: 0, Warning: 1 },
      Range: class {
        constructor(public a: number, public b: number, public c: number, public d: number) {}
      },
      Diagnostic: class {
        public source = "";
        constructor(public range: unknown, public message: string, public severity: number) {}
      },
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

import { validateProjectConfig } from "../src/preflight";
import {
  analyzeRtlHierarchy,
  clearRtlParseCache,
  computeReachableCompileFiles,
  orderSystemVerilogFiles,
  parseFilelist,
  parseRtlFile,
  preprocessConditionals,
  scanWorkspaceDirectory,
  scanWorkspaceDirectoryAsync,
} from "../src/rtlParser";
import { generateStarterTestbench } from "../src/tbGenerator";
import { buildSessionFromRelevantNets, openAndPopulateVaporView } from "../src/vaporviewBridge";
import { computeConeSubgraph, SchematicEdge, SchematicNode } from "../src/webview/schematicRenderer";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("rtlParser handles non-ANSI ports, modports, positional instances, and `ifdef", () => {
  const dir = makeTempDir("sp_parser_");
  try {
    const legacySv = path.join(dir, "legacy.v");
    fs.writeFileSync(
      legacySv,
      `module legacy_fifo(clk, rst_n, wr_data, rd_data, empty);
  input clk;
  input rst_n;
  input [15:0] wr_data;
  output reg [15:0] rd_data;
  output wire empty;
  ` + "`ifdef SYNTHESIS\n  module dup_shadow(); endmodule\n`endif" + `
endmodule
`,
      "utf-8"
    );

    const svMod = path.join(dir, "top_mod.sv");
    fs.writeFileSync(
      svMod,
      `module top_mod #(parameter int W = 16) (
  input logic clk,
  axi_if.master m_axi,
  output logic done
);
  legacy_fifo u_fifo(clk, 1'b1, 16'h0, , );
  sub_a #(.N($clog2(W))) u_a [3:0] (.clk(clk));
endmodule
`,
      "utf-8"
    );

    const legacyInfo = parseRtlFile(legacySv);
    assert.equal(legacyInfo.length, 1, "Inactive `ifdef SYNTHESIS branch must not declare phantom module");
    assert.equal(legacyInfo[0].ports.length, 5);
    assert.deepEqual(
      legacyInfo[0].ports.map((p) => [p.name, p.direction, p.bitWidth]),
      [
        ["clk", "input", 1],
        ["rst_n", "input", 1],
        ["wr_data", "input", 16],
        ["rd_data", "output", 16],
        ["empty", "output", 1],
      ]
    );

    const topInfo = parseRtlFile(svMod);
    assert.equal(topInfo.length, 1);
    const modport = topInfo[0].ports.find((p) => p.name === "m_axi");
    assert.ok(modport?.isInterface);
    assert.equal(modport?.modport, "master");
    assert.ok(topInfo[0].instantiatedModules?.includes("legacy_fifo"));
    assert.ok(topInfo[0].instantiatedModules?.includes("sub_a"));

    // Topological compile order puts leaf `legacy.v` BEFORE caller `top_mod.sv`
    const ordered = orderSystemVerilogFiles([svMod, legacySv]);
    assert.deepEqual(ordered, [legacySv, svMod]);

    // Starter testbench skips direct scalar drive on `interface.modport` & drives non-ANSI ports properly
    const tbCode = generateStarterTestbench(legacyInfo[0], "cocotb");
    assert.ok(tbCode.includes("dut.wr_data.value"));
    const topTb = generateStarterTestbench(topInfo[0], "pyuvm");
    assert.ok(topTb.includes("Interface port 'm_axi'"));
    assert.ok(!topTb.includes("self.dut.m_axi.value ="));

    // Preprocess `ifdef / `else explicitly
    const condSrc = "`ifdef USE_A\nmodule a(); endmodule\n`else\nmodule b(); endmodule\n`endif";
    assert.ok(preprocessConditionals(condSrc, []).includes("module b"));
    assert.ok(preprocessConditionals(condSrc, ["USE_A=1"]).includes("module a"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parseFilelist resolves nested -F and preflight treats missing submods as non-blocking warnings", () => {
  const dir = makeTempDir("sp_flist_");
  try {
    const subDir = path.join(dir, "sub");
    fs.mkdirSync(subDir, { recursive: true });
    const childSv = path.join(subDir, "leaf.sv");
    const topSv = path.join(dir, "top.sv");
    fs.writeFileSync(childSv, "module leaf(input logic a); vendor_bbox u_v(.i(a)); endmodule\n");
    fs.writeFileSync(topSv, "module top(input logic clk); leaf u_l(.a(clk)); endmodule\n");

    const nestedF = path.join(subDir, "sub.f");
    fs.writeFileSync(nestedF, "leaf.sv\n+define+SIM_FAST=1\n");
    const rootF = path.join(dir, "files.f");
    fs.writeFileSync(rootF, "-F sub/sub.f\ntop.sv\n");

    const parsedF = parseFilelist(rootF);
    assert.equal(parsedF.rtlFiles.length, 2);
    assert.deepEqual(parsedF.defines, ["SIM_FAST=1"]);

    const scan = scanWorkspaceDirectory(dir);
    const issues = validateProjectConfig(
      {
        rtlFiles: parsedF.rtlFiles,
        includeDirs: [],
        libDirs: [],
        libExts: [".v", ".sv"],
        defines: [],
        parameters: [],
        topModule: "top",
        testFilePath: "",
        testcase: "",
        traceFormat: "fst",
        traceStructs: true,
        timing: false,
        noFatal: false,
        timescale: "1ns/1ps",
        seed: "",
        timeoutSec: 120,
        maxSignals: 40,
        extraVerilatorArgs: [],
        plusargs: [],
        autoOpenVaporView: true,
        autoPopulateNets: true,
        preserveCustomNets: true,
      },
      scan,
      "elaborate"
    );

    const missingSub = issues.find((i) => i.id === "missing-submod");
    assert.ok(missingSub);
    assert.equal(missingSub.severity, "warning", "Unresolved vendor cell must remain non-blocking warning");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildSessionFromRelevantNets honors radix overrides & persistent Watch List", () => {
  const sess = buildSessionFromRelevantNets(
    "C:\\tmp\\dump.fst",
    "top",
    [
      {
        instance_path: "top.clk",
        scope_path: ["top"],
        name: "clk",
        width: 1,
        category: "clock",
        role_group: "clocks",
        direction: "input",
        color: "blue",
        score: 1100,
        toggle_count: 100,
        reason: "Clock",
        selected: true,
        pinned: true,
      },
      {
        instance_path: "top.cnt",
        scope_path: ["top"],
        name: "cnt",
        width: 8,
        category: "primary_io",
        role_group: "top_ports",
        direction: "output",
        color: "green",
        score: 850,
        toggle_count: 20,
        reason: "Port",
        selected: true,
        pinned: false,
        radix: "dec",
      },
    ],
    "1ns",
    ["top.sub.debug_flag"]
  );

  assert.equal(sess.displayedSignals?.length, 3);
  const topGrp = sess.displayedSignals?.find((g) => g.groupName === "Top Module (top)");
  assert.equal(topGrp?.children?.[0]?.numberFormat, "decimal");
  const watchGrp = sess.displayedSignals?.find((g) => g.groupName === "Watch List");
  assert.equal(watchGrp?.children?.[0]?.name, "debug_flag");
});

test("computeConeSubgraph isolates fanin, fanout, and shortest path skipping clock broadcast", () => {
  const nodes: SchematicNode[] = [
    { id: "__inputs__", label: "Inputs", subtitle: "", node_type: "port_in", target_scope_id: null, file_path: "", line: 1, pins: [] },
    { id: "n_a", label: "Block A", subtitle: "", node_type: "always_ff", target_scope_id: null, file_path: "", line: 2, pins: [] },
    { id: "n_b", label: "Block B", subtitle: "", node_type: "always_comb", target_scope_id: null, file_path: "", line: 3, pins: [] },
    { id: "n_c", label: "Unrelated FF", subtitle: "", node_type: "always_ff", target_scope_id: null, file_path: "", line: 4, pins: [] },
  ];
  const edges: SchematicEdge[] = [
    { id: "e0", net_name: "clk", instance_path: "top.clk", source_node: "__inputs__", source_port: "p_clk", target_node: "n_a", target_port: "clk", width: 1, kind: "clock", toggle_count: 10 },
    { id: "e1", net_name: "clk", instance_path: "top.clk", source_node: "__inputs__", source_port: "p_clk", target_node: "n_c", target_port: "clk", width: 1, kind: "clock", toggle_count: 10 },
    { id: "e2", net_name: "req", instance_path: "top.req", source_node: "__inputs__", source_port: "p_req", target_node: "n_a", target_port: "in", width: 1, kind: "control", toggle_count: 4 },
    { id: "e3", net_name: "mid", instance_path: "top.mid", source_node: "n_a", source_port: "out", target_node: "n_b", target_port: "in", width: 8, kind: "bus", toggle_count: 4 },
  ];

  const fanin = computeConeSubgraph(nodes, edges, {
    mode: "fanin",
    anchorNodeId: "n_b",
    anchorLabel: "Block B",
    maxHops: 2,
  });
  const ids = new Set(fanin.nodes.map((n) => n.id));
  assert.ok(ids.has("n_b") && ids.has("n_a") && ids.has("__inputs__"));
  assert.ok(!ids.has("n_c"), "Unrelated FF connected only via clock broadcast must stay isolated out");

  const pathRes = computeConeSubgraph(nodes, edges, {
    mode: "path",
    anchorNodeId: "__inputs__",
    anchorLabel: "Inputs",
    targetNodeId: "n_b",
    targetLabel: "Block B",
    maxHops: 99,
  });
  assert.equal(pathRes.nodes.length, 3);
});

test("openAndPopulateVaporView respects autoPopulate=false when forcePopulate is false", async () => {
  const dir = makeTempDir("sp_vv_");
  const fakeWave = path.join(dir, "dump.fst");
  fs.writeFileSync(fakeWave, "fake-fst");
  mockVaporViewExt = {
    isActive: true,
    exports: { getOpenDocuments: async () => [] },
    activate: async () => {},
  };
  try {
    const res = await openAndPopulateVaporView({
      waveformPath: fakeWave,
      relevantNets: [],
      autoPopulate: false,
      preserveCustomNets: true,
      forcePopulate: false,
    });
    assert.equal(res.status, "skipped");
  } finally {
    mockVaporViewExt = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("analyzeRtlHierarchy detects top across generate/end blocks, builds multi-level tree, and skips #() timing false positives", () => {
  const dir = makeTempDir("sp_hier_");
  try {
    const pkgSv = path.join(dir, "soc_pkg.sv");
    const ifSv = path.join(dir, "axis_if.sv");
    const leafV = path.join(dir, "legacy_leaf.v");
    const midSv = path.join(dir, "lane_stage.sv");
    const topSv = path.join(dir, "soc_top.sv");

    fs.writeFileSync(pkgSv, "package soc_pkg; typedef struct packed { logic v; logic [7:0] d; } flit_t; endpackage\n");
    fs.writeFileSync(ifSv, "interface axis_if #(parameter int W = 8)(input logic clk); logic [W-1:0] data; endinterface\n");
    fs.writeFileSync(
      leafV,
      "module legacy_leaf(clk, in_d, out_d);\n  input clk;\n  input [7:0] in_d;\n  output reg [7:0] out_d;\n  always @(posedge clk) out_d <= in_d;\nendmodule\n"
    );
    fs.writeFileSync(
      midSv,
      `module lane_stage(input logic clk, input logic [7:0] a, output logic [7:0] y);
  for (genvar k = 0; k < 2; k = k + 1) begin : g_leaf
    always_comb begin : c_blk
      if (a[0]) begin end
    end
    legacy_leaf u_leaf(.clk(clk), .in_d(a), .out_d(y));
  end
  vendor_serdes u_missing(.clk(clk));
endmodule
`
    );
    fs.writeFileSync(
      topSv,
      `module tap_helper(input logic clk, input logic sig, output logic q);
  always_ff @(posedge clk) q <= sig;
endmodule

module soc_top import soc_pkg::*; (input logic clk, input flit_t in_f, output logic [7:0] q);
  axis_if #(8) m_if(.clk(clk));
  generate
    for (genvar i = 0; i < 2; i = i + 1) begin : g_lane
      always_comb begin
        m_if.data = in_f.d;
      end
      lane_stage u_lane(.clk(clk), .a(m_if.data), .y(q));
    end
  endgenerate
  generate
    for (genvar m = 0; m < 2; m = m + 1) begin : g_mon
      tap_helper u_mon(.clk(clk), .sig(in_f.v), .q());
    end
  endgenerate
endmodule
`
    );

    const parsedMods = [pkgSv, ifSv, topSv, midSv, leafV].flatMap((f) => parseRtlFile(f));
    const topInfo = parsedMods.find((m) => m.name === "soc_top");
    assert.ok(topInfo, "Expected soc_top module");
    assert.equal(topInfo.hasTimingConstructs, false, "Parameterized #(8) must not trigger --timing");
    assert.ok(topInfo.instantiatedModules?.includes("lane_stage"), "Must detect instance inside generate loop after always_comb end");
    assert.ok(topInfo.instantiatedModules?.includes("tap_helper"), "Must detect instance inside labeled begin : g_mon");
    assert.ok(topInfo.instantiatedModules?.includes("axis_if"), "Must detect parameterized interface instance");

    const ordered = orderSystemVerilogFiles([topSv, pkgSv, midSv, ifSv, leafV]);
    assert.equal(ordered[0], pkgSv);
    assert.equal(ordered[ordered.length - 1], topSv, "soc_top must compile after its lane_stage and legacy_leaf dependencies");

    const hier = analyzeRtlHierarchy(parsedMods, "legacy_leaf", true);
    assert.equal(hier.detectedTopModule, "soc_top", "Auto-detect must pick soc_top rather than legacy_leaf or tap_helper");
    assert.equal(hier.activeTopModule, "soc_top");
    assert.equal(hier.roots.length, 1);
    const root = hier.roots[0];
    assert.equal(root.moduleName, "soc_top");
    const laneNode = root.children.find((c) => c.moduleName === "lane_stage");
    assert.ok(laneNode, "Root tree must contain child lane_stage");
    assert.ok(laneNode.children.some((c) => c.moduleName === "legacy_leaf"), "Must expand sub-submodule legacy_leaf");
    const missNode = laneNode.children.find((c) => c.moduleName === "vendor_serdes");
    assert.ok(missNode?.missing, "Unresolved sub-submodule must be flagged missing");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("detectProjectPresets expands nested example folders and excludes extension host source", () => {
  const dir = makeTempDir("sp_nested_");
  try {
    // Fake SilleyPoint extension host tree (should be excluded from workspace scan)
    fs.mkdirSync(path.join(dir, "extension", "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "extension", "resources", "demos", "demo_a", "rtl"), { recursive: true });
    fs.writeFileSync(path.join(dir, "extension", "package.json"), '{"name":"silleypoint"}');
    fs.writeFileSync(path.join(dir, "extension", "src", "extension.ts"), "export function activate(){}");
    fs.writeFileSync(path.join(dir, "extension", "resources", "demos", "demo_a", "rtl", "demo_a.sv"), "module demo_a(); endmodule\n");

    // Nested examples/* presets
    for (const ex of ["soc_a", "fifo_b"]) {
      fs.mkdirSync(path.join(dir, "examples", ex, "rtl"), { recursive: true });
      fs.mkdirSync(path.join(dir, "examples", ex, "tb"), { recursive: true });
      fs.writeFileSync(path.join(dir, "examples", ex, "rtl", `${ex}.sv`), `module ${ex}(); endmodule\n`);
      fs.writeFileSync(path.join(dir, "examples", ex, "tb", `test_${ex}.py`), "import cocotb\n@cocotb.test()\nasync def t(dut): pass\n");
    }

    const scan = scanWorkspaceDirectory(dir);
    assert.ok(!scan.rtlFiles.some((f) => f.includes("demo_a")), "Must exclude extension host internal demos");
    assert.deepEqual(
      scan.presets.map((p) => p.id).sort(),
      ["examples/fifo_b", "examples/soc_a"]
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("computeReachableCompileFiles excludes uninstantiated/unused modules & preflight skips unreachable warnings", () => {
  const dir = makeTempDir("sp_prune_");
  try {
    const usedPkg = path.join(dir, "used_pkg.sv");
    const unusedPkg = path.join(dir, "unused_pkg.sv");
    const leaf = path.join(dir, "leaf.sv");
    const mid = path.join(dir, "mid.sv");
    const top = path.join(dir, "top.sv");
    const scratchUnused = path.join(dir, "unused_ip.sv");

    fs.writeFileSync(usedPkg, "package used_pkg; typedef logic [7:0] byte_t; endpackage\n");
    fs.writeFileSync(unusedPkg, "package unused_pkg; typedef logic [3:0] nib_t; endpackage\n");
    fs.writeFileSync(leaf, "module leaf(input logic clk); endmodule\n");
    fs.writeFileSync(mid, "module mid import used_pkg::*; (input logic clk, input byte_t d); leaf u_l(.clk(clk)); endmodule\n");
    fs.writeFileSync(top, "module top(input logic clk); mid u_m(.clk(clk), .d(8'h0)); endmodule\n");
    fs.writeFileSync(scratchUnused, "module unused_ip import unused_pkg::*; (); missing_blackbox u_bb(); endmodule\n");

    const scan = scanWorkspaceDirectory(dir);
    const closureTop = computeReachableCompileFiles("top", scan.rtlFiles, scan.modules);
    assert.ok(closureTop.reachableFiles.includes(usedPkg));
    assert.ok(closureTop.reachableFiles.includes(leaf));
    assert.ok(closureTop.reachableFiles.includes(mid));
    assert.ok(closureTop.reachableFiles.includes(top));
    assert.ok(closureTop.unusedFiles.includes(scratchUnused), "Uninstantiated unused_ip.sv must be excluded");
    assert.ok(closureTop.unusedFiles.includes(unusedPkg), "Unused package must be excluded");

    // Switching manual top to `mid` must exclude `top.sv` as well!
    const closureMid = computeReachableCompileFiles("mid", scan.rtlFiles, scan.modules);
    assert.ok(closureMid.unusedFiles.includes(top), "Switching top to submodule mid must exclude top.sv");
    assert.ok(closureMid.reachableFiles.includes(leaf) && closureMid.reachableFiles.includes(usedPkg));

    // Preflight with pruneUninstantiated=true ignores missing_blackbox inside excluded unused_ip.sv
    const issues = validateProjectConfig(
      {
        rtlFiles: scan.rtlFiles,
        includeDirs: [],
        libDirs: [],
        libExts: [".v", ".sv"],
        defines: [],
        parameters: [],
        topModule: "top",
        pruneUninstantiated: true,
        testFilePath: "",
        testcase: "",
        traceFormat: "fst",
        traceStructs: true,
        timing: false,
        noFatal: false,
        timescale: "1ns/1ps",
        seed: "",
        timeoutSec: 120,
        maxSignals: 40,
        extraVerilatorArgs: [],
        plusargs: [],
        autoOpenVaporView: true,
        autoPopulateNets: true,
        preserveCustomNets: true,
      },
      scan,
      "elaborate"
    );
    assert.equal(issues.find((i) => i.id === "missing-submod"), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("scanWorkspaceDirectoryAsync scales across 100 RTL files and caches unchanged mtimes", async () => {
  const dir = makeTempDir("sp_midscale_");
  try {
    clearRtlParseCache();
    for (let i = 0; i < 99; i++) {
      const next = i > 0 ? `blk_${i - 1} u_sub(.clk(clk));` : "";
      fs.writeFileSync(
        path.join(dir, `blk_${i}.sv`),
        `module blk_${i}(input logic clk, output logic q); ${next} always_ff @(posedge clk) q <= ~q; endmodule\n`
      );
    }
    fs.writeFileSync(
      path.join(dir, "soc_mid_top.sv"),
      `module soc_mid_top(input logic clk, output logic q); blk_98 u_root(.clk(clk), .q(q)); endmodule\n`
    );

    const t0 = performance.now();
    const scan1 = await scanWorkspaceDirectoryAsync(dir);
    const coldMs = performance.now() - t0;

    const t1 = performance.now();
    const scan2 = await scanWorkspaceDirectoryAsync(dir);
    const warmMs = performance.now() - t1;

    assert.equal(scan1.rtlFiles.length, 100);
    assert.equal(scan2.modules.length, 100);
    const hier = analyzeRtlHierarchy(scan1.modules, "", true);
    assert.equal(hier.detectedTopModule, "soc_mid_top");
    assert.ok(warmMs <= coldMs + 25, `Warm cached scan (${warmMs.toFixed(1)}ms) should match or beat cold scan (${coldMs.toFixed(1)}ms)`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
