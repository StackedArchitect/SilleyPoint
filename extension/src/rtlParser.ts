import * as fs from "fs";
import * as path from "path";
import {
  InstantiationRef,
  ModuleInfo,
  PortInfo,
  ProjectPreset,
  RtlHierarchyAnalysis,
  RtlTreeNode,
  TestCaseInfo,
  TestFileInfo,
  WorkspaceScanResult,
} from "./types";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "sim_build",
  "sim_out",
  "__pycache__",
  ".venv",
  "venv",
  ".pytest_cache",
  "dist",
  "out",
  ".vscode",
  "target",
]);

const RTL_EXTS = new Set([".v", ".sv"]);
const HEADER_EXTS = new Set([".vh", ".svh"]);
const DATA_EXTS = new Set([".hex", ".mem", ".bin", ".dat"]);

interface CachedRtlFileEntry {
  sig: string;
  pkgDecl: string[];
  hasModule: boolean;
  hasInterface: boolean;
  imports: string[];
  modules: ModuleInfo[];
}

const rtlParseCache = new Map<string, CachedRtlFileEntry>();
const MAX_PARSE_CACHE = 8000;

export function clearRtlParseCache(): void {
  rtlParseCache.clear();
}

function buildRtlMetaFromContent(
  filePath: string,
  raw: string,
  definesKey: string,
  defines: string[],
  sig: string
): CachedRtlFileEntry {
  const stripped = stripVerilogCommentsPreserveLines(raw);
  const content = preprocessConditionals(stripped, defines);
  const pkgDecl = Array.from(
    content.matchAll(/\bpackage\s+(?:automatic\s+|static\s+)?([A-Za-z_]\w*)\b/g)
  ).map((m) => m[1]);
  const hasModule = /\bmodule\s+(?:automatic\s+|static\s+)?[A-Za-z_]\w*\b/.test(content);
  const hasInterface = /\binterface\s+(?:automatic\s+|static\s+)?[A-Za-z_]\w*\b/.test(content);
  const imports = Array.from(new Set(Array.from(content.matchAll(/\b([A-Za-z_]\w*)\s*::/g)).map((m) => m[1])));
  const modules = parseRtlSource(content, filePath);
  const entry: CachedRtlFileEntry = { sig, pkgDecl, hasModule, hasInterface, imports, modules };
  if (sig) {
    if (rtlParseCache.size >= MAX_PARSE_CACHE) {
      let evictCount = 1000;
      for (const k of rtlParseCache.keys()) {
        rtlParseCache.delete(k);
        if (--evictCount <= 0) break;
      }
    }
    rtlParseCache.set(`${path.normalize(filePath)}|${definesKey}`, entry);
  }
  return entry;
}

