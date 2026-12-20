import * as cp from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { parseVerilatorDiagnostics } from "./preflight";
import { RustScanPayload, rustScanToWorkspaceResult } from "./rtlParser";
import {
  DesignAnalysis,
  DoctorReport,
  PipelineStage,
  SchematicScope,
  SimulationConfig,
  SimulationResult,
  TestCaseResult,
  WorkspaceScanResult,
} from "./types";
import {
  execCaptureAsync,
  hostToWslPath,
  isWindowsHost,
  ProcessController,
  resolveWslPythonAndHomeAsync,
  spawnWslOrLocal,
  wslToHostPath,
} from "./wslBridge";

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseAttributes(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][\w:-]*)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2]);
  }
  return attrs;
}

export function parseCocotbResultsXml(xmlPath: string): TestCaseResult[] {
  if (!fs.existsSync(xmlPath)) {
    return [];
  }
  const xml = fs.readFileSync(xmlPath, "utf-8");
  const results: TestCaseResult[] = [];

  const tcSelfClosingOrBody = /<testcase\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  let m: RegExpExecArray | null;
  while ((m = tcSelfClosingOrBody.exec(xml)) !== null) {
    const attrs = parseAttributes(m[1]);
    const body = m[2] || "";
    const failureMatch = body.match(/<(?:failure|error)\b([^>]*)>/);
    const skippedMatch = body.match(/<skipped\b([^>]*)>/);

    let status: "pass" | "fail" | "skip" = "pass";
    let failureMessage: string | undefined;

    if (failureMatch) {
      status = "fail";
      const fAttrs = parseAttributes(failureMatch[1]);
      failureMessage = fAttrs.message || fAttrs.type || "Assertion failed";
    } else if (skippedMatch) {
      status = "skip";
    }

    const extractProp = (propName: string): number | undefined => {
      const pRe = new RegExp(
        `<property\\s+[^>]*name\\s*=\\s*"${propName}"[^>]*value\\s*=\\s*"([^"]+)"|<property\\s+[^>]*value\\s*=\\s*"([^"]+)"[^>]*name\\s*=\\s*"${propName}"`
      );
      const pm = body.match(pRe);
      const val = pm?.[1] ?? pm?.[2];
      if (val === undefined) return undefined;
      const n = parseFloat(val);
      return Number.isFinite(n) ? n : undefined;
    };

    const simStartNs = extractProp("sim_time_start");
    const simStopNs = extractProp("sim_time_stop");
    let simTime = attrs.sim_time_ns !== undefined ? parseFloat(attrs.sim_time_ns) : undefined;
    if (simTime === undefined) {
      simTime = extractProp("sim_time_duration");
    }
    const wallTime = attrs.time !== undefined ? parseFloat(attrs.time) : undefined;

    results.push({
      name: attrs.name || "unknown",
      classname: attrs.classname || "",
      status,
      simTimeNs: Number.isFinite(simStopNs) ? simStopNs : Number.isFinite(simTime) ? simTime : undefined,
      simStartNs,
      wallTimeSec: Number.isFinite(wallTime) ? wallTime : undefined,
      failureMessage,
    });
  }

  return results;
}

function convertScopePaths(sc: SchematicScope, distro: string): void {
  const convertLoc = (fp: string) => (fp ? wslToHostPath(fp, distro) : "");
  sc.file_path = convertLoc(sc.file_path);
  for (const n of sc.nodes || []) {
    n.file_path = convertLoc(n.file_path);
    for (const p of n.pins || []) {
      if (p.file_path) p.file_path = convertLoc(p.file_path);
    }
    for (const h of n.hazards || []) {
      if (h.file_path) h.file_path = convertLoc(h.file_path);
    }
  }
  for (const n of sc.structural_nodes || []) {
    n.file_path = convertLoc(n.file_path);
    for (const p of n.pins || []) {
      if (p.file_path) p.file_path = convertLoc(p.file_path);
    }
    for (const h of n.hazards || []) {
      if (h.file_path) h.file_path = convertLoc(h.file_path);
    }
  }
}

