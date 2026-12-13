import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Module from "node:module";

// Reuse the VS Code module stub so preflight imports run cleanly inside Node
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
      extensions: { getExtension: () => undefined },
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

import {
  loadProfileFile,
  parseVerilatorDiagnostics,
  resolveEffectiveSimTarget,
  saveProfileFile,
  validateProjectConfig,
} from "../src/preflight";
import {
  analyzeRtlHierarchy,
  clearRtlParseCache,
  detectProjectPresets,
  parseRtlFile,
} from "../src/rtlParser";
import { generateStarterTestbench } from "../src/tbGenerator";
import type { SimulationConfig, WorkspaceScanResult } from "../src/types";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeDefaultConfig(overrides: Partial<SimulationConfig> = {}): SimulationConfig {
  return {
    topModule: "",
    topModuleAuto: true,
    pruneUninstantiated: true,
    rtlFiles: [],
    includeDirs: [],
    libDirs: [],
    libExts: [".v", ".sv"],
    defines: [],
    parameters: [],
    testFilePath: "",
    testcase: "",
    simMode: "auto",
    svTbTopModule: "",
    enableCoverage: false,
    traceFormat: "fst",
    traceStructs: true,
    traceDepth: 0,
    traceMaxArray: 0,
    timing: false,
    noFatal: false,
    timescale: "1ns/1ps",
    seed: "",
    timeoutSec: 120,
    maxSignals: 40,
    autoOpenVaporView: true,
    autoPopulateNets: true,
    preserveCustomNets: true,
    extraVerilatorArgs: [],
    plusargs: [],
    ...overrides,
  };
}

