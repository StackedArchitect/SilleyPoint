import ELK from "elkjs/lib/elk.bundled.js";

export interface SchematicPin {
  port_id: string;
  name: string;
  direction: "in" | "out" | "inout";
  width: number;
  kind: "clock" | "reset" | "control" | "bus" | "wire";
  instance_path: string;
  toggle_count: number;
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
    | "cont_assign"
    | "fsm";
  target_scope_id: string | null;
  file_path: string;
  line: number;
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
  nodes: SchematicNode[];
  edges: SchematicEdge[];
  structural_nodes?: SchematicNode[];
  structural_edges?: SchematicEdge[];
}

export type SchematicMode = "detailed" | "structural";

export interface SchematicSelection {
  kind: "node" | "edge" | "pin";
  scopeId: string;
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
}

export interface RenderOptions {
  mode: SchematicMode;
  hideClkRst: boolean;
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
  incidentEdgeIds: Set<string>;
}

interface EdgeDomMeta {
  edge: SchematicEdge;
  groupEl: SVGGElement;
  pathEl: SVGPathElement;
  hitEl: SVGPathElement;
  labelEl?: SVGGElement;
}

const SVG_NS = "http://www.w3.org/2000/svg";

const EDGE_COLOR_MAP: Record<string, string> = {
  clock: "#569cd6",
  reset: "#ce9178",
  fsm: "#c586c0",
  control: "#dcdcaa",
  bus: "#4ec9b0",
  wire: "#8a94a6",
};

const HEAT_COLORS = ["#5a6578", "#3b82f6", "#14b8a6", "#f59e0b", "#ef4444"];

const NODE_BADGE_MAP: Record<SchematicNode["node_type"], { tag: string; accent: string }> = {
  port_in: { tag: "IN", accent: "#4ec9b0" },
  port_out: { tag: "OUT", accent: "#c586c0" },
  submodule: { tag: "MOD", accent: "#569cd6" },
  interface: { tag: "IF", accent: "#2dd4bf" },
  always_ff: { tag: "FF", accent: "#569cd6" },
  always_comb: { tag: "COMB", accent: "#d7ba7d" },
  cont_assign: { tag: "ASG", accent: "#9cdcfe" },
  fsm: { tag: "FSM", accent: "#c586c0" },
};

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
    // Prefer middle horizontal segments over very first tiny stub
    const bonus = Math.abs(b.y - a.y) < 1 ? 12 : 0;
    if (len + bonus > bestLen) {
      bestLen = len + bonus;
      bestMid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
    }
  }
  return { x: bestMid.x, y: bestMid.y, segLen: bestLen };
}

export class SchematicController {
  private container: HTMLElement;
  private callbacks: ControllerCallbacks;
  private elk = new ELK();

  private svg: SVGSVGElement | null = null;
  private viewportG: SVGGElement | null = null;
  private edgesLayer: SVGGElement | null = null;
  private nodesLayer: SVGGElement | null = null;
  private labelsLayer: SVGGElement | null = null;

  private currentScope: SchematicScope | null = null;
  private currentOptions: RenderOptions = {
    mode: "detailed",
    hideClkRst: false,
    searchQuery: "",
    heatmap: false,
    showLiveValues: true,
    liveValues: {},
  };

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

  constructor(container: HTMLElement, callbacks: ControllerCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.bindViewportEvents();
  }

