import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { computeReachableCompileFiles, parseRtlFile } from "./rtlParser";
import {
  DiagnosticEntry,
  ModuleInfo,
  SimulationConfig,
  ValidationIssue,
  WorkspaceScanResult,
} from "./types";
import { wslToHostPath } from "./wslBridge";

const PROFILE_FILENAME = ".silleypoint.json";
const LEGACY_PROFILE_FILENAME = ".verif_runner.json";

export function validateProjectConfig(
  config: SimulationConfig,
  scan: WorkspaceScanResult,
  mode: "sim" | "elaborate"
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!config.rtlFiles || config.rtlFiles.length === 0) {
    issues.push({
      id: "no-rtl",
      severity: "error",
      message: "No RTL (.v / .sv) files selected.",
      detail:
        scan.rtlFiles.length > 0
          ? "Check files in the RTL Sources list below, or upload RTL files from your PC."
          : "Upload .v / .sv files from your PC, drag & drop them above, or import a .f filelist.",
      quickFixId: "uploadFiles",
      quickFixLabel: "Upload RTL",
    });
    return issues;
  }

  const missingRtl = config.rtlFiles.filter((f) => !fs.existsSync(f));
  if (missingRtl.length > 0) {
    issues.push({
      id: "missing-rtl",
      severity: "error",
      message: `${missingRtl.length} selected RTL file(s) no longer exist on disk.`,
      detail: missingRtl.map((f) => path.basename(f)).join(", "),
      quickFixId: "rescan",
      quickFixLabel: "Rescan",
    });
  }

  // Detect duplicate module/interface/package names across compiled files, honoring active `defines` and reachable pruning
  const defines = config.defines || [];
  const allCheckedModules: ModuleInfo[] = [];
  if (defines.length > 0) {
    for (const fp of config.rtlFiles) {
      if (fs.existsSync(fp)) {
        allCheckedModules.push(...parseRtlFile(fp, defines));
      }
    }
  } else {
    const selectedSet = new Set(config.rtlFiles.map((f) => path.normalize(f).toLowerCase()));
    allCheckedModules.push(
      ...scan.modules.filter((m) =>
        selectedSet.has(path.normalize(m.filePath).toLowerCase())
      )
    );
  }
  const activeCompileFiles =
    config.pruneUninstantiated !== false && config.topModule
      ? computeReachableCompileFiles(config.topModule, config.rtlFiles, allCheckedModules).reachableFiles
      : config.rtlFiles;
  const compileSet = new Set(activeCompileFiles.map((f) => path.normalize(f).toLowerCase()));
  const selectedModules = allCheckedModules.filter((m) =>
    compileSet.has(path.normalize(m.filePath).toLowerCase())
  );
  const byName = new Map<string, ModuleInfo[]>();
  for (const m of selectedModules) {
    const arr = byName.get(m.name) || [];
    arr.push(m);
    byName.set(m.name, arr);
  }
  for (const [name, defs] of byName.entries()) {
    if (defs.length > 1) {
      issues.push({
        id: `dup-mod-${name}`,
        severity: "error",
        message: `Duplicate ${defs[0].kind || "module"} '${name}' defined in multiple checked RTL files.`,
        detail: defs.map((d) => path.basename(d.filePath)).join(" vs "),
      });
    }
  }

  // Check top module presence
  const topCandidates = selectedModules.filter((m) => m.kind === "module");
  if (!config.topModule) {
    issues.push({
      id: "no-top",
      severity: "error",
      message: "No Top Module is selected.",
      quickFixId: topCandidates.length > 0 ? "autoSelectTop" : undefined,
      quickFixLabel: topCandidates.length > 0 ? `Use ${topCandidates[0].name}` : undefined,
    });
  } else if (selectedModules.length > 0 && !selectedModules.some((m) => m.name === config.topModule && m.kind !== "package")) {
    issues.push({
      id: "top-missing",
      severity: "error",
      message: `Top Module '${config.topModule}' was not found in the currently checked RTL files.`,
      detail:
        topCandidates.length > 0
          ? `Available modules: ${topCandidates.map((m) => m.name).join(", ")}`
          : undefined,
      quickFixId: topCandidates.length > 0 ? "autoSelectTop" : undefined,
      quickFixLabel: topCandidates.length > 0 ? `Select ${topCandidates[0].name}` : undefined,
    });
  }

  // Check unresolved `include headers
  const missingIncludes: string[] = [];
  for (const m of selectedModules) {
    const baseDir = path.dirname(m.filePath);
    for (const inc of m.includes || []) {
      const candidates = [
        path.join(baseDir, inc),
        ...(config.includeDirs || []).map((d) => path.join(d, inc)),
      ];
      if (!candidates.some((c) => fs.existsSync(c))) {
        missingIncludes.push(`${inc} (from ${path.basename(m.filePath)})`);
      }
    }
  }
  if (missingIncludes.length > 0) {
    issues.push({
      id: "missing-inc",
      severity: "warning",
      message: `Unresolved \`include header(s): ${missingIncludes.slice(0, 3).join(", ")}`,
      detail: "Add an Include Directory (+Inc) or upload the missing .svh/.vh files.",
      quickFixId: "addIncludeDir",
      quickFixLabel: "+ Include Dir",
    });
  }

  // Check missing instantiated submodules if no library search dir is set
  if ((config.libDirs || []).length === 0 && selectedModules.length > 0) {
    const definedNames = new Set(selectedModules.map((m) => m.name));
    const unresolvedMods = new Set<string>();
    for (const m of selectedModules) {
      for (const inst of m.instantiatedModules || []) {
        if (!definedNames.has(inst)) {
          unresolvedMods.add(inst);
        }
      }
    }
    if (unresolvedMods.size > 0) {
      issues.push({
        id: "missing-submod",
        severity: "warning",
        message: `Unresolved submodule/interface reference(s): ${Array.from(unresolvedMods).slice(0, 4).join(", ")}`,
        detail: "Upload missing RTL files or check if these are generated/library cells.",
        quickFixId: "uploadFiles",
        quickFixLabel: "Upload Files",
      });
    }
  }

  // Check missing --timing when RTL uses #delays / wait / fork
  if (!config.timing && selectedModules.some((m) => m.hasTimingConstructs)) {
    issues.push({
      id: "needs-timing",
      severity: "warning",
      message: "RTL contains #delay / timing statements, but Verilator --timing is disabled.",
      detail: "Enable --timing so Verilator compiles time-consuming constructs cleanly.",
      quickFixId: "enableTiming",
      quickFixLabel: "Enable --timing",
    });
  }

  // Check invalid includeDirs / libDirs
  const missingDirs = [...(config.includeDirs || []), ...(config.libDirs || [])].filter(
    (d) => d && !fs.existsSync(d)
  );
  if (missingDirs.length > 0) {
    issues.push({
      id: "missing-dirs",
      severity: "warning",
      message: `Include/Library directory missing on disk: ${missingDirs.slice(0, 2).join(", ")}`,
    });
  }

  // Timescale syntax check
  if (
    config.timescale &&
    !/^\s*(1|10|100)\s*(fs|ps|ns|us|ms|s)\s*\/\s*(1|10|100)\s*(fs|ps|ns|us|ms|s)\s*$/i.test(
      config.timescale
    )
  ) {
    issues.push({
      id: "bad-timescale",
      severity: "warning",
      message: `Unusual timescale '${config.timescale}' (expected format e.g. 1ns/1ps).`,
    });
  }

  // Parameter format check (-GNAME=VAL)
  const badParams = (config.parameters || []).filter((p) => p && !p.includes("="));
  if (badParams.length > 0) {
    issues.push({
      id: "bad-params",
      severity: "warning",
      message: `Parameter override(s) must use NAME=VALUE syntax: ${badParams.join(", ")}`,
    });
  }

  // Testbench checks for simulation mode
  if (mode === "sim") {
    if (!config.testFilePath) {
      issues.push({
        id: "no-tb",
        severity: "error",
        message: "No Python testbench (.py) is selected.",
        detail: "Upload a .py testbench, select one in Testbenches, or generate a starter pyuvm/cocotb testbench.",
        quickFixId: scan.testFiles.length === 0 ? "uploadTb" : "generateTb",
        quickFixLabel: scan.testFiles.length === 0 ? "Upload TB (.py)" : "Generate TB",
      });
    } else if (!fs.existsSync(config.testFilePath)) {
      issues.push({
        id: "missing-tb",
        severity: "error",
        message: `Selected testbench does not exist: ${path.basename(config.testFilePath)}`,
        quickFixId: "rescan",
        quickFixLabel: "Rescan",
      });
    } else {
      const tf = scan.testFiles.find(
        (t) => path.normalize(t.filePath).toLowerCase() === path.normalize(config.testFilePath).toLowerCase()
      );
      if (tf && tf.tests.length === 0) {
        issues.push({
          id: "empty-tb",
          severity: "warning",
          message: `${path.basename(config.testFilePath)} has no detected @pyuvm.test() or @cocotb.test() decorators.`,
          detail: "Verilator/cocotb may exit with 0 tests unless tests are registered dynamically.",
        });
      } else if (tf && config.testcase && !tf.tests.some((tc) => tc.name === config.testcase)) {
        issues.push({
          id: "missing-testcase",
          severity: "warning",
          message: `Testcase filter '${config.testcase}' was not found in ${path.basename(config.testFilePath)}.`,
        });
      }
    }
  }

  return issues;
}