function getRtlFileMeta(filePath: string, defines: string[] = []): CachedRtlFileEntry {
  const definesKey = [...defines].map((d) => d.trim()).filter(Boolean).sort().join("|");
  const cacheKey = `${path.normalize(filePath)}|${definesKey}`;
  try {
    const st = fs.statSync(filePath);
    const sig = `${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
    const hit = rtlParseCache.get(cacheKey);
    if (hit && hit.sig === sig) return hit;
    const raw = fs.readFileSync(filePath, "utf-8");
    return buildRtlMetaFromContent(filePath, raw, definesKey, defines, sig);
  } catch {
    return { sig: "", pkgDecl: [], hasModule: false, hasInterface: false, imports: [], modules: [] };
  }
}

async function getRtlFileMetaAsync(filePath: string, defines: string[] = []): Promise<CachedRtlFileEntry> {
  const definesKey = [...defines].map((d) => d.trim()).filter(Boolean).sort().join("|");
  const cacheKey = `${path.normalize(filePath)}|${definesKey}`;
  try {
    const st = await fs.promises.stat(filePath);
    const sig = `${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
    const hit = rtlParseCache.get(cacheKey);
    if (hit && hit.sig === sig) return hit;
    const raw = await fs.promises.readFile(filePath, "utf-8");
    return buildRtlMetaFromContent(filePath, raw, definesKey, defines, sig);
  } catch {
    return { sig: "", pkgDecl: [], hasModule: false, hasInterface: false, imports: [], modules: [] };
  }
}

export function orderSystemVerilogFiles(files: string[], defines: string[] = []): string[] {
  const unique = Array.from(new Set(files.filter((f) => typeof f === "string" && f.length > 0)));
  return orderSystemVerilogFromEntries(
    unique.map((filePath) => ({ filePath, entry: getRtlFileMeta(filePath, defines) }))
  );
}

function orderSystemVerilogFromEntries(
  items: Array<{ filePath: string; entry: CachedRtlFileEntry }>
): string[] {
  const meta = items.map(({ filePath, entry }) => {
    const definedModules = entry.modules
      .filter((m) => m.kind === "module" || m.kind === "interface")
      .map((m) => m.name);
    const instantiated = entry.modules.flatMap((m) => m.instantiatedModules || []);
    return {
      filePath,
      pkgDecl: entry.pkgDecl,
      hasModule: entry.hasModule,
      hasInterface: entry.hasInterface,
      imports: entry.imports,
      definedModules,
      instantiated,
    };
  });

  const purePackages = meta.filter((m) => m.pkgDecl.length > 0 && !m.hasModule);
  const interfaces = meta.filter((m) => m.hasInterface && m.pkgDecl.length === 0 && !m.hasModule);
  const others = meta.filter(
    (m) =>
      !(m.pkgDecl.length > 0 && !m.hasModule) &&
      !(m.hasInterface && m.pkgDecl.length === 0 && !m.hasModule)
  );

  const pkgOwner = new Map<string, string>();
  for (const p of purePackages) {
    for (const pkgName of p.pkgDecl) {
      pkgOwner.set(pkgName, p.filePath);
    }
  }
  const orderedPkgs: string[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const pkgByPath = new Map(purePackages.map((p) => [p.filePath, p]));

  function visitPkg(fp: string) {
    if (visited.has(fp) || visiting.has(fp)) return;
    visiting.add(fp);
    const entry = pkgByPath.get(fp);
    if (entry) {
      for (const imp of entry.imports) {
        const dep = pkgOwner.get(imp);
        if (dep && dep !== fp) {
          visitPkg(dep);
        }
      }
      orderedPkgs.push(fp);
    }
    visiting.delete(fp);
    visited.add(fp);
  }

  for (const p of purePackages) {
    visitPkg(p.filePath);
  }

  // Topological sort (leaf modules first -> top module last) for remaining RTL files
  const modOwner = new Map<string, string>();
  for (const o of others) {
    for (const mn of o.definedModules) {
      modOwner.set(mn, o.filePath);
    }
  }
  const orderedOthers: string[] = [];
  const visitingMod = new Set<string>();
  const visitedMod = new Set<string>();
  const otherByPath = new Map(others.map((o) => [o.filePath, o]));

  function visitMod(fp: string) {
    if (visitedMod.has(fp) || visitingMod.has(fp)) return;
    visitingMod.add(fp);
    const entry = otherByPath.get(fp);
    if (entry) {
      for (const inst of entry.instantiated) {
        const dep = modOwner.get(inst);
        if (dep && dep !== fp) {
          visitMod(dep);
        }
      }
      orderedOthers.push(fp);
    }
    visitingMod.delete(fp);
    visitedMod.add(fp);
  }

  for (const o of others) {
    visitMod(o.filePath);
  }

  return [
    ...orderedPkgs,
    ...interfaces.map((i) => i.filePath),
    ...orderedOthers,
  ];
}

export function detectProjectPresets(
  rootDir: string,
  rtlFiles: string[],
  pythonFiles: string[],
  filelistFiles: string[]
): ProjectPreset[] {
  if (!rootDir || !fs.existsSync(rootDir)) {
    return [];
  }
  const presets: ProjectPreset[] = [];
  let topEntries: fs.Dirent[];
  try {
    topEntries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const rootPrefix = path.resolve(rootDir) + path.sep;
  const subDirs = topEntries
    .filter((d) => d.isDirectory() && !IGNORED_DIRS.has(d.name))
    .map((d) => d.name);

  const pickBestFilelist = (files: string[]): string | undefined => {
    if (files.length === 0) return undefined;
    return [...files].sort((a, b) => a.split(path.sep).length - b.split(path.sep).length)[0];
  };

  const inspectSubproject = (subPath: string, label: string): ProjectPreset | null => {
    const subPrefix = path.resolve(subPath) + path.sep;
    const subRtl = rtlFiles.filter((f) => path.resolve(f).startsWith(subPrefix));
    const subPy = pythonFiles.filter((f) => path.resolve(f).startsWith(subPrefix));
    const subF = filelistFiles.filter((f) => path.resolve(f).startsWith(subPrefix));
    if (
      subRtl.length > 0 &&
      (subPy.length > 0 ||
        subF.length > 0 ||
        fs.existsSync(path.join(subPath, ".silleypoint.json")) ||
        fs.existsSync(path.join(subPath, ".verif_runner.json")) ||
        subRtl.some((f) => /(?:^|[\\/])(?:tb_|.*_tb\.|test_)|[\\/](?:tb|sim)[\\/]/i.test(f)))
    ) {
      return {
        id: label,
        name: label,
        rootDir: subPath,
        filelistPath: pickBestFilelist(subF),
        rtlCount: subRtl.length,
        testCount: subPy.length,
      };
    }
    return null;
  };

  const CONTAINER_SKIP = new Set(["rtl", "tb", "tests", "src", "inc", "include", "docs", "extension"]);

  for (const sub of subDirs) {
    if (CONTAINER_SKIP.has(sub)) {
      continue;
    }
    const subPath = path.join(rootDir, sub);
    if (sub === "extension" || fs.existsSync(path.join(subPath, "src", "extension.ts"))) {
      continue;
    }

    // If `sub` hosts nested subprojects (e.g. `examples/complex_soc_switch`, `examples/sample_axi_router`),
    // promote each subproject cleanly rather than collapsing all of them into one mixed preset.
    let childEntries: fs.Dirent[] = [];
    try {
      childEntries = fs.readdirSync(subPath, { withFileTypes: true });
    } catch {
      childEntries = [];
    }
    const nestedProjects: ProjectPreset[] = [];
    const hasDirectRtlOrProfile =
      fs.existsSync(path.join(subPath, "rtl")) ||
      fs.existsSync(path.join(subPath, "src")) ||
      fs.existsSync(path.join(subPath, ".silleypoint.json")) ||
      fs.existsSync(path.join(subPath, "files.f"));

    if (!hasDirectRtlOrProfile) {
      for (const ch of childEntries) {
        if (!ch.isDirectory() || IGNORED_DIRS.has(ch.name) || CONTAINER_SKIP.has(ch.name)) continue;
        const chPath = path.join(subPath, ch.name);
        const nested = inspectSubproject(chPath, `${sub}/${ch.name}`);
        if (nested) nestedProjects.push(nested);
      }
    }

    if (nestedProjects.length > 0) {
      presets.push(...nestedProjects);
    } else {
      const single = inspectSubproject(subPath, sub);
      if (single) presets.push(single);
    }
  }

  // Check if root itself directly owns rtl/ + tb/ (not just via subprojects)
  const directRtl = rtlFiles.filter((f) => {
    const rel = path.resolve(f).slice(rootPrefix.length);
    const first = rel.split(path.sep)[0];
    return !subDirs.includes(first) || first === "rtl" || first === "src";
  });
  const directPy = pythonFiles.filter((f) => {
    const rel = path.resolve(f).slice(rootPrefix.length);
    const first = rel.split(path.sep)[0];
    return !subDirs.includes(first) || first === "tb" || first === "tests";
  });

  const hasPureSvTbDir = (dir: string) => {
    const p = path.join(rootDir, dir);
    return fs.existsSync(p) && rtlFiles.some((f) => path.resolve(f).startsWith(rootPrefix) && /(?:tb_|_tb\.|test_)/i.test(path.basename(f)));
  };
  if (presets.length > 0 && directRtl.length > 0 && (directPy.length > 0 || hasPureSvTbDir("tb") || hasPureSvTbDir("rtl"))) {
    presets.unshift({
      id: "__root__",
      name: path.basename(rootDir) || "Workspace Root",
      rootDir,
      rtlCount: directRtl.length,
      testCount: directPy.length,
    });
  }

  return presets;
}

export function scanWorkspaceDirectory(
  rootDir: string,
  extraFiles: string[] = [],
  defines: string[] = []
): WorkspaceScanResult {
  const rtlFilesRaw: string[] = [];
  const headerFiles: string[] = [];
  const dataFiles: string[] = [];
  const pythonFiles: string[] = [];
  const filelistFiles: string[] = [];
  const resolvedRoot = rootDir ? path.resolve(rootDir) : "";

  function walk(dir: string) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        // Never ingest SilleyPoint's own extension source/bundled demo tree when opened from the parent repo.
        if (
          path.resolve(fullPath) !== resolvedRoot &&
          fs.existsSync(path.join(fullPath, "src", "extension.ts")) &&
          fs.existsSync(path.join(fullPath, "package.json"))
        ) {
          continue;
        }
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (RTL_EXTS.has(ext)) {
          rtlFilesRaw.push(fullPath);
        } else if (HEADER_EXTS.has(ext)) {
          headerFiles.push(fullPath);
        } else if (DATA_EXTS.has(ext)) {
          dataFiles.push(fullPath);
        } else if (ext === ".py") {
          pythonFiles.push(fullPath);
        } else if (ext === ".f" || ext === ".vc") {
          filelistFiles.push(fullPath);
        }
      }
    }
  }

  if (rootDir && fs.existsSync(rootDir)) {
    walk(rootDir);
  }

  for (const fp of extraFiles) {
    if (fp && fs.existsSync(fp)) {
      const ext = path.extname(fp).toLowerCase();
      if (RTL_EXTS.has(ext) && !rtlFilesRaw.includes(fp)) rtlFilesRaw.push(fp);
      else if (HEADER_EXTS.has(ext) && !headerFiles.includes(fp)) headerFiles.push(fp);
      else if (DATA_EXTS.has(ext) && !dataFiles.includes(fp)) dataFiles.push(fp);
      else if (ext === ".py" && !pythonFiles.includes(fp)) pythonFiles.push(fp);
      else if ((ext === ".f" || ext === ".vc") && !filelistFiles.includes(fp)) filelistFiles.push(fp);
    }
  }

  rtlFilesRaw.sort();
  const rtlFiles = orderSystemVerilogFiles(rtlFilesRaw, defines);
  headerFiles.sort();
  dataFiles.sort();
  pythonFiles.sort();
  filelistFiles.sort();

  const modules: ModuleInfo[] = [];
  for (const file of rtlFiles) {
    modules.push(...getRtlFileMeta(file, defines).modules);
  }

  const testFiles: TestFileInfo[] = [];
  for (const pyFile of pythonFiles) {
    testFiles.push(parsePythonTestFile(pyFile));
  }

  const presets = detectProjectPresets(rootDir, rtlFiles, pythonFiles, filelistFiles);

  return {
    workspaceRoot: rootDir,
    rtlFiles,
    headerFiles,
    dataFiles,
    pythonFiles,
    filelistFiles,
    modules,
    testFiles,
    presets,
  };
}

