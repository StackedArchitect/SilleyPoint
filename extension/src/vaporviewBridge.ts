import * as fs from "fs";
import * as net from "net";
import * as path from "path";
import * as vscode from "vscode";
import { RelevantNet, VaporViewSyncInfo } from "./types";

interface WcpEndpoint {
  host: string;
  port: number;
}

interface WcpMessage {
  type: string;
  command?: string;
  event?: string;
  message?: string;
  ids?: number[];
  results?: Array<{ name: string; type: string; id: number }>;
  [key: string]: unknown;
}

interface VaporViewSavedRow {
  dataType: string;
  name?: string;
  scopePath?: string[];
  groupName?: string;
  collapseState?: number;
  children?: VaporViewSavedRow[];
  numberFormat?: string;
  colorIndex?: number;
  rowHeight?: number;
  verticalScale?: number;
  nameType?: string;
  customName?: string;
  renderType?: string;
  valueLinkEnable?: boolean;
  [key: string]: unknown;
}

interface VaporViewViewerState {
  extensionVersion?: string;
  fileName?: string;
  displayTimeUnit?: string;
  markerTime?: number | null;
  altMarkerTime?: number | null;
  displayedSignals?: VaporViewSavedRow[];
}

export interface VaporViewExtensionApi {
  onDidSetMarker?: vscode.Event<{ uri: string; time: number; units: string }>;
  onDidSelectSignal?: vscode.Event<{ uri: string; instancePath: string[]; netlistId: number[] }>;
  getOpenDocuments?: () => Promise<string[]>;
  getViewerState?: (args?: { uri?: string }) => Promise<VaporViewViewerState | undefined>;
  loadViewerState?: (args: { documentUri?: string; sessionFileUri: string }) => Promise<void>;
  getValuesAtTime?: (args: {
    uri?: string;
    time?: number;
    units?: string;
    instancePaths: string[];
  }) => Promise<Array<{ instancePath: string; value: string | string[] }>>;
  setMarker?: (args: {
    time: number;
    units?: string;
    markerType?: number;
    uri?: string;
  }) => Promise<void>;
}

export class WcpClient {
  private socket: net.Socket | null = null;
  private rxBuf: Buffer = Buffer.alloc(0);
  private pending: Array<{
    resolve: (msg: WcpMessage) => void;
    reject: (err: Error) => void;
  }> = [];
  private eventWaiters: Array<{
    event: string;
    resolve: (msg: WcpMessage) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  }> = [];