export function parseVerilatorDiagnostics(
  logLines: string[],
  distro: string
): DiagnosticEntry[] {
  const diags: DiagnosticEntry[] = [];
  const seen = new Set<string>();
  const verilatorRe = /^%(Error|Warning)(?:-([A-Z0-9_]+))?:\s+(.+?):(\d+):(?:(\d+):)?\s*(.+)$/;
  const pyTraceRe = /^\s*File\s+"([^"]+\.py)",\s+line\s+(\d+)(?:,\s+in\s+(.+))?$/;
  const pyErrLineRe = /^(?:[A-Za-z_][\w.]*(?:Error|Exception)|AssertionError|Failed)\b.*$/;

  for (let i = 0; i < logLines.length; i++) {
    const line = logLines[i];
    const vm = line.match(verilatorRe);
    if (vm) {
      const severity = vm[1] === "Error" ? "error" : "warning";
      const code = vm[2] || (severity === "error" ? "VERILATOR" : "WARN");
      const rawPath = vm[3].trim();
      const lineNum = Math.max(1, parseInt(vm[4], 10) || 1);
      const colNum = Math.max(1, parseInt(vm[5] || "1", 10) || 1);
      const message = vm[6].trim();
      const hostPath = wslToHostPath(rawPath, distro);

      const key = `${severity}:${hostPath}:${lineNum}:${code}:${message}`;
      if (seen.has(key)) continue;
      seen.add(key);

      diags.push({
        severity,
        filePath: hostPath,
        line: lineNum,
        column: colNum,
        code,
        message,
      });
      continue;
    }

    const pm = line.match(pyTraceRe);
    if (pm) {
      const rawPyPath = pm[1].trim();
      // Focus on workspace/user testbench files rather than stdlib or site-packages noise
      if (rawPyPath.includes("site-packages") || rawPyPath.startsWith("/usr/lib")) {
        continue;
      }
      const lineNum = Math.max(1, parseInt(pm[2], 10) || 1);
      const fnName = (pm[3] || "").trim();
      let detailMsg = fnName ? `Traceback in ${fnName}()` : "Testbench traceback";

      for (let j = i + 1; j < Math.min(logLines.length, i + 12); j++) {
        const nextTrim = logLines[j].trim();
        if (pyTraceRe.test(nextTrim)) break;
        if (pyErrLineRe.test(nextTrim)) {
          detailMsg = fnName ? `${fnName}: ${nextTrim}` : nextTrim;
          break;
        }
      }

      const hostPath = wslToHostPath(rawPyPath, distro);
      const key = `py:${hostPath}:${lineNum}:${detailMsg}`;
      if (seen.has(key)) continue;
      seen.add(key);

      diags.push({
        severity: "error",
        filePath: hostPath,
        line: lineNum,
        column: 1,
        code: "PYTHON_TB",
        message: detailMsg,
      });
    }
  }
  return diags;
}

