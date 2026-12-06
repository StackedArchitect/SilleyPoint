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
    child = cp.spawn(exe, rest);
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
        child.kill("SIGTERM");
      }
    },
  };
}

export function getWslHomeDir(distro: string): string {
  if (!isWindowsHost()) {
    return process.env.HOME || "/tmp";
  }
  const res = cp.spawnSync("wsl.exe", ["-d", distro, "-e", "bash", "-c", "printf %s \"$HOME\""], {
    encoding: "utf-8",
    windowsHide: true,
  });
  return (res.stdout || "").trim() || "/tmp";
}

export function expandTilde(p: string, distro: string): string {
  if (p.startsWith("~/")) {
    return path.posix.join(getWslHomeDir(distro), p.slice(2));
  }
  return p;
}

export function resolvePythonExecutable(
  distro: string,
  configuredVenv: string,
  workspaceRoot?: string
): string {
  const trimmed = (configuredVenv || "").trim();
  if (trimmed) {
    const expanded = expandTilde(trimmed, distro);
    if (expanded.endsWith("python") || expanded.endsWith("python3")) {
      return expanded;
    }
    return path.posix.join(expanded, "bin", "python");
  }

  const wsWsl = workspaceRoot ? hostToWslPath(workspaceRoot) : "";
  const probeScript = [
    "cands=()",
    wsWsl ? `cands+=("${wsWsl.replace(/"/g, '\\"')}/.venv/bin/python" "${wsWsl.replace(/"/g, '\\"')}/venv/bin/python")` : "",
    'cands+=("$HOME/verif_venv/bin/python" "$HOME/.venv/bin/python" "$HOME/venv/bin/python")',
    '[ -n "${VIRTUAL_ENV:-}" ] && cands+=("$VIRTUAL_ENV/bin/python")',
    'SYS_PY="$(command -v python3 || true)"',
    '[ -n "$SYS_PY" ] && cands+=("$SYS_PY")',
    'fallback=""',
    'for py in "${cands[@]}"; do',
    '  if [ -n "$py" ] && [ -x "$py" ]; then',
    '    [ -z "$fallback" ] && fallback="$py"',
    '    if "$py" -c "import cocotb" >/dev/null 2>&1; then',
    '      printf "%s" "$py"; exit 0',
    '    fi',
    '  fi',
    'done',
    'printf "%s" "${fallback:-python3}"',
  ]
    .filter(Boolean)
    .join("\n");

  const res = isWindowsHost()
    ? cp.spawnSync("wsl.exe", ["-d", distro, "-e", "bash", "-c", probeScript], {
        encoding: "utf-8",
        windowsHide: true,
        timeout: 4000,
      })
    : cp.spawnSync("bash", ["-c", probeScript], {
        encoding: "utf-8",
        timeout: 4000,
      });

  const resolved = (res.stdout || "").trim();
  return resolved || "python3";
}