test("rtlParser detects Pure-SV testbench modules, un-modported interfaces, and selects DUT over TB as top", () => {
  clearRtlParseCache();
  const dir = makeTempDir("sp_v03_svtb_");
  try {
    const dutFile = path.join(dir, "dma_dut.sv");
    const tbFile = path.join(dir, "tb_dma.sv");
    fs.writeFileSync(
      dutFile,
      `
interface axi_if(input logic clk);
  logic valid;
endinterface

module dma_dut (
  input logic clk,
  input logic rst_n,
  axi_if m_axi,
  output logic done
);
  assign done = 1'b1;
endmodule
`
    );
    fs.writeFileSync(
      tbFile,
      `
\`timescale 1ns/1ps
module tb_dma;
  logic clk = 0;
  always #5 clk = ~clk;
  axi_if u_if(.clk(clk));
  dma_dut u_dut(.clk(clk), .rst_n(1'b1), .m_axi(u_if), .done());
  initial begin
    $finish;
  end
endmodule
`
    );

    const parsedDut = parseRtlFile(dutFile);
    const parsedTb = parseRtlFile(tbFile);
    const dutMod = parsedDut.find((m) => m.name === "dma_dut");
    const tbMod = parsedTb.find((m) => m.name === "tb_dma");

    assert.ok(dutMod, "dut module parsed");
    assert.ok(tbMod, "sv testbench module parsed");
    assert.equal(dutMod.isTestbench, false);
    assert.equal(tbMod.isTestbench, true);
    assert.equal(tbMod.hasDumpfile, false);
    assert.ok(
      dutMod.ports.some((p) => p.name === "m_axi" && p.isInterface),
      "un-modported interface port recognized as isInterface"
    );

    const hier = analyzeRtlHierarchy([...parsedDut, ...parsedTb], "", true);
    assert.equal(hier.detectedTopModule, "dma_dut", "DUT remains primary schematic/hierarchy top over SV testbench");
    assert.deepEqual(hier.svTestbenchModules, ["tb_dma"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveEffectiveSimTarget auto-switches between Python and Pure-SV --binary", () => {
  const dir = makeTempDir("sp_v03_eff_");
  try {
    const pyTb = path.join(dir, "test_dut.py");
    fs.writeFileSync(pyTb, "import cocotb\n");
    const rtlSv = path.join(dir, "dut.sv");
    const tbSv = path.join(dir, "tb_dut.sv");
    fs.writeFileSync(rtlSv, "module dut(input logic clk); endmodule\n");
    fs.writeFileSync(tbSv, "module tb_dut; logic clk = 0; always #5 clk = ~clk; dut u0(.clk(clk)); endmodule\n");
    const mods = [...parseRtlFile(rtlSv), ...parseRtlFile(tbSv)];

    // Case 1: Auto with no .py TB but with SV TB -> sv_binary compiling tb_dut
    const effAutoSv = resolveEffectiveSimTarget(
      makeDefaultConfig({ topModule: "dut", simMode: "auto", testFilePath: "" }),
      mods,
      ["tb_dut"]
    );
    assert.equal(effAutoSv.runnerMode, "sv_binary");
    assert.equal(effAutoSv.compileTopModule, "tb_dut");
    assert.equal(effAutoSv.svTbTopModule, "tb_dut");

    // Case 2: Auto with valid .py TB -> python compiling dut
    const effAutoPy = resolveEffectiveSimTarget(
      makeDefaultConfig({ topModule: "dut", simMode: "auto", testFilePath: pyTb }),
      mods,
      ["tb_dut"]
    );
    assert.equal(effAutoPy.runnerMode, "python");
    assert.equal(effAutoPy.compileTopModule, "dut");

    // Case 3: Explicit sv_binary override wins even when .py TB is present
    const effForceSv = resolveEffectiveSimTarget(
      makeDefaultConfig({ topModule: "dut", simMode: "sv_binary", svTbTopModule: "tb_dut", testFilePath: pyTb }),
      mods,
      ["tb_dut"]
    );
    assert.equal(effForceSv.runnerMode, "sv_binary");
    assert.equal(effForceSv.compileTopModule, "tb_dut");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("generateStarterTestbench emits self-checking Pure-SV template for sv framework", () => {
  const dir = makeTempDir("sp_v03_gen_");
  try {
    const svPath = path.join(dir, "fifo.sv");
    fs.writeFileSync(
      svPath,
      `
module fifo (
  input  logic       clk,
  input  logic       rst_n,
  input  logic [7:0] wr_data,
  input  logic       wr_en,
  output logic [7:0] rd_data
);
endmodule
`
    );
    const mod = parseRtlFile(svPath)[0];
    const svTb = generateStarterTestbench(mod, "sv");
    assert.ok(svTb.includes("module tb_fifo;"));
    assert.ok(svTb.includes("always #5 clk = ~clk;"));
    assert.ok(svTb.includes("fifo u_dut ("));
    assert.ok(svTb.includes("[PASS] test_fifo_smoke"));
    assert.ok(svTb.includes("$fatal(1,"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parseVerilatorDiagnostics parses runtime SV [time] assertions and compile diagnostics", () => {
  const lines = [
    "[45] %Error: /mnt/c/work/tb_packet_arb.sv:69: Assertion failed in TOP.tb_packet_arb",
    "%Warning-WIDTH: /mnt/c/work/packet_arb.sv:42:10: Operator ASSIGN expects 4 bits",
  ];
  const diags = parseVerilatorDiagnostics(lines, "Ubuntu");
  assert.equal(diags.length, 2);
  assert.equal(diags[0].severity, "error");
  assert.equal(diags[0].line, 69);
  assert.ok(diags[0].filePath.endsWith("tb_packet_arb.sv"));
  assert.equal(diags[1].severity, "warning");
  assert.equal(diags[1].code, "WIDTH");
  assert.equal(diags[1].column, 10);
});

test("profile save/load round-trips v0.3 fields and validateProjectConfig checks Pure-SV rules", () => {
  const dir = makeTempDir("sp_v03_prof_");
  try {
    const rtlSv = path.join(dir, "rtl", "dut.sv");
    const tbSv = path.join(dir, "tb", "tb_dut.sv");
    fs.mkdirSync(path.dirname(rtlSv), { recursive: true });
    fs.mkdirSync(path.dirname(tbSv), { recursive: true });
    fs.writeFileSync(rtlSv, "module dut(input logic clk, output logic q); assign q = 1'b1; endmodule\n");
    fs.writeFileSync(tbSv, "module tb_dut; logic clk = 0; always #5 clk = ~clk; logic q; dut u(.clk,.q); endmodule\n");

    const cfg = makeDefaultConfig({
      topModule: "dut",
      topModuleAuto: false,
      pruneUninstantiated: true,
      simMode: "sv_binary",
      svTbTopModule: "tb_dut",
      enableCoverage: true,
      rtlFiles: [rtlSv, tbSv],
      timing: false,
    });
    saveProfileFile(dir, cfg);
    const loaded = loadProfileFile(dir);
    assert.ok(loaded);
    assert.equal(loaded.simMode, "sv_binary");
    assert.equal(loaded.svTbTopModule, "tb_dut");
    assert.equal(loaded.enableCoverage, true);
    assert.equal(loaded.topModuleAuto, false);

    // Preset detector finds Pure-SV subproject even without Python files
    const presets = detectProjectPresets(path.dirname(dir), [rtlSv, tbSv], [], []);
    assert.equal(presets.length, 1);

    const mods = [...parseRtlFile(rtlSv), ...parseRtlFile(tbSv)];
    const scan: WorkspaceScanResult = {
      workspaceRoot: dir,
      rtlFiles: [rtlSv, tbSv],
      headerFiles: [],
      pythonFiles: [],
      filelistFiles: [],
      modules: mods,
      testFiles: [],
      presets: [],
    };
    const issuesSv = validateProjectConfig(cfg, scan, "sim");
    assert.ok(
      !issuesSv.some((i) => i.id === "needs-timing"),
      "Pure-SV runner auto-enables --timing so manual --timing warning is suppressed"
    );

    const issuesPy = validateProjectConfig(
      makeDefaultConfig({
        topModule: "dut",
        simMode: "python",
        pruneUninstantiated: false,
        rtlFiles: [rtlSv, tbSv],
        testFilePath: "",
        timing: false,
      }),
      scan,
      "sim"
    );
    assert.ok(
      issuesPy.some((i) => i.id === "needs-timing" || i.quickFixId === "enableTiming"),
      "Python mode with #delay constructs triggers --timing quick-fix hint"
    );

    const issuesNoSvTb = validateProjectConfig(
      makeDefaultConfig({
        topModule: "dut",
        simMode: "sv_binary",
        svTbTopModule: "",
        rtlFiles: [rtlSv],
      }),
      scan,
      "sim"
    );
    assert.ok(
      issuesNoSvTb.some((i) => i.quickFixId === "generateSvTb"),
      "Pure-SV mode missing testbench offers generateSvTb quick fix"
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