function resolveHostAnalyzerBin(extensionPath: string): string {
  const osTag =
    process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "win32" : "linux";
  const archTag = process.arch === "arm64" ? "arm64" : "x64";
  const binDir = path.join(extensionPath, "resources", "bin");
  const candidates = [
    path.join(binDir, `verif-analyzer-${osTag}-${archTag}${process.platform === "win32" ? ".exe" : ""}`),
    path.join(binDir, "verif-analyzer-linux-x64"),
    path.join(binDir, "verif-analyzer"),
    path.join(extensionPath, "rust", "verif-analyzer", "target", "release", "verif-analyzer"),
  ];
  return candidates.find((c) => fs.existsSync(c)) || "";
}

export async function runRustWorkspaceScanAsync(
  extensionPath: string,
  rootDirHost: string,
  extraFiles: string[] = [],
  defines: string[] = []
): Promise<WorkspaceScanResult | null> {
  if (!rootDirHost || !fs.existsSync(rootDirHost)) {
    return null;
  }
  const hostBin = resolveHostAnalyzerBin(extensionPath);
  if (!hostBin) {
    return null;
  }

  const win = isWindowsHost();
  const vsCfg = vscode.workspace.getConfiguration("silleypoint");
  const distro = vsCfg.get<string>("wslDistro", "Ubuntu") || "Ubuntu";

  const scanArgs: string[] = [
    "--scan",
    win ? hostToWslPath(rootDirHost) : rootDirHost,
  ];
  for (const ef of extraFiles) {
    if (ef && fs.existsSync(ef)) {
      scanArgs.push("--extra-file", win ? hostToWslPath(ef) : ef);
    }
  }
  if (defines.length > 0) {
    scanArgs.push("--defines", defines.join(","));
  }

  const res = win
    ? await execCaptureAsync("wsl.exe", ["-d", distro, "-e", hostToWslPath(hostBin), ...scanArgs], 12000)
    : await execCaptureAsync(hostBin, scanArgs, 8000);
  if (res.code !== 0 || !res.stdout) {
    return null;
  }
  try {
    const payload = JSON.parse(res.stdout) as RustScanPayload;
    const mapToHost = win ? (p: string) => wslToHostPath(p, distro) : (p: string) => p;
    return rustScanToWorkspaceResult(payload, rootDirHost, mapToHost, defines);
  } catch {
    return null;
  }
}

export function loadAnalysisJson(analysisPath: string, distro: string): DesignAnalysis | null {
  if (!fs.existsSync(analysisPath)) {
    return null;
  }
  try {
    return parseAnalysisContent(fs.readFileSync(analysisPath, "utf-8"), analysisPath, distro);
  } catch {
    return null;
  }
}

export async function loadAnalysisJsonAsync(
  analysisPath: string,
  distro: string
): Promise<DesignAnalysis | null> {
  try {
    const raw = await fs.promises.readFile(analysisPath, "utf-8");
    return parseAnalysisContent(raw, analysisPath, distro);
  } catch {
    return null;
  }
}