export async function scanWorkspaceDirectoryAsync(
  rootDir: string,
  extraFiles: string[] = [],
  defines: string[] = []
): Promise<WorkspaceScanResult> {
  const rtlFilesRaw: string[] = [];
  const headerFiles: string[] = [];
  const dataFiles: string[] = [];
  const pythonFiles: string[] = [];
  const filelistFiles: string[] = [];
  const resolvedRoot = rootDir ? path.resolve(rootDir) : "";

  async function walk(dir: string): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          path.resolve(fullPath) !== resolvedRoot &&
          fs.existsSync(path.join(fullPath, "src", "extension.ts")) &&
          fs.existsSync(path.join(fullPath, "package.json"))
        ) {
          continue;
        }
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (RTL_EXTS.has(ext)) rtlFilesRaw.push(fullPath);
        else if (HEADER_EXTS.has(ext)) headerFiles.push(fullPath);
        else if (DATA_EXTS.has(ext)) dataFiles.push(fullPath);
        else if (ext === ".py") pythonFiles.push(fullPath);
        else if (ext === ".f" || ext === ".vc") filelistFiles.push(fullPath);
      }
    }
  }

  if (rootDir && fs.existsSync(rootDir)) {
    await walk(rootDir);
  }

  for (const fp of extraFiles) {
    if (fp && fs.existsSync(fp)) {
      const ext = path.extname(fp).toLowerCase();
      if (RTL_EXTS.has(ext) && !rtlFilesRaw.includes(fp)) rtlFilesRaw.push(fp);
      else if (HEADER_EXTS.has(ext) && !headerFiles.includes(fp)) headerFiles.push(fp);
      else if (DATA_EXTS.has(ext) && !dataFiles.includes(fp)) dataFiles.push(fp);
      else if (ext === ".py" && !pythonFiles.includes(fp)) pythonFiles.push(fp);
      else if ((ext === ".f" || ext === ".vc") && !filelistFiles.includes(fp)) filelistFiles.push(fp);
    }
  }

  rtlFilesRaw.sort();
  headerFiles.sort();
  dataFiles.sort();
  pythonFiles.sort();
  filelistFiles.sort();

  const metaEntries: CachedRtlFileEntry[] = [];
  const PARSE_CHUNK = 48;
  for (let i = 0; i < rtlFilesRaw.length; i += PARSE_CHUNK) {
    const slice = rtlFilesRaw.slice(i, i + PARSE_CHUNK);
    const chunkRes = await Promise.all(slice.map((fp) => getRtlFileMetaAsync(fp, defines)));
    metaEntries.push(...chunkRes);
  }
  const items = rtlFilesRaw.map((fp, i) => ({ filePath: fp, entry: metaEntries[i] }));
  const rtlFiles = orderSystemVerilogFromEntries(items);
  const modulesByFile = new Map(items.map((it) => [it.filePath, it.entry.modules]));
  const modules = rtlFiles.flatMap((fp) => modulesByFile.get(fp) || []);
  const testFiles = pythonFiles.map((pyFile) => parsePythonTestFile(pyFile));
  const presets = detectProjectPresets(rootDir, rtlFiles, pythonFiles, filelistFiles);

  return {
    workspaceRoot: rootDir,
    rtlFiles,
    headerFiles,
    dataFiles,
    pythonFiles,
    filelistFiles,
    modules,
    testFiles,
    presets,
  };
}

export interface RustScanPayload {
  scan_ms?: number;
  root?: string;
  rtl_files?: string[];
  header_files?: string[];
  data_files?: string[];
  python_files?: string[];
  filelist_files?: string[];
  rtl_meta?: Array<{
    path: string;
    includes?: string[];
    has_dumpfile?: boolean;
    is_testbench_file?: boolean;
  }>;
  modules?: Array<{
    name: string;
    kind: string;
    is_interface?: boolean;
    is_package?: boolean;
    is_testbench?: boolean;
    file_path: string;
    line: number;
    ports?: Array<{ name: string; direction: string; width?: string }>;
    parameters?: Array<{ name: string; default_value?: string }>;
    instantiations?: Array<{ module_name: string; instance_name: string; line: number }>;
    packages_used?: string[];
    has_dumpfile?: boolean;
  }>;
}

export function rustScanToWorkspaceResult(
  payload: RustScanPayload,
  rootDirHost: string,
  mapToHost: (p: string) => string = (p) => p,
  _defines: string[] = []
): WorkspaceScanResult {
  const rtlFilesRaw = Array.from(new Set((payload.rtl_files || []).map(mapToHost))).sort();
  const headerFiles = Array.from(new Set((payload.header_files || []).map(mapToHost))).sort();
  const dataFiles = Array.from(new Set((payload.data_files || []).map(mapToHost))).sort();
  const pythonFiles = Array.from(new Set((payload.python_files || []).map(mapToHost))).sort();
  const filelistFiles = Array.from(new Set((payload.filelist_files || []).map(mapToHost))).sort();

  const metaByPath = new Map<string, { includes: string[]; hasDumpfile: boolean }>();
  for (const m of payload.rtl_meta || []) {
    const hp = path.normalize(mapToHost(m.path)).toLowerCase();
    metaByPath.set(hp, {
      includes: m.includes || [],
      hasDumpfile: Boolean(m.has_dumpfile),
    });
  }

  const modules: ModuleInfo[] = (payload.modules || []).map((rm) => {
    const hostPath = mapToHost(rm.file_path);
    const meta = metaByPath.get(path.normalize(hostPath).toLowerCase());
    const insts = (rm.instantiations || []).map((inst) => ({
      moduleName: inst.module_name,
      instanceName: inst.instance_name,
      line: inst.line,
    }));
    const ports = (rm.ports || []).map((p) => {
      const w = p.width || "";
      const dir: "input" | "output" | "inout" =
        p.direction === "output" ? "output" : p.direction === "inout" ? "inout" : "input";
      return {
        name: p.name,
        direction: dir,
        widthExpr: w,
        bitWidth: estimateBitWidth(w),
      };
    });
    const kind =
      rm.is_package || rm.kind === "package"
        ? ("package" as const)
        : rm.is_interface || rm.kind === "interface"
        ? ("interface" as const)
        : ("module" as const);
    return {
      name: rm.name,
      kind,
      filePath: hostPath,
      line: rm.line || 1,
      parameters: (rm.parameters || []).map((p) => p.name),
      ports,
      instantiatedModules: Array.from(new Set(insts.map((i) => i.moduleName))),
      instantiations: insts,
      importedPackages: rm.packages_used || [],
      includes: meta?.includes || [],
      isTestbench: Boolean(rm.is_testbench || rm.kind === "program"),
      hasDumpfile: Boolean(rm.has_dumpfile || meta?.hasDumpfile),
    };
  });

  // Sort RTL files cleanly by role & package dependency without re-reading files via fs
  const modsByFile = new Map<string, ModuleInfo[]>();
  const pkgOwner = new Map<string, string>();
  for (const m of modules) {
    const k = m.filePath;
    const arr = modsByFile.get(k) || [];
    arr.push(m);
    modsByFile.set(k, arr);
    if (m.kind === "package") pkgOwner.set(m.name, k);
  }
  const depsByFile = new Map<string, Set<string>>();
  for (const fp of rtlFilesRaw) {
    const deps = new Set<string>();
    for (const m of modsByFile.get(fp) || []) {
      for (const pName of m.importedPackages || []) {
        const owner = pkgOwner.get(pName);
        if (owner && owner !== fp) deps.add(owner);
      }
    }
    depsByFile.set(fp, deps);
  }
  const rankFile = (fp: string): number => {
    const ms = modsByFile.get(fp) || [];
    if (ms.some((m) => m.kind === "package")) return 0;
    if (ms.some((m) => m.kind === "interface")) return 1;
    if (ms.length > 0 && ms.every((m) => m.isTestbench)) return 3;
    return 2;
  };
  const prioritized = [...rtlFilesRaw].sort((a, b) => rankFile(a) - rankFile(b) || a.localeCompare(b));
  const rtlFiles: string[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visitFile = (fp: string) => {
    if (visited.has(fp) || visiting.has(fp)) return;
    visiting.add(fp);
    for (const d of depsByFile.get(fp) || []) visitFile(d);
    visiting.delete(fp);
    visited.add(fp);
    rtlFiles.push(fp);
  };
  for (const fp of prioritized) visitFile(fp);

  const testFiles = pythonFiles.map((pyFile) => parsePythonTestFile(pyFile));
  const presets = detectProjectPresets(rootDirHost, rtlFiles, pythonFiles, filelistFiles);

  return {
    workspaceRoot: rootDirHost,
    rtlFiles,
    headerFiles,
    dataFiles,
    pythonFiles,
    filelistFiles,
    modules,
    testFiles,
    presets,
  };
}

function stripVerilogCommentsPreserveLines(src: string): string {
  let out = src.replace(/\/\*[\s\S]*?\*\//g, (match) =>
    match.replace(/[^\n]/g, " ")
  );
  out = out.replace(/\/\/[^\n]*/g, "");
  return out;
}

export function preprocessConditionals(src: string, extraDefines: string[] = []): string {
  const defines = new Set<string>();
  for (const d of extraDefines) {
    const clean = d.trim();
    if (!clean) continue;
    const eq = clean.indexOf("=");
    defines.add(eq >= 0 ? clean.slice(0, eq).trim() : clean);
  }

  const lines = src.split(/\r?\n/);
  const stack: Array<{ parentActive: boolean; branchTaken: boolean; curActive: boolean }> = [];
  const outLines: string[] = new Array(lines.length);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const currentlyActive = stack.length === 0 ? true : stack[stack.length - 1].curActive;

    const ifdefMatch = trimmed.match(/^`(ifdef|ifndef)\s+([A-Za-z_]\w*)/);
    if (ifdefMatch) {
      const cond = defines.has(ifdefMatch[2]);
      const match = ifdefMatch[1] === "ifdef" ? cond : !cond;
      const curActive = currentlyActive && match;
      stack.push({ parentActive: currentlyActive, branchTaken: match, curActive });
      outLines[i] = "";
      continue;
    }

    const elsifMatch = trimmed.match(/^`elsif\s+([A-Za-z_]\w*)/);
    if (elsifMatch && stack.length > 0) {
      const top = stack[stack.length - 1];
      const match = !top.branchTaken && defines.has(elsifMatch[1]);
      top.branchTaken = top.branchTaken || match;
      top.curActive = top.parentActive && match;
      outLines[i] = "";
      continue;
    }

    if (/^`else\b/.test(trimmed) && stack.length > 0) {
      const top = stack[stack.length - 1];
      const match = !top.branchTaken;
      top.branchTaken = true;
      top.curActive = top.parentActive && match;
      outLines[i] = "";
      continue;
    }

    if (/^`endif\b/.test(trimmed) && stack.length > 0) {
      stack.pop();
      outLines[i] = "";
      continue;
    }

    if (!currentlyActive) {
      outLines[i] = "";
      continue;
    }

    const defMatch = trimmed.match(/^`define\s+([A-Za-z_]\w*)/);
    if (defMatch) {
      defines.add(defMatch[1]);
    }
    const undefMatch = trimmed.match(/^`undef\s+([A-Za-z_]\w*)/);
    if (undefMatch) {
      defines.delete(undefMatch[1]);
    }

    outLines[i] = line;
  }

  return outLines.join("\n");
}

