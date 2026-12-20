import * as cp from "child_process";
import * as path from "path";

export function isWindowsHost(): boolean {
  return process.platform === "win32";
}

export function hostToWslPath(hostPath: string): string {
  if (!isWindowsHost()) {
    return hostPath;
  }

  // Handle \\wsl$\Ubuntu\... or \\wsl.localhost\Ubuntu\...
  const wslUnc = hostPath.match(/^\\\\wsl(?:\$|\.localhost)\\[^\\]+(.*)$/i);
  if (wslUnc) {
    const rest = wslUnc[1].replace(/\\/g, "/");
    return rest || "/";
  }

  // Standard drive letter: C:\Users\... -> /mnt/c/Users/...
  const driveMatch = hostPath.match(/^([A-Za-z]):[\\/](.*)$/);
  if (driveMatch) {
    const drive = driveMatch[1].toLowerCase();
    const rest = driveMatch[2].replace(/\\/g, "/");
    return `/mnt/${drive}/${rest}`;
  }

  return hostPath.replace(/\\/g, "/");
}

export function wslToHostPath(wslPath: string, distro: string): string {
  if (!isWindowsHost()) {
    return wslPath;
  }

  const mntMatch = wslPath.match(/^\/mnt\/([a-z])\/(.*)$/);
  if (mntMatch) {
    const drive = mntMatch[1].toUpperCase();
    const rest = mntMatch[2].replace(/\//g, "\\");
    return `${drive}:\\${rest}`;
  }

  if (wslPath.startsWith("/")) {
    return `\\\\wsl.localhost\\${distro}${wslPath.replace(/\//g, "\\")}`;
  }

  return wslPath;
}

export interface ProcessController {
  stop: () => void;
  pause: () => void;
  resume: () => void;
}

export function spawnWslOrLocal(
  distro: string,
  commandArgs: string[],
  onLine: (line: string) => void,
  onExit: (code: number) => void,
  onError: (err: Error) => void
): ProcessController {
  let child: cp.ChildProcess;
  let stopped = false;

  if (isWindowsHost()) {
    child = cp.spawn("wsl.exe", ["-d", distro, "-e", ...commandArgs], {
      windowsHide: true,
    });
  } else {
    const [exe, ...rest] = commandArgs;
    child = cp.spawn(exe, rest, { detached: true });
  }

  let stdoutBuf = "";
  let stderrBuf = "";

  const flushLines = (chunk: string, isStderr: boolean) => {
    const buf = (isStderr ? stderrBuf : stdoutBuf) + chunk;
    const parts = buf.split(/\r?\n/);
    const rem = parts.pop() ?? "";
    if (isStderr) {
      stderrBuf = rem;
    } else {
      stdoutBuf = rem;
    }
    for (const line of parts) {
      onLine(line);
    }
  };

  child.stdout?.on("data", (d: Buffer) => flushLines(d.toString("utf-8"), false));
  child.stderr?.on("data", (d: Buffer) => flushLines(d.toString("utf-8"), true));

  child.on("error", (err) => {
    onError(err);
  });

  child.on("close", (code) => {
    if (stdoutBuf.length > 0) onLine(stdoutBuf);
    if (stderrBuf.length > 0) onLine(stderrBuf);
    onExit(stopped ? 130 : (code ?? 1));
  });

  return {
    stop: () => {
      stopped = true;
      if (!child.pid) return;
      if (isWindowsHost()) {
        // Kill the wsl.exe wrapper tree cleanly using argument array (no shell interpolation)
        cp.spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
      } else {
        try {
          process.kill(-child.pid, "SIGCONT");
        } catch {
          // ignore if not paused
        }
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
      }
    },
    pause: () => {
      if (!child.pid || isWindowsHost()) return;
      try {
        process.kill(-child.pid, "SIGSTOP");
      } catch {
        child.kill("SIGSTOP");
      }
    },
    resume: () => {
      if (!child.pid || isWindowsHost()) return;
      try {
        process.kill(-child.pid, "SIGCONT");
      } catch {
        child.kill("SIGCONT");
      }
    },
  };
}

const wslHomeCache = new Map<string, string>();
const pythonExeCache = new Map<string, string>();

export function execCaptureAsync(
  cmd: string,
  args: string[],
  timeoutMs = 20000
): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let finished = false;
    const child = cp.spawn(cmd, args, { windowsHide: true });
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      try {
        if (isWindowsHost() && child.pid) {
          cp.spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
        } else {
          child.kill("SIGTERM");
        }
      } catch {
        // ignore kill error
      }
      resolve({ code: 124, stdout });
    }, timeoutMs);

    child.stdout?.on("data", (d: Buffer) => {
      stdout += d.toString("utf-8");
    });
    child.on("error", () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ code: 1, stdout });
    });
    child.on("close", (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout });
    });
  });
}

