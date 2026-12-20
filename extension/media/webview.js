(function () {
  const vscode = acquireVsCodeApi();
  const mode = document.body.dataset.mode || "full";

  const PIPELINE_STAGES = [
    "verilating",
    "elaborating",
    "compiling",
    "simulating",
    "analyzing",
    "vaporview",
  ];

  const savedUi = (typeof vscode.getState === "function" && vscode.getState()) || {};

  const state = {
    meta: null,
    analysis: null,
    renderedAnalysisVersion: -1,
    renderedTopModule: "",
    renderedProjectRoot: "",
    activeScopeId: "",
    scopeHistory: [],
    scopeHistIdx: -1,
    schemMode: "detailed",
    hierMode: savedUi.hierMode || "all",
    clkRstStubs: Boolean(savedUi.clkRstStubs),
    collapseBundles: savedUi.collapseBundles !== undefined ? Boolean(savedUi.collapseBundles) : true,
    collapseArrays: savedUi.collapseArrays !== undefined ? Boolean(savedUi.collapseArrays) : true,
    coverageOverlay: Boolean(savedUi.coverageOverlay),
    diffOverlay: Boolean(savedUi.diffOverlay),
    heatmap: false,
    showLiveValues: true,
    liveValues: {},
    liveCursorText: "",
    currentTimeNs: 0,
    playTimer: null,
    isPlaying: false,
    scrubSeq: 0,
    pendingScrubSeq: 0,
    scrubSafetyTimer: null,
    scrubStepStartMs: 0,
    netFilterCat: "all",
    netSearch: "",
    logFilter: "all",
    logSearch: "",
    schemSearchTimer: null,
    currentSelection: null,
    pendingFocusQuery: "",
    pinnedWatchlist: [],
    netsPageLimit: 500,
    autoCollapsedKey: "",
    memInspectorState: { idx: 0, values: {}, loading: false, queriedKey: "", hasWaveform: true },
    collapsedRtlNodes: new Set(),
    collapsedSchemNodes: new Set(),
    doctorDismissed: false,
    doctorExplicit: false,
    wbLeftW: Number(savedUi.wbLeftW) || 410,
    treeW: Number(savedUi.treeW) || 220,
  };

  function persistUiState() {
    if (typeof vscode.setState === "function") {
      vscode.setState({
        hierMode: state.hierMode,
        clkRstStubs: state.clkRstStubs,
        collapseBundles: state.collapseBundles,
        collapseArrays: state.collapseArrays,
        coverageOverlay: state.coverageOverlay,
        diffOverlay: state.diffOverlay,
        wbLeftW: state.wbLeftW,
        treeW: state.treeW,
      });
    }
  }

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function basename(p) {
    if (!p) return "";
    return String(p).split(/[\\/]/).pop() || p;
  }

  // ---------- Initialize Schematic Controller ----------
  let schematicCtrl = null;
  const viewportEl = $("schematicViewport");
  if (viewportEl && window.VerifSchematic && window.VerifSchematic.SchematicController) {
    schematicCtrl = new window.VerifSchematic.SchematicController(viewportEl, {
      onSelect: (sel) => {
        state.currentSelection = sel;
        updateInspector(sel);
      },
      onOpenScope: (scopeId) => {
        setScope(scopeId);
      },
      onAddNet: (instancePath, kind) => {
        vscode.postMessage({ type: "addNetToVaporView", instancePath, kind });
      },
      onOpenLocation: (filePath, line) => {
        vscode.postMessage({ type: "openLocation", filePath, line });
      },
      onOpenFsm: (node) => {
        openSchemDetailModal("fsm", node);
      },
      onInspectCluster: (node) => {
        openSchemDetailModal("cluster", node);
      },
      onToggleHierExpand: (_nodeId, scopeId, expanded) => {
        if (
          expanded &&
          scopeId &&
          state.analysis &&
          state.analysis.scope_manifest?.[scopeId] &&
          !state.analysis.schematics?.[scopeId]
        ) {
          vscode.postMessage({ type: "requestScope", scopeId });
        }
      },
    });
  }

  // ---------- Tab Management ----------
  function setActiveTab(tabName) {
    if (mode === "schematic-only") return;
    if (mode === "workbench" && window.innerWidth >= 960 && tabName === "schematic") {
      return;
    }
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.dataset.panel === tabName);
    });
    if (tabName !== "schematic") {
      stopPlaybackTimer();
    }
    if (tabName === "schematic" && schematicCtrl) {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => schematicCtrl && schematicCtrl.fitView())
      );
    }
  }

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      if (tab) setActiveTab(tab);
    });
  });

  // ---------- Toolbar Buttons & Flow Switcher ----------
  document.querySelectorAll("#flowSegmented .seg-btn[data-sim-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const m = btn.getAttribute("data-sim-mode");
      if (!m) return;
      document.querySelectorAll("#flowSegmented .seg-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      if ($("simModeSelect")) $("simModeSelect").value = m;
      if (state.meta && state.meta.config) {
        state.meta.config.simMode = m;
      }
      vscode.postMessage({ type: "setSimMode", simMode: m });
    });
  });

  $("btnRun")?.addEventListener("click", () => {
    vscode.postMessage({ type: "runSimulation", cleanBuild: false });
  });
  $("btnElaborate")?.addEventListener("click", () => {
    vscode.postMessage({ type: "elaborate" });
  });
  $("btnPauseRun")?.addEventListener("click", () => {
    vscode.postMessage({ type: "togglePauseRun" });
  });
  $("btnStop")?.addEventListener("click", () => {
    vscode.postMessage({ type: "stopSimulation" });
  });
  $("btnCleanRun")?.addEventListener("click", () => {
    vscode.postMessage({ type: "runSimulation", cleanBuild: true });
  });
  $("btnQuickGenTb")?.addEventListener("click", () => {
    const topModule =
      ($("topModuleSelect") && $("topModuleSelect").value) ||
      (state.meta && state.meta.config && state.meta.config.topModule) ||
      "";
    const framework = ($("tbFrameworkSelect") && $("tbFrameworkSelect").value) || "pyuvm";
    vscode.postMessage({ type: "generateTestbench", topModule, framework });
  });
  $("btnPopSchematic")?.addEventListener("click", () => {
    vscode.postMessage({ type: "openSchematicTab" });
  });
  $("btnPopOutTab")?.addEventListener("click", () => {
    vscode.postMessage({ type: "openSchematicTab" });
  });
  $("btnOpenWorkbench")?.addEventListener("click", () => {
    vscode.postMessage({ type: "openWorkbenchTab" });
  });
  $("btnOpenWave")?.addEventListener("click", () => {
    vscode.postMessage({ type: "openWaveform" });
  });
  $("btnReapplyChip")?.addEventListener("click", () => {
    vscode.postMessage({ type: "reapplyNets" });
  });
  $("btnApplyNets")?.addEventListener("click", () => {
    vscode.postMessage({ type: "reapplyNets" });
  });
  $("btnDoctor")?.addEventListener("click", () => {
    const docBanner = $("doctorBanner");
    if (docBanner && docBanner.style.display === "block" && state.doctorExplicit) {
      state.doctorExplicit = false;
      state.doctorDismissed = true;
      docBanner.style.display = "none";
      return;
    }
    state.doctorExplicit = true;
    state.doctorDismissed = false;
    renderPresetAndBanners();
    vscode.postMessage({ type: "runDoctor" });
  });
  $("btnOpenSettings")?.addEventListener("click", () => {
    vscode.postMessage({ type: "openSettings" });
  });

  // ---------- Setup Actions & Form Bindings ----------
  $("presetSelect")?.addEventListener("change", (ev) => {
    const presetId = ev.target.value;
    if (presetId) {
      vscode.postMessage({ type: "selectPreset", presetId });
    }
  });
  $("btnSaveProfile")?.addEventListener("click", () => {
    vscode.postMessage({ type: "saveProfile" });
  });
  $("btnResetSetup")?.addEventListener("click", () => {
    vscode.postMessage({ type: "resetSetup" });
  });
  $("btnAutoTop")?.addEventListener("click", () => {
    const curAuto = !(state.meta && state.meta.config && state.meta.config.topModuleAuto === false);
    vscode.postMessage({ type: "toggleAutoTop", auto: !curAuto });
  });
  $("btnUploadFiles")?.addEventListener("click", () => {
    vscode.postMessage({ type: "uploadFiles" });
  });
  $("btnUploadFolder")?.addEventListener("click", () => {
    vscode.postMessage({ type: "uploadFolder" });
  });
  $("btnImportF")?.addEventListener("click", () => {
    vscode.postMessage({ type: "importFilelist" });
  });
  $("btnAddInc")?.addEventListener("click", () => {
    vscode.postMessage({ type: "addIncludeDir" });
  });
  $("btnRescan")?.addEventListener("click", () => {
    vscode.postMessage({ type: "rescan" });
  });
  $("btnUploadData")?.addEventListener("click", () => {
    vscode.postMessage({ type: "uploadDataFiles" });
  });
  $("btnUploadTb")?.addEventListener("click", () => {
    vscode.postMessage({ type: "uploadTestbenches" });
  });
  $("btnBrowseTb")?.addEventListener("click", () => {
    vscode.postMessage({ type: "browseTestbench" });
  });
  $("btnOpenTb")?.addEventListener("click", () => {
    const meta = state.meta;
    const cfg = (meta && meta.config) || {};
    let fp = "";
    if (meta && meta.effectiveRunnerMode === "sv_binary") {
      const svTop = ($("svTbTopSelect") && $("svTbTopSelect").value) || cfg.svTbTopModule || "";
      const mod = ((meta.scan && meta.scan.modules) || []).find((m) => m.name === svTop);
      fp = (mod && mod.filePath) || "";
    }
    if (!fp) {
      fp = ($("testFileSelect") && $("testFileSelect").value) || cfg.testFilePath || "";
    }
    if (fp) vscode.postMessage({ type: "openFile", filePath: fp });
  });
  $("btnGenTb")?.addEventListener("click", () => {
    const topModule =
      ($("topModuleSelect") && $("topModuleSelect").value) ||
      (state.meta && state.meta.config && state.meta.config.topModule) ||
      "";
    const framework = ($("tbFrameworkSelect") && $("tbFrameworkSelect").value) || "pyuvm";
    vscode.postMessage({ type: "generateTestbench", topModule, framework });
  });

  function wireFileDropzone(el, allowedExts, clickMessageType, targetIntent) {
    if (!el) return;
    el.addEventListener("click", () => {
      vscode.postMessage({ type: clickMessageType });
    });
    el.addEventListener("dragover", (ev) => {
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
      el.classList.add("drag-over");
    });
    el.addEventListener("dragleave", () => {
      el.classList.remove("drag-over");
    });
    el.addEventListener("drop", async (ev) => {
      ev.preventDefault();
      el.classList.remove("drag-over");
      const dt = ev.dataTransfer;
      if (!dt) return;

      const uris = [];
      for (const mime of ["application/vnd.code.uri-list", "text/uri-list"]) {
        const raw = dt.getData(mime);
        if (!raw) continue;
        for (const line of raw.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith("#")) continue;
          const clean = trimmed.split("?")[0].split("#")[0];
          const dotIdx = clean.lastIndexOf(".");
          const ext = dotIdx >= 0 ? clean.slice(dotIdx).toLowerCase() : "";
          if (allowedExts.size === 0 || allowedExts.has(ext)) {
            uris.push(trimmed);
          }
        }
      }

      const files = Array.from(dt.files || []);
      const payload = [];
      for (const f of files.slice(0, 64)) {
        const dotIdx = f.name.lastIndexOf(".");
        const ext = dotIdx >= 0 ? f.name.slice(dotIdx).toLowerCase() : "";
        if (!allowedExts.has(ext)) continue;
        const nativePath = typeof f.path === "string" && f.path ? f.path : undefined;
        let content;
        if (!nativePath && f.size <= 4_500_000) {
          content = await f.text();
        }
        payload.push({ name: f.name, path: nativePath, content });
      }
      if (uris.length > 0 || payload.length > 0) {
        vscode.postMessage({ type: "dropFiles", target: targetIntent, uris, files: payload });
      }
    });
  }

  wireFileDropzone($("dropzone"), new Set([".v", ".sv", ".svh", ".vh", ".vlt", ".f", ".vc", ".py", ".hex", ".mem", ".bin", ".dat"]), "uploadFiles", "auto");
  wireFileDropzone($("tbDropzone"), new Set([".py", ".sv", ".v", ".svh", ".vh"]), "uploadTestbenches", "tb");

  function splitCsv(val) {
    return String(val || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function splitSpace(val) {
    return String(val || "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  }

  function pushConfigUpdate(patch) {
    if (!state.meta) return;
    state.meta.config = { ...state.meta.config, ...patch };
    vscode.postMessage({ type: "updateConfig", config: patch });
  }

  $("topModuleSelect")?.addEventListener("change", (ev) => {
    const val = ev.target.value;
    if (state.meta && state.meta.config) {
      state.meta.config.topModule = val;
      state.meta.config.topModuleAuto = false;
    }
    vscode.postMessage({ type: "setTopModule", topModule: val, auto: false });
  });
  $("simModeSelect")?.addEventListener("change", (ev) => {
    vscode.postMessage({ type: "setSimMode", simMode: ev.target.value });
  });
  $("svTbTopSelect")?.addEventListener("change", (ev) => {
    vscode.postMessage({ type: "setSvTbTop", svTbTopModule: ev.target.value });
  });
  $("testFileSelect")?.addEventListener("change", (ev) => {
    const patch = { testFilePath: ev.target.value, testcase: "" };
    if (ev.target.value && state.meta && state.meta.config && state.meta.config.simMode === "sv_binary") {
      patch.simMode = "python";
    }
    pushConfigUpdate(patch);
    renderDesignAndTbCard();
  });
  $("testcaseSelect")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ testcase: ev.target.value });
  });
  $("traceFormatSelect")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ traceFormat: ev.target.value });
  });
  $("chkAutoVapor")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ autoOpenVaporView: ev.target.checked });
  });
  $("chkAutoPopulate")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ autoPopulateNets: ev.target.checked });
  });
  $("chkPreserveNets")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ preserveCustomNets: ev.target.checked });
  });
  $("chkTraceStructs")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ traceStructs: ev.target.checked });
  });
  $("chkEnableCoverage")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ enableCoverage: ev.target.checked });
  });
  $("chkEnableAssertions")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ enableAssertions: ev.target.checked });
  });
  const pushRegressionSpec = () => {
    const rawParams = String(($("inputRegParams") && $("inputRegParams").value) || "");
    const paramSets = rawParams
      .split(/[\r\n;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const conc = parseInt(($("inputRegConcurrency") && $("inputRegConcurrency").value) || "2", 10);
    pushConfigUpdate({
      regressionSpec: {
        testTargets: splitCsv($("inputRegTargets")?.value || ""),
        parameterSets: paramSets,
        seeds: splitCsv($("inputRegSeeds")?.value || ""),
        concurrency: Number.isFinite(conc) ? Math.max(1, Math.min(4, conc)) : 2,
        traceOnFailOnly: Boolean($("chkRegTraceFailOnly") && $("chkRegTraceFailOnly").checked),
      },
    });
  };
  ["inputRegTargets", "inputRegParams", "inputRegSeeds", "inputRegConcurrency", "chkRegTraceFailOnly"].forEach((id) => {
    $(id)?.addEventListener("change", pushRegressionSpec);
  });
  $("btnRunRegression")?.addEventListener("click", () => {
    pushRegressionSpec();
    vscode.postMessage({ type: "runRegression" });
  });
  $("btnToggleCovGutter")?.addEventListener("click", () => {
    vscode.postMessage({ type: "toggleCoverageGutter" });
  });
  $("btnCardToggleCovGutter")?.addEventListener("click", () => {
    vscode.postMessage({ type: "toggleCoverageGutter" });
  });
  let activeCtxMenu = null;
  function closeContextMenu() {
    if (activeCtxMenu) {
      activeCtxMenu.remove();
      activeCtxMenu = null;
    }
  }
  document.addEventListener("click", closeContextMenu);
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      closeContextMenu();
      const dm = $("schemDetailModal");
      if (dm) dm.style.display = "none";
    }
  });

  function showContextMenu(clientX, clientY, items) {
    closeContextMenu();
    if (!items || items.length === 0) return;
    const menu = document.createElement("div");
    menu.className = "sp-ctx-menu";
    for (const item of items) {
      if (item.separator) {
        const sep = document.createElement("div");
        sep.className = "sp-ctx-sep";
        menu.appendChild(sep);
        continue;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `sp-ctx-item${item.disabled ? " disabled" : ""}`;
      btn.disabled = Boolean(item.disabled);
      btn.textContent = item.label;
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeContextMenu();
        if (!item.disabled && typeof item.onClick === "function") item.onClick();
      });
      menu.appendChild(btn);
    }
    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    const x = Math.min(Math.max(4, clientX), Math.max(4, window.innerWidth - rect.width - 8));
    const y = Math.min(Math.max(4, clientY), Math.max(4, window.innerHeight - rect.height - 8));
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    activeCtxMenu = menu;
  }

  $("chkPruneUninstantiated")?.addEventListener("change", (ev) => {
    const enabled = Boolean(ev.target.checked);
    if (state.meta && state.meta.config) {
      state.meta.config.pruneUninstantiated = enabled;
    }
    vscode.postMessage({ type: "togglePruneUninstantiated", enabled });
  });
  $("chkTiming")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ timing: ev.target.checked });
  });
  $("chkNoFatal")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ noFatal: ev.target.checked });
  });
  $("inputTimescale")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ timescale: ev.target.value.trim() || "1ns/1ps" });
  });
  $("inputMaxSignals")?.addEventListener("change", (ev) => {
    const n = parseInt(ev.target.value, 10);
    if (Number.isFinite(n)) pushConfigUpdate({ maxSignals: Math.max(5, Math.min(300, n)) });
  });
  $("inputTimeoutSec")?.addEventListener("change", (ev) => {
    const n = parseInt(ev.target.value, 10);
    if (Number.isFinite(n)) pushConfigUpdate({ timeoutSec: Math.max(0, Math.min(3600, n)) });
  });
  $("inputTraceDepth")?.addEventListener("change", (ev) => {
    const n = parseInt(ev.target.value, 10);
    if (Number.isFinite(n)) pushConfigUpdate({ traceDepth: Math.max(0, Math.min(64, n)) });
  });
  $("inputTraceMaxArray")?.addEventListener("change", (ev) => {
    const n = parseInt(ev.target.value, 10);
    if (Number.isFinite(n)) pushConfigUpdate({ traceMaxArray: Math.max(0, Math.min(4096, n)) });
  });
  $("inputSeed")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ seed: ev.target.value.trim() });
  });
  $("inputIncludes")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ includeDirs: splitCsv(ev.target.value) });
  });
  $("inputLibDirs")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ libDirs: splitCsv(ev.target.value) });
  });
  $("inputDefines")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ defines: splitCsv(ev.target.value) });
  });
  $("inputParams")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ parameters: splitCsv(ev.target.value) });
  });
  $("inputExtraArgs")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ extraVerilatorArgs: splitSpace(ev.target.value) });
  });
  $("inputPlusargs")?.addEventListener("change", (ev) => {
    pushConfigUpdate({ plusargs: splitSpace(ev.target.value) });
  });
  $("inputThreads")?.addEventListener("change", (ev) => {
    const n = parseInt(ev.target.value, 10);
    if (Number.isFinite(n)) pushConfigUpdate({ verilatorThreads: Math.max(0, Math.min(32, n)) });
  });

  // ---------- Schematic Controls ----------
  function updateScopeNavButtons() {
    const backBtn = $("btnScopeBack");
    const fwdBtn = $("btnScopeFwd");
    if (backBtn) backBtn.disabled = state.scopeHistIdx <= 0;
    if (fwdBtn) fwdBtn.disabled = state.scopeHistIdx < 0 || state.scopeHistIdx >= state.scopeHistory.length - 1;
  }

  $("btnScopeBack")?.addEventListener("click", () => {
    if (state.scopeHistIdx > 0) {
      state.scopeHistIdx--;
      setScope(state.scopeHistory[state.scopeHistIdx], false);
    }
  });
  $("btnScopeFwd")?.addEventListener("click", () => {
    if (state.scopeHistIdx >= 0 && state.scopeHistIdx < state.scopeHistory.length - 1) {
      state.scopeHistIdx++;
      setScope(state.scopeHistory[state.scopeHistIdx], false);
    }
  });

  $("btnToggleTree")?.addEventListener("click", () => {
    const split = $("schematicSplit");
    if (!split) return;
    const isOpen = split.classList.toggle("tree-open");
    $("btnToggleTree")?.classList.toggle("active-toggle", isOpen);
    requestAnimationFrame(() => schematicCtrl?.fitView());
  });

  $("btnSchemMode")?.addEventListener("click", () => {
    state.schemMode = state.schemMode === "detailed" ? "structural" : "detailed";
    const btn = $("btnSchemMode");
    if (btn) {
      btn.textContent = state.schemMode === "detailed" ? "Detailed RTL" : "Structural";
      btn.classList.toggle("active-toggle", state.schemMode === "structural");
    }
    renderActiveSchematic(true);
  });

  function syncHierExpandBtn() {
    const btn = $("btnHierExpand");
    if (!btn) return;
    const labelMap = {
      all: "Full Hier",
      auto: "Inline Auto",
      "1": "Inline +1",
      "2": "Inline +2",
      "0": "Flat",
    };
    btn.textContent = labelMap[state.hierMode] || "Full Hier";
    btn.classList.toggle("active-toggle", state.hierMode !== "0");
  }
  syncHierExpandBtn();

  $("btnHierExpand")?.addEventListener("click", () => {
    const order = ["all", "auto", "1", "2", "0"];
    const nextIdx = (order.indexOf(state.hierMode) + 1) % order.length;
    state.hierMode = order[nextIdx];
    schematicCtrl?.resetHierarchyState();
    syncHierExpandBtn();
    persistUiState();
    renderActiveSchematic(false);
  });

  $("btnLintMatrix")?.addEventListener("click", () => {
    openSchemDetailModal("lint", { label: "Block-Level Module & Lint Summary" });
  });

  $("btnClkStubs")?.addEventListener("click", () => {
    state.clkRstStubs = !state.clkRstStubs;
    $("btnClkStubs")?.classList.toggle("active-toggle", state.clkRstStubs);
    persistUiState();
    renderActiveSchematic(true);
  });

  $("btnBundles")?.addEventListener("click", () => {
    state.collapseBundles = !state.collapseBundles;
    $("btnBundles")?.classList.toggle("active-toggle", state.collapseBundles);
    persistUiState();
    renderActiveSchematic(true);
  });

  $("btnArrayFold")?.addEventListener("click", () => {
    state.collapseArrays = !state.collapseArrays;
    $("btnArrayFold")?.classList.toggle("active-toggle", state.collapseArrays);
    persistUiState();
    renderActiveSchematic(true);
  });

  $("btnCoverage")?.addEventListener("click", () => {
    state.coverageOverlay = !state.coverageOverlay;
    $("btnCoverage")?.classList.toggle("active-toggle", state.coverageOverlay);
    persistUiState();
    renderActiveSchematic(true);
  });

  $("btnNetlistDiff")?.addEventListener("click", () => {
    state.diffOverlay = !state.diffOverlay;
    $("btnNetlistDiff")?.classList.toggle("active-toggle", state.diffOverlay);
    persistUiState();
    renderActiveSchematic(true);
  });

  $("btnPinBaseline")?.addEventListener("click", () => {
    vscode.postMessage({ type: "pinBaseline" });
  });
  $("btnClearBaseline")?.addEventListener("click", () => {
    vscode.postMessage({ type: "clearBaseline" });
  });

  function stopPlaybackTimer() {
    state.isPlaying = false;
    state.pendingScrubSeq = 0;
    if (state.playTimer) {
      clearTimeout(state.playTimer);
      clearInterval(state.playTimer);
      state.playTimer = null;
    }
    if (state.scrubSafetyTimer) {
      clearTimeout(state.scrubSafetyTimer);
      state.scrubSafetyTimer = null;
    }
    const playBtn = $("btnScrubPlay");
    if (playBtn) {
      playBtn.textContent = "Play";
      playBtn.classList.remove("active-toggle");
    }
  }

  function parseTimescaleInfo() {
    const raw = String(state.analysis?.timescale || "1ns");
    const m = raw.match(/(\d+)\s*([A-Za-z]+)/);
    const factor = m ? Math.max(1, parseInt(m[1], 10) || 1) : 1;
    const uLow = (m ? m[2] : "ns").toLowerCase();
    let unit = "ns";
    let nsPerUnit = 1;
    if (uLow.startsWith("fs") || uLow.includes("femto")) {
      unit = "fs";
      nsPerUnit = 1e-6;
    } else if (uLow.startsWith("ps") || uLow.includes("pico")) {
      unit = "ps";
      nsPerUnit = 1e-3;
    } else if (uLow.startsWith("us") || uLow.includes("micro")) {
      unit = "us";
      nsPerUnit = 1e3;
    } else if (uLow.startsWith("ms") || uLow.includes("milli")) {
      unit = "ms";
      nsPerUnit = 1e6;
    } else if (uLow === "s" || uLow.startsWith("sec")) {
      unit = "s";
      nsPerUnit = 1e9;
    }
    return { factor, unit, nsScale: factor * nsPerUnit };
  }

  function unitToNsFactor(uStr) {
    const u = String(uStr || "ns").toLowerCase();
    if (u.startsWith("fs") || u.includes("femto")) return 1e-6;
    if (u.startsWith("ps") || u.includes("pico")) return 1e-3;
    if (u.startsWith("us") || u.includes("micro")) return 1e3;
    if (u.startsWith("ms") || u.includes("milli")) return 1e6;
    if (u === "s" || u.startsWith("sec")) return 1e9;
    return 1;
  }

  function formatWaveTimeLabel(ticks) {
    const info = parseTimescaleInfo();
    const ns = ticks * info.nsScale;
    const rounded = Math.round(ns * 1000) / 1000;
    return `${rounded} ns`;
  }

  function updateScrubberDisplay(timeTicks) {
    const endTicks = Number(state.analysis?.end_time) || 0;
    const clamped = Math.max(0, endTicks > 0 ? Math.min(endTicks, timeTicks) : timeTicks);
    state.currentTimeNs = clamped;
    const slider = $("schemTimeSlider");
    if (slider) slider.value = String(clamped);
    const lbl = $("schemTimeLabel");
    if (lbl) lbl.textContent = formatWaveTimeLabel(clamped);
  }

  function seekScrubberTime(timeTicks, isPlaybackStep = false) {
    const endTicks = Number(state.analysis?.end_time) || 0;
    const clamped = Math.max(0, endTicks > 0 ? Math.min(endTicks, timeTicks) : timeTicks);
    updateScrubberDisplay(clamped);
    const info = parseTimescaleInfo();
    state.scrubSeq += 1;
    const seq = state.scrubSeq;
    if (isPlaybackStep) {
      state.pendingScrubSeq = seq;
      state.scrubStepStartMs = Date.now();
      if (state.scrubSafetyTimer) clearTimeout(state.scrubSafetyTimer);
      state.scrubSafetyTimer = setTimeout(() => {
        if (state.isPlaying && state.pendingScrubSeq === seq) {
          scheduleNextPlaybackStep();
        }
      }, 1400);
    }
    vscode.postMessage({
      type: "setWaveTime",
      rawTime: Math.round(clamped * info.factor),
      timeNs: clamped * info.nsScale,
      units: info.unit,
      seq,
    });
  }

  function scheduleNextPlaybackStep() {
    if (!state.isPlaying) return;
    if (state.scrubSafetyTimer) {
      clearTimeout(state.scrubSafetyTimer);
      state.scrubSafetyTimer = null;
    }
    const intervalMs = Math.max(80, Math.min(3000, Number(state.meta?.playbackIntervalMs) || 350));
    const elapsed = Math.max(0, Date.now() - (state.scrubStepStartMs || 0));
    const delay = Math.max(30, intervalMs - elapsed);
    if (state.playTimer) clearTimeout(state.playTimer);
    state.playTimer = setTimeout(() => {
      state.playTimer = null;
      if (!state.isPlaying) return;
      const next = getNextScrubEdge(1, true);
      if (next === null) {
        stopPlaybackTimer();
        return;
      }
      seekScrubberTime(next, true);
    }, delay);
  }

  function getNextScrubEdge(dir, stopAtEnd = false) {
    const endNs = Number(state.analysis?.end_time) || 0;
    const edges = Array.isArray(state.analysis?.clock_edges) ? state.analysis.clock_edges : [];
    const cur = Number(state.currentTimeNs) || 0;
    if (edges.length > 0) {
      if (dir > 0) {
        for (const t of edges) {
          if (t > cur + 0.0001) return t;
        }
        if (endNs > cur + 0.0001) return endNs;
        return stopAtEnd ? null : edges[0];
      }
      for (let i = edges.length - 1; i >= 0; i--) {
        if (edges[i] < cur - 0.0001) return edges[i];
      }
      return 0;
    }
    const step = Math.max(1, Math.round(endNs / 20));
    if (dir > 0) {
      if (cur + step <= endNs) return cur + step;
      if (endNs > cur + 0.0001) return endNs;
      return stopAtEnd ? null : 0;
    }
    return Math.max(0, cur - step);
  }

  function syncScrubberBounds() {
    const bar = $("schemScrubberBar");
    const slider = $("schemTimeSlider");
    const endNs = Number(state.analysis?.end_time) || 0;
    if (!bar || !slider) return;
    if (endNs > 0) {
      bar.style.display = "flex";
      slider.min = "0";
      slider.max = String(endNs);
      slider.step = String(endNs <= 50 ? 0.5 : Math.max(1, Math.round(endNs / 400)));
      updateScrubberDisplay(Math.min(state.currentTimeNs || 0, endNs));
    } else {
      stopPlaybackTimer();
      bar.style.display = "none";
    }
  }

  $("btnScrubFirst")?.addEventListener("click", () => {
    stopPlaybackTimer();
    const edges = state.analysis?.clock_edges;
    seekScrubberTime(Array.isArray(edges) && edges.length > 0 ? edges[0] : 0);
  });
  $("btnScrubPrev")?.addEventListener("click", () => {
    stopPlaybackTimer();
    seekScrubberTime(getNextScrubEdge(-1));
  });
  $("btnScrubNext")?.addEventListener("click", () => {
    stopPlaybackTimer();
    seekScrubberTime(getNextScrubEdge(1));
  });
  $("btnScrubLast")?.addEventListener("click", () => {
    stopPlaybackTimer();
    seekScrubberTime(Number(state.analysis?.end_time) || 0);
  });
  $("schemTimeSlider")?.addEventListener("input", (ev) => {
    stopPlaybackTimer();
    seekScrubberTime(Number(ev.target.value));
  });
  $("btnScrubPlay")?.addEventListener("click", () => {
    if (state.isPlaying) {
      stopPlaybackTimer();
      return;
    }
    const endNs = Number(state.analysis?.end_time) || 0;
    if (endNs <= 0) return;
    state.isPlaying = true;
    const playBtn = $("btnScrubPlay");
    if (playBtn) {
      playBtn.textContent = "Pause";
      playBtn.classList.add("active-toggle");
    }
    let next = getNextScrubEdge(1, true);
    if (next === null) {
      const edges = Array.isArray(state.analysis?.clock_edges) ? state.analysis.clock_edges : [];
      next = edges.length > 0 ? edges[0] : 0;
    }
    seekScrubberTime(next, true);
  });

  $("btnHeatmap")?.addEventListener("click", () => {
    state.heatmap = !state.heatmap;
    $("btnHeatmap")?.classList.toggle("active-toggle", state.heatmap);
    renderActiveSchematic(true);
  });

  $("btnLiveVals")?.addEventListener("click", () => {
    state.showLiveValues = !state.showLiveValues;
    $("btnLiveVals")?.classList.toggle("active-toggle", state.showLiveValues);
    if (schematicCtrl) {
      schematicCtrl.setLiveValues(state.liveValues, state.showLiveValues);
    }
  });

  $("btnZoomIn")?.addEventListener("click", () => schematicCtrl?.zoomIn());
  $("btnZoomOut")?.addEventListener("click", () => schematicCtrl?.zoomOut());
  $("btnZoomFit")?.addEventListener("click", () => schematicCtrl?.fitView());
  $("btnWaveGroup")?.addEventListener("click", () => {
    const scopeId = state.activeScopeId || schematicCtrl?.getActiveScopeId() || "";
    if (scopeId) {
      vscode.postMessage({ type: "pushScopeToVaporView", scopeId });
    }
  });
  $("btnMemInspect")?.addEventListener("click", () => {
    openSchemDetailModal("memory", { label: "Memory & Register Arrays" });
  });

  $("btnExportSchem")?.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    if (!schematicCtrl) return;
    const existing = document.getElementById("schemExportPopover");
    if (existing) {
      existing.remove();
      return;
    }
    const btn = $("btnExportSchem");
    if (!btn) return;
    const pop = document.createElement("div");
    pop.id = "schemExportPopover";
    pop.className = "export-popover";
    pop.innerHTML = `
      <button class="btn-secondary" data-fmt="svg">Export SVG (Vector)</button>
      <button class="btn-secondary" data-fmt="png">Export PNG (@2x)</button>
    `;
    const rect = btn.getBoundingClientRect();
    pop.style.top = `${Math.round(rect.bottom + 4)}px`;
    pop.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;

    const doExport = async (fmt) => {
      pop.remove();
      const scopeName = (schematicCtrl.getActiveScopeId() || "schematic").replace(/[^\w.-]+/g, "_");
      if (fmt === "svg") {
        const svg = schematicCtrl.exportSvgMarkup();
        if (svg) {
          vscode.postMessage({ type: "saveSchematicExport", format: "svg", defaultName: scopeName, data: svg });
        }
      } else {
        const png = await schematicCtrl.exportPngDataUrl(2);
        if (png) {
          vscode.postMessage({ type: "saveSchematicExport", format: "png", defaultName: scopeName, data: png });
        }
      }
    };
    pop.querySelectorAll("button").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        void doExport(b.getAttribute("data-fmt"));
      });
    });
    const closeOnce = () => {
      document.getElementById("schemExportPopover")?.remove();
      window.removeEventListener("click", closeOnce);
    };
    setTimeout(() => window.addEventListener("click", closeOnce), 0);
    document.body.appendChild(pop);
  });

  $("schemScopeSelect")?.addEventListener("change", (ev) => {
    setScope(ev.target.value);
  });

  $("chkHideClkRst")?.addEventListener("change", () => {
    renderActiveSchematic(true);
  });

  $("schemSearch")?.addEventListener("input", () => {
    if (state.schemSearchTimer) clearTimeout(state.schemSearchTimer);
    state.schemSearchTimer = setTimeout(() => renderActiveSchematic(false), 120);
  });

  $("btnSchemFanIn")?.addEventListener("click", () => {
    const sel = state.currentSelection;
    if (sel?.nodeId && schematicCtrl) {
      schematicCtrl.isolateCone(sel.nodeId, sel.label, "fanin", 2);
    }
  });
  $("btnSchemFanOut")?.addEventListener("click", () => {
    const sel = state.currentSelection;
    if (sel?.nodeId && schematicCtrl) {
      schematicCtrl.isolateCone(sel.nodeId, sel.label, "fanout", 2);
    }
  });
  $("btnSchemExpand")?.addEventListener("click", () => {
    const sel = state.currentSelection;
    if (!sel?.nodeRef) return;
    if (sel.hasCluster) openSchemDetailModal("cluster", sel.nodeRef);
    else if (sel.hasArrayMembers) openSchemDetailModal("array", sel.nodeRef);
  });
  $("btnSchemFsm")?.addEventListener("click", () => {
    const sel = state.currentSelection;
    if (sel?.nodeRef && sel.hasFsm) {
      openSchemDetailModal("fsm", sel.nodeRef);
    }
  });
  $("btnSchemOpenLoc")?.addEventListener("click", () => {
    const sel = state.currentSelection;
    if (sel?.filePath) {
      vscode.postMessage({ type: "openLocation", filePath: sel.filePath, line: sel.line || 1 });
    }
  });

  $("btnSchemAction")?.addEventListener("click", () => {
    const sel = state.currentSelection;
    if (!sel) return;
    if (sel.kind === "node" && sel.targetScopeId) {
      setScope(sel.targetScopeId);
    } else if (sel.instancePath) {
      vscode.postMessage({
        type: "addNetToVaporView",
        instancePath: sel.instancePath,
        kind: sel.signalKind || "wire",
      });
    } else if (sel.filePath) {
      vscode.postMessage({ type: "openLocation", filePath: sel.filePath, line: sel.line || 1 });
    }
  });

  // ---------- Resizable Workbench & Tree Splitters ----------
  const tabPanelsEl = document.querySelector(".tab-panels");
  if (tabPanelsEl && state.wbLeftW) {
    tabPanelsEl.style.setProperty("--wb-left-w", `${state.wbLeftW}px`);
  }
  const schemSplitEl = $("schematicSplit");
  if (schemSplitEl && state.treeW) {
    schemSplitEl.style.setProperty("--tree-w", `${state.treeW}px`);
  }

  function bindVerticalSplitter(splitterId, onDragX, onDone) {
    const el = $(splitterId);
    if (!el) return;
    let dragging = false;
    el.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      dragging = true;
      el.classList.add("dragging");
    });
    window.addEventListener("mousemove", (ev) => {
      if (!dragging) return;
      onDragX(ev.clientX);
    });
    window.addEventListener("mouseup", () => {
      if (!dragging) return;
      dragging = false;
      el.classList.remove("dragging");
      persistUiState();
      onDone?.();
    });
  }

  bindVerticalSplitter("workbenchSplitter", (cx) => {
    if (!tabPanelsEl) return;
    const rect = tabPanelsEl.getBoundingClientRect();
    const w = Math.max(290, Math.min(720, Math.round(cx - rect.left)));
    state.wbLeftW = w;
    tabPanelsEl.style.setProperty("--wb-left-w", `${w}px`);
  }, () => requestAnimationFrame(() => schematicCtrl?.fitView()));

  bindVerticalSplitter("treeSplitter", (cx) => {
    if (!schemSplitEl) return;
    const rect = schemSplitEl.getBoundingClientRect();
    const w = Math.max(140, Math.min(440, Math.round(cx - rect.left)));
    state.treeW = w;
    schemSplitEl.style.setProperty("--tree-w", `${w}px`);
  }, () => requestAnimationFrame(() => schematicCtrl?.fitView()));

  // ---------- Quick-Find (Ctrl+K) ----------
  let qfItems = [];
  let qfSelIdx = 0;

  function buildQuickFindEntries() {
    const entries = [];
    const seen = new Set();
    const a = state.analysis;
    if (!a) return entries;
    const manifest = a.scope_manifest || {};
    const scopeKeys = Object.keys(manifest).length > 0 ? Object.keys(manifest) : Object.keys(a.schematics || {});
    for (const q of a.quick_index || []) {
      const k = `${q.kind}:${q.scope_id}:${q.label}`;
      if (seen.has(k)) continue;
      seen.add(k);
      entries.push({
        kind: q.kind,
        label: q.label,
        detail: q.detail || q.scope_id,
        scopeId: q.scope_id,
        focusQuery: q.focus_query || "",
      });
    }
    for (const sid of scopeKeys) {
      const m = manifest[sid] || (a.schematics && a.schematics[sid]);
      if (!m) continue;
      const kind = m.is_interface ? "IF" : "MOD";
      const k = `${kind}:${sid}:${sid}`;
      if (seen.has(k)) continue;
      seen.add(k);
      entries.push({
        kind,
        label: sid,
        detail: `${m.orig_name || m.module_name} (${(m.node_count ?? (m.nodes ? m.nodes.length : 0))} blocks)`,
        scopeId: sid,
        focusQuery: "",
      });
    }
    const curScope = a.schematics && state.activeScopeId && a.schematics[state.activeScopeId];
    if (curScope) {
      for (const n of curScope.nodes || []) {
        const kind = n.node_type === "fsm" ? "FSM" : "BLK";
        const k = `${kind}:${curScope.scope_id}:${n.label}`;
        if (seen.has(k)) continue;
        seen.add(k);
        entries.push({
          kind,
          label: n.label,
          detail: `${n.node_type} in ${curScope.scope_id}`,
          scopeId: curScope.scope_id,
          focusQuery: n.id,
        });
      }
    }
    for (const net of a.relevant_nets || []) {
      const stripped = (net.scope_path || []).filter((s) => s !== "TOP");
      let targetScope = stripped.join(".");
      if (a.top_module && targetScope && !scopeKeys.includes(targetScope)) {
        const idx = stripped.indexOf(a.top_module);
        if (idx >= 0) targetScope = stripped.slice(idx).join(".");
      }
      entries.push({
        kind: "NET",
        label: net.instance_path,
        detail: `${net.category} (${net.toggle_count}t)`,
        scopeId: scopeKeys.includes(targetScope) ? targetScope : state.activeScopeId || a.top_module || "",
        focusQuery: net.name,
      });
    }
    return entries;
  }

  function renderQuickFindList() {
    const listEl = $("quickFindList");
    const inp = $("quickFindInput");
    if (!listEl || !inp) return;
    const q = inp.value.trim().toLowerCase();
    const all = buildQuickFindEntries();
    qfItems = q
      ? all.filter(
          (x) =>
            x.label.toLowerCase().includes(q) || x.detail.toLowerCase().includes(q)
        ).slice(0, 40)
      : all.slice(0, 30);
    if (qfSelIdx >= qfItems.length) qfSelIdx = 0;

    listEl.innerHTML = "";
    if (qfItems.length === 0) {
      listEl.innerHTML = `<div class="val-detail" style="padding:8px;">No matching scopes, blocks, or nets.</div>`;
      return;
    }
    qfItems.forEach((item, idx) => {
      const btn = document.createElement("button");
      btn.className = `qf-item${idx === qfSelIdx ? " is-selected" : ""}`;
      btn.innerHTML = `
        <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
          <div><strong>${escapeHtml(item.label)}</strong></div>
          <div class="val-detail">${escapeHtml(item.detail)}</div>
        </div>
        <span class="qf-kind-tag">${escapeHtml(item.kind)}</span>`;
      btn.addEventListener("click", () => acceptQuickFind(item));
      listEl.appendChild(btn);
    });
  }

  function acceptQuickFind(item) {
    closeQuickFind();
    if (!item) return;
    if (item.scopeId) {
      setActiveTab("schematic");
      if (
        item.scopeId === state.activeScopeId &&
        item.focusQuery &&
        state.analysis &&
        state.analysis.schematics &&
        state.analysis.schematics[item.scopeId] &&
        schematicCtrl
      ) {
        schematicCtrl.focusElement(item.focusQuery);
        return;
      }
      state.pendingFocusQuery = item.focusQuery || "";
      setScope(item.scopeId, true);
    } else if (item.focusQuery && schematicCtrl) {
      setActiveTab("schematic");
      schematicCtrl.focusElement(item.focusQuery);
    }
  }

  function openQuickFind() {
    const ov = $("quickFindOverlay");
    const inp = $("quickFindInput");
    if (!ov || !inp) return;
    ov.style.display = "flex";
    inp.value = "";
    qfSelIdx = 0;
    renderQuickFindList();
    setTimeout(() => inp.focus(), 10);
  }

  function closeQuickFind() {
    const ov = $("quickFindOverlay");
    if (ov) ov.style.display = "none";
  }

  $("btnCloseSchemDetail")?.addEventListener("click", () => {
    const dm = $("schemDetailModal");
    if (dm) dm.style.display = "none";
  });
  $("schemDetailModal")?.addEventListener("click", (ev) => {
    if (ev.target === $("schemDetailModal")) {
      $("schemDetailModal").style.display = "none";
    }
  });

  function resolveLiveFsmState(fsmGraph) {
    if (!fsmGraph || !state.liveValues) return "";
    const targetVar = String(fsmGraph.state_var || "").toLowerCase();
    const vals = state.liveValues || {};
    let rawVal = "";
    for (const [k, v] of Object.entries(vals)) {
      const leaf = (k.split(".").pop() || "").toLowerCase();
      if (leaf === targetVar) {
        rawVal = String(v || "").trim();
        break;
      }
    }
    if (!rawVal) return "";
    const parsedNum = Number(rawVal.startsWith("0x") ? rawVal : rawVal.startsWith("0b") ? rawVal : /^\d+$/.test(rawVal) ? rawVal : NaN);
    for (const st of fsmGraph.states || []) {
      if (st.name.toLowerCase() === rawVal.toLowerCase()) return st.name;
      const numMatch = String(st.value || "").match(/^(?:\d+'[hbd])?([0-9a-fA-FxXzZ_]+)$/);
      if (numMatch && !Number.isNaN(parsedNum)) {
        const cleanHex = st.value.toLowerCase();
        let stNum = NaN;
        if (cleanHex.includes("'h")) stNum = parseInt(cleanHex.split("'h")[1].replace(/_/g, ""), 16);
        else if (cleanHex.includes("'b")) stNum = parseInt(cleanHex.split("'b")[1].replace(/_/g, ""), 2);
        else if (cleanHex.includes("'d")) stNum = parseInt(cleanHex.split("'d")[1].replace(/_/g, ""), 10);
        else if (/^\d+$/.test(cleanHex)) stNum = parseInt(cleanHex, 10);
        if (!Number.isNaN(stNum) && stNum === parsedNum) return st.name;
      }
    }
    return rawVal;
  }

  function renderFsmSvgMarkup(fsmGraph, activeStateName) {
    const states = (fsmGraph && fsmGraph.states) || [];
    const transitions = (fsmGraph && fsmGraph.transitions) || [];
    if (states.length === 0) return "";
    const W = 540;
    const H = 300;
    const cx = W * 0.5;
    const cy = H * 0.52;
    const radius = Math.min(108, 42 + states.length * 14);
    const pos = new Map();
    states.forEach((st, idx) => {
      const ang = -Math.PI * 0.5 + (2 * Math.PI * idx) / states.length;
      pos.set(st.name, {
        x: cx + Math.cos(ang) * radius,
        y: cy + Math.sin(ang) * radius,
      });
    });

    const parts = [
      `<svg viewBox="0 0 ${W} ${H}" class="fsm-svg" xmlns="http://www.w3.org/2000/svg">`,
      `<defs>`,
      `<marker id="fsmArr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="currentColor" opacity="0.75"/></marker>`,
      `<marker id="fsmArrRst" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#f59e0b"/></marker>`,
      `</defs>`,
    ];

    const pairSeen = new Map();
    for (const tr of transitions) {
      if (tr.is_reset || tr.from_state === "RESET") {
        const tp = pos.get(tr.to_state);
        if (tp) {
          parts.push(
            `<path d="M ${(tp.x - 42).toFixed(1)} ${(tp.y - 38).toFixed(1)} L ${(tp.x - 18).toFixed(1)} ${(tp.y - 18).toFixed(1)}" stroke="#f59e0b" stroke-width="1.5" stroke-dasharray="3 2" fill="none" marker-end="url(#fsmArrRst)"/>`,
            `<text x="${(tp.x - 46).toFixed(1)}" y="${(tp.y - 42).toFixed(1)}" font-size="9" fill="#f59e0b" text-anchor="end">RST</text>`
          );
        }
        continue;
      }
      const fp = pos.get(tr.from_state);
      const tp = pos.get(tr.to_state);
      if (!fp || !tp) continue;
      if (tr.from_state === tr.to_state) {
        const dx = fp.x - cx;
        const dy = fp.y - cy;
        const dlen = Math.hypot(dx, dy) || 1;
        const ux = (dx / dlen) * 34;
        const uy = (dy / dlen) * 34;
        parts.push(
          `<path d="M ${(fp.x + ux * 0.35 - uy * 0.25).toFixed(1)} ${(fp.y + uy * 0.35 + ux * 0.25).toFixed(1)} C ${(fp.x + ux * 1.4 - uy * 0.6).toFixed(1)} ${(fp.y + uy * 1.4 + ux * 0.6).toFixed(1)}, ${(fp.x + ux * 1.4 + uy * 0.6).toFixed(1)} ${(fp.y + uy * 1.4 - ux * 0.6).toFixed(1)}, ${(fp.x + ux * 0.35 + uy * 0.25).toFixed(1)} ${(fp.y + uy * 0.35 - ux * 0.25).toFixed(1)}" class="fsm-edge-path" marker-end="url(#fsmArr)"/>`
        );
        continue;
      }
      const pairKey = `${tr.from_state}->${tr.to_state}`;
      const revKey = `${tr.to_state}->${tr.from_state}`;
      const cnt = pairSeen.get(pairKey) || 0;
      pairSeen.set(pairKey, cnt + 1);
      const hasRev = transitions.some((o) => o.from_state === tr.to_state && o.to_state === tr.from_state);

      const dx = tp.x - fp.x;
      const dy = tp.y - fp.y;
      const dist = Math.hypot(dx, dy) || 1;
      const nx = -dy / dist;
      const ny = dx / dist;
      const nodeR = 24;
      const sx = fp.x + (dx / dist) * nodeR;
      const sy = fp.y + (dy / dist) * nodeR;
      const ex = tp.x - (dx / dist) * (nodeR + 2);
      const ey = tp.y - (dy / dist) * (nodeR + 2);
      const bend = (hasRev ? 20 : 10) + cnt * 14;
      const mx = (sx + ex) * 0.5 + nx * bend;
      const my = (sy + ey) * 0.5 + ny * bend;
      parts.push(
        `<path d="M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}" class="fsm-edge-path" marker-end="url(#fsmArr)"/>`
      );
      if (tr.condition) {
        const lx = (sx + ex) * 0.5 + nx * (bend * 0.62);
        const ly = (sy + ey) * 0.5 + ny * (bend * 0.62) - 3;
        const shortCond = tr.condition.length > 18 ? `${tr.condition.slice(0, 16)}..` : tr.condition;
        parts.push(
          `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" class="fsm-edge-label" text-anchor="middle">${escapeHtml(shortCond)}</text>`
        );
      }
    }

    for (const st of states) {
      const p = pos.get(st.name);
      if (!p) continue;
      const isLive = activeStateName && st.name === activeStateName;
      parts.push(
        `<g class="fsm-state-node${isLive ? " is-live" : ""}">`,
        `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="23" />`,
        `<text x="${p.x.toFixed(1)}" y="${(p.y + 3).toFixed(1)}" text-anchor="middle" class="fsm-state-name">${escapeHtml(st.name.length > 10 ? st.name.slice(0, 9) + "…" : st.name)}</text>`,
        `</g>`
      );
    }

    parts.push(`</svg>`);
    return parts.join("");
  }

  function renderFsmElkSvgMarkup(fsmGraph, elkLayout, activeStateName) {
    const states = (fsmGraph && fsmGraph.states) || [];
    const transitions = (fsmGraph && fsmGraph.transitions) || [];
    const visits = (fsmGraph && fsmGraph.state_visits) || {};
    if (!elkLayout || !Array.isArray(elkLayout.children) || elkLayout.children.length === 0) {
      return renderFsmSvgMarkup(fsmGraph, activeStateName);
    }
    const W = Math.max(320, Math.ceil((elkLayout.width || 460) + 12));
    const H = Math.max(180, Math.ceil((elkLayout.height || 240) + 12));
    const nodePos = new Map();
    for (const c of elkLayout.children) {
      nodePos.set(c.id, {
        x: c.x || 0,
        y: c.y || 0,
        w: c.width || 110,
        h: c.height || 40,
      });
    }

    const parts = [
      `<svg viewBox="0 0 ${W} ${H}" class="fsm-svg fsm-elk-svg" xmlns="http://www.w3.org/2000/svg">`,
      `<defs>`,
      `<marker id="fsmElkArr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="currentColor" opacity="0.78"/></marker>`,
      `<marker id="fsmElkArrRst" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#f59e0b"/></marker>`,
      `</defs>`,
    ];

    const edgeById = new Map();
    for (const le of elkLayout.edges || []) {
      edgeById.set(le.id, le);
    }

    transitions.forEach((tr, idx) => {
      if (tr.is_reset || tr.from_state === "RESET") {
        const tp = nodePos.get(`st_${tr.to_state}`);
        if (tp) {
          const sx = Math.max(6, tp.x - 22);
          const sy = Math.max(8, tp.y - 14);
          parts.push(
            `<path d="M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${(tp.x + 4).toFixed(1)} ${(tp.y + 6).toFixed(1)}" stroke="#f59e0b" stroke-width="1.6" stroke-dasharray="3 2" fill="none" marker-end="url(#fsmElkArrRst)"/>`,
            `<text x="${sx.toFixed(1)}" y="${Math.max(10, sy - 2).toFixed(1)}" font-size="8.5" fill="#f59e0b">RST</text>`
          );
        }
        return;
      }
      if (tr.from_state === tr.to_state) {
        const fp = nodePos.get(`st_${tr.from_state}`);
        if (fp) {
          const sx = fp.x + fp.w * 0.35;
          const ex = fp.x + fp.w * 0.65;
          const ty = Math.max(4, fp.y - 22);
          parts.push(
            `<path d="M ${sx.toFixed(1)} ${fp.y.toFixed(1)} C ${sx.toFixed(1)} ${ty.toFixed(1)}, ${ex.toFixed(1)} ${ty.toFixed(1)}, ${ex.toFixed(1)} ${fp.y.toFixed(1)}" class="fsm-edge-path" marker-end="url(#fsmElkArr)"/>`
          );
        }
        return;
      }
      const le = edgeById.get(`tr_${idx}`);
      if (!le || !le.sections || le.sections.length === 0) return;
      const pts = [le.sections[0].startPoint, ...(le.sections[0].bendPoints || []), le.sections[0].endPoint];
      const d = pts.map((p, pIdx) => `${pIdx === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
      parts.push(`<path d="${d}" class="fsm-edge-path" marker-end="url(#fsmElkArr)"/>`);
      if (tr.condition) {
        const mid = pts[Math.floor(pts.length / 2)];
        const prev = pts[Math.max(0, Math.floor(pts.length / 2) - 1)];
        const lx = (mid.x + prev.x) * 0.5;
        const ly = (mid.y + prev.y) * 0.5 - 4;
        const shortCond = tr.condition.length > 16 ? `${tr.condition.slice(0, 14)}..` : tr.condition;
        parts.push(
          `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" class="fsm-edge-label" text-anchor="middle">${escapeHtml(shortCond)}</text>`
        );
      }
    });

    for (const st of states) {
      const box = nodePos.get(`st_${st.name}`);
      if (!box) continue;
      const vInfo = visits[st.name];
      const hitCnt = vInfo ? vInfo.count : 0;
      const isLive = activeStateName && st.name === activeStateName;
      const shortName = st.name.length > 16 ? `${st.name.slice(0, 14)}..` : st.name;
      const subParts = [];
      if (st.encoding) subParts.push(st.encoding);
      if (hitCnt > 0) subParts.push(`${hitCnt}x`);
      const subLine = subParts.join(" • ");
      parts.push(
        `<g class="fsm-state-box${isLive ? " is-live" : ""}${hitCnt > 0 ? " is-visited" : ""}">`,
        `<rect x="${box.x.toFixed(1)}" y="${box.y.toFixed(1)}" width="${box.w.toFixed(1)}" height="${box.h.toFixed(1)}" rx="7" ry="7"/>`,
        `<text x="${(box.x + box.w * 0.5).toFixed(1)}" y="${(box.y + (subLine ? 18 : 21)).toFixed(1)}" text-anchor="middle" class="fsm-state-name">${escapeHtml(shortName)}</text>`,
        subLine
          ? `<text x="${(box.x + box.w * 0.5).toFixed(1)}" y="${(box.y + 33).toFixed(1)}" text-anchor="middle" class="fsm-state-sub">${escapeHtml(subLine)}</text>`
          : "",
        `</g>`
      );
    }

    parts.push(`</svg>`);
    return parts.join("");
  }

  function openSchemDetailModal(kind, node) {
    const dm = $("schemDetailModal");
    const titleEl = $("schemDetailTitle");
    const bodyEl = $("schemDetailBody");
    if (!dm || !titleEl || !bodyEl || !node) return;
    bodyEl.innerHTML = "";

    if (Array.isArray(node.hazards) && node.hazards.length > 0) {
      const hzBox = document.createElement("div");
      hzBox.className = "detail-hazard-box";
      hzBox.innerHTML = node.hazards
        .map((hz) => `<div><strong>${escapeHtml(hz.kind.toUpperCase())}:</strong> ${escapeHtml(hz.message)}</div>`)
        .join("");
      bodyEl.appendChild(hzBox);
    }

    if (kind === "fsm" && node.fsm_graph) {
      const fg = node.fsm_graph;
      const activeSt = resolveLiveFsmState(fg);
      titleEl.textContent = `FSM State Diagram — ${fg.state_var} (${fg.states.length} states)`;
      const svgWrap = document.createElement("div");
      svgWrap.className = "fsm-svg-wrap";
      const renderFsmBody = (markup) => {
        svgWrap.innerHTML =
          markup +
          (activeSt
            ? `<div class="val-detail" style="margin-top:4px;">@cursor active state: <strong>${escapeHtml(activeSt)}</strong></div>`
            : "");
      };
      renderFsmBody(renderFsmSvgMarkup(fg, activeSt));
      bodyEl.appendChild(svgWrap);
      if (schematicCtrl && typeof schematicCtrl.layoutFsmGraph === "function") {
        void schematicCtrl
          .layoutFsmGraph(fg)
          .then((elkLayout) => {
            if (elkLayout && svgWrap.isConnected) {
              renderFsmBody(renderFsmElkSvgMarkup(fg, elkLayout, activeSt));
            }
          })
          .catch(() => {});
      }

      const visits = fg.state_visits || {};
      const visitKeys = Object.keys(visits);
      if (visitKeys.length > 0) {
        const visitBox = document.createElement("div");
        visitBox.className = "detail-list";
        visitBox.innerHTML = `<div class="val-detail" style="font-weight:600;">Recorded State Entries (click time to scrub VaporView &amp; Schematic)</div>`;
        for (const stName of visitKeys) {
          const info = visits[stName];
          const vRow = document.createElement("div");
          vRow.className = "detail-row";
          const timesHtml = (info.sample_times || [])
            .slice(0, 8)
            .map((t) => `<button class="cov-line-pill fsm-time-pill" data-t="${t}">@${escapeHtml(formatWaveTimeLabel(t))}</button>`)
            .join("");
          vRow.innerHTML = `
            <div><strong>${escapeHtml(stName)}</strong> <span class="tree-cov-pill cov-hi">${info.count}×</span></div>
            <div class="toolbar-inline" style="flex-wrap:wrap;justify-content:flex-end;">${timesHtml}</div>`;
          vRow.querySelectorAll(".fsm-time-pill").forEach((btn) => {
            btn.addEventListener("click", () => {
              const tNs = Number(btn.getAttribute("data-t") || 0);
              seekScrubberTime(tNs);
            });
          });
          visitBox.appendChild(vRow);
        }
        bodyEl.appendChild(visitBox);
      }

      const tbl = document.createElement("div");
      tbl.className = "detail-list";
      for (const tr of fg.transitions || []) {
        const row = document.createElement("div");
        row.className = "detail-row";
        row.innerHTML = `
          <div><strong>${escapeHtml(tr.from_state)}</strong> → <strong>${escapeHtml(tr.to_state)}</strong>${tr.condition ? ` <span class="val-detail">[${escapeHtml(tr.condition)}]</span>` : ""}${tr.is_reset ? ` <span class="test-badge skip">RST</span>` : ""}</div>
          ${node.file_path && tr.line ? `<button class="btn-ghost">L${tr.line}</button>` : ""}`;
        row.querySelector("button")?.addEventListener("click", () => {
          vscode.postMessage({ type: "openLocation", filePath: node.file_path, line: tr.line });
        });
        tbl.appendChild(row);
      }
      bodyEl.appendChild(tbl);
    } else if (kind === "lint") {
      const ls = (state.analysis && state.analysis.lint_summary) || null;
      const manifest = (state.analysis && state.analysis.scope_manifest) || {};
      const perScope = (ls && ls.per_scope) || {};
      const allScopeIds = Array.from(
        new Set([...Object.keys(manifest), ...Object.keys(perScope)])
      );
      const errTot = ls ? ls.total_errors || 0 : 0;
      const warnTot = ls ? ls.total_warnings || 0 : 0;
      const astTot = ls ? ls.total_ast_hazards || 0 : 0;
      titleEl.textContent = `Block-Level Module & Lint Summary (${allScopeIds.length} scopes • ${errTot} err, ${warnTot} warn, ${astTot} AST)`;

      const wrap = document.createElement("div");
      wrap.style.overflowX = "auto";
      const tbl = document.createElement("table");
      tbl.className = "lint-table";
      tbl.innerHTML = `<thead><tr><th>Module / Submodule</th><th>Blocks</th><th>Err</th><th>Warn</th><th>Latch</th><th>Undrv</th><th>MDrv</th><th>CDC</th><th>Dead</th><th>Codes</th></tr></thead><tbody></tbody>`;
      const tbody = tbl.querySelector("tbody");
      const sorted = allScopeIds.sort((a, b) => {
        const ca = (perScope[a] && perScope[a].total) || 0;
        const cb = (perScope[b] && perScope[b].total) || 0;
        return cb - ca || a.localeCompare(b);
      });
      for (const sid of sorted) {
        const c = perScope[sid] || {
          errors: 0,
          warnings: 0,
          latches: 0,
          undriven: 0,
          multi_driver: 0,
          cdc: 0,
          dead_logic: 0,
          total: 0,
          codes: [],
        };
        const m = manifest[sid];
        const tr = document.createElement("tr");
        tr.className = "lint-row";
        tr.title = "Click to drill into this module/submodule in schematic";
        const modHint = m && m.orig_name ? ` (${m.orig_name})` : "";
        tr.innerHTML = `
          <td><strong>${escapeHtml(sid)}</strong><span class="val-detail">${escapeHtml(modHint)}</span></td>
          <td>${m ? m.node_count : 0}</td>
          <td class="${c.errors > 0 ? "lint-bad" : ""}">${c.errors}</td>
          <td class="${c.warnings > 0 ? "lint-warn" : ""}">${c.warnings}</td>
          <td class="${c.latches > 0 ? "lint-bad" : ""}">${c.latches}</td>
          <td class="${c.undriven > 0 ? "lint-warn" : ""}">${c.undriven}</td>
          <td class="${c.multi_driver > 0 ? "lint-bad" : ""}">${c.multi_driver}</td>
          <td class="${c.cdc > 0 ? "lint-warn" : ""}">${c.cdc}</td>
          <td>${c.dead_logic}</td>
          <td class="val-detail">${escapeHtml((c.codes || []).slice(0, 4).join(", "))}</td>`;
        tr.addEventListener("click", () => {
          modal.style.display = "none";
          setScope(sid);
        });
        tbody.appendChild(tr);
      }
      wrap.appendChild(tbl);
      bodyEl.appendChild(wrap);

      const issues = (ls && Array.isArray(ls.issues) && ls.issues) || [];
      if (issues.length > 0) {
        const hdr = document.createElement("div");
        hdr.className = "val-detail";
        hdr.style.fontWeight = "600";
        hdr.style.margin = "8px 0 4px";
        hdr.textContent = `Verilator Lint Findings (${issues.length})`;
        bodyEl.appendChild(hdr);
        const list = document.createElement("div");
        list.className = "detail-list";
        for (const it of issues.slice(0, 200)) {
          const row = document.createElement("div");
          row.className = "detail-row";
          const cls = it.severity === "error" ? "lint-bad" : "lint-warn";
          row.innerHTML = `
            <div><span class="${cls}">[${escapeHtml(it.code)}]</span> ${escapeHtml(it.message)} <span class="val-detail">${escapeHtml(it.scope_id || basename(it.file_path))}:${it.line}</span></div>
            ${it.file_path ? `<button class="btn-ghost">Open</button>` : ""}`;
          row.querySelector("button")?.addEventListener("click", () => {
            vscode.postMessage({ type: "openLocation", filePath: it.file_path, line: it.line || 1 });
          });
          list.appendChild(row);
        }
        bodyEl.appendChild(list);
      } else if (astTot === 0) {
        const okDiv = document.createElement("div");
        okDiv.className = "lint-ok";
        okDiv.style.marginTop = "6px";
        okDiv.textContent = "Zero Verilator -Wall lint warnings or AST hazards across all scopes.";
        bodyEl.appendChild(okDiv);
      }
    } else if (kind === "cluster" && Array.isArray(node.cluster_members)) {
      titleEl.textContent = `Logic Cluster — ${node.label} (${node.cluster_members.length} blocks)`;
      if (node.expr_summary) {
        const exprEl = document.createElement("div");
        exprEl.className = "val-detail";
        exprEl.style.marginBottom = "6px";
        exprEl.textContent = `Summary: ${node.expr_summary}`;
        bodyEl.appendChild(exprEl);
      }
      const list = document.createElement("div");
      list.className = "detail-list";
      for (const m of node.cluster_members) {
        const row = document.createElement("div");
        row.className = "detail-row";
        row.innerHTML = `
          <div>
            <strong>${escapeHtml(m.label)}</strong> <span class="qf-kind-tag">${escapeHtml(m.kind)}</span>
            ${m.clock ? `<span class="val-detail"> • clk:${escapeHtml(m.clock)}</span>` : ""}
            ${m.expr_summary ? `<div class="val-detail">${escapeHtml(m.expr_summary)}</div>` : ""}
          </div>
          ${node.file_path && m.line ? `<button class="btn-ghost">L${m.line}</button>` : ""}`;
        row.querySelector("button")?.addEventListener("click", () => {
          vscode.postMessage({ type: "openLocation", filePath: node.file_path, line: m.line });
        });
        list.appendChild(row);
      }
      bodyEl.appendChild(list);
    } else if (kind === "array" && Array.isArray(node.array_members)) {
      titleEl.textContent = `Generated Array Stack — ${node.label} (${node.array_members.length} instances)`;
      const ctrlRow = document.createElement("div");
      ctrlRow.className = "toolbar-inline";
      ctrlRow.style.marginBottom = "8px";
      const toggleBtn = document.createElement("button");
      toggleBtn.className = "btn-secondary";
      toggleBtn.textContent = node.collapsed_count ? "Expand Stack on Canvas" : "Fold Stack on Canvas";
      toggleBtn.addEventListener("click", () => {
        if (node.array_group && schematicCtrl) {
          schematicCtrl.toggleArrayGroup(node.array_group);
          dm.style.display = "none";
        }
      });
      ctrlRow.appendChild(toggleBtn);
      bodyEl.appendChild(ctrlRow);

      const list = document.createElement("div");
      list.className = "detail-list";
      for (const mem of node.array_members) {
        const row = document.createElement("div");
        row.className = "detail-row";
        row.innerHTML = `
          <div><strong>${escapeHtml(mem.instance_name)}</strong> <span class="val-detail">(${escapeHtml(mem.scope_id)})</span></div>
          <div class="toolbar-inline">
            ${node.file_path && mem.line ? `<button class="btn-ghost btn-mem-loc">L${mem.line}</button>` : ""}
            <button class="btn-secondary btn-mem-open">Open Scope</button>
          </div>`;
        row.querySelector(".btn-mem-loc")?.addEventListener("click", () => {
          vscode.postMessage({ type: "openLocation", filePath: node.file_path, line: mem.line });
        });
        row.querySelector(".btn-mem-open")?.addEventListener("click", () => {
          dm.style.display = "none";
          setScope(mem.scope_id, true);
        });
        list.appendChild(row);
      }
      bodyEl.appendChild(list);
    } else if (kind === "memory") {
      const arrays = (state.analysis && state.analysis.memory_arrays) || [];
      titleEl.textContent = `Register Files & Memory Arrays (${arrays.length})`;
      if (arrays.length === 0) {
        bodyEl.innerHTML = `<div class="val-detail">No register files or memory arrays (>= 8 entries) detected in the current design.</div>`;
        dm.style.display = "flex";
        return;
      }
      const idx = Math.max(0, Math.min(arrays.length - 1, state.memInspectorState.idx || 0));
      state.memInspectorState.idx = idx;
      const activeArr = arrays[idx];
      const tabsRow = document.createElement("div");
      tabsRow.className = "mem-tabs-row";
      arrays.forEach((arr, aIdx) => {
        const b = document.createElement("button");
        b.className = `btn-ghost${aIdx === idx ? " active-toggle" : ""}`;
        b.textContent = `${arr.name} (${arr.depth}x${arr.width}b)`;
        b.addEventListener("click", () => {
          state.memInspectorState.idx = aIdx;
          state.memInspectorState.values = {};
          state.memInspectorState.loading = true;
          vscode.postMessage({ type: "queryMemoryArray", array: arr, time: state.currentTimeNs });
          openSchemDetailModal("memory", { label: "Memory & Register Arrays" });
        });
        tabsRow.appendChild(b);
      });
      bodyEl.appendChild(tabsRow);

      const metaBar = document.createElement("div");
      metaBar.className = "toolbar-inline";
      metaBar.style.marginBottom = "8px";
      metaBar.style.justifyContent = "space-between";
      metaBar.innerHTML = `
        <span class="val-detail">${escapeHtml(activeArr.scope_id)}.<strong>${escapeHtml(activeArr.name)}</strong> • ${activeArr.depth}×${activeArr.width}b (${activeArr.active_elements || 0} active)</span>
        <div class="toolbar-inline">
          ${activeArr.file_path && activeArr.line ? `<button class="btn-ghost" id="btnMemOpenLoc">L${activeArr.line}</button>` : ""}
          <button class="btn-ghost" id="btnMemFocusScope">Scope</button>
          <button class="btn-secondary" id="btnMemRefresh">Refresh @cursor</button>
        </div>`;
      bodyEl.appendChild(metaBar);
      metaBar.querySelector("#btnMemOpenLoc")?.addEventListener("click", () => {
        vscode.postMessage({ type: "openLocation", filePath: activeArr.file_path, line: activeArr.line });
      });
      metaBar.querySelector("#btnMemFocusScope")?.addEventListener("click", () => {
        dm.style.display = "none";
        setScope(activeArr.scope_id, true);
      });
      metaBar.querySelector("#btnMemRefresh")?.addEventListener("click", () => {
        state.memInspectorState.loading = true;
        state.memInspectorState.queriedKey = `${activeArr.instance_path}@${state.currentTimeNs}`;
        vscode.postMessage({ type: "queryMemoryArray", array: activeArr, time: state.currentTimeNs });
        openSchemDetailModal("memory", { label: "Memory & Register Arrays" });
      });

      const curQueryKey = `${activeArr.instance_path}@${state.currentTimeNs}`;
      if (state.memInspectorState.queriedKey !== curQueryKey && !state.memInspectorState.loading) {
        state.memInspectorState.loading = true;
        state.memInspectorState.queriedKey = curQueryKey;
        vscode.postMessage({ type: "queryMemoryArray", array: activeArr, time: state.currentTimeNs });
      }

      const showLimit = Math.min(32, activeArr.depth || 32);
      const grid = document.createElement("div");
      grid.className = "mem-grid";
      const tmpl = activeArr.elem_template || `${activeArr.instance_path}[{i}]`;
      for (let i = 0; i < showLimit; i++) {
        const ep = tmpl.replace("{i}", String(i));
        const val = (state.memInspectorState.values && state.memInspectorState.values[ep]) ||
          (activeArr.elem_template ? "—" : "(not dumped to FST)");
        const nonZero = val && val !== "—" && val !== "(not dumped to FST)" && !/^[0-9]+'h0+$|^[0-9]+'b0+$/.test(val);
        const cell = document.createElement("div");
        cell.className = `mem-cell${nonZero ? " is-nonzero" : ""}`;
        const label = `[${i}]`;
        cell.innerHTML = `<span class="mem-addr">${escapeHtml(label)}</span><span class="mem-val">${escapeHtml(val)}</span>`;
        grid.appendChild(cell);
      }
      bodyEl.appendChild(grid);
      if (activeArr.depth > showLimit) {
        const note = document.createElement("div");
        note.className = "val-detail";
        note.style.marginTop = "6px";
        note.textContent = `Showing first ${showLimit} of ${activeArr.depth} words (use VaporView wave search for deep indices).`;
        bodyEl.appendChild(note);
      }
    } else {
      titleEl.textContent = node.label || "Block Details";
      bodyEl.innerHTML = `<div class="val-detail">${escapeHtml(node.subtitle || "")}</div>`;
    }

    dm.style.display = "flex";
  }

  $("btnQuickFind")?.addEventListener("click", openQuickFind);
  $("quickFindOverlay")?.addEventListener("click", (ev) => {
    if (ev.target === $("quickFindOverlay")) closeQuickFind();
  });
  $("quickFindInput")?.addEventListener("input", () => {
    qfSelIdx = 0;
    renderQuickFindList();
  });
  $("quickFindInput")?.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      closeQuickFind();
    } else if (ev.key === "ArrowDown") {
      ev.preventDefault();
      if (qfItems.length > 0) qfSelIdx = (qfSelIdx + 1) % qfItems.length;
      renderQuickFindList();
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      if (qfItems.length > 0) qfSelIdx = (qfSelIdx - 1 + qfItems.length) % qfItems.length;
      renderQuickFindList();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      if (qfItems[qfSelIdx]) acceptQuickFind(qfItems[qfSelIdx]);
    }
  });
  window.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") {
      ev.preventDefault();
      openQuickFind();
    }
  });

  // ---------- Console Filters ----------
  function applyLogFilters() {
    const box = $("logBox");
    if (!box) return;
    const f = state.logFilter;
    const q = state.logSearch;
    for (const child of box.children) {
      let show = true;
      if (f === "err" && !child.classList.contains("is-err")) show = false;
      else if (f === "warn" && !child.classList.contains("is-warn") && !child.classList.contains("is-err")) show = false;
      else if (f === "vv" && !child.classList.contains("is-vv") && !/PASS|FAIL|SUMMARY/i.test(child.textContent || "")) show = false;
      if (show && q && !(child.textContent || "").toLowerCase().includes(q)) {
        show = false;
      }
      child.classList.toggle("is-hidden", !show);
    }
  }

  document.querySelectorAll(".log-pill[data-log-filter]").forEach((pill) => {
    pill.addEventListener("click", () => {
      document.querySelectorAll(".log-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      state.logFilter = pill.getAttribute("data-log-filter") || "all";
      applyLogFilters();
    });
  });
  $("logSearchInput")?.addEventListener("input", (ev) => {
    state.logSearch = ev.target.value.trim().toLowerCase();
    applyLogFilters();
  });

  // ---------- Nets Filter & Clear Log ----------
  $("netSearchInput")?.addEventListener("input", (ev) => {
    state.netSearch = ev.target.value.trim().toLowerCase();
    state.netsPageLimit = Number(state.meta?.maxRenderedSignals || 500) || 500;
    renderNetsList();
  });

  document.querySelectorAll(".cat-pill[data-cat]").forEach((pill) => {
    pill.addEventListener("click", () => {
      document.querySelectorAll(".cat-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      state.netFilterCat = pill.getAttribute("data-cat") || "all";
      state.netsPageLimit = Number(state.meta?.maxRenderedSignals || 500) || 500;
      renderNetsList();
    });
  });

  $("btnClearLog")?.addEventListener("click", () => {
    const box = $("logBox");
    if (box) box.innerHTML = "";
  });

  // ---------- Rendering Functions ----------
  function renderStatusAndChrome() {
    const meta = state.meta;
    if (!meta) return;

    const running = Boolean(meta.running);
    const paused = running && Boolean(meta.paused);
    if ($("btnRun")) $("btnRun").disabled = running;
    if ($("btnElaborate")) $("btnElaborate").disabled = running;
    if ($("btnCleanRun")) $("btnCleanRun").disabled = running;
    if ($("btnStop")) $("btnStop").disabled = !running;
    const pauseBtn = $("btnPauseRun");
    if (pauseBtn) {
      pauseBtn.disabled = !running;
      pauseBtn.classList.toggle("active-toggle", paused);
      pauseBtn.title = paused
        ? "Resume Active Run (SIGCONT)"
        : "Pause Active Run (SIGSTOP)";
      const icon = pauseBtn.querySelector("i");
      if (icon) {
        icon.className = paused
          ? "codicon codicon-debug-continue"
          : "codicon codicon-debug-pause";
      }
    }

    const scopeCount = state.analysis
      ? state.analysis.total_scopes ||
        Object.keys(state.analysis.scope_manifest || state.analysis.schematics || {}).length
      : 0;
    const hasSchematics = scopeCount > 0;
    const hasWave = Boolean(
      meta.latestWaveformPath ||
        (meta.lastResult && meta.lastResult.waveformPath) ||
        (meta.history && meta.history.some((h) => Boolean(h.waveformPath)))
    );

    if ($("btnPopSchematic")) $("btnPopSchematic").disabled = !hasSchematics;
    if ($("btnOpenWave")) $("btnOpenWave").disabled = !hasWave;
    if ($("btnReapplyChip")) {
      $("btnReapplyChip").style.display = hasWave ? "inline-block" : "none";
    }
    if ($("btnApplyNets")) {
      $("btnApplyNets").disabled = !hasWave;
    }

    const pill = $("statusPill");
    if (pill) {
      const labelMap = {
        idle: "Idle",
        running: "Running",
        paused: "Paused",
        pass: "PASS",
        fail: "FAIL",
        stopped: "Stopped",
        error: "Error",
      };
      const st = paused ? "paused" : running ? "running" : meta.status || "idle";
      pill.textContent = labelMap[st] || st;
      pill.className = `status-pill ${st}`;
    }

    const statusMeta = $("statusMeta");
    if (statusMeta) {
      if (running && meta.stageDetail) {
        statusMeta.textContent = meta.stageDetail;
      } else if (state.analysis && state.analysis.mode === "elaborate") {
        const modCnt =
          state.analysis.total_scopes ||
          Object.keys(state.analysis.scope_manifest || state.analysis.schematics || {}).length;
        statusMeta.textContent = `Elaborated ${modCnt} scope(s) in ${Number(state.analysis.analyze_ms || 0).toFixed(0)}ms`;
      } else if (meta.lastResult) {
        const total = (meta.lastResult.testResults || []).length;
        const pass = (meta.lastResult.testResults || []).filter((t) => t.status === "pass").length;
        statusMeta.textContent = `${meta.lastResult.passed ? "PASS" : "FAIL"} (${pass}/${total}) • ${Number(meta.lastResult.durationSec || 0).toFixed(2)}s`;
      } else {
        const pr = meta.activeProjectRoot ? basename(meta.activeProjectRoot) : "No workspace";
        statusMeta.textContent = pr;
      }
    }

    const docChip = $("btnDoctor");
    const docChipLabel = $("doctorChipLabel");
    if (docChip) {
      const rep = meta.doctorReport;
      if (!rep) {
        docChip.className = "doctor-chip";
        if (docChipLabel) docChipLabel.textContent = "Tools";
      } else {
        const allOk = Boolean(rep.verilator_ok && rep.analyzer_ok && rep.cocotb_ok && rep.pyuvm_ok && rep.libpython_ok);
        docChip.className = `doctor-chip ${allOk ? "ok" : "warn"}`;
        if (docChipLabel) docChipLabel.textContent = allOk ? "Tools OK" : `${(rep.issues || []).length || 1} Issue`;
      }
    }

    const progressFill = $("progressFill");
    if (progressFill) {
      const st = meta.stage || "idle";
      const idx = PIPELINE_STAGES.indexOf(st);
      let pct = 0;
      let cls = "progress-fill";
      if (running) {
        pct = idx >= 0 ? Math.round(((idx + 1) / PIPELINE_STAGES.length) * 92) : 18;
        cls += " active";
      } else if (meta.status === "pass" || st === "done") {
        pct = 100;
        cls += " pass";
      } else if (meta.status === "fail" || st === "error") {
        pct = 100;
        cls += " error";
      }
      progressFill.style.width = `${pct}%`;
      progressFill.className = cls;
    }

    const rtlCountPill = $("rtlCountPill");
    if (rtlCountPill) {
      const nRtl = ((meta.config && meta.config.rtlFiles) || []).length;
      rtlCountPill.textContent = `${nRtl} file${nRtl === 1 ? "" : "s"}`;
    }

    const dataCountBadge = $("dataCountBadge");
    if (dataCountBadge) {
      const nData = ((meta.config && meta.config.dataFiles) || []).length;
      dataCountBadge.style.display = nData > 0 ? "inline-flex" : "none";
      dataCountBadge.textContent = `${nData} data`;
    }

    const buildSummaryPill = $("buildSummaryPill");
    if (buildSummaryPill && meta.config) {
      const tf = String(meta.config.traceFormat || "fst").toUpperCase();
      const cov = meta.config.enableCoverage ? "Cov ON" : "Cov OFF";
      const ast = meta.config.enableAssertions !== false ? "SVA" : "";
      buildSummaryPill.textContent = [tf, cov, ast].filter(Boolean).join(" · ");
    }

    const vvBadge = $("vaporviewBadge");
    if (vvBadge) {
      const sync = meta.vaporviewSync;
      if (sync && sync.status && sync.status !== "idle") {
        vvBadge.style.display = "inline-block";
        vvBadge.className = `vv-sync-badge ${sync.status}`;
        vvBadge.title = sync.message || "";
        vvBadge.textContent =
          sync.status === "synced"
            ? `Wave ${sync.addedCount} nets`
            : sync.status === "partial"
            ? `Wave partial (${sync.addedCount})`
            : sync.status === "failed"
            ? "Wave sync err"
            : "Wave skipped";
      } else {
        vvBadge.style.display = "none";
      }
    }

    updatePipelineStepper(meta.stage || "idle", running, meta.status);
    updateTabBadges();
  }

  function updatePipelineStepper(stage, running, status) {
    const steps = document.querySelectorAll(".pipe-step[data-stage]");
    if (!steps.length) return;

    const activeIdx = PIPELINE_STAGES.indexOf(stage);
    const isDone = stage === "done" || (!running && status === "pass");
    const isErr = stage === "error" || (!running && status === "fail");

    steps.forEach((stepEl) => {
      const s = stepEl.getAttribute("data-stage") || "";
      const idx = PIPELINE_STAGES.indexOf(s);
      stepEl.classList.remove("done", "active", "error");
      if (isDone) {
        stepEl.classList.add("done");
      } else if (running && activeIdx >= 0) {
        if (idx < activeIdx) stepEl.classList.add("done");
        else if (idx === activeIdx) stepEl.classList.add("active");
      } else if (isErr) {
        if (activeIdx >= 0) {
          if (idx < activeIdx) stepEl.classList.add("done");
          else if (idx === activeIdx) stepEl.classList.add("error");
        } else if (idx === 0) {
          stepEl.classList.add("error");
        }
      }
    });
  }

  function updateTabBadges() {
    const schemCnt = state.analysis
      ? state.analysis.total_scopes ||
        Object.keys(state.analysis.scope_manifest || state.analysis.schematics || {}).length
      : 0;
    const netCnt =
      state.analysis && Array.isArray(state.analysis.relevant_nets)
        ? state.analysis.relevant_nets.filter((n) => n.selected).length
        : 0;
    const diagCnt =
      state.meta && Array.isArray(state.meta.diagnostics) ? state.meta.diagnostics.length : 0;

    if ($("schemCountBadge")) $("schemCountBadge").textContent = String(schemCnt);
    if ($("netsCountBadge")) $("netsCountBadge").textContent = String(netCnt);
    const diagBadge = $("diagCountBadge");
    if (diagBadge) {
      diagBadge.textContent = String(diagCnt);
      diagBadge.style.display = diagCnt > 0 ? "inline-block" : "none";
    }
  }

  function renderPresetAndBanners() {
    const meta = state.meta;
    if (!meta || mode === "schematic-only") return;

    const presets = (meta.scan && meta.scan.presets) || [];
    const presetCard = $("presetCard");
    const presetSelect = $("presetSelect");
    if (presetCard && presetSelect) {
      if (presets.length > 0) {
        presetCard.style.display = "flex";
        presetSelect.innerHTML = "";
        for (const p of presets) {
          const opt = document.createElement("option");
          opt.value = p.id;
          opt.textContent = `${p.name} (${p.rtlCount} RTL, ${p.testCount} TB${p.topModule ? `, top: ${p.topModule}` : ""})`;
          presetSelect.appendChild(opt);
        }
        presetSelect.value = meta.scan.activePresetId || presets[0].id;
      } else {
        presetCard.style.display = "none";
      }
    }

    // Validation banner
    const valBanner = $("validationBanner");
    const issues = meta.validationIssues || [];
    if (valBanner) {
      if (issues.length === 0) {
        valBanner.style.display = "none";
        valBanner.innerHTML = "";
      } else {
        valBanner.style.display = "block";
        valBanner.className = `validation-banner${
          issues.some((i) => i.severity === "error") ? " has-errors" : ""
        }`;
        valBanner.innerHTML = issues
          .map(
            (iss) => `
          <div class="val-item">
            <div>
              <div><span class="val-sev ${iss.severity}">${escapeHtml(iss.severity)}</span>${escapeHtml(iss.message)}</div>
              ${iss.detail ? `<div class="val-detail">${escapeHtml(iss.detail)}</div>` : ""}
            </div>
            ${
              iss.quickFixId
                ? `<button class="btn-secondary btn-quick-fix" data-fix="${escapeHtml(iss.quickFixId)}">${escapeHtml(iss.quickFixLabel || "Fix")}</button>`
                : ""
            }
          </div>`
          )
          .join("");
        valBanner.querySelectorAll(".btn-quick-fix").forEach((btn) => {
          btn.addEventListener("click", () => {
            vscode.postMessage({
              type: "quickFix",
              quickFixId: btn.getAttribute("data-fix"),
            });
          });
        });
      }
    }

    // Doctor banner
    const docBanner = $("doctorBanner");
    const doc = meta.doctorReport;
    if (docBanner) {
      const hasProblems =
        doc &&
        (!doc.verilator_ok ||
          !doc.cocotb_ok ||
          !doc.pyuvm_ok ||
          !doc.libpython_ok ||
          !doc.analyzer_ok ||
          (doc.issues && doc.issues.length > 0));
      const shouldShow = doc && !state.doctorDismissed && (state.doctorExplicit || hasProblems);
      if (!shouldShow) {
        docBanner.style.display = "none";
      } else {
        docBanner.style.display = "block";
        const pills = [
          {
            label: `Verilator ${(doc.verilator_version || "").replace(/^Verilator\s+/i, "").split(/\s+/)[0] || ""}`.trim(),
            ok: doc.verilator_ok,
          },
          { label: `Python ${doc.python_version || ""}`, ok: doc.python_ok },
          { label: `cocotb ${doc.cocotb_version || ""}`, ok: doc.cocotb_ok },
          { label: `pyuvm ${doc.pyuvm_version || "missing"}`, ok: doc.pyuvm_ok },
          { label: "libpython", ok: doc.libpython_ok },
          { label: "ccache", ok: doc.ccache_ok },
          { label: "verif-analyzer", ok: doc.analyzer_ok },
          { label: `VaporView ${doc.vaporview_version || ""}`, ok: doc.vaporview_ok },
        ];
        docBanner.innerHTML = `
          <div class="card-header" style="margin-bottom:4px;">
            <span class="card-title">Toolchain Health Doctor</span>
            <div class="toolbar-inline">
              ${
                hasProblems
                  ? `<button id="btnInstallToolchain" class="btn-secondary" title="Open integrated terminal to bootstrap Verilator, cocotb, pyuvm & Rust analyzer">Install / Repair</button>`
                  : ""
              }
              <button id="btnDismissDoc" class="mini-icon-btn" title="Hide">×</button>
            </div>
          </div>
          <div class="doctor-grid">
            ${pills
              .map(
                (p) =>
                  `<span class="doc-pill ${p.ok ? "ok" : "bad"}">${p.ok ? "✓" : "✗"} ${escapeHtml(p.label.trim())}</span>`
              )
              .join("")}
          </div>
          ${
            doc.issues && doc.issues.length > 0
              ? `<div class="val-detail" style="margin-top:5px;">${doc.issues.map((i) => `• ${escapeHtml(i)}`).join("<br/>")}</div>`
              : `<div class="val-detail" style="margin-top:5px;color:#56d364;">All core simulation &amp; waveform tools look healthy.</div>`
          }`;
        $("btnInstallToolchain")?.addEventListener("click", () => {
          vscode.postMessage({ type: "installToolchain" });
        });
        $("btnDismissDoc")?.addEventListener("click", () => {
          state.doctorDismissed = true;
          state.doctorExplicit = false;
          docBanner.style.display = "none";
        });
      }
    }
  }

  function renderRtlList() {
    const meta = state.meta;
    const listEl = $("rtlFileList");
    if (!meta || !listEl || mode === "schematic-only") return;

    const cfg = meta.config || {};
    const checkedFiles = cfg.rtlFiles || [];
    const scannedFiles = (meta.scan && meta.scan.rtlFiles) || [];
    const modules = (meta.scan && meta.scan.modules) || [];

    const checkedNorm = new Set(checkedFiles.map((f) => f.toLowerCase()));
    const uncheckedFiles = scannedFiles.filter((f) => !checkedNorm.has(f.toLowerCase()));

    const rolesByFile = new Map();
    for (const m of modules) {
      const key = String(m.filePath || "").toLowerCase();
      const bucket = rolesByFile.get(key) || [];
      bucket.push(m);
      rolesByFile.set(key, bucket);
    }

    const checkedVisible = checkedFiles.filter((fp) => {
      const mods = rolesByFile.get(fp.toLowerCase()) || [];
      const isPureSvTb =
        mods.length > 0 &&
        mods.every((m) => m.isTestbench || m.name === cfg.svTbTopModule) &&
        !mods.some((m) => m.name === cfg.topModule);
      return !isPureSvTb;
    });
    const uncheckedVisible = uncheckedFiles.filter((fp) => {
      const mods = rolesByFile.get(fp.toLowerCase()) || [];
      return !(mods.length > 0 && mods.every((m) => m.isTestbench));
    });

    if (checkedVisible.length === 0 && uncheckedVisible.length === 0) {
      listEl.innerHTML = `<div class="val-detail" style="padding:6px 4px;">No RTL design sources in list yet. Click <strong>Upload</strong> or drag &amp; drop <code>.v</code> / <code>.sv</code> / <code>.f</code> files above.</div>`;
      return;
    }

    const unusedSet = new Set(
      (cfg.pruneUninstantiated !== false && meta.rtlHierarchy && Array.isArray(meta.rtlHierarchy.unusedFiles)
        ? meta.rtlHierarchy.unusedFiles
        : []
      ).map((f) => f.toLowerCase())
    );

    listEl.innerHTML = "";
    const addRow = (fp, idx, isChecked) => {
      const mods = rolesByFile.get(fp.toLowerCase()) || [];
      const isUnused = isChecked && unusedSet.has(fp.toLowerCase());
      let role = "RTL";
      let roleCls = "rtl";
      if (mods.some((m) => m.name === cfg.topModule)) {
        role = "TOP";
        roleCls = "top";
      } else if (isUnused) {
        role = "UNUSED";
        roleCls = "unused";
      } else if (mods.some((m) => m.kind === "package")) {
        role = "PKG";
        roleCls = "pkg";
      } else if (mods.some((m) => m.kind === "interface")) {
        role = "IF";
        roleCls = "if";
      }

      const row = document.createElement("div");
      row.className = `file-item${isChecked ? "" : " unchecked"}${isUnused ? " is-unused" : ""}`;
      row.innerHTML = `
        <input type="checkbox" class="rtl-chk" ${isChecked ? "checked" : ""} title="${isChecked ? (isUnused ? "Uninstantiated under active top (skipped during compile)" : "Included in compile") : "Excluded from compile"}" />
        <span class="file-role ${roleCls}">${role}</span>
        <span class="file-name" title="${escapeHtml(fp)}">${isChecked ? `${idx + 1}. ` : ""}${escapeHtml(basename(fp))}</span>
        <div class="file-actions">
          ${
            isChecked
              ? `<button class="mini-icon-btn btn-rtl-up" title="Move earlier in compile order">↑</button>
                 <button class="mini-icon-btn btn-rtl-dn" title="Move later in compile order">↓</button>`
              : ""
          }
          <button class="mini-icon-btn btn-rtl-rm" title="Remove from project setup">×</button>
        </div>`;

      row.querySelector(".rtl-chk")?.addEventListener("change", (ev) => {
        vscode.postMessage({
          type: "toggleRtlFile",
          filePath: fp,
          checked: Boolean(ev.target.checked),
        });
      });
      row.querySelector(".file-name")?.addEventListener("click", () => {
        vscode.postMessage({ type: "openFile", filePath: fp });
      });
      row.querySelector(".btn-rtl-up")?.addEventListener("click", () => {
        vscode.postMessage({ type: "reorderRtl", filePath: fp, direction: "up" });
      });
      row.querySelector(".btn-rtl-dn")?.addEventListener("click", () => {
        vscode.postMessage({ type: "reorderRtl", filePath: fp, direction: "down" });
      });
      row.querySelector(".btn-rtl-rm")?.addEventListener("click", () => {
        vscode.postMessage({ type: "removeRtl", filePath: fp });
      });
      row.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        const modTargets = mods.filter((m) => m.kind !== "package");
        const menuItems = [];
        for (const m of modTargets) {
          menuItems.push({
            label: `Set "${m.name}" as Top Module (Manual)`,
            disabled: m.name === cfg.topModule && cfg.topModuleAuto === false,
            onClick: () => {
              if (!isChecked) {
                vscode.postMessage({ type: "toggleRtlFile", filePath: fp, checked: true });
              }
              vscode.postMessage({ type: "setTopModule", topModule: m.name, auto: false });
            },
          });
        }
        if (cfg.topModuleAuto === false) {
          menuItems.push({
            label: "Reset to Auto-Detect Top Module",
            onClick: () => vscode.postMessage({ type: "toggleAutoTop", auto: true }),
          });
        }
        if (menuItems.length > 0) menuItems.push({ separator: true });
        menuItems.push({
          label: isChecked ? "Exclude File from Compile" : "Include File in Compile",
          onClick: () => vscode.postMessage({ type: "toggleRtlFile", filePath: fp, checked: !isChecked }),
        });
        menuItems.push({
          label: `Open ${basename(fp)}`,
          onClick: () => vscode.postMessage({ type: "openFile", filePath: fp }),
        });
        showContextMenu(ev.clientX, ev.clientY, menuItems);
      });

      listEl.appendChild(row);
    };

    checkedFiles.forEach((fp, idx) => addRow(fp, idx, true));
    uncheckedFiles.forEach((fp, idx) => addRow(fp, idx, false));
    renderDataFilesList();
  }

  function renderDataFilesList() {
    const meta = state.meta;
    const listEl = $("dataFileList");
    if (!meta || !listEl || mode === "schematic-only") return;
    const dataFiles = (meta.config && meta.config.dataFiles) || [];
    if (dataFiles.length === 0) {
      listEl.innerHTML = `<div class="val-detail" style="padding:3px 4px;">No .hex / .mem stimulus images staged.</div>`;
      return;
    }
    listEl.innerHTML = "";
    for (const df of dataFiles) {
      const row = document.createElement("div");
      row.className = "file-item";
      row.innerHTML = `
        <span class="file-role pkg">MEM</span>
        <span class="file-name" title="${escapeHtml(df)}">${escapeHtml(df)}</span>
        <div class="file-actions">
          <button class="mini-icon-btn btn-data-rm" title="Remove staged data file">×</button>
        </div>`;
      row.querySelector(".btn-data-rm")?.addEventListener("click", () => {
        vscode.postMessage({ type: "removeDataFile", filePath: df });
      });
      listEl.appendChild(row);
    }
  }

  function renderRtlHierarchyTree() {
    const meta = state.meta;
    const treeEl = $("rtlHierarchyTree");
    if (!meta || !treeEl || mode === "schematic-only") return;
    const cfg = meta.config || {};
    const rtlHier = meta.rtlHierarchy || {
      detectedTopModule: "",
      activeTopModule: cfg.topModule || "",
      candidateRoots: [],
      roots: [],
      unresolvedModules: [],
    };
    const autoMode = cfg.topModuleAuto !== false;

    const btnAutoTop = $("btnAutoTop");
    const autoBadge = $("topAutoBadge");
    if (btnAutoTop) {
      btnAutoTop.classList.toggle("active-toggle", autoMode);
    }
    if (autoBadge) {
      autoBadge.textContent = autoMode ? "Auto" : "Manual";
      autoBadge.className = `top-auto-pill ${autoMode ? "auto" : "manual"}`;
    }

    const roots = rtlHier.roots || [];
    if (roots.length === 0) {
      treeEl.innerHTML = `<div class="val-detail" style="padding:4px;">Select or upload RTL files to auto-detect the top module and submodule tree.</div>`;
      return;
    }

    treeEl.innerHTML = "";
    const appendTreeNode = (node, depth, isRootItem) => {
      const hasChildren = Array.isArray(node.children) && node.children.length > 0;
      const isCollapsed = state.collapsedRtlNodes.has(node.id);
      const isActiveTop = isRootItem && node.moduleName === (cfg.topModule || rtlHier.activeTopModule);

      const row = document.createElement("div");
      row.className = `rtl-tree-row${isActiveTop ? " is-top" : ""}${node.missing ? " is-missing" : ""}`;
      row.style.paddingLeft = `${4 + depth * 12}px`;

      const caretBtn = document.createElement("button");
      caretBtn.className = "rtl-tree-caret";
      caretBtn.textContent = hasChildren ? (isCollapsed ? "▸" : "▾") : "•";
      caretBtn.disabled = !hasChildren;
      if (hasChildren) {
        caretBtn.title = isCollapsed ? "Expand submodules" : "Collapse submodules";
        caretBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (state.collapsedRtlNodes.has(node.id)) state.collapsedRtlNodes.delete(node.id);
          else state.collapsedRtlNodes.add(node.id);
          renderRtlHierarchyTree();
        });
      }
      row.appendChild(caretBtn);

      const badge = document.createElement("span");
      if (node.missing) {
        badge.className = "file-role miss";
        badge.textContent = "MISS";
      } else if (isActiveTop) {
        badge.className = "file-role top";
        badge.textContent = "TOP";
      } else if (isRootItem) {
        badge.className = "file-role cand";
        badge.textContent = "ROOT";
      } else if (node.kind === "interface") {
        badge.className = "file-role if";
        badge.textContent = "IF";
      } else {
        badge.className = "file-role rtl";
        badge.textContent = depth === 1 ? "SUB" : `L${depth}`;
      }
      row.appendChild(badge);

      const labelEl = document.createElement("span");
      labelEl.className = "rtl-tree-label";
      const showInst = !isRootItem && node.instanceName && node.instanceName !== node.moduleName;
      labelEl.innerHTML = showInst
        ? `<span class="rtl-inst-name">${escapeHtml(node.instanceName)}</span> : <strong>${escapeHtml(node.moduleName)}</strong>`
        : `<strong>${escapeHtml(node.moduleName)}</strong>${node.recursive ? ' <span class="val-detail">(recursive)</span>' : ""}`;
      labelEl.title = node.filePath
        ? `${node.filePath}:${node.line || 1} — Click to ${hasChildren ? "expand/collapse" : "open"}, right-click to Set Top`
        : node.moduleName;
      row.appendChild(labelEl);

      if (node.filePath) {
        const openBtn = document.createElement("button");
        openBtn.className = "mini-icon-btn rtl-open-loc-btn";
        openBtn.textContent = "↗";
        openBtn.title = `Open ${basename(node.filePath)}:${node.line || 1}`;
        openBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          vscode.postMessage({ type: "openLocation", filePath: node.filePath, line: node.line || 1 });
        });
        row.appendChild(openBtn);
      }

      if (isRootItem && !isActiveTop && !node.missing) {
        const setBtn = document.createElement("button");
        setBtn.className = "btn-ghost rtl-set-top-btn";
        setBtn.textContent = "Set Top";
        setBtn.title = `Make ${node.moduleName} the active Top Module`;
        setBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          vscode.postMessage({ type: "setTopModule", topModule: node.moduleName, auto: false });
        });
        row.appendChild(setBtn);
      }

      row.addEventListener("click", () => {
        if (hasChildren) {
          if (state.collapsedRtlNodes.has(node.id)) state.collapsedRtlNodes.delete(node.id);
          else state.collapsedRtlNodes.add(node.id);
          renderRtlHierarchyTree();
        } else if (node.filePath) {
          vscode.postMessage({ type: "openLocation", filePath: node.filePath, line: node.line || 1 });
        }
      });
      row.addEventListener("dblclick", () => {
        if (node.filePath) {
          vscode.postMessage({ type: "openLocation", filePath: node.filePath, line: node.line || 1 });
        }
      });
      row.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        const items = [];
        if (!node.missing) {
          items.push({
            label: `Set "${node.moduleName}" as DUT Top Module`,
            disabled: node.moduleName === cfg.topModule && cfg.topModuleAuto === false,
            onClick: () => vscode.postMessage({ type: "setTopModule", topModule: node.moduleName, auto: false }),
          });
          if (node.kind !== "interface") {
            items.push({
              label: `Run "${node.moduleName}" as SV Testbench Top`,
              disabled: node.moduleName === cfg.svTbTopModule && cfg.simMode === "sv_binary",
              onClick: () => vscode.postMessage({ type: "markAsSvTb", moduleName: node.moduleName }),
            });
          }
        }
        if (cfg.topModuleAuto === false) {
          items.push({
            label: "Reset to Auto-Detect Top Module",
            onClick: () => vscode.postMessage({ type: "toggleAutoTop", auto: true }),
          });
        }
        if (hasChildren) {
          items.push({
            label: isCollapsed ? "Expand Submodules" : "Collapse Submodules",
            onClick: () => {
              if (state.collapsedRtlNodes.has(node.id)) state.collapsedRtlNodes.delete(node.id);
              else state.collapsedRtlNodes.add(node.id);
              renderRtlHierarchyTree();
            },
          });
        }
        if (node.filePath) {
          items.push({ separator: true });
          items.push({
            label: `Open RTL (${basename(node.filePath)}:${node.line || 1})`,
            onClick: () => vscode.postMessage({ type: "openLocation", filePath: node.filePath, line: node.line || 1 }),
          });
        }
        showContextMenu(ev.clientX, ev.clientY, items);
      });

      treeEl.appendChild(row);
      if (hasChildren && !isCollapsed) {
        for (const ch of node.children) {
          appendTreeNode(ch, depth + 1, false);
        }
      }
    };

    roots.forEach((r) => appendTreeNode(r, 0, true));
  }

  function renderDesignAndTbCard() {
    const meta = state.meta;
    if (!meta || mode === "schematic-only") return;
    const cfg = meta.config || {};
    const scan = meta.scan || {};
    const rtlHier = meta.rtlHierarchy || {};

    const topSel = $("topModuleSelect");
    if (topSel) {
      const checkedNorm = new Set((cfg.rtlFiles || []).map((f) => f.toLowerCase()));
      const mods = (scan.modules || []).filter(
        (m) => m.kind !== "package" && (checkedNorm.size === 0 || checkedNorm.has(String(m.filePath || "").toLowerCase()))
      );
      const names = Array.from(new Set(mods.map((m) => m.name)));
      if (cfg.topModule && !names.includes(cfg.topModule)) {
        names.unshift(cfg.topModule);
      }
      topSel.innerHTML = "";
      if (names.length === 0) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "(no modules detected in checked RTL)";
        topSel.appendChild(opt);
      } else {
        for (const n of names) {
          const opt = document.createElement("option");
          opt.value = n;
          const m = mods.find((x) => x.name === n);
          const autoTag = n === rtlHier.detectedTopModule ? " [auto top]" : "";
          opt.textContent = `${n}${m && m.kind === "interface" ? " (interface)" : ""}${autoTag}`;
          topSel.appendChild(opt);
        }
      }
      topSel.value = cfg.topModule || names[0] || "";
    }

    renderRtlHierarchyTree();

    const simModeSel = $("simModeSelect");
    const activeSimMode = cfg.simMode || "auto";
    if (simModeSel && document.activeElement !== simModeSel) {
      simModeSel.value = activeSimMode;
    }
    document.querySelectorAll("#flowSegmented .seg-btn[data-sim-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-sim-mode") === activeSimMode);
    });

    const effMode = meta.effectiveRunnerMode || "python";
    const svTbCands = Array.from(
      new Set([
        ...(rtlHier.svTestbenchModules || []),
        ...(scan.modules || []).filter((m) => m.isTestbench).map((m) => m.name),
      ])
    );
    const isSvFlow = effMode === "sv_binary";
    const svSec = $("svTbSection");
    const pySec = $("pyTbSection");
    if (svSec) {
      svSec.style.display = isSvFlow ? "block" : "none";
    }
    if (pySec) {
      pySec.style.display = isSvFlow ? "none" : "block";
      pySec.style.opacity = "1";
    }

    const svTopSel = $("svTbTopSelect");
    const activeSvTb = cfg.svTbTopModule || svTbCands[0] || "";
    if (svTopSel) {
      const allNonPkg = Array.from(
        new Set([...svTbCands, ...(scan.modules || []).filter((m) => m.kind !== "package").map((m) => m.name)])
      );
      svTopSel.innerHTML = "";
      const emp = document.createElement("option");
      emp.value = "";
      emp.textContent = svTbCands.length > 0 ? "-- Auto SV Testbench --" : "(no SV testbench uploaded/detected)";
      svTopSel.appendChild(emp);
      for (const n of allNonPkg) {
        const opt = document.createElement("option");
        opt.value = n;
        opt.textContent = `${n}${svTbCands.includes(n) ? " [SV TB]" : ""}`;
        svTopSel.appendChild(opt);
      }
      svTopSel.value = activeSvTb;
    }

    const svListEl = $("svTbFileList");
    if (svListEl) {
      svListEl.innerHTML = "";
      const svTbMods = (scan.modules || []).filter(
        (m) => m.kind !== "package" && (m.isTestbench || m.name === activeSvTb)
      );
      const svTbByFile = new Map();
      for (const m of svTbMods) {
        if (!svTbByFile.has(m.filePath)) svTbByFile.set(m.filePath, []);
        svTbByFile.get(m.filePath).push(m.name);
      }
      if (svTbByFile.size === 0) {
        svListEl.innerHTML = `<div class="val-detail" style="padding:4px 2px;">No SystemVerilog testbenches staged yet — drop or upload a <code>.sv</code> TB above, or click <strong>New</strong>.</div>`;
      } else {
        for (const [fp, mNames] of svTbByFile.entries()) {
          const isAct = mNames.includes(activeSvTb);
          const row = document.createElement("div");
          row.className = `file-item${isAct ? " tb-active" : ""}`;
          row.innerHTML = `
            <span class="file-role tb">${isAct ? "ACTIVE" : "SV"}</span>
            <span class="file-name" title="${escapeHtml(fp)}">${escapeHtml(basename(fp))} <span class="val-detail">(${escapeHtml(mNames[0])})</span></span>
            <div class="file-actions">
              ${isAct ? "" : `<button class="mini-icon-btn btn-svtb-use" title="Activate SV Testbench">✓</button>`}
              <button class="mini-icon-btn btn-svtb-open" title="Open Testbench">↗</button>
              <button class="mini-icon-btn btn-svtb-rm" title="Remove from setup">×</button>
            </div>`;
          row.querySelector(".file-name")?.addEventListener("click", () => {
            vscode.postMessage({ type: "setSvTbTop", svTbTopModule: mNames[0] });
          });
          row.querySelector(".btn-svtb-use")?.addEventListener("click", () => {
            vscode.postMessage({ type: "setSvTbTop", svTbTopModule: mNames[0] });
          });
          row.querySelector(".btn-svtb-open")?.addEventListener("click", () => {
            vscode.postMessage({ type: "openFile", filePath: fp });
          });
          row.querySelector(".btn-svtb-rm")?.addEventListener("click", () => {
            vscode.postMessage({ type: "removeTestbench", filePath: fp });
          });
          svListEl.appendChild(row);
        }
      }
    }

    const tbSel = $("testFileSelect");
    const testFiles = scan.testFiles || [];
    if (tbSel) {
      tbSel.innerHTML = "";
      const emptyOpt = document.createElement("option");
      emptyOpt.value = "";
      emptyOpt.textContent = testFiles.length ? "-- Select Python Testbench --" : "(no .py testbench uploaded or found)";
      tbSel.appendChild(emptyOpt);

      for (const tf of testFiles) {
        const opt = document.createElement("option");
        opt.value = tf.filePath;
        opt.textContent = `${basename(tf.filePath)} (${tf.tests.length} tests${tf.hasSyntaxError ? ", syntax err" : ""})`;
        tbSel.appendChild(opt);
      }
      if (cfg.testFilePath && !testFiles.some((tf) => tf.filePath === cfg.testFilePath)) {
        const opt = document.createElement("option");
        opt.value = cfg.testFilePath;
        opt.textContent = basename(cfg.testFilePath);
        tbSel.appendChild(opt);
      }
      tbSel.value = cfg.testFilePath || "";
    }

    const tbListEl = $("tbFileList");
    if (tbListEl) {
      tbListEl.innerHTML = "";
      for (const tf of testFiles) {
        const isActive = tf.filePath === cfg.testFilePath;
        const row = document.createElement("div");
        row.className = `file-item${isActive ? " tb-active" : ""}`;
        row.innerHTML = `
          <span class="file-role tb">${isActive ? "ACTIVE" : "PY"}</span>
          <span class="file-name" title="${escapeHtml(tf.filePath)}">${escapeHtml(basename(tf.filePath))} <span class="val-detail">(${tf.tests.length} test${tf.tests.length === 1 ? "" : "s"})</span></span>
          <div class="file-actions">
            ${isActive ? "" : `<button class="mini-icon-btn btn-tb-use" title="Use as Active Testbench">✓</button>`}
            <button class="mini-icon-btn btn-tb-open" title="Open Testbench">↗</button>
            <button class="mini-icon-btn btn-tb-rm" title="Unlink from workspace list">×</button>
          </div>`;
        row.querySelector(".file-name")?.addEventListener("click", () => {
          pushConfigUpdate({ testFilePath: tf.filePath, testcase: "", simMode: "python" });
          renderDesignAndTbCard();
        });
        row.querySelector(".btn-tb-use")?.addEventListener("click", () => {
          pushConfigUpdate({ testFilePath: tf.filePath, testcase: "", simMode: "python" });
          renderDesignAndTbCard();
        });
        row.querySelector(".btn-tb-open")?.addEventListener("click", () => {
          vscode.postMessage({ type: "openFile", filePath: tf.filePath });
        });
        row.querySelector(".btn-tb-rm")?.addEventListener("click", () => {
          vscode.postMessage({ type: "removeTestbench", filePath: tf.filePath });
        });
        tbListEl.appendChild(row);
      }
    }

    const tcSel = $("testcaseSelect");
    if (tcSel) {
      const activeTf = testFiles.find((tf) => tf.filePath === cfg.testFilePath);
      tcSel.innerHTML = "";
      const allOpt = document.createElement("option");
      allOpt.value = "";
      allOpt.textContent = "All testcases in file";
      tcSel.appendChild(allOpt);
      for (const t of (activeTf && activeTf.tests) || []) {
        const opt = document.createElement("option");
        opt.value = t.name;
        opt.textContent = `${t.name} [${t.kind}]`;
        tcSel.appendChild(opt);
      }
      tcSel.value = cfg.testcase || "";
    }
  }

  function syncSettingsInputs() {
    const meta = state.meta;
    if (!meta || mode === "schematic-only") return;
    const cfg = meta.config || {};

    const setValIfIdle = (id, val) => {
      const el = $(id);
      if (el && document.activeElement !== el) el.value = val;
    };
    const setChk = (id, checked) => {
      const el = $(id);
      if (el) el.checked = Boolean(checked);
    };

    setValIfIdle("traceFormatSelect", cfg.traceFormat || "fst");
    setValIfIdle("inputTimescale", cfg.timescale || "1ns/1ps");
    setChk("chkAutoVapor", cfg.autoOpenVaporView !== false);
    setChk("chkAutoPopulate", cfg.autoPopulateNets !== false);
    setChk("chkPreserveNets", cfg.preserveCustomNets !== false);
    setChk("chkTraceStructs", cfg.traceStructs !== false);
    setChk("chkEnableCoverage", cfg.enableCoverage);
    setChk("chkEnableAssertions", cfg.enableAssertions !== false);
    setChk("chkPruneUninstantiated", cfg.pruneUninstantiated !== false);
    setChk("chkTiming", cfg.timing);
    setChk("chkNoFatal", cfg.noFatal);
    setValIfIdle("inputMaxSignals", String(cfg.maxSignals ?? 40));
    setValIfIdle("inputTimeoutSec", String(cfg.timeoutSec ?? 120));
    setValIfIdle("inputTraceDepth", String(cfg.traceDepth ?? 0));
    setValIfIdle("inputTraceMaxArray", String(cfg.traceMaxArray ?? 0));
    setValIfIdle("inputSeed", cfg.seed || "");
    setValIfIdle("inputIncludes", (cfg.includeDirs || []).join(", "));
    setValIfIdle("inputLibDirs", (cfg.libDirs || []).join(", "));
    setValIfIdle("inputDefines", (cfg.defines || []).join(", "));
    setValIfIdle("inputParams", (cfg.parameters || []).join(", "));
    setValIfIdle("inputExtraArgs", (cfg.extraVerilatorArgs || []).join(" "));
    setValIfIdle("inputPlusargs", (cfg.plusargs || []).join(" "));
    setValIfIdle("inputThreads", String(cfg.verilatorThreads ?? 0));

    const reg = cfg.regressionSpec || {};
    setValIfIdle("inputRegTargets", (reg.testTargets || []).join(", "));
    setValIfIdle("inputRegParams", (reg.parameterSets || []).join("\n"));
    setValIfIdle("inputRegSeeds", (reg.seeds || []).join(", "));
    setValIfIdle("inputRegConcurrency", String(reg.concurrency ?? 2));
    setChk("chkRegTraceFailOnly", Boolean(reg.traceOnFailOnly));

    $("btnClkStubs")?.classList.toggle("active-toggle", state.clkRstStubs);
    $("btnBundles")?.classList.toggle("active-toggle", state.collapseBundles);
    $("btnArrayFold")?.classList.toggle("active-toggle", state.collapseArrays);

    const hasBaseline = Boolean(meta.hasBaseline);
    const hasDiff = Boolean(state.analysis && state.analysis.netlist_diff);
    const diffBtn = $("btnNetlistDiff");
    if (diffBtn) {
      diffBtn.classList.toggle("active-toggle", state.diffOverlay);
      const d = state.analysis && state.analysis.netlist_diff;
      const totD = d ? (d.added_blocks_count || 0) + (d.removed_blocks_count || 0) + (d.modified_blocks_count || 0) : 0;
      diffBtn.textContent = hasDiff && totD > 0 ? `Diff (${totD})` : "Diff";
    }
    const pinBtn = $("btnPinBaseline");
    if (pinBtn) {
      pinBtn.classList.toggle("active-toggle", hasBaseline);
      pinBtn.title = hasBaseline
        ? `Pinned Baseline: ${meta.pinnedBaselineLabel || "Saved"}`
        : "Pin current elaborated netlist as diff baseline";
    }
    const clrBtn = $("btnClearBaseline");
    if (clrBtn) {
      clrBtn.style.display = hasBaseline ? "inline-block" : "none";
    }
    const covPct = state.analysis && state.analysis.coverage ? state.analysis.coverage.line_pct : null;
    const covBtn = $("btnCoverage");
    if (covBtn) {
      covBtn.classList.toggle("active-toggle", state.coverageOverlay);
      covBtn.textContent = typeof covPct === "number" ? `Cov ${Math.round(covPct)}%` : "Coverage";
    }
    const gutOn = meta.coverageGutterEnabled !== false;
    ["btnToggleCovGutter", "btnCardToggleCovGutter"].forEach((id) => {
      const b = $(id);
      if (b) {
        b.textContent = `Gutters: ${gutOn ? "ON" : "OFF"}`;
        b.classList.toggle("active-toggle", gutOn);
      }
    });
    if (Array.isArray(meta.pinnedWatchlist)) {
      state.pinnedWatchlist = meta.pinnedWatchlist;
    }
  }

  // ---------- Hierarchy Tree, Breadcrumbs & Schematic ----------
  function findScopePathInHierarchy(node, targetScopeId, trail) {
    if (!node) return null;
    const nextTrail = [...trail, { instanceName: node.instance_name, scopeId: node.scope_id, moduleName: node.module_name }];
    if (node.scope_id === targetScopeId) return nextTrail;
    for (const ch of node.children || []) {
      const found = findScopePathInHierarchy(ch, targetScopeId, nextTrail);
      if (found) return found;
    }
    return null;
  }

  function renderHierarchyTree() {
    const content = $("schemTreeContent");
    if (!content) return;
    const analysis = state.analysis;
    if (!analysis || !analysis.hierarchy) {
      content.innerHTML = `<div class="val-detail" style="padding:6px;">No elaborated hierarchy yet.</div>`;
      return;
    }

    const autoFoldKey = `${analysis.top_module}:${analysis.total_scopes || 0}`;
    if ((analysis.total_scopes || 0) > 60 && state.autoCollapsedKey !== autoFoldKey) {
      state.autoCollapsedKey = autoFoldKey;
      const seedCollapse = (n, d) => {
        if (d >= 2 && (n.children || []).length > 0) state.collapsedSchemNodes.add(n.scope_id);
        for (const c of n.children || []) seedCollapse(c, d + 1);
      };
      seedCollapse(analysis.hierarchy, 0);
    }

    content.innerHTML = "";
    const renderNode = (node, depth) => {
      const children = node.children || [];
      const hasChildren = children.length > 0;
      const isCollapsed = state.collapsedSchemNodes.has(node.scope_id);

      const row = document.createElement("div");
      row.className = `tree-row${node.scope_id === state.activeScopeId ? " active" : ""}`;
      row.style.paddingLeft = `${4 + depth * 12}px`;

      const leftWrap = document.createElement("div");
      leftWrap.style.display = "flex";
      leftWrap.style.alignItems = "center";
      leftWrap.style.gap = "4px";
      leftWrap.style.minWidth = "0";
      leftWrap.style.flex = "1 1 auto";

      const caret = document.createElement("button");
      caret.className = "rtl-tree-caret";
      caret.textContent = hasChildren ? (isCollapsed ? "▸" : "▾") : "•";
      caret.disabled = !hasChildren;
      if (hasChildren) {
        caret.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (state.collapsedSchemNodes.has(node.scope_id)) state.collapsedSchemNodes.delete(node.scope_id);
          else state.collapsedSchemNodes.add(node.scope_id);
          renderHierarchyTree();
        });
      }
      leftWrap.appendChild(caret);

      const left = document.createElement("div");
      left.style.minWidth = "0";
      left.style.overflow = "hidden";
      left.style.textOverflow = "ellipsis";
      left.style.whiteSpace = "nowrap";
      left.innerHTML = `${escapeHtml(node.instance_name)}<span class="tree-mod-tag">${escapeHtml(node.module_name)}</span>`;
      leftWrap.appendChild(left);

      const right = document.createElement("div");
      right.style.display = "flex";
      right.style.alignItems = "center";
      right.style.gap = "4px";
      right.style.flexShrink = "0";
      let rightHtml = "";
      if (typeof node.line_cov_pct === "number") {
        const p = Math.round(node.line_cov_pct);
        const cls = p >= 90 ? "cov-hi" : p >= 60 ? "cov-mid" : "cov-low";
        rightHtml += `<span class="tree-cov-pill ${cls}" title="Line coverage: ${node.line_cov_pct.toFixed(1)}%">${p}%</span>`;
      }
      if (node.is_interface) {
        rightHtml += `<span class="tree-if-pill">IF</span>`;
      } else if (typeof node.signal_count === "number") {
        rightHtml += `<span class="tree-sig-count">${node.signal_count}s</span>`;
      }
      rightHtml += `<button class="tree-wave-btn" title="Push ${escapeHtml(node.scope_id)} signals to VaporView">+W</button>`;
      const ndiff = analysis.netlist_diff;
      const scopeDiff = ndiff && ndiff.per_scope && ndiff.per_scope[node.scope_id];
      if (ndiff && Array.isArray(ndiff.added_scopes) && ndiff.added_scopes.includes(node.scope_id)) {
        rightHtml += `<span class="tree-diff-pill diff-add">+NEW</span>`;
      } else if (
        scopeDiff &&
        ((scopeDiff.added_nodes && scopeDiff.added_nodes.length) ||
          (scopeDiff.removed_nodes && scopeDiff.removed_nodes.length) ||
          (scopeDiff.modified_nodes && scopeDiff.modified_nodes.length))
      ) {
        rightHtml += `<span class="tree-diff-pill diff-mod">~Δ</span>`;
      }
      right.innerHTML = rightHtml;
      right.querySelector(".tree-wave-btn")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        vscode.postMessage({ type: "pushScopeToVaporView", scopeId: node.scope_id });
      });

      row.appendChild(leftWrap);
      row.appendChild(right);
      row.addEventListener("click", () => {
        setScope(node.scope_id);
      });
      content.appendChild(row);

      if (hasChildren && !isCollapsed) {
        for (const ch of children) {
          renderNode(ch, depth + 1);
        }
      }
    };

    renderNode(analysis.hierarchy, 0);
  }

  function renderBreadcrumbs() {
    const bar = $("schemBreadcrumbs");
    if (!bar) return;
    const analysis = state.analysis;
    if (!analysis || !analysis.hierarchy || !state.activeScopeId) {
      bar.innerHTML = `<span class="crumb-sep">No scope</span>`;
      return;
    }
    const trail = findScopePathInHierarchy(analysis.hierarchy, state.activeScopeId, []) || [
      { instanceName: state.activeScopeId, scopeId: state.activeScopeId, moduleName: "" },
    ];
    bar.innerHTML = "";
    trail.forEach((item, idx) => {
      if (idx > 0) {
        const sep = document.createElement("span");
        sep.className = "crumb-sep";
        sep.textContent = "›";
        bar.appendChild(sep);
      }
      const btn = document.createElement("button");
      btn.className = `crumb-btn${idx === trail.length - 1 ? " active" : ""}`;
      btn.textContent = item.instanceName;
      btn.title = item.moduleName || item.scopeId;
      btn.addEventListener("click", () => setScope(item.scopeId));
      bar.appendChild(btn);
    });
  }

  function populateScopeSelect() {
    const sel = $("schemScopeSelect");
    const schematics = (state.analysis && state.analysis.schematics) || {};
    const manifest = (state.analysis && state.analysis.scope_manifest) || {};
    const keys =
      Object.keys(manifest).length > 0 ? Object.keys(manifest) : Object.keys(schematics);
    if (!sel) return;
    sel.innerHTML = "";
    if (keys.length === 0) {
      state.activeScopeId = "";
      state.scopeHistory = [];
      state.scopeHistIdx = -1;
      updateScopeNavButtons();
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "(No elaborated scopes)";
      sel.appendChild(opt);
      return;
    }
    for (const k of keys) {
      const meta = manifest[k] || schematics[k];
      const opt = document.createElement("option");
      opt.value = k;
      opt.textContent = `${k} (${meta.module_name}${meta.is_interface ? " [IF]" : ""})`;
      sel.appendChild(opt);
    }
    if (!state.activeScopeId || (!schematics[state.activeScopeId] && !manifest[state.activeScopeId])) {
      const userTop = (state.meta && state.meta.config && state.meta.config.topModule) || "";
      const top = state.analysis.top_module;
      const matchedUserTop = userTop
        ? keys.find((k) => {
            const m = manifest[k] || schematics[k];
            return k === userTop || m?.module_name === userTop || m?.orig_name === userTop;
          })
        : "";
      state.activeScopeId =
        matchedUserTop || (top && (schematics[top] || manifest[top]) ? top : keys[0]);
      state.scopeHistory = state.activeScopeId ? [state.activeScopeId] : [];
      state.scopeHistIdx = state.activeScopeId ? 0 : -1;
      updateScopeNavButtons();
      vscode.postMessage({ type: "setActiveScope", scopeId: state.activeScopeId });
    }
    sel.value = state.activeScopeId;
  }

  function setScope(scopeId, pushHistory = true) {
    const schematics = (state.analysis && state.analysis.schematics) || {};
    const manifest = (state.analysis && state.analysis.scope_manifest) || {};
    if (!schematics[scopeId] && !manifest[scopeId]) return;

    if (pushHistory && state.scopeHistory[state.scopeHistIdx] !== scopeId) {
      state.scopeHistory = state.scopeHistory.slice(0, state.scopeHistIdx + 1);
      state.scopeHistory.push(scopeId);
      if (state.scopeHistory.length > 50) state.scopeHistory.shift();
      state.scopeHistIdx = state.scopeHistory.length - 1;
    }
    updateScopeNavButtons();

    state.activeScopeId = scopeId;
    if ($("schemScopeSelect")) $("schemScopeSelect").value = scopeId;
    vscode.postMessage({ type: "setActiveScope", scopeId });
    renderBreadcrumbs();
    renderHierarchyTree();

    if (!schematics[scopeId] && manifest[scopeId]) {
      const insp = $("schemInspectorText");
      if (insp) insp.textContent = `Loading scope ${scopeId}...`;
      schematicCtrl?.clear(`Loading scope ${scopeId}...`);
      vscode.postMessage({ type: "requestScope", scopeId });
      return;
    }
    renderActiveSchematic(false);
  }

  function computeEffectiveHierDepth(scope) {
    if (!scope || state.hierMode === "0") return 0;
    if (state.hierMode === "all") return 8;
    if (state.hierMode === "1") return 1;
    if (state.hierMode === "2") return 2;
    const manifest = (state.analysis && state.analysis.scope_manifest) || {};
    const schematics = (state.analysis && state.analysis.schematics) || {};
    const subNodes = (scope.nodes || []).filter(
      (n) => n.node_type === "submodule" && n.target_scope_id
    );
    if (subNodes.length === 0 || subNodes.length > 8) return 0;
    const manifestKeys = Object.keys(manifest);
    const hasNestedSubmodule = subNodes.some((sn) => {
      const target = schematics[sn.target_scope_id];
      if (target && (target.nodes || []).some((cn) => cn.node_type === "submodule")) return true;
      const prefix = `${sn.target_scope_id}.`;
      return manifestKeys.some((k) => k.startsWith(prefix));
    });
    const internalBlockCount = (scope.nodes || []).filter(
      (n) => n.node_type !== "port_in" && n.node_type !== "port_out"
    ).length;
    const isWrapperScope = internalBlockCount <= 8;
    if (!hasNestedSubmodule && !isWrapperScope) return 0;
    let totalChildNodes = 0;
    for (const sn of subNodes) {
      const meta = manifest[sn.target_scope_id] || schematics[sn.target_scope_id];
      const cnt = meta ? meta.node_count || (meta.nodes ? meta.nodes.length : 0) : 0;
      totalChildNodes += cnt;
    }
    return totalChildNodes > 0 && totalChildNodes <= 115 ? 1 : 0;
  }

  function renderActiveSchematic(preserveTransform) {
    const analysis = state.analysis;
    if (!schematicCtrl) return;
    const schematics = (analysis && analysis.schematics) || {};
    const manifest = (analysis && analysis.scope_manifest) || {};
    const scope = state.activeScopeId ? schematics[state.activeScopeId] : null;
    if (!scope) {
      if (state.activeScopeId && manifest[state.activeScopeId]) {
        schematicCtrl.clear(`Loading scope ${state.activeScopeId}...`);
        vscode.postMessage({ type: "requestScope", scopeId: state.activeScopeId });
      } else {
        schematicCtrl.clear();
      }
      return;
    }
    const effHierDepth = computeEffectiveHierDepth(scope);
    if (effHierDepth > 0) {
      const missing = (scope.nodes || [])
        .map((n) => n.target_scope_id)
        .filter((sid) => sid && manifest[sid] && !schematics[sid]);
      if (missing.length > 0 && missing.length <= 16) {
        vscode.postMessage({ type: "requestScopesBatch", scopeIds: missing });
      }
    }
    const hideClkRst = Boolean($("chkHideClkRst") && $("chkHideClkRst").checked);
    const searchQuery = ($("schemSearch") && $("schemSearch").value) || "";
    const focusAfter = state.pendingFocusQuery;
    state.pendingFocusQuery = "";
    const scopeDiff =
      analysis && analysis.netlist_diff && analysis.netlist_diff.per_scope
        ? analysis.netlist_diff.per_scope[scope.scope_id] || null
        : null;
    void schematicCtrl
      .renderScope(scope, {
        mode: state.schemMode,
        hideClkRst,
        clkRstStubs: state.clkRstStubs,
        collapseBundles: state.collapseBundles,
        collapseArrays: state.collapseArrays,
        coverageOverlay: state.coverageOverlay,
        diffOverlay: state.diffOverlay,
        scopeDiff,
        searchQuery,
        heatmap: state.heatmap,
        showLiveValues: state.showLiveValues,
        liveValues: state.liveValues,
        preserveTransform,
        hierarchyDepth: effHierDepth,
        resolveScope: (sid) =>
          (state.analysis && state.analysis.schematics && state.analysis.schematics[sid]) || undefined,
      })
      .then(() => {
        if (focusAfter && schematicCtrl) {
          schematicCtrl.focusElement(focusAfter);
        }
      });
  }

  function updateInspector(sel) {
    const textEl = $("schemInspectorText");
    const btnEl = $("btnSchemAction");
    const btnIn = $("btnSchemFanIn");
    const btnOut = $("btnSchemFanOut");
    const btnLoc = $("btnSchemOpenLoc");
    const btnExp = $("btnSchemExpand");
    const btnFsm = $("btnSchemFsm");
    const traceBar = $("crossHierTraceBar");
    if (!textEl || !btnEl) return;
    if (!sel) {
      textEl.textContent =
        "Click block/wire to inspect, right-click for Fan-In/Out Cone Trace, double-click module/pin to drill or jump to RTL.";
      btnEl.style.display = "none";
      if (btnIn) btnIn.style.display = "none";
      if (btnOut) btnOut.style.display = "none";
      if (btnLoc) btnLoc.style.display = "none";
      if (btnExp) btnExp.style.display = "none";
      if (btnFsm) btnFsm.style.display = "none";
      if (traceBar) {
        traceBar.style.display = "none";
        traceBar.innerHTML = "";
      }
      return;
    }
    const valStr = sel.liveValue ? ` | @cursor = ${sel.liveValue}` : "";
    const pathStr = sel.instancePath ? ` [${sel.instancePath}]` : "";
    const lineStr = sel.filePath && sel.line ? ` (${basename(sel.filePath)}:${sel.line})` : "";
    textEl.textContent = `${sel.label}: ${sel.subtitle}${pathStr}${lineStr}${valStr}`;

    const showTrace = Boolean(sel.nodeId);
    if (btnIn) btnIn.style.display = showTrace ? "inline-block" : "none";
    if (btnOut) btnOut.style.display = showTrace ? "inline-block" : "none";
    if (btnLoc) btnLoc.style.display = sel.filePath ? "inline-block" : "none";
    if (btnExp) {
      if (sel.hasCluster) {
        btnExp.textContent = "Cluster";
        btnExp.style.display = "inline-block";
      } else if (sel.hasArrayMembers) {
        btnExp.textContent = "Array Stack";
        btnExp.style.display = "inline-block";
      } else {
        btnExp.style.display = "none";
      }
    }
    if (btnFsm) {
      btnFsm.style.display = sel.hasFsm ? "inline-block" : "none";
    }

    if (sel.kind === "node" && sel.targetScopeId) {
      btnEl.textContent = "Drill Down";
      btnEl.style.display = "inline-block";
    } else if (sel.instancePath) {
      btnEl.textContent = "+ VaporView";
      btnEl.style.display = "inline-block";
    } else if (sel.filePath) {
      btnEl.textContent = "Open Source";
      btnEl.style.display = "inline-block";
    } else {
      btnEl.style.display = "none";
    }

    if (traceBar) {
      const traces = (state.analysis && state.analysis.cross_traces) || {};
      const strippedPath = sel.instancePath ? sel.instancePath.replace(/^TOP\./, "") : "";
      const trace = (sel.instancePath && traces[sel.instancePath]) || (strippedPath && traces[strippedPath]) || null;
      if (!trace && state.analysis && state.analysis.cross_traces_rel_path && sel.instancePath) {
        traceBar.style.display = "flex";
        traceBar.innerHTML = `<span class="cross-trace-label">Cross-Hier Trace:</span><button class="cross-hop-chip" id="btnLoadLazyTrace">Load trace for ${escapeHtml(sel.label)}...</button>`;
        $("btnLoadLazyTrace")?.addEventListener("click", () => {
          vscode.postMessage({ type: "requestCrossTrace", instancePath: sel.instancePath });
        });
      } else if (trace && ((trace.upstream && trace.upstream.length > 0) || (trace.downstream && trace.downstream.length > 0))) {
        traceBar.style.display = "flex";
        traceBar.innerHTML = "";
        const title = document.createElement("span");
        title.className = "cross-trace-label";
        title.textContent = "Cross-Hier Trace:";
        traceBar.appendChild(title);

        const appendHops = (hops, dirLabel) => {
          hops.slice(0, 4).forEach((hop) => {
            const chip = document.createElement("button");
            chip.className = `cross-hop-chip${hop.is_cdc ? " is-cdc" : ""}`;
            const sigName = hop.pin_name || hop.net_name || "sig";
            const blkName = hop.node_label || hop.node_id || "";
            chip.title = `${dirLabel}: ${hop.scope_id}.${sigName}${blkName ? " (" + blkName + ")" : ""}`;
            chip.textContent = `${dirLabel} ${hop.scope_id}.${sigName}${hop.is_cdc ? " [CDC]" : ""}`;
            chip.addEventListener("click", () => {
              state.pendingFocusQuery = hop.node_id || hop.net_name || sigName;
              setScope(hop.scope_id, true);
              if (hop.file_path && hop.line) {
                vscode.postMessage({ type: "openLocation", filePath: hop.file_path, line: hop.line });
              }
            });
            traceBar.appendChild(chip);
          });
        };
        appendHops(trace.upstream || [], "←");
        const curPill = document.createElement("span");
        curPill.className = "cross-hop-curr";
        curPill.textContent = trace.net_name || sel.label;
        traceBar.appendChild(curPill);
        appendHops(trace.downstream || [], "→");
      } else {
        traceBar.style.display = "none";
        traceBar.innerHTML = "";
      }
    }
  }

  function renderWatchStrip() {
    const strip = $("watchStrip");
    if (!strip || mode === "schematic-only") return;
    const pinned = state.pinnedWatchlist || [];
    if (pinned.length === 0) {
      strip.style.display = "none";
      strip.innerHTML = "";
      return;
    }
    strip.style.display = "flex";
    strip.innerHTML = `<div class="watch-strip-header"><span>★ Live @cursor Watch (${pinned.length})</span><span class="val-detail">${escapeHtml(state.liveCursorText || "scrub or click VaporView")}</span></div><div class="watch-chip-row"></div>`;
    const row = strip.querySelector(".watch-chip-row");
    for (const p of pinned.slice(0, 24)) {
      const val = (state.liveValues && (state.liveValues[p] || state.liveValues[p.replace(/^TOP\./, "")])) || "—";
      const chip = document.createElement("span");
      chip.className = "watch-chip";
      chip.title = p;
      chip.innerHTML = `<span>${escapeHtml(p.split(".").slice(-2).join("."))}</span><span class="watch-chip-val">${escapeHtml(val)}</span>`;
      row?.appendChild(chip);
    }
  }

  // ---------- Relevant Nets Panel ----------
  function renderNetsList() {
    renderWatchStrip();
    const listEl = $("netsList");
    const pagerEl = $("netsPager");
    if (!listEl || mode === "schematic-only") return;
    const nets = (state.analysis && state.analysis.relevant_nets) || [];
    if (nets.length === 0) {
      if (pagerEl) pagerEl.style.display = "none";
      listEl.innerHTML = `<div class="val-detail" style="padding:6px;">Run Elaborate &amp; Lint or Run Simulation to analyze relevant nets.</div>`;
      return;
    }

    const q = state.netSearch;
    const cat = state.netFilterCat;
    const watchSet = new Set(state.pinnedWatchlist || []);
    const filtered = nets.filter((n) => {
      const dead = Boolean(n.is_dead) || n.toggle_count === 0;
      if (cat === "selected" && !n.selected) return false;
      if (cat === "watch" && !watchSet.has(n.instance_path)) return false;
      if (cat === "dead" && !dead) return false;
      if (cat === "clk_rst" && n.category !== "clock" && n.category !== "reset") return false;
      if (cat === "io" && n.category !== "primary_io") return false;
      if (cat === "fsm_ctrl" && n.category !== "fsm" && n.category !== "control") return false;
      if (cat === "internal" && n.category !== "internal" && n.category !== "submodule_io") return false;
      if (q) {
        const hay = `${n.instance_path} ${n.reason} ${n.role_group || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      if (pagerEl) pagerEl.style.display = "none";
      listEl.innerHTML = `<div class="val-detail" style="padding:6px;">No nets match the active filter.</div>`;
      return;
    }

    const pageLimit = Math.max(50, state.netsPageLimit || Number(state.meta?.maxRenderedSignals || 500) || 500);
    const paged = filtered.slice(0, pageLimit);

    // Group by role_group preserving score order
    const groups = new Map();
    for (const n of paged) {
      const gName = n.role_group || "Relevant Internals";
      const arr = groups.get(gName) || [];
      arr.push(n);
      groups.set(gName, arr);
    }

    listEl.innerHTML = "";
    for (const [gName, items] of groups.entries()) {
      const hdr = document.createElement("div");
      hdr.className = "net-group-header";
      hdr.innerHTML = `<span>${escapeHtml(gName)}</span><span>${items.length}</span>`;
      listEl.appendChild(hdr);

      for (const n of items) {
        const dead = Boolean(n.is_dead) || n.toggle_count === 0;
        const isWatched = watchSet.has(n.instance_path);
        const curRadix = n.radix || "";
        const row = document.createElement("div");
        row.className = "net-row";
        row.innerHTML = `
          <label style="display:flex;align-items:center;cursor:pointer;">
            <input type="checkbox" ${n.selected ? "checked" : ""} ${n.pinned ? "disabled" : ""} />
          </label>
          <div class="net-main">
            <div class="net-title-line">
              <span class="net-dot" style="background:${escapeHtml(n.color || "#4ec9b0")}"></span>
              <span class="net-path" title="${escapeHtml(n.instance_path)}">${escapeHtml(n.instance_path)}${n.width > 1 ? `[${n.width - 1}:0]` : ""}</span>
              ${n.pinned ? `<span class="net-badge pinned">PIN</span>` : ""}
              ${dead ? `<span class="net-badge dead">0t</span>` : ""}
            </div>
            <div class="net-meta-line">${n.toggle_count} toggles • score ${Number(n.score || 0).toFixed(1)} • ${escapeHtml(n.reason)}</div>
          </div>
          <div class="net-actions-col">
            <select class="net-radix-sel" title="VaporView Radix Override">
              <option value="" ${curRadix === "" ? "selected" : ""}>Auto</option>
              <option value="hex" ${curRadix === "hex" ? "selected" : ""}>Hex</option>
              <option value="bin" ${curRadix === "bin" ? "selected" : ""}>Bin</option>
              <option value="dec" ${curRadix === "dec" ? "selected" : ""}>Dec</option>
              <option value="signed" ${curRadix === "signed" ? "selected" : ""}>Sign</option>
            </select>
            <button class="net-watch-btn${isWatched ? " active" : ""}" title="Pin signal to persistent Watch List">${isWatched ? "★" : "☆"}</button>
            <button class="btn-ghost btn-add-wave" title="Add signal immediately to open VaporView">+ Wave</button>
          </div>`;

        const chk = row.querySelector('input[type="checkbox"]');
        chk?.addEventListener("change", (ev) => {
          n.selected = ev.target.checked;
          vscode.postMessage({
            type: "toggleNetSelection",
            instancePath: n.instance_path,
            selected: n.selected,
          });
          updateTabBadges();
        });

        row.querySelector(".net-radix-sel")?.addEventListener("change", (ev) => {
          n.radix = ev.target.value || undefined;
          vscode.postMessage({
            type: "setNetRadix",
            instancePath: n.instance_path,
            radix: ev.target.value,
          });
        });

        row.querySelector(".net-watch-btn")?.addEventListener("click", () => {
          vscode.postMessage({
            type: "toggleWatchlist",
            instancePath: n.instance_path,
          });
        });

        row.querySelector(".btn-add-wave")?.addEventListener("click", () => {
          vscode.postMessage({
            type: "addNetToVaporView",
            instancePath: n.instance_path,
            kind: n.category === "clock" || n.category === "reset" ? "clock" : "bus",
          });
        });

        listEl.appendChild(row);
      }
    }

    if (pagerEl) {
      if (filtered.length > paged.length) {
        pagerEl.style.display = "flex";
        pagerEl.innerHTML = `<span>Showing ${paged.length} of ${filtered.length} signals</span><button id="btnLoadMoreNets" class="btn-secondary">Load More (+500)</button>`;
        $("btnLoadMoreNets")?.addEventListener("click", () => {
          state.netsPageLimit = pageLimit + 500;
          renderNetsList();
        });
      } else {
        pagerEl.style.display = "none";
      }
    }
  }

  // ---------- Console: Test Results, Diagnostics, Run Diff, History ----------
  function renderConsoleExtras() {
    const meta = state.meta;
    if (!meta || mode === "schematic-only") return;

    // 1. Test Results & Time-Jump
    const resCard = $("resultsCard");
    const resCont = $("resultsContent");
    const res = meta.lastResult;
    if (resCard && resCont) {
      const tests = (res && res.testResults) || [];
      if (tests.length === 0) {
        resCard.style.display = "none";
      } else {
        resCard.style.display = "block";
        resCont.innerHTML = "";
        for (const t of tests) {
          const row = document.createElement("div");
          row.className = "test-row";
          const canJump = Boolean(res.waveformPath && (typeof t.simTimeNs === "number" || t.status === "fail"));
          const targetNs = typeof t.simTimeNs === "number" ? t.simTimeNs : 0;
          row.innerHTML = `
            <div class="test-row-top">
              <div>
                <span class="test-badge ${t.status}">${t.status}</span>
                <strong>${escapeHtml(t.name)}</strong>
                ${typeof t.simTimeNs === "number" ? `<span class="val-detail" style="margin-left:5px;">@ ${t.simTimeNs}ns</span>` : ""}
              </div>
              ${canJump ? `<button class="btn-secondary btn-jump-wave">Jump @ ${targetNs}ns</button>` : ""}
            </div>
            ${t.failureMessage ? `<div class="test-fail-msg">${escapeHtml(t.failureMessage)}</div>` : ""}`;
          row.querySelector(".btn-jump-wave")?.addEventListener("click", () => {
            vscode.postMessage({
              type: "jumpToTime",
              timeNs: targetNs,
              startNs: t.simStartNs,
            });
          });
          resCont.appendChild(row);
        }
      }
    }

    // 2. Diagnostics
    const diagCard = $("diagnosticsCard");
    const diagCont = $("diagnosticsContent");
    const diags = meta.diagnostics || [];
    if (diagCard && diagCont) {
      if (diags.length === 0) {
        diagCard.style.display = "none";
      } else {
        diagCard.style.display = "block";
        diagCont.innerHTML = "";
        for (const d of diags) {
          const row = document.createElement("div");
          row.className = `diag-row ${d.severity}`;
          const fBase = basename(d.filePath);
          row.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <div><strong>${escapeHtml(d.code || d.severity)}</strong> • ${escapeHtml(fBase)}:${d.line}:${d.column || 1}</div>
              ${state.analysis ? `<button class="btn-ghost btn-diag-schem" style="padding:1px 6px;font-size:10px;" title="Locate block in Schematic">Block</button>` : ""}
            </div>
            <div class="val-detail">${escapeHtml(d.message)}</div>`;
          row.querySelector(".btn-diag-schem")?.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const q = state.analysis?.quick_index || [];
            const scopes = state.analysis?.schematics || {};
            let bestScope = "";
            let bestNode = "";
            for (const [sid, sc] of Object.entries(scopes)) {
              for (const n of sc.nodes || []) {
                if (basename(n.file_path) === fBase && (!bestScope || Math.abs((n.line || 0) - d.line) < 25)) {
                  bestScope = sid;
                  bestNode = n.id;
                }
              }
            }
            if (!bestScope && q.length > 0) bestScope = state.analysis.top_module || "";
            if (bestScope) {
              setActiveTab("schematic");
              state.pendingFocusQuery = bestNode;
              setScope(bestScope, true);
            }
          });
          row.addEventListener("click", () => {
            vscode.postMessage({ type: "openLocation", filePath: d.filePath, line: d.line });
          });
          diagCont.appendChild(row);
        }
      }
    }

    // 2b. Regression Sweep Matrix
    const regCard = $("regressionCard");
    const regCont = $("regressionContent");
    const reg = meta.regressionSummary;
    if (regCard && regCont) {
      if (!reg || !Array.isArray(reg.cells) || reg.cells.length === 0) {
        regCard.style.display = "none";
      } else {
        regCard.style.display = "block";
        const allOk = reg.failedCells === 0 && reg.passedCells === reg.totalCells;
        const mCov = reg.mergedCoverage;
        const covTxt = mCov
          ? ` • Merged Line ${Math.round(mCov.line_pct || 0)}%${mCov.user_total > 0 ? ` • SVA/CG ${Math.round(mCov.user_pct || 0)}%` : ""}`
          : "";
        let html = `<div class="val-detail" style="margin-bottom:6px;"><span class="test-badge ${allOk ? "pass" : "fail"}">${reg.passedCells}/${reg.totalCells} PASS</span>${escapeHtml(covTxt)} • ${Number(reg.durationSec || 0).toFixed(1)}s</div>`;
        html += `<div class="reg-matrix-table">`;
        for (const c of reg.cells) {
          html += `
            <div class="reg-cell-row">
              <div class="reg-cell-main">
                <span class="test-badge ${c.passed ? "pass" : "fail"}">#${c.idx}</span>
                <strong>${escapeHtml(c.testTarget)}</strong>
                <span class="val-detail">[${escapeHtml(c.parameterSet)}] • seed:${escapeHtml(c.seed)} • ${Number(c.durationSec || 0).toFixed(1)}s</span>
              </div>
              <button class="btn-ghost btn-load-cell" data-cell-id="${escapeHtml(c.id)}" title="Load this regression cell's schematic &amp; waveform">Load</button>
            </div>`;
        }
        html += `</div>`;
        regCont.innerHTML = html;
        regCont.querySelectorAll(".btn-load-cell").forEach((btn) => {
          btn.addEventListener("click", () => {
            const cid = btn.getAttribute("data-cell-id");
            if (cid) vscode.postMessage({ type: "loadRegressionCell", cellId: cid });
          });
        });
      }
    }

    // 3. Run-to-Run Signal & Netlist Diff
    const diffCard = $("diffCard");
    const diffCont = $("diffContent");
    const diff = state.analysis && state.analysis.run_diff;
    const netDiff = state.analysis && state.analysis.netlist_diff;
    if (diffCard && diffCont) {
      if (!diff && !netDiff) {
        diffCard.style.display = "none";
      } else {
        diffCard.style.display = "block";
        const chunks = [];
        if (netDiff) {
          const baseLbl = (state.analysis && state.analysis.pinned_baseline_label) || meta.pinnedBaselineLabel;
          chunks.push(
            `<div class="val-detail">${baseLbl ? `vs Baseline (${escapeHtml(baseLbl)}): ` : "Structural Netlist Diff: "}Scopes ${netDiff.prev_scope_count} → ${netDiff.curr_scope_count} • +${netDiff.added_blocks_count || 0} / -${netDiff.removed_blocks_count || 0} / ~${netDiff.modified_blocks_count || 0} blocks</div>`
          );
          if ((netDiff.added_scopes || []).length > 0 || (netDiff.removed_scopes || []).length > 0) {
            chunks.push(
              `<div class="val-detail">Added scopes: ${(netDiff.added_scopes || []).map(escapeHtml).join(", ") || "none"} • Removed: ${(netDiff.removed_scopes || []).map(escapeHtml).join(", ") || "none"}</div>`
            );
          }
        }
        if (diff) {
          const topDeltas = (diff.top_deltas || []).slice(0, 8);
          chunks.push(
            `<div class="val-detail">Signals: ${diff.prev_total_signals} → ${diff.curr_total_signals} • Newly active: ${diff.newly_active.length} • Newly dead: ${diff.newly_dead.length}</div>`
          );
          if (topDeltas.length > 0) {
            chunks.push(
              topDeltas
                .map(
                  (d) =>
                    `<div class="history-row"><span class="net-path">${escapeHtml(d.instance_path)}</span><span>${d.prev_toggles} → ${d.curr_toggles} (${d.delta >= 0 ? "+" : ""}${d.delta})</span></div>`
                )
                .join("")
            );
          }
        }
        diffCont.innerHTML = chunks.join("");
      }
    }

    // 3b. Code, Toggle & SVA/Covergroup Coverage
    const covCard = $("coverageCard");
    const covCont = $("coverageContent");
    const cov = state.analysis && state.analysis.coverage;
    if (covCard && covCont) {
      if (!cov || (cov.line_total === 0 && cov.toggle_total === 0 && cov.branch_total === 0 && (!cov.user_total || cov.user_total === 0))) {
        covCard.style.display = "none";
      } else {
        covCard.style.display = "block";
        const bar = (label, pct, hit, tot) => {
          const p = Math.round(pct || 0);
          const tier = p >= 90 ? "cov-hi" : p >= 60 ? "cov-mid" : "cov-low";
          return `
            <div class="cov-metric-row">
              <div class="cov-metric-top"><span>${label}</span><span>${p}% (${hit}/${tot})</span></div>
              <div class="cov-bar-track"><div class="cov-bar-fill ${tier}" style="width:${Math.min(100, Math.max(0, p))}%"></div></div>
            </div>`;
        };
        let html = bar("Line Coverage", cov.line_pct, cov.line_covered, cov.line_total);
        if (cov.toggle_total > 0) html += bar("Toggle Coverage", cov.toggle_pct, cov.toggle_covered, cov.toggle_total);
        if (cov.branch_total > 0) html += bar("Branch Coverage", cov.branch_pct, cov.branch_covered, cov.branch_total);
        if (cov.user_total > 0) html += bar("SVA & Covergroup Coverage", cov.user_pct || 0, cov.user_covered || 0, cov.user_total);
        html += `<div class="toolbar-inline" style="margin:6px 0;"><button id="btnCovApplySchem" class="btn-secondary">${state.coverageOverlay ? "Hide Schematic Overlay" : "Overlay on Schematic"}</button></div>`;
        covCont.innerHTML = html;
        covCont.querySelector("#btnCovApplySchem")?.addEventListener("click", () => {
          state.coverageOverlay = !state.coverageOverlay;
          $("btnCoverage")?.classList.toggle("active-toggle", state.coverageOverlay);
          persistUiState();
          renderActiveSchematic(true);
          renderConsoleExtras();
        });

        for (const fc of (cov.files || []).slice(0, 12)) {
          const fRow = document.createElement("div");
          fRow.className = "cov-file-row";
          const hitCnt = Array.isArray(fc.line_hits) ? fc.line_hits.length : 0;
          const missArr = Array.isArray(fc.line_misses) ? fc.line_misses : Array.isArray(fc.uncovered_lines) ? fc.uncovered_lines : [];
          const hasLinePts = hitCnt + missArr.length > 0;
          const hasTogglePts = Number(fc.toggle_total || 0) > 0;
          const pct = hasLinePts ? Math.round(fc.line_pct || 0) : hasTogglePts ? Math.round(fc.toggle_pct || 0) : null;
          const pillTxt = hasLinePts ? `${pct}%` : hasTogglePts ? `Tgl ${pct}%` : "N/A";
          const tier = pct === null ? "cov-hi" : pct >= 90 ? "cov-hi" : pct >= 60 ? "cov-mid" : "cov-low";
          const missed = missArr.slice(0, 8);
          fRow.innerHTML = `
            <div class="cov-file-head">
              <span class="file-name" title="${escapeHtml(fc.file_path)}">${escapeHtml(basename(fc.file_path))}</span>
              <span class="tree-cov-pill ${tier}">${pillTxt}</span>
            </div>
            ${
              !hasLinePts
                ? `<div class="val-detail">${hasTogglePts ? `${fc.toggle_covered}/${fc.toggle_total} toggle bits hit (0 procedural line points)` : "Structural wrapper (0 procedural line points)"}</div>`
                : missed.length > 0
                ? `<div class="cov-missed-lines"><span class="val-detail">Uncovered: </span>${missed
                    .map((ln) => `<button class="cov-line-pill" data-ln="${ln}">L${ln}</button>`)
                    .join("")}</div>`
                : `<div class="val-detail">100% lines covered</div>`
            }`;
          fRow.querySelectorAll(".cov-line-pill").forEach((btn) => {
            btn.addEventListener("click", () => {
              vscode.postMessage({
                type: "openLocation",
                filePath: fc.file_path,
                line: Number(btn.getAttribute("data-ln") || 1),
              });
            });
          });
          covCont.appendChild(fRow);
        }

        const userPts = cov.user_points || [];
        if (userPts.length > 0) {
          const upWrap = document.createElement("div");
          upWrap.className = "cov-user-points";
          upWrap.innerHTML = `<div class="val-detail" style="font-weight:600;margin-top:6px;">SVA Properties &amp; Covergroups</div>`;
          for (const pt of userPts.slice(0, 24)) {
            const uRow = document.createElement("div");
            uRow.className = "cov-file-row cov-user-row";
            const hitCls = pt.hits > 0 ? "cov-hi" : "cov-low";
            const kindBadge = pt.kind === "cover_property" ? "SVA" : "CG";
            uRow.innerHTML = `
              <div class="cov-file-head">
                <span><span class="qf-kind-tag">${kindBadge}</span> <strong>${escapeHtml(pt.name)}</strong> <span class="val-detail">${escapeHtml(basename(pt.file_path))}:${pt.line}</span></span>
                <span class="tree-cov-pill ${hitCls}">${pt.hits} hits</span>
              </div>`;
            if (pt.file_path && pt.line) {
              uRow.style.cursor = "pointer";
              uRow.addEventListener("click", () => {
                vscode.postMessage({ type: "openLocation", filePath: pt.file_path, line: pt.line });
              });
            }
            upWrap.appendChild(uRow);
          }
          covCont.appendChild(upWrap);
        }
      }
    }

    // 4. Recent Runs History
    const histEl = $("historyList");
    const hist = meta.history || [];
    if (histEl) {
      if (hist.length === 0) {
        histEl.innerHTML = `<div class="val-detail">No completed runs recorded yet.</div>`;
      } else {
        histEl.innerHTML = "";
        for (const h of hist) {
          const row = document.createElement("div");
          row.className = "history-row";
          row.innerHTML = `
            <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              <span class="test-badge ${h.passed ? "pass" : "fail"}">${h.passed ? "PASS" : "FAIL"}</span>
              <span>${escapeHtml(h.topModule || "?")} / ${escapeHtml(h.testModule)}</span>
              <span class="val-detail">• ${h.timestamp} • ${Number(h.durationSec || 0).toFixed(1)}s</span>
            </div>
            ${h.waveformPath ? `<button class="btn-ghost">Wave</button>` : ""}`;
          row.querySelector("button")?.addEventListener("click", () => {
            vscode.postMessage({ type: "openWaveform", path: h.waveformPath });
          });
          histEl.appendChild(row);
        }
      }
    }
  }

  function appendLogLines(lines) {
    const box = $("logBox");
    if (!box || !lines || lines.length === 0) return;

    const frag = document.createDocumentFragment();
    for (const raw of lines) {
      const div = document.createElement("div");
      const text = String(raw || "");
      let cls = "log-line";
      if (/error|fatal|failed|traceback/i.test(text)) cls += " is-err";
      else if (/warn|%warning/i.test(text)) cls += " is-warn";
      else if (/\[vaporview\]|\[verif_runner\]/i.test(text)) cls += " is-vv";
      div.className = cls;
      div.textContent = text;
      frag.appendChild(div);
    }
    box.appendChild(frag);

    while (box.childElementCount > 1200) {
      box.removeChild(box.firstElementChild);
    }

    applyLogFilters();
    const chk = $("chkAutoScroll");
    if (!chk || chk.checked) {
      box.scrollTop = box.scrollHeight;
    }
  }

  // ---------- Extension Message Dispatcher ----------
  window.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "metaState": {
        state.meta = msg;
        renderStatusAndChrome();
        renderPresetAndBanners();
        renderRtlList();
        renderDesignAndTbCard();
        syncSettingsInputs();
        renderConsoleExtras();
        if (msg.preferredTab) {
          setActiveTab(msg.preferredTab);
        }
        break;
      }
      case "analysisUpdate": {
        const nextVer = typeof msg.analysisVersion === "number" ? msg.analysisVersion : -1;
        state.analysis = msg.analysis || null;
        const nextTop = (state.analysis && state.analysis.top_module) || "";
        const nextRoot = (state.meta && state.meta.activeProjectRoot) || "";
        const projectChanged =
          !state.analysis ||
          (state.renderedTopModule && nextTop && nextTop !== state.renderedTopModule) ||
          (state.renderedProjectRoot && nextRoot && nextRoot !== state.renderedProjectRoot);
        if (nextVer !== state.renderedAnalysisVersion || projectChanged) {
          state.renderedAnalysisVersion = nextVer;
          state.renderedTopModule = nextTop;
          state.renderedProjectRoot = nextRoot;
          if (projectChanged) {
            stopPlaybackTimer();
            state.activeScopeId = "";
            state.scopeHistory = [];
            state.scopeHistIdx = -1;
            state.pendingFocusQuery = "";
            state.currentSelection = null;
            schematicCtrl?.resetHierarchyState();
          }
          state.netsPageLimit = Number(state.meta?.maxRenderedSignals || 500) || 500;
          state.memInspectorState.values = {};
          state.memInspectorState.queriedKey = "";
          populateScopeSelect();
          renderBreadcrumbs();
          renderHierarchyTree();
          renderActiveSchematic(false);
          renderNetsList();
        }
        const lintBtn = $("btnLintMatrix");
        if (lintBtn) {
          const scopeCnt = state.analysis
            ? Object.keys(state.analysis.scope_manifest || state.analysis.schematics || {}).length
            : 0;
          const ls = state.analysis && state.analysis.lint_summary;
          if (scopeCnt > 0) {
            lintBtn.style.display = "inline-block";
            const e = (ls && ls.total_errors) || 0;
            const w = (ls && ls.total_warnings) || 0;
            const a = (ls && ls.total_ast_hazards) || 0;
            lintBtn.textContent =
              e + w + a > 0 ? `Lint (${e}E/${w}W${a ? `/${a}H` : ""})` : "Lint OK";
          } else {
            lintBtn.style.display = "none";
          }
        }
        const memBtn = $("btnMemInspect");
        if (memBtn) {
          const arrCnt = (state.analysis && Array.isArray(state.analysis.memory_arrays)) ? state.analysis.memory_arrays.length : 0;
          memBtn.style.display = arrCnt > 0 ? "inline-block" : "none";
          memBtn.textContent = arrCnt > 0 ? `Arrays (${arrCnt})` : "Arrays";
        }
        syncScrubberBounds();
        syncSettingsInputs();
        renderConsoleExtras();
        renderStatusAndChrome();
        break;
      }
      case "crossTraceData": {
        if (state.analysis && msg.crossTraces) {
          state.analysis.cross_traces = msg.crossTraces;
          state.analysis.cross_traces_rel_path = undefined;
          if (state.currentSelection) {
            updateInspector(state.currentSelection);
          }
        }
        break;
      }
      case "memoryArrayValues": {
        state.memInspectorState.loading = false;
        state.memInspectorState.values = msg.values || {};
        state.memInspectorState.hasWaveform = msg.hasWaveform !== false;
        const dm = $("schemDetailModal");
        if (dm && dm.style.display !== "none" && $("schemDetailTitle")?.textContent?.includes("Register Files")) {
          openSchemDetailModal("memory", { label: "Memory & Register Arrays" });
        }
        break;
      }
      case "regressionUpdate": {
        if (state.meta) {
          state.meta.regressionSummary = msg.summary || null;
          renderConsoleExtras();
        }
        break;
      }
      case "scopeData": {
        if (state.analysis && typeof msg.scopeId === "string" && msg.scope) {
          state.analysis.schematics = state.analysis.schematics || {};
          state.analysis.schematics[msg.scopeId] = msg.scope;
          if (state.activeScopeId === msg.scopeId) {
            renderActiveSchematic(false);
          } else {
            renderActiveSchematic(true);
          }
        }
        break;
      }
      case "scopesBatchData": {
        if (state.analysis && msg.scopes && typeof msg.scopes === "object") {
          state.analysis.schematics = state.analysis.schematics || {};
          Object.assign(state.analysis.schematics, msg.scopes);
          renderActiveSchematic(false);
        }
        break;
      }
      case "watchlistUpdate": {
        state.pinnedWatchlist = Array.isArray(msg.pinnedWatchlist) ? msg.pinnedWatchlist : [];
        renderNetsList();
        break;
      }
      case "stageProgress": {
        if (state.meta) {
          state.meta.stage = msg.stage;
          state.meta.stageDetail = msg.detail || "";
          renderStatusAndChrome();
        }
        break;
      }
      case "validation": {
        if (state.meta) {
          state.meta.validationIssues = msg.issues || [];
          renderPresetAndBanners();
        }
        break;
      }
      case "doctorReport": {
        if (state.meta) {
          state.meta.doctorReport = msg.report || null;
          renderPresetAndBanners();
        }
        break;
      }
      case "liveValues": {
        const msgSeq = typeof msg.seq === "number" ? msg.seq : undefined;
        if (state.isPlaying && msgSeq !== undefined && msgSeq < state.pendingScrubSeq) {
          break;
        }
        state.liveValues = msg.values || {};
        if (typeof msg.time === "number" && Number.isFinite(msg.time)) {
          const tsInfo = parseTimescaleInfo();
          const msgNsScale = unitToNsFactor(msg.units || tsInfo.unit);
          const ticks = tsInfo.nsScale > 0 ? (msg.time * msgNsScale) / tsInfo.nsScale : msg.time;
          if (!state.isPlaying || msgSeq === state.pendingScrubSeq) {
            updateScrubberDisplay(ticks);
          }
          state.liveCursorText = `@ ${msg.time}${msg.units || ""}`;
        }
        const badge = $("liveCursorBadge");
        if (badge) {
          if (typeof msg.time === "number") {
            badge.style.display = "inline-block";
            badge.textContent = `@ ${msg.time}${msg.units || ""}`;
          } else {
            badge.style.display = "none";
          }
        }
        renderWatchStrip();
        if (schematicCtrl) {
          schematicCtrl.setLiveValues(state.liveValues, state.showLiveValues);
        }
        if (state.isPlaying && msgSeq !== undefined && msgSeq === state.pendingScrubSeq) {
          scheduleNextPlaybackStep();
        }
        break;
      }
      case "coverageGutterState": {
        if (state.meta) {
          state.meta.coverageGutterEnabled = Boolean(msg.enabled);
          syncSettingsInputs();
        }
        break;
      }
      case "focusSignal": {
        if (!state.analysis) break;
        const manifest = state.analysis.scope_manifest || {};
        const schematics = state.analysis.schematics || {};
        const scopeKeys = Object.keys(manifest).length > 0 ? Object.keys(manifest) : Object.keys(schematics);
        let targetScope = "";
        if (typeof msg.scopeHint === "string" && msg.scopeHint) {
          if (scopeKeys.includes(msg.scopeHint)) {
            targetScope = msg.scopeHint;
          } else {
            const parts = msg.scopeHint.split(".");
            for (let i = 0; i < parts.length; i++) {
              const cand = parts.slice(i).join(".");
              if (scopeKeys.includes(cand)) {
                targetScope = cand;
                break;
              }
            }
          }
        }
        const focusQuery = msg.instancePath || msg.signalName || "";
        if (targetScope && targetScope !== state.activeScopeId) {
          setActiveTab("schematic");
          state.pendingFocusQuery = focusQuery;
          setScope(targetScope, true);
        } else if (focusQuery && schematicCtrl) {
          setActiveTab("schematic");
          schematicCtrl.focusElement(focusQuery);
        }
        break;
      }
      case "clearLog": {
        const box = $("logBox");
        if (box) box.innerHTML = "";
        break;
      }
      case "log":
        appendLogLines([msg.line]);
        break;
      case "logBatch":
        appendLogLines(msg.lines || []);
        break;
    }
  });

  vscode.postMessage({ type: "ready" });
})();