function estimateBitWidth(widthExpr: string): number {
  const cleaned = widthExpr.replace(/\s+/g, "");
  if (!cleaned) {
    return 1;
  }
  const simpleRange = cleaned.match(/^\[(\d+):(\d+)\]$/);
  if (simpleRange) {
    const msb = parseInt(simpleRange[1], 10);
    const lsb = parseInt(simpleRange[2], 10);
    return Math.abs(msb - lsb) + 1;
  }
  return 8;
}

function findMatchingParen(src: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelCommas(block: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let bracket = 0;
  let start = 0;
  for (let i = 0; i < block.length; i++) {
    const ch = block[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "," && depth === 0 && bracket === 0) {
      parts.push(block.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = block.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseParameterList(paramText: string): string[] {
  const params: string[] = [];
  for (const chunk of splitTopLevelCommas(paramText)) {
    const m = chunk.match(
      /(?:parameter\s+)?(?:int|integer|logic|bit|reg|string)?\s*(?:\[[^\]]+\]\s*)?([A-Za-z_]\w*)\s*=/
    );
    if (m) params.push(m[1]);
  }
  return params;
}

function parseAnsiPortList(portText: string, knownInterfaces: Set<string> = new Set()): PortInfo[] {
  const ports: PortInfo[] = [];
  let lastDir: "input" | "output" | "inout" = "input";
  let lastWidthExpr = "";

  for (const rawItem of splitTopLevelCommas(portText)) {
    const item = rawItem.replace(/\s*=[\s\S]*$/, "").trim();
    if (!item) continue;

    // Recognize SystemVerilog interface / modport port (`axi_if.master m_axi`) OR un-modported interface port (`axi_if m_axi`)
    const ifModMatch = item.match(/^([A-Za-z_]\w*)\s*\.\s*([A-Za-z_]\w*)\s+([A-Za-z_]\w*)(?:\s*\[[^\]]+\])*\s*$/);
    if (ifModMatch) {
      ports.push({
        name: ifModMatch[3],
        direction: "inout",
        widthExpr: `${ifModMatch[1]}.${ifModMatch[2]}`,
        bitWidth: 1,
        isInterface: true,
        modport: ifModMatch[2],
      });
      continue;
    }

    const ifBareMatch = item.match(/^([A-Za-z_]\w*)\s+([A-Za-z_]\w*)(?:\s*\[[^\]]+\])*\s*$/);
    if (
      ifBareMatch &&
      !SV_KEYWORDS.has(ifBareMatch[1]) &&
      (knownInterfaces.has(ifBareMatch[1]) || /_if$/i.test(ifBareMatch[1]))
    ) {
      ports.push({
        name: ifBareMatch[2],
        direction: "inout",
        widthExpr: ifBareMatch[1],
        bitWidth: 1,
        isInterface: true,
      });
      continue;
    }

    const dirMatch = item.match(/^\b(input|output|inout)\b\s*(.*)$/s);
    let rest = item;
    if (dirMatch) {
      lastDir = dirMatch[1] as "input" | "output" | "inout";
      rest = dirMatch[2].trim();
      lastWidthExpr = "";
    }

    rest = rest
      .replace(/^\b(?:wire|reg|logic|bit|signed|unsigned|var|tri)\b\s+/g, "")
      .replace(/^\b(?:wire|reg|logic|bit|signed|unsigned|var|tri)\b\s+/g, "")
      .trim();

    const widthMatch = rest.match(/^(\[[^\]]+\](?:\s*\[[^\]]+\])*)\s*(.*)$/s);
    if (widthMatch) {
      lastWidthExpr = widthMatch[1].replace(/\s+/g, "");
      rest = widthMatch[2].trim();
    }

    const nameMatch = rest.match(/([A-Za-z_]\w*)(?:\s*\[[^\]]+\])*\s*$/);
    if (nameMatch) {
      ports.push({
        name: nameMatch[1],
        direction: lastDir,
        widthExpr: lastWidthExpr,
        bitWidth: estimateBitWidth(lastWidthExpr),
      });
    }
  }
  return ports;
}

