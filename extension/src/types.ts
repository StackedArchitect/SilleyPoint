export type TraceFormat = "fst" | "vcd" | "none";

export type PipelineStage =
  | "idle"
  | "verilating"
  | "elaborating"
  | "compiling"
  | "simulating"
  | "analyzing"
  | "vaporview"
  | "done"
  | "error";

export interface PortInfo {
  name: string;
  direction: "input" | "output" | "inout";
  widthExpr: string;
  bitWidth: number;
  isInterface?: boolean;
  modport?: string;
}

export interface InstantiationRef {
  moduleName: string;
  instanceName: string;
  line: number;
}

export interface ModuleInfo {
  name: string;
  kind?: "module" | "interface" | "package";
  filePath: string;
  line: number;
  parameters: string[];
  ports: PortInfo[];
  instantiatedModules?: string[];
  instantiations?: InstantiationRef[];
  importedPackages?: string[];
  includes?: string[];
  hasTimingConstructs?: boolean;
}

export interface RtlTreeNode {
  id: string;
  instanceName: string;
  moduleName: string;
  kind: "module" | "interface" | "missing";
  filePath: string;
  line: number;
  missing?: boolean;
  recursive?: boolean;
  children: RtlTreeNode[];
}

export interface RtlHierarchyAnalysis {
  detectedTopModule: string;
  activeTopModule: string;
  candidateRoots: string[];
  roots: RtlTreeNode[];
  unresolvedModules: string[];
  reachableFiles?: string[];
  unusedFiles?: string[];
}

export interface TestCaseInfo {
  name: string;
  kind: "pyuvm" | "cocotb";
  line: number;
}

export interface TestFileInfo {
  filePath: string;
  moduleName: string;
  tests: TestCaseInfo[];
  hasSyntaxError?: boolean;
}

export interface ProjectPreset {
  id: string;
  name: string;
  rootDir: string;
  filelistPath?: string;
  topModule?: string;
  rtlCount: number;
  testCount: number;
}

export interface WorkspaceScanResult {
  workspaceRoot: string;
  rtlFiles: string[];
  headerFiles: string[];
  pythonFiles: string[];
  filelistFiles: string[];
  modules: ModuleInfo[];
  testFiles: TestFileInfo[];
  presets: ProjectPreset[];
  activePresetId?: string;
}

export interface ValidationIssue {
  id: string;
  severity: "error" | "warning";
  message: string;
  detail?: string;
  quickFixId?: "enableTiming" | "generateTb" | "rescan" | "uploadFiles" | "uploadTb" | "addIncludeDir" | "autoSelectTop";
  quickFixLabel?: string;
}

export interface DiagnosticEntry {
  severity: "error" | "warning";
  filePath: string;
  line: number;
  column: number;
  code: string;
  message: string;
}

export interface DoctorReport {
  checkedAt: string;
  verilator_ok: boolean;
  verilator_version: string;
  python_ok: boolean;
  python_version: string;
  cocotb_ok: boolean;
  cocotb_version: string;
  pyuvm_ok: boolean;
  pyuvm_version: string;
  libpython_ok: boolean;
  ccache_ok: boolean;
  analyzer_ok: boolean;
  cargo_ok?: boolean;
  vaporview_ok: boolean;
  vaporview_version: string;
  issues: string[];
}

export interface SimulationConfig {
  rtlFiles: string[];
  includeDirs: string[];
  libDirs: string[];
  libExts: string[];
  defines: string[];
  parameters: string[];
  topModule: string;
  topModuleAuto?: boolean;
  pruneUninstantiated?: boolean;
  testFilePath: string;
  pythonDirs?: string[];
  testcase: string;
  traceFormat: TraceFormat;
  traceStructs: boolean;
  traceDepth?: number;
  traceMaxArray?: number;
  timing: boolean;
  noFatal: boolean;
  timescale: string;
  seed: string;
  timeoutSec: number;
  maxSignals: number;
  extraVerilatorArgs: string[];
  plusargs: string[];
  autoOpenVaporView: boolean;
  autoPopulateNets: boolean;
  preserveCustomNets: boolean;
  cleanBuild?: boolean;
}

export interface TestCaseResult {
  name: string;
  classname: string;
  status: "pass" | "fail" | "skip";
  simTimeNs?: number;
  simStartNs?: number;
  wallTimeSec?: number;
  failureMessage?: string;
}