  public dispose(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  public clear(message = "Run Elaborate & Lint or Run Simulation to view the RTL schematic."): void {
    this.currentScope = null;
    this.nodeDomMap.clear();
    this.edgeDomMap.clear();
    this.edgesByNetKey.clear();
    this.selectedKey = null;
    this.svg = null;
    this.viewportG = null;
    this.container.innerHTML = `<div class="schematic-empty">${this.escapeHtml(message)}</div>`;
  }

  public zoomIn(): void {
    this.zoomAtCenter(1.2);
  }

  public zoomOut(): void {
    this.zoomAtCenter(1 / 1.2);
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
    this.scale = Math.max(0.18, Math.min(1.4, Math.min(sx, sy)));
    this.tx = (cw - this.graphWidth * this.scale) * 0.5;
    this.ty = Math.max(14, (ch - this.graphHeight * this.scale) * 0.5);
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
    const prevTransform = isSameScope && options.preserveTransform
      ? { tx: this.tx, ty: this.ty, scale: this.scale }
      : null;

    this.currentScope = scope;
    this.currentOptions = options;
    this.selectedKey = null;

    const baseNodes =
      options.mode === "structural" && Array.isArray(scope.structural_nodes) && scope.structural_nodes.length > 0
        ? scope.structural_nodes
        : scope.nodes || [];
    const baseEdges =
      options.mode === "structural" && Array.isArray(scope.structural_edges) && scope.structural_nodes && scope.structural_nodes.length > 0
        ? scope.structural_edges
        : scope.edges || [];

    const filtered = this.filterScope(baseNodes, baseEdges, options);
    if (filtered.nodes.length === 0) {
      this.clear("No schematic nodes match the current filter in this module.");
      return;
    }

    const elkGraph = this.buildElkGraph(scope.scope_id, filtered.nodes, filtered.edges);
    let layout: ElkGraphLayout;
    try {
      layout = (await this.elk.layout(elkGraph as unknown as Parameters<typeof this.elk.layout>[0])) as ElkGraphLayout;
    } catch (err) {
      if (seq !== this.renderSeq) return;
      this.clear(`Schematic layout error: ${String(err)}`);
      return;
    }
    if (seq !== this.renderSeq) return;

    this.mountSvg(scope, filtered.nodes, filtered.edges, layout, options);

    if (prevTransform && this.container.clientWidth >= 20 && this.container.clientHeight >= 20) {
      this.tx = prevTransform.tx;
      this.ty = prevTransform.ty;
      this.scale = prevTransform.scale;
      this.applyTransform();
    } else {
      this.fitView();
    }
  }

  private filterScope(
    rawNodes: SchematicNode[],
    rawEdges: SchematicEdge[],
    options: RenderOptions
  ): { nodes: SchematicNode[]; edges: SchematicEdge[] } {
    const q = (options.searchQuery || "").trim().toLowerCase();
    let edges = rawEdges.filter((e) => {
      if (options.hideClkRst && (e.kind === "clock" || e.kind === "reset")) {
        return false;
      }
      return true;
    });

    if (!q) {
      // Optionally prune clock/reset port nodes when hideClkRst is enabled cleanly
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
    const maxInChars = inPins.reduce((m, p) => Math.max(m, p.name.length + (p.width > 1 ? 5 : 0)), 0);
    const maxOutChars = outPins.reduce((m, p) => Math.max(m, p.name.length + (p.width > 1 ? 5 : 0)), 0);
    const headerChars = Math.max(node.label.length + 5, node.subtitle.length);

    if (isPort) {
      const width = Math.max(122, Math.min(230, headerChars * 7 + 30));
      const height = 34 + Math.max(0, maxPinRows - 1) * 16;
      return { width, height };
    }

    const pinRowSpan = (maxInChars + maxOutChars) * 6.5 + 48;
    const width = Math.max(168, Math.min(340, Math.max(headerChars * 7.1 + 32, pinRowSpan)));
    const height = 36 + maxPinRows * 17 + 10;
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
          y: 38 + idx * 17,
          width: 6,
          height: 6,
          layoutOptions: { "elk.port.side": "WEST", "elk.port.index": String(idx) },
        });
      });
      grouped.outs.forEach((p, idx) => {
        ports.push({
          id: p.port_id,
          x: dim.width - 6,
          y: 38 + idx * 17,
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
        "elk.layered.spacing.nodeNodeBetweenLayers": "84",
        "elk.spacing.nodeNode": "28",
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
    this.container.innerHTML = "";
    this.nodeDomMap.clear();
    this.edgeDomMap.clear();
    this.edgesByNetKey.clear();

    this.graphWidth = Math.max(200, layout.width || 600);
    this.graphHeight = Math.max(160, layout.height || 400);

    const svg = svgEl("svg", {
      class: "schematic-svg",
      width: "100%",
      height: "100%",
    });

    const defs = this.buildDefs();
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
      const heatTier = options.heatmap ? computeHeatTier(edge.toggle_count, maxToggle) : -1;
      const isDead = options.heatmap && edge.toggle_count === 0 && edge.kind !== "clock" && edge.kind !== "reset";
      const strokeColor = options.heatmap
        ? HEAT_COLORS[Math.max(0, Math.min(4, heatTier))]
        : EDGE_COLOR_MAP[edge.kind] || "#8a94a6";
      const strokeW = edge.width > 1 ? 2.4 : 1.45;

      const group = svgEl("g", {
        class: `schem-edge-group${isDead ? " is-dead" : ""}`,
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
        : `arrow-${edge.kind in EDGE_COLOR_MAP ? edge.kind : "wire"}`;

      const visPath = svgEl("path", {
        class: `schem-edge edge-${edge.kind}`,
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
      }
    }

    // 2. Render Nodes
    for (const ln of layout.children || []) {
      const node = nodeLookup.get(ln.id);
      const pos = layoutPosByNode.get(ln.id);
      if (!node || !pos) continue;

      const nodeMeta = this.createNodeGroup(node, pos.x, pos.y, pos.w, pos.h, maxToggle, options);
      this.nodesLayer.appendChild(nodeMeta.el);
      this.nodeDomMap.set(node.id, nodeMeta);
    }

    // Build O(1) incidence map
    for (const edge of edges) {
      const srcMeta = this.nodeDomMap.get(edge.source_node);
      if (srcMeta) srcMeta.incidentEdgeIds.add(edge.id);
      const dstMeta = this.nodeDomMap.get(edge.target_node);
      if (dstMeta) dstMeta.incidentEdgeIds.add(edge.id);
    }

    svg.addEventListener("click", () => {
      this.clearSelection();
      this.callbacks.onSelect(null);
    });

    this.svg = svg;
    this.viewportG = vp;
    this.container.appendChild(svg);
  }

  private buildDefs(): SVGDefsElement {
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

    for (const [k, color] of Object.entries(EDGE_COLOR_MAP)) {
      addMarker(`arrow-${k}`, color);
    }
    HEAT_COLORS.forEach((color, idx) => addMarker(`arrow-heat-${idx}`, color));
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
    const shortLabel = truncateText(labelText, 18);
    const liveVal = options.showLiveValues && edge.instance_path ? options.liveValues[edge.instance_path] : undefined;
    const fullText = liveVal ? `${shortLabel} = ${truncateText(liveVal, 10)}` : shortLabel;
    const boxW = Math.max(36, Math.min(180, fullText.length * 5.7 + 10));

    const g = svgEl("g", {
      class: "schem-wire-label-group",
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
    options: RenderOptions
  ): NodeDomMeta {
    const badge = NODE_BADGE_MAP[node.node_type] || NODE_BADGE_MAP.cont_assign;
    const maxPinToggle = node.pins.reduce((m, p) => Math.max(m, p.toggle_count || 0), 0);
    const heatTier = options.heatmap ? computeHeatTier(maxPinToggle, maxToggle) : 0;

    const g = svgEl("g", {
      class: `schem-node node-type-${node.node_type}${options.heatmap ? ` node-heat-${heatTier}` : ""}`,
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

    // Header band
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

    // Kind pill badge
    const badgeW = badge.tag.length * 6.5 + 10;
    const badgeRect = svgEl("rect", {
      x: 6,
      y: 5,
      width: badgeW,
      height: 15,
      rx: 3,
      fill: badge.accent,
      "fill-opacity": "0.18",
      stroke: badge.accent,
      "stroke-width": "0.9",
    });
    const badgeText = svgEl("text", {
      x: 6 + badgeW * 0.5,
      y: 15.5,
      "text-anchor": "middle",
      fill: badge.accent,
      class: "schem-node-badge-text",
    });
    badgeText.textContent = badge.tag;
    g.appendChild(badgeRect);
    g.appendChild(badgeText);

    const titleText = svgEl("text", {
      x: 12 + badgeW,
      y: 15.5,
      class: "schem-node-title",
    });
    titleText.textContent = truncateText(node.label, Math.floor((w - badgeW - 22) / 6.7));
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
      const py = 40 + idx * 17;
      const px = isOut ? w : 0;
      const pinColor = EDGE_COLOR_MAP[pin.kind] || "#8a94a6";

      const dot = svgEl("circle", {
        cx: px,
        cy: py,
        r: 3.3,
        fill: pinColor,
        class: "schem-pin-dot",
      });
      g.appendChild(dot);

      const labelStr = pin.width > 1 ? `${pin.name}[${pin.width}]` : pin.name;
      const lbl = svgEl("text", {
        x: isOut ? w - 8 : 8,
        y: py + 3.2,
        "text-anchor": isOut ? "end" : "start",
        class: "schem-pin-label",
      });
      lbl.textContent = truncateText(labelStr, 18);
      g.appendChild(lbl);

      // Live value tag next to pin
      const liveVal = options.showLiveValues && pin.instance_path ? options.liveValues[pin.instance_path] : undefined;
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

      // Pin hover/click hit zone
      const pinHit = svgEl("rect", {
        x: isOut ? Math.max(w * 0.5, w - 95) : 0,
        y: py - 8,
        width: Math.min(95, w * 0.55),
        height: 15,
        fill: "transparent",
        class: "schem-pin-hit",
      });
      pinHit.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.selectPin(node, pin);
      });
      pinHit.addEventListener("dblclick", (ev) => {
        ev.stopPropagation();
        if (pin.instance_path) {
          this.callbacks.onAddNet(pin.instance_path, pin.kind);
        }
      });
      g.appendChild(pinHit);
    };

    inPins.forEach((p, i) => drawPinRow(p, i, false));
    outPins.forEach((p, i) => drawPinRow(p, i, true));

    g.addEventListener("mouseenter", () => this.applyHoverHighlightForNode(node.id));
    g.addEventListener("mouseleave", () => this.clearHoverHighlight());
    g.addEventListener("click", (ev) => {
      ev.stopPropagation();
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

    return { node, el: g, incidentEdgeIds: new Set<string>() };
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

  private selectNode(node: SchematicNode): void {
    this.clearSelection();
    this.selectedKey = { kind: "node", id: node.id };
    const meta = this.nodeDomMap.get(node.id);
    meta?.el.classList.add("is-selected");

    const scopeId = this.currentScope?.scope_id || "";
    this.callbacks.onSelect({
      kind: "node",
      scopeId,
      label: node.label,
      subtitle: node.subtitle || node.node_type,
      targetScopeId: node.target_scope_id,
      filePath: node.file_path,
      line: node.line,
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

    const liveVal = edge.instance_path ? this.currentOptions.liveValues[edge.instance_path] : undefined;
    this.callbacks.onSelect({
      kind: "edge",
      scopeId: this.currentScope?.scope_id || "",
      label: edge.net_name,
      subtitle: `${edge.kind}${edge.width > 1 ? ` [${edge.width - 1}:0]` : ""} (${edge.toggle_count} toggles)`,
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
    const liveVal = pin.instance_path ? this.currentOptions.liveValues[pin.instance_path] : undefined;

    this.callbacks.onSelect({
      kind: "pin",
      scopeId: this.currentScope?.scope_id || "",
      label: `${node.label}.${pin.name}`,
      subtitle: `${pin.direction} ${pin.kind} [${pin.width}b] (${pin.toggle_count} toggles)`,
      instancePath: pin.instance_path,
      signalKind: pin.kind,
      toggleCount: pin.toggle_count,
      width: pin.width,
      filePath: node.file_path,
      line: node.line,
      liveValue: liveVal,
    });
  }

  private bindViewportEvents(): void {
    this.container.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      this.isPanning = true;
      this.panStartX = ev.clientX;
      this.panStartY = ev.clientY;
      this.panOrigX = this.tx;
      this.panOrigY = this.ty;
      this.container.classList.add("is-panning");
    });

    window.addEventListener("mousemove", (ev) => {
      if (!this.isPanning) return;
      this.tx = this.panOrigX + (ev.clientX - this.panStartX);
      this.ty = this.panOrigY + (ev.clientY - this.panStartY);
      this.applyTransform();
    });

    window.addEventListener("mouseup", () => {
      if (!this.isPanning) return;
      this.isPanning = false;
      this.container.classList.remove("is-panning");
    });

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
        if (this.pendingFit && this.container.clientWidth >= 20 && this.container.clientHeight >= 20) {
          this.fitView();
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
    const nextScale = Math.max(0.14, Math.min(3.5, this.scale * factor));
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
  }

  public getActiveScopeId(): string {
    return this.currentScope?.scope_id || "schematic";
  }

  public exportSvgMarkup(): string | null {
    if (!this.svg || !this.viewportG) return null;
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
    bgRect.setAttribute("fill", "#11151c");
    clone.insertBefore(bgRect, clone.firstChild);

    const styleEl = document.createElementNS(SVG_NS, "style");
    styleEl.textContent = `
      .schem-node-rect { fill: #1b2230; stroke: #3b475e; stroke-width: 1.25; }
      .node-type-port_in .schem-node-rect { fill: #14262b; stroke: #2c7a7b; }
      .node-type-port_out .schem-node-rect { fill: #261a2b; stroke: #8b5cf6; }
      .node-type-submodule .schem-node-rect { fill: #182538; stroke: #4b7bec; stroke-width: 1.5; }
      .node-type-interface .schem-node-rect { fill: #122929; stroke: #2dd4bf; stroke-width: 1.4; stroke-dasharray: 5 3; }
      .node-type-fsm .schem-node-rect { fill: #271b30; stroke: #c586c0; }
      .node-type-always_ff .schem-node-rect { fill: #1a2433; stroke: #569cd6; }
      .node-type-always_comb .schem-node-rect { fill: #292418; stroke: #d7ba7d; }
      .node-type-cont_assign .schem-node-rect { fill: #1c222b; stroke: #64748b; }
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
      ctx.fillStyle = "#11151c";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png");
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
}