export function publishDiagnostics(
  collection: vscode.DiagnosticCollection,
  entries: DiagnosticEntry[]
): void {
  collection.clear();
  const byFile = new Map<string, vscode.Diagnostic[]>();

  for (const e of entries) {
    if (!e.filePath || !fs.existsSync(e.filePath)) continue;
    const line = Math.max(0, e.line - 1);
    const col = Math.max(0, e.column - 1);
    const range = new vscode.Range(line, col, line, col + 80);
    const diag = new vscode.Diagnostic(
      range,
      `[${e.code}] ${e.message}`,
      e.severity === "error"
        ? vscode.DiagnosticSeverity.Error
        : vscode.DiagnosticSeverity.Warning
    );
    diag.source = e.code === "PYTHON_TB" ? "cocotb/pyuvm" : "Verilator";
    const arr = byFile.get(e.filePath) || [];
    arr.push(diag);
    byFile.set(e.filePath, arr);
  }

  for (const [fp, diags] of byFile.entries()) {
    collection.set(vscode.Uri.file(fp), diags);
  }
}

export function sanitizeUploadFilename(rawName: string): string {
  const base = path.basename(rawName).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  const safe = base.replace(/^\.+/, "") || "uploaded_file.sv";
  const upper = safe.split(".")[0].toUpperCase();
  if (/^(CON|PRN|AUX|NUL|COM\d|LPT\d)$/.test(upper)) {
    return `rtl_${safe}`;
  }
  return safe;
}

