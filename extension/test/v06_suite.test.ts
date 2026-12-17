import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Module from "node:module";

const origLoad = (Module as unknown as { _load: (req: string, parent: unknown, isMain: boolean) => unknown })._load;
(Module as unknown as { _load: (req: string, parent: unknown, isMain: boolean) => unknown })._load = function (
  request: string,
  parent: unknown,
  isMain: boolean
) {
  if (request === "vscode") {
    return {
      ViewColumn: { Beside: 2 },
      OverviewRulerLane: { Left: 1, Right: 2 },
      Uri: {
        file: (p: string) => ({ fsPath: p, toString: () => `file://${p}` }),
        parse: (s: string) => ({ fsPath: s.replace(/^file:\/\//, "") }),
      },
      extensions: { getExtension: () => undefined },
      commands: { executeCommand: async () => ({}) },
      workspace: { getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) },
      window: {
        visibleTextEditors: [],
        createTextEditorDecorationType: () => ({ _id: "mock", dispose: () => {} }),
        tabGroups: { all: [] },
      },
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

import { resolveEffectiveSimTarget, validateProjectConfig } from "../src/preflight";
import {
  analyzeRtlHierarchy,
  rustScanToWorkspaceResult,
  scanWorkspaceDirectoryAsync,
} from "../src/rtlParser";
import type { SimulationConfig, WorkspaceScanResult } from "../src/types";

function makeConfig(overrides: Partial<SimulationConfig> = {}): SimulationConfig {
  return {
    topModule: "alu_top",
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
    enableAssertions: true,
    traceFormat: "fst",
    traceStructs: true,
    traceDepth: 0,
    traceMaxArray: 0,
    timing: true,
    noFatal: false,
    timescale: "1ns/1ps",
    seed: "",
    timeoutSec: 120,
    maxSignals: 40,
    extraVerilatorArgs: [],
    plusargs: [],
    dataFiles: [],
    verilatorThreads: 0,
    autoOpenVaporView: true,
    autoPopulateNets: true,
    preserveCustomNets: true,
    ...overrides,
  };
}

test("v0.6 rustScanToWorkspaceResult converts parallel Rust scan output faithfully", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp_v06_rust_conv_"));
  try {
    const dvDir = path.join(dir, "dv");
    const hdlDir = path.join(dir, "hdl");
    fs.mkdirSync(dvDir, { recursive: true });
    fs.mkdirSync(hdlDir, { recursive: true });
    const pyPath = path.join(dvDir, "test_alu_uvm.py");
    fs.writeFileSync(
      pyPath,
      "import cocotb\nimport pyuvm\n@pyuvm.test()\nasync def smoke(dut): pass\n@cocotb.test()\nasync def corner(dut): pass\n"
    );

    const converted = rustScanToWorkspaceResult(
      {
        scan_ms: 4.2,
        root: "/mnt/c/proj",
        rtl_files: ["/mnt/c/proj/hdl/alu.sv", "/mnt/c/proj/hdl/pkg.sv", "/mnt/c/proj/dv/alu_tb.sv"],
        header_files: ["/mnt/c/proj/hdl/defs.svh"],
        data_files: ["/mnt/c/proj/hdl/init.hex"],
        python_files: ["/mnt/c/proj/dv/test_alu_uvm.py"],
        filelist_files: ["/mnt/c/proj/compile.f"],
        rtl_meta: [
          { path: "/mnt/c/proj/hdl/alu.sv", includes: ["defs.svh"], has_dumpfile: false },
          { path: "/mnt/c/proj/dv/alu_tb.sv", includes: [], has_dumpfile: true, is_testbench_file: true },
        ],
        modules: [
          {
            name: "alu_pkg",
            kind: "package",
            is_package: true,
            file_path: "/mnt/c/proj/hdl/pkg.sv",
            line: 1,
          },
          {
            name: "alu_top",
            kind: "module",
            file_path: "/mnt/c/proj/hdl/alu.sv",
            line: 3,
            ports: [
              { name: "clk", direction: "input" },
              { name: "y", direction: "output", width: "[31:0]" },
            ],
            packages_used: ["alu_pkg"],
            instantiations: [{ module_name: "alu_core", instance_name: "u_core", line: 10 }],
          },
          {
            name: "alu_tb",
            kind: "module",
            is_testbench: true,
            file_path: "/mnt/c/proj/dv/alu_tb.sv",
            line: 1,
            has_dumpfile: true,
            instantiations: [{ module_name: "alu_top", instance_name: "dut", line: 5 }],
          },
        ],
      },
      dir,
      (p) => (p.endsWith("test_alu_uvm.py") ? pyPath : p)
    );

    assert.equal(converted.rtlFiles.length, 3);
    assert.ok(converted.rtlFiles[0].endsWith("pkg.sv"), "packages must sort first");
    assert.equal(converted.dataFiles?.length, 1);
    assert.equal(converted.testFiles.length, 1);
    assert.equal(converted.testFiles[0].tests.length, 2);

    const topMod = converted.modules.find((m) => m.name === "alu_top");
    assert.ok(topMod);
    assert.deepEqual(topMod.importedPackages, ["alu_pkg"]);
    assert.equal(topMod.ports[1].bitWidth, 32);

    const tbMod = converted.modules.find((m) => m.name === "alu_tb");
    assert.ok(tbMod?.isTestbench);
    assert.ok(tbMod?.hasDumpfile);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.6 arbitrary workspace scanner supports .vc filelists and dual SV + Python TB switching", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp_v06_arb_"));
  try {
    const src = path.join(dir, "rtl");
    const tb = path.join(dir, "bench");
    fs.mkdirSync(src, { recursive: true });
    fs.mkdirSync(tb, { recursive: true });

    const rtlFile = path.join(src, "counter.sv");
    const svTbFile = path.join(tb, "custom_verify.sv");
    const pyTbFile = path.join(tb, "test_counter.py");
    const vcFile = path.join(dir, "filelist.vc");

    fs.writeFileSync(
      rtlFile,
      "module counter(input logic clk, input logic rst_n, output logic [7:0] q);\n  always_ff @(posedge clk) q <= rst_n ? q + 1'b1 : 8'd0;\nendmodule\n"
    );
    fs.writeFileSync(
      svTbFile,
      "module custom_verify;\n  logic clk = 0; logic rst_n = 0; logic [7:0] q;\n  counter dut(.clk(clk), .rst_n(rst_n), .q(q));\n  initial begin $dumpfile(\"wave.fst\"); #10 $finish; end\nendmodule\n"
    );
    fs.writeFileSync(
      pyTbFile,
      "import cocotb\n@cocotb.test()\nasync def smoke(dut):\n  pass\n"
    );
    fs.writeFileSync(vcFile, "rtl/counter.sv\n");

    const scan: WorkspaceScanResult = await scanWorkspaceDirectoryAsync(dir);
    assert.ok(scan.filelistFiles.some((f) => f.endsWith("filelist.vc")));
    assert.equal(scan.testFiles.length, 1);

    const hier = analyzeRtlHierarchy(scan.modules, "");
    assert.equal(hier.activeTopModule, "counter");
    assert.ok(hier.svTestbenchModules?.includes("custom_verify"));

    // Switching explicitly between Python and Pure SystemVerilog flows isolates target top & validates cleanly
    const pyCfg = makeConfig({
      simMode: "python",
      topModule: "counter",
      rtlFiles: [rtlFile, svTbFile],
      testFilePath: pyTbFile,
    });
    const pyTarget = resolveEffectiveSimTarget(pyCfg, scan.modules, hier.svTestbenchModules);
    assert.equal(pyTarget.runnerMode, "python");
    assert.equal(pyTarget.compileTopModule, "counter");
    assert.equal(
      validateProjectConfig(pyCfg, scan, "sim").filter((i) => i.severity === "error").length,
      0
    );

    const svCfg = makeConfig({
      simMode: "sv_binary",
      topModule: "counter",
      svTbTopModule: "custom_verify",
      rtlFiles: [rtlFile, svTbFile],
      testFilePath: pyTbFile,
    });
    const svTarget = resolveEffectiveSimTarget(svCfg, scan.modules, hier.svTestbenchModules);
    assert.equal(svTarget.runnerMode, "sv_binary");
    assert.equal(svTarget.compileTopModule, "custom_verify");
    assert.equal(
      validateProjectConfig(svCfg, scan, "sim").filter((i) => i.severity === "error").length,
      0
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.6 viewProvider getHtml has balanced Studio card/details tags and zero duplicate steppers", () => {
  const vpPath = path.resolve(__dirname, "..", "..", "src", "viewProvider.ts");
  const src = fs.readFileSync(vpPath, "utf-8");
  const idx = src.indexOf('return `<!DOCTYPE html>');
  assert.ok(idx > 0);
  const setupSliceStart = src.indexOf('<div class="tab-panel active" data-panel="setup">', idx);
  const schemPanelStart = src.indexOf('<div class="tab-panel schematic-panel"', idx);
  assert.ok(setupSliceStart > 0 && schemPanelStart > setupSliceStart);
  const setupHtml = src.slice(setupSliceStart, schemPanelStart);

  const openDivs = (setupHtml.match(/<div\b/g) || []).length;
  const closeDivs = (setupHtml.match(/<\/div>/g) || []).length;
  assert.equal(openDivs, closeDivs, `Unbalanced <div> inside Setup panel: ${openDivs} open vs ${closeDivs} close`);

  const openDetails = (setupHtml.match(/<details\b/g) || []).length;
  const closeDetails = (setupHtml.match(/<\/details>/g) || []).length;
  assert.equal(openDetails, closeDetails);

  assert.ok(src.includes('id="flowSegmented"'));
  assert.ok(src.includes('id="svTbFileList"'));
  assert.ok(src.includes('id="progressTrack"'));
  assert.ok(!src.includes("Hover any toolbar button to see its action."));
});