function parseAnalysisContent(
  raw: string,
  analysisPath: string,
  distro: string
): DesignAnalysis | null {
  try {
    const parsed = JSON.parse(raw) as DesignAnalysis;
    const convertLoc = (fp: string) => (fp ? wslToHostPath(fp, distro) : "");
    const convertHier = (node: DesignAnalysis["hierarchy"]): void => {
      if (!node) return;
      node.file_path = convertLoc(node.file_path);
      for (const ch of node.children || []) {
        convertHier(ch);
      }
    };
    convertHier(parsed.hierarchy);
    for (const entry of Object.values(parsed.scope_manifest || {})) {
      if (entry.file_path) entry.file_path = convertLoc(entry.file_path);
    }
    for (const sc of Object.values(parsed.schematics || {})) {
      convertScopePaths(sc, distro);
    }
    if (parsed.coverage?.files) {
      for (const f of parsed.coverage.files) {
        if (f.file_path) f.file_path = convertLoc(f.file_path);
      }
    }
    if (parsed.coverage?.user_points) {
      for (const pt of parsed.coverage.user_points) {
        if (pt.file_path) pt.file_path = convertLoc(pt.file_path);
      }
    }
    if (parsed.cross_traces) {
      for (const tr of Object.values(parsed.cross_traces)) {
        for (const hop of tr.upstream || []) {
          if (hop.file_path) hop.file_path = convertLoc(hop.file_path);
        }
        for (const hop of tr.downstream || []) {
          if (hop.file_path) hop.file_path = convertLoc(hop.file_path);
        }
      }
    }
    if (parsed.memory_arrays) {
      for (const m of parsed.memory_arrays) {
        if (m.file_path) m.file_path = convertLoc(m.file_path);
      }
    }
    if (parsed.lint_summary?.issues) {
      for (const li of parsed.lint_summary.issues) {
        if (li.file_path) li.file_path = convertLoc(li.file_path);
      }
    }
    parsed.analysisDirHost = path.dirname(analysisPath);
    return parsed;
  } catch {
    return null;
  }
}

export function loadScopeJson(
  analysisDirHost: string,
  relPath: string,
  distro: string
): SchematicScope | null {
  if (!analysisDirHost || !relPath || relPath.includes("\0")) return null;
  const scopesRoot = path.resolve(analysisDirHost, "scopes") + path.sep;
  const resolved = path.resolve(analysisDirHost, relPath);
  if (!resolved.startsWith(scopesRoot) || !fs.existsSync(resolved)) {
    return null;
  }
  try {
    const sc = JSON.parse(fs.readFileSync(resolved, "utf-8")) as SchematicScope;
    convertScopePaths(sc, distro);
    return sc;
  } catch {
    return null;
  }
}

