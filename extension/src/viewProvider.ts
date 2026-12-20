import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { CoverageGutterManager } from "./editorDecorations";
import {
  loadProfileFile,
  publishDiagnostics,
  resolveEffectiveSimTarget,
  sanitizeUploadFilename,
  saveProfileFile,
  validateProjectConfig,
} from "./preflight";
import { executeRegressionSweep } from "./regressionRunner";
import {
  analyzeRtlHierarchy,
  computeReachableCompileFiles,
  orderSystemVerilogFiles,
  parseFilelist,
  parsePythonTestFile,
  parseRtlFile,
  scanWorkspaceDirectoryAsync,
} from "./rtlParser";
import {
  loadAnalysisJsonAsync,
  loadCrossTracesAsync,
  loadScopeJson,
  runRustWorkspaceScanAsync,
  SimulationRunner,
} from "./simRunner";
import { generateStarterTestbench } from "./tbGenerator";
import {
  DesignAnalysis,
  DiagnosticEntry,
  DoctorReport,
  MemoryArraySummary,
  ModuleInfo,
  PipelineStage,
  RegressionSpec,
  RegressionSummary,
  RtlHierarchyAnalysis,
  RunHistoryEntry,
  SchematicScope,
  SimRunnerMode,
  SimulationConfig,
  SimulationResult,
  ValidationIssue,
  VaporViewSyncInfo,
  WorkspaceScanResult,
} from "./types";
import {
  addNetsBatchToVaporView,
  addNetToVaporView,
  getVaporViewApi,
  jumpVaporViewToTime,
  openAndPopulateVaporView,
  queryValuesAtTime,
  setVaporViewCursorTime,
} from "./vaporviewBridge";
import { hostToWslPath, isWindowsHost, wslToHostPath } from "./wslBridge";

const CONFIG_STATE_KEY = "silleypoint.projectConfig";
const HISTORY_STATE_KEY = "silleypoint.runHistory";
const PRESET_STATE_KEY = "silleypoint.activePresetId";
const EXTERNAL_FILES_STATE_KEY = "silleypoint.externalFiles";
const EXTERNAL_FILES_BY_PRESET_KEY = "silleypoint.externalFilesByPreset";
const HIDDEN_FILES_BY_PRESET_KEY = "silleypoint.hiddenFilesByPreset";
const CUSTOM_TB_FILES_BY_PRESET_KEY = "silleypoint.customTbFilesByPreset";
const PRESET_CONFIGS_KEY = "silleypoint.presetConfigs";
const WATCHLIST_STATE_KEY = "silleypoint.pinnedWatchlist";
const DOCTOR_CACHE_STATE_KEY = "silleypoint.cachedDoctorReport";
const DOCTOR_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const STATE_SCHEMA_KEY = "silleypoint.stateSchemaVersion";
const CURRENT_STATE_SCHEMA = 3;

export class SilleyPointController implements vscode.WebviewViewProvider, vscode.Disposable {
  public static readonly viewType = "silleypoint.panel";

  private sidebarView?: vscode.WebviewView;
  private editorPanel?: vscode.WebviewPanel;
  private schematicPanel?: vscode.WebviewPanel;
  private readonly runner: SimulationRunner;
  private readonly diagCollection: vscode.DiagnosticCollection;
  private vaporViewDisposables: vscode.Disposable[] = [];
  private markerPollAttached = false;
  private markerDebounce?: NodeJS.Timeout;
  private lastProgrammaticCursor: { time: number; units: string; untilMs: number } | null = null;

  private scanResult: WorkspaceScanResult = {
    workspaceRoot: "",
    rtlFiles: [],
    headerFiles: [],
    pythonFiles: [],
    filelistFiles: [],
    modules: [],
    testFiles: [],
    presets: [],
  };
  private externalFiles: string[] = [];
  private activePresetId = "";
  private config: SimulationConfig;
  private status: "idle" | "running" | "pass" | "fail" | "stopped" = "idle";
  private stage: PipelineStage = "idle";
  private stageDetail = "";
  private lastResult: SimulationResult | null = null;
  private analysis: DesignAnalysis | null = null;
  private analysisVersion = 0;
  private validationIssues: ValidationIssue[] = [];
  private diagnostics: DiagnosticEntry[] = [];
  private doctorReport: DoctorReport | null = null;
  private vaporviewSync: VaporViewSyncInfo = {
    status: "idle",
    message: "",
    addedCount: 0,
    preservedCount: 0,
  };
  private history: RunHistoryEntry[] = [];
  private logs: string[] = [];
  private pinnedWatchlist: string[] = [];
  private rtlHierarchy: RtlHierarchyAnalysis = {
    detectedTopModule: "",
    activeTopModule: "",
    candidateRoots: [],
    roots: [],
    unresolvedModules: [],
  };
  private currentSchematicScopeId = "";
  private userClearedRtl = false;
  private initPromise: Promise<void> | null = null;
  private initialized = false;
  private backgroundDoctorScheduled = false;
  private scanInFlight: Promise<void> | null = null;
  private scanQueued = false;
  private coverageGutterEnabled = true;
  private readonly gutterManager: CoverageGutterManager;
  private regressionSummary: RegressionSummary | null = null;
  private pinnedBaselineLabel = "";
  private externalFilesByPreset: Record<string, string[]> = {};
  private hiddenFilesByPreset: Record<string, string[]> = {};
  private customTbFilesByPreset: Record<string, string[]> = {};
  private presetConfigs: Record<string, Partial<SimulationConfig>> = {};

  constructor(private readonly context: vscode.ExtensionContext) {
    this.runner = new SimulationRunner(context.extensionPath);
    this.diagCollection = vscode.languages.createDiagnosticCollection("SilleyPoint");
    this.gutterManager = new CoverageGutterManager();

    const vsCfg = vscode.workspace.getConfiguration("silleypoint");
    this.coverageGutterEnabled = vsCfg.get<boolean>("coverageGutter", true);
    this.config = {
      rtlFiles: [],
      includeDirs: [],
      libDirs: [],
      libExts: [".v", ".sv"],
      defines: [],
      parameters: [],
      topModule: "",
      topModuleAuto: true,
      pruneUninstantiated: true,
      simMode: vsCfg.get<SimRunnerMode>("defaultSimMode", "auto"),
      svTbTopModule: "",
      enableCoverage: vsCfg.get<boolean>("enableCoverage", false),
      enableAssertions: vsCfg.get<boolean>("enableAssertions", true),
      testFilePath: "",
      testcase: "",
      traceFormat: vsCfg.get<"fst" | "vcd">("defaultTraceFormat", "fst"),
      traceStructs: vsCfg.get<boolean>("traceStructs", true),
      traceDepth: vsCfg.get<number>("traceDepth", 0),
      traceMaxArray: vsCfg.get<number>("traceMaxArray", 0),
      timing: vsCfg.get<boolean>("enableTiming", false),
      noFatal: false,
      timescale: "1ns/1ps",
      seed: "",
      timeoutSec: vsCfg.get<number>("simulationTimeoutSec", 120),
      maxSignals: vsCfg.get<number>("maxSignals", 40),
      extraVerilatorArgs: [],
      plusargs: [],
      dataFiles: [],
      verilatorThreads: vsCfg.get<number>("verilatorThreads", 0),
      autoOpenVaporView: vsCfg.get<boolean>("autoOpenVaporView", true),
      autoPopulateNets: vsCfg.get<boolean>("autoPopulateNets", true),
      preserveCustomNets: vsCfg.get<boolean>("preserveCustomNets", true),
    };

    const prevSchema = context.workspaceState.get<number>(STATE_SCHEMA_KEY, 1);
    if (prevSchema < CURRENT_STATE_SCHEMA) {
      void context.workspaceState.update(CONFIG_STATE_KEY, undefined);
      void context.workspaceState.update(PRESET_STATE_KEY, undefined);
      void context.workspaceState.update(EXTERNAL_FILES_STATE_KEY, undefined);
      void context.workspaceState.update(EXTERNAL_FILES_BY_PRESET_KEY, undefined);
      void context.workspaceState.update(HIDDEN_FILES_BY_PRESET_KEY, undefined);
      void context.workspaceState.update(CUSTOM_TB_FILES_BY_PRESET_KEY, undefined);
      void context.workspaceState.update(PRESET_CONFIGS_KEY, undefined);
      void context.workspaceState.update(STATE_SCHEMA_KEY, CURRENT_STATE_SCHEMA);
      void context.globalState.update(DOCTOR_CACHE_STATE_KEY, undefined);
    } else {
      const savedCfg = context.workspaceState.get<Partial<SimulationConfig>>(CONFIG_STATE_KEY);
      if (savedCfg) {
        this.applySanitizedConfig(savedCfg, false);
      }
      this.activePresetId = context.workspaceState.get<string>(PRESET_STATE_KEY, "");
      this.externalFilesByPreset = context.workspaceState.get<Record<string, string[]>>(
        EXTERNAL_FILES_BY_PRESET_KEY,
        {}
      );
      this.hiddenFilesByPreset = context.workspaceState.get<Record<string, string[]>>(
        HIDDEN_FILES_BY_PRESET_KEY,
        {}
      );
      this.customTbFilesByPreset = context.workspaceState.get<Record<string, string[]>>(
        CUSTOM_TB_FILES_BY_PRESET_KEY,
        {}
      );
      this.presetConfigs = context.workspaceState.get<Record<string, Partial<SimulationConfig>>>(
        PRESET_CONFIGS_KEY,
        {}
      );
    }
    this.history = context.workspaceState.get<RunHistoryEntry[]>(HISTORY_STATE_KEY, []);
    this.externalFiles = this.getExternalFiles();
    this.pinnedWatchlist = context.workspaceState
      .get<string[]>(WATCHLIST_STATE_KEY, [])
      .filter((s) => typeof s === "string" && s.length > 0);

    const cachedDoctor = context.globalState.get<{ ts: number; report: DoctorReport }>(DOCTOR_CACHE_STATE_KEY);
    if (
      cachedDoctor?.report &&
      cachedDoctor.report.verilator_ok &&
      cachedDoctor.report.analyzer_ok &&
      cachedDoctor.report.cocotb_ok &&
      cachedDoctor.report.pyuvm_ok &&
      cachedDoctor.report.libpython_ok &&
      Date.now() - cachedDoctor.ts < DOCTOR_CACHE_TTL_MS
    ) {
      this.doctorReport = cachedDoctor.report;
    }

    this.vaporViewDisposables.push(
      vscode.window.onDidChangeActiveTextEditor(() => this.applyCoverageDecorations())
    );
  }

  public dispose(): void {
    if (this.markerDebounce) clearTimeout(this.markerDebounce);
    this.diagCollection.dispose();
    this.gutterManager.dispose();
    for (const d of this.vaporViewDisposables) {
      d.dispose();
    }
    this.vaporViewDisposables = [];
  }

  public toggleCoverageGutter(): void {
    this.coverageGutterEnabled = !this.coverageGutterEnabled;
    this.applyCoverageDecorations();
    this.broadcast({ type: "coverageGutterState", enabled: this.coverageGutterEnabled });
    vscode.window.setStatusBarMessage(
      `SilleyPoint Coverage Gutters: ${this.coverageGutterEnabled ? "ON" : "OFF"}`,
      3000
    );
  }

  private applyCoverageDecorations(): void {
    this.gutterManager.apply(this.analysis?.coverage, this.coverageGutterEnabled);
  }

  private getBaselineDirHost(): string | undefined {
    const projectRoot = this.getActiveProjectRoot() || this.getWorkspaceRoot();
    return projectRoot ? path.join(projectRoot, "sim_out", ".baseline") : undefined;
  }