  public async connect(host: string, port: number, timeoutMs = 8000): Promise<WcpMessage> {
    await new Promise<void>((resolve, reject) => {
      const sock = net.createConnection({ host, port });
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`WCP connection timed out (${host}:${port})`));
      }, timeoutMs);

      sock.once("connect", () => {
        clearTimeout(timer);
        this.socket = sock;
        resolve();
      });
      sock.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });

      sock.on("data", (chunk: Buffer) => this.onData(chunk));
      sock.on("close", () => this.onClose(new Error("WCP socket closed")));
      sock.on("error", (err) => this.onClose(err));
    });

    return this.send({
      type: "greeting",
      version: "0",
      commands: ["waveforms_loaded", "cursor_set"],
    });
  }

  public send(payload: Record<string, unknown>, timeoutMs = 20000): Promise<WcpMessage> {
    if (!this.socket || this.socket.destroyed) {
      return Promise.reject(new Error("WCP socket is not connected"));
    }
    return new Promise<WcpMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.pending.findIndex((p) => p.resolve === wrappedResolve);
        if (idx >= 0) this.pending.splice(idx, 1);
        reject(new Error(`WCP command timed out: ${String(payload.command || payload.type)}`));
      }, timeoutMs);

      const wrappedResolve = (msg: WcpMessage) => {
        clearTimeout(timer);
        if (msg.type === "error") {
          reject(new Error(msg.message || "WCP error"));
        } else {
          resolve(msg);
        }
      };
      const wrappedReject = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };

      this.pending.push({ resolve: wrappedResolve, reject: wrappedReject });
      const frame = Buffer.concat([
        Buffer.from(JSON.stringify(payload), "utf8"),
        Buffer.from([0]),
      ]);
      this.socket!.write(frame);
    });
  }

  public command(name: string, args: Record<string, unknown> = {}, timeoutMs = 20000): Promise<WcpMessage> {
    return this.send({ type: "command", command: name, ...args }, timeoutMs);
  }

  public close(): void {
    if (this.socket && !this.socket.destroyed) {
      this.socket.end();
      this.socket.destroy();
    }
    this.socket = null;
  }

  private onData(chunk: Buffer): void {
    this.rxBuf = Buffer.concat([this.rxBuf, chunk]);
    while (true) {
      const zeroIdx = this.rxBuf.indexOf(0);
      if (zeroIdx === -1) break;
      const frameBytes = this.rxBuf.subarray(0, zeroIdx);
      this.rxBuf = this.rxBuf.subarray(zeroIdx + 1);
      if (frameBytes.length === 0) continue;

      let msg: WcpMessage;
      try {
        msg = JSON.parse(frameBytes.toString("utf8")) as WcpMessage;
      } catch {
        continue;
      }

      if (msg.type === "event") {
        const idx = this.eventWaiters.findIndex((w) => w.event === msg.event);
        if (idx >= 0) {
          const [waiter] = this.eventWaiters.splice(idx, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(msg);
        }
        continue;
      }

      const next = this.pending.shift();
      if (next) {
        next.resolve(msg);
      }
    }
  }

  private onClose(err: Error): void {
    while (this.pending.length > 0) {
      this.pending.shift()?.reject(err);
    }
    while (this.eventWaiters.length > 0) {
      const w = this.eventWaiters.shift()!;
      clearTimeout(w.timer);
      w.reject(err);
    }
  }
}

const VALID_WCP_COLORS = new Set([
  "green",
  "orange",
  "blue",
  "purple",
  "custom1",
  "custom2",
  "custom3",
  "custom4",
]);

function colorToIndex(color: string): number {
  switch (color) {
    case "green":
      return 0;
    case "orange":
      return 1;
    case "blue":
      return 2;
    case "purple":
      return 3;
    case "custom1":
      return 4;
    case "custom2":
      return 5;
    case "custom3":
      return 6;
    case "custom4":
      return 7;
    default:
      return 4;
  }
}

export async function getVaporViewApi(): Promise<VaporViewExtensionApi | undefined> {
  const ext = vscode.extensions.getExtension<VaporViewExtensionApi>("Lramseyer.vaporview");
  if (!ext) {
    return undefined;
  }
  if (!ext.isActive) {
    await ext.activate();
  }
  return ext.exports;
}

function isWaveformOpenInTabs(filePath: string): vscode.ViewColumn | undefined {
  const targetNorm = path.normalize(filePath).toLowerCase();
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      const input = tab.input as { uri?: vscode.Uri } | undefined;
      if (input?.uri && path.normalize(input.uri.fsPath).toLowerCase() === targetNorm) {
        return group.viewColumn;
      }
    }
  }
  return undefined;
}

function flattenSessionPaths(rows: VaporViewSavedRow[] | undefined, out = new Set<string>()): Set<string> {
  for (const row of rows || []) {
    if (row.dataType === "signal-group") {
      flattenSessionPaths(row.children, out);
    } else if (row.dataType === "netlist-variable" && row.name) {
      const p = [...(row.scopePath || []), row.name].join(".");
      out.add(p);
    }
  }
  return out;
}

