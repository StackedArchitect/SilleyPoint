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
      Uri: { file: (p: string) => ({ fsPath: p, toString: () => `file://${p}` }) },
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

import { loadProfileFile, saveProfileFile, validateProjectConfig } from "../src/preflight";
import { executeRegressionSweep } from "../src/regressionRunner";
import { computeReachableCompileFiles, parseFilelist, parseRtlFile } from "../src/rtlParser";
import { loadAnalysisJson, loadCrossTracesAsync, SimulationRunner } from "../src/simRunner";
import type { SimulationConfig, SimulationResult, WorkspaceScanResult } from "../src/types";

function makeBaseConfig(overrides: Partial<SimulationConfig> = {}): SimulationConfig {
  return {
    topModule: "riscv_soc_top",
    topModuleAuto: false,
    pruneUninstantiated: true,
    rtlFiles: [],
    includeDirs: [],
    libDirs: [],
    libExts: [".v", ".sv"],
    defines: [],
    parameters: [],
    testFilePath: "",
    testcase: "",
    simMode: "sv_binary",
    svTbTopModule: "tb_riscv_6stage",
    enableCoverage: true,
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
    verilatorThreads: 2,
    autoOpenVaporView: true,
    autoPopulateNets: true,
    preserveCustomNets: true,
    ...overrides,
  };
}