  private getBaselineAnalysisPath(): string | undefined {
    const dir = this.getBaselineDirHost();
    if (!dir) return undefined;
    const analysisFile = path.join(dir, "analysis.json");
    if (!fs.existsSync(analysisFile)) {
      this.pinnedBaselineLabel = "";
      return undefined;
    }
    const metaFile = path.join(dir, "meta.json");
    if (fs.existsSync(metaFile)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaFile, "utf-8")) as { label?: string };
        this.pinnedBaselineLabel = meta.label || "Pinned Baseline";
      } catch {
        this.pinnedBaselineLabel = "Pinned Baseline";
      }
    } else {
      this.pinnedBaselineLabel = "Pinned Baseline";
    }
    return analysisFile;
  }

  public pinCurrentBaseline(): void {
    const projectRoot = this.getActiveProjectRoot() || this.getWorkspaceRoot();
    if (!projectRoot) {
      vscode.window.showWarningMessage("Open a project or run a build first before pinning a baseline.");
      return;
    }
    const simOutDir = path.join(projectRoot, "sim_out");
    const srcAnalysis = path.join(simOutDir, "analysis.json");
    if (!fs.existsSync(srcAnalysis)) {
      vscode.window.showWarningMessage("Run Elaborate or Simulation first to create a netlist analysis before pinning.");
      return;
    }
    const baseDir = path.join(simOutDir, ".baseline");
    fs.rmSync(baseDir, { recursive: true, force: true });
    fs.mkdirSync(baseDir, { recursive: true });
    fs.copyFileSync(srcAnalysis, path.join(baseDir, "analysis.json"));
    const srcScopes = path.join(simOutDir, "scopes");
    if (fs.existsSync(srcScopes)) {
      fs.cpSync(srcScopes, path.join(baseDir, "scopes"), { recursive: true });
    }
    const label = `${this.config.topModule || this.analysis?.top_module || "design"} @ ${new Date().toLocaleTimeString()}`;
    fs.writeFileSync(path.join(baseDir, "meta.json"), JSON.stringify({ label }), "utf-8");
    this.pinnedBaselineLabel = label;
    if (this.analysis) {
      this.analysis.pinned_baseline_label = label;
    }
    this.postMetaState();
    vscode.window.showInformationMessage(`Pinned netlist baseline: ${label}`);
  }

  public clearBaseline(): void {
    const baseDir = this.getBaselineDirHost();
    if (baseDir && fs.existsSync(baseDir)) {
      fs.rmSync(baseDir, { recursive: true, force: true });
    }
    this.pinnedBaselineLabel = "";
    this.postMetaState();
    vscode.window.setStatusBarMessage("Cleared pinned netlist baseline (diff uses previous run).", 3500);
  }

  public getWorkspaceRoot(): string {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || "";
  }

  private getActiveProjectRoot(): string {
    if (this.activePresetId && this.scanResult.presets.length > 0) {
      const p = this.scanResult.presets.find((pr) => pr.id === this.activePresetId);
      if (p) {
        const activeFiles = (this.config.rtlFiles || []).filter((f) => fs.existsSync(f));
        if (activeFiles.length === 0) {
          return p.rootDir;
        }
        const presetPrefix = path.normalize(path.resolve(p.rootDir)).toLowerCase() + path.sep;
        const anyInsidePreset = activeFiles.some((fp) =>
          path.normalize(path.resolve(fp)).toLowerCase().startsWith(presetPrefix)
        );
        if (anyInsidePreset) {
          return p.rootDir;
        }
        // Files were replaced with files from a different project directory — avoid polluting preset p's sim_out
        const externalMatch = this.scanResult.presets.find((cand) => {
          const cp = path.normalize(path.resolve(cand.rootDir)).toLowerCase() + path.sep;
          return activeFiles.some((fp) =>
            path.normalize(path.resolve(fp)).toLowerCase().startsWith(cp)
          );
        });
        if (externalMatch) {
          return externalMatch.rootDir;
        }
        const firstDir = path.dirname(path.resolve(activeFiles[0]));
        const parentBase = path.basename(firstDir).toLowerCase();
        return parentBase === "rtl" || parentBase === "src" || parentBase === "hdl"
          ? path.dirname(firstDir)
          : firstDir;
      }
    }
    return this.getWorkspaceRoot();
  }

  private invalidateAnalysisForProjectSwitch(clearResult = true): void {
    this.analysis = null;
    this.currentSchematicScopeId = "";
    this.analysisVersion++;
    if (clearResult) {
      this.lastResult = null;
      this.diagnostics = [];
      this.regressionSummary = null;
      this.vaporviewSync = {
        status: "idle",
        message: "",
        addedCount: 0,
        preservedCount: 0,
      };
      publishDiagnostics(this.diagCollection, []);
    }
    this.applyCoverageDecorations();
  }

  private async loadExistingAnalysisAsync(): Promise<void> {
    const projectRoot = this.getActiveProjectRoot() || this.getWorkspaceRoot();
    if (!projectRoot) return;
    const vsCfg = vscode.workspace.getConfiguration("silleypoint");
    const distro = vsCfg.get<string>("wslDistro", "Ubuntu") || "Ubuntu";
    const existing = await loadAnalysisJsonAsync(path.join(projectRoot, "sim_out", "analysis.json"), distro);
    if (existing && (!this.config.topModule || existing.top_module === this.config.topModule)) {
      this.analysis = existing;
      this.analysisVersion++;
      this.applyCoverageDecorations();
    }
  }

  private ensureInitializedAsync(): Promise<void> {
    if (this.initialized) return Promise.resolve();
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      await this.refreshWorkspaceScanAsync();
      await this.loadExistingAnalysisAsync();
      this.initialized = true;
      this.postMetaState();
      this.postAnalysisState();
      void this.attachVaporViewMarkerWatcher();
      this.scheduleLazyBackgroundDoctor();
    })().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private scheduleLazyBackgroundDoctor(): void {
    if (this.backgroundDoctorScheduled) return;
    const cached = this.context.globalState.get<{ ts: number; report: DoctorReport }>(DOCTOR_CACHE_STATE_KEY);
    if (
      cached?.report &&
      cached.report.verilator_ok &&
      cached.report.analyzer_ok &&
      cached.report.cocotb_ok &&
      cached.report.pyuvm_ok &&
      cached.report.libpython_ok &&
      Date.now() - cached.ts < DOCTOR_CACHE_TTL_MS
    ) {
      return;
    }
    this.backgroundDoctorScheduled = true;
    setTimeout(() => {
      void this.runHealthDoctor(false);
    }, 300);
  }

  private async attachVaporViewMarkerWatcher(): Promise<void> {
    if (this.markerPollAttached) return;
    try {
      const vvApi = await getVaporViewApi();
      if (!vvApi) return;
      if (vvApi.onDidSetMarker) {
        this.markerPollAttached = true;
        const sub = vvApi.onDidSetMarker((ev) => {
          const prog = this.lastProgrammaticCursor;
          if (
            prog &&
            Date.now() < prog.untilMs &&
            Math.abs((ev.time ?? -1) - prog.time) < 0.001 &&
            (!ev.units || !prog.units || ev.units.toLowerCase() === prog.units.toLowerCase())
          ) {
            return;
          }
          if (this.markerDebounce) clearTimeout(this.markerDebounce);
          this.markerDebounce = setTimeout(() => {
            void this.handleVaporViewMarkerUpdate(ev.uri, ev.time, ev.units);
          }, 70);
        });
        this.vaporViewDisposables.push(sub);
      }
      if (vvApi.onDidSelectSignal) {
        this.markerPollAttached = true;
        const selSub = vvApi.onDidSelectSignal((ev) => {
          const segs = Array.isArray(ev?.instancePath) ? ev.instancePath : [];
          if (segs.length === 0) return;
          const clean = segs[0] === "TOP" ? segs.slice(1) : segs;
          const fullPath = clean.join(".");
          const sigName = clean[clean.length - 1] || "";
          const scopeHint = clean.length > 1 ? clean.slice(0, -1).join(".") : "";
          this.broadcast({
            type: "focusSignal",
            instancePath: fullPath,
            signalName: sigName,
            scopeHint,
          });
        });
        this.vaporViewDisposables.push(selSub);
      }
    } catch {
      // VaporView may not be active yet; will retry lazily
    }
  }

  private async handleVaporViewMarkerUpdate(
    uriStr: string,
    time: number,
    units: string,
    seq?: number
  ): Promise<void> {
    if (!this.analysis) {
      if (seq !== undefined) {
        this.broadcast({ type: "liveValues", time, units, values: {}, seq });
      }
      return;
    }
    const schematics = this.analysis.schematics || {};
    const manifest = this.analysis.scope_manifest || {};
    const scopeId =
      this.currentSchematicScopeId &&
      (schematics[this.currentSchematicScopeId] || manifest[this.currentSchematicScopeId])
        ? this.currentSchematicScopeId
        : this.analysis.top_module &&
          (schematics[this.analysis.top_module] || manifest[this.analysis.top_module])
        ? this.analysis.top_module
        : Object.keys(schematics)[0] || Object.keys(manifest)[0];
    if (!scopeId) {
      if (seq !== undefined) {
        this.broadcast({ type: "liveValues", time, units, values: {}, seq });
      }
      return;
    }

    const scope = await this.resolveScope(scopeId);
    if (!scope) {
      if (seq !== undefined) {
        this.broadcast({ type: "liveValues", time, units, values: {}, seq });
      }
      return;
    }
    const paths = new Set<string>();
    for (const e of scope.edges || []) {
      if (e.instance_path) paths.add(e.instance_path);
    }
    for (const n of scope.nodes || []) {
      for (const p of n.pins || []) {
        if (p.instance_path) paths.add(p.instance_path);
      }
      if (n.fsm_graph?.instance_path) {
        paths.add(n.fsm_graph.instance_path);
      }
    }
    const allPaths = Array.from(new Set([...paths, ...this.pinnedWatchlist.slice(0, 64)]));
    if (allPaths.length === 0) {
      if (seq !== undefined) {
        this.broadcast({ type: "liveValues", time, units, values: {}, seq });
      }
      return;
    }

    const mergedValues: Record<string, string> = {};
    const CHUNK = 180;
    const slices: string[][] = [];
    for (let i = 0; i < Math.min(allPaths.length, 900); i += CHUNK) {
      slices.push(allPaths.slice(i, i + CHUNK));
    }
    const chunkResults = await Promise.all(
      slices.map((s) => queryValuesAtTime(uriStr, time, s, units))
    );
    for (const res of chunkResults) {
      Object.assign(mergedValues, res);
    }
    if (Object.keys(mergedValues).length > 0 || Number.isFinite(time) || seq !== undefined) {
      this.broadcast({
        type: "liveValues",
        time,
        units,
        values: mergedValues,
        seq,
      });
    }
  }

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.sidebarView = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "media")],
    };
    webviewView.webview.html = this.getHtml(webviewView.webview, "full");
    this.attachMessageHandler(webviewView.webview);
    void this.ensureInitializedAsync();

    webviewView.onDidDispose(() => {
      if (this.sidebarView === webviewView) {
        this.sidebarView = undefined;
      }
    });
  }

  public openInEditorTab(): void {
    if (this.editorPanel) {
      this.editorPanel.reveal(vscode.ViewColumn.One);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      "silleypoint.tab",
      "SilleyPoint Workbench",
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "media")],
      }
    );
    this.editorPanel = panel;
    panel.webview.html = this.getHtml(panel.webview, "workbench");
    this.attachMessageHandler(panel.webview);
    void this.ensureInitializedAsync();
    panel.onDidDispose(() => {
      if (this.editorPanel === panel) {
        this.editorPanel = undefined;
      }
    });
  }

  public openSchematicTab(): void {
    if (this.schematicPanel) {
      this.schematicPanel.reveal(vscode.ViewColumn.One);
      this.postFullStateTo(this.schematicPanel.webview);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      "silleypoint.schematicTab",
      "SilleyPoint Block Schematic",
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "media")],
      }
    );
    this.schematicPanel = panel;
    panel.webview.html = this.getHtml(panel.webview, "schematic-only");
    this.attachMessageHandler(panel.webview);
    void this.ensureInitializedAsync();
    panel.onDidDispose(() => {
      if (this.schematicPanel === panel) {
        this.schematicPanel = undefined;
      }
    });
  }

  private async resolveScope(scopeId: string): Promise<SchematicScope | undefined> {
    if (!this.analysis) return undefined;
    const existing = this.analysis.schematics?.[scopeId];
    if (existing) return existing;
    const entry = this.analysis.scope_manifest?.[scopeId];
    if (!entry?.rel_path || !this.analysis.analysisDirHost) return undefined;
    const vsCfg = vscode.workspace.getConfiguration("silleypoint");
    const distro = vsCfg.get<string>("wslDistro", "Ubuntu") || "Ubuntu";
    const loaded = loadScopeJson(this.analysis.analysisDirHost, entry.rel_path, distro);
    if (loaded) {
      this.analysis.schematics[scopeId] = loaded;
    }
    return loaded || undefined;
  }

  private getActiveCheckedModules(): ModuleInfo[] {
    const defines = this.config.defines || [];
    const rtlFiles = (this.config.rtlFiles || []).filter((f) => fs.existsSync(f));
    if (rtlFiles.length === 0) return [];
    if (defines.length > 0) {
      return rtlFiles.flatMap((fp) => parseRtlFile(fp, defines));
    }
    const rtlSet = new Set(rtlFiles.map((f) => path.normalize(f).toLowerCase()));
    const fromScan = this.scanResult.modules.filter((m) =>
      rtlSet.has(path.normalize(m.filePath).toLowerCase())
    );
    const coveredFiles = new Set(fromScan.map((m) => path.normalize(m.filePath).toLowerCase()));
    for (const fp of rtlFiles) {
      if (!coveredFiles.has(path.normalize(fp).toLowerCase())) {
        fromScan.push(...parseRtlFile(fp, defines));
      }
    }
    return fromScan;
  }

  private syncCheckedModulesAndTop(): void {
    const defines = this.config.defines || [];
    const existing = (this.config.rtlFiles || []).filter((f) => fs.existsSync(f));
    this.config.rtlFiles = orderSystemVerilogFiles(existing, defines);

    const activeMods = this.getActiveCheckedModules();
    const autoMode = this.config.topModuleAuto !== false;
    const baseHier = analyzeRtlHierarchy(activeMods, this.config.topModule, autoMode);

    if (autoMode || !this.config.topModule || !activeMods.some((m) => m.name === this.config.topModule && m.kind !== "package")) {
      this.config.topModule = baseHier.activeTopModule;
    }

    const effTarget = resolveEffectiveSimTarget(
      this.config,
      activeMods,
      baseHier.svTestbenchModules || []
    );
    if (!this.config.svTbTopModule && effTarget.svTbTopModule) {
      this.config.svTbTopModule = effTarget.svTbTopModule;
    }

    const closureRoot =
      effTarget.runnerMode === "sv_binary" && effTarget.compileTopModule
        ? effTarget.compileTopModule
        : this.config.topModule;
    const closure = computeReachableCompileFiles(
      closureRoot,
      this.config.rtlFiles,
      activeMods
    );
    this.rtlHierarchy = {
      ...baseHier,
      activeTopModule: this.config.topModule,
      reachableFiles: closure.reachableFiles,
      unusedFiles: closure.unusedFiles,
    };
  }

  private getEffectiveCompileRtl(mode: "sim" | "elaborate" = "sim"): {
    files: string[];
    unusedCount: number;
    runnerMode: "python" | "sv_binary";
    compileTopModule: string;
    svTbTopModule: string;
  } {
    const orderedRtl = orderSystemVerilogFiles(this.config.rtlFiles, this.config.defines || []);
    const activeMods = this.getActiveCheckedModules();
    const eff = resolveEffectiveSimTarget(
      this.config,
      activeMods,
      this.rtlHierarchy.svTestbenchModules || []
    );
    const topTarget =
      mode === "sim" && eff.runnerMode === "sv_binary" && eff.compileTopModule
        ? eff.compileTopModule
        : this.config.topModule;

    if (this.config.pruneUninstantiated === false || !topTarget) {
      return {
        files: orderedRtl,
        unusedCount: 0,
        runnerMode: eff.runnerMode,
        compileTopModule: topTarget,
        svTbTopModule: eff.svTbTopModule,
      };
    }
    const closure = computeReachableCompileFiles(topTarget, orderedRtl, activeMods);
    return {
      files: closure.reachableFiles,
      unusedCount: closure.unusedFiles.length,
      runnerMode: eff.runnerMode,
      compileTopModule: topTarget,
      svTbTopModule: eff.svTbTopModule,
    };
  }

  private normPathKey(fp: string): string {
    return fp ? path.normalize(path.resolve(fp)).toLowerCase() : "";
  }

  private getPresetKey(presetId = this.activePresetId): string {
    return presetId || "__root__";
  }

  private getExternalFiles(presetId = this.activePresetId): string[] {
    const key = this.getPresetKey(presetId);
    const list = this.externalFilesByPreset[key] || [];
    return list.filter((f) => typeof f === "string" && f.length > 0);
  }

  private setExternalFiles(files: string[], presetId = this.activePresetId): void {
    const key = this.getPresetKey(presetId);
    const dedup = Array.from(new Set(files.filter((f) => typeof f === "string" && f.length > 0)));
    this.externalFilesByPreset[key] = dedup;
    if (key === this.getPresetKey()) {
      this.externalFiles = dedup;
    }
    void this.context.workspaceState.update(EXTERNAL_FILES_BY_PRESET_KEY, this.externalFilesByPreset);
  }

  private addExternalFile(fp: string): void {
    this.removeHiddenFile(fp);
    const cur = this.getExternalFiles();
    const norm = this.normPathKey(fp);
    if (!cur.some((x) => this.normPathKey(x) === norm)) {
      this.setExternalFiles([...cur, fp]);
    }
  }

  private getHiddenFilesSet(presetId = this.activePresetId): Set<string> {
    const key = this.getPresetKey(presetId);
    return new Set((this.hiddenFilesByPreset[key] || []).map((f) => this.normPathKey(f)));
  }

  private addHiddenFile(fp: string): void {
    const key = this.getPresetKey();
    const norm = this.normPathKey(fp);
    const cur = this.hiddenFilesByPreset[key] || [];
    if (!cur.some((x) => this.normPathKey(x) === norm)) {
      this.hiddenFilesByPreset[key] = [...cur, fp];
      void this.context.workspaceState.update(HIDDEN_FILES_BY_PRESET_KEY, this.hiddenFilesByPreset);
    }
  }

  private removeHiddenFile(fp: string): void {
    const key = this.getPresetKey();
    const norm = this.normPathKey(fp);
    const cur = this.hiddenFilesByPreset[key] || [];
    const next = cur.filter((x) => this.normPathKey(x) !== norm);
    if (next.length !== cur.length) {
      this.hiddenFilesByPreset[key] = next;
      void this.context.workspaceState.update(HIDDEN_FILES_BY_PRESET_KEY, this.hiddenFilesByPreset);
    }
  }

  private getCustomTbFilesSet(presetId = this.activePresetId): Set<string> {
    const key = this.getPresetKey(presetId);
    return new Set((this.customTbFilesByPreset[key] || []).map((f) => this.normPathKey(f)));
  }

  private addCustomTbFile(fp: string): void {
    const key = this.getPresetKey();
    const norm = this.normPathKey(fp);
    const cur = this.customTbFilesByPreset[key] || [];
    if (!cur.some((x) => this.normPathKey(x) === norm)) {
      this.customTbFilesByPreset[key] = [...cur, fp];
      void this.context.workspaceState.update(CUSTOM_TB_FILES_BY_PRESET_KEY, this.customTbFilesByPreset);
    }
  }

  private saveCurrentPresetSnapshot(): void {
    const key = this.getPresetKey();
    this.presetConfigs[key] = {
      rtlFiles: [...(this.config.rtlFiles || [])],
      includeDirs: [...(this.config.includeDirs || [])],
      libDirs: [...(this.config.libDirs || [])],
      defines: [...(this.config.defines || [])],
      parameters: [...(this.config.parameters || [])],
      dataFiles: [...(this.config.dataFiles || [])],
      topModule: this.config.topModule,
      topModuleAuto: this.config.topModuleAuto,
      simMode: this.config.simMode,
      svTbTopModule: this.config.svTbTopModule,
      testFilePath: this.config.testFilePath,
      testcase: this.config.testcase,
    };
    void this.context.workspaceState.update(PRESET_CONFIGS_KEY, this.presetConfigs);
  }

  public refreshWorkspaceScan(): void {
    void this.refreshWorkspaceScanAsync();
  }

  public async refreshWorkspaceScanAsync(): Promise<void> {
    if (this.scanInFlight) {
      this.scanQueued = true;
      return this.scanInFlight;
    }
    const runPass = async () => {
      const wsRoot = this.getWorkspaceRoot();
      const presetExternal = this.getExternalFiles();
      this.externalFiles = presetExternal;
      const defs = this.config.defines || [];

      let globalScan: WorkspaceScanResult | null = null;
      if (!isWindowsHost() && wsRoot) {
        globalScan = await runRustWorkspaceScanAsync(this.context.extensionPath, wsRoot, presetExternal, defs);
      }
      if (!globalScan) {
        globalScan = await scanWorkspaceDirectoryAsync(wsRoot, presetExternal, defs);
        // For larger Windows workspaces, automatically leverage Rust parallel scanner if built
        if (globalScan.rtlFiles.length >= 40 && wsRoot) {
          const rustFast = await runRustWorkspaceScanAsync(this.context.extensionPath, wsRoot, presetExternal, defs);
          if (rustFast && rustFast.rtlFiles.length >= globalScan.rtlFiles.length) {
            globalScan = rustFast;
          }
        }
      }

      if (globalScan.presets.length > 0) {
        if (!this.activePresetId || !globalScan.presets.some((p) => p.id === this.activePresetId)) {
          const rootPreset = globalScan.presets.find((p) => p.id === "__root__");
          this.activePresetId = (rootPreset || globalScan.presets[0]).id;
          void this.context.workspaceState.update(PRESET_STATE_KEY, this.activePresetId);
        }
      } else {
        this.activePresetId = "";
      }

      const activePreset = globalScan.presets.find((p) => p.id === this.activePresetId);
      const effectiveRoot = activePreset ? activePreset.rootDir : wsRoot;
      const activeExternal = this.getExternalFiles();
      this.externalFiles = activeExternal;
      const hiddenSet = this.getHiddenFilesSet();
      const customTbSet = this.getCustomTbFilesSet();

      let scopedScan: WorkspaceScanResult;
      if (
        activePreset &&
        activePreset.id !== "__root__" &&
        path.resolve(effectiveRoot) !== path.resolve(wsRoot)
      ) {
        const prefixNorm = path.normalize(path.resolve(effectiveRoot)).toLowerCase() + path.sep;
        const extSet = new Set(activeExternal.map((f) => this.normPathKey(f)));
        const inScope = (fp: string) => {
          const n = this.normPathKey(fp);
          return !hiddenSet.has(n) && (n.startsWith(prefixNorm) || extSet.has(n));
        };
        if (prefixNorm.startsWith(path.normalize(path.resolve(wsRoot)).toLowerCase() + path.sep)) {
          scopedScan = {
            workspaceRoot: effectiveRoot,
            rtlFiles: globalScan.rtlFiles.filter(inScope),
            headerFiles: globalScan.headerFiles.filter(inScope),
            dataFiles: (globalScan.dataFiles || []).filter(inScope),
            pythonFiles: globalScan.pythonFiles.filter(inScope),
            filelistFiles: globalScan.filelistFiles.filter(inScope),
            modules: globalScan.modules.filter((m) => inScope(m.filePath)),
            testFiles: globalScan.testFiles.filter((t) => inScope(t.filePath)),
            presets: globalScan.presets,
          };
        } else {
          scopedScan = await scanWorkspaceDirectoryAsync(effectiveRoot, activeExternal, defs);
        }
      } else {
        scopedScan = globalScan;
      }

      // Enforce hidden-file exclusions and custom SV TB overrides uniformly
      scopedScan = {
        ...scopedScan,
        rtlFiles: scopedScan.rtlFiles.filter((f) => !hiddenSet.has(this.normPathKey(f))),
        headerFiles: scopedScan.headerFiles.filter((f) => !hiddenSet.has(this.normPathKey(f))),
        dataFiles: (scopedScan.dataFiles || []).filter((f) => !hiddenSet.has(this.normPathKey(f))),
        pythonFiles: scopedScan.pythonFiles.filter((f) => !hiddenSet.has(this.normPathKey(f))),
        filelistFiles: scopedScan.filelistFiles.filter((f) => !hiddenSet.has(this.normPathKey(f))),
        modules: scopedScan.modules
          .filter((m) => !hiddenSet.has(this.normPathKey(m.filePath)))
          .map((m) => ({ ...m })),
        testFiles: scopedScan.testFiles.filter((t) => !hiddenSet.has(this.normPathKey(t.filePath))),
      };

      for (const tbNorm of customTbSet) {
        const modsInFile = scopedScan.modules.filter(
          (m) => this.normPathKey(m.filePath) === tbNorm && m.kind !== "package" && m.kind !== "interface"
        );
        if (modsInFile.length > 0 && !modsInFile.some((m) => m.isTestbench)) {
          modsInFile[modsInFile.length - 1].isTestbench = true;
        }
      }

      // Filter current rtlFiles to exclude hidden or foreign-preset files
      const allowedScopeSet = new Set(
        [...scopedScan.rtlFiles, ...activeExternal].map((f) => this.normPathKey(f))
      );
      const isIsolatedPreset = Boolean(activePreset && activePreset.id !== "__root__");
      this.config.rtlFiles = (this.config.rtlFiles || []).filter((f) => {
        if (!f || !fs.existsSync(f)) return false;
        const n = this.normPathKey(f);
        if (hiddenSet.has(n)) return false;
        return !isIsolatedPreset || allowedScopeSet.has(n);
      });

      const existingRtl = this.config.rtlFiles;
      if (existingRtl.length === 0 && !this.userClearedRtl) {
        const profile = effectiveRoot ? loadProfileFile(effectiveRoot) : null;
        if (profile) {
          this.applySanitizedConfig(profile, false);
        } else if (activePreset?.filelistPath) {
          const parsed = parseFilelist(activePreset.filelistPath);
          this.config.rtlFiles = orderSystemVerilogFiles(
            parsed.rtlFiles.filter((f) => !hiddenSet.has(this.normPathKey(f))),
            parsed.defines
          );
          this.config.includeDirs = parsed.includeDirs;
          this.config.libDirs = parsed.libDirs;
          this.config.defines = parsed.defines;
          this.config.dataFiles = (parsed.dataFiles || []).filter((f) => !hiddenSet.has(this.normPathKey(f)));
          this.config.topModuleAuto = true;
        } else {
          this.config.rtlFiles = [...scopedScan.rtlFiles];
        }
      }

      if ((this.config.defines || []).length > 0 && activePreset?.filelistPath) {
        const rescanWithDefs = await scanWorkspaceDirectoryAsync(
          effectiveRoot,
          activeExternal,
          this.config.defines || []
        );
        scopedScan = {
          ...rescanWithDefs,
          rtlFiles: rescanWithDefs.rtlFiles.filter((f) => !hiddenSet.has(this.normPathKey(f))),
          modules: rescanWithDefs.modules.filter((m) => !hiddenSet.has(this.normPathKey(m.filePath))),
          testFiles: rescanWithDefs.testFiles.filter((t) => !hiddenSet.has(this.normPathKey(t.filePath))),
        };
      }

      this.scanResult = {
        ...scopedScan,
        workspaceRoot: wsRoot,
        presets: globalScan.presets,
        activePresetId: this.activePresetId,
      };

      const headerDirs = Array.from(new Set(this.scanResult.headerFiles.map((h) => path.dirname(h))));
      for (const hd of headerDirs) {
        if (!this.config.includeDirs.includes(hd)) {
          this.config.includeDirs.push(hd);
        }
      }

      this.syncCheckedModulesAndTop();

      // Strictly keep svTbTopModule within active preset modules
      if (this.config.svTbTopModule) {
        const validSvTb = this.scanResult.modules.some(
          (m) => m.kind !== "package" && m.name === this.config.svTbTopModule
        );
        if (!validSvTb) {
          this.config.svTbTopModule = "";
        }
      }

      // Strictly keep testFilePath within current preset's discovered testFiles
      const validPyTests = this.scanResult.testFiles;
      const curPyNorm = this.normPathKey(this.config.testFilePath);
      const curPyValid = Boolean(
        curPyNorm &&
          fs.existsSync(this.config.testFilePath) &&
          validPyTests.some((t) => this.normPathKey(t.filePath) === curPyNorm)
      );
      if (!curPyValid) {
        const topName = this.config.topModule;
        const topMatched = topName
          ? validPyTests.find((t) => t.moduleName.toLowerCase() === `test_${topName}`.toLowerCase())
          : undefined;
        const preferred =
          topMatched || validPyTests.find((t) => t.tests.length > 0) || validPyTests[0];
        this.config.testFilePath = preferred?.filePath || "";
        this.config.testcase = "";
      }

      this.saveConfig();
      this.recomputeValidation();
      this.postMetaState();
    };

    this.scanInFlight = (async () => {
      do {
        this.scanQueued = false;
        await runPass();
      } while (this.scanQueued);
    })().finally(() => {
      this.scanInFlight = null;
    });
    return this.scanInFlight;
  }

  private async selectPreset(presetId: string): Promise<void> {
    const preset = this.scanResult.presets.find((p) => p.id === presetId);
    if (!preset) return;
    if (this.activePresetId && this.activePresetId !== presetId) {
      this.saveCurrentPresetSnapshot();
    }
    this.activePresetId = presetId;
    this.userClearedRtl = false;
    void this.context.workspaceState.update(PRESET_STATE_KEY, presetId);
    this.externalFiles = this.getExternalFiles(presetId);

    const vsCfg = vscode.workspace.getConfiguration("silleypoint");
    this.config.rtlFiles = [];
    this.config.includeDirs = [];
    this.config.libDirs = [];
    this.config.libExts = [".v", ".sv", ".vh", ".svh"];
    this.config.defines = [];
    this.config.parameters = [];
    this.config.extraVerilatorArgs = [];
    this.config.plusargs = [];
    this.config.dataFiles = [];
    this.config.regressionSpec = undefined;
    this.config.verilatorThreads = vsCfg.get<number>("verilatorThreads", 0);
    this.config.traceOnFailOnly = vsCfg.get<boolean>("traceOnFailOnly", false);
    this.config.enableCoverage = false;
    this.config.enableAssertions = true;
    this.config.pruneUninstantiated = true;
    this.config.topModule = "";
    this.config.topModuleAuto = true;
    this.config.simMode = vsCfg.get<SimRunnerMode>("defaultSimMode", "auto");
    this.config.svTbTopModule = "";
    this.config.timing = vsCfg.get<boolean>("enableTiming", false);
    this.config.noFatal = false;
    this.config.testFilePath = "";
    this.config.testcase = "";
    this.lastResult = null;
    this.diagnostics = [];
    this.regressionSummary = null;
    publishDiagnostics(this.diagCollection, []);

    const snap = this.presetConfigs[this.getPresetKey(presetId)];
    const prof = loadProfileFile(preset.rootDir);
    if (snap && ((snap.rtlFiles && snap.rtlFiles.length > 0) || snap.testFilePath || snap.svTbTopModule)) {
      this.applySanitizedConfig(snap, false);
    } else if (prof) {
      this.applySanitizedConfig(prof, false);
    } else if (preset.filelistPath) {
      const parsed = parseFilelist(preset.filelistPath);
      this.config.rtlFiles = orderSystemVerilogFiles(parsed.rtlFiles, parsed.defines);
      this.config.includeDirs = parsed.includeDirs;
      this.config.libDirs = parsed.libDirs;
      this.config.defines = parsed.defines;
      this.config.dataFiles = parsed.dataFiles || [];
    }

    this.invalidateAnalysisForProjectSwitch(true);
    this.postAnalysisState();
    await this.refreshWorkspaceScanAsync();
    await this.loadExistingAnalysisAsync();
    this.applyCoverageDecorations();
    this.postMetaState();
    this.postAnalysisState();
  }

  private async resetSetup(): Promise<void> {
    const key = this.getPresetKey();
    delete this.externalFilesByPreset[key];
    delete this.hiddenFilesByPreset[key];
    delete this.customTbFilesByPreset[key];
    delete this.presetConfigs[key];
    this.externalFiles = [];
    void this.context.workspaceState.update(EXTERNAL_FILES_BY_PRESET_KEY, this.externalFilesByPreset);
    void this.context.workspaceState.update(HIDDEN_FILES_BY_PRESET_KEY, this.hiddenFilesByPreset);
    void this.context.workspaceState.update(CUSTOM_TB_FILES_BY_PRESET_KEY, this.customTbFilesByPreset);
    void this.context.workspaceState.update(PRESET_CONFIGS_KEY, this.presetConfigs);

    const vsCfg = vscode.workspace.getConfiguration("silleypoint");
    this.userClearedRtl = false;
    this.config.rtlFiles = [];
    this.config.includeDirs = [];
    this.config.libDirs = [];
    this.config.defines = [];
    this.config.parameters = [];
    this.config.extraVerilatorArgs = [];
    this.config.plusargs = [];
    this.config.dataFiles = [];
    this.config.topModule = "";
    this.config.topModuleAuto = true;
    this.config.pruneUninstantiated = true;
    this.config.simMode = vsCfg.get<SimRunnerMode>("defaultSimMode", "auto");
    this.config.svTbTopModule = "";
    this.config.timing = vsCfg.get<boolean>("enableTiming", false);
    this.config.noFatal = false;
    this.config.testFilePath = "";
    this.config.testcase = "";
    this.diagnostics = [];
    publishDiagnostics(this.diagCollection, []);

    if (this.activePresetId && this.scanResult.presets.some((p) => p.id === this.activePresetId)) {
      await this.selectPreset(this.activePresetId);
      return;
    }
    await this.refreshWorkspaceScanAsync();
    this.analysis = null;
    this.analysisVersion++;
    this.applyCoverageDecorations();
    this.postAnalysisState();
  }

  private recomputeValidation(): void {
    this.validationIssues = validateProjectConfig(this.config, this.scanResult, "sim");
  }

  public async runHealthDoctor(showToast = true): Promise<void> {
    const tmpRoot = path.join(this.context.globalStorageUri.fsPath, "doctor");
    const projectRoot = this.getActiveProjectRoot() || this.getWorkspaceRoot() || undefined;
    const report = await this.runner.runDoctor(tmpRoot, projectRoot);
    this.doctorReport = report;
    if (
      report.verilator_ok &&
      report.analyzer_ok &&
      report.cocotb_ok &&
      report.pyuvm_ok &&
      report.libpython_ok
    ) {
      void this.context.globalState.update(DOCTOR_CACHE_STATE_KEY, { ts: Date.now(), report });
    } else {
      void this.context.globalState.update(DOCTOR_CACHE_STATE_KEY, undefined);
    }
    this.broadcast({ type: "doctorReport", report });

    if (showToast) {
      if (report.issues.length === 0) {
        vscode.window.showInformationMessage(
          `Toolchain OK — Verilator (${report.verilator_version}), cocotb ${report.cocotb_version}, pyuvm ${report.pyuvm_version}, VaporView ${report.vaporview_version}.`
        );
      } else {
        vscode.window.showWarningMessage(
          `Toolchain Doctor found ${report.issues.length} issue(s): ${report.issues[0]}`
        );
      }
    }
  }

  public async runElaborate(): Promise<void> {
    if (this.runner.isRunning()) {
      vscode.window.showWarningMessage("A Verilator/simulation job is already running.");
      return;
    }
    await this.ensureInitializedAsync();

    const elabIssues = validateProjectConfig(this.config, this.scanResult, "elaborate");
    this.validationIssues = elabIssues;
    this.postMetaState();
    const fatal = elabIssues.find((i) => i.severity === "error");
    if (fatal) {
      vscode.window.showErrorMessage(`Cannot elaborate: ${fatal.message}`);
      return;
    }

    await vscode.workspace.saveAll(false);
    this.logs = [];
    this.status = "running";
    this.stage = "elaborating";
    this.stageDetail = "Verilator lint & AST elaboration";
    this.broadcast({ type: "clearLog" });
    this.postMetaState();

    const appendLine = (line: string) => {
      this.logs.push(line);
      if (this.logs.length > 4000) this.logs.shift();
      this.broadcast({ type: "log", line });
    };

    const projectRoot = this.getActiveProjectRoot() || this.getWorkspaceRoot() || undefined;
    const { files: compiledRtl, unusedCount } = this.getEffectiveCompileRtl("elaborate");
    if (unusedCount > 0) {
      appendLine(
        `[PRUNE] Excluded ${unusedCount} uninstantiated/unused RTL file(s) outside '${this.config.topModule}' hierarchy; elaborating ${compiledRtl.length} file(s).`
      );
    }
    const res = await this.runner.run(
      projectRoot,
      { ...this.config, rtlFiles: compiledRtl, simMode: "python" },
      "elaborate",
      appendLine,
      (st, detail) => {
        this.stage = st;
        this.stageDetail = detail || "";
        this.broadcast({ type: "stageProgress", stage: st, detail: detail || "" });
      },
      {
        baselineAnalysisHost: this.getBaselineAnalysisPath(),
      }
    );

    this.lastResult = res;
    this.diagnostics = res.diagnostics || [];
    publishDiagnostics(this.diagCollection, this.diagnostics);

    if (res.analysis) {
      this.analysis = res.analysis;
      this.analysisVersion++;
      this.applyCoverageDecorations();
    } else if (
      this.analysis &&
      (this.analysis.top_module !== this.config.topModule ||
        (projectRoot &&
          this.analysis.analysisDirHost &&
          !path
            .normalize(this.analysis.analysisDirHost)
            .toLowerCase()
            .startsWith(path.normalize(projectRoot).toLowerCase())))
    ) {
      this.invalidateAnalysisForProjectSwitch(false);
    }
    this.status = res.cancelled ? "stopped" : res.passed ? "pass" : "fail";
    this.stage = res.passed ? "done" : "error";

    const hasSchematic = Boolean(
      (this.analysis?.schematics && Object.keys(this.analysis.schematics).length > 0) ||
      (this.analysis?.scope_manifest && Object.keys(this.analysis.scope_manifest).length > 0)
    );
    const preferredTab = hasSchematic ? "schematic" : "console";
    this.postAnalysisState();
    this.postMetaState(preferredTab);

    if (res.passed) {
      vscode.window.setStatusBarMessage(
        `Elaborated ${this.config.topModule} in ${res.durationSec.toFixed(2)}s`,
        4000
      );
    } else {
      vscode.window.showErrorMessage(
        `Elaboration/Lint failed (${this.diagnostics.length} diagnostic(s)). Check Console.`
      );
    }
  }

  public async runSimulation(cleanBuild = false): Promise<void> {
    if (this.runner.isRunning()) {
      vscode.window.showWarningMessage("A simulation is already running.");
      return;
    }
    await this.ensureInitializedAsync();

    const simIssues = validateProjectConfig(this.config, this.scanResult, "sim");
    this.validationIssues = simIssues;
    this.postMetaState();

    const fatalNoTb = simIssues.find((i) => i.id === "no-tb" || i.id === "no-sv-tb");
    if (fatalNoTb && this.config.topModule && simIssues.filter((i) => i.severity === "error").length === 1) {
      const effPre = resolveEffectiveSimTarget(
        this.config,
        this.getActiveCheckedModules(),
        this.rtlHierarchy.svTestbenchModules || []
      );
      if (effPre.runnerMode === "sv_binary") {
        const action = await vscode.window.showWarningMessage(
          "No SystemVerilog testbench module is selected. Generate a starter SV testbench now?",
          "Generate SV Testbench",
          "Cancel"
        );
        if (action === "Generate SV Testbench") {
          await this.generateTestbench(this.config.topModule, "sv");
          this.recomputeValidation();
        } else {
          return;
        }
      } else {
        const action = await vscode.window.showWarningMessage(
          "No testbench (.py / .sv) is selected. Generate a starter testbench now?",
          "Generate pyuvm (.py)",
          "Generate SystemVerilog (.sv)",
          "Cancel"
        );
        if (action === "Generate pyuvm (.py)") {
          await this.generateTestbench(this.config.topModule, "pyuvm");
          this.recomputeValidation();
        } else if (action === "Generate SystemVerilog (.sv)") {
          await this.generateTestbench(this.config.topModule, "sv");
          this.recomputeValidation();
        } else {
          return;
        }
      }
    }

    const fatal = this.validationIssues.find((i) => i.severity === "error");
    if (fatal) {
      vscode.window.showErrorMessage(`Validation blocked run: ${fatal.message}`);
      return;
    }

    await vscode.workspace.saveAll(false);

    this.logs = [];
    this.status = "running";
    this.stage = "verilating";
    this.stageDetail = "Preparing build";
    this.vaporviewSync = {
      status: "idle",
      message: "Pending simulation completion...",
      addedCount: 0,
      preservedCount: 0,
    };
    this.broadcast({ type: "clearLog" });
    this.postMetaState("console");

    const appendLine = (line: string) => {
      this.logs.push(line);
      if (this.logs.length > 4000) this.logs.shift();
      this.broadcast({ type: "log", line });
    };

    const projectRoot = this.getActiveProjectRoot() || this.getWorkspaceRoot() || undefined;
    const {
      files: compiledRtl,
      unusedCount,
      runnerMode,
      compileTopModule,
      svTbTopModule,
    } = this.getEffectiveCompileRtl("sim");
    if (unusedCount > 0) {
      appendLine(
        `[PRUNE] Excluded ${unusedCount} uninstantiated/unused RTL file(s) outside '${compileTopModule}' hierarchy; compiling ${compiledRtl.length} file(s).`
      );
    }
    const pythonDirs = Array.from(
      new Set([
        ...(this.scanResult.testFiles || []).map((tf) => path.dirname(tf.filePath)),
        ...this.externalFiles
          .filter((fp) => fp.toLowerCase().endsWith(".py"))
          .map((fp) => path.dirname(fp)),
      ])
    );
    const runCfg: SimulationConfig = {
      ...this.config,
      simMode: runnerMode,
      svTbTopModule,
      rtlFiles: compiledRtl,
      pythonDirs,
      cleanBuild,
    };
    const result = await this.runner.run(
      projectRoot,
      runCfg,
      "sim",
      appendLine,
      (st, detail) => {
        this.stage = st;
        this.stageDetail = detail || "";
        this.broadcast({ type: "stageProgress", stage: st, detail: detail || "" });
      },
      {
        baselineAnalysisHost: this.getBaselineAnalysisPath(),
      }
    );

    this.lastResult = result;
    this.diagnostics = result.diagnostics || [];
    publishDiagnostics(this.diagCollection, this.diagnostics);

    if (result.analysis) {
      this.analysis = result.analysis;
      this.analysisVersion++;
      this.applyCoverageDecorations();
    } else if (this.analysis && this.analysis.top_module !== compileTopModule) {
      this.invalidateAnalysisForProjectSwitch(false);
    }
    this.status = result.cancelled ? "stopped" : result.passed ? "pass" : "fail";

    const testMod =
      runnerMode === "sv_binary"
        ? `${svTbTopModule || compileTopModule} (SV)`
        : this.config.testFilePath
        ? path.basename(this.config.testFilePath, ".py")
        : "test";
    const passCount = result.testResults.filter((t) => t.status === "pass").length;
    const failCount = result.testResults.filter((t) => t.status === "fail").length;

    const entry: RunHistoryEntry = {
      id: `${Date.now()}`,
      timestamp: new Date().toLocaleTimeString(),
      topModule: this.config.topModule,
      testModule: testMod,
      testcase: this.config.testcase,
      passed: result.passed,
      total: result.testResults.length,
      failures: failCount,
      durationSec: result.durationSec,
      waveformPath: result.waveformPath,
      resultsXmlPath: result.resultsXmlPath,
    };

    this.history = [entry, ...this.history].slice(0, 12);
    await this.context.workspaceState.update(HISTORY_STATE_KEY, this.history);

    if (result.waveformPath && this.config.autoOpenVaporView) {
      this.stage = "vaporview";
      this.stageDetail = "Syncing grouped netlist to VaporView";
      this.broadcast({ type: "stageProgress", stage: "vaporview", detail: this.stageDetail });

      const syncRes = await openAndPopulateVaporView({
        waveformPath: result.waveformPath,
        sessionFilePath: result.vaporviewSessionPath,
        topModule: this.config.topModule,
        relevantNets: this.analysis?.relevant_nets || [],
        autoPopulate: this.config.autoPopulateNets,
        preserveCustomNets: this.config.preserveCustomNets,
        forcePopulate: false,
        pinnedWatchlist: this.pinnedWatchlist,
      });
      this.vaporviewSync = syncRes;
      appendLine(`[VAPORVIEW] ${syncRes.message}`);
      void this.attachVaporViewMarkerWatcher();

      if (syncRes.status === "failed") {
        vscode.window.showWarningMessage(syncRes.message);
      }
    }

    this.stage = result.passed ? "done" : "error";
    const hasSchematic = Boolean(
      (this.analysis?.schematics && Object.keys(this.analysis.schematics).length > 0) ||
      (this.analysis?.scope_manifest && Object.keys(this.analysis.scope_manifest).length > 0)
    );
    const preferredTab =
      !result.passed && !result.cancelled ? "console" : hasSchematic ? "schematic" : "console";

    this.postAnalysisState();
    this.postMetaState(preferredTab);

    if (result.cancelled) {
      vscode.window.showInformationMessage("Simulation stopped.");
    } else if (result.timedOut) {
      vscode.window.showErrorMessage(`Simulation timed out after ${this.config.timeoutSec}s.`);
    } else if (result.passed) {
      vscode.window.showInformationMessage(
        `Simulation PASSED (${passCount}/${result.testResults.length} tests in ${result.durationSec.toFixed(2)}s).`
      );
    } else {
      vscode.window.showErrorMessage(
        `Simulation FAILED (${failCount} failed). Click a failure timestamp to jump VaporView.`
      );
    }
  }

  public stopSimulation(): void {
    if (this.runner.isRunning()) {
      this.runner.stop();
      this.status = "stopped";
      this.stage = "idle";
      this.stageDetail = "Stopped by user";
      this.postMetaState();
    }
  }

  public togglePauseSimulation(): void {
    if (!this.runner.isRunning()) return;
    if (this.runner.isPaused()) {
      if (this.runner.resume()) {
        this.stageDetail = this.stageDetail.replace(/^Paused\s*—\s*/i, "");
        this.broadcast({ type: "log", line: "[INFO] Resumed active process group (SIGCONT)." });
      }
    } else {
      if (this.runner.pause()) {
        if (!/^Paused/i.test(this.stageDetail)) {
          this.stageDetail = this.stageDetail ? `Paused — ${this.stageDetail}` : "Paused by user";
        }
        this.broadcast({ type: "log", line: "[INFO] Paused active process group (SIGSTOP)." });
      }
    }
    this.postMetaState();
  }

  public async runRegression(): Promise<void> {
    if (this.runner.isRunning()) {
      vscode.window.showWarningMessage("A simulation or regression sweep is already running.");
      return;
    }
    await this.ensureInitializedAsync();

    const simIssues = validateProjectConfig(this.config, this.scanResult, "sim");
    this.validationIssues = simIssues;
    const fatal = simIssues.find((i) => i.severity === "error");
    if (fatal) {
      this.postMetaState();
      vscode.window.showErrorMessage(`Validation blocked regression: ${fatal.message}`);
      return;
    }

    await vscode.workspace.saveAll(false);
    this.logs = [];
    this.status = "running";
    this.stage = "simulating";
    this.stageDetail = "Running multi-seed & parameter regression matrix";
    this.regressionSummary = null;
    this.broadcast({ type: "clearLog" });
    this.postMetaState("console");

    const appendLine = (line: string) => {
      this.logs.push(line);
      if (this.logs.length > 4000) this.logs.shift();
      this.broadcast({ type: "log", line });
    };

    const projectRoot = this.getActiveProjectRoot() || this.getWorkspaceRoot() || "";
    const {
      files: compiledRtl,
      runnerMode,
      svTbTopModule,
    } = this.getEffectiveCompileRtl("sim");
    const pythonDirs = Array.from(
      new Set([
        ...(this.scanResult.testFiles || []).map((tf) => path.dirname(tf.filePath)),
        ...this.externalFiles
          .filter((fp) => fp.toLowerCase().endsWith(".py"))
          .map((fp) => path.dirname(fp)),
      ])
    );

    const spec: RegressionSpec = this.config.regressionSpec || {
      testTargets: this.config.testcase ? [this.config.testcase] : [],
      parameterSets: this.config.parameters.length > 0 ? [this.config.parameters.join(", ")] : [],
      seeds: this.config.seed ? [this.config.seed] : ["101", "202"],
      concurrency: 2,
    };

    const effectiveProjectRoot =
      projectRoot ||
      (this.config.testFilePath
        ? path.dirname(this.config.testFilePath)
        : path.dirname(compiledRtl[0]));

    const summary = await executeRegressionSweep({
      runner: this.runner,
      projectRoot: effectiveProjectRoot,
      baseConfig: {
        ...this.config,
        simMode: runnerMode,
        svTbTopModule,
        rtlFiles: compiledRtl,
        pythonDirs,
      },
      spec,
      runnerMode,
      svTbModules: this.rtlHierarchy.svTestbenchModules || [],
      baselineAnalysisHost: this.getBaselineAnalysisPath(),
      onLine: appendLine,
      onCellUpdate: (cells, totalCells) => {
        this.regressionSummary = {
          id: "live",
          startedAt: new Date().toLocaleTimeString(),
          durationSec: 0,
          totalCells,
          passedCells: cells.filter((c) => c.passed).length,
          failedCells: cells.filter((c) => !c.passed).length,
          cells,
        };
        this.stageDetail = `Regression ${cells.length}/${totalCells} complete`;
        this.broadcast({ type: "regressionUpdate", summary: this.regressionSummary });
      },
    });

    this.regressionSummary = summary;
    const vsCfg = vscode.workspace.getConfiguration("silleypoint");
    const distro = vsCfg.get<string>("wslDistro", "Ubuntu") || "Ubuntu";

    const analysisSource =
      summary.mergedAnalysisPath ||
      summary.cells.find((c) => c.passed && c.analysisPath)?.analysisPath ||
      summary.cells.find((c) => c.analysisPath)?.analysisPath;
    if (analysisSource) {
      const loaded = await loadAnalysisJsonAsync(analysisSource, distro);
      if (loaded) {
        this.analysis = loaded;
        if (this.pinnedBaselineLabel) {
          this.analysis.pinned_baseline_label = this.pinnedBaselineLabel;
        }
        this.analysisVersion++;
        this.applyCoverageDecorations();
      }
    }

    const repCell = summary.cells.find((c) => c.passed) || summary.cells[0];
    if (repCell) {
      this.lastResult = {
        mode: "sim",
        simRunner: runnerMode,
        passed: summary.failedCells === 0 && summary.passedCells === summary.totalCells,
        exitCode: summary.failedCells > 0 ? 1 : 0,
        durationSec: summary.durationSec,
        waveformPath: repCell.waveformPath,
        resultsXmlPath: repCell.resultsXmlPath,
        coverageDatPath: summary.mergedCoverageDatPath || repCell.coverageDatPath,
        testResults: [],
      };
    }

    this.status =
      summary.failedCells === 0 && summary.passedCells === summary.totalCells ? "pass" : "fail";
    this.stage = this.status === "pass" ? "done" : "error";
    this.postMetaState("console");
    this.postAnalysisState();

    if (this.status === "pass") {
      vscode.window.showInformationMessage(
        `Regression PASSED (${summary.passedCells}/${summary.totalCells} cells in ${summary.durationSec.toFixed(1)}s).`
      );
    } else {
      vscode.window.showWarningMessage(
        `Regression finished: ${summary.passedCells}/${summary.totalCells} passed, ${summary.failedCells} failed.`
      );
    }
  }

  public async loadRegressionCell(cellId: string): Promise<void> {
    const cell = this.regressionSummary?.cells.find((c) => c.id === cellId);
    if (!cell) return;
    const vsCfg = vscode.workspace.getConfiguration("silleypoint");
    const distro = vsCfg.get<string>("wslDistro", "Ubuntu") || "Ubuntu";

    if (cell.analysisPath && fs.existsSync(cell.analysisPath)) {
      const loaded = await loadAnalysisJsonAsync(cell.analysisPath, distro);
      if (loaded) {
        this.analysis = loaded;
        if (this.pinnedBaselineLabel) {
          this.analysis.pinned_baseline_label = this.pinnedBaselineLabel;
        }
        this.analysisVersion++;
        this.applyCoverageDecorations();
        this.postAnalysisState();
      }
    }
    this.lastResult = {
      mode: "sim",
      passed: cell.passed,
      exitCode: cell.exitCode,
      durationSec: cell.durationSec,
      waveformPath: cell.waveformPath,
      resultsXmlPath: cell.resultsXmlPath,
      coverageDatPath: cell.coverageDatPath,
      testResults: [],
    };
    this.postMetaState();

    if (cell.waveformPath && fs.existsSync(cell.waveformPath)) {
      const sessPath = path.join(path.dirname(cell.waveformPath), "dump.vaporview.json");
      await openAndPopulateVaporView({
        waveformPath: cell.waveformPath,
        sessionFilePath: fs.existsSync(sessPath) ? sessPath : undefined,
        topModule: this.config.topModule,
        relevantNets: this.analysis?.relevant_nets || [],
        autoPopulate: this.config.autoPopulateNets,
        preserveCustomNets: this.config.preserveCustomNets,
        forcePopulate: true,
        pinnedWatchlist: this.pinnedWatchlist,
      });
      void this.attachVaporViewMarkerWatcher();
    }
    vscode.window.setStatusBarMessage(
      `Loaded cell #${cell.idx}: ${cell.testTarget} (${cell.parameterSet}, seed=${cell.seed})`,
      3500
    );
  }

  public async reapplyNetsToVaporView(): Promise<void> {
    const wavePath = this.findLatestWaveformPath();
    if (!wavePath) {
      this.vaporviewSync = {
        status: "failed",
        addedCount: 0,
        preservedCount: 0,
        message: "No waveform file (.fst or .vcd) found for active project. Run Simulation first.",
      };
      this.postMetaState();
      vscode.window.showInformationMessage("No waveform file found yet. Run a simulation first.");
      return;
    }
    this.vaporviewSync = {
      status: "idle",
      addedCount: 0,
      preservedCount: 0,
      message: "Syncing waveforms to VaporView...",
    };
    this.postMetaState();

    const sessPath = path.join(path.dirname(wavePath), "dump.vaporview.json");
    const outcome = await openAndPopulateVaporView({
      waveformPath: wavePath,
      sessionFilePath: fs.existsSync(sessPath) ? sessPath : undefined,
      topModule: this.config.topModule,
      relevantNets: this.analysis?.relevant_nets || [],
      autoPopulate: true,
      preserveCustomNets: this.config.preserveCustomNets,
      forcePopulate: true,
      pinnedWatchlist: this.pinnedWatchlist,
    });
    this.vaporviewSync = outcome;
    this.postMetaState();
    void this.attachVaporViewMarkerWatcher();
    if (outcome.status === "failed") {
      vscode.window.showWarningMessage(outcome.message);
    } else {
      vscode.window.showInformationMessage(outcome.message);
    }
  }

  public async openLatestWaveform(): Promise<void> {
    const wavePath = this.findLatestWaveformPath();
    if (!wavePath) {
      vscode.window.showInformationMessage(
        "No waveform file (.fst or .vcd) found yet. Run a simulation first."
      );
      return;
    }
    const sessPath = path.join(path.dirname(wavePath), "dump.vaporview.json");
    const outcome = await openAndPopulateVaporView({
      waveformPath: wavePath,
      sessionFilePath: fs.existsSync(sessPath) ? sessPath : undefined,
      topModule: this.config.topModule,
      relevantNets: this.analysis?.relevant_nets || [],
      autoPopulate: this.config.autoPopulateNets,
      preserveCustomNets: this.config.preserveCustomNets,
      forcePopulate: true,
      pinnedWatchlist: this.pinnedWatchlist,
    });
    this.vaporviewSync = outcome;
    this.postMetaState();
    void this.attachVaporViewMarkerWatcher();
  }

  private findLatestWaveformPath(): string | undefined {
    if (this.lastResult?.waveformPath && fs.existsSync(this.lastResult.waveformPath)) {
      return this.lastResult.waveformPath;
    }
    const candidates: string[] = [];
    const root = this.getActiveProjectRoot() || this.getWorkspaceRoot();
    if (root) {
      candidates.push(path.join(root, "sim_out", "dump.fst"), path.join(root, "sim_out", "dump.vcd"));
    }
    if (this.analysis?.analysisDirHost) {
      candidates.push(
        path.join(this.analysis.analysisDirHost, "dump.fst"),
        path.join(this.analysis.analysisDirHost, "dump.vcd")
      );
    }
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        return c;
      }
    }
    return undefined;
  }

  private isAuthorizedFilePath(candidate: string): boolean {
    if (!candidate || typeof candidate !== "string" || candidate.includes("\0")) {
      return false;
    }
    const norm = path.normalize(path.resolve(candidate)).toLowerCase();
    const roots = [
      this.getWorkspaceRoot(),
      this.getActiveProjectRoot(),
      this.context.globalStorageUri.fsPath,
    ]
      .filter(Boolean)
      .map((r) => path.normalize(path.resolve(r)).toLowerCase() + path.sep);

    if (roots.some((r) => norm.startsWith(r) || norm + path.sep === r)) {
      return true;
    }

    const explicit = new Set(
      [
        ...(this.config.rtlFiles || []),
        ...(this.config.includeDirs || []),
        this.config.testFilePath,
        ...this.externalFiles,
        ...this.history.map((h) => h.waveformPath || ""),
      ]
        .filter(Boolean)
        .map((p) => path.normalize(path.resolve(p)).toLowerCase())
    );
    return explicit.has(norm);
  }

  private applySanitizedConfig(raw: unknown, persist = true): void {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const obj = raw as Record<string, unknown>;
    const strArr = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0 && !x.includes("\0")) : undefined;

    const rtl = strArr(obj.rtlFiles);
    if (rtl !== undefined) this.config.rtlFiles = rtl;
    const inc = strArr(obj.includeDirs);
    if (inc !== undefined) this.config.includeDirs = inc;
    const lib = strArr(obj.libDirs);
    if (lib !== undefined) this.config.libDirs = lib;
    const libExts = strArr(obj.libExts);
    if (libExts !== undefined) this.config.libExts = libExts;
    const defs = strArr(obj.defines);
    if (defs !== undefined) this.config.defines = defs;
    const params = strArr(obj.parameters);
    if (params !== undefined) this.config.parameters = params;
    const extraArgs = strArr(obj.extraVerilatorArgs);
    if (extraArgs !== undefined) this.config.extraVerilatorArgs = extraArgs;
    const plus = strArr(obj.plusargs);
    if (plus !== undefined) this.config.plusargs = plus;
    const dataFiles = strArr(obj.dataFiles);
    if (dataFiles !== undefined) this.config.dataFiles = dataFiles;
    if (typeof obj.verilatorThreads === "number" && Number.isFinite(obj.verilatorThreads)) {
      this.config.verilatorThreads = Math.max(0, Math.min(32, Math.round(obj.verilatorThreads)));
    }

    if (typeof obj.topModule === "string") this.config.topModule = obj.topModule.trim();
    if (typeof obj.topModuleAuto === "boolean") this.config.topModuleAuto = obj.topModuleAuto;
    if (typeof obj.pruneUninstantiated === "boolean") this.config.pruneUninstantiated = obj.pruneUninstantiated;
    if (obj.simMode === "auto" || obj.simMode === "python" || obj.simMode === "sv_binary") {
      this.config.simMode = obj.simMode;
    }
    if (typeof obj.svTbTopModule === "string") this.config.svTbTopModule = obj.svTbTopModule.trim();
    if (typeof obj.enableCoverage === "boolean") this.config.enableCoverage = obj.enableCoverage;
    if (typeof obj.enableAssertions === "boolean") this.config.enableAssertions = obj.enableAssertions;
    if (obj.regressionSpec && typeof obj.regressionSpec === "object" && !Array.isArray(obj.regressionSpec)) {
      const rs = obj.regressionSpec as Record<string, unknown>;
      const toList = (val: unknown) =>
        Array.isArray(val)
          ? val.map((x) => String(x).trim()).filter(Boolean).slice(0, 64)
          : [];
      const concRaw = Number(rs.concurrency);
      this.config.regressionSpec = {
        testTargets: toList(rs.testTargets),
        parameterSets: toList(rs.parameterSets),
        seeds: toList(rs.seeds),
        concurrency: Number.isFinite(concRaw) ? Math.max(1, Math.min(4, Math.round(concRaw))) : 2,
        traceOnFailOnly: Boolean(rs.traceOnFailOnly),
      };
    }
    if (typeof obj.testFilePath === "string" && !obj.testFilePath.includes("\0")) {
      this.config.testFilePath = obj.testFilePath;
    }
    if (typeof obj.testcase === "string") this.config.testcase = obj.testcase.trim();
    if (obj.traceFormat === "fst" || obj.traceFormat === "vcd" || obj.traceFormat === "none") {
      this.config.traceFormat = obj.traceFormat;
    }
    if (typeof obj.traceStructs === "boolean") this.config.traceStructs = obj.traceStructs;
    if (typeof obj.traceDepth === "number" && Number.isFinite(obj.traceDepth)) {
      this.config.traceDepth = Math.max(0, Math.min(64, Math.round(obj.traceDepth)));
    }
    if (typeof obj.traceMaxArray === "number" && Number.isFinite(obj.traceMaxArray)) {
      this.config.traceMaxArray = Math.max(0, Math.min(4096, Math.round(obj.traceMaxArray)));
    }
    if (typeof obj.timing === "boolean") this.config.timing = obj.timing;
    if (typeof obj.noFatal === "boolean") this.config.noFatal = obj.noFatal;
    if (typeof obj.timescale === "string") this.config.timescale = obj.timescale.trim() || "1ns/1ps";
    if (typeof obj.seed === "string") this.config.seed = obj.seed.trim();
    if (typeof obj.timeoutSec === "number" && Number.isFinite(obj.timeoutSec)) {
      this.config.timeoutSec = Math.max(0, Math.min(3600, Math.round(obj.timeoutSec)));
    }
    if (typeof obj.maxSignals === "number" && Number.isFinite(obj.maxSignals)) {
      this.config.maxSignals = Math.max(5, Math.min(300, Math.round(obj.maxSignals)));
    }
    if (typeof obj.autoOpenVaporView === "boolean") this.config.autoOpenVaporView = obj.autoOpenVaporView;
    if (typeof obj.autoPopulateNets === "boolean") this.config.autoPopulateNets = obj.autoPopulateNets;
    if (typeof obj.preserveCustomNets === "boolean") this.config.preserveCustomNets = obj.preserveCustomNets;

    if (persist) {
      this.saveConfig();
    }
  }

  private async importLocalFiles(
    items: Array<{ name: string; srcPath?: string; content?: string }>,
    fromDialog: boolean,
    intent: "auto" | "rtl" | "tb" | "data" = "auto"
  ): Promise<void> {
    if (!items || items.length === 0) return;

    const prevRoot = this.getActiveProjectRoot();
    const prevTop = this.config.topModule;

    // If user uploaded/selected files directly from another detected preset directory,
    // switch activePresetId cleanly instead of polluting the previous preset's folder.
    if (this.scanResult.presets.length > 0 && intent !== "tb") {
      const matchedPreset = this.scanResult.presets.find((cand) => {
        const cp = path.normalize(path.resolve(cand.rootDir)).toLowerCase() + path.sep;
        return items.some(
          (i) => i.srcPath && path.normalize(path.resolve(i.srcPath)).toLowerCase().startsWith(cp)
        );
      });
      if (matchedPreset && matchedPreset.id !== this.activePresetId) {
        await this.selectPreset(matchedPreset.id);
      }
    }

    const baseRoot =
      this.getActiveProjectRoot() ||
      this.getWorkspaceRoot() ||
      path.join(this.context.globalStorageUri.fsPath, "uploaded_project");
    const rootNorm = path.normalize(path.resolve(baseRoot)).toLowerCase() + path.sep;

    const hasExternalOnDisk = items.some(
      (i) => i.srcPath && fs.existsSync(i.srcPath) && !path.normalize(path.resolve(i.srcPath)).toLowerCase().startsWith(rootNorm)
    );
    const hasMemoryOnly = items.some((i) => !i.srcPath || !fs.existsSync(i.srcPath));

    let copyIntoProject = !hasExternalOnDisk || hasMemoryOnly;
    if (hasExternalOnDisk && fromDialog) {
      const modePick = await vscode.window.showQuickPick(
        [
          {
            label: "Copy into Project Folder (Recommended)",
            detail: `Copies into ${path.basename(baseRoot)}/{rtl,inc,tb} for isolated builds`,
            copy: true,
          },
          {
            label: "Reference in Place (Link PC Path)",
            detail: "Reads files directly from their current folder on your PC",
            copy: false,
          },
        ],
        { placeHolder: "How should uploaded files outside the project be imported?" }
      );
      if (!modePick) return;
      copyIntoProject = modePick.copy;
    }

    let conflictPolicy: "ask" | "overwrite" | "rename" | "skip" = "ask";
    const nextRtl = new Set(this.config.rtlFiles);
    const nextData = new Set(this.config.dataFiles || []);
    const uploadedPy: string[] = [];
    const uploadedSvTb: string[] = [];
    const filelistWarnings: string[] = [];

    const resolveTargetDest = (fileName: string, ext: string, itemText?: string, itemSrc?: string) => {
      const safe = sanitizeUploadFilename(fileName);
      let isSvTbHint = intent === "tb";
      if (!isSvTbHint && intent === "auto" && (ext === ".sv" || ext === ".v")) {
        const lower = fileName.toLowerCase();
        if (lower.startsWith("tb_") || lower.endsWith("_tb.sv") || lower.endsWith("_tb.v") || lower.includes("testbench")) {
          isSvTbHint = true;
        } else if (itemText && (itemText.includes("$finish") || itemText.includes("$dumpfile"))) {
          isSvTbHint = true;
        } else if (itemSrc && fs.existsSync(itemSrc)) {
          const parsed = parseRtlFile(itemSrc, this.config.defines || []);
          isSvTbHint = parsed.some((m) => m.isTestbench);
        }
      }
      const subDir =
        ext === ".py" || ((ext === ".sv" || ext === ".v") && isSvTbHint)
          ? "tb"
          : ext === ".svh" || ext === ".vh"
          ? "inc"
          : ext === ".hex" || ext === ".mem" || ext === ".bin" || ext === ".dat"
          ? "mem"
          : ext === ".f" || ext === ".vc"
          ? "."
          : "rtl";
      const destDir = path.join(baseRoot, subDir);
      fs.mkdirSync(destDir, { recursive: true });
      return { destDir, candidate: path.join(destDir, safe), safe, isSvTbHint };
    };

    const uniqueRenamed = (dir: string, filename: string): string => {
      const ext = path.extname(filename);
      const stem = path.basename(filename, ext);
      let idx = 1;
      let cand = path.join(dir, `${stem}_${idx}${ext}`);
      while (fs.existsSync(cand)) {
        idx++;
        cand = path.join(dir, `${stem}_${idx}${ext}`);
      }
      return cand;
    };

    const allowedExts = new Set([".v", ".sv", ".svh", ".vh", ".vlt", ".py", ".f", ".vc", ".hex", ".mem", ".bin", ".dat"]);
    const dataExts = new Set([".hex", ".mem", ".bin", ".dat"]);
    for (const item of items) {
      const ext = path.extname(item.name).toLowerCase();
      if (!allowedExts.has(ext)) {
        vscode.window.showWarningMessage(
          `Skipped unsupported file '${item.name}'. Allowed: .v, .sv, .svh, .vh, .vlt, .py, .f, .vc, .hex, .mem, .bin, .dat`
        );
        continue;
      }

      let finalPath = "";
      let isSvTbFile = intent === "tb" && (ext === ".sv" || ext === ".v");
      const existsOnDisk = Boolean(item.srcPath && fs.existsSync(item.srcPath));
      const alreadyInsideRoot =
        existsOnDisk &&
        path.normalize(path.resolve(item.srcPath!)).toLowerCase().startsWith(rootNorm);

      if (alreadyInsideRoot || (!copyIntoProject && existsOnDisk)) {
        finalPath = item.srcPath!;
        this.removeHiddenFile(finalPath);
        if (!alreadyInsideRoot) {
          this.addExternalFile(finalPath);
        }
      } else {
        const { destDir, candidate, safe, isSvTbHint } = resolveTargetDest(
          item.name,
          ext,
          item.content,
          item.srcPath
        );
        if (isSvTbHint) isSvTbFile = true;
        let targetPath = candidate;
        if (fs.existsSync(targetPath)) {
          if (conflictPolicy === "ask") {
            const pick = await vscode.window.showWarningMessage(
              `'${safe}' already exists in ${path.basename(destDir)}/. How would you like to handle conflicts?`,
              { modal: true },
              "Overwrite",
              "Rename Copy",
              "Skip",
              "Overwrite All",
              "Skip All"
            );
            if (!pick) break;
            if (pick === "Overwrite All") conflictPolicy = "overwrite";
            else if (pick === "Skip All") {
              conflictPolicy = "skip";
              continue;
            } else if (pick === "Skip") continue;
            else if (pick === "Rename Copy") targetPath = uniqueRenamed(destDir, safe);
          } else if ((conflictPolicy as string) === "rename") {
            targetPath = uniqueRenamed(destDir, safe);
          } else if (conflictPolicy === "skip") {
            continue;
          }
        }

        if (existsOnDisk) {
          fs.copyFileSync(item.srcPath!, targetPath);
        } else {
          fs.writeFileSync(targetPath, item.content || "", "utf-8");
        }
        finalPath = targetPath;
        this.removeHiddenFile(finalPath);
      }

      if (ext === ".v" || ext === ".sv" || ext === ".vlt") {
        nextRtl.add(finalPath);
        this.userClearedRtl = false;
        if (ext !== ".vlt") {
          const parsedMods = parseRtlFile(finalPath, this.config.defines || []);
          if (isSvTbFile || parsedMods.some((m) => m.isTestbench)) {
            this.addCustomTbFile(finalPath);
            uploadedSvTb.push(finalPath);
          }
        }
      } else if (ext === ".svh" || ext === ".vh") {
        const incDir = path.dirname(finalPath);
        if (!this.config.includeDirs.includes(incDir)) {
          this.config.includeDirs.push(incDir);
        }
      } else if (ext === ".py") {
        uploadedPy.push(finalPath);
        this.addCustomTbFile(finalPath);
        if (!alreadyInsideRoot) {
          this.addExternalFile(finalPath);
        }
      } else if (dataExts.has(ext)) {
        const rel = path.relative(baseRoot, finalPath);
        const storedPath = !rel.startsWith("..") && !path.isAbsolute(rel)
          ? rel.replace(/\\/g, "/")
          : finalPath;
        nextData.add(storedPath);
      } else if (ext === ".f" || ext === ".vc") {
        const parsed = parseFilelist(finalPath);
        filelistWarnings.push(...parsed.warnings);
        for (const r of parsed.rtlFiles) {
          nextRtl.add(r);
          if (!path.normalize(path.resolve(r)).toLowerCase().startsWith(rootNorm)) {
            this.addExternalFile(r);
          } else {
            this.removeHiddenFile(r);
          }
        }
        for (const df of parsed.dataFiles || []) {
          nextData.add(df);
        }
        this.config.includeDirs = Array.from(
          new Set([...this.config.includeDirs, ...parsed.includeDirs])
        );
        this.config.libDirs = Array.from(
          new Set([...(this.config.libDirs || []), ...parsed.libDirs])
        );
        this.config.defines = Array.from(new Set([...this.config.defines, ...parsed.defines]));
      }
    }

    this.config.rtlFiles = orderSystemVerilogFiles(Array.from(nextRtl), this.config.defines || []);
    this.config.dataFiles = Array.from(nextData);

    // Auto-select uploaded testbench and switch active verification runner seamlessly
    if (uploadedSvTb.length > 0 && (intent === "tb" || uploadedPy.length === 0)) {
      const svMods = uploadedSvTb.flatMap((fp) => parseRtlFile(fp, this.config.defines || []));
      const svTop =
        svMods.find((m) => m.isTestbench)?.name ||
        [...svMods].reverse().find((m) => m.kind === "module")?.name;
      if (svTop) {
        this.config.simMode = "sv_binary";
        this.config.svTbTopModule = svTop;
        this.config.timing = true;
      }
    } else if (uploadedPy.length > 0) {
      const preferredPy =
        uploadedPy.find((fp) => parsePythonTestFile(fp).tests.length > 0) ||
        uploadedPy[uploadedPy.length - 1];
      this.config.testFilePath = preferredPy;
      this.config.testcase = "";
      if (intent === "tb" || this.config.simMode === "sv_binary" || !this.config.svTbTopModule) {
        this.config.simMode = "python";
      }
    }

    this.saveCurrentPresetSnapshot();
    this.saveConfig();
    await this.refreshWorkspaceScanAsync();

    const nextRoot = this.getActiveProjectRoot();
    if (
      (prevRoot && nextRoot && path.normalize(prevRoot).toLowerCase() !== path.normalize(nextRoot).toLowerCase()) ||
      (prevTop && this.config.topModule && prevTop !== this.config.topModule)
    ) {
      this.invalidateAnalysisForProjectSwitch(true);
      await this.loadExistingAnalysisAsync();
      this.postAnalysisState();
    }

    if (filelistWarnings.length > 0) {
      vscode.window.showWarningMessage(`Filelist warnings: ${filelistWarnings[0]}`);
    } else if (uploadedPy.length > 0) {
      vscode.window.setStatusBarMessage(
        `Loaded Python testbench: ${path.basename(this.config.testFilePath)} (cocotb/pyuvm)`,
        3500
      );
    } else if (uploadedSvTb.length > 0 && this.config.svTbTopModule) {
      vscode.window.setStatusBarMessage(
        `Loaded SystemVerilog testbench: ${this.config.svTbTopModule} (--binary)`,
        3500
      );
    }
  }

  private async uploadTestbenchesFromPc(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: true,
      filters: {
        "Testbenches (.py, .sv, .v)": ["py", "sv", "v"],
        "All Files": ["*"],
      },
      openLabel: "Upload Testbench (.py / .sv)",
    });
    if (!picked || picked.length === 0) return;

    await this.importLocalFiles(
      picked.map((u) => ({ name: path.basename(u.fsPath), srcPath: u.fsPath })),
      true,
      "tb"
    );
  }

  private async uploadFilesFromPc(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: true,
      filters: {
        "HDL / Testbench / Filelist": ["v", "sv", "vh", "svh", "vlt", "py", "f"],
        "All Files": ["*"],
      },
      openLabel: "Upload Files to SilleyPoint",
    });
    if (!picked || picked.length === 0) return;

    await this.importLocalFiles(
      picked.map((u) => ({ name: path.basename(u.fsPath), srcPath: u.fsPath })),
      true
    );
  }

  private async uploadDataFilesFromPc(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: true,
      filters: {
        "Memory / Stimulus Images (.hex, .mem, .bin, .dat)": ["hex", "mem", "bin", "dat"],
        "All Files": ["*"],
      },
      openLabel: "Stage Memory / Data Files",
    });
    if (!picked || picked.length === 0) return;
    await this.importLocalFiles(
      picked.map((u) => ({ name: path.basename(u.fsPath), srcPath: u.fsPath })),
      true
    );
  }

  private async uploadFolderFromPc(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: "Upload RTL/TB Folder",
    });
    if (!picked || picked.length === 0) return;

    const folderScan = await scanWorkspaceDirectoryAsync(picked[0].fsPath);
    const allFiles = [
      ...folderScan.rtlFiles,
      ...folderScan.headerFiles,
      ...folderScan.pythonFiles,
    ];
    if (allFiles.length === 0) {
      vscode.window.showWarningMessage(
        `No .v, .sv, .vh, .svh, or .py files found inside ${path.basename(picked[0].fsPath)}.`
      );
      return;
    }
    await this.importLocalFiles(
      allFiles.map((fp) => ({ name: path.basename(fp), srcPath: fp })),
      true
    );
  }

  private async generateTestbench(
    topModuleName: string,
    framework: "pyuvm" | "cocotb" | "sv"
  ): Promise<void> {
    const activeMods = this.getActiveCheckedModules();
    const mod =
      activeMods.find((m) => m.name === topModuleName && m.kind !== "package") ||
      this.scanResult.modules.find((m) => m.name === topModuleName && m.kind !== "package");
    if (!mod) {
      vscode.window.showErrorMessage(`Could not find module definition for '${topModuleName}'.`);
      return;
    }

    const baseRoot =
      this.getActiveProjectRoot() ||
      this.getWorkspaceRoot() ||
      path.dirname(path.dirname(mod.filePath));
    const tbDir = path.join(baseRoot, "tb");
    fs.mkdirSync(tbDir, { recursive: true });
    const fileName = framework === "sv" ? `tb_${mod.name}.sv` : `test_${mod.name}.py`;
    const targetPath = path.join(tbDir, fileName);

    if (fs.existsSync(targetPath)) {
      const choice = await vscode.window.showWarningMessage(
        `${path.basename(targetPath)} already exists. Overwrite it?`,
        "Overwrite",
        "Cancel"
      );
      if (choice !== "Overwrite") return;
    }

    const code = generateStarterTestbench(mod, framework);
    fs.writeFileSync(targetPath, code, "utf-8");

    if (framework === "sv") {
      if (!this.config.rtlFiles.includes(targetPath)) {
        this.config.rtlFiles = orderSystemVerilogFiles([...this.config.rtlFiles, targetPath], this.config.defines || []);
      }
      this.config.simMode = "sv_binary";
      this.config.svTbTopModule = `tb_${mod.name}`;
      this.config.timing = true;
    } else {
      this.config.simMode = this.config.simMode === "sv_binary" ? "python" : this.config.simMode;
      this.config.testFilePath = targetPath;
      this.config.testcase = "";
    }
    this.saveConfig();
    await this.refreshWorkspaceScanAsync();

    const doc = await vscode.workspace.openTextDocument(targetPath);
    await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
    vscode.window.showInformationMessage(
      `Generated ${framework === "sv" ? "SystemVerilog (--binary)" : framework} starter testbench: ${path.basename(targetPath)}`
    );
  }

  public installToolchain(): void {
    const vsCfg = vscode.workspace.getConfiguration("silleypoint");
    const distro = vsCfg.get<string>("wslDistro", "Ubuntu") || "Ubuntu";
    const setupScriptHost = path.join(this.context.extensionPath, "resources", "setup_toolchain.sh");
    if (!fs.existsSync(setupScriptHost)) {
      vscode.window.showErrorMessage("Bundled setup_toolchain.sh was not found in extension resources.");
      return;
    }
    const rustDirHost = path.join(this.context.extensionPath, "rust", "verif-analyzer");
    const setupWsl = hostToWslPath(setupScriptHost);
    const rustWsl = fs.existsSync(rustDirHost) ? hostToWslPath(rustDirHost) : "";

    const term = isWindowsHost()
      ? vscode.window.createTerminal({
          name: "SilleyPoint Toolchain Setup",
          shellPath: "wsl.exe",
          shellArgs: ["-d", distro, "-e", "bash", setupWsl, rustWsl],
        })
      : vscode.window.createTerminal({
          name: "SilleyPoint Toolchain Setup",
          shellPath: "bash",
          shellArgs: [setupScriptHost, fs.existsSync(rustDirHost) ? rustDirHost : ""],
        });
    term.show();
    vscode.window.showInformationMessage(
      "Running SilleyPoint toolchain setup in integrated terminal. Click Refresh/Doctor when finished."
    );
  }

  private async saveSchematicExport(
    format: "svg" | "png",
    defaultName: string,
    data: string
  ): Promise<void> {
    if (!data || typeof data !== "string") return;
    const baseRoot = this.getActiveProjectRoot() || this.getWorkspaceRoot() || process.cwd();
    const safeStem = sanitizeUploadFilename(defaultName).replace(/\.[^.]+$/, "") || "schematic";
    const uri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(baseRoot, `${safeStem}.${format}`)),
      filters: format === "svg" ? { "SVG Vector": ["svg"] } : { "PNG Image": ["png"] },
      saveLabel: `Export Schematic (${format.toUpperCase()})`,
    });
    if (!uri) return;

    if (format === "svg") {
      fs.writeFileSync(uri.fsPath, data, "utf-8");
    } else {
      const m = data.match(/^data:image\/png;base64,(.+)$/);
      if (!m) {
        vscode.window.showErrorMessage("Invalid PNG export payload.");
        return;
      }
      fs.writeFileSync(uri.fsPath, Buffer.from(m[1], "base64"));
    }
    vscode.window.showInformationMessage(`Exported schematic: ${path.basename(uri.fsPath)}`);
  }

  private attachMessageHandler(webview: vscode.Webview): void {
    webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg.type !== "string") return;

      switch (msg.type) {
        case "ready":
          this.postFullStateTo(webview);
          break;
        case "updateConfig": {
          const prevDefs = JSON.stringify(this.config.defines || []);
          this.applySanitizedConfig(msg.config, true);
          this.saveCurrentPresetSnapshot();
          if (JSON.stringify(this.config.defines || []) !== prevDefs) {
            this.refreshWorkspaceScan();
          } else {
            this.recomputeValidation();
            this.postMetaState();
          }
          break;
        }
        case "requestScope": {
          if (typeof msg.scopeId === "string" && msg.scopeId) {
            const sc = await this.resolveScope(msg.scopeId);
            if (sc) {
              void webview.postMessage({
                type: "scopeData",
                scopeId: msg.scopeId,
                scope: sc,
              });
            }
          }
          break;
        }
        case "requestScopesBatch": {
          if (Array.isArray(msg.scopeIds)) {
            const loaded: Record<string, SchematicScope> = {};
            for (const sid of msg.scopeIds.slice(0, 24)) {
              if (typeof sid === "string" && sid) {
                const sc = await this.resolveScope(sid);
                if (sc) {
                  loaded[sid] = sc;
                }
              }
            }
            if (Object.keys(loaded).length > 0) {
              void webview.postMessage({
                type: "scopesBatchData",
                scopes: loaded,
              });
            }
          }
          break;
        }
        case "requestCrossTrace": {
          if (this.analysis?.cross_traces_rel_path && this.analysis.analysisDirHost) {
            const vsCfg = vscode.workspace.getConfiguration("silleypoint");
            const distro = vsCfg.get<string>("wslDistro", "Ubuntu") || "Ubuntu";
            const loaded = await loadCrossTracesAsync(
              this.analysis.analysisDirHost,
              this.analysis.cross_traces_rel_path,
              distro
            );
            if (loaded) {
              this.analysis.cross_traces = loaded;
              this.analysis.cross_traces_rel_path = undefined;
              void webview.postMessage({
                type: "crossTraceData",
                crossTraces: loaded,
                instancePath: typeof msg.instancePath === "string" ? msg.instancePath : "",
              });
            }
          } else if (this.analysis?.cross_traces) {
            void webview.postMessage({
              type: "crossTraceData",
              crossTraces: this.analysis.cross_traces,
              instancePath: typeof msg.instancePath === "string" ? msg.instancePath : "",
            });
          }
          break;
        }
        case "pushScopeToVaporView": {
          const wavePath = this.findLatestWaveformPath();
          if (!wavePath) {
            vscode.window.showInformationMessage("Run a simulation first to push a scope group to VaporView.");
            return;
          }
          const scopeId = typeof msg.scopeId === "string" ? msg.scopeId : "";
          const sc = scopeId ? await this.resolveScope(scopeId) : undefined;
          const sigs = new Set<string>();
          if (sc) {
            for (const e of sc.edges || []) {
              if (e.instance_path) sigs.add(e.instance_path);
            }
            for (const n of sc.nodes || []) {
              for (const p of n.pins || []) {
                if (p.instance_path) sigs.add(p.instance_path);
              }
            }
          } else if (this.analysis?.relevant_nets) {
            for (const rn of this.analysis.relevant_nets) {
              if (rn.instance_path.includes(scopeId)) sigs.add(rn.instance_path);
            }
          }
          const count = await addNetsBatchToVaporView(wavePath, Array.from(sigs), scopeId || undefined);
          if (count > 0) {
            vscode.window.setStatusBarMessage(`Pushed ${count} signals from ${scopeId} to VaporView`, 3500);
          } else {
            vscode.window.showWarningMessage(`No matching waveform signals found for scope ${scopeId}.`);
          }
          break;
        }
        case "queryMemoryArray": {
          const arr = msg.array as MemoryArraySummary | undefined;
          const wavePath = this.findLatestWaveformPath();
          if (!arr || !wavePath || !fs.existsSync(wavePath)) {
            void webview.postMessage({
              type: "memoryArrayValues",
              instancePath: arr?.instance_path || "",
              values: {},
              hasWaveform: false,
            });
            break;
          }
          const limit = Math.min(32, Math.max(1, Number(arr.depth) || 32));
          const paths: string[] = [];
          const tmpl = arr.elem_template || `${arr.instance_path}[{i}]`;
          for (let i = 0; i < limit; i++) {
            paths.push(tmpl.replace("{i}", String(i)));
          }
          const uriStr = vscode.Uri.file(wavePath).toString();
          const tVal = typeof msg.time === "number" && Number.isFinite(msg.time) ? msg.time : 0;
          const values = await queryValuesAtTime(uriStr, tVal, paths);
          void webview.postMessage({
            type: "memoryArrayValues",
            instancePath: arr.instance_path,
            values,
            time: tVal,
            hasWaveform: true,
          });
          break;
        }
        case "toggleWatchlist": {
          if (typeof msg.instancePath === "string" && msg.instancePath) {
            const exists = this.pinnedWatchlist.includes(msg.instancePath);
            if (exists) {
              this.pinnedWatchlist = this.pinnedWatchlist.filter((p) => p !== msg.instancePath);
            } else {
              this.pinnedWatchlist = [...this.pinnedWatchlist, msg.instancePath];
            }
            await this.context.workspaceState.update(WATCHLIST_STATE_KEY, this.pinnedWatchlist);
            this.postMetaState();
          }
          break;
        }
        case "setNetRadix": {
          if (this.analysis?.relevant_nets && typeof msg.instancePath === "string") {
            const r = msg.radix;
            if (r === "hex" || r === "bin" || r === "dec" || r === "signed" || r === undefined) {
              const net = this.analysis.relevant_nets.find((n) => n.instance_path === msg.instancePath);
              if (net) {
                net.radix = r;
              }
            }
          }
          break;
        }
        case "elaborate":
          await this.runElaborate();
          break;
        case "runSimulation":
          await this.runSimulation(Boolean(msg.cleanBuild));
          break;
        case "stopSimulation":
          this.stopSimulation();
          break;
        case "togglePauseRun":
          this.togglePauseSimulation();
          break;
        case "runDoctor":
          await this.runHealthDoctor(true);
          break;
        case "openSchematicTab":
          this.openSchematicTab();
          break;
        case "openWorkbenchTab":
          this.openInEditorTab();
          break;
        case "selectPreset":
          if (typeof msg.presetId === "string") {
            await this.selectPreset(msg.presetId);
          }
          break;
        case "resetSetup":
          await this.resetSetup();
          break;
        case "togglePruneUninstantiated":
          this.config.pruneUninstantiated = Boolean(msg.enabled);
          this.syncCheckedModulesAndTop();
          this.saveConfig();
          this.recomputeValidation();
          this.postMetaState();
          break;
        case "setTopModule":
          if (typeof msg.topModule === "string") {
            const prevTop = this.config.topModule;
            this.config.topModuleAuto = Boolean(msg.auto);
            if (!this.config.topModuleAuto) {
              this.config.topModule = msg.topModule.trim();
            }
            this.syncCheckedModulesAndTop();
            this.saveCurrentPresetSnapshot();
            this.saveConfig();
            this.recomputeValidation();
            if (prevTop && prevTop !== this.config.topModule && this.analysis) {
              this.invalidateAnalysisForProjectSwitch(true);
              this.postAnalysisState();
            }
            this.postMetaState();
          }
          break;
        case "toggleAutoTop": {
          const prevTop = this.config.topModule;
          this.config.topModuleAuto =
            msg.auto !== undefined ? Boolean(msg.auto) : !(this.config.topModuleAuto !== false);
          this.syncCheckedModulesAndTop();
          this.saveCurrentPresetSnapshot();
          this.saveConfig();
          this.recomputeValidation();
          if (prevTop && prevTop !== this.config.topModule && this.analysis) {
            this.invalidateAnalysisForProjectSwitch(true);
            this.postAnalysisState();
          }
          this.postMetaState();
          break;
        }
        case "setSimMode":
          if (msg.simMode === "auto" || msg.simMode === "python" || msg.simMode === "sv_binary") {
            this.config.simMode = msg.simMode;
            this.syncCheckedModulesAndTop();
            this.saveCurrentPresetSnapshot();
            this.saveConfig();
            this.recomputeValidation();
            this.postMetaState();
          }
          break;
        case "setSvTbTop":
          if (typeof msg.svTbTopModule === "string") {
            this.config.svTbTopModule = msg.svTbTopModule.trim();
            if (this.config.svTbTopModule) {
              const mod = (this.scanResult.modules || []).find((m) => m.name === this.config.svTbTopModule);
              if (mod?.filePath) this.addCustomTbFile(mod.filePath);
              if (this.config.simMode === "auto") {
                this.config.simMode = "sv_binary";
              }
              this.config.timing = true;
            }
            this.syncCheckedModulesAndTop();
            this.saveCurrentPresetSnapshot();
            this.saveConfig();
            this.recomputeValidation();
            this.postMetaState();
          }
          break;
        case "toggleCoverageGutter":
          this.toggleCoverageGutter();
          break;
        case "pinBaseline":
          this.pinCurrentBaseline();
          break;
        case "clearBaseline":
          this.clearBaseline();
          break;
        case "runRegression":
          await this.runRegression();
          break;
        case "loadRegressionCell":
          if (typeof msg.cellId === "string") {
            await this.loadRegressionCell(msg.cellId);
          }
          break;
        case "setWaveTime": {
          const wavePath = this.findLatestWaveformPath();
          const tVal = Number(msg.rawTime !== undefined ? msg.rawTime : msg.timeNs);
          const units = typeof msg.units === "string" && msg.units ? msg.units : "ns";
          const seq = typeof msg.seq === "number" ? msg.seq : undefined;
          if (wavePath && Number.isFinite(tVal)) {
            this.lastProgrammaticCursor = { time: tVal, units, untilMs: Date.now() + 350 };
            await Promise.race([
              setVaporViewCursorTime(wavePath, tVal, units),
              new Promise((r) => setTimeout(r, 250)),
            ]);
            await this.handleVaporViewMarkerUpdate(
              vscode.Uri.file(wavePath).toString(),
              tVal,
              units,
              seq
            );
          } else if (seq !== undefined) {
            this.broadcast({ type: "liveValues", time: tVal, units, values: {}, seq });
          }
          break;
        }
        case "saveProfile": {
          const root = this.getActiveProjectRoot() || this.getWorkspaceRoot();
          if (!root) {
            vscode.window.showWarningMessage("Open a workspace folder before saving a .silleypoint.json profile.");
            return;
          }
          const savedPath = saveProfileFile(root, this.config);
          vscode.window.showInformationMessage(`Saved project profile: ${path.basename(savedPath)}`);
          break;
        }
        case "installToolchain":
          this.installToolchain();
          break;
        case "saveSchematicExport": {
          const fmt = msg.format === "png" ? "png" : "svg";
          const name = typeof msg.defaultName === "string" ? msg.defaultName : "schematic";
          const data = typeof msg.data === "string" ? msg.data : "";
          await this.saveSchematicExport(fmt, name, data);
          break;
        }
        case "quickFix": {
          switch (msg.quickFixId) {
            case "enableTiming":
              this.config.timing = true;
              this.saveConfig();
              this.recomputeValidation();
              this.postMetaState();
              break;
            case "generateTb":
              if (this.config.topModule) {
                await this.generateTestbench(this.config.topModule, "pyuvm");
              }
              break;
            case "generateSvTb":
              if (this.config.topModule) {
                await this.generateTestbench(this.config.topModule, "sv");
              }
              break;
            case "rescan":
              await this.refreshWorkspaceScanAsync();
              break;
            case "uploadFiles":
              await this.uploadFilesFromPc();
              break;
            case "uploadTb":
              await this.uploadTestbenchesFromPc();
              break;
            case "uploadDataFiles":
              await this.uploadDataFilesFromPc();
              break;
            case "addIncludeDir": {
              const picked = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: true,
                openLabel: "Select Include Directory",
              });
              if (picked && picked.length > 0) {
                this.config.includeDirs = Array.from(
                  new Set([...this.config.includeDirs, ...picked.map((u) => u.fsPath)])
                );
                this.saveConfig();
                this.recomputeValidation();
                this.postMetaState();
              }
              break;
            }
            case "autoSelectTop": {
              this.config.topModuleAuto = true;
              this.syncCheckedModulesAndTop();
              this.saveConfig();
              this.recomputeValidation();
              this.postMetaState();
              break;
            }
          }
          break;
        }
        case "openWaveform":
          if (typeof msg.path === "string" && msg.path.length > 0) {
            if (this.isAuthorizedFilePath(msg.path) && fs.existsSync(msg.path)) {
              const sessPath = path.join(path.dirname(msg.path), "dump.vaporview.json");
              const outcome = await openAndPopulateVaporView({
                waveformPath: msg.path,
                sessionFilePath: fs.existsSync(sessPath) ? sessPath : undefined,
                topModule: this.config.topModule,
                relevantNets: this.analysis?.relevant_nets || [],
                autoPopulate: this.config.autoPopulateNets,
                preserveCustomNets: this.config.preserveCustomNets,
                forcePopulate: true,
                pinnedWatchlist: this.pinnedWatchlist,
              });
              this.vaporviewSync = outcome;
              void this.attachVaporViewMarkerWatcher();
              this.postMetaState();
            }
          } else {
            await this.openLatestWaveform();
          }
          break;
        case "reapplyNets":
          await this.reapplyNetsToVaporView();
          break;
        case "jumpToTime": {
          const wavePath = this.findLatestWaveformPath();
          const tNs = Number(msg.timeNs);
          const sNs = msg.startNs !== undefined ? Number(msg.startNs) : undefined;
          if (!wavePath) {
            vscode.window.showInformationMessage("No waveform file available yet. Run simulation with FST/VCD enabled.");
            return;
          }
          if (Number.isFinite(tNs)) {
            const ok = await jumpVaporViewToTime(wavePath, tNs, sNs);
            if (!ok) {
              vscode.window.showWarningMessage(`Unable to jump VaporView cursor to ${tNs} ns.`);
            }
          }
          break;
        }
        case "setActiveScope":
          if (typeof msg.scopeId === "string") {
            this.currentSchematicScopeId = msg.scopeId;
          }
          break;
        case "addNetToVaporView": {
          const wavePath = this.findLatestWaveformPath();
          if (!wavePath) {
            vscode.window.showInformationMessage("Run a simulation first to view signals in VaporView.");
            return;
          }
          if (typeof msg.instancePath !== "string" || !msg.instancePath) return;
          const colorMap: Record<string, string> = {
            clock: "blue",
            reset: "orange",
            fsm: "purple",
            control: "custom3",
            bus: "green",
          };
          const ok = await addNetToVaporView(wavePath, msg.instancePath, colorMap[String(msg.kind)]);
          if (ok) {
            vscode.window.setStatusBarMessage(`Added ${msg.instancePath} to VaporView`, 3000);
          } else {
            vscode.window.showWarningMessage(`Could not resolve ${msg.instancePath} in VaporView.`);
          }
          break;
        }
        case "toggleNetSelection":
          if (this.analysis?.relevant_nets && typeof msg.instancePath === "string") {
            const net = this.analysis.relevant_nets.find((n) => n.instance_path === msg.instancePath);
            if (net && !net.pinned) {
              net.selected = Boolean(msg.selected);
              this.analysis.selected_count = this.analysis.relevant_nets.filter((n) => n.selected).length;
            }
          }
          break;
        case "reorderRtl":
          if (typeof msg.filePath === "string") {
            const idx = this.config.rtlFiles.indexOf(msg.filePath);
            if (idx >= 0) {
              const targetIdx = msg.direction === "up" ? idx - 1 : idx + 1;
              if (targetIdx >= 0 && targetIdx < this.config.rtlFiles.length) {
                const copy = [...this.config.rtlFiles];
                const [item] = copy.splice(idx, 1);
                copy.splice(targetIdx, 0, item);
                this.config.rtlFiles = copy;
                this.saveConfig();
                this.postMetaState();
              }
            }
          }
          break;
        case "toggleRtlFile":
          if (typeof msg.filePath === "string") {
            const prevTop = this.config.topModule;
            const prevRoot = this.getActiveProjectRoot();
            const set = new Set(this.config.rtlFiles);
            if (msg.checked) {
              if (fs.existsSync(msg.filePath)) set.add(msg.filePath);
            } else {
              set.delete(msg.filePath);
            }
            this.config.rtlFiles = orderSystemVerilogFiles(Array.from(set), this.config.defines || []);
            this.userClearedRtl = this.config.rtlFiles.length === 0;
            this.syncCheckedModulesAndTop();
            this.saveConfig();
            this.recomputeValidation();
            const nextRoot = this.getActiveProjectRoot();
            if (
              this.analysis &&
              ((prevTop && prevTop !== this.config.topModule) ||
                prevRoot !== nextRoot ||
                this.config.rtlFiles.length === 0)
            ) {
              this.invalidateAnalysisForProjectSwitch(true);
              this.postAnalysisState();
            }
            this.postMetaState();
          }
          break;
        case "removeRtl":
          if (typeof msg.filePath === "string" && msg.filePath) {
            const prevTop = this.config.topModule;
            const normRemove = this.normPathKey(msg.filePath);
            this.config.rtlFiles = this.config.rtlFiles.filter((f) => this.normPathKey(f) !== normRemove);
            this.setExternalFiles(
              this.getExternalFiles().filter((f) => this.normPathKey(f) !== normRemove)
            );
            this.addHiddenFile(msg.filePath);
            if (this.config.svTbTopModule) {
              const removedSvTb = (this.scanResult.modules || []).some(
                (m) => this.normPathKey(m.filePath) === normRemove && m.name === this.config.svTbTopModule
              );
              if (removedSvTb) {
                this.config.svTbTopModule = "";
              }
            }
            this.userClearedRtl = this.config.rtlFiles.length === 0;
            this.syncCheckedModulesAndTop();
            if (this.analysis && (prevTop !== this.config.topModule || this.config.rtlFiles.length === 0)) {
              this.invalidateAnalysisForProjectSwitch(true);
              this.postAnalysisState();
            }
            this.saveCurrentPresetSnapshot();
            this.saveConfig();
            this.refreshWorkspaceScan();
          }
          break;
        case "rescan":
          this.userClearedRtl = false;
          this.refreshWorkspaceScan();
          break;
        case "openSettings":
          await vscode.commands.executeCommand("workbench.action.openSettings", "silleypoint");
          break;
        case "openFile":
          if (typeof msg.filePath === "string" && this.isAuthorizedFilePath(msg.filePath) && fs.existsSync(msg.filePath)) {
            const doc = await vscode.workspace.openTextDocument(msg.filePath);
            await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
          }
          break;
        case "openLocation": {
          if (typeof msg.filePath !== "string") return;
          const vsCfg = vscode.workspace.getConfiguration("silleypoint");
          const distro = vsCfg.get<string>("wslDistro", "Ubuntu") || "Ubuntu";
          const hostPath = wslToHostPath(msg.filePath, distro);
          if (this.isAuthorizedFilePath(hostPath) && fs.existsSync(hostPath)) {
            const doc = await vscode.workspace.openTextDocument(hostPath);
            const line = Math.max(0, (Number(msg.line) || 1) - 1);
            const pos = new vscode.Position(line, 0);
            await vscode.window.showTextDocument(doc, {
              viewColumn: vscode.ViewColumn.One,
              selection: new vscode.Range(pos, pos),
            });
          }
          break;
        }
        case "uploadFiles":
          await this.uploadFilesFromPc();
          break;
        case "uploadDataFiles":
          await this.uploadDataFilesFromPc();
          break;
        case "removeDataFile":
          if (typeof msg.filePath === "string") {
            this.config.dataFiles = (this.config.dataFiles || []).filter((d) => d !== msg.filePath);
            this.saveConfig();
            this.recomputeValidation();
            this.postMetaState();
          }
          break;
        case "uploadFolder":
          await this.uploadFolderFromPc();
          break;
        case "addIncludeDir": {
          const picked = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: true,
            openLabel: "Select Include Directory",
          });
          if (picked && picked.length > 0) {
            this.config.includeDirs = Array.from(
              new Set([...this.config.includeDirs, ...picked.map((u) => u.fsPath)])
            );
            this.saveConfig();
            this.recomputeValidation();
            this.postMetaState();
          }
          break;
        }
        case "importFilelist": {
          const picked = await vscode.window.showOpenDialog({
            canSelectMany: false,
            filters: { Filelists: ["f", "vc", "txt"] },
            openLabel: "Import .f / .vc Filelist",
          });
          if (picked && picked.length > 0) {
            await this.importLocalFiles(
              [{ name: path.basename(picked[0].fsPath), srcPath: picked[0].fsPath }],
              false
            );
          }
          break;
        }
        case "uploadTestbenches":
          await this.uploadTestbenchesFromPc();
          break;
        case "removeTestbench":
          if (typeof msg.filePath === "string" && msg.filePath) {
            const normRemove = this.normPathKey(msg.filePath);
            this.setExternalFiles(
              this.getExternalFiles().filter((f) => this.normPathKey(f) !== normRemove)
            );
            this.addHiddenFile(msg.filePath);
            if (this.normPathKey(this.config.testFilePath) === normRemove) {
              this.config.testFilePath = "";
              this.config.testcase = "";
            }
            if (/\.sv$|\.v$/i.test(msg.filePath)) {
              this.config.rtlFiles = this.config.rtlFiles.filter(
                (f) => this.normPathKey(f) !== normRemove
              );
              if (this.config.svTbTopModule) {
                const matchMod = (this.scanResult.modules || []).some(
                  (m) => this.normPathKey(m.filePath) === normRemove && m.name === this.config.svTbTopModule
                );
                if (matchMod) this.config.svTbTopModule = "";
              }
            }
            this.saveCurrentPresetSnapshot();
            this.saveConfig();
            this.refreshWorkspaceScan();
          }
          break;
        case "browseTestbench": {
          const picked = await vscode.window.showOpenDialog({
            canSelectMany: false,
            filters: { "Testbenches (.py, .sv, .v)": ["py", "sv", "v"], "All Files": ["*"] },
            openLabel: "Select Testbench (.py / .sv)",
          });
          if (picked && picked.length > 0) {
            await this.importLocalFiles(
              [{ name: path.basename(picked[0].fsPath), srcPath: picked[0].fsPath }],
              false,
              "tb"
            );
          }
          break;
        }
        case "markAsSvTb": {
          if (typeof msg.moduleName === "string" && msg.moduleName.trim()) {
            const modName = msg.moduleName.trim();
            const mod = (this.scanResult.modules || []).find((m) => m.name === modName);
            if (mod?.filePath) {
              this.addCustomTbFile(mod.filePath);
            }
            this.config.simMode = "sv_binary";
            this.config.svTbTopModule = modName;
            this.config.timing = true;
            this.saveCurrentPresetSnapshot();
            this.saveConfig();
            await this.refreshWorkspaceScanAsync();
          }
          break;
        }
        case "generateTestbench":
          if (typeof msg.topModule === "string") {
            const fw =
              msg.framework === "sv"
                ? "sv"
                : msg.framework === "cocotb"
                ? "cocotb"
                : "pyuvm";
            await this.generateTestbench(msg.topModule, fw);
          }
          break;
        case "dropFiles": {
          const targetIntent =
            msg.target === "tb" || msg.target === "rtl" || msg.target === "data" ? msg.target : "auto";
          const normalized: Array<{ name: string; srcPath?: string; content?: string }> = [];
          const seenSrc = new Set<string>();
          if (Array.isArray(msg.uris)) {
            if (msg.uris.length > 512) {
              vscode.window.showWarningMessage(
                `Drop contained ${msg.uris.length} items; importing the first 512. Use a .f/.vc filelist for larger trees.`
              );
            }
            for (const rawUri of msg.uris.slice(0, 512)) {
              if (typeof rawUri !== "string" || !rawUri.trim()) continue;
              try {
                const parsed = vscode.Uri.parse(rawUri.trim());
                if (parsed.fsPath && fs.existsSync(parsed.fsPath)) {
                  const key = this.normPathKey(parsed.fsPath);
                  if (!seenSrc.has(key)) {
                    seenSrc.add(key);
                    normalized.push({ name: path.basename(parsed.fsPath), srcPath: parsed.fsPath });
                  }
                }
              } catch {
                // ignore unparseable URI
              }
            }
          }
          const files = Array.isArray(msg.files) ? msg.files : [];
          for (const f of files.slice(0, 512)) {
            if (f && typeof f.name === "string") {
              const sp = typeof f.path === "string" && f.path ? f.path : undefined;
              if (sp && seenSrc.has(this.normPathKey(sp))) continue;
              normalized.push({
                name: f.name,
                srcPath: sp,
                content: typeof f.content === "string" && f.content.length <= 5_000_000 ? f.content : "",
              });
            }
          }
          if (normalized.length > 0) {
            await this.importLocalFiles(normalized, false, targetIntent);
          }
          break;
        }
      }
    });
  }

  private saveConfig(): void {
    void this.context.workspaceState.update(CONFIG_STATE_KEY, this.config);
  }

  private buildMetaPayload(preferredTab?: string) {
    const slimModules = (this.scanResult.modules || []).map((m) => ({
      name: m.name,
      kind: m.kind,
      filePath: m.filePath,
      line: m.line,
      isTestbench: m.isTestbench,
      parameters: [],
      ports: [],
    }));
    const effTarget = resolveEffectiveSimTarget(
      this.config,
      this.getActiveCheckedModules(),
      this.rtlHierarchy.svTestbenchModules || []
    );
    return {
      type: "metaState",
      workspaceRoot: this.getWorkspaceRoot(),
      activeProjectRoot: this.getActiveProjectRoot(),
      running: this.runner.isRunning(),
      paused: this.runner.isPaused(),
      status: this.status,
      stage: this.stage,
      stageDetail: this.stageDetail,
      scan: {
        ...this.scanResult,
        modules: slimModules,
      },
      rtlHierarchy: this.rtlHierarchy,
      config: this.config,
      effectiveRunnerMode: effTarget.runnerMode,
      coverageGutterEnabled: this.coverageGutterEnabled,
      playbackIntervalMs: vscode.workspace
        .getConfiguration("silleypoint")
        .get<number>("playbackIntervalMs", 350),
      hasBaseline: Boolean(this.getBaselineAnalysisPath()),
      pinnedBaselineLabel: this.pinnedBaselineLabel,
      regressionSummary: this.regressionSummary,
      lastResult: this.lastResult
        ? { ...this.lastResult, analysis: undefined }
        : null,
      validationIssues: this.validationIssues,
      diagnostics: this.diagnostics,
      doctorReport: this.doctorReport,
      vaporviewSync: this.vaporviewSync,
      latestWaveformPath: this.findLatestWaveformPath() || "",
      history: this.history,
      pinnedWatchlist: this.pinnedWatchlist,
      analysisVersion: this.analysisVersion,
      maxRenderedSignals: vscode.workspace
        .getConfiguration("silleypoint")
        .get<number>("maxRenderedSignals", 500),
      preferredTab,
    };
  }

  private postMetaState(preferredTab?: string): void {
    this.broadcast(this.buildMetaPayload(preferredTab));
  }

  private postAnalysisState(): void {
    this.broadcast({
      type: "analysisUpdate",
      analysisVersion: this.analysisVersion,
      analysis: this.analysis,
    });
  }

  private postFullStateTo(webview: vscode.Webview): void {
    void webview.postMessage(this.buildMetaPayload());
    void webview.postMessage({
      type: "analysisUpdate",
      analysisVersion: this.analysisVersion,
      analysis: this.analysis,
    });
    if (this.logs.length > 0) {
      void webview.postMessage({ type: "clearLog" });
      void webview.postMessage({ type: "logBatch", lines: this.logs });
    }
  }

  private broadcast(payload: unknown): void {
    void this.sidebarView?.webview.postMessage(payload);
    void this.editorPanel?.webview.postMessage(payload);
    void this.schematicPanel?.webview.postMessage(payload);
  }

  private buildSchematicHtml(mode: "full" | "workbench" | "schematic-only"): string {
    const showTree = mode !== "full";
    return `
      <div class="schematic-controls">
        <div class="toolbar-inline" style="justify-content: space-between;">
          <div class="toolbar-inline" style="min-width: 0; flex: 1;">
            <button id="btnScopeBack" class="btn-ghost" disabled title="Navigate Back in Hierarchy">←</button>
            <button id="btnScopeFwd" class="btn-ghost" disabled title="Navigate Forward in Hierarchy">→</button>
            <div id="schemBreadcrumbs" class="breadcrumb-bar"></div>
          </div>
          <div class="toolbar-inline">
            <button id="btnQuickFind" class="btn-ghost" title="Quick-Find Module or Signal (Ctrl+K)">
              <i class="codicon codicon-search"></i><span>Find</span>
            </button>
            <button id="btnToggleTree" class="btn-ghost${showTree ? " active-toggle" : ""}" title="Toggle Hierarchy & Netlist Tree Drawer">
              <i class="codicon codicon-list-tree"></i><span>Tree</span>
            </button>
            <button id="btnSchemMode" class="btn-ghost" title="Toggle Detailed RTL Blocks vs Structural Architecture (Instances & Registers)">Detailed RTL</button>
            <button id="btnHierExpand" class="btn-ghost active-toggle" title="Cycle inline hierarchy expansion (Full Hier / Auto / +1 / +2 / Flat)">Full Hier</button>
            <button id="btnClkStubs" class="btn-ghost" title="Show clock & reset as compact domain badges instead of long crossing wires">Clk Stubs</button>
            <button id="btnBundles" class="btn-ghost active-toggle" title="Collapse interface, struct & protocol bus pins into expandable groups">Bundles</button>
            <button id="btnArrayFold" class="btn-ghost active-toggle" title="Collapse generated module arrays (e.g. gen_lane[0..3]) into stacked blocks">Array Fold</button>
            <button id="btnCoverage" class="btn-ghost" title="Overlay Verilator code/branch coverage % colors &amp; badges on schematic blocks">Coverage</button>
            <button id="btnNetlistDiff" class="btn-ghost" title="Highlight netlist structural changes vs previous run or pinned baseline">Diff</button>
            <button id="btnPinBaseline" class="btn-ghost" title="Pin current elaborated netlist as diff baseline (right-click or Clear to unpin)">Pin Base</button>
            <button id="btnClearBaseline" class="btn-ghost" style="display:none;" title="Clear pinned netlist baseline">Unpin</button>
            <button id="btnHeatmap" class="btn-ghost" title="Color wires & blocks by toggle activity heatmap">Heatmap</button>
            <button id="btnLiveVals" class="btn-ghost active-toggle" title="Overlay live signal values at VaporView cursor timestamp">Live Values</button>
            <button id="btnZoomIn" class="btn-ghost" title="Zoom In">+</button>
            <button id="btnZoomOut" class="btn-ghost" title="Zoom Out">-</button>
            <button id="btnZoomFit" class="btn-ghost" title="Fit to View">Fit</button>
            <button id="btnWaveGroup" class="btn-ghost" title="Push all signals of current scope into VaporView">+ Wave Group</button>
            <button id="btnLintMatrix" class="btn-ghost" style="display:none;" title="Open Block-Level Module &amp; Submodule Lint Summary">Lint</button>
            <button id="btnMemInspect" class="btn-ghost" style="display:none;" title="Inspect live @cursor register files &amp; memory arrays">Arrays</button>
            <button id="btnExportSchem" class="btn-ghost" title="Export Schematic as SVG or PNG">Export</button>
            ${mode === "full" ? `<button id="btnPopOutTab" class="btn-ghost" title="Open Schematic in Editor Tab">Pop Out</button>` : ""}
          </div>
        </div>
        <div class="grid-2">
          <select id="schemScopeSelect"></select>
          <input id="schemSearch" type="text" placeholder="Filter block or net in scope..." />
        </div>
        <div class="schem-subbar">
          <label class="checkbox-row" style="margin-top: 0; font-size: 11px;">
            <input id="chkHideClkRst" type="checkbox" />
            <span>Hide clock/reset wires</span>
          </label>
          <span id="liveCursorBadge" class="live-cursor-badge" style="display:none;"></span>
        </div>
        <div id="schemScrubberBar" class="schem-scrubber-bar" style="display:none;">
          <div class="scrubber-btns">
            <button id="btnScrubFirst" class="btn-ghost" title="Jump to start / first clock edge">|&lt;</button>
            <button id="btnScrubPrev" class="btn-ghost" title="Step back one clock edge">&lt;</button>
            <button id="btnScrubPlay" class="btn-secondary" title="Play / pause across clock edges">Play</button>
            <button id="btnScrubNext" class="btn-ghost" title="Step forward one clock edge">&gt;</button>
            <button id="btnScrubLast" class="btn-ghost" title="Jump to end of simulation">&gt;|</button>
          </div>
          <input id="schemTimeSlider" class="scrubber-slider" type="range" min="0" max="100" step="1" value="0" />
          <span id="schemTimeLabel" class="scrubber-time-label">0 ns</span>
        </div>
      </div>
      <div class="schematic-split ${showTree ? "tree-open" : ""}" id="schematicSplit">
        <aside id="schemTreeDrawer" class="schem-tree-drawer">
          <div class="schem-tree-header">Hierarchy &amp; Signals</div>
          <div id="schemTreeContent" class="schem-tree-content"></div>
        </aside>
        <div id="treeSplitter" class="split-handle-v" title="Drag to resize Hierarchy Tree"></div>
        <div id="schematicViewport" class="schematic-viewport"></div>
      </div>
      <div class="schematic-inspector">
        <span id="schemInspectorText" class="schematic-inspector-text">Click block/wire to inspect, right-click for Fan-In/Out Cone Trace, double-click module/pin to drill or jump to RTL.</span>
        <div class="toolbar-inline" style="flex-shrink: 0;">
          <button id="btnSchemExpand" class="btn-ghost" style="display: none;" title="Expand folded Gen Array or inspect packed Logic Cluster">Inspect</button>
          <button id="btnSchemFsm" class="btn-ghost" style="display: none;" title="Open Interactive FSM State Transition Diagram">FSM Graph</button>
          <button id="btnSchemFanIn" class="btn-ghost" style="display: none;" title="Isolate Fan-In Cone for selected block">Fan-In</button>
          <button id="btnSchemFanOut" class="btn-ghost" style="display: none;" title="Isolate Fan-Out Cone for selected block">Fan-Out</button>
          <button id="btnSchemOpenLoc" class="btn-ghost" style="display: none;" title="Jump to RTL Source Definition">RTL Line</button>
          <button id="btnSchemAction" class="btn-secondary" style="display: none;">+ VaporView</button>
        </div>
      </div>
      <div id="crossHierTraceBar" class="cross-hier-trace-bar" style="display:none;"></div>
      <div id="quickFindOverlay" class="qf-overlay" style="display:none;">
        <div class="qf-dialog">
          <input id="quickFindInput" type="text" placeholder="Jump to module, instance, net, or pin (Ctrl+K)..." />
          <div id="quickFindList" class="qf-list"></div>
        </div>
      </div>
      <div id="schemDetailModal" class="qf-overlay schem-detail-overlay" style="display:none;">
        <div class="schem-detail-dialog">
          <div class="schem-detail-header">
            <span id="schemDetailTitle" class="schem-detail-title">Details</span>
            <button id="btnCloseSchemDetail" class="btn-ghost" title="Close (Esc)">✕</button>
          </div>
          <div id="schemDetailBody" class="schem-detail-body"></div>
        </div>
      </div>`;
  }

  private getHtml(
    webview: vscode.Webview,
    mode: "full" | "workbench" | "schematic-only"
  ): string {
    const cssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "webview.css")
    );
    const codiconUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "codicons", "codicon.css")
    );
    const schemBundleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "schematic.bundle.js")
    );
    const elkWorkerUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "elk-worker.min.js")
    );
    const jsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "webview.js")
    );
    const nonce = crypto.randomBytes(16).toString("hex");
    const csp = `default-src 'none'; font-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src ${webview.cspSource}; worker-src blob: ${webview.cspSource}; img-src blob: data: ${webview.cspSource};`;
    const schematicControlsHtml = this.buildSchematicHtml(mode);

    if (mode === "schematic-only") {
      return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${codiconUri}" />
  <link rel="stylesheet" href="${cssUri}" />
  <title>SilleyPoint Block Schematic</title>
</head>
<body data-mode="schematic-only" data-elk-worker="${elkWorkerUri}" style="padding: 10px;">
  <div class="tab-panel schematic-panel active" style="display:flex; height:100%; padding:0;">
    ${schematicControlsHtml}
  </div>
  <script nonce="${nonce}" src="${schemBundleUri}"></script>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
    }

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${codiconUri}" />
  <link rel="stylesheet" href="${cssUri}" />
  <title>SilleyPoint Verification Studio</title>
