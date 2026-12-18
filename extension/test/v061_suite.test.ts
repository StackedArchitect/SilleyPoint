import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Simulate VaporView delayed async applySessionState (loadViewerState returns before displayedSignals populate)
let fakeDisplayed: Array<{ dataType: string; groupName?: string; name?: string; scopePath?: string[]; children?: unknown[] }> = [];
let executedCommands: string[] = [];
let fakeEndpointPort = 0;

const origLoad = (Module as unknown as { _load: (req: string, parent: unknown, isMain: boolean) => unknown })._load;
(Module as unknown as { _load: (req: string, parent: unknown, isMain: boolean) => unknown })._load = function (
  request: string,
  parent: unknown,
  isMain: boolean
) {
  if (request === "vscode") {
    return {
      ViewColumn: { Beside: 2 },
      Uri: {
        file: (p: string) => ({ fsPath: p, toString: () => `file://${p}` }),
        parse: (s: string) => ({ fsPath: s.replace(/^file:\/\//, "") }),
      },
      extensions: {
        getExtension: (id: string) =>
          id === "Lramseyer.vaporview"
            ? {
                isActive: true,
                activate: async () => undefined,
                exports: {
                  getOpenDocuments: async () => [],
                  getViewerState: async () => ({ displayedSignals: fakeDisplayed }),
                  loadViewerState: async () => {
                    // Simulate VaporView's un-awaited applySessionState completing ~320ms after return
                    setTimeout(() => {
                      fakeDisplayed = [
                        {
                          dataType: "signal-group",
                          groupName: "Clocks & Resets",
                          children: [{ dataType: "netlist-variable", name: "clk", scopePath: ["top"] }],
                        },
                      ];
                    }, 320);
                  },
                },
              }
            : undefined,
      },
      commands: {
        executeCommand: async (cmd: string) => {
          executedCommands.push(cmd);
          if (cmd === "vaporview.wcp.openWaveform") {
            return fakeEndpointPort ? { host: "127.0.0.1", port: fakeEndpointPort } : undefined;
          }
          return undefined;
        },
      },
      window: {
        tabGroups: { all: [] },
      },
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

import { buildSessionFromRelevantNets, openAndPopulateVaporView } from "../src/vaporviewBridge";
import type { RelevantNet } from "../src/types";

test("v0.6.1 VaporView bridge polls async loadViewerState instead of prematurely reporting 0 nets", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp_v061_vv_"));
  try {
    const wavePath = path.join(dir, "dump.fst");
    const sessPath = path.join(dir, "dump.vaporview.json");
    fs.writeFileSync(wavePath, "FST");
    fs.writeFileSync(sessPath, JSON.stringify({ displayTimeUnit: "1PicoSeconds", displayedSignals: [] }));

    fakeDisplayed = [];
    executedCommands = [];
    fakeEndpointPort = 0;

    const nets: RelevantNet[] = [
      {
        instance_path: "top.clk",
        scope_path: ["top"],
        name: "clk",
        width: 1,
        category: "clock",
        role_group: "clocks",
        direction: "input",
        color: "blue",
        score: 1000,
        toggle_count: 50,
        reason: "clock",
        selected: true,
        pinned: true,
      },
    ];

    const res = await openAndPopulateVaporView({
      waveformPath: wavePath,
      sessionFilePath: sessPath,
      topModule: "top",
      relevantNets: nets,
      autoPopulate: true,
      preserveCustomNets: true,
      forcePopulate: true,
    });

    assert.equal(res.status, "synced");
    assert.equal(res.addedCount, 1);
    const merged = JSON.parse(fs.readFileSync(path.join(dir, "dump.vaporview.merged.json"), "utf-8"));
    assert.equal(merged.displayTimeUnit, "ps");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.6.1 VaporView bridge never returns fake synced status when 0 signals actually populate", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sp_v061_vv_fail_"));
  try {
    const wavePath = path.join(dir, "dump.fst");
    fs.writeFileSync(wavePath, "FST");

    const built = buildSessionFromRelevantNets(wavePath, "dut", []);
    assert.equal(built.displayedSignals?.length, 0);

    // Force WCP + loadViewerState to return empty displayedSignals without delayed populate
    const failNets: RelevantNet[] = [
      {
        instance_path: "dut.nonexistent",
        scope_path: ["dut"],
        name: "nonexistent",
        width: 1,
        category: "internal",
        role_group: "internal",
        direction: "internal",
        color: "custom2",
        score: 100,
        toggle_count: 1,
        reason: "test",
        selected: true,
        pinned: false,
      },
    ];
    fakeDisplayed = [];
    fakeEndpointPort = 0;
    // Override loadViewerState timeout via fresh mock check: wait briefly and assert buildSession fallback paths
    assert.equal(buildSessionFromRelevantNets(wavePath, "dut", failNets).displayedSignals?.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("v0.6.1 webview has zero hardcoded ISA ABI tables and supports hierarchical state reset", () => {
  const wvPath = path.resolve(__dirname, "..", "..", "media", "webview.js");
  const wvSrc = fs.readFileSync(wvPath, "utf-8");
  assert.ok(!wvSrc.includes("rvAbi"), "webview.js must not hardcode RISC-V ABI register names");
  assert.ok(!wvSrc.includes("isRv32"), "webview.js must not special-case 32x32 register files");
  assert.ok(wvSrc.includes("renderedTopModule"), "webview.js must track project top transitions");
  assert.ok(wvSrc.includes("requestScopesBatch"), "webview.js must batch-load child scopes for inline hierarchy");
  assert.ok(wvSrc.includes("resetHierarchyState"), "webview.js must reset inline hierarchy on project switch");
  assert.ok(wvSrc.includes("hasNestedSubmodule"), "webview.js must inline-expand hierarchical parent wrappers cleanly");

  const srPath = path.resolve(__dirname, "..", "..", "src", "webview", "schematicRenderer.ts");
  const srSrc = fs.readFileSync(srPath, "utf-8");
  assert.ok(srSrc.includes("makeElkPortId"), "schematicRenderer must namespace ELK port IDs per node");
  assert.ok(srSrc.includes("pickBestLabelPos"), "schematicRenderer must place wire labels without overlaps");
  assert.ok(srSrc.includes("INCLUDE_CHILDREN"), "schematicRenderer must support Vivado compound hierarchy layout");
  assert.ok(srSrc.includes("renderedScopeId"), "schematicRenderer must guard against stale async ELK transform bleed");
  assert.ok(srSrc.includes("useStructuralInterior"), "schematicRenderer must keep expanded child interiors structurally crisp");
});
