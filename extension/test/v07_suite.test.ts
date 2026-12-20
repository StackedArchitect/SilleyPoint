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

import { loadAnalysisJson, SimulationRunner } from "../src/simRunner";

test("v0.7 loadAnalysisJson converts lint_summary issue paths cleanly", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sp-v07-lint-"));
  try {
    const outPath = path.join(tmp, "analysis.json");
    fs.writeFileSync(
      outPath,
      JSON.stringify({
        top_module: "top",
        timescale: "1ns",
        end_time: 100,
        total_waveform_signals: 1,
        selected_count: 1,
        analyze_ms: 5,
        hierarchy: null,
        schematics: {},
        relevant_nets: [],
        lint_summary: {
          total_errors: 1,
          total_warnings: 2,
          total_ast_hazards: 0,
          issues: [
            {
              severity: "warning",
              code: "WIDTH",
              file_path: "/mnt/c/proj/rtl/top.v",
              line: 12,
              column: 4,
              message: "Operator expects 32 bits",
              scope_id: "top",
            },
          ],
          per_scope: {
            top: {
              errors: 1,
              warnings: 2,
              latches: 0,
              undriven: 0,
              multi_driver: 0,
              cdc: 0,
              dead_logic: 0,
              total: 3,
              self_errors: 1,
              self_warnings: 2,
              codes: ["WIDTH"],
            },
          },
        },
      }),
      "utf-8"
    );
    const loaded = loadAnalysisJson(outPath, "Ubuntu");
    assert.ok(loaded?.lint_summary);
    assert.equal(loaded.lint_summary.total_warnings, 2);
    assert.equal(loaded.lint_summary.per_scope.top.total, 3);
    assert.ok(loaded.lint_summary.issues[0].file_path.includes("top.v"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v0.7 webview scrubber uses serialized async loop, Full Hier default, and Lint Matrix", () => {
  const candidates = [
    path.resolve(__dirname, "../../..", "extension", "media", "webview.js"),
    path.resolve(process.cwd(), "media", "webview.js"),
  ];
  const jsPath = candidates.find((c) => fs.existsSync(c));
  assert.ok(jsPath, "Expected media/webview.js");
  const js = fs.readFileSync(jsPath, "utf-8");
  assert.ok(js.includes('hierMode: savedUi.hierMode || "all"'), "Default hierMode should be Full Hier ('all')");
  assert.ok(js.includes("function scheduleNextPlaybackStep()"), "Playback should use serialized async stepping");
  assert.ok(!js.includes("state.playTimer = setInterval("), "Re-entrant setInterval playback should be removed");
  assert.ok(js.includes("btnPauseRun"), "Run Pause/Resume button should be wired in webview.js");
  assert.ok(js.includes("btnLintMatrix"), "Block-Level Lint Summary button should be wired in webview.js");
});

test("v0.7 viewProvider wires Pause/Resume, Lint Matrix, .vc filter, and 512 drop cap", () => {
  const candidates = [
    path.resolve(__dirname, "../../..", "extension", "src", "viewProvider.ts"),
    path.resolve(process.cwd(), "src", "viewProvider.ts"),
  ];
  const vpPath = candidates.find((c) => fs.existsSync(c));
  assert.ok(vpPath, "Expected src/viewProvider.ts");
  const src = fs.readFileSync(vpPath, "utf-8");
  assert.ok(src.includes('id="btnPauseRun"'), "Toolbar must include btnPauseRun");
  assert.ok(src.includes('id="btnLintMatrix"'), "Schematic toolbar must include btnLintMatrix");
  assert.ok(src.includes('case "togglePauseRun":'), "Handler must support togglePauseRun");
  assert.ok(src.includes('filters: { Filelists: ["f", "vc", "txt"] }'), "Import filelist dialog must accept .vc");
  assert.ok(src.includes(".slice(0, 512)"), "Drop handler cap should support up to 512 files");
  assert.ok(src.includes("lastProgrammaticCursor"), "Echo suppression guard must exist");
});

test("v0.7 SimulationRunner pause/resume return false safely when idle", () => {
  const runner = new SimulationRunner(process.cwd());
  assert.equal(runner.isRunning(), false);
  assert.equal(runner.isPaused(), false);
  assert.equal(runner.pause(), false);
  assert.equal(runner.resume(), false);
});
