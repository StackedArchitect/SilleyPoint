export type TraceFormat = "fst" | "vcd" | "none";
export type SimRunnerMode = "auto" | "python" | "sv_binary";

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
  isTestbench?: boolean;
  hasDumpfile?: boolean;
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
  isTestbench?: boolean;
  children: RtlTreeNode[];
}

export interface RtlHierarchyAnalysis {
  detectedTopModule: string;
  activeTopModule: string;
  candidateRoots: string[];
  svTestbenchModules?: string[];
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
  dataFiles?: string[];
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
  quickFixId?:
    | "enableTiming"
    | "generateTb"
    | "generateSvTb"
    | "rescan"
    | "uploadFiles"
    | "uploadTb"
    | "uploadDataFiles"
    | "addIncludeDir"
    | "autoSelectTop";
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
  verilator_binary_ok?: boolean;
  coverage_ok?: boolean;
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
  dataFiles?: string[];
  defines: string[];
  parameters: string[];
  topModule: string;
  topModuleAuto?: boolean;
  pruneUninstantiated?: boolean;
  simMode?: SimRunnerMode;
  svTbTopModule?: string;
  enableCoverage?: boolean;
  enableAssertions?: boolean;
  verilatorThreads?: number;
  traceOnFailOnly?: boolean;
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
  regressionSpec?: RegressionSpec;
}

export interface RegressionSpec {
  testTargets: string[];
  parameterSets: string[];
  seeds: string[];
  concurrency?: number;
  traceOnFailOnly?: boolean;
}

export interface RegressionCellResult {
  id: string;
  idx: number;
  testTarget: string;
  parameterSet: string;
  seed: string;
  passed: boolean;
  exitCode: number;
  durationSec: number;
  outDirHost: string;
  waveformPath?: string;
  resultsXmlPath?: string;
  coverageDatPath?: string;
  analysisPath?: string;
  failureSummary?: string;
}

export interface RegressionSummary {
  id: string;
  startedAt: string;
  durationSec: number;
  totalCells: number;
  passedCells: number;
  failedCells: number;
  mergedCoverageDatPath?: string;
  mergedAnalysisPath?: string;
  mergedCoverage?: CoverageReport | null;
  cells: RegressionCellResult[];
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
  line_cov_pct?: number;
  toggle_cov_pct?: number;
  children: HierarchyNode[];
}

export interface FsmStateInfo {
  name: string;
  encoding: string;
  line?: number;
}

export interface FsmTransition {
  from_state: string;
  to_state: string;
  condition?: string;
  line: number;
  is_reset?: boolean;
}

export interface FsmStateVisitInfo {
  count: number;
  sample_times: number[];
}

export interface FsmGraph {
  state_var: string;
  instance_path: string;
  states: FsmStateInfo[];
  transitions: FsmTransition[];
  state_visits?: Record<string, FsmStateVisitInfo>;
}

export interface LintIssue {
  severity: "error" | "warning" | string;
  code: string;
  file_path: string;
  line: number;
  column: number;
  message: string;
  scope_id: string;
}

export interface ModuleLintCounts {
  errors: number;
  warnings: number;
  latches: number;
  undriven: number;
  multi_driver: number;
  cdc: number;
  dead_logic: number;
  total: number;
  self_errors: number;
  self_warnings: number;
  codes?: string[];
}

export interface LintSummary {
  total_errors: number;
  total_warnings: number;
  total_ast_hazards: number;
  issues: LintIssue[];
  per_scope: Record<string, ModuleLintCounts>;
}

export interface SchematicHazard {
  kind: "latch" | "multi_driver" | "undriven" | "lint" | "dead_logic" | "cdc";
  message: string;
  file_path?: string;
  line?: number;
}