export async function loadCrossTracesAsync(
  analysisDirHost: string,
  relPath: string,
  distro: string
): Promise<DesignAnalysis["cross_traces"] | null> {
  if (!analysisDirHost || !relPath || relPath.includes("\0")) return null;
  const baseRoot = path.resolve(analysisDirHost) + path.sep;
  const resolved = path.resolve(analysisDirHost, relPath);
  if (!resolved.startsWith(baseRoot) || !fs.existsSync(resolved)) {
    return null;
  }
  try {
    const raw = await fs.promises.readFile(resolved, "utf-8");
    const parsed = JSON.parse(raw) as NonNullable<DesignAnalysis["cross_traces"]>;
    const convertLoc = (fp: string) => (fp ? wslToHostPath(fp, distro) : "");
    for (const tr of Object.values(parsed)) {
      for (const hop of tr.upstream || []) {
        if (hop.file_path) hop.file_path = convertLoc(hop.file_path);
      }
      for (const hop of tr.downstream || []) {
        if (hop.file_path) hop.file_path = convertLoc(hop.file_path);
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

export interface RunExecutionOptions {
  outDirHostOverride?: string;
  simBuildSuffix?: string;
  baselineAnalysisHost?: string;
  trackSingleProc?: boolean;
  onSpawned?: (ctrl: ProcessController, pgidFileHost: string) => void;
}

export class SimulationRunner {
  private activeProc: ProcessController | null = null;
  private activePgidFileHost: string | null = null;
  private extraActiveProcs = new Set<{ ctrl: ProcessController; pgidFileHost: string }>();
  private activeDistro = "Ubuntu";
  private paused = false;

  constructor(private readonly extensionPath: string) {}

  public isRunning(): boolean {
    return this.activeProc !== null || this.extraActiveProcs.size > 0;
  }

  public isPaused(): boolean {
    return this.isRunning() && this.paused;
  }

  private signalPgidFile(pgidFileHost: string | null, sig: "STOP" | "CONT" | "TERM"): void {
    if (!pgidFileHost || !fs.existsSync(pgidFileHost)) return;
    try {
      const pgid = fs.readFileSync(pgidFileHost, "utf-8").trim();
      if (!/^\d+$/.test(pgid)) return;
      if (isWindowsHost()) {
        cp.spawn("wsl.exe", ["-d", this.activeDistro, "-e", "kill", `-${sig}`, `-${pgid}`], {
          windowsHide: true,
        }).unref();
      } else {
        const sigName: NodeJS.Signals =
          sig === "STOP" ? "SIGSTOP" : sig === "CONT" ? "SIGCONT" : "SIGTERM";
        process.kill(-parseInt(pgid, 10), sigName);
      }
    } catch {
      // Ignore cleanup errors
    }
  }

  private killPgidFile(pgidFileHost: string | null): void {
    this.signalPgidFile(pgidFileHost, "CONT");
    this.signalPgidFile(pgidFileHost, "TERM");
  }

  public pause(): boolean {
    if (!this.isRunning() || this.paused) return false;
    if (this.activeProc) {
      this.signalPgidFile(this.activePgidFileHost, "STOP");
      this.activeProc.pause();
    }
    for (const item of Array.from(this.extraActiveProcs)) {
      this.signalPgidFile(item.pgidFileHost, "STOP");
      item.ctrl.pause();
    }
    this.paused = true;
    return true;
  }

  public resume(): boolean {
    if (!this.isRunning() || !this.paused) return false;
    if (this.activeProc) {
      this.signalPgidFile(this.activePgidFileHost, "CONT");
      this.activeProc.resume();
    }
    for (const item of Array.from(this.extraActiveProcs)) {
      this.signalPgidFile(item.pgidFileHost, "CONT");
      item.ctrl.resume();
    }
    this.paused = false;
    return true;
  }

  public stop(): void {
    this.paused = false;
    if (this.activeProc) {
      this.killPgidFile(this.activePgidFileHost);
      this.activeProc.stop();
      this.activeProc = null;
    }
    for (const item of Array.from(this.extraActiveProcs)) {
      this.killPgidFile(item.pgidFileHost);
      item.ctrl.stop();
    }
    this.extraActiveProcs.clear();
  }

  public async runDoctor(tempDirHost: string, workspaceRoot?: string): Promise<DoctorReport> {
    const vsCfg = vscode.workspace.getConfiguration("silleypoint");
    const distro = vsCfg.get<string>("wslDistro", "Ubuntu") || "Ubuntu";
    const venvRaw = vsCfg.get<string>("pythonVenvPath", "") || "";
    const verilatorBin = vsCfg.get<string>("verilatorBin", "verilator") || "verilator";

    const vvExt = vscode.extensions.getExtension("Lramseyer.vaporview");
    const baseReport: DoctorReport = {
      checkedAt: new Date().toLocaleTimeString(),
      verilator_ok: false,
      verilator_version: "",
      python_ok: false,
      python_version: "",
      cocotb_ok: false,
      cocotb_version: "",
      pyuvm_ok: false,
      pyuvm_version: "",
      libpython_ok: false,
      ccache_ok: false,
      analyzer_ok: false,
      cargo_ok: false,
      vaporview_ok: Boolean(vvExt),
      vaporview_version: (vvExt?.packageJSON?.version as string) || "",
      issues: vvExt ? [] : ["VaporView extension (Lramseyer.vaporview) is not installed."],
    };

    fs.mkdirSync(tempDirHost, { recursive: true });
    const cfgHost = path.join(tempDirHost, "doctor_config.json");
    const bundledAnalyzerHost = resolveHostAnalyzerBin(this.extensionPath);
    const rustDirHost = path.join(this.extensionPath, "rust", "verif-analyzer");
    fs.writeFileSync(
      cfgHost,
      JSON.stringify({
        mode: "doctor",
        verilator_bin: verilatorBin,
        analyzer_bin: fs.existsSync(bundledAnalyzerHost) ? hostToWslPath(bundledAnalyzerHost) : "",
        rust_manifest_dir: fs.existsSync(rustDirHost) ? hostToWslPath(rustDirHost) : "",
      }),
      "utf-8"
    );

    const { pythonExe } = await resolveWslPythonAndHomeAsync(distro, venvRaw, workspaceRoot);
    const scriptWsl = hostToWslPath(path.join(this.extensionPath, "resources", "run_sim.py"));
    const cfgWsl = hostToWslPath(cfgHost);

    return new Promise((resolve) => {
      let stdoutJson: Partial<DoctorReport> | null = null;
      let errBuf = "";
      const ctrl = spawnWslOrLocal(
        distro,
        [pythonExe, scriptWsl, cfgWsl],
        (line) => {
          if (line.startsWith("[DOCTOR_JSON]")) {
            try {
              stdoutJson = JSON.parse(line.slice("[DOCTOR_JSON]".length)) as Partial<DoctorReport>;
            } catch {
              // ignore parse error
            }
          } else if (line.trim()) {
            errBuf += line + "\n";
          }
        },
        (code) => {
          if (stdoutJson) {
            resolve({
              ...baseReport,
              ...stdoutJson,
              vaporview_ok: baseReport.vaporview_ok,
              vaporview_version: baseReport.vaporview_version,
              issues: [...(stdoutJson.issues || []), ...baseReport.issues],
            });
          } else {
            resolve({
              ...baseReport,
              issues: [
                ...baseReport.issues,
                `Failed launching WSL Python venv '${pythonExe}' in distro '${distro}' (exit ${code}). ${errBuf.trim()}`.trim(),
              ],
            });
          }
        },
        (err) => {
          resolve({
            ...baseReport,
            issues: [...baseReport.issues, `WSL doctor error: ${err.message}`],
          });
        }
      );
      void ctrl;
    });
  }

  public async run(
    workspaceRoot: string | undefined,
    config: SimulationConfig,
    mode: "sim" | "elaborate",
    onLine: (line: string) => void,
    onStage?: (stage: PipelineStage, detail?: string) => void,
    options?: RunExecutionOptions
  ): Promise<SimulationResult> {
    const trackSingle = options?.trackSingleProc !== false;
    if (trackSingle && this.isRunning()) {
      return Promise.reject(new Error("A simulation is already running."));
    }

    const vsCfg = vscode.workspace.getConfiguration("silleypoint");
    const distro = vsCfg.get<string>("wslDistro", "Ubuntu") || "Ubuntu";
    const venvRaw = vsCfg.get<string>("pythonVenvPath", "") || "";
    const verilatorBin = vsCfg.get<string>("verilatorBin", "verilator") || "verilator";
    this.activeDistro = distro;

    const baseRoot =
      workspaceRoot ||
      (config.testFilePath ? path.dirname(config.testFilePath) : path.dirname(config.rtlFiles[0]));

    const outDirHost = options?.outDirHostOverride || path.join(baseRoot, "sim_out");
    fs.mkdirSync(outDirHost, { recursive: true });

    const projHash = crypto.createHash("sha1").update(baseRoot).digest("hex").slice(0, 12);
    const { pythonExe, homeDir } = await resolveWslPythonAndHomeAsync(
      distro,
      venvRaw,
      workspaceRoot || baseRoot
    );
    const homeDirPosix = homeDir.replace(/\/$/, "");
    const buildDirName = options?.simBuildSuffix ? `sim_build_${options.simBuildSuffix}` : "sim_build";
    const simBuildWsl = `${homeDirPosix}/.cache/silleypoint/${projHash}/${buildDirName}`;

    const configHostPath = path.join(outDirHost, "run_config.json");
    const pgidHostPath = path.join(outDirHost, ".sim_pgid");
    if (fs.existsSync(pgidHostPath)) {
      try {
        fs.unlinkSync(pgidHostPath);
      } catch {
        // ignore
      }
    }
    if (trackSingle) {
      this.activePgidFileHost = pgidHostPath;
    }

    const testDir = config.testFilePath ? path.dirname(config.testFilePath) : baseRoot;
    const testModule = config.testFilePath ? path.basename(config.testFilePath, ".py") : "";
    const pythonPaths = Array.from(
      new Set([
        hostToWslPath(testDir),
        hostToWslPath(baseRoot),
        ...((config.pythonDirs || []).filter(Boolean).map(hostToWslPath)),
      ])
    );

    const bundledAnalyzerHost = resolveHostAnalyzerBin(this.extensionPath);
    const analyzerWsl = fs.existsSync(bundledAnalyzerHost)
      ? hostToWslPath(bundledAnalyzerHost)
      : "";

    const expectedWaveHost =
      mode === "sim" && config.traceFormat === "fst"
        ? path.join(outDirHost, "dump.fst")
        : mode === "sim" && config.traceFormat === "vcd"
        ? path.join(outDirHost, "dump.vcd")
        : undefined;
    const sessionHostPath = path.join(outDirHost, "dump.vaporview.json");

    const simRunner: "python" | "sv_binary" =
      config.simMode === "sv_binary" ||
      (config.simMode !== "python" && Boolean(config.svTbTopModule) && !config.testFilePath)
        ? "sv_binary"
        : "python";
    const compileTop =
      simRunner === "sv_binary"
        ? (config.svTbTopModule || config.topModule || "").trim()
        : (config.topModule || "").trim();

    const rustDirHost = path.join(this.extensionPath, "rust", "verif-analyzer");
    const payload = {
      mode,
      sim_runner: simRunner,
      rtl_files: config.rtlFiles.map(hostToWslPath),
      include_dirs: config.includeDirs.map(hostToWslPath),
      lib_dirs: (config.libDirs || []).map(hostToWslPath),
      data_files: (config.dataFiles || []).map(hostToWslPath),
      project_root: baseRoot ? hostToWslPath(baseRoot) : "",
      lib_exts: config.libExts || [],
      defines: config.defines,
      parameters: config.parameters,
      top_module: config.topModule,
      compile_top_module: compileTop,
      sv_tb_top_module: config.svTbTopModule || "",
      enable_coverage: Boolean(config.enableCoverage),
      enable_assertions: config.enableAssertions !== false,
      bbox_unsup: vsCfg.get<boolean>("bboxUnsupported", false),
      verilator_threads:
        config.verilatorThreads ?? vsCfg.get<number>("verilatorThreads", 0) ?? 0,
      baseline_analysis_path:
        options?.baselineAnalysisHost && fs.existsSync(options.baselineAnalysisHost)
          ? hostToWslPath(options.baselineAnalysisHost)
          : "",
      test_modules: testModule,
      testcase: config.testcase,
      python_paths: pythonPaths,
      trace_format: config.traceFormat,
      trace_structs: config.traceStructs,
      trace_depth: config.traceDepth ?? 0,
      trace_max_array: config.traceMaxArray ?? 0,
      timing: Boolean(config.timing),
      no_fatal: Boolean(config.noFatal),
      timescale: config.timescale || "1ns/1ps",
      seed: config.seed,
      timeout_sec: config.timeoutSec ?? 120,
      max_signals: config.maxSignals ?? 40,
      extra_verilator_args: config.extraVerilatorArgs,
      plusargs: config.plusargs,
      sim_build_dir: simBuildWsl,
      out_dir: hostToWslPath(outDirHost),
      wave_host_path: expectedWaveHost || "",
      vaporview_session_path: hostToWslPath(sessionHostPath),
      verilator_bin: verilatorBin,
      analyzer_bin: analyzerWsl,
      rust_manifest_dir: fs.existsSync(rustDirHost) ? hostToWslPath(rustDirHost) : "",
      clean_build: Boolean(config.cleanBuild),
      pgid_file: hostToWslPath(pgidHostPath),
    };

    fs.writeFileSync(configHostPath, JSON.stringify(payload, null, 2), "utf-8");

    const scriptWsl = hostToWslPath(path.join(this.extensionPath, "resources", "run_sim.py"));
    const configWsl = hostToWslPath(configHostPath);

    const startedAt = Date.now();
    const resultsXmlHost = path.join(outDirHost, "results.xml");
    const analysisHost = path.join(outDirHost, "analysis.json");
    const capturedLines: string[] = [];

    return new Promise((resolve) => {
      let cancelled = false;
      const handleLine = (line: string) => {
        capturedLines.push(line);
        if (capturedLines.length > 2000) capturedLines.shift();

        const stageMatch = line.match(/^\[VR_STAGE:(\w+)\]\s*(.*)$/);
        if (stageMatch) {
          const st = stageMatch[1] as PipelineStage;
          const detail = stageMatch[2] || "";
          onStage?.(st, detail);
          if (detail) {
            onLine(`[STAGE] ${detail}`);
          }
          return;
        }
        onLine(line);
      };

      let procEntry: { ctrl: ProcessController; pgidFileHost: string } | null = null;
      const ctrl = spawnWslOrLocal(
        distro,
        [pythonExe, scriptWsl, configWsl],
        handleLine,
        (code) => {
          if (trackSingle) {
            this.paused = false;
            this.activeProc = null;
            this.activePgidFileHost = null;
          } else if (procEntry) {
            this.extraActiveProcs.delete(procEntry);
            if (!this.isRunning()) this.paused = false;
          }
          if (code === 130) {
            cancelled = true;
          }
          const timedOut = code === 124;
          const durationSec = (Date.now() - startedAt) / 1000;
          const testResults = mode === "sim" ? parseCocotbResultsXml(resultsXmlHost) : [];
          const waveformPath =
            expectedWaveHost && fs.existsSync(expectedWaveHost) ? expectedWaveHost : undefined;
          const vaporviewSessionPath =
            mode === "sim" && fs.existsSync(sessionHostPath) ? sessionHostPath : undefined;
          const resultsXmlPath =
            mode === "sim" && fs.existsSync(resultsXmlHost) ? resultsXmlHost : undefined;
          const covHost = path.join(outDirHost, "coverage.dat");
          const coverageDatPath =
            mode === "sim" && fs.existsSync(covHost) ? covHost : undefined;
          const analysis = loadAnalysisJson(analysisHost, distro);
          const diagnostics = parseVerilatorDiagnostics(capturedLines, distro);

          const passed =
            !cancelled &&
            !timedOut &&
            code === 0 &&
            (mode === "elaborate"
              ? Boolean(analysis)
              : testResults.length > 0 && testResults.every((t) => t.status !== "fail"));

          resolve({
            mode,
            simRunner,
            passed,
            exitCode: code,
            durationSec,
            waveformPath,
            vaporviewSessionPath,
            resultsXmlPath,
            coverageDatPath,
            analysis,
            testResults,
            diagnostics,
            cancelled,
            timedOut,
          });
        },
        (err) => {
          if (trackSingle) {
            this.paused = false;
            this.activeProc = null;
            this.activePgidFileHost = null;
          } else if (procEntry) {
            this.extraActiveProcs.delete(procEntry);
            if (!this.isRunning()) this.paused = false;
          }
          onLine(`[ERROR] Failed to launch simulation process: ${err.message}`);
          resolve({
            mode,
            passed: false,
            exitCode: 1,
            durationSec: (Date.now() - startedAt) / 1000,
            testResults: [],
            diagnostics: [],
          });
        }
      );

      if (trackSingle) {
        this.activeProc = ctrl;
      } else {
        procEntry = { ctrl, pgidFileHost: pgidHostPath };
        this.extraActiveProcs.add(procEntry);
      }
      options?.onSpawned?.(ctrl, pgidHostPath);
    });
  }

  public async mergeCoverage(
    workspaceRoot: string | undefined,
    topModule: string,
    maxSignals: number,
    outDirHost: string,
    simBuildSuffix: string,
    covInputsHost: string[],
    waveHostPath: string | undefined,
    onLine: (line: string) => void
  ): Promise<{ coverageDatPath?: string; analysisPath?: string; analysis?: DesignAnalysis | null }> {
    const validInputs = covInputsHost.filter((p) => p && fs.existsSync(p));
    if (validInputs.length === 0) {
      return {};
    }

    const vsCfg = vscode.workspace.getConfiguration("silleypoint");
    const distro = vsCfg.get<string>("wslDistro", "Ubuntu") || "Ubuntu";
    const venvRaw = vsCfg.get<string>("pythonVenvPath", "") || "";
    const baseRoot = workspaceRoot || path.dirname(outDirHost);
    const projHash = crypto.createHash("sha1").update(baseRoot).digest("hex").slice(0, 12);
    const { pythonExe, homeDir } = await resolveWslPythonAndHomeAsync(distro, venvRaw, baseRoot);
    const homeDirPosix = homeDir.replace(/\/$/, "");
    const buildDirName = simBuildSuffix ? `sim_build_${simBuildSuffix}` : "sim_build";
    const simBuildWsl = `${homeDirPosix}/.cache/silleypoint/${projHash}/${buildDirName}`;

    fs.mkdirSync(outDirHost, { recursive: true });
    const cfgHostPath = path.join(outDirHost, "merge_cov_config.json");
    const bundledAnalyzerHost = resolveHostAnalyzerBin(this.extensionPath);
    const rustDirHost = path.join(this.extensionPath, "rust", "verif-analyzer");

    const payload = {
      mode: "merge-cov",
      top_module: topModule,
      compile_top_module: topModule,
      max_signals: maxSignals || 40,
      sim_build_dir: simBuildWsl,
      out_dir: hostToWslPath(outDirHost),
      cov_inputs: validInputs.map(hostToWslPath),
      wave_file: waveHostPath && fs.existsSync(waveHostPath) ? hostToWslPath(waveHostPath) : "",
      wave_host_path: waveHostPath || "",
      analyzer_bin: fs.existsSync(bundledAnalyzerHost) ? hostToWslPath(bundledAnalyzerHost) : "",
      rust_manifest_dir: fs.existsSync(rustDirHost) ? hostToWslPath(rustDirHost) : "",
    };
    fs.writeFileSync(cfgHostPath, JSON.stringify(payload, null, 2), "utf-8");

    const scriptWsl = hostToWslPath(path.join(this.extensionPath, "resources", "run_sim.py"));
    const cfgWsl = hostToWslPath(cfgHostPath);

    return new Promise((resolve) => {
      const ctrl = spawnWslOrLocal(
        distro,
        [pythonExe, scriptWsl, cfgWsl],
        onLine,
        (code) => {
          void code;
          const covHost = path.join(outDirHost, "coverage.dat");
          const analysisHost = path.join(outDirHost, "analysis.json");
          resolve({
            coverageDatPath: fs.existsSync(covHost) ? covHost : undefined,
            analysisPath: fs.existsSync(analysisHost) ? analysisHost : undefined,
            analysis: fs.existsSync(analysisHost) ? loadAnalysisJson(analysisHost, distro) : null,
          });
        },
        (err) => {
          onLine(`[ERROR] Failed merging regression coverage: ${err.message}`);
          resolve({});
        }
      );
      void ctrl;
    });
  }
}
