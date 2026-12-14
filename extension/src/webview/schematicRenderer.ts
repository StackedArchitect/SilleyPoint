import ELK from "elkjs/lib/elk.bundled.js";
import ElkApi from "elkjs/lib/elk-api.js";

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

export interface ScopeNetlistDiff {
  added_nodes: string[];
  removed_nodes: string[];
  modified_nodes: string[];
  added_nets: string[];
  removed_nets: string[];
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

export type SchematicMode = "detailed" | "structural";

export interface SchematicSelection {
  kind: "node" | "edge" | "pin";
  scopeId: string;
  nodeId?: string;
  label: string;
  subtitle: string;
  instancePath?: string;
  signalKind?: string;
  targetScopeId?: string | null;
  filePath?: string;
  line?: number;
  toggleCount?: number;
  width?: number;
  liveValue?: string;
  covPct?: number;
  hazardsCount?: number;
  hasFsm?: boolean;
  hasCluster?: boolean;
  hasArrayMembers?: boolean;
  nodeRef?: SchematicNode;
}

export interface ConeFilter {
  mode: "fanin" | "fanout" | "both" | "path";
  anchorNodeId: string;
  anchorLabel: string;
  targetNodeId?: string;
  targetLabel?: string;
  maxHops: number; // 1, 2, or 99
}

export interface RenderOptions {
  mode: SchematicMode;
  hideClkRst: boolean;
  clkRstStubs?: boolean;
  collapseBundles?: boolean;
  collapseArrays?: boolean;
  coverageOverlay?: boolean;
  diffOverlay?: boolean;
  scopeDiff?: ScopeNetlistDiff | null;
  searchQuery: string;
  heatmap: boolean;
  showLiveValues: boolean;
  liveValues: Record<string, string>;
  preserveTransform?: boolean;
}

export interface ControllerCallbacks {
  onSelect: (sel: SchematicSelection | null) => void;
  onOpenScope: (scopeId: string) => void;
  onAddNet: (instancePath: string, kind: string) => void;
  onOpenLocation?: (filePath: string, line: number) => void;
  onConeChange?: (cone: ConeFilter | null) => void;
  onOpenFsm?: (node: SchematicNode) => void;
  onInspectCluster?: (node: SchematicNode) => void;
}

interface Point {
  x: number;
  y: number;
}

interface ElkSection {
  startPoint: Point;
  bendPoints?: Point[];
  endPoint: Point;
}

interface ElkPortLayout {
  id: string;
  x?: number;
  y?: number;
}

interface ElkNodeLayout {
  id: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  ports?: ElkPortLayout[];
}

interface ElkEdgeLayout {
  id: string;
  sections?: ElkSection[];
}

interface ElkGraphLayout {
  width?: number;
  height?: number;
  children?: ElkNodeLayout[];
  edges?: ElkEdgeLayout[];
}

interface NodeDomMeta {
  node: SchematicNode;
  el: SVGGElement;
  x: number;
  y: number;
  w: number;
  h: number;
  incidentEdgeIds: Set<string>;
}

interface EdgeDomMeta {
  edge: SchematicEdge;
  groupEl: SVGGElement;
  pathEl: SVGPathElement;
  hitEl: SVGPathElement;
  labelEl?: SVGGElement;
}

interface ThemePalette {
  isLight: boolean;
  bg: string;
  nodeBg: string;
  nodeStroke: string;
  nodeHeader: string;
  titleColor: string;
  subtitleColor: string;
  pinColor: string;
  wireLabelBg: string;
  wireLabelStroke: string;
  wireLabelFg: string;
  liveBg: string;
  liveStroke: string;
  liveFg: string;
  tieBg: string;
  tieFg: string;
  edgeColors: Record<string, string>;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const HEAT_COLORS = ["#5a6578", "#3b82f6", "#14b8a6", "#f59e0b", "#ef4444"];

const DARK_EDGE_COLORS: Record<string, string> = {
  clock: "#569cd6",
  reset: "#ce9178",
  fsm: "#c586c0",
  control: "#dcdcaa",
  bus: "#4ec9b0",
  wire: "#8a94a6",
};

const LIGHT_EDGE_COLORS: Record<string, string> = {
  clock: "#0369a1",
  reset: "#c2410c",
  fsm: "#7e22ce",
  control: "#a16207",
  bus: "#0f766e",
  wire: "#475569",
};

const NODE_BADGE_MAP: Record<SchematicNode["node_type"], { tag: string; accent: string; lightAccent: string }> = {
  port_in: { tag: "IN", accent: "#4ec9b0", lightAccent: "#0f766e" },
  port_out: { tag: "OUT", accent: "#c586c0", lightAccent: "#7e22ce" },
  submodule: { tag: "MOD", accent: "#569cd6", lightAccent: "#0369a1" },
  interface: { tag: "IF", accent: "#2dd4bf", lightAccent: "#0d9488" },
  always_ff: { tag: "FF", accent: "#569cd6", lightAccent: "#1d4ed8" },
  always_comb: { tag: "COMB", accent: "#d7ba7d", lightAccent: "#b45309" },
  always_mux: { tag: "MUX", accent: "#f59e0b", lightAccent: "#d97706" },
  always_latch: { tag: "LATCH", accent: "#f87171", lightAccent: "#dc2626" },
  cont_assign: { tag: "ASG", accent: "#9cdcfe", lightAccent: "#0284c7" },
  logic_cluster: { tag: "CLST", accent: "#a78bfa", lightAccent: "#6d28d9" },
  initial: { tag: "INIT", accent: "#94a3b8", lightAccent: "#475569" },
  fsm: { tag: "FSM", accent: "#c586c0", lightAccent: "#9333ea" },
};

function resolveThemePalette(): ThemePalette {
  const isLight =
    typeof document !== "undefined" &&
    document.body?.classList?.contains("vscode-light") &&
    !document.body?.classList?.contains("vscode-high-contrast-light")
      ? true
      : typeof document !== "undefined" &&
        (document.body?.classList?.contains("vscode-light") ||
          document.body?.classList?.contains("vscode-high-contrast-light"));

  if (isLight) {
    return {
      isLight: true,
      bg: "#f8fafc",
      nodeBg: "#ffffff",
      nodeStroke: "#cbd5e1",
      nodeHeader: "rgba(15, 23, 42, 0.045)",
      titleColor: "#0f172a",
      subtitleColor: "#475569",
      pinColor: "#334155",
      wireLabelBg: "rgba(255, 255, 255, 0.94)",
      wireLabelStroke: "rgba(100, 116, 139, 0.35)",
      wireLabelFg: "#1e293b",
      liveBg: "rgba(209, 250, 229, 0.95)",
      liveStroke: "rgba(5, 150, 105, 0.55)",
      liveFg: "#065f46",
      tieBg: "#e2e8f0",
      tieFg: "#334155",
      edgeColors: LIGHT_EDGE_COLORS,
    };
  }
  return {
    isLight: false,
    bg: "#11151c",
    nodeBg: "#1b2230",
    nodeStroke: "#3b475e",
    nodeHeader: "rgba(255, 255, 255, 0.04)",
    titleColor: "#e2e8f0",
    subtitleColor: "#94a3b8",
    pinColor: "#cbd5e1",
    wireLabelBg: "rgba(15, 20, 29, 0.90)",
    wireLabelStroke: "rgba(148, 163, 184, 0.25)",
    wireLabelFg: "#cbd5e1",
    liveBg: "rgba(13, 45, 42, 0.92)",
    liveStroke: "rgba(78, 201, 176, 0.65)",
    liveFg: "#6ee7b7",
    tieBg: "rgba(51, 65, 85, 0.85)",
    tieFg: "#93c5fd",
    edgeColors: DARK_EDGE_COLORS,
  };
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
  }
  return el;
}

function truncateText(text: string, maxChars: number): string {
  if (!text) return "";
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

function computeHeatTier(toggles: number, maxToggles: number): number {
  if (!toggles || toggles <= 0 || maxToggles <= 0) return 0;
  const ratio = Math.log1p(toggles) / Math.log1p(Math.max(1, maxToggles));
  if (ratio >= 0.72) return 4;
  if (ratio >= 0.45) return 3;
  if (ratio >= 0.2) return 2;
  return 1;
}

function buildRoundedOrthogonalPath(pts: Point[]): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
  if (pts.length === 2) return `M ${pts[0].x} ${pts[0].y} L ${pts[1].x} ${pts[1].y}`;

  const rMax = 5;
  const parts: string[] = [`M ${pts[0].x} ${pts[0].y}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];

    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);

    if (len1 < 2 || len2 < 2) {
      parts.push(`L ${curr.x} ${curr.y}`);
      continue;
    }

    const r = Math.min(rMax, len1 * 0.35, len2 * 0.35);
    const sx = curr.x - (dx1 / len1) * r;
    const sy = curr.y - (dy1 / len1) * r;
    const ex = curr.x + (dx2 / len2) * r;
    const ey = curr.y + (dy2 / len2) * r;

    parts.push(`L ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`);
  }
  const last = pts[pts.length - 1];
  parts.push(`L ${last.x} ${last.y}`);
  return parts.join(" ");
}

function pickLabelAnchor(pts: Point[]): { x: number; y: number; segLen: number } | null {
  if (pts.length < 2) return null;
  let bestLen = -1;
  let bestMid: Point = pts[0];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const bonus = Math.abs(b.y - a.y) < 1 ? 12 : 0;
    if (len + bonus > bestLen) {
      bestLen = len + bonus;
      bestMid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
    }
  }
  return { x: bestMid.x, y: bestMid.y, segLen: bestLen };
}

export function computeConeSubgraph(
  nodes: SchematicNode[],
  edges: SchematicEdge[],
  cone: ConeFilter
): { nodes: SchematicNode[]; edges: SchematicEdge[] } {
  const nodeIds = new Set(nodes.map((n) => n.id));
  if (!nodeIds.has(cone.anchorNodeId)) {
    return { nodes, edges };
  }

  // Skip pure clock/reset broadcast trees when tracing datapath/control logic cones
  const traceEdges = edges.filter((e) => e.kind !== "clock" && e.kind !== "reset");
  const outAdj = new Map<string, SchematicEdge[]>();
  const inAdj = new Map<string, SchematicEdge[]>();
  for (const e of traceEdges) {
    const o = outAdj.get(e.source_node) || [];
    o.push(e);
    outAdj.set(e.source_node, o);

    const iArr = inAdj.get(e.target_node) || [];
    iArr.push(e);
    inAdj.set(e.target_node, iArr);
  }

  const keepNodes = new Set<string>([cone.anchorNodeId]);

  if (cone.mode === "path" && cone.targetNodeId && nodeIds.has(cone.targetNodeId)) {
    // Directed shortest path BFS from anchorNodeId -> targetNodeId; fall back to undirected
    const findShortest = (directed: boolean): string[] | null => {
      const q: string[] = [cone.anchorNodeId];
      const parent = new Map<string, string | null>([[cone.anchorNodeId, null]]);
      while (q.length > 0) {
        const cur = q.shift()!;
        if (cur === cone.targetNodeId) {
          const path: string[] = [];
          let p: string | null = cur;
          while (p) {
            path.push(p);
            p = parent.get(p) ?? null;
          }
          return path;
        }
        const nexts = new Set<string>();
        for (const e of outAdj.get(cur) || []) nexts.add(e.target_node);
        if (!directed) {
          for (const e of inAdj.get(cur) || []) nexts.add(e.source_node);
        }
        for (const nxt of nexts) {
          if (!parent.has(nxt)) {
            parent.set(nxt, cur);
            q.push(nxt);
          }
        }
      }
      return null;
    };

    const p = findShortest(true) || findShortest(false);
    if (p) {
      for (const nid of p) keepNodes.add(nid);
    } else {
      keepNodes.add(cone.targetNodeId);
    }
  } else {
    const bfs = (dir: "in" | "out") => {
      const q: Array<{ id: string; depth: number }> = [{ id: cone.anchorNodeId, depth: 0 }];
      const seen = new Set<string>([cone.anchorNodeId]);
      while (q.length > 0) {
        const { id, depth } = q.shift()!;
        if (depth >= cone.maxHops) continue;
        const list = dir === "in" ? inAdj.get(id) || [] : outAdj.get(id) || [];
        for (const e of list) {
          const nxt = dir === "in" ? e.source_node : e.target_node;
          keepNodes.add(nxt);
          if (!seen.has(nxt)) {
            seen.add(nxt);
            q.push({ id: nxt, depth: depth + 1 });
          }
        }
      }
    };

    if (cone.mode === "fanin" || cone.mode === "both") bfs("in");
    if (cone.mode === "fanout" || cone.mode === "both") bfs("out");
  }

  const keptEdges = edges.filter(
    (e) => keepNodes.has(e.source_node) && keepNodes.has(e.target_node)
  );
  const keptNodes = nodes.filter((n) => keepNodes.has(n.id));
  return { nodes: keptNodes, edges: keptEdges };
}

export class SchematicController {
  private container: HTMLElement;
  private callbacks: ControllerCallbacks;

  private elkFallback: InstanceType<typeof ELK> | null = null;
  private elkWorker: InstanceType<typeof ElkApi> | null = null;
  private workerBlobUrl: string | null = null;

  private svg: SVGSVGElement | null = null;
  private viewportG: SVGGElement | null = null;
  private edgesLayer: SVGGElement | null = null;
  private nodesLayer: SVGGElement | null = null;
  private labelsLayer: SVGGElement | null = null;

  private minimapContainer: HTMLElement | null = null;
  private minimapVpRect: SVGRectElement | null = null;
  private contextMenuEl: HTMLElement | null = null;
  private coneBannerEl: HTMLElement | null = null;
  private lodIndicatorEl: HTMLElement | null = null;
  private currentEdgeCount = 0;

  private currentScope: SchematicScope | null = null;
  private currentOptions: RenderOptions = {
    mode: "detailed",
    hideClkRst: false,
    clkRstStubs: false,
    collapseBundles: true,
    collapseArrays: true,
    coverageOverlay: false,
    searchQuery: "",
    heatmap: false,
    showLiveValues: true,
    liveValues: {},
  };

  private activeCone: ConeFilter | null = null;
  private pendingPathSource: { nodeId: string; label: string } | null = null;
  private expandedBundles = new Set<string>();
  private expandedArrays = new Set<string>();
  private collapsedPortMembers = new Map<string, string[]>();
  private foldedArrayMembers = new Map<string, Array<{ instance_name: string; scope_id: string; line: number }>>();
  private mmDragging = false;
  private mmPanHandler: ((ev: MouseEvent) => void) | null = null;
  private winMouseMoveHandler: ((ev: MouseEvent) => void) | null = null;
  private winMouseUpHandler: (() => void) | null = null;

  private graphWidth = 600;
  private graphHeight = 400;
  private tx = 20;
  private ty = 20;
  private scale = 1;
  private pendingFit = false;
  private renderSeq = 0;

  private isPanning = false;
  private panStartX = 0;
  private panStartY = 0;
  private panOrigX = 0;
  private panOrigY = 0;

  private nodeDomMap = new Map<string, NodeDomMeta>();
  private edgeDomMap = new Map<string, EdgeDomMeta>();
  private edgesByNetKey = new Map<string, string[]>();
  private selectedKey: { kind: "node" | "edge" | "pin"; id: string } | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private themeObserver: MutationObserver | null = null;

  constructor(container: HTMLElement, callbacks: ControllerCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.bindViewportEvents();
    this.bindThemeObserver();
  }

  public dispose(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    if (this.winMouseMoveHandler && typeof window !== "undefined") {
      window.removeEventListener("mousemove", this.winMouseMoveHandler);
      this.winMouseMoveHandler = null;
    }
    if (this.winMouseUpHandler && typeof window !== "undefined") {
      window.removeEventListener("mouseup", this.winMouseUpHandler);
      this.winMouseUpHandler = null;
    }
    this.mmPanHandler = null;
    this.hideContextMenu();
    if (this.elkWorker) {
      try {
        this.elkWorker.terminateWorker();
      } catch {
        // Ignore terminate errors
      }
      this.elkWorker = null;
    }
    if (this.workerBlobUrl) {
      URL.revokeObjectURL(this.workerBlobUrl);
      this.workerBlobUrl = null;
    }
  }

  private async ensureElk(): Promise<{ layout: (g: Record<string, unknown>) => Promise<ElkGraphLayout> }> {
    if (this.elkWorker) {
      return this.elkWorker as unknown as { layout: (g: Record<string, unknown>) => Promise<ElkGraphLayout> };
    }
    const workerSrcUri =
      typeof document !== "undefined" ? document.body?.dataset?.elkWorker : "";
    if (
      workerSrcUri &&
      typeof Worker !== "undefined" &&
      typeof fetch === "function"
    ) {
      try {
        const resp = await fetch(workerSrcUri);
        if (resp.ok) {
          const scriptText = await resp.text();
          const blob = new Blob([scriptText], { type: "application/javascript" });
          this.workerBlobUrl = URL.createObjectURL(blob);
          this.elkWorker = new ElkApi({ workerUrl: this.workerBlobUrl });
          return this.elkWorker as unknown as { layout: (g: Record<string, unknown>) => Promise<ElkGraphLayout> };
        }
      } catch {
        // Fall back to synchronous bundled ELK if fetch/worker is blocked
      }
    }
    if (!this.elkFallback) {
      this.elkFallback = new ELK();
    }
    return this.elkFallback as unknown as { layout: (g: Record<string, unknown>) => Promise<ElkGraphLayout> };
  }

  private bindThemeObserver(): void {
    if (typeof MutationObserver === "undefined" || typeof document === "undefined" || !document.body) {
      return;
    }
    let lastLight = resolveThemePalette().isLight;
    this.themeObserver = new MutationObserver(() => {
      const nextLight = resolveThemePalette().isLight;
      if (nextLight !== lastLight) {
        lastLight = nextLight;
        if (this.currentScope) {
          void this.renderScope(this.currentScope, {
            ...this.currentOptions,
            preserveTransform: true,
          });
        }
      }
    });
    this.themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }

  public clear(message = "Run Elaborate & Lint or Run Simulation to view the RTL schematic."): void {
    this.currentScope = null;
    this.activeCone = null;
    this.pendingPathSource = null;
    this.nodeDomMap.clear();
    this.edgeDomMap.clear();
    this.edgesByNetKey.clear();
    this.selectedKey = null;
    this.svg = null;
    this.viewportG = null;
    this.minimapContainer = null;
    this.minimapVpRect = null;
    this.lodIndicatorEl = null;
    this.currentEdgeCount = 0;
    this.hideContextMenu();
    this.container.innerHTML = `<div class="schematic-empty">${this.escapeHtml(message)}</div>`;
    this.callbacks.onConeChange?.(null);
  }

  public zoomIn(): void {
    this.zoomAtCenter(1.22);
  }

  public zoomOut(): void {
    this.zoomAtCenter(1 / 1.22);
  }

  public fitView(): void {
    if (!this.viewportG) return;
    const cw = this.container.clientWidth;
    const ch = this.container.clientHeight;
    if (cw < 20 || ch < 20) {
      this.pendingFit = true;
      return;
    }
    this.pendingFit = false;
    const pad = 28;
    const sx = (cw - pad * 2) / Math.max(120, this.graphWidth);
    const sy = (ch - pad * 2) / Math.max(120, this.graphHeight);
    this.scale = Math.max(0.14, Math.min(1.4, Math.min(sx, sy)));
    this.tx = (cw - this.graphWidth * this.scale) * 0.5;
    this.ty = Math.max(14, (ch - this.graphHeight * this.scale) * 0.5);
    this.applyTransform();
  }

  public clearConeFilter(): void {
    if (!this.activeCone && !this.pendingPathSource) return;
    this.activeCone = null;
    this.pendingPathSource = null;
    this.callbacks.onConeChange?.(null);
    if (this.currentScope) {
      void this.renderScope(this.currentScope, { ...this.currentOptions, preserveTransform: false });
    }
  }

  public isolateCone(
    nodeId: string,
    label: string,
    mode: ConeFilter["mode"],
    maxHops = 2
  ): void {
    this.pendingPathSource = null;
    this.activeCone = {
      mode,
      anchorNodeId: nodeId,
      anchorLabel: label,
      maxHops,
    };
    this.callbacks.onConeChange?.(this.activeCone);
    if (this.currentScope) {
      void this.renderScope(this.currentScope, { ...this.currentOptions, preserveTransform: false });
    }
  }

  public focusElement(query: string): boolean {
    if (!this.svg || !this.currentScope) return false;
    const q = query.trim().toLowerCase();
    if (!q) return false;

    for (const meta of this.nodeDomMap.values()) {
      if (
        meta.node.id.toLowerCase() === q ||
        meta.node.label.toLowerCase().includes(q) ||
        meta.node.subtitle.toLowerCase().includes(q)
      ) {
        this.selectNode(meta.node);
        this.centerOnRect(meta.x, meta.y, meta.w, meta.h);
        return true;
      }
    }
    for (const em of this.edgeDomMap.values()) {
      if (
        em.edge.net_name.toLowerCase().includes(q) ||
        em.edge.instance_path.toLowerCase().includes(q)
      ) {
        this.selectEdge(em.edge);
        const src = this.nodeDomMap.get(em.edge.source_node);
        const dst = this.nodeDomMap.get(em.edge.target_node);
        if (src && dst) {
          this.centerOnRect(
            Math.min(src.x, dst.x),
            Math.min(src.y, dst.y),
            Math.abs(dst.x - src.x) + dst.w,
            Math.abs(dst.y - src.y) + dst.h
          );
        }
        return true;
      }
    }
    return false;
  }

  private centerOnRect(x: number, y: number, w: number, h: number): void {
    const cw = this.container.clientWidth || 400;
    const ch = this.container.clientHeight || 300;
    const targetScale = Math.max(this.scale, 0.85);
    this.scale = Math.min(2.0, targetScale);
    this.tx = cw * 0.5 - (x + w * 0.5) * this.scale;
    this.ty = ch * 0.5 - (y + h * 0.5) * this.scale;
    this.applyTransform();
  }

  public setLiveValues(liveValues: Record<string, string>, show: boolean): void {
    this.currentOptions = { ...this.currentOptions, liveValues, showLiveValues: show };
    if (!this.svg) return;

    const pinTags = this.svg.querySelectorAll<SVGGElement>("[data-live-pin]");
    pinTags.forEach((tag) => {
      const sigPath = tag.getAttribute("data-live-pin") || "";
      const val = show ? liveValues[sigPath] : undefined;
      const textNode = tag.querySelector<SVGTextElement>("text");
      const rectNode = tag.querySelector<SVGRectElement>("rect");
      if (val && textNode && rectNode) {
        const shortVal = truncateText(val, 10);
        textNode.textContent = shortVal;
        const w = Math.max(20, shortVal.length * 6.1 + 8);
        rectNode.setAttribute("width", String(w));
        const alignRight = tag.getAttribute("data-align") === "right";
        if (alignRight) {
          rectNode.setAttribute("x", String(-w));
          textNode.setAttribute("x", String(-4));
        } else {
          rectNode.setAttribute("x", "0");
          textNode.setAttribute("x", "4");
        }
        tag.style.display = "";
      } else {
        tag.style.display = "none";
      }
    });

    const wireVals = this.svg.querySelectorAll<SVGTSpanElement>("[data-live-wire]");
    wireVals.forEach((span) => {
      const sigPath = span.getAttribute("data-live-wire") || "";
      const val = show ? liveValues[sigPath] : undefined;
      span.textContent = val ? ` = ${truncateText(val, 10)}` : "";
    });
  }

  public async renderScope(scope: SchematicScope, options: RenderOptions): Promise<void> {
    const seq = ++this.renderSeq;
    const isSameScope = this.currentScope?.scope_id === scope.scope_id;
    if (!isSameScope) {
      this.activeCone = null;
      this.pendingPathSource = null;
      this.callbacks.onConeChange?.(null);
    }

    const prevTransform =
      isSameScope && options.preserveTransform
        ? { tx: this.tx, ty: this.ty, scale: this.scale }
        : null;

    this.currentScope = scope;
    this.currentOptions = options;
    this.selectedKey = null;
    this.hideContextMenu();

    const baseNodes =
      options.mode === "structural" &&
      Array.isArray(scope.structural_nodes) &&
      scope.structural_nodes.length > 0
        ? scope.structural_nodes
        : scope.nodes || [];
    const baseEdges =
      options.mode === "structural" &&
      Array.isArray(scope.structural_edges) &&
      scope.structural_nodes &&
      scope.structural_nodes.length > 0
        ? scope.structural_edges
        : scope.edges || [];

    let working = this.filterScope(baseNodes, baseEdges, options);
    if (this.activeCone) {
      working = computeConeSubgraph(working.nodes, working.edges, this.activeCone);
    }
    const arrayed = this.applyArrayFolding(working.nodes, working.edges, options);
    const bundled = this.applyBundleFolding(arrayed.nodes, arrayed.edges, options);

    if (bundled.nodes.length === 0) {
      this.clear("No schematic nodes match the active filter in this module.");
      return;
    }

    const elkGraph = this.buildElkGraph(scope.scope_id, bundled.nodes, bundled.edges);
    let layout: ElkGraphLayout;
    try {
      const elkRunner = await this.ensureElk();
      layout = await elkRunner.layout(elkGraph);
    } catch (err) {
      if (seq !== this.renderSeq) return;
      this.clear(`Schematic layout error: ${String(err)}`);
      return;
    }
    if (seq !== this.renderSeq) return;

    this.mountSvg(scope, bundled.nodes, bundled.edges, layout, options);

    if (prevTransform && this.container.clientWidth >= 20 && this.container.clientHeight >= 20) {
      this.tx = prevTransform.tx;
      this.ty = prevTransform.ty;
      this.scale = prevTransform.scale;
      this.applyTransform();
    } else {
      this.fitView();
    }
  }

  private applyArrayFolding(
    rawNodes: SchematicNode[],
    rawEdges: SchematicEdge[],
    options: RenderOptions
  ): { nodes: SchematicNode[]; edges: SchematicEdge[] } {
    this.foldedArrayMembers.clear();
    if (options.collapseArrays === false) {
      return { nodes: rawNodes, edges: rawEdges };
    }

    const buckets = new Map<string, SchematicNode[]>();
    for (const n of rawNodes) {
      if (n.array_group && !this.expandedArrays.has(n.array_group)) {
        const arr = buckets.get(n.array_group) || [];
        arr.push(n);
        buckets.set(n.array_group, arr);
      }
    }

    const activeFoldGroups = new Set<string>();
    for (const [gk, arr] of buckets.entries()) {
      if (arr.length >= 3) {
        activeFoldGroups.add(gk);
      }
    }
    if (activeFoldGroups.size === 0) {
      return { nodes: rawNodes, edges: rawEdges };
    }

    const nodeRemap = new Map<string, string>();
    const portRemap = new Map<string, string>();
    const emittedGroups = new Set<string>();
    const nodes: SchematicNode[] = [];

    for (const n of rawNodes) {
      if (!n.array_group || !activeFoldGroups.has(n.array_group)) {
        nodes.push(n);
        continue;
      }
      const groupNodes = buckets.get(n.array_group)!;
      const rep = groupNodes[0];
      nodeRemap.set(n.id, rep.id);
      if (n.id !== rep.id) {
        for (const p of n.pins) {
          portRemap.set(`${n.id}|${p.port_id}`, p.port_id);
        }
        continue;
      }
      if (!emittedGroups.add(n.array_group)) continue;

      const allMembers =
        rep.array_members ||
        groupNodes.map((gn) => ({
          instance_name: gn.label,
          scope_id: gn.target_scope_id || gn.id,
          line: gn.line,
        }));
      this.foldedArrayMembers.set(rep.id, allMembers);

      const patDisplay = n.array_group.split("|")[0].replace("[*]", `[0..${groupNodes.length - 1}]`);
      const modTag = n.array_group.split("|")[1] || rep.subtitle;
      const maxTog = groupNodes.reduce(
        (m, gn) => Math.max(m, ...gn.pins.map((p) => p.toggle_count || 0)),
        0
      );
      const foldedPins = rep.pins.map((p) => ({
        ...p,
        toggle_count: Math.max(p.toggle_count, maxTog > 0 ? p.toggle_count : 0),
      }));

      nodes.push({
        ...rep,
        label: `${patDisplay} ×${groupNodes.length}`,
        subtitle: `${modTag} · folded gen array`,
        collapsed_count: groupNodes.length,
        array_members: allMembers,
        pins: foldedPins,
      });
    }

    const edges: SchematicEdge[] = [];
    const seenEdge = new Set<string>();
    for (const e of rawEdges) {
      const srcNode = nodeRemap.get(e.source_node) || e.source_node;
      const dstNode = nodeRemap.get(e.target_node) || e.target_node;
      if (srcNode === dstNode) continue;
      const srcPort = portRemap.get(`${e.source_node}|${e.source_port}`) || e.source_port;
      const dstPort = portRemap.get(`${e.target_node}|${e.target_port}`) || e.target_port;
      const dk = `${srcNode}|${srcPort}|${dstNode}|${dstPort}`;
      if (seenEdge.has(dk)) continue;
      seenEdge.add(dk);
      edges.push({
        ...e,
        source_node: srcNode,
        source_port: srcPort,
        target_node: dstNode,
        target_port: dstPort,
      });
    }

    return { nodes, edges };
  }

  private applyBundleFolding(
    rawNodes: SchematicNode[],
    rawEdges: SchematicEdge[],
    options: RenderOptions
  ): { nodes: SchematicNode[]; edges: SchematicEdge[] } {
    this.collapsedPortMembers.clear();
    if (!options.collapseBundles) {
      return { nodes: rawNodes, edges: rawEdges };
    }

    const portRemap = new Map<string, string>(); // "nodeId|oldPortId" -> "bundlePortId"
    const nodes: SchematicNode[] = rawNodes.map((node) => {
      const groups = new Map<string, SchematicPin[]>();
      for (const p of node.pins) {
        if (!p.bundle_id) continue;
        const dirKey = p.direction === "out" ? "out" : "in";
        const gk = `${dirKey}::${p.bundle_id}`;
        const arr = groups.get(gk) || [];
        arr.push(p);
        groups.set(gk, arr);
      }

      const collapsibleKeys = new Set<string>();
      for (const [gk, arr] of groups.entries()) {
        const bundleId = gk.split("::").slice(1).join("::");
        const toggleKey = `${node.id}::${bundleId}`;
        if (arr.length >= 2 && !this.expandedBundles.has(toggleKey)) {
          collapsibleKeys.add(gk);
        }
      }

      if (collapsibleKeys.size === 0) {
        return node;
      }

      const newPins: SchematicPin[] = [];
      const emittedGroups = new Set<string>();

      for (const p of node.pins) {
        if (!p.bundle_id) {
          newPins.push(p);
          continue;
        }
        const dirKey = p.direction === "out" ? "out" : "in";
        const gk = `${dirKey}::${p.bundle_id}`;
        if (!collapsibleKeys.has(gk)) {
          newPins.push(p);
          continue;
        }

        const safeBundle = p.bundle_id.replace(/[^A-Za-z0-9_]/g, "_");
        const bundlePortId = `bnd_${dirKey}_${safeBundle}`;
        portRemap.set(`${node.id}|${p.port_id}`, bundlePortId);

        if (emittedGroups.has(gk)) {
          continue;
        }
        emittedGroups.add(gk);

        const members = groups.get(gk)!;
        const maxWidth = members.reduce((m, x) => Math.max(m, x.width), 1);
        const maxTog = members.reduce((m, x) => Math.max(m, x.toggle_count || 0), 0);
        const labelBase = p.bundle_label || p.bundle_id;
        this.collapsedPortMembers.set(
          `${node.id}|${bundlePortId}`,
          members.map((m) => m.name)
        );

        newPins.push({
          port_id: bundlePortId,
          name: `${labelBase} (${members.length})`,
          direction: p.direction,
          width: maxWidth,
          kind: "bus",
          instance_path: members[0]?.instance_path || "",
          toggle_count: maxTog,
          file_path: members[0]?.file_path,
          line: members[0]?.line,
          bundle_id: p.bundle_id,
          bundle_label: "__collapsed__",
        });
      }

      return { ...node, pins: newPins };
    });

    const edges: SchematicEdge[] = [];
    const seenEdge = new Map<string, number>();

    for (const e of rawEdges) {
      const nextSrcPort = portRemap.get(`${e.source_node}|${e.source_port}`) || e.source_port;
      const nextDstPort = portRemap.get(`${e.target_node}|${e.target_port}`) || e.target_port;
      if (e.source_node === e.target_node) continue;

      const dedupKey = `${e.source_node}|${nextSrcPort}|${e.target_node}|${nextDstPort}`;
      const existingIdx = seenEdge.get(dedupKey);
      if (existingIdx !== undefined) {
        const cur = edges[existingIdx];
        cur.width = Math.max(cur.width, e.width);
        cur.toggle_count = Math.max(cur.toggle_count, e.toggle_count);
        if (!cur.net_name.includes("(bundle)")) {
          cur.net_name = `${cur.net_name.split(".")[0]} (bundle)`;
          cur.kind = "bus";
        }
        continue;
      }

      seenEdge.set(dedupKey, edges.length);
      edges.push({
        ...e,
        source_port: nextSrcPort,
        target_port: nextDstPort,
      });
    }

    return { nodes, edges };
  }

  private filterScope(
    rawNodes: SchematicNode[],
    rawEdges: SchematicEdge[],
    options: RenderOptions
  ): { nodes: SchematicNode[]; edges: SchematicEdge[] } {
    const q = (options.searchQuery || "").trim().toLowerCase();
    const suppressClkRstEdges = Boolean(options.hideClkRst || options.clkRstStubs);
    let edges = rawEdges.filter((e) => {
      if (suppressClkRstEdges && (e.kind === "clock" || e.kind === "reset")) {
        return false;
      }
      return true;
    });

    if (!q) {
      if (!options.hideClkRst) {
        return { nodes: rawNodes, edges };
      }
      const activeIds = new Set<string>();
      for (const e of edges) {
        activeIds.add(e.source_node);
        activeIds.add(e.target_node);
      }
      const nodes = rawNodes.filter((n) => {
        if (n.node_type !== "port_in" && n.node_type !== "port_out") return true;
        return activeIds.has(n.id);
      });
      return { nodes, edges };
    }

    const matchedEdgeIds = new Set<string>();
    const matchedNodeIds = new Set<string>();

    for (const e of edges) {
      if (
        e.net_name.toLowerCase().includes(q) ||
        e.instance_path.toLowerCase().includes(q)
      ) {
        matchedEdgeIds.add(e.id);
        matchedNodeIds.add(e.source_node);
        matchedNodeIds.add(e.target_node);
      }
    }

    for (const n of rawNodes) {
      const hitNode =
        n.label.toLowerCase().includes(q) ||
        n.subtitle.toLowerCase().includes(q) ||
        n.pins.some((p) => p.name.toLowerCase().includes(q));
      if (hitNode) {
        matchedNodeIds.add(n.id);
      }
    }

    edges = edges.filter(
      (e) =>
        matchedEdgeIds.has(e.id) ||
        matchedNodeIds.has(e.source_node) ||
        matchedNodeIds.has(e.target_node)
    );

    const keepIds = new Set<string>(matchedNodeIds);
    for (const e of edges) {
      keepIds.add(e.source_node);
      keepIds.add(e.target_node);
    }

    const nodes = rawNodes.filter((n) => keepIds.has(n.id));
    return { nodes, edges };
  }

  private computeNodeDimensions(
    node: SchematicNode,
    inPins: SchematicPin[],
    outPins: SchematicPin[]
  ): { width: number; height: number } {
    const isPort = node.node_type === "port_in" || node.node_type === "port_out";
    const maxPinRows = Math.max(1, inPins.length, outPins.length);
    const maxInChars = inPins.reduce(
      (m, p) => Math.max(m, p.name.length + (p.width > 1 ? 5 : 0) + (p.tie_off ? 7 : 0)),
      0
    );
    const maxOutChars = outPins.reduce(
      (m, p) => Math.max(m, p.name.length + (p.width > 1 ? 5 : 0)),
      0
    );
    const headerChars = Math.max(node.label.length + 7, node.subtitle.length);

    if (isPort) {
      const width = Math.max(132, Math.min(250, headerChars * 7 + 34));
      const height = 36 + Math.max(0, maxPinRows - 1) * 17;
      return { width, height };
    }

    const pinRowSpan = (maxInChars + maxOutChars) * 6.3 + 52;
    const width = Math.max(174, Math.min(360, Math.max(headerChars * 7.0 + 34, pinRowSpan)));
    const height = 38 + maxPinRows * 17 + 10;
    return { width, height };
  }

  private buildElkGraph(
    scopeId: string,
    nodes: SchematicNode[],
    edges: SchematicEdge[]
  ): Record<string, unknown> {
    const nodeById = new Map<string, SchematicNode>();
    for (const n of nodes) nodeById.set(n.id, n);

    const portsByNode = new Map<string, { ins: SchematicPin[]; outs: SchematicPin[] }>();
    for (const n of nodes) {
      const ins = n.pins.filter((p) => p.direction === "in" || p.direction === "inout");
      const outs = n.pins.filter((p) => p.direction === "out");
      portsByNode.set(n.id, { ins, outs });
    }

    const children = nodes.map((node) => {
      const grouped = portsByNode.get(node.id) || { ins: [], outs: [] };
      const dim = this.computeNodeDimensions(node, grouped.ins, grouped.outs);

      const layerConstraint =
        node.node_type === "port_in"
          ? "FIRST"
          : node.node_type === "port_out"
          ? "LAST"
          : undefined;

      const ports: Array<Record<string, unknown>> = [];
      grouped.ins.forEach((p, idx) => {
        ports.push({
          id: p.port_id,
          x: 0,
          y: 40 + idx * 17,
          width: 6,
          height: 6,
          layoutOptions: { "elk.port.side": "WEST", "elk.port.index": String(idx) },
        });
      });
      grouped.outs.forEach((p, idx) => {
        ports.push({
          id: p.port_id,
          x: dim.width - 6,
          y: 40 + idx * 17,
          width: 6,
          height: 6,
          layoutOptions: { "elk.port.side": "EAST", "elk.port.index": String(idx) },
        });
      });

      const layoutOptions: Record<string, string> = {
        "elk.portConstraints": "FIXED_POS",
      };
      if (layerConstraint) {
        layoutOptions["elk.layered.layering.layerConstraint"] = layerConstraint;
      }

      return {
        id: node.id,
        width: dim.width,
        height: dim.height,
        ports,
        layoutOptions,
      };
    });

    const elkEdges: Array<Record<string, unknown>> = [];
    for (const edge of edges) {
      if (!nodeById.has(edge.source_node) || !nodeById.has(edge.target_node)) continue;
      if (edge.source_node === edge.target_node) continue;
      elkEdges.push({
        id: edge.id,
        sources: [edge.source_port || edge.source_node],
        targets: [edge.target_port || edge.target_node],
      });
    }

    return {
      id: `scope_${scopeId}`,
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "RIGHT",
        "elk.edgeRouting": "ORTHOGONAL",
        "elk.layered.spacing.nodeNodeBetweenLayers": "88",
        "elk.spacing.nodeNode": "30",
        "elk.spacing.edgeNode": "22",
        "elk.spacing.edgeEdge": "12",
        "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
        "elk.layered.mergeEdges": "false",
        "elk.padding": "[top=24,left=24,bottom=24,right=24]",
      },
      children,
      edges: elkEdges,
    };
  }

  private mountSvg(
    scope: SchematicScope,
    nodes: SchematicNode[],
    edges: SchematicEdge[],
    layout: ElkGraphLayout,
    options: RenderOptions
  ): void {
    const palette = resolveThemePalette();
    this.container.innerHTML = "";
    this.nodeDomMap.clear();
    this.edgeDomMap.clear();
    this.edgesByNetKey.clear();
    this.minimapContainer = null;
    this.minimapVpRect = null;
    this.coneBannerEl = null;
    this.lodIndicatorEl = null;
    this.currentEdgeCount = edges.length;

    this.graphWidth = Math.max(200, layout.width || 600);
    this.graphHeight = Math.max(160, layout.height || 400);

    const svg = svgEl("svg", {
      class: "schematic-svg",
      width: "100%",
      height: "100%",
    });

    const defs = this.buildDefs(palette);
    svg.appendChild(defs);

    const vp = svgEl("g", { class: "schematic-viewport-g" });
    this.edgesLayer = svgEl("g", { class: "schematic-edges-layer" });
    this.nodesLayer = svgEl("g", { class: "schematic-nodes-layer" });
    this.labelsLayer = svgEl("g", { class: "schematic-labels-layer" });

    vp.appendChild(this.edgesLayer);
    vp.appendChild(this.nodesLayer);
    vp.appendChild(this.labelsLayer);
    svg.appendChild(vp);

    const nodeLookup = new Map<string, SchematicNode>();
    for (const n of nodes) nodeLookup.set(n.id, n);
    const edgeLookup = new Map<string, SchematicEdge>();
    for (const e of edges) edgeLookup.set(e.id, e);

    const layoutPosByNode = new Map<string, { x: number; y: number; w: number; h: number }>();
    for (const ln of layout.children || []) {
      layoutPosByNode.set(ln.id, {
        x: ln.x || 0,
        y: ln.y || 0,
        w: ln.width || 160,
        h: ln.height || 64,
      });
    }

    const maxToggle = Math.max(1, scope.max_toggle_count || 1);

    // 1. Render Edges & Midpoint Labels
    for (const le of layout.edges || []) {
      const edge = edgeLookup.get(le.id);
      if (!edge || !le.sections || le.sections.length === 0) continue;

      const pts: Point[] = [le.sections[0].startPoint];
      for (const b of le.sections[0].bendPoints || []) pts.push(b);
      pts.push(le.sections[0].endPoint);

      const d = buildRoundedOrthogonalPath(pts);
      const isCdc = Boolean(edge.is_cdc);
      const isDiffAdded = Boolean(
        options.diffOverlay && options.scopeDiff?.added_nets?.includes(edge.net_name)
      );
      const heatTier = options.heatmap ? computeHeatTier(edge.toggle_count, maxToggle) : -1;
      const isDead = options.heatmap && edge.toggle_count === 0 && edge.kind !== "clock" && edge.kind !== "reset";
      const strokeColor = options.heatmap
        ? HEAT_COLORS[Math.max(0, Math.min(4, heatTier))]
        : isCdc
        ? "#f97316"
        : isDiffAdded
        ? "#10b981"
        : palette.edgeColors[edge.kind] || palette.edgeColors.wire;
      const strokeW = isCdc ? Math.max(2.0, edge.width > 1 ? 2.4 : 1.7) : edge.width > 1 ? 2.4 : 1.45;

      const group = svgEl("g", {
        class: `schem-edge-group${isDead ? " is-dead" : ""}${isCdc ? " is-cdc" : ""}${isDiffAdded ? " is-diff-added" : ""}`,
        "data-edge-id": edge.id,
      });

      const hitPath = svgEl("path", {
        class: "schem-edge-hit",
        d,
        fill: "none",
        stroke: "transparent",
        "stroke-width": 11,
      });

      const markerId = options.heatmap
        ? `arrow-heat-${Math.max(0, heatTier)}`
        : isCdc
        ? "arrow-cdc"
        : isDiffAdded
        ? "arrow-diff-added"
        : `arrow-${edge.kind in palette.edgeColors ? edge.kind : "wire"}`;

      const visPath = svgEl("path", {
        class: `schem-edge edge-${edge.kind}${isCdc ? " edge-cdc" : ""}${isDiffAdded ? " edge-diff-added" : ""}`,
        d,
        fill: "none",
        stroke: strokeColor,
        "stroke-width": strokeW,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "marker-end": `url(#${markerId})`,
      });
      if (isDead) {
        visPath.setAttribute("stroke-dasharray", "4 3");
      } else if (isCdc) {
        visPath.setAttribute("stroke-dasharray", "5 3");
      }

      group.appendChild(hitPath);
      group.appendChild(visPath);
      this.edgesLayer.appendChild(group);

      let labelGroup: SVGGElement | undefined;
      const anchor = pickLabelAnchor(pts);
      const showLabel =
        anchor &&
        (anchor.segLen >= 34 || (edge.kind !== "clock" && edge.kind !== "reset")) &&
        edge.net_name;

      if (anchor && showLabel && edge.kind !== "clock") {
        labelGroup = this.createEdgeLabelGroup(edge, anchor.x, anchor.y, options);
        this.labelsLayer.appendChild(labelGroup);
      }

      const meta: EdgeDomMeta = {
        edge,
        groupEl: group,
        pathEl: visPath,
        hitEl: hitPath,
        labelEl: labelGroup,
      };
      this.edgeDomMap.set(edge.id, meta);

      const netKey = edge.instance_path || edge.net_name;
      const bucket = this.edgesByNetKey.get(netKey) || [];
      bucket.push(edge.id);
      this.edgesByNetKey.set(netKey, bucket);

      const wireHoverTargets: Element[] = labelGroup ? [group, labelGroup] : [group];
      for (const t of wireHoverTargets) {
        t.addEventListener("mouseenter", () => this.applyHoverHighlightForEdge(edge));
        t.addEventListener("mouseleave", () => this.clearHoverHighlight());
        t.addEventListener("click", (ev) => {
          ev.stopPropagation();
          this.selectEdge(edge);
        });
        t.addEventListener("dblclick", (ev) => {
          ev.stopPropagation();
          if (edge.instance_path) {
            this.callbacks.onAddNet(edge.instance_path, edge.kind);
          }
        });
        t.addEventListener("contextmenu", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          this.showContextMenuForEdge(ev as MouseEvent, edge);
        });
      }
    }

    // 2. Render Nodes
    for (const ln of layout.children || []) {
      const node = nodeLookup.get(ln.id);
      const pos = layoutPosByNode.get(ln.id);
      if (!node || !pos) continue;

      const nodeMeta = this.createNodeGroup(
        node,
        pos.x,
        pos.y,
        pos.w,
        pos.h,
        maxToggle,
        options,
        palette
      );
      this.nodesLayer.appendChild(nodeMeta.el);
      this.nodeDomMap.set(node.id, nodeMeta);
    }

    for (const edge of edges) {
      const srcMeta = this.nodeDomMap.get(edge.source_node);
      if (srcMeta) srcMeta.incidentEdgeIds.add(edge.id);
      const dstMeta = this.nodeDomMap.get(edge.target_node);
      if (dstMeta) dstMeta.incidentEdgeIds.add(edge.id);
    }

    svg.addEventListener("click", () => {
      this.hideContextMenu();
      this.clearSelection();
      this.callbacks.onSelect(null);
    });

    this.svg = svg;
    this.viewportG = vp;
    this.container.appendChild(svg);

    if (this.activeCone || this.pendingPathSource) {
      this.mountConeBanner();
    }
    this.mountMinimap(palette);
    this.mountLodIndicator();
    this.updateLodState();
  }

  private mountLodIndicator(): void {
    const el = document.createElement("div");
    el.className = "schem-lod-badge";
    el.style.display = "none";
    this.container.appendChild(el);
    this.lodIndicatorEl = el;
  }

  private updateLodState(): void {
    if (!this.svg) return;
    const denseEdges = this.currentEdgeCount > 180;
    const zoomedOut = this.scale < 0.45;
    const compact = denseEdges || zoomedOut;
    this.svg.classList.toggle("is-lod-compact", compact);
    this.svg.classList.toggle("is-lod-far", this.scale < 0.34);
    if (this.lodIndicatorEl) {
      if (compact) {
        this.lodIndicatorEl.style.display = "inline-block";
        this.lodIndicatorEl.textContent = denseEdges
          ? `Compact LOD (${this.currentEdgeCount} wires — hover for labels)`
          : `Zoom LOD (${Math.round(this.scale * 100)}% — hover for labels)`;
      } else {
        this.lodIndicatorEl.style.display = "none";
      }
    }
  }

  private buildDefs(palette: ThemePalette): SVGDefsElement {
    const defs = svgEl("defs");
    const addMarker = (id: string, color: string) => {
      const marker = svgEl("marker", {
        id,
        viewBox: "0 0 10 8",
        refX: "8.5",
        refY: "4",
        markerWidth: "7",
        markerHeight: "6",
        orient: "auto",
        markerUnits: "userSpaceOnUse",
      });
      const path = svgEl("path", {
        d: "M 0 0.8 L 9 4 L 0 7.2 L 2 4 Z",
        fill: color,
      });
      marker.appendChild(path);
      defs.appendChild(marker);
    };

    for (const [k, color] of Object.entries(palette.edgeColors)) {
      addMarker(`arrow-${k}`, color);
    }
    HEAT_COLORS.forEach((color, idx) => addMarker(`arrow-heat-${idx}`, color));
    addMarker("arrow-cdc", "#f97316");
    addMarker("arrow-diff-added", "#10b981");
    addMarker("arrow-active", "#38bdf8");
    return defs;
  }

  private createEdgeLabelGroup(
    edge: SchematicEdge,
    cx: number,
    cy: number,
    options: RenderOptions
  ): SVGGElement {
    const labelText = edge.width > 1 ? `${edge.net_name}[${edge.width}]` : edge.net_name;
    const cdcPrefix = edge.is_cdc ? "CDC " : "";
    const shortLabel = truncateText(cdcPrefix + labelText, 20);
    const liveVal =
      options.showLiveValues && edge.instance_path
        ? options.liveValues[edge.instance_path]
        : undefined;
    const fullText = liveVal ? `${shortLabel} = ${truncateText(liveVal, 10)}` : shortLabel;
    const boxW = Math.max(36, Math.min(185, fullText.length * 5.7 + 10));

    const g = svgEl("g", {
      class: `schem-wire-label-group${edge.is_cdc ? " is-cdc" : ""}`,
      transform: `translate(${cx.toFixed(1)}, ${(cy - 8).toFixed(1)})`,
    });

    const rect = svgEl("rect", {
      class: "schem-wire-label-bg",
      x: (-boxW * 0.5).toFixed(1),
      y: -7,
      width: boxW.toFixed(1),
      height: 14,
      rx: 3,
      ry: 3,
    });

    const text = svgEl("text", {
      class: "schem-wire-label-text",
      x: 0,
      y: 3,
      "text-anchor": "middle",
    });

    const nameSpan = svgEl("tspan");
    nameSpan.textContent = shortLabel;
    const valSpan = svgEl("tspan", {
      class: "schem-wire-live-span",
      "data-live-wire": edge.instance_path || "",
    });
    valSpan.textContent = liveVal ? ` = ${truncateText(liveVal, 10)}` : "";

    text.appendChild(nameSpan);
    text.appendChild(valSpan);
    g.appendChild(rect);
    g.appendChild(text);
    return g;
  }

  private createNodeGroup(
    node: SchematicNode,
    x: number,
    y: number,
    w: number,
    h: number,
    maxToggle: number,
    options: RenderOptions,
    palette: ThemePalette
  ): NodeDomMeta {
    const badgeSpec = NODE_BADGE_MAP[node.node_type] || NODE_BADGE_MAP.cont_assign;
    const badgeAccent = palette.isLight ? badgeSpec.lightAccent : badgeSpec.accent;
    const badgeTag =
      node.array_group && node.collapsed_count
        ? `ARR×${node.collapsed_count}`
        : node.node_type === "logic_cluster" && node.collapsed_count
        ? `${badgeSpec.tag}×${node.collapsed_count}`
        : badgeSpec.tag;
    const maxPinToggle = node.pins.reduce((m, p) => Math.max(m, p.toggle_count || 0), 0);
    const heatTier = options.heatmap ? computeHeatTier(maxPinToggle, maxToggle) : 0;
    const hasCov = Boolean(options.coverageOverlay && typeof node.cov_pct === "number");
    const covClass = hasCov
      ? (node.cov_pct! >= 90 ? " node-cov-hi" : node.cov_pct! >= 60 ? " node-cov-mid" : " node-cov-low")
      : "";
    const hazList = Array.isArray(node.hazards) ? node.hazards : [];
    const hasSeriousHaz = hazList.some((hz) => hz.kind === "latch" || hz.kind === "multi_driver");
    const hasCdcHaz = hazList.some((hz) => hz.kind === "cdc");
    const hasFsm = Boolean(node.node_type === "fsm" && node.fsm_graph);
    const diffState =
      options.diffOverlay && options.scopeDiff
        ? options.scopeDiff.added_nodes.includes(node.label)
          ? "added"
          : options.scopeDiff.modified_nodes.includes(node.label)
          ? "modified"
          : ""
        : "";
    const diffClass = diffState ? ` node-diff-${diffState}` : "";

    const g = svgEl("g", {
      class: `schem-node node-type-${node.node_type}${options.heatmap ? ` node-heat-${heatTier}` : ""}${covClass}${diffClass}${hasSeriousHaz ? " node-has-hazard" : ""}${hasCdcHaz ? " node-has-cdc" : ""}`,
      transform: `translate(${x.toFixed(1)}, ${y.toFixed(1)})`,
      "data-node-id": node.id,
    });

    const bodyRect = svgEl("rect", {
      class: "schem-node-rect",
      x: 0,
      y: 0,
      width: w,
      height: h,
      rx: node.node_type === "port_in" || node.node_type === "port_out" ? 10 : 5,
      ry: node.node_type === "port_in" || node.node_type === "port_out" ? 10 : 5,
    });
    g.appendChild(bodyRect);

    const hdrRect = svgEl("rect", {
      class: "schem-node-header",
      x: 1,
      y: 1,
      width: Math.max(10, w - 2),
      height: 24,
      rx: 4,
      ry: 4,
    });
    g.appendChild(hdrRect);

    const badgeW = badgeTag.length * 6.3 + 10;
    const badgeRect = svgEl("rect", {
      x: 6,
      y: 5,
      width: badgeW,
      height: 15,
      rx: 3,
      fill: badgeAccent,
      "fill-opacity": "0.18",
      stroke: badgeAccent,
      "stroke-width": "0.9",
    });
    const badgeText = svgEl("text", {
      x: 6 + badgeW * 0.5,
      y: 15.5,
      "text-anchor": "middle",
      fill: badgeAccent,
      class: "schem-node-badge-text",
    });
    badgeText.textContent = badgeTag;
    g.appendChild(badgeRect);
    g.appendChild(badgeText);

    // Optional right-aligned pills: Coverage %, Hazard (!), FSM Graph, or Clk/Rst Domain
    let titleAvailPx = w - badgeW - 22;
    let rightOffset = 6;
    if (diffState) {
      const dTxt = diffState === "added" ? "+NEW" : "~MOD";
      const dColor = diffState === "added" ? "#10b981" : "#f59e0b";
      const dW = dTxt.length * 5.6 + 8;
      if (w - rightOffset - dW > badgeW + 46) {
        const dRect = svgEl("rect", {
          x: w - rightOffset - dW,
          y: 6,
          width: dW,
          height: 13,
          rx: 3,
          fill: dColor,
          "fill-opacity": "0.24",
          stroke: dColor,
          "stroke-width": "0.9",
        });
        const dText = svgEl("text", {
          x: w - rightOffset - dW * 0.5,
          y: 15,
          "text-anchor": "middle",
          fill: dColor,
          class: "schem-node-badge-text",
        });
        dText.textContent = dTxt;
        g.appendChild(dRect);
        g.appendChild(dText);
        rightOffset += dW + 4;
        titleAvailPx -= dW + 4;
      }
    }
    if (hazList.length > 0 && node.node_type !== "port_in" && node.node_type !== "port_out") {
      const hzTxt = hasCdcHaz ? `CDC!${hazList.length}` : `!${hazList.length}`;
      const hzW = hzTxt.length * 5.6 + 8;
      const hzColor = hasSeriousHaz ? "#ef4444" : hasCdcHaz ? "#f97316" : "#f59e0b";
      if (w - rightOffset - hzW > badgeW + 52) {
        const hzRect = svgEl("rect", {
          x: w - rightOffset - hzW,
          y: 6,
          width: hzW,
          height: 13,
          rx: 3,
          fill: hzColor,
          "fill-opacity": "0.22",
          stroke: hzColor,
          "stroke-width": "0.8",
        });
        const hzText = svgEl("text", {
          x: w - rightOffset - hzW * 0.5,
          y: 15,
          "text-anchor": "middle",
          fill: hzColor,
          class: "schem-node-badge-text",
        });
        hzText.textContent = hzTxt;
        const tip = svgEl("title");
        tip.textContent = hazList.map((hz) => `${hz.kind.toUpperCase()}: ${hz.message}`).join("\n");
        hzRect.appendChild(tip);
        g.appendChild(hzRect);
        g.appendChild(hzText);
        rightOffset += hzW + 4;
        titleAvailPx -= hzW + 4;
      }
    }
    if (hasCov && node.node_type !== "port_in" && node.node_type !== "port_out") {
      const covPct = Math.round(node.cov_pct!);
      const covTxt = `${covPct}%`;
      const covW = covTxt.length * 5.4 + 8;
      const covCol = covPct >= 90 ? "#22c55e" : covPct >= 60 ? "#f59e0b" : "#ef4444";
      if (w - rightOffset - covW > badgeW + 52) {
        const cRect = svgEl("rect", {
          x: w - rightOffset - covW,
          y: 6,
          width: covW,
          height: 13,
          rx: 3,
          fill: covCol,
          "fill-opacity": "0.2",
          stroke: covCol,
          "stroke-width": "0.8",
        });
        const cText = svgEl("text", {
          x: w - rightOffset - covW * 0.5,
          y: 15,
          "text-anchor": "middle",
          fill: covCol,
          class: "schem-node-badge-text",
        });
        cText.textContent = covTxt;
        g.appendChild(cRect);
        g.appendChild(cText);
        rightOffset += covW + 4;
        titleAvailPx -= covW + 4;
      }
    }
    if (hasFsm && node.fsm_graph && w - rightOffset - 36 > badgeW + 52) {
      const fTxt = `${node.fsm_graph.states.length}ST`;
      const fW = fTxt.length * 5.4 + 8;
      const fRect = svgEl("rect", {
        x: w - rightOffset - fW,
        y: 6,
        width: fW,
        height: 13,
        rx: 3,
        fill: "#c084fc",
        "fill-opacity": "0.18",
        stroke: "#c084fc",
        "stroke-width": "0.75",
      });
      const fText = svgEl("text", {
        x: w - rightOffset - fW * 0.5,
        y: 15,
        "text-anchor": "middle",
        fill: "#c084fc",
        class: "schem-node-badge-text",
      });
      fText.textContent = fTxt;
      fRect.style.cursor = "pointer";
      fText.style.cursor = "pointer";
      const openFsm = (ev: Event) => {
        ev.stopPropagation();
        this.callbacks.onOpenFsm?.(node);
      };
      fRect.addEventListener("click", openFsm);
      fText.addEventListener("click", openFsm);
      g.appendChild(fRect);
      g.appendChild(fText);
      rightOffset += fW + 4;
      titleAvailPx -= fW + 4;
    }
    if (options.clkRstStubs && (node.clock_domain || node.reset_domain) && node.node_type !== "port_in" && node.node_type !== "port_out") {
      const domLabel = [node.clock_domain ? `CLK:${node.clock_domain}` : "", node.reset_domain ? `RST:${node.reset_domain}` : ""]
        .filter(Boolean)
        .join(" ");
      const shortDom = truncateText(domLabel, 14);
      const domW = shortDom.length * 5.2 + 8;
      if (w - rightOffset - domW > badgeW + 52) {
        titleAvailPx -= domW + 6;
        const domRect = svgEl("rect", {
          x: w - rightOffset - domW,
          y: 6,
          width: domW,
          height: 13,
          rx: 3,
          fill: palette.edgeColors.clock,
          "fill-opacity": "0.16",
          stroke: palette.edgeColors.clock,
          "stroke-width": "0.7",
        });
        const domText = svgEl("text", {
          x: w - rightOffset - domW * 0.5,
          y: 15,
          "text-anchor": "middle",
          fill: palette.edgeColors.clock,
          class: "schem-node-badge-text",
        });
        domText.textContent = shortDom;
        g.appendChild(domRect);
        g.appendChild(domText);
      }
    }

    const titleText = svgEl("text", {
      x: 12 + badgeW,
      y: 15.5,
      class: "schem-node-title",
    });
    titleText.textContent = truncateText(node.label, Math.max(4, Math.floor(titleAvailPx / 6.7)));
    g.appendChild(titleText);

    if (node.subtitle && node.node_type !== "port_in" && node.node_type !== "port_out") {
      const subText = svgEl("text", {
        x: 8,
        y: 32,
        class: "schem-node-subtitle",
      });
      subText.textContent = truncateText(node.subtitle, Math.floor((w - 16) / 5.5));
      g.appendChild(subText);
    }

    const inPins = node.pins.filter((p) => p.direction === "in" || p.direction === "inout");
    const outPins = node.pins.filter((p) => p.direction === "out");

    const drawPinRow = (pin: SchematicPin, idx: number, isOut: boolean) => {
      const py = 42 + idx * 17;
      const px = isOut ? w : 0;
      const pinColor = palette.edgeColors[pin.kind] || palette.edgeColors.wire;
      const isBundleCollapsed = pin.bundle_label === "__collapsed__";

      if (isBundleCollapsed) {
        const sq = svgEl("rect", {
          x: px - 4,
          y: py - 4,
          width: 8,
          height: 8,
          rx: 1.5,
          fill: badgeAccent,
          class: "schem-pin-dot",
        });
        g.appendChild(sq);
      } else if (!isOut && pin.kind === "clock" && (node.node_type === "always_ff" || node.node_type === "fsm" || node.node_type === "submodule")) {
        const tri = svgEl("polygon", {
          points: `${px - 1},${py - 4} ${px + 6},${py} ${px - 1},${py + 4}`,
          fill: pinColor,
          class: "schem-pin-dot",
        });
        g.appendChild(tri);
      } else {
        const dot = svgEl("circle", {
          cx: px,
          cy: py,
          r: 3.3,
          fill: pinColor,
          class: "schem-pin-dot",
        });
        g.appendChild(dot);
      }

      const labelStr = isBundleCollapsed
        ? `[+] ${pin.name}`
        : pin.width > 1
        ? `${pin.name}[${pin.width}]`
        : pin.name;
      const lbl = svgEl("text", {
        x: isOut ? w - 8 : 8,
        y: py + 3.2,
        "text-anchor": isOut ? "end" : "start",
        class: `schem-pin-label${isBundleCollapsed ? " is-bundle" : ""}`,
      });
      lbl.textContent = truncateText(labelStr, 20);
      g.appendChild(lbl);

      // Tie-off badge for constant-driven input pins (`1'b0`, `'hFF`)
      if (pin.tie_off && !isOut) {
        const tieTextStr = truncateText(pin.tie_off, 8);
        const tieW = Math.max(22, tieTextStr.length * 5.8 + 8);
        const tieG = svgEl("g", {
          transform: `translate(${-tieW - 6}, ${py - 6.5})`,
        });
        tieG.appendChild(
          svgEl("rect", {
            x: 0,
            y: 0,
            width: tieW,
            height: 13,
            rx: 3,
            fill: palette.tieBg,
            stroke: palette.nodeStroke,
            "stroke-width": 0.7,
          })
        );
        const tt = svgEl("text", {
          x: tieW * 0.5,
          y: 9.5,
          "text-anchor": "middle",
          fill: palette.tieFg,
          class: "schem-node-badge-text",
        });
        tt.textContent = tieTextStr;
        tieG.appendChild(tt);
        g.appendChild(tieG);
      } else {
        // Live value pill next to pin
        const liveVal =
          options.showLiveValues && pin.instance_path
            ? options.liveValues[pin.instance_path]
            : undefined;
        const liveGroup = svgEl("g", {
          class: "schem-live-pill",
          "data-live-pin": pin.instance_path || "",
          "data-align": isOut ? "left" : "right",
          transform: `translate(${isOut ? w + 6 : -6}, ${py})`,
        });
        const liveShort = liveVal ? truncateText(liveVal, 10) : "";
        const pillW = Math.max(20, liveShort.length * 6.1 + 8);
        const liveRect = svgEl("rect", {
          x: isOut ? 0 : -pillW,
          y: -7,
          width: pillW,
          height: 13,
          rx: 3,
          class: "schem-live-pill-bg",
        });
        const liveText = svgEl("text", {
          x: isOut ? 4 : -4,
          y: 2.5,
          "text-anchor": isOut ? "start" : "end",
          class: "schem-live-pill-text",
        });
        liveText.textContent = liveShort;
        if (!liveVal) {
          liveGroup.style.display = "none";
        }
        liveGroup.appendChild(liveRect);
        liveGroup.appendChild(liveText);
        g.appendChild(liveGroup);
      }

      const pinHit = svgEl("rect", {
        x: isOut ? Math.max(w * 0.5, w - 110) : 0,
        y: py - 8,
        width: Math.min(110, w * 0.55),
        height: 15,
        fill: "transparent",
        class: "schem-pin-hit",
      });
      pinHit.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.hideContextMenu();
        if (pin.bundle_id && (isBundleCollapsed || options.collapseBundles)) {
          if (isBundleCollapsed) {
            this.expandedBundles.add(`${node.id}::${pin.bundle_id}`);
            if (this.currentScope) {
              void this.renderScope(this.currentScope, {
                ...this.currentOptions,
                preserveTransform: true,
              });
            }
            return;
          }
        }
        this.selectPin(node, pin);
      });
      pinHit.addEventListener("dblclick", (ev) => {
        ev.stopPropagation();
        if (pin.file_path && pin.line && this.callbacks.onOpenLocation) {
          this.callbacks.onOpenLocation(pin.file_path, pin.line);
        } else if (pin.instance_path) {
          this.callbacks.onAddNet(pin.instance_path, pin.kind);
        }
      });
      pinHit.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this.showContextMenuForNode(ev as MouseEvent, node, pin);
      });
      g.appendChild(pinHit);
    };

    inPins.forEach((p, i) => drawPinRow(p, i, false));
    outPins.forEach((p, i) => drawPinRow(p, i, true));

    g.addEventListener("mouseenter", () => this.applyHoverHighlightForNode(node.id));
    g.addEventListener("mouseleave", () => this.clearHoverHighlight());
    g.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.hideContextMenu();
      if (this.pendingPathSource) {
        if (this.pendingPathSource.nodeId !== node.id && this.currentScope) {
          this.activeCone = {
            mode: "path",
            anchorNodeId: this.pendingPathSource.nodeId,
            anchorLabel: this.pendingPathSource.label,
            targetNodeId: node.id,
            targetLabel: node.label,
            maxHops: 99,
          };
          this.pendingPathSource = null;
          this.callbacks.onConeChange?.(this.activeCone);
          void this.renderScope(this.currentScope, {
            ...this.currentOptions,
            preserveTransform: false,
          });
          return;
        }
        this.pendingPathSource = null;
      }
      this.selectNode(node);
    });
    g.addEventListener("dblclick", (ev) => {
      ev.stopPropagation();
      if (node.target_scope_id) {
        this.callbacks.onOpenScope(node.target_scope_id);
      } else if (node.file_path && this.callbacks.onOpenLocation) {
        this.callbacks.onOpenLocation(node.file_path, node.line);
      }
    });
    g.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this.showContextMenuForNode(ev as MouseEvent, node);
    });

    return { node, el: g, x, y, w, h, incidentEdgeIds: new Set<string>() };
  }

  private showContextMenuForNode(ev: MouseEvent, node: SchematicNode, pin?: SchematicPin): void {
    const items: Array<{ label: string; action: () => void }> = [];
    items.push({
      label: `Trace Fan-In (${truncateText(node.label, 18)})`,
      action: () => this.isolateCone(node.id, node.label, "fanin", 2),
    });
    items.push({
      label: `Trace Fan-Out (${truncateText(node.label, 18)})`,
      action: () => this.isolateCone(node.id, node.label, "fanout", 2),
    });
    items.push({
      label: "Isolate Local Cone (Both)",
      action: () => this.isolateCone(node.id, node.label, "both", 1),
    });
    items.push({
      label: "Trace Path To... (click 2nd block)",
      action: () => {
        this.pendingPathSource = { nodeId: node.id, label: node.label };
        this.mountConeBanner();
      },
    });
    if (pin?.bundle_id && this.currentOptions.collapseBundles) {
      const tk = `${node.id}::${pin.bundle_id}`;
      const isExpanded = this.expandedBundles.has(tk);
      items.push({
        label: isExpanded ? `Collapse Bundle (${pin.bundle_id})` : `Expand Bundle (${pin.bundle_id})`,
        action: () => {
          if (isExpanded) this.expandedBundles.delete(tk);
          else this.expandedBundles.add(tk);
          if (this.currentScope) {
            void this.renderScope(this.currentScope, { ...this.currentOptions, preserveTransform: true });
          }
        },
      });
    }
    if (node.array_group) {
      const ag = node.array_group;
      const isExpanded = this.expandedArrays.has(ag);
      items.push({
        label: isExpanded ? "Fold Gen Array Stack" : `Expand Gen Array (×${node.array_count || "all"})`,
        action: () => this.toggleArrayGroup(ag),
      });
    }
    if (Array.isArray(node.cluster_members) && node.cluster_members.length > 0 && this.callbacks.onInspectCluster) {
      items.push({
        label: `Inspect Cluster Blocks (${node.cluster_members.length})`,
        action: () => this.callbacks.onInspectCluster?.(node),
      });
    }
    if (node.fsm_graph && this.callbacks.onOpenFsm) {
      items.push({
        label: `View FSM State Diagram (${node.fsm_graph.states.length} states)`,
        action: () => this.callbacks.onOpenFsm?.(node),
      });
    }
    if (pin?.file_path && pin.line && this.callbacks.onOpenLocation) {
      const f = pin.file_path;
      const l = pin.line;
      items.push({
        label: `Jump to RTL Pin Line ${l}`,
        action: () => this.callbacks.onOpenLocation?.(f, l),
      });
    } else if (node.file_path && this.callbacks.onOpenLocation) {
      const f = node.file_path;
      const l = node.line;
      items.push({
        label: `Jump to RTL Block Line ${l}`,
        action: () => this.callbacks.onOpenLocation?.(f, l),
      });
    }
    if (pin?.instance_path) {
      const ip = pin.instance_path;
      const kd = pin.kind;
      items.push({
        label: "+ Add Signal to VaporView",
        action: () => this.callbacks.onAddNet(ip, kd),
      });
    }
    if (node.target_scope_id) {
      const sid = node.target_scope_id;
      items.push({
        label: "Drill Down Into Scope",
        action: () => this.callbacks.onOpenScope(sid),
      });
    }
    if (this.activeCone) {
      items.push({
        label: "Clear Cone Isolation",
        action: () => this.clearConeFilter(),
      });
    }
    this.openContextMenu(ev.clientX, ev.clientY, items);
  }

  private showContextMenuForEdge(ev: MouseEvent, edge: SchematicEdge): void {
    const items: Array<{ label: string; action: () => void }> = [
      {
        label: `Isolate Driver Fan-In (${edge.net_name})`,
        action: () => this.isolateCone(edge.source_node, edge.net_name, "fanin", 2),
      },
      {
        label: `Isolate Load Fan-Out (${edge.net_name})`,
        action: () => this.isolateCone(edge.target_node, edge.net_name, "fanout", 2),
      },
    ];
    if (edge.instance_path) {
      items.push({
        label: "+ Add Wire to VaporView",
        action: () => this.callbacks.onAddNet(edge.instance_path, edge.kind),
      });
    }
    if (this.activeCone) {
      items.push({ label: "Clear Cone Isolation", action: () => this.clearConeFilter() });
    }
    this.openContextMenu(ev.clientX, ev.clientY, items);
  }

  private openContextMenu(
    clientX: number,
    clientY: number,
    items: Array<{ label: string; action: () => void }>
  ): void {
    this.hideContextMenu();
    const menu = document.createElement("div");
    menu.className = "schem-context-menu";
    for (const item of items) {
      const btn = document.createElement("button");
      btn.className = "schem-context-item";
      btn.textContent = item.label;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.hideContextMenu();
        item.action();
      });
      menu.appendChild(btn);
    }
    menu.style.left = `${Math.min(window.innerWidth - 210, Math.max(6, clientX))}px`;
    menu.style.top = `${Math.min(window.innerHeight - items.length * 26 - 16, Math.max(6, clientY))}px`;
    document.body.appendChild(menu);
    this.contextMenuEl = menu;
  }

  private hideContextMenu(): void {
    if (this.contextMenuEl) {
      this.contextMenuEl.remove();
      this.contextMenuEl = null;
    }
  }

  private mountConeBanner(): void {
    if (this.coneBannerEl) {
      this.coneBannerEl.remove();
      this.coneBannerEl = null;
    }
    const bar = document.createElement("div");
    bar.className = "schem-cone-banner";
    if (this.pendingPathSource) {
      bar.innerHTML = `<span>Path from <strong>${this.escapeHtml(this.pendingPathSource.label)}</strong>: click destination block...</span>`;
      const cancel = document.createElement("button");
      cancel.className = "mini-icon-btn";
      cancel.textContent = "Cancel";
      cancel.addEventListener("click", (e) => {
        e.stopPropagation();
        this.clearConeFilter();
      });
      bar.appendChild(cancel);
    } else if (this.activeCone) {
      const c = this.activeCone;
      const modeLbl =
        c.mode === "fanin"
          ? "Fan-In"
          : c.mode === "fanout"
          ? "Fan-Out"
          : c.mode === "path"
          ? "Path"
          : "Cone";
      const hopText = c.mode === "path" ? "" : c.maxHops >= 99 ? "Full" : `${c.maxHops}-hop`;
      const desc =
        c.mode === "path" && c.targetLabel
          ? `${modeLbl}: ${truncateText(c.anchorLabel, 14)} → ${truncateText(c.targetLabel, 14)}`
          : `${modeLbl}: ${truncateText(c.anchorLabel, 18)} (${hopText})`;
      bar.innerHTML = `<span>${this.escapeHtml(desc)}</span>`;

      if (c.mode !== "path") {
        for (const h of [1, 2, 99]) {
          const hb = document.createElement("button");
          hb.className = `cone-hop-btn${c.maxHops === h ? " active" : ""}`;
          hb.textContent = h >= 99 ? "All" : `${h}H`;
          hb.addEventListener("click", (e) => {
            e.stopPropagation();
            this.isolateCone(c.anchorNodeId, c.anchorLabel, c.mode, h);
          });
          bar.appendChild(hb);
        }
      }
      const clr = document.createElement("button");
      clr.className = "cone-clear-btn";
      clr.textContent = "Show All";
      clr.addEventListener("click", (e) => {
        e.stopPropagation();
        this.clearConeFilter();
      });
      bar.appendChild(clr);
    }
    this.container.appendChild(bar);
    this.coneBannerEl = bar;
  }

  private mountMinimap(palette: ThemePalette): void {
    const wrap = document.createElement("div");
    wrap.className = "schem-minimap";
    const mw = 132;
    const mh = 88;
    const mmSvg = svgEl("svg", {
      width: mw,
      height: mh,
      viewBox: `0 0 ${Math.max(100, this.graphWidth)} ${Math.max(80, this.graphHeight)}`,
      preserveAspectRatio: "xMidYMid meet",
    });

    for (const meta of this.nodeDomMap.values()) {
      const badge = NODE_BADGE_MAP[meta.node.node_type] || NODE_BADGE_MAP.cont_assign;
      mmSvg.appendChild(
        svgEl("rect", {
          x: meta.x,
          y: meta.y,
          width: meta.w,
          height: meta.h,
          rx: 6,
          fill: palette.isLight ? badge.lightAccent : badge.accent,
          "fill-opacity": "0.35",
        })
      );
    }

    const vpRect = svgEl("rect", {
      class: "schem-minimap-vp",
      x: 0,
      y: 0,
      width: this.graphWidth,
      height: this.graphHeight,
      fill: "rgba(56, 189, 248, 0.14)",
      stroke: "#38bdf8",
      "stroke-width": Math.max(4, Math.round(this.graphWidth / 50)),
    });
    mmSvg.appendChild(vpRect);
    wrap.appendChild(mmSvg);

    const panFromEvent = (ev: MouseEvent) => {
      const rect = mmSvg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const gx = ((ev.clientX - rect.left) / rect.width) * this.graphWidth;
      const gy = ((ev.clientY - rect.top) / rect.height) * this.graphHeight;
      const cw = this.container.clientWidth || 400;
      const ch = this.container.clientHeight || 300;
      this.tx = cw * 0.5 - gx * this.scale;
      this.ty = ch * 0.5 - gy * this.scale;
      this.applyTransform();
    };
    this.mmPanHandler = panFromEvent;

    wrap.addEventListener("mousedown", (ev) => {
      ev.stopPropagation();
      this.mmDragging = true;
      panFromEvent(ev);
    });

    this.container.appendChild(wrap);
    this.minimapContainer = wrap;
    this.minimapVpRect = vpRect;
    this.updateMinimapViewport();
  }

  private updateMinimapViewport(): void {
    if (!this.minimapVpRect || !this.container) return;
    const cw = Math.max(100, this.container.clientWidth);
    const ch = Math.max(80, this.container.clientHeight);
    const vx = -this.tx / Math.max(0.05, this.scale);
    const vy = -this.ty / Math.max(0.05, this.scale);
    const vw = cw / Math.max(0.05, this.scale);
    const vh = ch / Math.max(0.05, this.scale);
    this.minimapVpRect.setAttribute("x", vx.toFixed(1));
    this.minimapVpRect.setAttribute("y", vy.toFixed(1));
    this.minimapVpRect.setAttribute("width", vw.toFixed(1));
    this.minimapVpRect.setAttribute("height", vh.toFixed(1));
  }

  private applyHoverHighlightForNode(nodeId: string): void {
    const meta = this.nodeDomMap.get(nodeId);
    if (!meta || !this.svg) return;

    const activeNodes = new Set<string>([nodeId]);
    const activeEdges = new Set<string>(meta.incidentEdgeIds);

    for (const eid of activeEdges) {
      const em = this.edgeDomMap.get(eid);
      if (em) {
        activeNodes.add(em.edge.source_node);
        activeNodes.add(em.edge.target_node);
      }
    }
    this.setHighlightClasses(activeNodes, activeEdges);
  }

  private applyHoverHighlightForEdge(edge: SchematicEdge): void {
    if (!this.svg) return;
    const netKey = edge.instance_path || edge.net_name;
    const fanoutIds = this.edgesByNetKey.get(netKey) || [edge.id];

    const activeEdges = new Set<string>(fanoutIds);
    const activeNodes = new Set<string>();
    for (const eid of activeEdges) {
      const em = this.edgeDomMap.get(eid);
      if (em) {
        activeNodes.add(em.edge.source_node);
        activeNodes.add(em.edge.target_node);
      }
    }
    this.setHighlightClasses(activeNodes, activeEdges);
  }

  private setHighlightClasses(activeNodes: Set<string>, activeEdges: Set<string>): void {
    for (const [id, meta] of this.nodeDomMap.entries()) {
      const hit = activeNodes.has(id);
      meta.el.classList.toggle("is-hover-hl", hit);
      meta.el.classList.toggle("is-hover-dim", !hit);
    }
    for (const [id, meta] of this.edgeDomMap.entries()) {
      const hit = activeEdges.has(id);
      meta.groupEl.classList.toggle("is-hover-hl", hit);
      meta.groupEl.classList.toggle("is-hover-dim", !hit);
      meta.labelEl?.classList.toggle("is-hover-hl", hit);
      meta.labelEl?.classList.toggle("is-hover-dim", !hit);
    }
  }

  private clearHoverHighlight(): void {
    for (const meta of this.nodeDomMap.values()) {
      meta.el.classList.remove("is-hover-hl", "is-hover-dim");
    }
    for (const meta of this.edgeDomMap.values()) {
      meta.groupEl.classList.remove("is-hover-hl", "is-hover-dim");
      meta.labelEl?.classList.remove("is-hover-hl", "is-hover-dim");
    }
  }

  private clearSelection(): void {
    this.selectedKey = null;
    for (const meta of this.nodeDomMap.values()) {
      meta.el.classList.remove("is-selected");
    }
    for (const meta of this.edgeDomMap.values()) {
      meta.groupEl.classList.remove("is-selected");
      meta.labelEl?.classList.remove("is-selected");
    }
  }

  public toggleArrayGroup(arrayGroup: string): void {
    if (!arrayGroup) return;
    if (this.expandedArrays.has(arrayGroup)) {
      this.expandedArrays.delete(arrayGroup);
    } else {
      this.expandedArrays.add(arrayGroup);
    }
    if (this.currentScope) {
      void this.renderScope(this.currentScope, { ...this.currentOptions, preserveTransform: true });
    }
  }

  private selectNode(node: SchematicNode): void {
    this.clearSelection();
    this.selectedKey = { kind: "node", id: node.id };
    const meta = this.nodeDomMap.get(node.id);
    meta?.el.classList.add("is-selected");

    const scopeId = this.currentScope?.scope_id || "";
    const hazSuffix =
      node.hazards && node.hazards.length > 0
        ? ` | ! ${node.hazards.map((h) => h.message).join("; ")}`
        : "";
    const covSuffix = typeof node.cov_pct === "number" ? ` | Cov ${node.cov_pct.toFixed(0)}%` : "";
    this.callbacks.onSelect({
      kind: "node",
      scopeId,
      nodeId: node.id,
      label: node.label,
      subtitle: `${node.subtitle || node.node_type}${covSuffix}${hazSuffix}`,
      targetScopeId: node.target_scope_id,
      filePath: node.file_path,
      line: node.line,
      covPct: node.cov_pct,
      hazardsCount: node.hazards?.length || 0,
      hasFsm: Boolean(node.fsm_graph),
      hasCluster: Boolean(node.cluster_members && node.cluster_members.length > 0),
      hasArrayMembers: Boolean(node.array_group),
      nodeRef: node,
    });
  }

  private selectEdge(edge: SchematicEdge): void {
    this.clearSelection();
    this.selectedKey = { kind: "edge", id: edge.id };
    const netKey = edge.instance_path || edge.net_name;
    const sameNetIds = this.edgesByNetKey.get(netKey) || [edge.id];
    for (const eid of sameNetIds) {
      const em = this.edgeDomMap.get(eid);
      em?.groupEl.classList.add("is-selected");
      em?.labelEl?.classList.add("is-selected");
    }

    const liveVal = edge.instance_path
      ? this.currentOptions.liveValues[edge.instance_path]
      : undefined;
    const cdcText = edge.is_cdc
      ? ` | CDC ${edge.src_clock || "?"} -> ${edge.dst_clock || "?"}`
      : "";
    this.callbacks.onSelect({
      kind: "edge",
      scopeId: this.currentScope?.scope_id || "",
      nodeId: edge.source_node,
      label: edge.net_name,
      subtitle: `${edge.kind}${edge.width > 1 ? ` [${edge.width - 1}:0]` : ""} (${edge.toggle_count} toggles)${cdcText}`,
      instancePath: edge.instance_path,
      signalKind: edge.kind,
      toggleCount: edge.toggle_count,
      width: edge.width,
      liveValue: liveVal,
    });
  }

  private selectPin(node: SchematicNode, pin: SchematicPin): void {
    this.clearSelection();
    this.selectedKey = { kind: "pin", id: pin.port_id };
    this.nodeDomMap.get(node.id)?.el.classList.add("is-selected");
    const liveVal = pin.instance_path
      ? this.currentOptions.liveValues[pin.instance_path]
      : undefined;
    const bundleMembers = this.collapsedPortMembers.get(`${node.id}|${pin.port_id}`);
    const extraInfo = bundleMembers
      ? `bundle: ${bundleMembers.slice(0, 4).join(", ")}${bundleMembers.length > 4 ? ", ..." : ""}`
      : pin.tie_off
      ? `tie=${pin.tie_off}`
      : `${pin.direction} ${pin.kind} [${pin.width}b] (${pin.toggle_count} toggles)`;

    this.callbacks.onSelect({
      kind: "pin",
      scopeId: this.currentScope?.scope_id || "",
      nodeId: node.id,
      label: `${node.label}.${pin.name}`,
      subtitle: extraInfo,
      instancePath: pin.instance_path,
      signalKind: pin.kind,
      toggleCount: pin.toggle_count,
      width: pin.width,
      filePath: pin.file_path || node.file_path,
      line: pin.line || node.line,
      liveValue: liveVal,
    });
  }

  private bindViewportEvents(): void {
    this.container.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      this.hideContextMenu();
      this.isPanning = true;
      this.panStartX = ev.clientX;
      this.panStartY = ev.clientY;
      this.panOrigX = this.tx;
      this.panOrigY = this.ty;
      this.container.classList.add("is-panning");
    });

    this.winMouseMoveHandler = (ev: MouseEvent) => {
      if (this.mmDragging && this.mmPanHandler) {
        this.mmPanHandler(ev);
      }
      if (!this.isPanning) return;
      this.tx = this.panOrigX + (ev.clientX - this.panStartX);
      this.ty = this.panOrigY + (ev.clientY - this.panStartY);
      this.applyTransform();
    };
    this.winMouseUpHandler = () => {
      this.mmDragging = false;
      if (!this.isPanning) return;
      this.isPanning = false;
      this.container.classList.remove("is-panning");
    };
    window.addEventListener("mousemove", this.winMouseMoveHandler);
    window.addEventListener("mouseup", this.winMouseUpHandler);

    this.container.addEventListener(
      "wheel",
      (ev) => {
        if (!this.viewportG) return;
        ev.preventDefault();
        const rect = this.container.getBoundingClientRect();
        const mx = ev.clientX - rect.left;
        const my = ev.clientY - rect.top;
        const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
        this.zoomAround(mx, my, factor);
      },
      { passive: false }
    );

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        if (
          this.pendingFit &&
          this.container.clientWidth >= 20 &&
          this.container.clientHeight >= 20
        ) {
          this.fitView();
        } else {
          this.updateMinimapViewport();
        }
      });
      this.resizeObserver.observe(this.container);
    }
  }

  private zoomAtCenter(factor: number): void {
    const cx = this.container.clientWidth * 0.5 || 200;
    const cy = this.container.clientHeight * 0.5 || 150;
    this.zoomAround(cx, cy, factor);
  }

  private zoomAround(vx: number, vy: number, factor: number): void {
    const nextScale = Math.max(0.1, Math.min(3.5, this.scale * factor));
    const ratio = nextScale / this.scale;
    this.tx = vx - (vx - this.tx) * ratio;
    this.ty = vy - (vy - this.ty) * ratio;
    this.scale = nextScale;
    this.applyTransform();
  }

  private applyTransform(): void {
    if (!this.viewportG) return;
    this.viewportG.setAttribute(
      "transform",
      `translate(${this.tx.toFixed(1)}, ${this.ty.toFixed(1)}) scale(${this.scale.toFixed(3)})`
    );
    this.updateLodState();
    this.updateMinimapViewport();
  }

  public getActiveScopeId(): string {
    return this.currentScope?.scope_id || "schematic";
  }

  public exportSvgMarkup(): string | null {
    if (!this.svg || !this.viewportG) return null;
    const palette = resolveThemePalette();
    const pad = 28;
    const w = Math.ceil(this.graphWidth + pad * 2);
    const h = Math.ceil(this.graphHeight + pad * 2);

    const clone = this.svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("xmlns", SVG_NS);
    clone.setAttribute("width", String(w));
    clone.setAttribute("height", String(h));
    clone.setAttribute("viewBox", `0 0 ${w} ${h}`);

    const vp = clone.querySelector(".schematic-viewport-g");
    if (vp) {
      vp.setAttribute("transform", `translate(${pad}, ${pad}) scale(1)`);
    }

    const bgRect = document.createElementNS(SVG_NS, "rect");
    bgRect.setAttribute("x", "0");
    bgRect.setAttribute("y", "0");
    bgRect.setAttribute("width", String(w));
    bgRect.setAttribute("height", String(h));
    bgRect.setAttribute("fill", palette.bg);
    clone.insertBefore(bgRect, clone.firstChild);

    const styleEl = document.createElementNS(SVG_NS, "style");
    styleEl.textContent = palette.isLight
      ? `
      .schem-node-rect { fill: #ffffff; stroke: #cbd5e1; stroke-width: 1.25; }
      .node-type-port_in .schem-node-rect { fill: #f0fdfa; stroke: #0d9488; }
      .node-type-port_out .schem-node-rect { fill: #faf5ff; stroke: #9333ea; }
      .node-type-submodule .schem-node-rect { fill: #eff6ff; stroke: #2563eb; stroke-width: 1.5; }
      .node-type-interface .schem-node-rect { fill: #f0fdfa; stroke: #0f766e; stroke-width: 1.4; stroke-dasharray: 5 3; }
      .node-type-fsm .schem-node-rect { fill: #faf5ff; stroke: #9333ea; }
      .node-type-always_ff .schem-node-rect { fill: #eff6ff; stroke: #1d4ed8; }
      .node-type-always_comb .schem-node-rect { fill: #fffbeb; stroke: #d97706; }
      .node-type-always_mux .schem-node-rect { fill: #fef3c7; stroke: #d97706; }
      .node-type-always_latch .schem-node-rect { fill: #fef2f2; stroke: #dc2626; }
      .node-type-logic_cluster .schem-node-rect { fill: #f5f3ff; stroke: #6d28d9; }
      .node-type-cont_assign .schem-node-rect { fill: #f8fafc; stroke: #64748b; }
      .schem-node.node-cov-hi .schem-node-rect { stroke: #16a34a; stroke-width: 1.9; fill: #f0fdf4; }
      .schem-node.node-cov-mid .schem-node-rect { stroke: #d97706; stroke-width: 1.9; fill: #fffbeb; }
      .schem-node.node-cov-low .schem-node-rect { stroke: #dc2626; stroke-width: 1.9; fill: #fef2f2; }
      .schem-node.node-diff-added .schem-node-rect { stroke: #10b981; stroke-width: 2.1; fill: #ecfdf5; }
      .schem-node.node-diff-modified .schem-node-rect { stroke: #f59e0b; stroke-width: 2.1; fill: #fffbeb; }
      .schem-node.node-has-hazard .schem-node-rect { stroke-dasharray: 4 2; }
      .schem-edge.edge-cdc { stroke: #ea580c; stroke-dasharray: 5 3; }
      .schem-node-header { fill: rgba(15,23,42,0.045); }
      .schem-node-badge-text { font-family: monospace; font-size: 8.5px; font-weight: 700; }
      .schem-node-title { fill: #0f172a; font-family: sans-serif; font-size: 11px; font-weight: 600; }
      .schem-node-subtitle { fill: #475569; font-family: sans-serif; font-size: 9px; }
      .schem-pin-label { fill: #334155; font-family: monospace; font-size: 9.5px; }
      .schem-wire-label-bg { fill: rgba(255, 255, 255, 0.94); stroke: rgba(100, 116, 139, 0.35); stroke-width: 0.7; }
      .schem-wire-label-text { fill: #1e293b; font-family: monospace; font-size: 9px; }
      .schem-wire-live-span { fill: #047857; font-weight: 700; }
      .schem-live-pill-bg { fill: rgba(209, 250, 229, 0.95); stroke: rgba(5, 150, 105, 0.55); stroke-width: 0.8; }
      .schem-live-pill-text { fill: #065f46; font-family: monospace; font-size: 8.8px; font-weight: 700; }
    `
      : `
      .schem-node-rect { fill: #1b2230; stroke: #3b475e; stroke-width: 1.25; }
      .node-type-port_in .schem-node-rect { fill: #14262b; stroke: #2c7a7b; }
      .node-type-port_out .schem-node-rect { fill: #261a2b; stroke: #8b5cf6; }
      .node-type-submodule .schem-node-rect { fill: #182538; stroke: #4b7bec; stroke-width: 1.5; }
      .node-type-interface .schem-node-rect { fill: #122929; stroke: #2dd4bf; stroke-width: 1.4; stroke-dasharray: 5 3; }
      .node-type-fsm .schem-node-rect { fill: #271b30; stroke: #c586c0; }
      .node-type-always_ff .schem-node-rect { fill: #1a2433; stroke: #569cd6; }
      .node-type-always_comb .schem-node-rect { fill: #292418; stroke: #d7ba7d; }
      .node-type-always_mux .schem-node-rect { fill: #2e2214; stroke: #f59e0b; }
      .node-type-always_latch .schem-node-rect { fill: #33191d; stroke: #f87171; }
      .node-type-logic_cluster .schem-node-rect { fill: #221d36; stroke: #a78bfa; }
      .node-type-cont_assign .schem-node-rect { fill: #1c222b; stroke: #64748b; }
      .schem-node.node-cov-hi .schem-node-rect { stroke: #22c55e; stroke-width: 1.9; fill: #12291c; }
      .schem-node.node-cov-mid .schem-node-rect { stroke: #f59e0b; stroke-width: 1.9; fill: #292211; }
      .schem-node.node-cov-low .schem-node-rect { stroke: #ef4444; stroke-width: 1.9; fill: #2b1416; }
      .schem-node.node-diff-added .schem-node-rect { stroke: #10b981; stroke-width: 2.1; fill: #0d2b22; }
      .schem-node.node-diff-modified .schem-node-rect { stroke: #f59e0b; stroke-width: 2.1; fill: #2b210d; }
      .schem-node.node-has-hazard .schem-node-rect { stroke-dasharray: 4 2; }
      .schem-edge.edge-cdc { stroke: #f97316; stroke-dasharray: 5 3; }
      .schem-node-header { fill: rgba(255,255,255,0.04); }
      .schem-node-badge-text { font-family: monospace; font-size: 8.5px; font-weight: 700; }
      .schem-node-title { fill: #e2e8f0; font-family: sans-serif; font-size: 11px; font-weight: 600; }
      .schem-node-subtitle { fill: #94a3b8; font-family: sans-serif; font-size: 9px; }
      .schem-pin-label { fill: #cbd5e1; font-family: monospace; font-size: 9.5px; }
      .schem-wire-label-bg { fill: rgba(15, 20, 29, 0.92); stroke: rgba(148, 163, 184, 0.3); stroke-width: 0.7; }
      .schem-wire-label-text { fill: #cbd5e1; font-family: monospace; font-size: 9px; }
      .schem-wire-live-span { fill: #4ec9b0; font-weight: 700; }
      .schem-live-pill-bg { fill: rgba(13, 45, 42, 0.92); stroke: rgba(78, 201, 176, 0.65); stroke-width: 0.8; }
      .schem-live-pill-text { fill: #6ee7b7; font-family: monospace; font-size: 8.8px; font-weight: 700; }
    `;
    const defs = clone.querySelector("defs");
    if (defs && defs.nextSibling) {
      clone.insertBefore(styleEl, defs.nextSibling);
    } else {
      clone.insertBefore(styleEl, bgRect.nextSibling);
    }

    return new XMLSerializer().serializeToString(clone);
  }

  public async exportPngDataUrl(pixelScale = 2): Promise<string | null> {
    const svgMarkup = this.exportSvgMarkup();
    if (!svgMarkup) return null;
    const palette = resolveThemePalette();
    const pad = 28;
    const w = Math.ceil(this.graphWidth + pad * 2);
    const h = Math.ceil(this.graphHeight + pad * 2);

    const blob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
    const blobUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("SVG rasterization failed"));
        el.src = blobUrl;
      });
      const canvas = document.createElement("canvas");
      canvas.width = Math.min(4096, Math.max(200, w * pixelScale));
      canvas.height = Math.min(4096, Math.max(200, h * pixelScale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.fillStyle = palette.bg;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png");
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  public async layoutFsmGraph(fsmGraph: FsmGraph): Promise<ElkGraphLayout | null> {
    const states = fsmGraph?.states || [];
    if (states.length === 0) return null;
    const elk = await this.ensureElk();
    const stateSet = new Set(states.map((s) => s.name));
    const children = states.map((st) => {
      const visits = fsmGraph.state_visits?.[st.name]?.count ?? 0;
      const titleLen = Math.max(st.name.length, (st.encoding || "").length + (visits > 0 ? 5 : 0));
      const w = Math.max(94, Math.min(188, titleLen * 6.8 + 26));
      const h = visits > 0 || st.encoding ? 46 : 34;
      return { id: `st_${st.name}`, width: w, height: h };
    });

    const edges: Array<Record<string, unknown>> = [];
    (fsmGraph.transitions || []).forEach((tr, idx) => {
      if (tr.is_reset || tr.from_state === "RESET") return;
      if (!stateSet.has(tr.from_state) || !stateSet.has(tr.to_state)) return;
      if (tr.from_state === tr.to_state) return;
      edges.push({
        id: `tr_${idx}`,
        sources: [`st_${tr.from_state}`],
        targets: [`st_${tr.to_state}`],
      });
    });

    const graph = {
      id: `fsm_${fsmGraph.state_var}`,
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "RIGHT",
        "elk.edgeRouting": "ORTHOGONAL",
        "elk.spacing.nodeNode": "34",
        "elk.layered.spacing.nodeNodeBetweenLayers": "68",
        "elk.spacing.edgeEdge": "14",
        "elk.padding": "[top=22,left=22,bottom=22,right=22]",
      },
      children,
      edges,
    };
    return elk.layout(graph);
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
}