function extractManualRows(
  previousState: VaporViewViewerState | undefined,
  autoPaths: Set<string>
): VaporViewSavedRow[] {
  if (!previousState?.displayedSignals) {
    return [];
  }
  const manual: VaporViewSavedRow[] = [];
  const collect = (rows: VaporViewSavedRow[], inPinnedGroup: boolean) => {
    for (const r of rows) {
      if (r.dataType === "signal-group") {
        const isPinned = r.groupName === "Pinned / Manual" || inPinnedGroup;
        collect(r.children || [], isPinned);
      } else if (r.dataType === "netlist-variable" && r.name) {
        const full = [...(r.scopePath || []), r.name].join(".");
        if (inPinnedGroup || !autoPaths.has(full)) {
          manual.push({
            ...r,
            netlistId: undefined,
          });
        }
      } else if (r.dataType === "custom-variable") {
        manual.push(r);
      }
    }
  };
  collect(previousState.displayedSignals, false);

  const dedup = new Map<string, VaporViewSavedRow>();
  for (const m of manual) {
    const k =
      m.dataType === "netlist-variable"
        ? `var:${[...(m.scopePath || []), m.name].join(".")}`
        : `custom:${m.customName || Math.random()}`;
    if (!dedup.has(k)) {
      dedup.set(k, m);
    }
  }
  return Array.from(dedup.values());
}

function mapRadixFormat(radix: RelevantNet["radix"] | undefined, width: number): string {
  switch (radix) {
    case "hex":
      return "hexadecimal";
    case "bin":
      return "binary";
    case "dec":
      return "decimal";
    case "signed":
      return "signed";
    default:
      return width > 1 ? "hexadecimal" : "binary";
  }
}

export function buildSessionFromRelevantNets(
  waveformPath: string,
  topModule: string,
  relevantNets: RelevantNet[],
  displayTimeUnit = "ns",
  pinnedWatchlist: string[] = []
): VaporViewViewerState {
  const watchSet = new Set(pinnedWatchlist);
  const selected = relevantNets.filter((n) => n.selected || watchSet.has(n.instance_path));
  const byGroup = new Map<string, VaporViewSavedRow[]>();
  const addedPaths = new Set<string>();

  for (const n of selected) {
    addedPaths.add(n.instance_path);
    const isWatch = watchSet.has(n.instance_path) && !n.selected;
    const grp = isWatch
      ? "watch"
      : n.role_group ||
        (n.category === "clock" || n.category === "reset"
          ? "clocks"
          : n.category === "primary_io"
          ? "top_ports"
          : n.category === "fsm" || n.category === "control"
          ? "fsm_ctrl"
          : "submodules");
    const arr = byGroup.get(grp) || [];
    const customName =
      n.name.startsWith("[") && n.scope_path.length > 0
        ? `${n.scope_path[n.scope_path.length - 1]}${n.name}`
        : "";
    arr.push({
      dataType: "netlist-variable",
      name: n.name,
      scopePath: n.scope_path,
      numberFormat: mapRadixFormat(n.radix, n.width),
      colorIndex: colorToIndex(n.color),
      rowHeight: 1,
      verticalScale: 1,
      nameType: customName
        ? "custom"
        : grp === "clocks" || grp === "top_ports"
        ? "signalName"
        : "fullPath",
      customName,
      renderType: "multiBit",
      valueLinkEnable: false,
    });
    byGroup.set(grp, arr);
  }

  for (const wp of pinnedWatchlist) {
    if (addedPaths.has(wp) || !wp.includes(".")) continue;
    const segs = wp.split(".");
    const sig = segs.pop() || wp;
    const arr = byGroup.get("watch") || [];
    arr.push({
      dataType: "netlist-variable",
      name: sig,
      scopePath: segs,
      numberFormat: "hexadecimal",
      colorIndex: colorToIndex("purple"),
      rowHeight: 1,
      verticalScale: 1,
      nameType: "fullPath",
      customName: "",
      renderType: "multiBit",
      valueLinkEnable: false,
    });
    byGroup.set("watch", arr);
  }

  const labelMap: Array<[string, string]> = [
    ["clocks", "Clocks & Resets"],
    ["top_ports", topModule ? `Top Module (${topModule})` : "Top Module Ports"],
    ["watch", "Watch List"],
    ["fsm_ctrl", "FSM & Control"],
    ["submodules", "Submodules & Interfaces"],
    ["internal", "Relevant Internals"],
  ];

  const displayedSignals: VaporViewSavedRow[] = [];
  for (const [k, label] of labelMap) {
    const children = byGroup.get(k);
    if (children && children.length > 0) {
      displayedSignals.push({
        dataType: "signal-group",
        groupName: label,
        collapseState: 2,
        children,
      });
    }
  }

  return {
    extensionVersion: "1.6.1",
    fileName: waveformPath,
    displayTimeUnit,
    displayedSignals,
  };
}