export interface ClusterMemberInfo {
  label: string;
  kind: string;
  line: number;
  writes: string[];
  reads: string[];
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
  array_group?: string;
  array_count?: number;
  array_members?: Array<{ instance_name: string; scope_id: string; line: number }>;
  cluster_members?: ClusterMemberInfo[];
  fsm_graph?: FsmGraph;
  hazards?: SchematicHazard[];
  lint_counts?: ModuleLintCounts;
  cov_pct?: number;
  cov_hits?: number;
  cov_total?: number;
  expr_summary?: string;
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
  is_cdc?: boolean;
  src_clock?: string;
  dst_clock?: string;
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
  lint_counts?: ModuleLintCounts;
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
  lint_counts?: ModuleLintCounts;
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

export interface UserCoverPoint {
  name: string;
  file_path: string;
  line: number;
  hits: number;
  kind: "covergroup" | "cover_property" | string;
}

export interface TraceHop {
  scope_id: string;
  node_id: string;
  node_label: string;
  pin_name: string;
  net_name: string;
  file_path: string;
  line: number;
  is_cdc?: boolean;
}

export interface MemoryArraySummary {
  instance_path: string;
  scope_id: string;
  name: string;
  depth: number;
  width: number;
  active_elements: number;
  file_path?: string;
  line?: number;
  elem_template?: string;
}

export interface CrossHierTrace {
  instance_path: string;
  net_name: string;
  upstream: TraceHop[];
  downstream: TraceHop[];
}

export interface ScopeNetlistDiff {
  added_nodes: string[];
  removed_nodes: string[];
  modified_nodes: string[];
  added_nets: string[];
  removed_nets: string[];
}

export interface NetlistDiffSummary {
  prev_scope_count: number;
  curr_scope_count: number;
  added_scopes: string[];
  removed_scopes: string[];
  added_blocks_count: number;
  removed_blocks_count: number;
  modified_blocks_count: number;
  per_scope: Record<string, ScopeNetlistDiff>;
}

export interface FileCoverageInfo {
  file_path: string;
  line_hits: number[];
  line_misses: number[];
  user_hits?: number[];
  user_misses?: number[];
  line_pct: number;
  toggle_covered: number;
  toggle_total: number;
  toggle_pct: number;
  branch_covered: number;
  branch_total: number;
}

export interface ModuleCoverageInfo {
  module_name: string;
  line_covered: number;
  line_total: number;
  line_pct: number;
  toggle_covered: number;
  toggle_total: number;
  toggle_pct: number;
}

export interface CoverageReport {
  line_pct: number;
  line_covered: number;
  line_total: number;
  toggle_pct: number;
  toggle_covered: number;
  toggle_total: number;
  branch_pct: number;
  branch_covered: number;
  branch_total: number;
  user_pct?: number;
  user_covered?: number;
  user_total?: number;
  user_points?: UserCoverPoint[];
  files: FileCoverageInfo[];
  modules: ModuleCoverageInfo[];
}

export interface QuickSearchEntry {
  kind: "MOD" | "IF" | "BLK" | "NET" | "MEM";
  label: string;
  detail: string;
  scope_id: string;
  focus_query: string;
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
  quick_index?: QuickSearchEntry[];
  coverage?: CoverageReport | null;
  lint_summary?: LintSummary | null;
  run_diff?: RunDiffSummary | null;
  primary_clock?: string;
  clock_edges?: number[];
  cross_traces?: Record<string, CrossHierTrace>;
  cross_traces_rel_path?: string;
  memory_arrays?: MemoryArraySummary[];
  netlist_diff?: NetlistDiffSummary | null;
  pinned_baseline_label?: string;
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
  simRunner?: "python" | "sv_binary";
  passed: boolean;
  exitCode: number;
  durationSec: number;
  waveformPath?: string;
  vaporviewSessionPath?: string;
  resultsXmlPath?: string;
  coverageDatPath?: string;
  analysis?: DesignAnalysis | null;
  testResults: TestCaseResult[];
  diagnostics?: DiagnosticEntry[];
  cancelled?: boolean;
  timedOut?: boolean;
}