</head>
<body data-mode="${mode}" data-elk-worker="${elkWorkerUri}">
  <header class="top-chrome">
    <div class="toolbar-row">
      <div class="icon-toolbar">
        <button id="btnRun" class="icon-btn primary cta-run" title="Run Simulation (Elaborate, Simulate, Schematic &amp; Waveforms)">
          <i class="codicon codicon-play"></i><span>Run</span>
        </button>
        <button id="btnElaborate" class="icon-btn" title="Elaborate &amp; Lint Design (Fast Pre-Sim AST Schematic)">
          <i class="codicon codicon-checklist"></i>
        </button>
        <button id="btnPauseRun" class="icon-btn" disabled title="Pause / Resume Active Run (SIGSTOP/SIGCONT)">
          <i class="codicon codicon-debug-pause"></i>
        </button>
        <button id="btnStop" class="icon-btn danger" disabled title="Stop Active Job">
          <i class="codicon codicon-debug-stop"></i>
        </button>
        <button id="btnCleanRun" class="icon-btn" title="Clean Rebuild">
          <i class="codicon codicon-refresh"></i>
        </button>
        <span class="tb-sep" aria-hidden="true"></span>
        <button id="btnQuickGenTb" class="icon-btn" title="Generate Starter Testbench">
          <i class="codicon codicon-sparkle"></i>
        </button>
        <button id="btnPopSchematic" class="icon-btn" disabled title="Pop-Out Schematic Tab">
          <i class="codicon codicon-circuit-board"></i>
        </button>
        <button id="btnOpenWave" class="icon-btn" disabled title="Open &amp; Sync VaporView">
          <i class="codicon codicon-pulse"></i>
        </button>
        ${mode === "full" ? `<button id="btnOpenWorkbench" class="icon-btn" title="Open Split Workbench Tab"><i class="codicon codicon-split-horizontal"></i></button>` : ""}
        <button id="btnOpenSettings" class="icon-btn" title="Extension Settings">
          <i class="codicon codicon-gear"></i>
        </button>
      </div>
      <div class="chrome-right">
        <button id="btnDoctor" class="doctor-chip" title="Toolchain Health — click to inspect or re-check">
          <span class="doc-dot"></span><span id="doctorChipLabel">Tools</span>
        </button>
        <span id="statusPill" class="status-pill">Idle</span>
      </div>
    </div>

    <div class="status-strip">
      <div class="status-left">
        <span id="statusMeta" class="status-meta">Ready</span>
        <span id="vaporviewBadge" class="vv-sync-badge" style="display:none;"></span>
      </div>
      <button id="btnReapplyChip" class="btn-ghost" style="display:none; padding: 1px 6px; font-size: 10px;" title="Re-sync grouped relevant nets into VaporView">Sync Nets</button>
    </div>

    <div id="progressTrack" class="progress-track" aria-hidden="true">
      <div id="progressFill" class="progress-fill"></div>
    </div>

    <div class="tab-bar">
      <button class="tab-btn active" data-tab="setup">Setup</button>
      <button class="tab-btn" data-tab="schematic">Schematic <span id="schemCountBadge" class="tab-badge">0</span></button>
      <button class="tab-btn" data-tab="nets">Nets <span id="netsCountBadge" class="tab-badge">0</span></button>
      <button class="tab-btn" data-tab="console">Console <span id="diagCountBadge" class="tab-badge" style="display:none;">0</span></button>
    </div>
  </header>

  <div class="tab-panels" id="tabPanelsRoot">
    ${mode === "workbench" ? `<div id="workbenchSplitter" class="workbench-splitter" title="Drag to resize left/right panels"></div>` : ""}
    <div class="tab-panel active" data-panel="setup">
      <div id="presetCard" class="preset-bar" style="display: none;">
        <select id="presetSelect" title="Switch Project Profile"></select>
        <button id="btnSaveProfile" class="btn-ghost" title="Save current files &amp; flags to .silleypoint.json">Save</button>
        <button id="btnResetSetup" class="btn-ghost" title="Reset file selections &amp; re-detect Top Module">Reset</button>
      </div>

      <div id="doctorBanner" class="doctor-banner" style="display: none;"></div>
      <div id="validationBanner" class="validation-banner" style="display: none;"></div>

      <section class="card studio-card" id="rtlCard">
        <div class="card-header">
          <div class="title-cluster">
            <span class="card-title">RTL Design</span>
            <span id="rtlCountPill" class="muted-pill">0 files</span>
          </div>
          <div class="toolbar-inline">
            <button id="btnUploadFiles" class="btn-secondary" title="Add .v / .sv / .svh / .f files">Upload</button>
            <button id="btnUploadFolder" class="btn-ghost" title="Import an entire RTL folder">+ Folder</button>
            <button id="btnImportF" class="btn-ghost" title="Import a .f / .vc filelist">+ .f</button>
            <button id="btnAddInc" class="btn-ghost" title="Add include directory (+incdir+)">+ Inc</button>
            <button id="btnRescan" class="btn-ghost" title="Rescan workspace">⟳</button>
          </div>
        </div>
        <div id="dropzone" class="dropzone dropzone-compact">Drop .sv / .v / .svh / .f from Explorer or Desktop, or click Upload</div>
        <div class="rtl-top-tree-box">
          <div class="top-row-header">
            <span class="sub-label">DUT Top &amp; Hierarchy</span>
            <button id="btnAutoTop" class="btn-ghost active-toggle" title="Auto-detect root Top Module from checked RTL">Auto</button>
          </div>
          <div class="field-row" style="margin-bottom:6px;">
            <select id="topModuleSelect"></select>
            <span id="topAutoBadge" class="top-auto-pill">Auto</span>
          </div>
          <div id="rtlHierarchyTree" class="rtl-hier-tree"></div>
        </div>
        <details id="rtlFilesAccordion" class="sub-accordion" open>
          <summary><span>Source &amp; Data Files</span><span id="dataCountBadge" class="muted-pill" style="display:none;"></span></summary>
          <div id="rtlFileList" class="file-list"></div>
          <div class="data-files-box">
            <div class="top-row-header" style="margin-bottom:4px;">
              <span class="sub-label">Memory / Stimulus Images (.hex / .mem)</span>
              <button id="btnUploadData" class="btn-ghost" title="Stage .hex, .mem, .bin, or .dat files">+ Data</button>
            </div>
            <div id="dataFileList" class="file-list"></div>
          </div>
          <label class="checkbox-row" style="margin-top:6px;" title="Automatically exclude files outside active hierarchy during Verilator compile">
            <input id="chkPruneUninstantiated" type="checkbox" checked />
            <span>Compile reachable hierarchy only</span>
          </label>
        </details>
      </section>

      <section class="card studio-card" id="tbCard">
        <div class="card-header">
          <span class="card-title">Verification &amp; Testbench</span>
          <div id="flowSegmented" class="segmented-control" role="tablist" aria-label="Verification Runner Mode">
            <button type="button" class="seg-btn active" data-sim-mode="auto" title="Auto-detect Python vs SystemVerilog TB">Auto</button>
            <button type="button" class="seg-btn" data-sim-mode="sv_binary" title="Pure SystemVerilog (verilator --binary --assert)">SV</button>
            <button type="button" class="seg-btn" data-sim-mode="python" title="Python (cocotb / pyuvm)">Python</button>
          </div>
          <select id="simModeSelect" style="display:none;">
            <option value="auto">Auto</option>
            <option value="python">Python (cocotb / pyuvm)</option>
            <option value="sv_binary">Pure SystemVerilog (verilator --binary)</option>
          </select>
        </div>
        <div class="tb-action-bar">
          <div id="tbDropzone" class="dropzone dropzone-compact" style="flex:1; margin:0;">Drop .py or .sv/.v testbench here, or click</div>
          <div class="toolbar-inline">
            <button id="btnUploadTb" class="btn-secondary" title="Upload .py or .sv/.v testbench">Upload TB</button>
            <button id="btnBrowseTb" class="btn-ghost" title="Link existing .py or .sv testbench on disk">Browse</button>
            <button id="btnOpenTb" class="btn-ghost" title="Open active testbench in editor">Open</button>
          </div>
        </div>
        <div id="svTbSection" class="flow-body" style="display:none;">
          <div class="field">
            <label for="svTbTopSelect">SV Testbench Top Module</label>
            <select id="svTbTopSelect"></select>
          </div>
          <div id="svTbFileList" class="file-list tb-file-list"></div>
          <div class="hint" id="svTbHint">Pure SystemVerilog (<code>verilator --binary --assert</code>). Waveforms capture automatically.</div>
        </div>
        <div id="pyTbSection" class="flow-body">
          <div id="tbFileList" class="file-list tb-file-list"></div>
          <div class="grid-2">
            <div class="field">
              <label for="testFileSelect">Active Testbench (.py)</label>
              <select id="testFileSelect"></select>
            </div>
            <div class="field">
              <label for="testcaseSelect">Testcase Filter</label>
              <select id="testcaseSelect"></select>
            </div>
          </div>
        </div>
        <div class="grid-2" style="margin-top:6px; align-items:end;">
          <div class="field" style="margin:0;">
            <label for="inputPlusargs">Runtime Plusargs</label>
            <input id="inputPlusargs" type="text" placeholder="+MAX_CYCLES=500" />
          </div>
          <div class="field" style="margin:0;">
            <label for="tbFrameworkSelect">Quick Starter TB</label>
            <div class="field-row">
              <select id="tbFrameworkSelect">
                <option value="pyuvm">pyuvm (UVM)</option>
                <option value="cocotb">cocotb</option>
                <option value="sv">SystemVerilog</option>
              </select>
              <button id="btnGenTb" class="btn-secondary">New</button>
            </div>
          </div>
        </div>
      </section>

      <details class="card studio-card accordion-card" id="waveSettingsCard">
        <summary class="accordion-summary">
          <span class="card-title">Build &amp; Waveform Options</span>
          <span id="buildSummaryPill" class="muted-pill">FST · Coverage OFF</span>
        </summary>
        <div class="accordion-body">
          <div class="grid-2">
            <div class="field">
              <label for="traceFormatSelect">Waveform</label>
              <select id="traceFormatSelect">
                <option value="fst">FST (VaporView)</option>
                <option value="vcd">VCD (VaporView)</option>
                <option value="none">Disabled</option>
              </select>
            </div>
            <div class="field">
              <label for="inputTimescale">Timescale</label>
              <input id="inputTimescale" type="text" value="1ns/1ps" />
            </div>
          </div>
          <label class="checkbox-row"><input id="chkAutoVapor" type="checkbox" checked /><span>Auto-open VaporView after simulation</span></label>
          <label class="checkbox-row"><input id="chkAutoPopulate" type="checkbox" checked /><span>Import structured DUT groups (clocks, ports, FSM, interfaces)</span></label>
          <label class="checkbox-row"><input id="chkPreserveNets" type="checkbox" checked /><span>Preserve manually pinned VaporView watchlist signals</span></label>
          <label class="checkbox-row"><input id="chkTraceStructs" type="checkbox" checked /><span>Trace structs &amp; enums (--trace-structs)</span></label>
          <div class="cov-toggle-row">
            <label class="checkbox-row" style="margin-top:0;"><input id="chkEnableCoverage" type="checkbox" /><span>Collect Verilator coverage (--coverage)</span></label>
            <button id="btnToggleCovGutter" class="btn-ghost" title="Toggle inline green/red coverage highlights in RTL editors">Gutters: ON</button>
          </div>
          <label class="checkbox-row"><input id="chkEnableAssertions" type="checkbox" checked /><span>Enable SVA assertions &amp; cover properties (--assert)</span></label>

          <details style="margin-top: 8px;">
            <summary>Advanced Verilator Flags &amp; Defines</summary>
            <div class="grid-2" style="margin-bottom: 7px;">
              <div class="field">
                <label for="inputMaxSignals">Max Auto Signals</label>
                <input id="inputMaxSignals" type="number" min="5" max="300" value="40" />
              </div>
              <div class="field">
                <label for="inputTimeoutSec">Timeout (sec, 0=off)</label>
                <input id="inputTimeoutSec" type="number" min="0" max="3600" value="120" />
              </div>
            </div>
            <div class="grid-2" style="margin-bottom: 7px;">
              <div class="field">
                <label for="inputTraceDepth">Trace Depth (0=full)</label>
                <input id="inputTraceDepth" type="number" min="0" max="64" value="0" />
              </div>
              <div class="field">
                <label for="inputTraceMaxArray">Max Array (0=full)</label>
                <input id="inputTraceMaxArray" type="number" min="0" max="4096" value="0" />
              </div>
            </div>
            <label class="checkbox-row"><input id="chkTiming" type="checkbox" /><span>Enable Verilator --timing</span></label>
            <label class="checkbox-row"><input id="chkNoFatal" type="checkbox" /><span>Treat lint warnings as non-fatal (-Wno-fatal)</span></label>
            <div class="grid-2" style="margin-top: 7px;">
              <div class="field">
                <label for="inputSeed">Random Seed</label>
                <input id="inputSeed" type="text" placeholder="Auto" />
              </div>
              <div class="field">
                <label for="inputThreads">Verilator Threads (0=1)</label>
                <input id="inputThreads" type="number" min="0" max="32" value="0" />
              </div>
            </div>
            <div class="field">
              <label for="inputIncludes">Include Dirs (+incdir+, comma-separated)</label>
              <input id="inputIncludes" type="text" placeholder="rtl/include, ..." />
            </div>
            <div class="field">
              <label for="inputLibDirs">Library Search Dirs (-y, comma-separated)</label>
              <input id="inputLibDirs" type="text" placeholder="rtl/lib, ..." />
            </div>
            <div class="field">
              <label for="inputDefines">Defines (-D, comma-separated)</label>
              <input id="inputDefines" type="text" placeholder="SIM=1, DEBUG" />
            </div>
            <div class="field">
              <label for="inputParams">Parameters (-G, comma-separated)</label>
              <input id="inputParams" type="text" placeholder="DATA_WIDTH=8, DEPTH=16" />
            </div>
            <div class="field">
              <label for="inputExtraArgs">Extra Verilator Args (space-separated)</label>
              <input id="inputExtraArgs" type="text" placeholder="-Wall" />
            </div>
          </details>
        </div>
      </details>

      <details class="card studio-card accordion-card" id="regressionSetupCard">
        <summary class="accordion-summary">
          <span class="card-title">Regression Sweep Matrix</span>
          <span class="muted-pill">Multi-Seed / Params</span>
        </summary>
        <div class="accordion-body">
          <div class="field" style="margin-top:7px;">
            <label for="inputRegTargets">Testcases / Files (comma-separated, blank = active TB)</label>
            <input id="inputRegTargets" type="text" placeholder="test_smoke, test_stress" />
          </div>
          <div class="field">
            <label for="inputRegParams">Parameter Matrix Sets (semicolon or newline separated)</label>
            <textarea id="inputRegParams" rows="2" placeholder="WIDTH=8, DEPTH=8&#10;WIDTH=16, DEPTH=16"></textarea>
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="inputRegSeeds">Seeds (comma-separated)</label>
              <input id="inputRegSeeds" type="text" placeholder="101, 202, 303" />
            </div>
            <div class="field">
              <label for="inputRegConcurrency">Parallel Jobs</label>
              <input id="inputRegConcurrency" type="number" min="1" max="4" value="2" />
            </div>
          </div>
          <div class="toolbar-inline" style="justify-content: space-between; margin-top:4px;">
            <label class="checkbox-row" style="margin-top:0; font-size:11px;" title="Run sweep without waveforms first, then re-run failed cells with FST/VCD tracing enabled">
              <input id="chkRegTraceFailOnly" type="checkbox" />
              <span>Trace failed cells only</span>
            </label>
            <button id="btnRunRegression" class="btn-secondary" title="Run cartesian regression sweep, cache shared parameter builds &amp; merge coverage">Run Regression Matrix</button>
          </div>
        </div>
      </details>
    </div>

    <div class="tab-panel schematic-panel" data-panel="schematic">
      ${schematicControlsHtml}
    </div>

    <div class="tab-panel" data-panel="nets">
      <div class="nets-filter-row">
        <input id="netSearchInput" type="text" placeholder="Search signal path or reason..." />
        <button id="btnApplyNets" class="btn-secondary">Sync to VaporView</button>
      </div>
      <div class="nets-cat-pills">
        <button class="cat-pill active" data-cat="all">All</button>
        <button class="cat-pill" data-cat="selected">Selected</button>
        <button class="cat-pill" data-cat="watch">Watch</button>
        <button class="cat-pill" data-cat="clk_rst">Clk/Rst</button>
        <button class="cat-pill" data-cat="io">Top I/O</button>
        <button class="cat-pill" data-cat="fsm_ctrl">FSM/Ctrl</button>
        <button class="cat-pill" data-cat="internal">Sub/Int</button>
        <button class="cat-pill" data-cat="dead">Zero-Toggle</button>
      </div>
      <div id="watchStrip" class="watch-strip" style="display:none;"></div>
      <div id="netsList"></div>
      <div id="netsPager" class="nets-pager" style="display:none;"></div>
    </div>

    <div class="tab-panel" data-panel="console">
      <div id="resultsCard" class="card" style="display: none;">
        <div class="card-header"><span class="card-title">Test Results &amp; Time-Jump</span></div>
        <div id="resultsContent" class="results-summary"></div>
      </div>
      <div id="diagnosticsCard" class="card" style="display: none;">
        <div class="card-header"><span class="card-title">Verilator Lint &amp; Compile Diagnostics</span></div>
        <div id="diagnosticsContent" class="diag-list"></div>
      </div>
      <div id="regressionCard" class="card" style="display: none;">
        <div class="card-header"><span class="card-title">Regression Sweep Matrix</span></div>
        <div id="regressionContent" class="regression-summary"></div>
      </div>
      <div id="diffCard" class="card" style="display: none;">
        <div class="card-header"><span class="card-title">Run-to-Run Signal &amp; Netlist Diff</span></div>
        <div id="diffContent" class="diff-summary"></div>
      </div>
      <div id="coverageCard" class="card" style="display: none;">
        <div class="card-header">
          <span class="card-title">Code &amp; Toggle Coverage</span>
          <button id="btnCardToggleCovGutter" class="btn-ghost" title="Toggle inline editor coverage gutters">Gutters: ON</button>
        </div>
        <div id="coverageContent" class="coverage-summary"></div>
      </div>
      <div class="card">
        <div class="card-header">
          <span class="card-title">Simulation Console</span>
          <div class="toolbar-inline">
            <label class="checkbox-row" style="margin-top: 0; font-size: 11px;">
              <input id="chkAutoScroll" type="checkbox" checked />
              <span>Scroll</span>
            </label>
            <button id="btnClearLog" class="btn-ghost">Clear</button>
          </div>
        </div>
        <div class="console-filter-bar">
          <div class="console-filter-pills">
            <button class="log-pill active" data-log-filter="all">All</button>
            <button class="log-pill" data-log-filter="err">Errors</button>
            <button class="log-pill" data-log-filter="warn">Warnings</button>
            <button class="log-pill" data-log-filter="vv">Tests/Wave</button>
          </div>
          <input id="logSearchInput" type="text" placeholder="Filter logs..." />
        </div>
        <div id="logBox" class="log-box"></div>
      </div>
      <div class="card">
        <div class="card-header"><span class="card-title">Recent Runs</span></div>
        <div id="historyList" class="history-list"></div>
      </div>
    </div>
  </div>

  <script nonce="${nonce}" src="${schemBundleUri}"></script>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
  }
}