export interface PopulateOptions {
  waveformPath: string;
  sessionFilePath?: string;
  topModule?: string;
  relevantNets: RelevantNet[];
  autoPopulate: boolean;
  preserveCustomNets: boolean;
  forcePopulate?: boolean;
  pinnedWatchlist?: string[];
}

function normalizeVaporViewTimeUnit(rawUnit: string | undefined): string {
  const lower = (rawUnit || "").trim().toLowerCase();
  if (!lower) return "ns";
  for (const [pat, unit] of [
    ["femto", "fs"],
    ["pico", "ps"],
    ["nano", "ns"],
    ["micro", "us"],
    ["milli", "ms"],
  ] as const) {
    if (lower.includes(pat)) return unit;
  }
  if (["fs", "ps", "ns", "us", "ms", "s"].includes(lower)) {
    return lower;
  }
  return "ns";
}

function buildWcpPathCandidates(items: string[]): string[][] {
  const primary = Array.from(new Set(items.filter(Boolean)));
  const stripped = Array.from(
    new Set(primary.map((p) => p.replace(/^TOP\./, "")).filter(Boolean))
  );
  const withTop = Array.from(
    new Set(primary.map((p) => (p.startsWith("TOP.") ? p : `TOP.${p}`)).filter(Boolean))
  );
  const batches: string[][] = [primary];
  if (stripped.join("|") !== primary.join("|")) batches.push(stripped);
  if (withTop.join("|") !== primary.join("|")) batches.push(withTop);
  return batches;
}