function parseNonAnsiBodyPorts(headerNames: string[], body: string): PortInfo[] {
  const declByName = new Map<string, PortInfo>();
  const declRe = /\b(input|output|inout)\b([^;]+);/g;
  let m: RegExpExecArray | null;
  while ((m = declRe.exec(body)) !== null) {
    const dir = m[1] as "input" | "output" | "inout";
    let rest = m[2]
      .replace(/\b(?:wire|reg|logic|bit|signed|unsigned|var|tri)\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    let widthExpr = "";
    const widthMatch = rest.match(/^(\[[^\]]+\](?:\s*\[[^\]]+\])*)\s*(.*)$/);
    if (widthMatch) {
      widthExpr = widthMatch[1].replace(/\s+/g, "");
      rest = widthMatch[2].trim();
    }
    const bitWidth = estimateBitWidth(widthExpr);
    for (const part of splitTopLevelCommas(rest)) {
      const idMatch = part.trim().match(/^([A-Za-z_]\w*)/);
      if (idMatch) {
        declByName.set(idMatch[1], {
          name: idMatch[1],
          direction: dir,
          widthExpr,
          bitWidth,
        });
      }
    }
  }

  const ordered: PortInfo[] = [];
  for (const hname of headerNames) {
    const found = declByName.get(hname);
    if (found) ordered.push(found);
  }
  return ordered;
}

const SV_KEYWORDS = new Set([
  "module", "endmodule", "interface", "endinterface", "package", "endpackage",
  "begin", "end", "if", "else", "for", "while", "repeat", "forever", "case", "casex",
  "casez", "endcase", "default", "always", "always_ff", "always_comb", "always_latch",
  "initial", "final", "assign", "generate", "endgenerate", "genvar", "function",
  "endfunction", "task", "endtask", "return", "localparam", "parameter", "typedef",
  "struct", "enum", "union", "logic", "reg", "wire", "bit", "int", "integer", "shortint",
  "longint", "byte", "real", "realtime", "time", "string", "void", "signed", "unsigned",
  "const", "static", "automatic", "local", "protected", "virtual", "extern", "pure", "ref",
  "unique", "unique0", "priority", "tri", "var", "supply0", "supply1",
  "input", "output", "inout", "modport", "import", "export", "assert", "property",
  "sequence", "endsequence", "endproperty", "fork", "join", "join_any", "join_none", "wait",
  "posedge", "negedge", "cover", "assume", "restrict", "clocking", "endclocking",
  "constraint", "covergroup", "endgroup", "class", "endclass", "program", "endprogram",
  "and", "nand", "or", "nor", "xor", "xnor", "buf", "not", "bufif0", "bufif1", "notif0", "notif1",
]);

const BOUNDARY_SKIP_BLOCKS: Record<string, RegExp> = {
  function: /\bendfunction\b/g,
  task: /\bendtask\b/g,
  class: /\bendclass\b/g,
  clocking: /\bendclocking\b/g,
  covergroup: /\bendgroup\b/g,
  property: /\bendproperty\b/g,
  sequence: /\bendsequence\b/g,
};

const PAREN_CONDITION_KEYWORDS = new Set([
  "if", "for", "case", "casex", "casez", "foreach", "repeat", "while", "wait",
]);

function countNewlines(s: string, start: number, end: number): number {
  let n = 0;
  for (let i = start; i < end; i++) {
    if (s[i] === "\n") n++;
  }
  return n;
}

function skipBalancedBrackets(src: string, idx: number): number {
  let p = idx;
  while (p < src.length) {
    while (p < src.length && /\s/.test(src[p])) p++;
    if (src[p] !== "[") break;
    let depth = 0;
    while (p < src.length) {
      if (src[p] === "[") depth++;
      else if (src[p] === "]") {
        depth--;
        if (depth === 0) {
          p++;
          break;
        }
      }
      p++;
    }
  }
  return p;
}

