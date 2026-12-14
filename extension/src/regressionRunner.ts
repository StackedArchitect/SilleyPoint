import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { SimulationRunner } from "./simRunner";
import {
  RegressionCellResult,
  RegressionSpec,
  RegressionSummary,
  SimulationConfig,
} from "./types";

export interface PlannedRegressionCell {
  idx: number;
  id: string;
  testTarget: string;
  parameterSet: string;
  parameters: string[];
  seed: string;
  buildKey: string;
  outDirHost: string;
  cellConfig: SimulationConfig;
}

/**
 * Splits a parameter-override string such as "WIDTH=8, DEPTH=16" into individual
 * tokens without corrupting nested braces or spaces.
 */
export function parseParameterSetString(raw: string): string[] {
  return raw
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Computes a deterministic build-cache suffix for Verilator compilation artifacts
 * so cells with identical RTL/defines/parameters reuse one compiled Vtop binary.
 */
export function computeCellBuildKey(cfg: SimulationConfig, simRunner: "python" | "sv_binary"): string {
  const sig = {
    simRunner,
    topModule: simRunner === "sv_binary" ? cfg.svTbTopModule || cfg.topModule : cfg.topModule,
    rtlFiles: cfg.rtlFiles,
    includeDirs: cfg.includeDirs,
    libDirs: cfg.libDirs,
    libExts: cfg.libExts,
    defines: cfg.defines,
    parameters: cfg.parameters,
    enableCoverage: Boolean(cfg.enableCoverage),
    enableAssertions: cfg.enableAssertions !== false,
    timing: Boolean(cfg.timing),
    noFatal: Boolean(cfg.noFatal),
    timescale: cfg.timescale,
    traceFormat: cfg.traceFormat,
    traceStructs: Boolean(cfg.traceStructs),
    extraVerilatorArgs: cfg.extraVerilatorArgs,
  };
  return crypto.createHash("sha1").update(JSON.stringify(sig)).digest("hex").slice(0, 10);
}

/**
 * Expands the cartesian product (testTargets x parameterSets x seeds) into runnable
 * isolated cell plans paired with shared Verilator build-cache keys.
 */
export function expandRegressionCells(
  baseRoot: string,
  baseConfig: SimulationConfig,
  spec: RegressionSpec,
  runnerMode: "python" | "sv_binary",
  svTbModules: string[] = []
): PlannedRegressionCell[] {
  const rawTargets = (spec.testTargets || []).map((s) => s.trim()).filter(Boolean);
  const targets =
    rawTargets.length > 0
      ? rawTargets
      : [
          baseConfig.testcase ||
            (runnerMode === "sv_binary"
              ? baseConfig.svTbTopModule || baseConfig.topModule || "main"
              : baseConfig.testFilePath
              ? path.basename(baseConfig.testFilePath, ".py")
              : "default"),
        ];

  const rawParamSets = (spec.parameterSets || []).map((s) => s.trim()).filter(Boolean);
  const paramSets =
    rawParamSets.length > 0
      ? rawParamSets
      : [baseConfig.parameters.length > 0 ? baseConfig.parameters.join(", ") : "default"];

  const rawSeeds = (spec.seeds || []).map((s) => s.trim()).filter(Boolean);
  const seeds = rawSeeds.length > 0 ? rawSeeds : [baseConfig.seed || ""];
  const traceOnFailOnly = Boolean(spec.traceOnFailOnly ?? baseConfig.traceOnFailOnly);

  const svTbSet = new Set(svTbModules);
  const plans: PlannedRegressionCell[] = [];
  let idx = 0;

  for (const target of targets) {
    for (const paramStr of paramSets) {
      for (const seed of seeds) {
        idx++;
        const cellConfig: SimulationConfig = {
          ...baseConfig,
          simMode: runnerMode,
          parameters:
            paramStr === "default" ? [...baseConfig.parameters] : parseParameterSetString(paramStr),
          seed,
          traceFormat: traceOnFailOnly ? "none" : baseConfig.traceFormat,
          plusargs: [...(baseConfig.plusargs || [])],
          rtlFiles: [...baseConfig.rtlFiles],
          dataFiles: [...(baseConfig.dataFiles || [])],
        };

        if (runnerMode === "python") {
          const [filePart, tcPart] = target.includes("::")
            ? target.split("::", 2)
            : [undefined, undefined];
          if (filePart && filePart.toLowerCase().endsWith(".py")) {
            const absPy = path.isAbsolute(filePart) ? filePart : path.resolve(baseRoot, filePart);
            cellConfig.testFilePath = absPy;
            cellConfig.testcase = (tcPart || "").trim();
          } else if (target.toLowerCase().endsWith(".py")) {
            const absPy = path.isAbsolute(target) ? target : path.resolve(baseRoot, target);
            cellConfig.testFilePath = absPy;
            cellConfig.testcase = "";
          } else if (
            rawTargets.length > 0 &&
            !(rawTargets.length === 1 && baseConfig.testFilePath && target === path.basename(baseConfig.testFilePath, ".py"))
          ) {
            cellConfig.testcase = target;
          }
        } else {
          if (target.toLowerCase().endsWith(".sv") || target.toLowerCase().endsWith(".v")) {
            const absSv = path.isAbsolute(target) ? target : path.resolve(baseRoot, target);
            if (fs.existsSync(absSv) && !cellConfig.rtlFiles.includes(absSv)) {
              cellConfig.rtlFiles.push(absSv);
            }
            cellConfig.svTbTopModule = path.basename(target, path.extname(target));
          } else if (svTbSet.has(target) || target.startsWith("tb_")) {
            cellConfig.svTbTopModule = target;
          } else if (rawTargets.length > 0 && target !== (baseConfig.svTbTopModule || baseConfig.topModule)) {
            cellConfig.plusargs.push(`+TESTCASE=${target}`);
          }
        }

        const buildKey = `reg_${computeCellBuildKey(cellConfig, runnerMode)}`;
        const outDirHost = path.join(baseRoot, "sim_out", "regression", `cell_${idx}`);
        plans.push({
          idx,
          id: `cell_${idx}`,
          testTarget: target,
          parameterSet: paramStr,
          parameters: cellConfig.parameters,
          seed,
          buildKey,
          outDirHost,
          cellConfig,
        });
      }
    }
  }

  return plans;
}

/**
 * Executes a regression matrix while sharing compiled Verilator build directories across
 * matching parameter sets, then merges passing cell coverage into a unified report.
 */
export async function executeRegressionSweep(params: {
  runner: SimulationRunner;
  projectRoot: string;
  baseConfig: SimulationConfig;
  spec: RegressionSpec;
  runnerMode: "python" | "sv_binary";
  svTbModules?: string[];
  baselineAnalysisHost?: string;
  onLine: (line: string) => void;
  onCellUpdate: (cells: RegressionCellResult[], totalCells: number) => void;
}): Promise<RegressionSummary> {
  const {
    runner,
    projectRoot,
    baseConfig,
    spec,
    runnerMode,
    svTbModules = [],
    baselineAnalysisHost,
    onLine,
    onCellUpdate,
  } = params;

  const plans = expandRegressionCells(projectRoot, baseConfig, spec, runnerMode, svTbModules);
  const startedTs = Date.now();
  const startedAt = new Date().toLocaleTimeString();

  const regRoot = path.join(projectRoot, "sim_out", "regression");
  fs.rmSync(regRoot, { recursive: true, force: true });
  fs.mkdirSync(regRoot, { recursive: true });

  const results: RegressionCellResult[] = [];
  const warmedBuildKeys = new Set<string>();
  const concurrency = Math.max(1, Math.min(4, Math.round(spec.concurrency ?? 2)));
  let aborted = false;

  const runSinglePlan = async (plan: PlannedRegressionCell): Promise<RegressionCellResult> => {
    const tag = `[REG ${plan.idx}/${plans.length} | ${plan.testTarget} | ${plan.parameterSet}${plan.seed ? ` | seed=${plan.seed}` : ""}]`;
    onLine(`${tag} Starting...`);
    const res = await runner.run(
      projectRoot,
      plan.cellConfig,
      "sim",
      (ln) => onLine(`${tag} ${ln}`),
      undefined,
      {
        outDirHostOverride: plan.outDirHost,
        simBuildSuffix: plan.buildKey,
        baselineAnalysisHost,
        trackSingleProc: false,
      }
    );
    if (res.cancelled) aborted = true;
    const analysisHost = path.join(plan.outDirHost, "analysis.json");
    const firstFail = res.testResults.find((t) => t.status === "fail")?.failureMessage;
    const cellRes: RegressionCellResult = {
      id: plan.id,
      idx: plan.idx,
      testTarget: plan.testTarget,
      parameterSet: plan.parameterSet,
      seed: plan.seed || "auto",
      passed: res.passed,
      exitCode: res.exitCode,
      durationSec: res.durationSec,
      outDirHost: plan.outDirHost,
      waveformPath: res.waveformPath,
      resultsXmlPath: res.resultsXmlPath,
      coverageDatPath: res.coverageDatPath,
      analysisPath: fs.existsSync(analysisHost) ? analysisHost : undefined,
      failureSummary: firstFail || (res.passed ? undefined : `exit ${res.exitCode}`),
    };
    results.push(cellRes);
    results.sort((a, b) => a.idx - b.idx);
    onCellUpdate([...results], plans.length);
    return cellRes;
  };

  // Warm one cell per unique buildKey sequentially first to avoid concurrent writes into the same Vtop build dir.
  const remainingPlans: PlannedRegressionCell[] = [];
  for (const plan of plans) {
    if (aborted) break;
    if (!warmedBuildKeys.has(plan.buildKey)) {
      warmedBuildKeys.add(plan.buildKey);
      await runSinglePlan(plan);
    } else {
      remainingPlans.push(plan);
    }
  }

  // Run remaining cells (reusing compiled Vtop binaries) with bounded concurrency.
  let nextIdx = 0;
  const worker = async () => {
    while (!aborted && nextIdx < remainingPlans.length) {
      const myPlan = remainingPlans[nextIdx++];
      if (myPlan) {
        await runSinglePlan(myPlan);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, remainingPlans.length) }, () => worker()));

  const traceOnFailOnly = Boolean(spec.traceOnFailOnly ?? baseConfig.traceOnFailOnly);
  if (!aborted && traceOnFailOnly) {
    const failedToRetrace = results.filter((c) => !c.passed).slice(0, 5);
    if (failedToRetrace.length > 0) {
      const targetTraceFmt = baseConfig.traceFormat === "none" ? "fst" : baseConfig.traceFormat;
      onLine(
        `[REG] traceOnFailOnly enabled: re-running ${failedToRetrace.length} failed cell(s) with ${targetTraceFmt.toUpperCase()} waveforms...`
      );
      for (const failedCell of failedToRetrace) {
        if (aborted) break;
        const plan = plans.find((p) => p.id === failedCell.id);
        if (!plan) continue;
        const tracedCfg: SimulationConfig = {
          ...plan.cellConfig,
          traceFormat: targetTraceFmt,
        };
        const tracedBuildKey = `reg_${computeCellBuildKey(tracedCfg, runnerMode)}`;
        const updated = await runner.run(
          projectRoot,
          tracedCfg,
          "sim",
          (ln) => onLine(`[TRACE-RERUN #${plan.idx}] ${ln}`),
          undefined,
          {
            outDirHostOverride: plan.outDirHost,
            simBuildSuffix: tracedBuildKey,
            baselineAnalysisHost,
            trackSingleProc: false,
          }
        );
        if (updated.cancelled) aborted = true;
        const analysisHost = path.join(plan.outDirHost, "analysis.json");
        failedCell.waveformPath = updated.waveformPath;
        failedCell.coverageDatPath = updated.coverageDatPath || failedCell.coverageDatPath;
        failedCell.analysisPath = fs.existsSync(analysisHost) ? analysisHost : failedCell.analysisPath;
        onCellUpdate([...results], plans.length);
      }
    }
  }

  const covInputs = results.map((c) => c.coverageDatPath).filter((p): p is string => Boolean(p));
  const repCell = results.find((c) => c.passed) || results[0];
  let mergedCoverageDatPath: string | undefined;
  let mergedAnalysisPath: string | undefined;
  let mergedCoverage = null;

  if (baseConfig.enableCoverage && covInputs.length > 0 && repCell) {
    const mergeOut = path.join(regRoot, "merged");
    const repPlan = plans.find((p) => p.id === repCell.id);
    const merged = await runner.mergeCoverage(
      projectRoot,
      (runnerMode === "sv_binary"
        ? repPlan?.cellConfig.svTbTopModule || baseConfig.topModule
        : baseConfig.topModule
      ).trim(),
      baseConfig.maxSignals ?? 40,
      mergeOut,
      repPlan?.buildKey || "",
      covInputs,
      repCell.waveformPath,
      (ln) => onLine(`[MERGE-COV] ${ln}`)
    );
    mergedCoverageDatPath = merged.coverageDatPath;
    mergedAnalysisPath = merged.analysisPath;
    mergedCoverage = merged.analysis?.coverage ?? null;
  }

  const passedCells = results.filter((c) => c.passed).length;
  return {
    id: `reg_${startedTs}`,
    startedAt,
    durationSec: (Date.now() - startedTs) / 1000,
    totalCells: plans.length,
    passedCells,
    failedCells: results.length - passedCells,
    mergedCoverageDatPath,
    mergedAnalysisPath,
    mergedCoverage,
    cells: results.sort((a, b) => a.idx - b.idx),
  };
}