export async function openAndPopulateVaporView(opts: PopulateOptions): Promise<VaporViewSyncInfo> {
  if (!fs.existsSync(opts.waveformPath)) {
    return {
      status: "failed",
      addedCount: 0,
      preservedCount: 0,
      message: `Waveform file not found: ${opts.waveformPath}`,
    };
  }

  const vvApi = await getVaporViewApi();
  if (!vvApi) {
    const uri = vscode.Uri.file(opts.waveformPath);
    await vscode.commands.executeCommand("vscode.open", uri, { viewColumn: vscode.ViewColumn.Beside });
    return {
      status: "failed",
      addedCount: 0,
      preservedCount: 0,
      message: "VaporView extension (Lramseyer.vaporview) is not installed. Opened raw file.",
    };
  }

  const uri = vscode.Uri.file(opts.waveformPath);
  const uriStr = uri.toString();
  const existingCol = isWaveformOpenInTabs(opts.waveformPath);
  const openDocs = (await vvApi.getOpenDocuments?.().catch(() => [])) || [];
  const wasLoaded =
    existingCol !== undefined ||
    openDocs.some((d) => d.toLowerCase() === uriStr.toLowerCase());

  // 1. Capture manual/pinned user signals BEFORE reload if document is already open
  let prevState: VaporViewViewerState | undefined;
  if (wasLoaded && opts.preserveCustomNets) {
    try {
      prevState = await vvApi.getViewerState?.({ uri: uriStr });
    } catch {
      prevState = undefined;
    }
  }

  // 2. Open & focus the VaporView tab reliably so `activeDocument` matches for reloadFile
  const targetCol = existingCol ?? vscode.ViewColumn.Beside;
  try {
    await vscode.commands.executeCommand("vscode.openWith", uri, "vaporview.waveformViewer", {
      viewColumn: targetCol,
      preserveFocus: false,
    });
  } catch {
    await vscode.commands.executeCommand("vscode.open", uri, {
      viewColumn: targetCol,
      preserveFocus: false,
    });
  }

  // Give VS Code panel focus a moment to settle so VaporView registers activeDocument
  await new Promise((r) => setTimeout(r, wasLoaded ? 180 : 220));

  if (wasLoaded) {
    try {
      await vscode.commands.executeCommand("vaporview.reloadFile", uri);
      await new Promise((r) => setTimeout(r, 260));
    } catch {
      // Ignore if reloadFile rejects; wcp.openWaveform below awaits webview initialization
    }
  }

  // 3. Await VaporView's webview initialization & start per-document WCP endpoint
  let endpoint: WcpEndpoint | undefined;
  for (let attempt = 0; attempt < 2 && !endpoint?.port; attempt++) {
    try {
      endpoint = await vscode.commands.executeCommand<WcpEndpoint>("vaporview.wcp.openWaveform", uri);
    } catch {
      endpoint = undefined;
    }
    if (!endpoint?.port && attempt === 0) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  const selectedNets = opts.relevantNets.filter((n) => n.selected);
  if (!opts.autoPopulate && !opts.forcePopulate) {
    return {
      status: "skipped",
      addedCount: 0,
      preservedCount: 0,
      message: "Opened waveform in VaporView (auto-populate disabled).",
    };
  }

  // 4. Build merged grouped session JSON honoring user net selection, radix & Watch List
  let fileTimeUnit = "ns";
  let fileSessionObj: VaporViewViewerState | undefined;
  if (opts.sessionFilePath && fs.existsSync(opts.sessionFilePath)) {
    try {
      fileSessionObj = JSON.parse(fs.readFileSync(opts.sessionFilePath, "utf-8")) as VaporViewViewerState;
      if (fileSessionObj.displayTimeUnit) {
        fileTimeUnit = normalizeVaporViewTimeUnit(fileSessionObj.displayTimeUnit);
      }
    } catch {
      fileSessionObj = undefined;
    }
  }
  let sessionObj: VaporViewViewerState;
  if (opts.relevantNets.length > 0 || (opts.pinnedWatchlist && opts.pinnedWatchlist.length > 0)) {
    const netsToUse =
      selectedNets.length > 0 || (opts.pinnedWatchlist && opts.pinnedWatchlist.length > 0)
        ? opts.relevantNets
        : opts.relevantNets.slice(0, 24).map((n) => ({ ...n, selected: true }));
    sessionObj = buildSessionFromRelevantNets(
      uri.fsPath,
      opts.topModule || "",
      netsToUse,
      fileTimeUnit,
      opts.pinnedWatchlist || []
    );
  } else if (fileSessionObj && fileSessionObj.displayedSignals && fileSessionObj.displayedSignals.length > 0) {
    sessionObj = fileSessionObj;
    sessionObj.fileName = uri.fsPath;
    sessionObj.displayTimeUnit = fileTimeUnit;
  } else {
    sessionObj = buildSessionFromRelevantNets(uri.fsPath, opts.topModule || "", [], fileTimeUnit);
  }

  const autoPaths = flattenSessionPaths(sessionObj.displayedSignals);
  const manualRows = opts.preserveCustomNets ? extractManualRows(prevState, autoPaths) : [];
  if (manualRows.length > 0) {
    sessionObj.displayedSignals = sessionObj.displayedSignals || [];
    sessionObj.displayedSignals.push({
      dataType: "signal-group",
      groupName: "Pinned / Manual",
      collapseState: 2,
      children: manualRows,
    });
  }

  const totalSessionVars = flattenSessionPaths(sessionObj.displayedSignals).size;
  if (totalSessionVars > 0) {
    const mergedPath = path.join(path.dirname(opts.waveformPath), "dump.vaporview.merged.json");
    try {
      fs.writeFileSync(mergedPath, JSON.stringify(sessionObj, null, 2), "utf-8");
      const sessionUri = vscode.Uri.file(mergedPath);
      if (vvApi.loadViewerState) {
        await vvApi.loadViewerState({
          documentUri: uriStr,
          sessionFileUri: sessionUri.toString(),
        });
      } else {
        await vscode.commands.executeCommand("waveformViewer.loadViewerState", {
          documentUri: uriStr,
          sessionFileUri: sessionUri.toString(),
        });
      }

      // VaporView's loadSessionFromFileUri applies state asynchronously via WASM netlist lookups & webview IPC.
      // Poll until displayedSignals actually reflects populated signals instead of trusting an immediate check.
      let displayedCount = 0;
      for (let step = 0; step < 16; step++) {
        await new Promise((r) => setTimeout(r, step === 0 ? 180 : 150));
        const afterState = await vvApi.getViewerState?.({ uri: uriStr }).catch(() => undefined);
        displayedCount = flattenSessionPaths(afterState?.displayedSignals).size;
        if (displayedCount > 0) {
          break;
        }
      }

      if (displayedCount > 0) {
        try {
          await vscode.commands.executeCommand("vaporview.zoomToFit", { uri });
        } catch {
          // Optional zoomToFit command may not apply if viewer not visible yet
        }
        return {
          status: "synced",
          addedCount: displayedCount,
          preservedCount: manualRows.length,
          message:
            manualRows.length > 0
              ? `Synced ${displayedCount} grouped net(s) to VaporView (preserved ${manualRows.length} pinned net(s)).`
              : `Synced ${displayedCount} grouped net(s) across hierarchy into VaporView.`,
        };
      }
    } catch {
      // Fallback below via direct WCP add_items / API addVariable
    }
  }

  // 5. Fallback via WCP add_items (with retry + TOP normalization while WASM netlist finishes loading)
  const fallbackNets =
    selectedNets.length > 0 ? selectedNets : opts.relevantNets.slice(0, 24);
  if (fallbackNets.length === 0) {
    return {
      status: "skipped",
      addedCount: 0,
      preservedCount: manualRows.length,
      message: "Opened waveform in VaporView (no signals available to import).",
    };
  }

  let wcpErr = "";
  if (endpoint?.port) {
    const batches = buildWcpPathCandidates(fallbackNets.map((n) => n.instance_path));
    for (let retry = 0; retry < 3; retry++) {
      const client = new WcpClient();
      try {
        await client.connect(endpoint.host || "127.0.0.1", endpoint.port);
        const listResp = await client.command("get_item_list", {}, 6000);
        if ((listResp.ids || []).length > 0) {
          await client.command("clear", {}, 6000);
          await new Promise((r) => setTimeout(r, 90));
        }

        let addedIds: number[] = [];
        for (const itemPaths of batches) {
          try {
            const addResp = await client.command("add_items", { items: itemPaths }, 20000);
            if ((addResp.ids || []).length > 0) {
              addedIds = addResp.ids || [];
              break;
            }
          } catch (e) {
            wcpErr = e instanceof Error ? e.message : String(e);
          }
        }

        if (addedIds.length > 0) {
          const infoResp = await client.command("get_item_info", { ids: addedIds }, 10000);
          const colorByPath = new Map(fallbackNets.map((n) => [n.instance_path, n.color]));
          for (const info of infoResp.results || []) {
            const basePath = info.name.replace(/^TOP\./, "");
            const col = colorByPath.get(info.name) || colorByPath.get(basePath);
            if (col && VALID_WCP_COLORS.has(col)) {
              await client.command("set_item_color", { id: info.id, color: col }).catch(() => undefined);
            }
          }
          await client.command("zoom_to_fit", {}).catch(() => undefined);
          return {
            status: "synced",
            addedCount: addedIds.length,
            preservedCount: 0,
            message: `Imported ${addedIds.length} relevant net(s) into VaporView via WCP.`,
          };
        }
      } catch (err) {
        wcpErr = err instanceof Error ? err.message : String(err);
      } finally {
        client.close();
      }
      if (retry < 2) {
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  }

  // 6. Last-resort fallback via waveformViewer.addVariable command
  let apiAdded = 0;
  for (const n of fallbackNets.slice(0, 24)) {
    const scopeStr = (n.scope_path || []).join(".");
    try {
      await vscode.commands.executeCommand("waveformViewer.addVariable", {
        uri: uriStr,
        scopePath: scopeStr,
        name: n.name,
        reveal: apiAdded === 0,
      });
      apiAdded++;
    } catch {
      // ignore individual variable failures
    }
  }
  if (apiAdded > 0) {
    await new Promise((r) => setTimeout(r, 150));
    const finalState = await vvApi.getViewerState?.({ uri: uriStr }).catch(() => undefined);
    const verifiedCount = flattenSessionPaths(finalState?.displayedSignals).size;
    if (verifiedCount > 0) {
      return {
        status: "synced",
        addedCount: verifiedCount,
        preservedCount: 0,
        message: `Synced ${verifiedCount} net(s) into VaporView.`,
      };
    }
  }

  return {
    status: "failed",
    addedCount: 0,
    preservedCount: 0,
    message: wcpErr
      ? `VaporView waveform sync could not match netlist signals (${wcpErr}).`
      : "VaporView opened waveform, but netlist sync did not match signals yet — wait for file load and click Sync to VaporView.",
  };
}

export async function addNetToVaporView(
  waveformPath: string,
  instancePath: string,
  color?: string
): Promise<boolean> {
  if (!fs.existsSync(waveformPath)) {
    return false;
  }
  const uri = vscode.Uri.file(waveformPath);
  const parts = instancePath.split(".");
  const sigName = parts.pop() || instancePath;

  let endpoint: WcpEndpoint | undefined;
  try {
    endpoint = await vscode.commands.executeCommand<WcpEndpoint>("vaporview.wcp.openWaveform", uri);
  } catch {
    endpoint = undefined;
  }

  if (endpoint?.port && !sigName.startsWith("[")) {
    const client = new WcpClient();
    try {
      await client.connect(endpoint.host || "127.0.0.1", endpoint.port);
      const addResp = await client.command("add_items", { items: [instancePath] }, 10000);
      const addedId = addResp.ids?.[0];
      if (addedId !== undefined) {
        if (color && VALID_WCP_COLORS.has(color)) {
          await client.command("set_item_color", { id: addedId, color }).catch(() => undefined);
        }
        await client.command("focus_item", { id: addedId }).catch(() => undefined);
        return true;
      }
    } catch {
      // fall through to API command
    } finally {
      client.close();
    }
  }

  try {
    await vscode.commands.executeCommand("waveformViewer.addVariable", {
      uri: uri.toString(),
      scopePath: parts.join("."),
      name: sigName,
      reveal: true,
    });
    return true;
  } catch {
    return false;
  }
}

export async function addNetsBatchToVaporView(
  waveformPath: string,
  instancePaths: string[],
  groupName?: string
): Promise<number> {
  const uniquePaths = Array.from(new Set(instancePaths.filter(Boolean))).slice(0, 128);
  if (!fs.existsSync(waveformPath) || uniquePaths.length === 0) {
    return 0;
  }
  const uri = vscode.Uri.file(waveformPath);
  let endpoint: WcpEndpoint | undefined;
  try {
    endpoint = await vscode.commands.executeCommand<WcpEndpoint>("vaporview.wcp.openWaveform", uri);
  } catch {
    endpoint = undefined;
  }
  if (endpoint?.port) {
    const client = new WcpClient();
    try {
      await client.connect(endpoint.host || "127.0.0.1", endpoint.port);
      const addResp = await client.command("add_items", { items: uniquePaths }, 12000);
      const ids = addResp.ids || [];
      if (ids.length > 0) {
        if (groupName) {
          await client
            .command("set_item_color", { id: ids[0], color: "blue" })
            .catch(() => undefined);
        }
        await client.command("focus_item", { id: ids[0] }).catch(() => undefined);
        return ids.length;
      }
    } catch {
      // fall through to API command loop
    } finally {
      client.close();
    }
  }
  let added = 0;
  for (const p of uniquePaths.slice(0, 32)) {
    const ok = await addNetToVaporView(waveformPath, p);
    if (ok) added++;
  }
  return added;
}

export async function setVaporViewCursorTime(
  waveformPath: string,
  timeVal: number,
  units = "ns"
): Promise<boolean> {
  if (!fs.existsSync(waveformPath) || !Number.isFinite(timeVal)) {
    return false;
  }
  const uriStr = vscode.Uri.file(waveformPath).toString();
  const clamped = Math.max(0, timeVal);
  const unitStr = units || "ns";
  const vvApi = await getVaporViewApi();
  if (vvApi?.setMarker) {
    try {
      await vvApi.setMarker({
        uri: uriStr,
        time: clamped,
        units: unitStr,
        markerType: 0,
      });
      return true;
    } catch {
      // fall back to command
    }
  }
  try {
    await vscode.commands.executeCommand("waveformViewer.setMarker", {
      uri: uriStr,
      time: clamped,
      units: unitStr,
      markerType: 0,
    });
    return true;
  } catch {
    return false;
  }
}

export async function jumpVaporViewToTime(
  waveformPath: string,
  timeNs: number,
  windowStartNs?: number
): Promise<boolean> {
  if (!fs.existsSync(waveformPath)) {
    return false;
  }
  const uri = vscode.Uri.file(waveformPath);
  try {
    await vscode.commands.executeCommand("vaporview.wcp.openWaveform", uri);
    await vscode.commands.executeCommand("waveformViewer.setMarker", {
      uri: uri.toString(),
      time: Math.max(0, timeNs),
      units: "ns",
      markerType: 0,
    });
    if (windowStartNs !== undefined && Number.isFinite(windowStartNs)) {
      const span = Math.max(20, timeNs - windowStartNs);
      const start = Math.max(0, timeNs - span * 0.5);
      await vscode.commands.executeCommand("waveformViewer.setMarker", {
        uri: uri.toString(),
        time: start,
        units: "ns",
        markerType: 1,
      });
    }
    return true;
  } catch {
    return false;
  }
}

export async function queryValuesAtTime(
  uriStr: string,
  time: number,
  instancePaths: string[],
  units?: string
): Promise<Record<string, string>> {
  if (!instancePaths.length) return {};
  const vvApi = await getVaporViewApi();
  if (!vvApi?.getValuesAtTime) return {};
  try {
    const payload: {
      uri?: string;
      time?: number;
      units?: string;
      instancePaths: string[];
    } = {
      uri: uriStr,
      time,
      instancePaths,
    };
    if (units) {
      payload.units = units;
    }
    const res = await vvApi.getValuesAtTime(payload);
    const out: Record<string, string> = {};
    for (const item of res || []) {
      if (!item?.instancePath) continue;
      const raw = Array.isArray(item.value) ? item.value.join("") : String(item.value ?? "");
      out[item.instancePath] = formatWaveValue(raw);
    }
    return out;
  } catch {
    return {};
  }
}

function formatWaveValue(binStr: string): string {
  const s = binStr.trim();
  if (!s) return "";
  if (s.length <= 4) {
    return `${s.length}'b${s}`;
  }
  if (/^[01]+$/.test(s)) {
    const hex = BigInt("0b" + s).toString(16).toUpperCase();
    return `${s.length}'h${hex}`;
  }
  return `${s.length}'b${s}`;
}