export interface HierarchyNode {
  instance_name: string;
  scope_id: string;
  module_name: string;
  orig_name: string;
  is_interface?: boolean;
  file_path: string;
  line: number;
  signal_count?: number;
  active_signals?: number;
  children: HierarchyNode[];
}

export interface SchematicPin {
  port_id: string;
  name: string;
  direction: "in" | "out" | "inout";
  width: number;
  kind: "clock" | "reset" | "control" | "bus" | "wire";
  instance_path: string;
  toggle_count: number;
  file_path?: string;
  line?: number;
  tie_off?: string;
  bundle_id?: string;
  bundle_label?: string;
}

export interface SchematicNode {
  id: string;
  label: string;
  subtitle: string;
  node_type:
    | "port_in"
    | "port_out"
    | "submodule"
    | "interface"
    | "always_ff"
    | "always_comb"
    | "always_mux"
    | "always_latch"
    | "cont_assign"
    | "logic_cluster"
    | "initial"
    | "fsm";
  target_scope_id: string | null;
  file_path: string;
  line: number;
  clock_domain?: string;
  reset_domain?: string;
  collapsed_count?: number;
  pins: SchematicPin[];
}

export interface SchematicEdge {
  id: string;
  net_name: string;
  instance_path: string;
  source_node: string;
  source_port: string;
  target_node: string;
  target_port: string;
  width: number;
  kind: "clock" | "reset" | "control" | "bus" | "wire";
  toggle_count: number;
}

export interface SchematicScope {
  scope_id: string;
  module_name: string;
  orig_name: string;
  is_interface?: boolean;
  file_path: string;
  line: number;
  max_toggle_count?: number;
  clock_domains?: string[];
  clustered_blocks?: number;
  nodes: SchematicNode[];
  edges: SchematicEdge[];
  structural_nodes?: SchematicNode[];
  structural_edges?: SchematicEdge[];
}

export interface ScopeManifestEntry {
  scope_id: string;
  module_name: string;
  orig_name: string;
  is_interface: boolean;
  file_path: string;
  line: number;
  node_count: number;
  edge_count: number;
  inlined: boolean;
  rel_path?: string;
  clock_domains?: string[];
}

export interface RelevantNet {
  instance_path: string;
  scope_path: string[];
  name: string;
  width: number;
  category: string;
  role_group?: string;
  direction: string;
  color: string;
  score: number;
  toggle_count: number;
  is_dead?: boolean;
  reason: string;
  selected: boolean;
  pinned: boolean;
  radix?: "hex" | "bin" | "dec" | "signed";
}

export interface RunDiffSummary {
  prev_total_signals: number;
  curr_total_signals: number;
  newly_active: string[];
  newly_dead: string[];
  added_nets: string[];
  removed_nets: string[];
  top_deltas: Array<{
    instance_path: string;
    prev_toggles: number;
    curr_toggles: number;
    delta: number;
  }>;
}

export interface DesignAnalysis {
  top_module: string;
  mode?: "simulation" | "elaborate" | "waveform";
  timescale: string;
  end_time: number;
  total_waveform_signals: number;
  selected_count: number;
  dead_count?: number;
  total_scopes?: number;
  analyze_ms: number;
  hierarchy: HierarchyNode | null;
  scope_manifest?: Record<string, ScopeManifestEntry>;
  schematics: Record<string, SchematicScope>;
  relevant_nets: RelevantNet[];
  run_diff?: RunDiffSummary | null;
  analysisDirHost?: string;
}

export interface RunHistoryEntry {
  id: string;
  timestamp: string;
  topModule: string;
  testModule: string;
  testcase: string;
  passed: boolean;
  total: number;
  failures: number;
  durationSec: number;
  waveformPath?: string;
  resultsXmlPath?: string;
}

export interface VaporViewSyncInfo {
  status: "idle" | "synced" | "partial" | "failed" | "skipped";
  message: string;
  addedCount: number;
  preservedCount: number;
}

export interface SimulationResult {
  mode?: "sim" | "elaborate";
  passed: boolean;
  exitCode: number;
  durationSec: number;
  waveformPath?: string;
  vaporviewSessionPath?: string;
  resultsXmlPath?: string;
  analysis?: DesignAnalysis | null;
  testResults: TestCaseResult[];
  diagnostics?: DiagnosticEntry[];
  cancelled?: boolean;
  timedOut?: boolean;
}