test("v0.5 parseFilelist expands env variables and extracts .hex/.mem dataFiles", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp_v05_fl_"));
  try {
    fs.mkdirSync(path.join(dir, "rtl"), { recursive: true });
    fs.mkdirSync(path.join(dir, "mem"), { recursive: true });
    fs.writeFileSync(path.join(dir, "rtl", "top.sv"), "module top; endmodule\n");
    fs.writeFileSync(path.join(dir, "mem", "prog.hex"), "00000013\n");
    fs.writeFileSync(
      path.join(dir, "files.f"),
      [
        "+incdir+$(PWD)/rtl",
        "${PROJ_ROOT}/rtl/top.sv",
        "mem/prog.hex",
      ].join("\n")
    );

    const parsed = parseFilelist(path.join(dir, "files.f"));
    assert.equal(parsed.warnings.length, 0);
    assert.ok(parsed.includeDirs.some((d) => d.endsWith(path.join(dir, "rtl")) || path.resolve(d) === path.resolve(dir, "rtl")));
    assert.ok(parsed.rtlFiles.some((f) => f.endsWith("top.sv")));
    assert.ok(parsed.dataFiles.some((f) => f.endsWith("prog.hex")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.5 profile save/load preserves dataFiles, verilatorThreads, and traceOnFailOnly", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp_v05_prof_"));
  try {
    const rtlPath = path.join(dir, "rtl", "rom.sv");
    const memPath = path.join(dir, "mem", "init.hex");
    fs.mkdirSync(path.dirname(rtlPath), { recursive: true });
    fs.mkdirSync(path.dirname(memPath), { recursive: true });
    fs.writeFileSync(rtlPath, 'module rom; logic [31:0] m [0:15]; initial $readmemh("mem/init.hex", m); endmodule\n');
    fs.writeFileSync(memPath, "00000000\n");

    const cfg = makeBaseConfig({
      topModule: "rom",
      rtlFiles: [rtlPath],
      dataFiles: [memPath],
      verilatorThreads: 4,
      regressionSpec: {
        testTargets: ["t1"],
        parameterSets: ["W=32"],
        seeds: ["1", "2"],
        concurrency: 2,
        traceOnFailOnly: true,
      },
    });
    saveProfileFile(dir, cfg);
    const rawSaved = JSON.parse(fs.readFileSync(path.join(dir, ".silleypoint.json"), "utf-8")) as {
      dataFiles?: string[];
    };
    assert.deepEqual(rawSaved.dataFiles, ["mem/init.hex"]);
    const loaded = loadProfileFile(dir);
    assert.ok(loaded);
    assert.deepEqual(loaded.dataFiles, [memPath]);
    assert.equal(loaded.verilatorThreads, 4);
    assert.equal(loaded.regressionSpec?.traceOnFailOnly, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.5 preflight detects $readmemh missing dataFiles and resolves when staged", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp_v05_pf_"));
  try {
    const rtlPath = path.join(dir, "imem.sv");
    const tbPath = path.join(dir, "tb_imem.sv");
    fs.writeFileSync(
      rtlPath,
      'module imem(input logic clk); logic [31:0] mem[0:15]; initial $readmemh("mem/prog.hex", mem); endmodule\n'
    );
    fs.writeFileSync(tbPath, "module tb_imem; logic clk; imem dut(.clk); initial $finish; endmodule\n");

    const scan: WorkspaceScanResult = {
      workspaceRoot: dir,
      rtlFiles: [rtlPath, tbPath],
      headerFiles: [],
      pythonFiles: [],
      filelistFiles: [],
      modules: [...parseRtlFile(rtlPath), ...parseRtlFile(tbPath)],
      testFiles: [],
      presets: [],
    };

    const issuesMissing = validateProjectConfig(
      makeBaseConfig({ topModule: "imem", svTbTopModule: "tb_imem", rtlFiles: [rtlPath, tbPath], dataFiles: [] }),
      scan,
      "sim"
    );
    const readmemIssue = issuesMissing.find((i) => i.id === "missing-data-files");
    assert.ok(readmemIssue, "expected preflight warning for missing $readmemh dataFiles");
    assert.equal(readmemIssue?.quickFixId, "uploadDataFiles");

    const issuesStaged = validateProjectConfig(
      makeBaseConfig({
        topModule: "imem",
        svTbTopModule: "tb_imem",
        rtlFiles: [rtlPath, tbPath],
        dataFiles: ["mem/prog.hex"],
      }),
      scan,
      "sim"
    );
    assert.equal(issuesStaged.some((i) => i.id === "missing-data-files"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.5 loadAnalysisJson & loadCrossTracesAsync handle memory_arrays and offloaded cross_traces", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp_v05_ana_"));
  try {
    const analysisPath = path.join(dir, "analysis.json");
    const crossPath = path.join(dir, "cross_traces.json");
    fs.writeFileSync(
      crossPath,
      JSON.stringify({
        "riscv_soc_top.u_core.stall_if": {
          instance_path: "riscv_soc_top.u_core.stall_if",
          net_name: "stall_if",
          upstream: [
            {
              scope_id: "riscv_soc_top.u_core.u_hazard",
              node_id: "comb_1",
              node_label: "always_comb",
              pin_name: "stall_if_o",
              net_name: "stall_if",
              file_path: path.join(dir, "hazard.sv"),
              line: 42,
              is_cdc: true,
            },
          ],
          downstream: [],
        },
      })
    );
    fs.writeFileSync(
      analysisPath,
      JSON.stringify({
        top_module: "riscv_soc_top",
        mode: "simulation",
        timescale: "1ns",
        end_time: 1270,
        total_waveform_signals: 303,
        selected_count: 40,
        dead_count: 2,
        total_scopes: 10,
        analyze_ms: 21.5,
        hierarchy: null,
        scope_manifest: {},
        schematics: {},
        relevant_nets: [],
        cross_traces: {},
        cross_traces_rel_path: "cross_traces.json",
        memory_arrays: [
          {
            instance_path: "tb_riscv_6stage.u_dut.u_core.u_regfile.regs",
            scope_id: "riscv_soc_top.u_core.u_regfile",
            name: "regs",
            depth: 32,
            width: 32,
            active_elements: 16,
            file_path: path.join(dir, "regfile.sv"),
            line: 18,
            elem_template: "tb_riscv_6stage.u_dut.u_core.u_regfile.regs.[{i}]",
          },
        ],
      })
    );

    const parsed = loadAnalysisJson(analysisPath, "Ubuntu");
    assert.ok(parsed);
    assert.equal(parsed.cross_traces_rel_path, "cross_traces.json");
    assert.equal(parsed.memory_arrays?.length, 1);
    assert.equal(parsed.memory_arrays?.[0]?.depth, 32);

    const traces = await loadCrossTracesAsync(dir, parsed.cross_traces_rel_path!, "Ubuntu");
    assert.ok(traces);
    assert.equal(traces["riscv_soc_top.u_core.stall_if"]?.upstream[0]?.is_cdc, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.5 regression traceOnFailOnly runs fast pass first then re-runs failed cell with waveform trace", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp_v05_reg_"));
  try {
    const calls: Array<{ seed: string; traceFormat: string }> = [];
    const mockRunner = {
      async run(
        _projectRoot: string,
        cfg: SimulationConfig,
        _mode: "sim" | "elaborate",
        _onLine: (l: string) => void,
        _onStage: unknown,
        opts?: { simBuildDir?: string; outDir?: string }
      ): Promise<SimulationResult> {
        calls.push({ seed: cfg.seed, traceFormat: cfg.traceFormat });
        const outDir = opts?.outDir || path.join(dir, "out");
        fs.mkdirSync(outDir, { recursive: true });
        const wavePath = path.join(outDir, "dump.fst");
        if (cfg.traceFormat !== "none") {
          fs.writeFileSync(wavePath, "FST_DUMMY");
        }
        const passed = cfg.seed === "101";
        return {
          passed,
          timedOut: false,
          cancelled: false,
          exitCode: passed ? 0 : 1,
          durationSec: 0.1,
          waveformPath: cfg.traceFormat !== "none" ? wavePath : undefined,
          testResults: [],
          diagnostics: [],
        };
      },
      async mergeCoverage() {
        return {};
      },
    } as unknown as SimulationRunner;

    const summary = await executeRegressionSweep({
      runner: mockRunner,
      projectRoot: dir,
      baseConfig: makeBaseConfig({ traceFormat: "fst" }),
      spec: {
        testTargets: [],
        parameterSets: [],
        seeds: ["101", "202"],
        concurrency: 2,
        traceOnFailOnly: true,
      },
      runnerMode: "sv_binary",
      onLine: () => {},
      onCellUpdate: () => {},
    });

    assert.equal(summary.passedCells, 1);
    assert.equal(summary.failedCells, 1);
    // Two calls in phase 1 (both traceFormat="none"), one re-run call in phase 2 for seed=202 with "fst"
    assert.equal(calls.filter((c) => c.traceFormat === "none").length, 2);
    assert.deepEqual(
      calls.filter((c) => c.traceFormat === "fst"),
      [{ seed: "202", traceFormat: "fst" }]
    );
    const failedCell = summary.cells.find((c) => c.seed === "202");
    assert.ok(failedCell?.waveformPath?.endsWith("dump.fst"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.5 riscv_6stage_pipeline example preset resolves files.f, RTL, and mem/hazard_suite.hex", () => {
  const candidates = [
    path.resolve(__dirname, "../../..", "examples", "riscv_6stage_pipeline"),
    path.resolve(process.cwd(), "..", "examples", "riscv_6stage_pipeline"),
  ];
  const exDir = candidates.find((c) => fs.existsSync(c));
  assert.ok(exDir, `Expected examples/riscv_6stage_pipeline near ${candidates.join(" or ")}`);
  const prof = loadProfileFile(exDir);
  assert.ok(prof);
  assert.equal(prof.topModule, "riscv_soc_top");
  assert.ok((prof.dataFiles || []).some((d) => d.includes("hazard_suite.hex")));
  const parsed = parseFilelist(path.join(exDir, "files.f"));
  assert.equal(parsed.warnings.length, 0);
  assert.ok(parsed.rtlFiles.length >= 12);
  assert.ok(parsed.includeDirs.some((d) => path.basename(d) === "rtl"));
  assert.ok(parsed.rtlFiles.some((f) => f.endsWith("riscv_csr_trap.v")));
  assert.ok(parsed.rtlFiles.some((f) => f.endsWith("riscv_sva_monitor.sv")));
  assert.ok(parsed.dataFiles.some((f) => f.endsWith("hazard_suite.hex")));
});

test("v0.6.2 riscv_6stage_pipeline Verilog-2001 baseline & SVA bind reachability", () => {
  const candidates = [
    path.resolve(__dirname, "../../..", "examples", "riscv_6stage_pipeline"),
    path.resolve(process.cwd(), "..", "examples", "riscv_6stage_pipeline"),
  ];
  const exDir = candidates.find((c) => fs.existsSync(c));
  assert.ok(exDir, `Expected examples/riscv_6stage_pipeline near ${candidates.join(" or ")}`);
  const parsed = parseFilelist(path.join(exDir, "files.f"));
  assert.equal(parsed.warnings.length, 0);

  const mods = parsed.rtlFiles.flatMap((fp) => parseRtlFile(fp));
  assert.ok(mods.some((m) => m.name === "riscv_soc_top"));
  assert.ok(mods.some((m) => m.name === "riscv_csr_trap"));

  const pyReach = computeReachableCompileFiles("riscv_soc_top", parsed.rtlFiles, mods);
  assert.ok(
    pyReach.reachableFiles.some((f) => f.endsWith("riscv_sva_monitor.sv")),
    "Bound SVA monitor must remain reachable when compiling riscv_soc_top for pyuvm/cocotb"
  );
  assert.ok(
    pyReach.unusedFiles.some((f) => f.endsWith("tb_riscv_6stage.sv")),
    "Standalone SV TB should be excluded when compiling riscv_soc_top"
  );
  assert.equal(pyReach.unusedFiles.length, 1);

  const svReach = computeReachableCompileFiles("tb_riscv_6stage", parsed.rtlFiles, mods);
  assert.equal(svReach.unusedFiles.length, 0, "All RTL + SVA bind + SV TB files should remain reachable");

  const rtlFiles = fs
    .readdirSync(path.join(exDir, "rtl"))
    .filter((n) => n.endsWith(".v"))
    .map((n) => path.join(exDir, "rtl", n));
  assert.equal(rtlFiles.length, 10);
  for (const fp of rtlFiles) {
    const src = fs
      .readFileSync(fp, "utf-8")
      .replace(/\/\/.*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!/\b(always_ff|always_comb|always_latch|logic|interface|modport|typedef|enum|struct)\b/.test(src), `Pure Verilog-2001 violation in ${fp}`);
  }
});