export function loadProfileFile(profileDir: string): Partial<SimulationConfig> | null {
  const primary = path.join(profileDir, PROFILE_FILENAME);
  const legacy = path.join(profileDir, LEGACY_PROFILE_FILENAME);
  const p = fs.existsSync(primary) ? primary : fs.existsSync(legacy) ? legacy : "";
  if (!p) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf-8")) as Partial<SimulationConfig>;
    const resolveRel = (fp: string) =>
      path.isAbsolute(fp) ? fp : path.resolve(profileDir, fp);
    return {
      ...raw,
      rtlFiles: Array.isArray(raw.rtlFiles) ? raw.rtlFiles.map(resolveRel) : undefined,
      includeDirs: Array.isArray(raw.includeDirs) ? raw.includeDirs.map(resolveRel) : undefined,
      libDirs: Array.isArray(raw.libDirs) ? raw.libDirs.map(resolveRel) : undefined,
      testFilePath: raw.testFilePath ? resolveRel(raw.testFilePath) : undefined,
    };
  } catch {
    return null;
  }
}

export function saveProfileFile(profileDir: string, config: SimulationConfig): string {
  const p = path.join(profileDir, PROFILE_FILENAME);
  const toRel = (fp: string) => {
    if (!fp) return fp;
    const rel = path.relative(profileDir, fp);
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel)
      ? rel.replace(/\\/g, "/")
      : fp;
  };
  const portable = {
    topModule: config.topModule,
    rtlFiles: config.rtlFiles.map(toRel),
    includeDirs: config.includeDirs.map(toRel),
    libDirs: (config.libDirs || []).map(toRel),
    libExts: config.libExts,
    defines: config.defines,
    parameters: config.parameters,
    testFilePath: toRel(config.testFilePath),
    testcase: config.testcase,
    traceFormat: config.traceFormat,
    traceStructs: config.traceStructs,
    traceDepth: config.traceDepth,
    traceMaxArray: config.traceMaxArray,
    timing: config.timing,
    noFatal: config.noFatal,
    timescale: config.timescale,
    timeoutSec: config.timeoutSec,
    maxSignals: config.maxSignals,
    extraVerilatorArgs: config.extraVerilatorArgs,
    plusargs: config.plusargs,
  };
  fs.writeFileSync(p, JSON.stringify(portable, null, 2), "utf-8");
  return p;
}