export async function getWslHomeDirAsync(distro: string): Promise<string> {
  if (!isWindowsHost()) {
    return process.env.HOME || "/tmp";
  }
  const cached = wslHomeCache.get(distro);
  if (cached) return cached;
  const res = await execCaptureAsync("wsl.exe", [
    "-d",
    distro,
    "-e",
    "bash",
    "-c",
    'printf %s "$HOME"',
  ]);
  const home = res.stdout.trim() || "/tmp";
  if (res.code === 0 && res.stdout.trim()) {
    wslHomeCache.set(distro, home);
  }
  return home;
}

export async function expandTildeAsync(p: string, distro: string): Promise<string> {
  if (p.startsWith("~/")) {
    return path.posix.join(await getWslHomeDirAsync(distro), p.slice(2));
  }
  return p;
}

export async function resolveWslPythonAndHomeAsync(
  distro: string,
  configuredVenv: string,
  workspaceRoot?: string
): Promise<{ pythonExe: string; homeDir: string }> {
  const trimmed = (configuredVenv || "").trim();
  const wsWsl = workspaceRoot ? hostToWslPath(workspaceRoot) : "";
  const cacheKey = `${distro}|${trimmed}|${wsWsl}`;

  const cachedHome = wslHomeCache.get(distro);
  const cachedPy = pythonExeCache.get(cacheKey);
  if (cachedHome && cachedPy) {
    return { pythonExe: cachedPy, homeDir: cachedHome };
  }

  if (trimmed) {
    const homeDir = await getWslHomeDirAsync(distro);
    const expanded = trimmed.startsWith("~/")
      ? path.posix.join(homeDir, trimmed.slice(2))
      : trimmed;
    const pythonExe =
      expanded.endsWith("python") || expanded.endsWith("python3")
        ? expanded
        : path.posix.join(expanded, "bin", "python");
    pythonExeCache.set(cacheKey, pythonExe);
    return { pythonExe, homeDir };
  }

  const probeScript = [
    'printf "HOME=%s\\n" "$HOME"',
    "cands=()",
    wsWsl
      ? `cands+=("${wsWsl.replace(/"/g, '\\"')}/.venv/bin/python" "${wsWsl.replace(/"/g, '\\"')}/venv/bin/python")`
      : "",
    'cands+=("$HOME/verif_venv/bin/python" "$HOME/.venv/bin/python" "$HOME/venv/bin/python")',
    '[ -n "${VIRTUAL_ENV:-}" ] && cands+=("$VIRTUAL_ENV/bin/python")',
    'SYS_PY="$(command -v python3 || true)"',
    '[ -n "$SYS_PY" ] && cands+=("$SYS_PY")',
    'fallback=""',
    'found=""',
    'for py in "${cands[@]}"; do',
    '  if [ -n "$py" ] && [ -x "$py" ]; then',
    '    [ -z "$fallback" ] && fallback="$py"',
    '    vroot="$(dirname "$(dirname "$py")")"',
    '    if ls "$vroot"/lib/python*/site-packages/cocotb/__init__.py >/dev/null 2>&1 || [ -x "$vroot/bin/cocotb-config" ]; then',
    '      found="$py"; break',
    '    fi',
    '    if "$py" -c "import cocotb" >/dev/null 2>&1; then',
    '      found="$py"; break',
    '    fi',
    '  fi',
    'done',
    'printf "PY=%s\\n" "${found:-${fallback:-python3}}"',
  ]
    .filter(Boolean)
    .join("\n");

  const res = isWindowsHost()
    ? await execCaptureAsync("wsl.exe", ["-d", distro, "-e", "bash", "-c", probeScript], 25000)
    : await execCaptureAsync("bash", ["-c", probeScript], 8000);

  let homeDir = isWindowsHost() ? "/tmp" : process.env.HOME || "/tmp";
  let pythonExe = "";
  for (const line of res.stdout.split(/\r?\n/)) {
    if (line.startsWith("HOME=")) {
      const h = line.slice("HOME=".length).trim();
      if (h) {
        homeDir = h;
        if (isWindowsHost()) wslHomeCache.set(distro, h);
      }
    } else if (line.startsWith("PY=")) {
      pythonExe = line.slice("PY=".length).trim();
    }
  }
  const finalPy = pythonExe || "python3";
  if (pythonExe && pythonExe !== "python3") {
    pythonExeCache.set(cacheKey, finalPy);
  }
  return { pythonExe: finalPy, homeDir };
}

export function clearWslEnvCache(): void {
  wslHomeCache.clear();
  pythonExeCache.clear();
}
