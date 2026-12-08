import * as fs from "fs";
import * as path from "path";
import {
  ModuleInfo,
  PortInfo,
  ProjectPreset,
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

export function orderSystemVerilogFiles(files: string[], defines: string[] = []): string[] {
  const unique = Array.from(new Set(files.filter((f) => typeof f === "string" && f.length > 0)));
  const meta = unique.map((filePath) => {
    let raw = "";
    try {
      raw = fs.readFileSync(filePath, "utf-8");
    } catch {
      raw = "";
    }
    const content = preprocessConditionals(stripVerilogCommentsPreserveLines(raw), defines);
    const pkgDecl = Array.from(
      content.matchAll(/\bpackage\s+(?:automatic\s+|static\s+)?([A-Za-z_]\w*)\b/g)
    ).map((m) => m[1]);
    const hasModule = /\bmodule\s+(?:automatic\s+|static\s+)?[A-Za-z_]\w*\b/.test(content);
    const hasInterface = /\binterface\s+(?:automatic\s+|static\s+)?[A-Za-z_]\w*\b/.test(content);
    const imports = Array.from(content.matchAll(/\bimport\s+([A-Za-z_]\w*)\s*::/g)).map(
      (m) => m[1]
    );
    const parsedMods = parseRtlSource(content, filePath);
    const definedModules = parsedMods
      .filter((m) => m.kind === "module" || m.kind === "interface")
      .map((m) => m.name);
    const instantiated = parsedMods.flatMap((m) => m.instantiatedModules || []);
    return {
      filePath,
      pkgDecl,
      hasModule,
      hasInterface,
      imports,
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

  // Root-level project if files live directly in rootDir, rootDir/rtl, or rootDir/tb
  const rootPrefix = path.resolve(rootDir) + path.sep;
  const subDirs = topEntries
    .filter((d) => d.isDirectory() && !IGNORED_DIRS.has(d.name))
    .map((d) => d.name);

  for (const sub of subDirs) {
    if (sub === "extension" || sub === "rtl" || sub === "tb" || sub === "src" || sub === "inc" || sub === "include") {
      continue;
    }
    const subPath = path.join(rootDir, sub);
    const subPrefix = path.resolve(subPath) + path.sep;
    const subRtl = rtlFiles.filter((f) => path.resolve(f).startsWith(subPrefix));
    const subPy = pythonFiles.filter((f) => path.resolve(f).startsWith(subPrefix));
    const subF = filelistFiles.filter((f) => path.resolve(f).startsWith(subPrefix));
    if (
      subRtl.length > 0 &&
      (subPy.length > 0 ||
        subF.length > 0 ||
        fs.existsSync(path.join(subPath, ".silleypoint.json")) ||
        fs.existsSync(path.join(subPath, ".verif_runner.json")))
    ) {
      presets.push({
        id: sub,
        name: sub,
        rootDir: subPath,
        filelistPath: subF[0],
        rtlCount: subRtl.length,
        testCount: subPy.length,
      });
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

  if (presets.length > 0 && directRtl.length > 0 && directPy.length > 0) {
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
  const pythonFiles: string[] = [];
  const filelistFiles: string[] = [];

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
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (RTL_EXTS.has(ext)) {
          rtlFilesRaw.push(fullPath);
        } else if (HEADER_EXTS.has(ext)) {
          headerFiles.push(fullPath);
        } else if (ext === ".py") {
          pythonFiles.push(fullPath);
        } else if (ext === ".f") {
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
      else if (ext === ".py" && !pythonFiles.includes(fp)) pythonFiles.push(fp);
      else if (ext === ".f" && !filelistFiles.includes(fp)) filelistFiles.push(fp);
    }
  }

  rtlFilesRaw.sort();
  const rtlFiles = orderSystemVerilogFiles(rtlFilesRaw, defines);
  headerFiles.sort();
  pythonFiles.sort();
  filelistFiles.sort();

  const modules: ModuleInfo[] = [];
  for (const file of rtlFiles) {
    modules.push(...parseRtlFile(file, defines));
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

function parseAnsiPortList(portText: string): PortInfo[] {
  const ports: PortInfo[] = [];
  let lastDir: "input" | "output" | "inout" = "input";
  let lastWidthExpr = "";

  for (const rawItem of splitTopLevelCommas(portText)) {
    const item = rawItem.replace(/\s*=[\s\S]*$/, "").trim();
    if (!item) continue;

    // Recognize SystemVerilog interface / modport port (`axi_if.master m_axi`)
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
  "struct", "enum", "union", "logic", "reg", "wire", "bit", "int", "integer",
  "input", "output", "inout", "modport", "import", "export", "assert", "property",
  "sequence", "fork", "join", "join_any", "join_none", "wait", "posedge", "negedge",
  "cover", "assume", "restrict", "clocking", "constraint", "covergroup", "class", "endclass",
]);

function extractInstantiatedModules(body: string, selfName: string): string[] {
  const mods = new Set<string>();
  // Strip behavioral procedural / function / task blocks won't confuse module header matching
  const candRe = /(?:^|[;\n:]|\bbegin\b|\belse\b)\s*([A-Za-z_]\w*)(?:\s*#|\s+[A-Za-z_]\w*)/gm;
  let cm: RegExpExecArray | null;
  while ((cm = candRe.exec(body)) !== null) {
    const modType = cm[1];
    if (SV_KEYWORDS.has(modType) || modType === selfName) continue;

    let cursor = cm.index + cm[0].indexOf(modType) + modType.length;
    while (cursor < body.length && /\s/.test(body[cursor])) cursor++;

    // Optional #( ... ) parameter list with balanced parentheses
    if (body[cursor] === "#") {
      cursor++;
      while (cursor < body.length && /\s/.test(body[cursor])) cursor++;
      if (body[cursor] !== "(") continue;
      const closeP = findMatchingParen(body, cursor);
      if (closeP === -1) continue;
      cursor = closeP + 1;
      while (cursor < body.length && /\s/.test(body[cursor])) cursor++;
    }

    // Instance identifier
    const instMatch = body.slice(cursor).match(/^([A-Za-z_]\w*)/);
    if (!instMatch) continue;
    const instName = instMatch[1];
    if (SV_KEYWORDS.has(instName)) continue;
    cursor += instName.length;
    while (cursor < body.length && /\s/.test(body[cursor])) cursor++;

    // Optional unpacked array range `[N-1:0]`
    while (body[cursor] === "[") {
      const closeB = body.indexOf("]", cursor);
      if (closeB === -1) break;
      cursor = closeB + 1;
      while (cursor < body.length && /\s/.test(body[cursor])) cursor++;
    }

    // Port connection `( ... )` ending with `;`
    if (body[cursor] !== "(") continue;
    const closeConn = findMatchingParen(body, cursor);
    if (closeConn === -1) continue;
    let after = closeConn + 1;
    while (after < body.length && /\s/.test(body[after])) after++;
    if (body[after] === ";") {
      mods.add(modType);
    }
  }
  return Array.from(mods);
}

export function parseRtlSource(cleaned: string, filePath: string): ModuleInfo[] {
  const includes = Array.from(cleaned.matchAll(/`include\s+"([^"]+)"/g)).map((m) => m[1]);
  const hasTimingConstructs =
    /(?:^|\W)(?:#\s*\d+|#\s*\([^)]+\)|wait\s*\(|fork\b|forever\b)/.test(cleaned);

  const results: ModuleInfo[] = [];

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
          /\b[A-Za-z_]\w*\s*\.\s*[A-Za-z_]\w*\s+[A-Za-z_]\w*/.test(portBlock)
        ) {
          ports = parseAnsiPortList(portBlock);
        } else {
          nonAnsiNames = splitTopLevelCommas(portBlock)
            .map((s) => s.match(/([A-Za-z_]\w*)$/)?.[1] || "")
            .filter(Boolean);
        }
      }
    }

    const endKw = declKind === "interface" ? /\bendinterface\b/ : /\bendmodule\b/;
    const restAfter = cleaned.slice(cursor);
    const endMatch = endKw.exec(restAfter);
    const body = endMatch ? restAfter.slice(0, endMatch.index) : restAfter;

    if (ports.length === 0 && nonAnsiNames.length > 0) {
      ports = parseNonAnsiBodyPorts(nonAnsiNames, body);
    }

    const instantiatedModules = extractInstantiatedModules(body, name);

    results.push({
      name,
      kind: declKind,
      filePath,
      line,
      parameters,
      ports,
      instantiatedModules,
      includes,
      hasTimingConstructs,
    });
  }

  return results;
}

export function parseRtlFile(filePath: string, defines: string[] = []): ModuleInfo[] {
  let content: string;
  try {
    content = fs.readFileSync(filePath, "utf-8");
  } catch {
    return [];
  }

  const stripped = stripVerilogCommentsPreserveLines(content);
  const preprocessed = preprocessConditionals(stripped, defines);
  return parseRtlSource(preprocessed, filePath);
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
  const includeDirs: string[] = [];
  const libDirs: string[] = [];
  const libExts: string[] = [];
  const defines: string[] = [];
  const warnings: string[] = [];

  const cleaned = stripVerilogCommentsPreserveLines(content);
  const tokens = tokenizeFilelist(cleaned);

  const resolveEnvPath = (raw: string) =>
    path.resolve(baseDir, raw.replace(/\$\{?([A-Za-z_]\w*)\}?/g, (_, v) => process.env[v] || ""));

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
      }
    }
  }

  return { rtlFiles, includeDirs, libDirs, libExts, defines, warnings };
}