function extractInstantiations(
  body: string,
  selfName: string,
  bodyStartLine: number
): InstantiationRef[] {
  const refs: InstantiationRef[] = [];
  const seenKey = new Set<string>();
  let i = 0;
  let line = bodyStartLine;
  let parenDepth = 0;
  let bracketDepth = 0;
  let atBoundary = true;

  const advanceTo = (nextIdx: number) => {
    if (nextIdx > i) {
      line += countNewlines(body, i, nextIdx);
      i = nextIdx;
    }
  };

  while (i < body.length) {
    const ch = body[i];
    if (ch === "\n") {
      line++;
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      i++;
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < body.length) {
        if (body[i] === "\\" && i + 1 < body.length) {
          if (body[i + 1] === "\n") line++;
          i += 2;
          continue;
        }
        if (body[i] === "\n") line++;
        if (body[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      i++;
      continue;
    }
    if (ch === "[") {
      bracketDepth++;
      i++;
      continue;
    }
    if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      i++;
      continue;
    }

    if (parenDepth > 0 || bracketDepth > 0) {
      i++;
      continue;
    }

    if (ch === ";") {
      atBoundary = true;
      i++;
      continue;
    }

    if (!/[A-Za-z_]/.test(ch)) {
      if (ch === "=") {
        atBoundary = false;
      }
      i++;
      continue;
    }

    const idStart = i;
    const idLine = line;
    let idEnd = i + 1;
    while (idEnd < body.length && /[A-Za-z0-9_$]/.test(body[idEnd])) idEnd++;
    const tok = body.slice(idStart, idEnd);

    const endSkipRe = BOUNDARY_SKIP_BLOCKS[tok];
    if (endSkipRe) {
      endSkipRe.lastIndex = idEnd;
      const m = endSkipRe.exec(body);
      if (m) {
        advanceTo(m.index + m[0].length);
      } else {
        advanceTo(idEnd);
      }
      atBoundary = true;
      continue;
    }

    if (tok === "begin" || tok === "fork") {
      let p = idEnd;
      while (p < body.length && /\s/.test(body[p])) p++;
      if (body[p] === ":") {
        p++;
        while (p < body.length && /\s/.test(body[p])) p++;
        while (p < body.length && /[A-Za-z0-9_$]/.test(body[p])) p++;
      }
      advanceTo(p);
      atBoundary = true;
      continue;
    }

    if (tok === "end" || tok === "endgenerate" || tok === "generate" || tok === "else") {
      advanceTo(idEnd);
      atBoundary = true;
      continue;
    }

    if (tok === "unique" || tok === "unique0" || tok === "priority") {
      advanceTo(idEnd);
      continue;
    }

    if (PAREN_CONDITION_KEYWORDS.has(tok)) {
      let p = idEnd;
      while (p < body.length && /\s/.test(body[p])) p++;
      if (body[p] === "(") {
        const closeP = findMatchingParen(body, p);
        if (closeP !== -1) p = closeP + 1;
      }
      advanceTo(p);
      atBoundary = true;
      continue;
    }

    if (atBoundary && !SV_KEYWORDS.has(tok) && tok !== selfName) {
      let p = idEnd;
      while (p < body.length && /\s/.test(body[p])) p++;
      if (body[p] === "#") {
        p++;
        while (p < body.length && /\s/.test(body[p])) p++;
        if (body[p] === "(") {
          const closeP = findMatchingParen(body, p);
          if (closeP !== -1) {
            p = closeP + 1;
            while (p < body.length && /\s/.test(body[p])) p++;
          } else {
            p = -1;
          }
        } else {
          p = -1;
        }
      }

      if (p !== -1) {
        const parsedInstances: InstantiationRef[] = [];
        let ok = false;
        while (p < body.length) {
          while (p < body.length && /\s/.test(body[p])) p++;
          const instMatch = body.slice(p).match(/^([A-Za-z_]\w*)/);
          if (!instMatch || SV_KEYWORDS.has(instMatch[1])) {
            break;
          }
          const instName = instMatch[1];
          const instLine = idLine + countNewlines(body, idStart, p);
          p += instName.length;
          p = skipBalancedBrackets(body, p);
          while (p < body.length && /\s/.test(body[p])) p++;
          if (body[p] !== "(") {
            break;
          }
          const closeConn = findMatchingParen(body, p);
          if (closeConn === -1) {
            break;
          }
          parsedInstances.push({ moduleName: tok, instanceName: instName, line: instLine });
          p = closeConn + 1;
          while (p < body.length && /\s/.test(body[p])) p++;
          if (body[p] === ",") {
            p++;
            continue;
          }
          if (body[p] === ";") {
            p++;
            ok = true;
          }
          break;
        }

        if (ok && parsedInstances.length > 0) {
          for (const ref of parsedInstances) {
            const key = `${ref.moduleName}:${ref.instanceName}:${ref.line}`;
            if (!seenKey.has(key)) {
              seenKey.add(key);
              refs.push(ref);
            }
          }
          advanceTo(p);
          atBoundary = true;
          continue;
        }
      }
    }

    advanceTo(idEnd);
    atBoundary = false;
  }

  return refs;
}

function extractInstantiatedModules(body: string, selfName: string, bodyStartLine = 1): string[] {
  return Array.from(
    new Set(extractInstantiations(body, selfName, bodyStartLine).map((r) => r.moduleName))
  );
}

export function parseRtlSource(cleaned: string, filePath: string): ModuleInfo[] {
  const includes = Array.from(cleaned.matchAll(/`include\s+"([^"]+)"/g)).map((m) => m[1]);
  const importedPackages = Array.from(
    new Set(Array.from(cleaned.matchAll(/\b([A-Za-z_]\w*)\s*::/g)).map((m) => m[1]))
  );
  const hasTimingConstructs =
    /\b(?:wait\s*\(|fork\b|forever\b)|(?:^|[;\n:]|\bbegin\b|\belse\b|\balways\b|\bassign\b|<=|=)\s*#\s*(?:\d+(?:\.\d+)?(?:\s*(?:fs|ps|ns|us|ms|s))?|\([^)]+\))/m.test(
      cleaned
    );

  const results: ModuleInfo[] = [];
  const localInterfaces = new Set<string>(
    Array.from(cleaned.matchAll(/\binterface\s+(?:automatic\s+|static\s+)?([A-Za-z_]\w*)\b/g)).map((x) => x[1])
  );
  const fileHasDumpfile = /\$dumpfile\s*\(/.test(cleaned);

  const declRe = /\b(module|interface|package)\s+(?:automatic\s+|static\s+)?([A-Za-z_]\w*)\b/g;
  let m: RegExpExecArray | null;
  while ((m = declRe.exec(cleaned)) !== null) {
    const declKind = m[1] as "module" | "interface" | "package";
    const name = m[2];
    const line = cleaned.slice(0, m.index).split("\n").length;
    let cursor = m.index + m[0].length;

    while (cursor < cleaned.length && /\s/.test(cleaned[cursor])) cursor++;

    if (declKind === "package") {
      results.push({
        name,
        kind: "package",
        filePath,
        line,
        parameters: [],
        ports: [],
        importedPackages,
        includes,
      });
      continue;
    }

    while (cleaned.slice(cursor).startsWith("import")) {
      const semi = cleaned.indexOf(";", cursor);
      if (semi === -1) break;
      cursor = semi + 1;
      while (cursor < cleaned.length && /\s/.test(cleaned[cursor])) cursor++;
    }

    let parameters: string[] = [];
    if (cleaned[cursor] === "#") {
      cursor++;
      while (cursor < cleaned.length && /\s/.test(cleaned[cursor])) cursor++;
      if (cleaned[cursor] === "(") {
        const closeParam = findMatchingParen(cleaned, cursor);
        if (closeParam !== -1) {
          parameters = parseParameterList(cleaned.slice(cursor + 1, closeParam));
          cursor = closeParam + 1;
        }
      }
    }

    while (cursor < cleaned.length && /\s/.test(cleaned[cursor])) cursor++;

    let ports: PortInfo[] = [];
    let nonAnsiNames: string[] = [];
    if (cleaned[cursor] === "(") {
      const closePort = findMatchingParen(cleaned, cursor);
      if (closePort !== -1) {
        const portBlock = cleaned.slice(cursor + 1, closePort);
        cursor = closePort + 1;
        if (
          /\b(?:input|output|inout)\b/.test(portBlock) ||
          /\b[A-Za-z_]\w*\s*\.\s*[A-Za-z_]\w*\s+[A-Za-z_]\w*/.test(portBlock) ||
          /^[A-Za-z_]\w*\s+[A-Za-z_]\w*\s*(?:,|$)/m.test(portBlock)
        ) {
          ports = parseAnsiPortList(portBlock, localInterfaces);
        } else {
          nonAnsiNames = splitTopLevelCommas(portBlock)
            .map((s) => s.match(/([A-Za-z_]\w*)$/)?.[1] || "")
            .filter(Boolean);
        }
      }
    }

    const bodyStartLine = cleaned.slice(0, cursor).split("\n").length;
    const endKw = declKind === "interface" ? /\bendinterface\b/ : /\bendmodule\b/;
    const restAfter = cleaned.slice(cursor);
    const endMatch = endKw.exec(restAfter);
    const body = endMatch ? restAfter.slice(0, endMatch.index) : restAfter;

    if (ports.length === 0 && nonAnsiNames.length > 0) {
      ports = parseNonAnsiBodyPorts(nonAnsiNames, body);
    }

    const instantiations = extractInstantiations(body, name, bodyStartLine);
    const instantiatedModules = Array.from(new Set(instantiations.map((r) => r.moduleName)));
    const bodyHasFinishOrDump =
      /\$(?:finish|stop|fatal|error|dumpfile|dumpvars)\b/.test(body) ||
      /\b(?:uvm_fatal|uvm_error|TEST_PASS|TEST_FAIL)\b/.test(body);
    const isTbByName = /^(?:tb_|tb$|test_|testbench)/i.test(name) || /(?:_tb|_testbench)$/i.test(name);
    const isTestbench =
      declKind === "module" &&
      (isTbByName ||
        (ports.length === 0 && /\binitial\b/.test(body) && bodyHasFinishOrDump));

    results.push({
      name,
      kind: declKind,
      filePath,
      line,
      parameters,
      ports,
      instantiatedModules,
      instantiations,
      importedPackages,
      includes,
      hasTimingConstructs,
      isTestbench,
      hasDumpfile: fileHasDumpfile,
    });
  }

  return results;
}

export function analyzeRtlHierarchy(
  selectedModules: ModuleInfo[],
  configuredTop = "",
  autoDetect = true
): RtlHierarchyAnalysis {
  const candidates = selectedModules.filter((m) => m.kind !== "package");
  const dutCandidates = candidates.filter((m) => m.kind === "module" && !m.isTestbench);
  const moduleCandidates = dutCandidates.length > 0 ? dutCandidates : candidates.filter((m) => m.kind === "module");
  const svTestbenchModules = candidates
    .filter((m) => m.kind === "module" && Boolean(m.isTestbench))
    .map((m) => m.name);
  const modMap = new Map<string, ModuleInfo>();
  for (const m of candidates) {
    if (!modMap.has(m.name)) {
      modMap.set(m.name, m);
    }
  }

  // Compute DUT in-degree ignoring instantiations originating from SystemVerilog testbenches
  // so tb_dut instantiating dut does not displace `dut` as the detected DUT Top Module.
  const inDegree = new Map<string, number>();
  for (const m of candidates) {
    inDegree.set(m.name, 0);
  }
  for (const m of candidates) {
    if (m.isTestbench && dutCandidates.length > 0) continue;
    const refs =
      m.instantiations ||
      (m.instantiatedModules || []).map((mn) => ({
        moduleName: mn,
        instanceName: mn,
        line: m.line,
      }));
    for (const r of refs) {
      if (r.moduleName !== m.name && inDegree.has(r.moduleName)) {
        inDegree.set(r.moduleName, (inDegree.get(r.moduleName) || 0) + 1);
      }
    }
  }

  const statsMemo = new Map<string, { count: number; maxDepth: number }>();
  const computeStats = (modName: string, visiting: Set<string>): { count: number; maxDepth: number } => {
    const cached = statsMemo.get(modName);
    if (cached) return cached;
    const mod = modMap.get(modName);
    if (!mod || visiting.has(modName)) {
      return { count: 0, maxDepth: 0 };
    }
    visiting.add(modName);
    const refs =
      mod.instantiations ||
      (mod.instantiatedModules || []).map((mn) => ({
        moduleName: mn,
        instanceName: mn,
        line: mod.line,
      }));
    let count = 0;
    let maxDepth = 0;
    for (const r of refs) {
      const childStats = computeStats(r.moduleName, visiting);
      count += 1 + childStats.count;
      maxDepth = Math.max(maxDepth, 1 + childStats.maxDepth);
    }
    visiting.delete(modName);
    const res = { count, maxDepth };
    statsMemo.set(modName, res);
    return res;
  };

  const rankList = (moduleCandidates.length > 0 ? moduleCandidates : candidates).map((m, idx) => {
    const st = computeStats(m.name, new Set());
    return {
      name: m.name,
      inDeg: inDegree.get(m.name) || 0,
      count: st.count,
      depth: st.maxDepth,
      idx,
    };
  });

  rankList.sort((a, b) => {
    const aUnref = a.inDeg === 0 ? 1 : 0;
    const bUnref = b.inDeg === 0 ? 1 : 0;
    if (aUnref !== bUnref) return bUnref - aUnref;
    if (a.count !== b.count) return b.count - a.count;
    if (a.depth !== b.depth) return b.depth - a.depth;
    return b.idx - a.idx;
  });

  const detectedTopModule = rankList[0]?.name || "";
  const candidateRoots = rankList.filter((r) => r.inDeg === 0).map((r) => r.name);
  const activeTopModule =
    autoDetect || !configuredTop || !modMap.has(configuredTop)
      ? detectedTopModule
      : configuredTop;

  const unresolvedSet = new Set<string>();
  const reachableFromActive = new Set<string>();

  const buildNode = (
    modName: string,
    instanceName: string,
    callLine: number,
    pathId: string,
    ancestors: Set<string>,
    trackReachable: boolean
  ): RtlTreeNode => {
    const def = modMap.get(modName);
    if (!def) {
      unresolvedSet.add(modName);
      return {
        id: pathId,
        instanceName,
        moduleName: modName,
        kind: "missing",
        filePath: "",
        line: callLine,
        missing: true,
        children: [],
      };
    }

    if (trackReachable) reachableFromActive.add(modName);

    if (ancestors.has(modName)) {
      return {
        id: pathId,
        instanceName,
        moduleName: modName,
        kind: def.kind === "interface" ? "interface" : "module",
        filePath: def.filePath,
        line: def.line,
        recursive: true,
        children: [],
      };
    }

    const nextAncestors = new Set(ancestors);
    nextAncestors.add(modName);

    const refs =
      def.instantiations ||
      (def.instantiatedModules || []).map((mn, idx) => ({
        moduleName: mn,
        instanceName: `u_${idx}`,
        line: def.line,
      }));

    const children = refs.map((r, idx) =>
      buildNode(
        r.moduleName,
        r.instanceName,
        r.line,
        `${pathId}/${r.instanceName}_${idx}`,
        nextAncestors,
        trackReachable
      )
    );

    return {
      id: pathId,
      instanceName,
      moduleName: modName,
      kind: def.kind === "interface" ? "interface" : "module",
      filePath: def.filePath,
      line: def.line,
      isTestbench: def.isTestbench,
      children,
    };
  };

  const roots: RtlTreeNode[] = [];
  if (activeTopModule && modMap.has(activeTopModule)) {
    roots.push(buildNode(activeTopModule, activeTopModule, 1, activeTopModule, new Set(), true));
  }
  for (const cand of candidateRoots) {
    if (cand !== activeTopModule && !reachableFromActive.has(cand)) {
      roots.push(buildNode(cand, cand, 1, cand, new Set(), false));
    }
  }
  for (const tbName of svTestbenchModules) {
    if (tbName !== activeTopModule && !candidateRoots.includes(tbName)) {
      roots.push(buildNode(tbName, tbName, 1, tbName, new Set(), false));
    }
  }

  return {
    detectedTopModule,
    activeTopModule,
    candidateRoots,
    svTestbenchModules,
    roots,
    unresolvedModules: Array.from(unresolvedSet),
  };
}

export function computeReachableCompileFiles(
  topModule: string,
  checkedFiles: string[],
  activeModules: ModuleInfo[]
): { reachableFiles: string[]; unusedFiles: string[] } {
  const cleanTop = topModule.trim();
  if (!cleanTop || checkedFiles.length === 0) {
    return { reachableFiles: [...checkedFiles], unusedFiles: [] };
  }

  const modsByName = new Map<string, ModuleInfo[]>();
  const pkgsByName = new Map<string, ModuleInfo[]>();
  for (const mod of activeModules) {
    const map = mod.kind === "package" ? pkgsByName : modsByName;
    const arr = map.get(mod.name) || [];
    arr.push(mod);
    map.set(mod.name, arr);
  }

  if (!modsByName.has(cleanTop)) {
    return { reachableFiles: [...checkedFiles], unusedFiles: [] };
  }

  const norm = (fp: string) => path.normalize(fp).toLowerCase();
  const reachableFileSet = new Set<string>();
  const visitedModNames = new Set<string>();
  const modQueue: string[] = [cleanTop];
  const pkgQueue: string[] = [];

  while (modQueue.length > 0) {
    const cur = modQueue.shift()!;
    if (visitedModNames.has(cur)) continue;
    visitedModNames.add(cur);

    for (const def of modsByName.get(cur) || []) {
      reachableFileSet.add(norm(def.filePath));
      for (const pkg of def.importedPackages || []) {
        pkgQueue.push(pkg);
      }
      const childNames = [
        ...(def.instantiatedModules || []),
        ...((def.ports || [])
          .filter((p) => p.isInterface && p.widthExpr)
          .map((p) => p.widthExpr.split(".")[0].trim())),
      ];
      for (const ch of childNames) {
        if (ch && !visitedModNames.has(ch) && modsByName.has(ch)) {
          modQueue.push(ch);
        }
      }
    }
  }

  // Keep SVA bind monitors reachable whenever any bound target module is in the compiled hierarchy
  let foundNewBind = true;
  while (foundNewBind) {
    foundNewBind = false;
    for (const fp of checkedFiles) {
      if (reachableFileSet.has(norm(fp))) continue;
      let raw = "";
      try {
        raw = stripVerilogCommentsPreserveLines(fs.readFileSync(fp, "utf-8"));
      } catch {
        continue;
      }
      const bindRe = /\bbind\s+([A-Za-z_]\w*)(?:\s*:\s*[^\s;]+)?\s+([A-Za-z_]\w*)/g;
      let bm: RegExpExecArray | null;
      while ((bm = bindRe.exec(raw)) !== null) {
        const targetMod = bm[1];
        const checkerMod = bm[2];
        if (visitedModNames.has(targetMod)) {
          reachableFileSet.add(norm(fp));
          foundNewBind = true;
          if (checkerMod && !visitedModNames.has(checkerMod) && modsByName.has(checkerMod)) {
            modQueue.push(checkerMod);
          }
        }
      }
    }
    while (modQueue.length > 0) {
      const cur = modQueue.shift()!;
      if (visitedModNames.has(cur)) continue;
      visitedModNames.add(cur);
      for (const def of modsByName.get(cur) || []) {
        reachableFileSet.add(norm(def.filePath));
        for (const pkg of def.importedPackages || []) {
          pkgQueue.push(pkg);
        }
        for (const ch of def.instantiatedModules || []) {
          if (ch && !visitedModNames.has(ch) && modsByName.has(ch)) {
            modQueue.push(ch);
          }
        }
      }
    }
  }

  const visitedPkgs = new Set<string>();
  while (pkgQueue.length > 0) {
    const curPkg = pkgQueue.shift()!;
    if (visitedPkgs.has(curPkg)) continue;
    visitedPkgs.add(curPkg);
    for (const def of pkgsByName.get(curPkg) || []) {
      reachableFileSet.add(norm(def.filePath));
      for (const depPkg of def.importedPackages || []) {
        if (!visitedPkgs.has(depPkg)) pkgQueue.push(depPkg);
      }
    }
  }

  const reachableFiles: string[] = [];
  const unusedFiles: string[] = [];
  for (const fp of checkedFiles) {
    if (path.extname(fp).toLowerCase() === ".vlt" || reachableFileSet.has(norm(fp))) {
      reachableFiles.push(fp);
    } else {
      unusedFiles.push(fp);
    }
  }

  return {
    reachableFiles: reachableFiles.length > 0 ? reachableFiles : [...checkedFiles],
    unusedFiles,
  };
}

export function parseRtlFile(filePath: string, defines: string[] = []): ModuleInfo[] {
  return getRtlFileMeta(filePath, defines).modules;
}

export function parsePythonTestFile(filePath: string): TestFileInfo {
  const moduleName = path.basename(filePath, ".py");
  let content = "";
  try {
    content = fs.readFileSync(filePath, "utf-8");
  } catch {
    return { filePath, moduleName, tests: [] };
  }

  const lines = content.split(/\r?\n/);
  const tests: TestCaseInfo[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const isPyuvm = /^@pyuvm\.test\b/.test(trimmed) || /^@test\b/.test(trimmed);
    const isCocotb = /^@cocotb\.test\b/.test(trimmed);
    if (!isPyuvm && !isCocotb) continue;

    for (let j = i + 1; j < Math.min(lines.length, i + 15); j++) {
      const next = lines[j].trim();
      const classMatch = next.match(/^class\s+([A-Za-z_]\w*)\b/);
      if (classMatch && isPyuvm) {
        tests.push({ name: classMatch[1], kind: "pyuvm", line: j + 1 });
        break;
      }
      const defMatch = next.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
      if (defMatch) {
        tests.push({
          name: defMatch[1],
          kind: isPyuvm ? "pyuvm" : "cocotb",
          line: j + 1,
        });
        break;
      }
    }
  }

  return { filePath, moduleName, tests };
}

export interface ParsedFilelist {
  rtlFiles: string[];
  dataFiles: string[];
  includeDirs: string[];
  libDirs: string[];
  libExts: string[];
  defines: string[];
  warnings: string[];
}

function tokenizeFilelist(src: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) {
    tokens.push(cur);
  }
  return tokens;
}

export function parseFilelist(
  filelistPath: string,
  visited = new Set<string>()
): ParsedFilelist {
  const empty: ParsedFilelist = {
    rtlFiles: [],
    dataFiles: [],
    includeDirs: [],
    libDirs: [],
    libExts: [],
    defines: [],
    warnings: [],
  };
  const resolvedSelf = path.resolve(filelistPath);
  if (visited.has(resolvedSelf)) {
    return empty;
  }
  if (!fs.existsSync(resolvedSelf)) {
    empty.warnings.push(`Filelist not found: ${resolvedSelf}`);
    return empty;
  }
  visited.add(resolvedSelf);

  const baseDir = path.dirname(resolvedSelf);
  let content = "";
  try {
    content = fs.readFileSync(resolvedSelf, "utf-8");
  } catch (err) {
    empty.warnings.push(`Cannot read filelist ${resolvedSelf}: ${String(err)}`);
    return empty;
  }

  const rtlFiles: string[] = [];
  const dataFiles: string[] = [];
  const includeDirs: string[] = [];
  const libDirs: string[] = [];
  const libExts: string[] = [];
  const defines: string[] = [];
  const warnings: string[] = [];

  const cleaned = stripVerilogCommentsPreserveLines(content);
  const tokens = tokenizeFilelist(cleaned);

  const resolveEnvPath = (raw: string) => {
    const resolveVar = (v: string) =>
      v === "PWD" || v === "PROJ_ROOT" || v === "TOP_DIR"
        ? baseDir
        : process.env[v] || "";
    const expanded = raw
      .replace(/\$\(([A-Za-z_]\w*)\)/g, (_, v) => resolveVar(v))
      .replace(/\$\{([A-Za-z_]\w*)\}/g, (_, v) => resolveVar(v))
      .replace(/\$([A-Za-z_]\w*)/g, (_, v) => resolveVar(v));
    return path.resolve(baseDir, expanded);
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.startsWith("+incdir+")) {
      for (const d of tok.slice("+incdir+".length).split("+").filter(Boolean)) {
        includeDirs.push(resolveEnvPath(d));
      }
    } else if (tok === "-I" && i + 1 < tokens.length) {
      includeDirs.push(resolveEnvPath(tokens[++i]));
    } else if (tok.startsWith("-I") && tok.length > 2) {
      includeDirs.push(resolveEnvPath(tok.slice(2)));
    } else if (tok === "-y" && i + 1 < tokens.length) {
      libDirs.push(resolveEnvPath(tokens[++i]));
    } else if (tok.startsWith("-y") && tok.length > 2) {
      libDirs.push(resolveEnvPath(tok.slice(2)));
    } else if (tok.startsWith("+libext+")) {
      for (const ext of tok.slice("+libext+".length).split("+").filter(Boolean)) {
        libExts.push(ext);
      }
    } else if (tok.startsWith("+define+")) {
      for (const def of tok.slice("+define+".length).split("+").filter(Boolean)) {
        defines.push(def);
      }
    } else if (tok === "-D" && i + 1 < tokens.length) {
      defines.push(tokens[++i]);
    } else if (tok.startsWith("-D") && tok.length > 2) {
      defines.push(tok.slice(2));
    } else if ((tok === "-f" || tok === "-F") && i + 1 < tokens.length) {
      const nested = parseFilelist(resolveEnvPath(tokens[++i]), visited);
      rtlFiles.push(...nested.rtlFiles);
      dataFiles.push(...nested.dataFiles);
      includeDirs.push(...nested.includeDirs);
      libDirs.push(...nested.libDirs);
      libExts.push(...nested.libExts);
      defines.push(...nested.defines);
      warnings.push(...nested.warnings);
    } else if (tok === "-v" && i + 1 < tokens.length) {
      const fp = resolveEnvPath(tokens[++i]);
      if (fs.existsSync(fp)) rtlFiles.push(fp);
      else warnings.push(`File in .f does not exist: ${fp}`);
    } else if (!tok.startsWith("-") && !tok.startsWith("+")) {
      const ext = path.extname(tok).toLowerCase();
      if (RTL_EXTS.has(ext) || ext === ".vlt") {
        const fp = resolveEnvPath(tok);
        if (fs.existsSync(fp)) rtlFiles.push(fp);
        else warnings.push(`RTL file in .f does not exist: ${fp}`);
      } else if (DATA_EXTS.has(ext)) {
        const fp = resolveEnvPath(tok);
        if (fs.existsSync(fp)) dataFiles.push(fp);
      }
    }
  }

  return { rtlFiles, dataFiles, includeDirs, libDirs, libExts, defines, warnings };
}
