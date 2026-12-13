import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Module from "node:module";

interface RecordedDecoration {
  key: string;
  count: number;
}

const decoCalls: RecordedDecoration[] = [];
let decoIdSeq = 0;
let mockEditors: Array<{
  document: { uri: { fsPath: string }; lineCount: number };
  setDecorations: (type: { _id: string }, opts: Array<unknown>) => void;
}> = [];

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
        get visibleTextEditors() {
          return mockEditors;
        },
        createTextEditorDecorationType: () => ({
          _id: `deco_${++decoIdSeq}`,
          dispose: () => {},
        }),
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

import { CoverageGutterManager } from "../src/editorDecorations";
import { loadProfileFile, saveProfileFile } from "../src/preflight";
import {
  computeCellBuildKey,
  expandRegressionCells,
  parseParameterSetString,
} from "../src/regressionRunner";
import { loadAnalysisJson } from "../src/simRunner";
import type { SimulationConfig } from "../src/types";

function makeDefaultConfig(overrides: Partial<SimulationConfig> = {}): SimulationConfig {
  return {
    topModule: "packet_arb_dut",
    topModuleAuto: false,
    pruneUninstantiated: true,
    rtlFiles: ["/tmp/rtl/packet_arb_dut.sv"],
    includeDirs: [],
    libDirs: [],
    libExts: [".v", ".sv"],
    defines: [],
    parameters: [],
    testFilePath: "/tmp/tb/test_arb.py",
    testcase: "",
    simMode: "auto",
    svTbTopModule: "",
    enableCoverage: true,
    enableAssertions: true,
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

test("regressionRunner expands cartesian sweep and reuses build keys across seeds with matching parameters", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp_v04_reg_"));
  try {
    const cfg = makeDefaultConfig({ testFilePath: path.join(dir, "test_arb.py") });
    const plans = expandRegressionCells(
      dir,
      cfg,
      {
        testTargets: ["test_smoke", "test_burst"],
        parameterSets: ["LANES=4, DEPTH=8", "LANES=4, DEPTH=16"],
        seeds: ["101", "202"],
        concurrency: 2,
      },
      "python"
    );

    assert.equal(plans.length, 8);
    assert.deepEqual(parseParameterSetString("LANES=4; DEPTH=8"), ["LANES=4", "DEPTH=8"]);

    // Cells 1 & 2 differ only by seed under identical testTarget + parameterSet -> must share buildKey
    assert.equal(plans[0].buildKey, plans[1].buildKey);
    assert.notEqual(plans[0].outDirHost, plans[1].outDirHost);

    // Parameter set changes must produce a distinct Verilator buildKey
    assert.notEqual(plans[0].buildKey, plans[2].buildKey);

    // Pure-SV mode supports module names & plusarg fallback testcases
    const svCfg = makeDefaultConfig({
      simMode: "sv_binary",
      svTbTopModule: "tb_packet_arb",
      testFilePath: "",
    });
    const svPlans = expandRegressionCells(
      dir,
      svCfg,
      {
        testTargets: ["tb_packet_arb", "stress_mode"],
        parameterSets: ["LANES=4"],
        seeds: ["77"],
      },
      "sv_binary",
      ["tb_packet_arb"]
    );
    assert.equal(svPlans.length, 2);
    assert.equal(svPlans[0].cellConfig.svTbTopModule, "tb_packet_arb");
    assert.ok(svPlans[1].cellConfig.plusargs.includes("+TESTCASE=stress_mode"));
    assert.equal(computeCellBuildKey(svPlans[0].cellConfig, "sv_binary"), computeCellBuildKey(svPlans[1].cellConfig, "sv_binary"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("preflight round-trips v0.4 enableAssertions and regressionSpec in .silleypoint.json", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp_v04_prof_"));
  try {
    const rtl = path.join(dir, "dut.sv");
    fs.writeFileSync(rtl, "module dut; endmodule\n");
    const cfg = makeDefaultConfig({
      rtlFiles: [rtl],
      testFilePath: "",
      enableAssertions: false,
      regressionSpec: {
        testTargets: ["t1", "t2"],
        parameterSets: ["W=8", "W=16"],
        seeds: ["1", "2"],
        concurrency: 3,
      },
    });
    saveProfileFile(dir, cfg);
    const loaded = loadProfileFile(dir);
    assert.ok(loaded);
    assert.equal(loaded.enableAssertions, false);
    assert.deepEqual(loaded.regressionSpec, cfg.regressionSpec);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("simRunner loadAnalysisJson parses v0.4 SVA points, cross_traces, netlist_diff and clock_edges", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp_v04_json_"));
  try {
    const analysisPath = path.join(dir, "analysis.json");
    const samplePath = path.join(dir, "dut.sv");
    fs.writeFileSync(
      analysisPath,
      JSON.stringify({
        top_module: "top",
        timescale: "1ns",
        end_time: 120,
        total_waveform_signals: 12,
        selected_count: 4,
        analyze_ms: 9,
        primary_clock: "clk",
        clock_edges: [5, 15, 25, 35],
        hierarchy: null,
        schematics: {},
        relevant_nets: [],
        cross_traces: {
          "top.req": {
            instance_path: "top.req",
            net_name: "req",
            upstream: [
              {
                instance_path: "top.u_src.req_q",
                scope_id: "top.u_src",
                module_name: "src_mod",
                signal_name: "req_q",
                block_label: "ff_req",
                direction: "driver",
                file_path: samplePath,
                line: 42,
                is_cdc: true,
              },
            ],
            downstream: [],
          },
        },
        netlist_diff: {
          prev_scope_count: 1,
          curr_scope_count: 2,
          added_scopes: ["top.u_new"],
          removed_scopes: [],
          added_blocks_count: 1,
          removed_blocks_count: 0,
          modified_blocks_count: 0,
          per_scope: {},
        },
        coverage: {
          line_pct: 90,
          line_covered: 9,
          line_total: 10,
          toggle_pct: 100,
          toggle_covered: 4,
          toggle_total: 4,
          branch_pct: 100,
          branch_covered: 2,
          branch_total: 2,
          user_pct: 50,
          user_covered: 1,
          user_total: 2,
          user_points: [
            { name: "cp_grant", file_path: samplePath, line: 12, hits: 3, kind: "cover_property" },
            { name: "cp_err", file_path: samplePath, line: 14, hits: 0, kind: "covergroup" },
          ],
          files: [
            {
              file_path: samplePath,
              line_hits: [10, 12],
              line_misses: [14],
              user_hits: [12],
              user_misses: [14],
              line_pct: 66.7,
              toggle_covered: 2,
              toggle_total: 2,
              toggle_pct: 100,
              branch_covered: 1,
              branch_total: 2,
            },
          ],
          modules: [],
        },
      })
    );

    const parsed = loadAnalysisJson(analysisPath, "Ubuntu");
    assert.ok(parsed);
    assert.equal(parsed.primary_clock, "clk");
    assert.deepEqual(parsed.clock_edges, [5, 15, 25, 35]);
    assert.equal(parsed.cross_traces?.["top.req"]?.upstream[0]?.is_cdc, true);
    assert.equal(parsed.netlist_diff?.added_blocks_count, 1);
    assert.equal(parsed.coverage?.user_covered, 1);
    assert.equal(parsed.coverage?.user_points?.length, 2);

    // Exercise CoverageGutterManager against mocked editor windows
    const mgr = new CoverageGutterManager();
    decoCalls.length = 0;
    mockEditors = [
      {
        document: { uri: { fsPath: samplePath }, lineCount: 30 },
        setDecorations: (t, opts) => {
          decoCalls.push({ key: t._id, count: opts.length });
        },
      },
    ];
    mgr.apply(parsed.coverage, true);
    assert.equal(decoCalls.length, 4);
    const totalDecorated = decoCalls.reduce((s, d) => s + d.count, 0);
    assert.equal(totalDecorated, 5); // 2 line_hits + 1 line_miss + 1 user_hit + 1 user_miss

    decoCalls.length = 0;
    mgr.apply(parsed.coverage, false);
    assert.equal(decoCalls.reduce((s, d) => s + d.count, 0), 0);
    mgr.dispose();
  } finally {
    mockEditors = [];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
