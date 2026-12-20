#!/usr/bin/env python3
"""Execution helper invoked inside WSL2/Linux for Doctor, Fast Elaborate & Lint, Simulation, and Rust analysis."""

import concurrent.futures
import hashlib
import json
import os
import pathlib
import platform
import re
import shlex
import shutil
import signal
import subprocess
import sys
import threading
import time
import xml.etree.ElementTree as ET


def emit_stage(stage: str, detail: str = "") -> None:
    print(f"[VR_STAGE:{stage}] {detail}", flush=True)


_COMMENT_RE = re.compile(r"//[^\n]*|/\*[\s\S]*?\*/")


def _sv_files_have_dumpfile(rtl_files: list[str]) -> bool:
    for fp in rtl_files:
        try:
            raw = pathlib.Path(fp).read_text(encoding="utf-8", errors="ignore")
            stripped = _COMMENT_RE.sub("", raw)
            if re.search(r"\$dumpfile\s*\(", stripped):
                return True
        except OSError:
            pass
    return False


def compute_build_signature(cfg: dict) -> str:
    h = hashlib.sha256()
    sim_runner = str(cfg.get("sim_runner", "python") or "python")
    rtl_files: list[str] = cfg.get("rtl_files", [])
    has_user_dump = _sv_files_have_dumpfile(rtl_files) if sim_runner == "sv_binary" else False
    sig_payload = {
        "sim_runner": sim_runner,
        "rtl_files": rtl_files,
        "include_dirs": cfg.get("include_dirs", []),
        "lib_dirs": cfg.get("lib_dirs", []),
        "lib_exts": cfg.get("lib_exts", []),
        "defines": cfg.get("defines", []),
        "parameters": cfg.get("parameters", []),
        "top_module": cfg.get("compile_top_module") or cfg.get("top_module", ""),
        "trace_format": cfg.get("trace_format", "fst"),
        "trace_structs": bool(cfg.get("trace_structs", True)),
        "trace_depth": int(cfg.get("trace_depth", 0) or 0),
        "trace_max_array": int(cfg.get("trace_max_array", 0) or 0),
        "enable_coverage": bool(cfg.get("enable_coverage", False)),
        "enable_assertions": bool(cfg.get("enable_assertions", True)),
        "verilator_threads": int(cfg.get("verilator_threads", 0) or 0),
        "has_user_dumpfile": has_user_dump,
        "timing": bool(cfg.get("timing", False)),
        "no_fatal": bool(cfg.get("no_fatal", False)),
        "timescale": cfg.get("timescale", "1ns/1ps"),
        "extra_verilator_args": cfg.get("extra_verilator_args", []),
        "verilator_bin": cfg.get("verilator_bin", "verilator"),
        "sv_main_v": 2,
    }
    h.update(json.dumps(sig_payload, sort_keys=True).encode("utf-8"))

    for fpath in rtl_files:
        p = pathlib.Path(fpath)
        if p.exists():
            st = p.stat()
            h.update(f"{fpath}:{st.st_mtime_ns}:{st.st_size}".encode("utf-8"))

    seen_inc: set[pathlib.Path] = set()
    for inc in list(cfg.get("include_dirs", [])) + list(cfg.get("lib_dirs", [])):
        ip = pathlib.Path(inc)
        if ip.is_dir():
            for ext in ("*.svh", "*.vh", "*.v", "*.sv"):
                for hp in sorted(ip.rglob(ext)):
                    if hp in seen_inc:
                        continue
                    seen_inc.add(hp)
                    try:
                        st = hp.stat()
                        h.update(f"{hp}:{st.st_mtime_ns}:{st.st_size}".encode("utf-8"))
                    except OSError:
                        pass

    return h.hexdigest()


_ACTIVE_PGID_FILE: str | None = None


def _write_pgid_file(pgid_val: int) -> None:
    if not _ACTIVE_PGID_FILE:
        return
    try:
        pathlib.Path(_ACTIVE_PGID_FILE).write_text(str(pgid_val), encoding="utf-8")
    except OSError:
        pass


def run_streaming(
    cmd: list[str],
    cwd: pathlib.Path,
    env: dict[str, str],
    timeout_sec: int = 0,
    capture_lines: list[str] | None = None,
    write_pgid: bool = True,
) -> tuple[int, bool]:
    print(f"[CMD] {' '.join(shlex.quote(str(c)) for c in cmd)}", flush=True)
    proc = subprocess.Popen(
        cmd,
        cwd=str(cwd),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
        start_new_session=True,
    )
    if write_pgid:
        _write_pgid_file(proc.pid)
    timed_out = False

    def _on_timeout() -> None:
        nonlocal timed_out
        timed_out = True
        try:
            os.killpg(proc.pid, signal.SIGCONT)
            os.killpg(proc.pid, signal.SIGTERM)
        except OSError:
            pass

    timer: threading.Timer | None = None
    if timeout_sec > 0:
        timer = threading.Timer(timeout_sec, _on_timeout)
        timer.daemon = True
        timer.start()

    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            print(line, end="", flush=True)
            if capture_lines is not None:
                capture_lines.append(line.rstrip("\r\n"))
                if len(capture_lines) > 4000:
                    capture_lines.pop(0)
        rc = proc.wait()
    finally:
        if timer is not None:
            timer.cancel()
        if write_pgid:
            _write_pgid_file(os.getpgrp())

    if timed_out:
        print(f"[ERROR] Process timed out after {timeout_sec}s.", flush=True)
        return 124, True
    return rc, False


def check_results_xml(results_file: pathlib.Path) -> tuple[bool, int, int, int, int]:
    if not results_file.exists():
        return False, 0, 0, 1, 0
    try:
        tree = ET.parse(results_file)
        root = tree.getroot()
        total = 0
        failures = 0
        errors = 0
        skipped = 0
        for tc in root.iter("testcase"):
            total += 1
            if tc.find("failure") is not None:
                failures += 1
            elif tc.find("error") is not None:
                errors += 1
            elif tc.find("skipped") is not None:
                skipped += 1
        passed = failures == 0 and errors == 0 and total > 0
        return passed, total, failures, errors, skipped
    except Exception as exc:
        print(f"[ERROR] Failed to parse {results_file}: {exc}", flush=True)
        return False, 0, 0, 1, 0


def _stage_data_files(cfg: dict, out_dir: pathlib.Path) -> None:
    """Stage .hex/.mem/.bin data files into out_dir so relative $readmemh/$readmemb calls succeed."""
    proj_raw = str(cfg.get("project_root") or "").strip()
    proj_root = pathlib.Path(proj_raw) if proj_raw else None
    candidates: list[pathlib.Path] = []
    seen: set[str] = set()

    for raw in cfg.get("data_files", []):
        p = pathlib.Path(str(raw))
        if p.is_file() and str(p) not in seen:
            seen.add(str(p))
            candidates.append(p)

    # Also auto-discover standard mem/*.{hex,mem,bin,dat} beside project_root if not explicitly listed
    if proj_root and proj_root.is_dir():
        mem_dir = proj_root / "mem"
        if mem_dir.is_dir():
            for ext in ("*.hex", "*.mem", "*.bin", "*.dat"):
                for p in sorted(mem_dir.glob(ext)):
                    if p.is_file() and str(p) not in seen:
                        seen.add(str(p))
                        candidates.append(p)

    for src in candidates:
        targets = [out_dir / src.name]
        if proj_root:
            try:
                rel = src.resolve().relative_to(proj_root.resolve())
                if str(rel) and rel != pathlib.Path(src.name):
                    targets.append(out_dir / rel)
            except Exception:
                pass
        if src.parent.name.lower() == "mem":
            mem_target = out_dir / "mem" / src.name
            if mem_target not in targets:
                targets.append(mem_target)
        for dst in targets:
            try:
                if dst.resolve() == src.resolve():
                    continue
            except OSError:
                pass
            dst.parent.mkdir(parents=True, exist_ok=True)
            try:
                if not dst.exists() or dst.stat().st_mtime_ns < src.stat().st_mtime_ns or dst.stat().st_size != src.stat().st_size:
                    shutil.copy2(src, dst)
            except OSError:
                pass


def build_common_verilator_flags(cfg: dict) -> list[str]:
    flags: list[str] = []
    timescale = cfg.get("timescale", "1ns/1ps") or "1ns/1ps"
    flags.extend(["--timescale", timescale])

    if cfg.get("timing"):
        flags.append("--timing")
    if cfg.get("no_fatal"):
        flags.append("-Wno-fatal")

    for inc in cfg.get("include_dirs", []):
        if str(inc).strip():
            flags.append(f"+incdir+{inc}")

    for lib_dir in cfg.get("lib_dirs", []):
        if str(lib_dir).strip():
            flags.extend(["-y", str(lib_dir)])

    lib_exts = [str(e).strip() for e in cfg.get("lib_exts", []) if str(e).strip()]
    if lib_exts:
        flags.append("+libext+" + "+".join(lib_exts))

    for d in cfg.get("defines", []):
        d_clean = str(d).strip()
        if d_clean:
            flags.append(f"-D{d_clean}")

    for p in cfg.get("parameters", []):
        p_clean = str(p).strip()
        if p_clean:
            flags.append(f"-G{p_clean}")

    for arg in cfg.get("extra_verilator_args", []):
        arg_clean = str(arg).strip()
        if arg_clean:
            flags.append(arg_clean)

    if cfg.get("enable_assertions", True) and "--assert" not in flags:
        flags.append("--assert")
    if cfg.get("bbox_unsup", False):
        if "--bbox-sys" not in flags:
            flags.append("--bbox-sys")
        if "--bbox-unsup" not in flags:
            flags.append("--bbox-unsup")

    return flags


def _is_runnable_binary(candidate: str) -> bool:
    if not candidate or not pathlib.Path(candidate).exists():
        return False
    try:
        res = subprocess.run([candidate, "--help"], capture_output=True, text=True, timeout=3)
        return res.returncode == 0
    except OSError:
        return False


def _platform_analyzer_suffix() -> str:
    sys_name = platform.system().lower()
    os_tag = "darwin" if sys_name == "darwin" else "win32" if sys_name == "windows" else "linux"
    mach = platform.machine().lower()
    arch_tag = "arm64" if mach in ("arm64", "aarch64") else "x64"
    return f"verif-analyzer-{os_tag}-{arch_tag}"


def resolve_analyzer_bin(cfg: dict) -> str:
    candidates: list[str] = []
    explicit = str(cfg.get("analyzer_bin", "") or "").strip()
    if explicit:
        exp_path = pathlib.Path(explicit)
        candidates.append(str(exp_path.parent / _platform_analyzer_suffix()))
        candidates.append(explicit)
    rust_dir = str(cfg.get("rust_manifest_dir", "") or "").strip()
    if rust_dir:
        candidates.append(str(pathlib.Path(rust_dir) / "target" / "release" / "verif-analyzer"))
    candidates.extend(
        [
            shutil.which("verif-analyzer") or "",
            str(pathlib.Path.home() / ".local" / "bin" / "verif-analyzer"),
            str(pathlib.Path.home() / ".cargo" / "bin" / "verif-analyzer"),
        ]
    )
    return next((c for c in candidates if _is_runnable_binary(c)), "")


def _expected_analyzer_version(cfg: dict) -> str:
    rust_dir = str(cfg.get("rust_manifest_dir", "") or "").strip()
    if not rust_dir:
        return ""
    cargo_toml = pathlib.Path(rust_dir) / "Cargo.toml"
    if not cargo_toml.is_file():
        return ""
    try:
        text = cargo_toml.read_text(encoding="utf-8", errors="replace")
        m = re.search(r'^version\s*=\s*"([^"]+)"', text, re.MULTILINE)
        return m.group(1) if m else ""
    except OSError:
        return ""


def run_doctor(cfg: dict) -> int:
    verilator_bin = cfg.get("verilator_bin", "verilator") or "verilator"
    report: dict = {
        "verilator_ok": False,
        "verilator_version": "",
        "verilator_binary_ok": False,
        "coverage_ok": bool(shutil.which("verilator_coverage")),
        "python_ok": True,
        "python_version": sys.version.split()[0],
        "cocotb_ok": False,
        "cocotb_version": "",
        "pyuvm_ok": False,
        "pyuvm_version": "",
        "libpython_ok": False,
        "libpython_path": "",
        "ccache_ok": bool(shutil.which("ccache")),
        "analyzer_ok": False,
        "analyzer_path": "",
        "cargo_ok": bool(shutil.which("cargo")),
        "issues": [],
    }

    ver_exe = shutil.which(verilator_bin) or (verilator_bin if pathlib.Path(verilator_bin).exists() else "")
    if ver_exe:
        try:
            res = subprocess.run([ver_exe, "--version"], capture_output=True, text=True, timeout=5)
            report["verilator_ok"] = res.returncode == 0
            report["verilator_version"] = (res.stdout or res.stderr).strip().splitlines()[0] if (res.stdout or res.stderr) else ""
            if report["verilator_ok"]:
                hres = subprocess.run([ver_exe, "--help"], capture_output=True, text=True, timeout=5)
                report["verilator_binary_ok"] = "--binary" in ((hres.stdout or "") + (hres.stderr or ""))
        except Exception as exc:
            report["issues"].append(f"Verilator check error: {exc}")
    else:
        report["issues"].append(f"Verilator executable not found: {verilator_bin}")

    try:
        import cocotb
        report["cocotb_ok"] = True
        report["cocotb_version"] = getattr(cocotb, "__version__", "installed")
        ver_t = _verilator_version_tuple(ver_exe) if ver_exe else (0, 0)
        if ver_t != (0, 0) and ver_t < (5, 36):
            report["issues"].append(
                f"Verilator {ver_t[0]}.{ver_t[1]:03d} detected: Pure-SV (--binary) and Elaborate work cleanly, while cocotb 2.x requires Verilator >= 5.036."
            )
    except Exception as exc:
        report["issues"].append(f"cocotb import failed: {exc}")

    try:
        import pyuvm
        report["pyuvm_ok"] = True
        report["pyuvm_version"] = getattr(pyuvm, "__version__", "installed")
    except Exception as exc:
        report["issues"].append(f"pyuvm import failed: {exc}")

    try:
        import find_libpython
        lp = find_libpython.find_libpython()
        report["libpython_ok"] = bool(lp)
        report["libpython_path"] = lp or ""
        if not lp:
            report["issues"].append("Unable to locate libpython via find_libpython.")
    except Exception as exc:
        report["issues"].append(f"find_libpython failed: {exc}")

    analyzer_bin = resolve_analyzer_bin(cfg)
    if analyzer_bin:
        report["analyzer_path"] = analyzer_bin
        try:
            ares = subprocess.run([analyzer_bin, "--help"], capture_output=True, text=True, timeout=5)
            report["analyzer_ok"] = ares.returncode == 0
            expected_ver = _expected_analyzer_version(cfg)
            if report["analyzer_ok"] and expected_ver:
                vres = subprocess.run([analyzer_bin, "--version"], capture_output=True, text=True, timeout=5)
                ver_out = (vres.stdout or "") + (vres.stderr or "")
                if vres.returncode != 0 or expected_ver not in ver_out:
                    report["analyzer_ok"] = False
                    report["issues"].append(
                        f"verif-analyzer version mismatch (expected {expected_ver}); click Install / Repair to rebuild."
                    )
        except Exception as exc:
            report["issues"].append(f"verif-analyzer failed: {exc}")
    else:
        report["issues"].append("Rust verif-analyzer binary not found.")

    print(f"[DOCTOR_JSON]{json.dumps(report)}", flush=True)
    return 0


def run_verif_analyzer(
    cfg: dict,
    out_dir: pathlib.Path,
    tree_json: pathlib.Path,
    meta_json: pathlib.Path,
    wave_file: pathlib.Path | None,
    base_env: dict[str, str],
    cov_file: pathlib.Path | None = None,
    lint_json: pathlib.Path | None = None,
) -> None:
    analyzer_bin = resolve_analyzer_bin(cfg)
    if not analyzer_bin:
        print("[WARNING] verif-analyzer binary not found; schematic/relevance disabled.", flush=True)
        return

    emit_stage("analyzing", "Running native Rust AST & waveform analyzer")
    scopes_dir = out_dir / "scopes"
    if scopes_dir.exists():
        shutil.rmtree(scopes_dir, ignore_errors=True)
    analysis_file = out_dir / "analysis.json"
    prev_analysis = out_dir / ".prev_analysis.json"
    if analysis_file.exists():
        try:
            shutil.copy2(analysis_file, prev_analysis)
        except OSError:
            pass

    top_for_analysis = (cfg.get("compile_top_module") or cfg.get("top_module") or "").strip()
    cmd = [
        analyzer_bin,
        "--top",
        top_for_analysis,
        "--max-signals",
        str(int(cfg.get("max_signals", 40) or 40)),
        "--out",
        str(analysis_file),
    ]
    if tree_json.exists() and meta_json.exists():
        cmd.extend(["--tree", str(tree_json), "--meta", str(meta_json)])
    if wave_file and wave_file.exists() and wave_file.stat().st_size > 16:
        cmd.extend(["--wave", str(wave_file)])
        if cfg.get("wave_host_path"):
            cmd.extend(["--wave-host", str(cfg["wave_host_path"])])
        if cfg.get("vaporview_session_path"):
            cmd.extend(["--vaporview-session", str(cfg["vaporview_session_path"])])
    if cov_file and cov_file.exists() and cov_file.stat().st_size > 0:
        cmd.extend(["--cov", str(cov_file)])
    if lint_json and lint_json.exists() and lint_json.stat().st_size > 0:
        cmd.extend(["--lint", str(lint_json)])
    baseline_raw = str(cfg.get("baseline_analysis_path", "") or "").strip()
    baseline_path = pathlib.Path(baseline_raw) if baseline_raw else None
    compare_prev = baseline_path if (baseline_path and baseline_path.exists()) else prev_analysis
    if compare_prev and compare_prev.exists():
        cmd.extend(["--prev", str(compare_prev)])

    a_rc, _ = run_streaming(cmd, out_dir, base_env)
    if a_rc == 0 and analysis_file.exists():
        print(f"[ANALYSIS] {analysis_file}", flush=True)
    else:
        print(f"[WARNING] verif-analyzer exited with {a_rc}.", flush=True)


def resolve_run_dirs(cfg: dict) -> tuple[pathlib.Path, pathlib.Path]:
    out_raw = cfg.get("out_dir") or cfg.get("sim_out_dir") or "."
    out_dir = pathlib.Path(str(out_raw))
    build_raw = cfg.get("sim_build_dir") or cfg.get("work_dir") or str(out_dir / "sim_build")
    sim_build = pathlib.Path(str(build_raw))
    return sim_build, out_dir


_VERILATOR_HELP_CACHE: dict[str, str] = {}
_VERILATOR_VER_CACHE: dict[str, tuple[int, int]] = {}


def _get_verilator_help(verilator_bin: str) -> str:
    if verilator_bin not in _VERILATOR_HELP_CACHE:
        try:
            res = subprocess.run([verilator_bin, "--help"], capture_output=True, text=True, timeout=5)
            _VERILATOR_HELP_CACHE[verilator_bin] = (res.stdout or "") + "\n" + (res.stderr or "")
        except Exception:
            _VERILATOR_HELP_CACHE[verilator_bin] = ""
    return _VERILATOR_HELP_CACHE[verilator_bin]


def _verilator_version_tuple(verilator_bin: str) -> tuple[int, int]:
    if verilator_bin not in _VERILATOR_VER_CACHE:
        parsed = (0, 0)
        try:
            res = subprocess.run([verilator_bin, "--version"], capture_output=True, text=True, timeout=5)
            txt = (res.stdout or "") + "\n" + (res.stderr or "")
            m = re.search(r"Verilator\s+(\d+)\.(\d+)", txt)
            if m:
                parsed = (int(m.group(1)), int(m.group(2)))
        except Exception:
            parsed = (0, 0)
        _VERILATOR_VER_CACHE[verilator_bin] = parsed
    return _VERILATOR_VER_CACHE[verilator_bin]


def _supports_verilator_flag(verilator_bin: str, flag: str) -> bool:
    return flag in _get_verilator_help(verilator_bin)


def _xml_loc_to_json(loc: str) -> str:
    # Verilator XML uses "fileId,line,col,endLine,endCol" -> AST JSON uses "fileId,line:col"
    parts = (loc or "").split(",")
    if len(parts) >= 3:
        return f"{parts[0]},{parts[1]}:{parts[2]}"
    return loc or ""


def _convert_verilator_xml_to_json(
    xml_path: pathlib.Path,
    tree_json: pathlib.Path,
    meta_json: pathlib.Path,
) -> bool:
    try:
        root = ET.parse(xml_path).getroot()
    except Exception as exc:
        print(f"[WARNING] Failed to parse Verilator XML {xml_path}: {exc}", flush=True)
        return False

    files_map: dict[str, dict[str, str]] = {}
    file_lines_cache: dict[str, list[str]] = {}
    for fnode in root.findall("./files/file"):
        fid = fnode.attrib.get("id", "")
        fname = fnode.attrib.get("filename", "")
        if fid:
            files_map[fid] = {"filename": fname, "realpath": fname}

    def _source_line(raw_loc: str) -> str:
        parts = (raw_loc or "").split(",")
        if len(parts) < 2:
            return ""
        fid = parts[0]
        try:
            ln = int(parts[1])
        except ValueError:
            return ""
        if fid not in file_lines_cache:
            fp = files_map.get(fid, {}).get("filename", "")
            try:
                file_lines_cache[fid] = pathlib.Path(fp).read_text(encoding="utf-8", errors="ignore").splitlines() if fp and not fp.startswith("<") else []
            except OSError:
                file_lines_cache[fid] = []
        lines = file_lines_cache[fid]
        return lines[ln - 1] if 1 <= ln <= len(lines) else ""

    types_list: list[dict] = []
    enum_by_name: dict[str, str] = {}
    struct_by_name: dict[str, str] = {}
    tt = root.find("./netlist/typetable")
    if tt is not None:
        for tnode in list(tt):
            tid = tnode.attrib.get("id", "")
            tag = tnode.tag.lower()
            tname = tnode.attrib.get("name", "")
            if tid and tname:
                d_addr = f"d_{tid}"
                if tag == "enumdtype":
                    enum_by_name[tname] = d_addr
                    enum_by_name.setdefault(tname.split(".")[-1], d_addr)
                elif tag == "structdtype":
                    struct_by_name[tname] = d_addr
                    struct_by_name.setdefault(tname.split(".")[-1], d_addr)
        for tnode in list(tt):
            tid = tnode.attrib.get("id", "")
            tag = tnode.tag.lower()
            d_addr = f"d_{tid}" if tid else ""
            sub_id = tnode.attrib.get("sub_dtype_id", "")
            ref_addr = f"d_{sub_id}" if sub_id else None
            if tag == "basicdtype":
                left = tnode.attrib.get("left")
                right = tnode.attrib.get("right")
                rng = f"[{left}:{right}]" if left is not None and right is not None else None
                entry: dict = {
                    "type": "BASICDTYPE",
                    "addr": d_addr,
                    "name": tnode.attrib.get("name", "logic"),
                }
                if rng:
                    entry["range"] = rng
                types_list.append(entry)
            elif tag == "enumdtype":
                items = []
                for ei in tnode.findall("enumitem"):
                    cn = ei.find("const")
                    c_val = cn.attrib.get("name", "0") if cn is not None else "0"
                    items.append(
                        {
                            "type": "ENUMITEM",
                            "name": ei.attrib.get("name", ""),
                            "valuep": [{"type": "CONST", "name": c_val}],
                        }
                    )
                entry = {
                    "type": "ENUMDTYPE",
                    "addr": d_addr,
                    "name": tnode.attrib.get("name", ""),
                    "itemsp": items,
                }
                if ref_addr:
                    entry["refDTypep"] = ref_addr
                types_list.append(entry)
            elif tag == "structdtype":
                memsp = []
                for mem in tnode.findall("memberdtype"):
                    m_sub = mem.attrib.get("sub_dtype_id", "")
                    memsp.append(
                        {
                            "type": "MEMBERDTYPE",
                            "name": mem.attrib.get("name", ""),
                            "subDTypep": f"d_{m_sub}" if m_sub else "",
                            "refDTypep": f"d_{m_sub}" if m_sub else "",
                        }
                    )
                types_list.append(
                    {
                        "type": "STRUCTDTYPE",
                        "addr": d_addr,
                        "name": tnode.attrib.get("name", ""),
                        "membersp": memsp,
                    }
                )
            elif tag in ("packarraydtype", "unpackarraydtype"):
                rng_str = None
                rng_el = tnode.find("range")
                if rng_el is not None:
                    consts = rng_el.findall("const")
                    if len(consts) >= 2:
                        rng_str = f"[{consts[0].attrib.get('name', '')}:{consts[1].attrib.get('name', '')}]"
                entry = {
                    "type": tag.upper(),
                    "addr": d_addr,
                }
                if ref_addr:
                    entry["subDTypep"] = ref_addr
                    entry["refDTypep"] = ref_addr
                if rng_str:
                    entry["range"] = rng_str
                types_list.append(entry)
            elif tag == "refdtype":
                rname = tnode.attrib.get("name", "")
                resolved_ref = (
                    enum_by_name.get(rname)
                    or enum_by_name.get(rname.split(".")[-1])
                    or struct_by_name.get(rname)
                    or struct_by_name.get(rname.split(".")[-1])
                    or ref_addr
                )
                entry = {
                    "type": "REFDTYPE",
                    "addr": d_addr,
                    "name": rname,
                }
                if resolved_ref:
                    entry["refDTypep"] = resolved_ref
                    entry["subDTypep"] = resolved_ref
                types_list.append(entry)

    mod_addr_by_name: dict[str, str] = {}
    xml_mods = root.findall("./netlist/module") + root.findall("./netlist/iface")
    for idx, mnode in enumerate(xml_mods):
        mname = mnode.attrib.get("name", "")
        if mname:
            mod_addr_by_name[mname] = f"m_{idx}_{mname}"

    def convert_expr(el: ET.Element, var_addrs: dict[str, str], access: str = "RD") -> dict:
        tag = el.tag.lower()
        node_type = tag.upper()
        loc = _xml_loc_to_json(el.attrib.get("loc", ""))
        children = list(el)
        if tag == "varref":
            vname = el.attrib.get("name", "")
            out: dict = {"type": "VARREF", "name": vname, "loc": loc, "access": access}
            if vname in var_addrs:
                out["varp"] = var_addrs[vname]
            return out
        if tag == "const":
            return {"type": "CONST", "name": el.attrib.get("name", ""), "loc": loc}
        if tag == "memberref":
            return {"type": "MEMBERSEL", "name": el.attrib.get("name", ""), "loc": loc, "fromp": [convert_expr(c, var_addrs, access) for c in children]}
        if tag in ("sel", "arraysel", "structsel"):
            out = {"type": node_type, "loc": loc}
            if "name" in el.attrib:
                out["name"] = el.attrib["name"]
            if children:
                out["fromp"] = [convert_expr(children[0], var_addrs, access)]
            if len(children) >= 2:
                out["lsbp"] = [convert_expr(children[1], var_addrs, "RD")]
                out["bitp"] = [convert_expr(children[1], var_addrs, "RD")]
            if len(children) >= 3:
                out["widthp"] = [convert_expr(children[2], var_addrs, "RD")]
            return out
        out = {"type": node_type, "loc": loc}
        if "name" in el.attrib:
            out["name"] = el.attrib["name"]
        if children:
            out["lhsp"] = [convert_expr(children[0], var_addrs, "RD")]
        if len(children) >= 2:
            out["rhsp"] = [convert_expr(children[1], var_addrs, "RD")]
        if len(children) >= 3:
            out["thsp"] = [convert_expr(children[2], var_addrs, "RD")]
        return out

    def convert_stmt(el: ET.Element, var_addrs: dict[str, str]) -> dict | list[dict] | None:
        tag = el.tag.lower()
        loc = _xml_loc_to_json(el.attrib.get("loc", ""))
        children = list(el)
        if tag == "var":
            vname = el.attrib.get("name", "")
            vaddr = var_addrs.get(vname, f"v_loc_{vname}")
            var_addrs.setdefault(vname, vaddr)
            dir_raw = el.attrib.get("dir", "").lower()
            dir_map = {"input": "INPUT", "in": "INPUT", "output": "OUTPUT", "out": "OUTPUT", "inout": "INOUT"}
            did = el.attrib.get("dtype_id", "")
            dtypep = f"d_{did}" if did else ""
            raw_loc = el.attrib.get("loc", "")
            if enum_by_name and dtypep not in enum_by_name.values():
                sline = _source_line(raw_loc)
                if sline:
                    for ename, edaddr in enum_by_name.items():
                        leaf_ename = ename.split(".")[-1]
                        if leaf_ename and re.search(rf"\b{re.escape(leaf_ename)}\b", sline):
                            dtypep = edaddr
                            break
            return {
                "type": "VAR",
                "addr": vaddr,
                "name": vname,
                "origName": el.attrib.get("origName", vname),
                "loc": loc,
                "dtypep": dtypep,
                "direction": dir_map.get(dir_raw, "NONE"),
                "isPrimaryIO": dir_raw in dir_map,
            }
        if tag == "instance":
            def_name = el.attrib.get("defName", "")
            pins = []
            for pnode in el.findall("port"):
                pdir = pnode.attrib.get("direction", "").lower()
                pacc = "WR" if pdir in ("out", "output") else ("RW" if pdir == "inout" else "RD")
                pexprs = [convert_expr(c, var_addrs, pacc) for c in list(pnode)]
                pins.append(
                    {
                        "type": "PIN",
                        "name": pnode.attrib.get("name", ""),
                        "loc": _xml_loc_to_json(pnode.attrib.get("loc", "")),
                        "exprp": pexprs,
                    }
                )
            return {
                "type": "CELL",
                "name": el.attrib.get("name", ""),
                "origName": el.attrib.get("origName", el.attrib.get("name", "")),
                "modName": def_name,
                "modp": mod_addr_by_name.get(def_name, ""),
                "loc": loc,
                "pinsp": pins,
            }
        if tag in ("begin", "genbegin"):
            bname = el.attrib.get("name", "")
            items = []
            for ch in children:
                conv = convert_stmt(ch, var_addrs)
                if isinstance(conv, list):
                    items.extend(conv)
                elif conv is not None:
                    items.append(conv)
            if not bname:
                return items
            norm_bname = re.sub(r"\[(\d+)\]", r"__BRA__\1__KET__", bname)
            return {
                "type": "GENBLOCK" if ("[" in bname or "__BRA__" in norm_bname) else "BEGIN",
                "name": norm_bname,
                "loc": loc,
                "stmtsp": items,
            }
        if tag in ("contassign", "assign", "assigndly"):
            atype = {"contassign": "ASSIGNW", "assign": "ASSIGN", "assigndly": "ASSIGNDLY"}[tag]
            rhs = [convert_expr(children[0], var_addrs, "RD")] if len(children) >= 1 else []
            lhs = [convert_expr(children[1], var_addrs, "WR")] if len(children) >= 2 else []
            return {"type": atype, "loc": loc, "lhsp": lhs, "rhsp": rhs}
        if tag == "always":
            sentreep = []
            stmts = []
            sline = _source_line(el.attrib.get("loc", ""))
            if "always_comb" in sline:
                kw = "always_comb"
            elif "always_latch" in sline:
                kw = "always_latch"
            elif "always_ff" in sline:
                kw = "always_ff"
            else:
                kw = "always"
            for ch in children:
                if ch.tag.lower() == "sentree":
                    kw = "always_ff"
                    senses = []
                    for si in list(ch):
                        et = si.attrib.get("edgeType", "")
                        senses.append(
                            {
                                "type": "SENITEM",
                                "edgeType": et,
                                "sensp": [convert_expr(x, var_addrs) for x in list(si)],
                            }
                        )
                    sentreep.append({"type": "SENTREE", "sensesp": senses})
                else:
                    conv = convert_stmt(ch, var_addrs)
                    if isinstance(conv, list):
                        stmts.extend(conv)
                    elif conv is not None:
                        stmts.append(conv)
            return {"type": "ALWAYS", "keyword": kw, "loc": loc, "sentreep": sentreep, "stmtsp": stmts}
        if tag == "if":
            cond = [convert_expr(children[0], var_addrs)] if len(children) >= 1 else []
            then_l = []
            if len(children) >= 2:
                c1 = convert_stmt(children[1], var_addrs)
                then_l = c1 if isinstance(c1, list) else ([c1] if c1 else [])
            else_l = []
            if len(children) >= 3:
                c2 = convert_stmt(children[2], var_addrs)
                else_l = c2 if isinstance(c2, list) else ([c2] if c2 else [])
            return {"type": "IF", "loc": loc, "condp": cond, "thensp": then_l, "elsesp": else_l}
        if tag == "case":
            expr = [convert_expr(children[0], var_addrs)] if len(children) >= 1 else []
            items = []
            for ci in children[1:]:
                if ci.tag.lower() != "caseitem":
                    continue
                ci_children = list(ci)
                conds = []
                ci_stmts = []
                for cc in ci_children:
                    ctag = cc.tag.lower()
                    if ctag in ("const", "varref", "expr"):
                        conds.append(convert_expr(cc, var_addrs))
                    else:
                        conv = convert_stmt(cc, var_addrs)
                        if isinstance(conv, list):
                            ci_stmts.extend(conv)
                        elif conv is not None:
                            ci_stmts.append(conv)
                items.append({"type": "CASEITEM", "condsp": conds, "stmtsp": ci_stmts})
            return {"type": "CASE", "loc": loc, "exprp": expr, "itemsp": items}
        if tag in ("initial", "initialstatic", "final"):
            stmts = []
            for ch in children:
                conv = convert_stmt(ch, var_addrs)
                if isinstance(conv, list):
                    stmts.extend(conv)
                elif conv is not None:
                    stmts.append(conv)
            return {"type": "INITIAL" if tag != "final" else "FINAL", "loc": loc, "stmtsp": stmts}
        if tag in ("while", "delay", "eventcontrol"):
            sub_stmts = []
            for ch in children:
                conv = convert_stmt(ch, var_addrs)
                if isinstance(conv, list):
                    sub_stmts.extend(conv)
                elif conv is not None:
                    sub_stmts.append(conv)
            return {"type": tag.upper(), "loc": loc, "stmtsp": sub_stmts}
        return None

    modulesp: list[dict] = []
    for idx, mnode in enumerate(xml_mods):
        mname = mnode.attrib.get("name", "")
        if not mname or mname.startswith("__"):
            continue
        is_iface = mnode.tag.lower() == "iface"
        var_addrs: dict[str, str] = {}
        for v_idx, vnode in enumerate(mnode.findall("var")):
            vn = vnode.attrib.get("name", "")
            if vn and vn not in var_addrs:
                var_addrs[vn] = f"v_{idx}_{v_idx}_{vn}"
        stmtsp: list[dict] = []
        for ch in list(mnode):
            conv = convert_stmt(ch, var_addrs)
            if isinstance(conv, list):
                stmtsp.extend(conv)
            elif conv is not None:
                stmtsp.append(conv)
        modulesp.append(
            {
                "type": "IFACE" if is_iface else "MODULE",
                "addr": mod_addr_by_name.get(mname, f"m_{idx}_{mname}"),
                "name": mname,
                "origName": mnode.attrib.get("origName", mname),
                "level": 1 if mnode.attrib.get("topModule") == "1" else 2,
                "loc": _xml_loc_to_json(mnode.attrib.get("loc", "")),
                "stmtsp": stmtsp,
            }
        )

    meta_json.write_text(json.dumps({"files": files_map}), encoding="utf-8")
    tree_json.write_text(
        json.dumps({"miscsp": [{"type": "TYPETABLE", "typesp": types_list}], "modulesp": modulesp}),
        encoding="utf-8",
    )
    return True


def _export_verilator_ast(
    verilator_bin: str,
    top_module: str,
    common_flags: list[str],
    rtl_files: list[str],
    tree_json: pathlib.Path,
    meta_json: pathlib.Path,
    sim_build: pathlib.Path,
    out_dir: pathlib.Path,
    base_env: dict[str, str],
    write_pgid: bool = True,
) -> int:
    if _supports_verilator_flag(verilator_bin, "--json-only"):
        json_cmd = [
            verilator_bin,
            "--json-only",
            "--json-only-output",
            str(tree_json),
        ]
        if _supports_verilator_flag(verilator_bin, "--json-only-meta-output"):
            json_cmd.extend(["--json-only-meta-output", str(meta_json)])
        json_cmd.extend(["--bbox-sys", "--bbox-unsup", "--top-module", top_module])
        for fl in common_flags:
            if fl not in json_cmd:
                json_cmd.append(fl)
        json_cmd.extend(rtl_files)
        j_rc, _ = run_streaming(json_cmd, out_dir, base_env, write_pgid=write_pgid)
        if not meta_json.exists() and tree_json.exists():
            meta_json.write_text(json.dumps({"files": {}}), encoding="utf-8")
        return j_rc

    if _supports_verilator_flag(verilator_bin, "--xml-only"):
        xml_out = sim_build / "design.xml"
        xml_cmd = [
            verilator_bin,
            "--xml-only",
            "--xml-output",
            str(xml_out),
            "--bbox-sys",
            "--bbox-unsup",
            "--top-module",
            top_module,
        ]
        xml_cmd.extend(common_flags)
        xml_cmd.extend(rtl_files)
        x_rc, _ = run_streaming(xml_cmd, out_dir, base_env)
        if xml_out.exists():
            _convert_verilator_xml_to_json(xml_out, tree_json, meta_json)
        return x_rc

    return 0


_LINT_LINE_RE = re.compile(
    r"^(?:\[\d+\]\s+)?%(Error|Warning)(?:-([A-Z0-9_]+))?:\s+(.+?):(\d+):(?:(\d+):)?\s*(.+)$"
)


def _run_verilator_lint_wall(
    verilator_bin: str,
    top_module: str,
    common_flags: list[str],
    rtl_files: list[str],
    lint_json: pathlib.Path,
    out_dir: pathlib.Path,
    base_env: dict[str, str],
) -> tuple[int, int]:
    cmd = [verilator_bin, "--lint-only", "-Wall", "-Wno-fatal", "--bbox-sys", "--bbox-unsup", "--top-module", top_module]
    for fl in common_flags:
        if fl not in cmd:
            cmd.append(fl)
    cmd.extend(rtl_files)
    res = subprocess.run(cmd, cwd=str(out_dir), env=base_env, capture_output=True, text=True)
    combined = (res.stdout or "") + "\n" + (res.stderr or "")
    issues: list[dict] = []
    seen: set[tuple] = set()
    err_cnt = 0
    warn_cnt = 0
    for line in combined.splitlines():
        m = _LINT_LINE_RE.match(line.strip())
        if not m:
            continue
        sev = "error" if m.group(1) == "Error" else "warning"
        code = m.group(2) or ("ERROR" if sev == "error" else "WARN")
        fp = m.group(3).strip()
        ln = max(1, int(m.group(4) or "1"))
        col = max(1, int(m.group(5) or "1"))
        msg = m.group(6).strip()
        key = (sev, code, fp, ln, msg)
        if key in seen:
            continue
        seen.add(key)
        if sev == "error":
            err_cnt += 1
        else:
            warn_cnt += 1
        issues.append(
            {
                "severity": sev,
                "code": code,
                "file_path": fp,
                "line": ln,
                "column": col,
                "message": msg,
            }
        )
    try:
        lint_json.write_text(json.dumps(issues), encoding="utf-8")
    except OSError:
        pass
    print(f"[LINT] {err_cnt} error(s), {warn_cnt} warning(s) mapped from verilator --lint-only -Wall", flush=True)
    return err_cnt, warn_cnt


def _elab_signature(cfg: dict, top_module: str, common_flags: list[str]) -> str:
    h = hashlib.sha256()
    rtl_files: list[str] = cfg.get("rtl_files", [])
    payload = {
        "verilator_bin": str(cfg.get("verilator_bin", "verilator") or "verilator"),
        "top_module": top_module,
        "common_flags": common_flags,
        "rtl_files": rtl_files,
        "include_dirs": cfg.get("include_dirs", []),
        "lib_dirs": cfg.get("lib_dirs", []),
        "lint_v": 1,
    }
    h.update(json.dumps(payload, sort_keys=True).encode("utf-8"))
    for fpath in rtl_files:
        p = pathlib.Path(fpath)
        if p.exists():
            try:
                st = p.stat()
                h.update(f"{fpath}:{st.st_mtime_ns}:{st.st_size}".encode("utf-8"))
            except OSError:
                pass
    seen_inc: set[pathlib.Path] = set()
    for inc in list(cfg.get("include_dirs", [])) + list(cfg.get("lib_dirs", [])):
        ip = pathlib.Path(inc)
        if ip.is_dir():
            for ext in ("*.svh", "*.vh", "*.v", "*.sv"):
                for hp in sorted(ip.rglob(ext)):
                    if hp in seen_inc:
                        continue
                    seen_inc.add(hp)
                    try:
                        st = hp.stat()
                        h.update(f"{hp}:{st.st_mtime_ns}:{st.st_size}".encode("utf-8"))
                    except OSError:
                        pass
    return h.hexdigest()


def _ensure_venv_python(cfg: dict) -> None:
    if os.environ.get("SP_AUTO_VENV_TRIED") == "1" or cfg.get("skip_auto_venv"):
        return
    if getattr(sys, "prefix", "") != getattr(sys, "base_prefix", ""):
        return
    cands: list[pathlib.Path] = []
    cfg_py = str(cfg.get("python_bin", "") or "").strip()
    if cfg_py and cfg_py not in ("python", "python3") and pathlib.Path(cfg_py).is_file():
        cands.append(pathlib.Path(cfg_py))
    proj_raw = str(cfg.get("project_dir") or cfg.get("cwd") or "").strip()
    if proj_raw:
        proj = pathlib.Path(proj_raw)
        for sub in (".venv", "venv", ".verif_venv"):
            cands.append(proj / sub / "bin" / "python")
    venv_env = os.environ.get("VIRTUAL_ENV", "").strip()
    if venv_env:
        cands.append(pathlib.Path(venv_env) / "bin" / "python")
    home = pathlib.Path.home()
    for sub in ("verif_venv", ".venv", "venv"):
        cands.append(home / sub / "bin" / "python")
    for base in pathlib.Path("/home").glob("*"):
        for sub in ("verif_venv", ".venv", "venv"):
            cands.append(base / sub / "bin" / "python")
    cur_abs = os.path.abspath(sys.executable)
    for cand in cands:
        if not cand.is_file() or not os.access(cand, os.X_OK):
            continue
        if os.path.abspath(str(cand)) == cur_abs:
            return
        vroot = cand.parent.parent
        has_cocotb = (vroot / "bin" / "cocotb-config").is_file() or any(
            (vroot / "lib").glob("python*/site-packages/cocotb/__init__.py")
        )
        if has_cocotb:
            env = os.environ.copy()
            env["SP_AUTO_VENV_TRIED"] = "1"
            os.execve(str(cand), [str(cand), __file__, *sys.argv[1:]], env)


def run_elaborate(cfg: dict) -> int:
    rtl_files: list[str] = cfg.get("rtl_files", [])
    top_module: str = cfg.get("top_module", "").strip()
    if not rtl_files:
        print("[ERROR] No RTL files specified.", flush=True)
        return 2
    for fp in rtl_files:
        if not pathlib.Path(fp).exists():
            print(f"[ERROR] RTL file not found: {fp}", flush=True)
            return 2
    if not top_module:
        print("[ERROR] Top module is required.", flush=True)
        return 2

    sim_build, out_dir = resolve_run_dirs(cfg)
    sim_build.mkdir(parents=True, exist_ok=True)
    out_dir.mkdir(parents=True, exist_ok=True)

    tree_json = sim_build / "design.tree.json"
    meta_json = sim_build / "design.tree.meta.json"
    lint_json = sim_build / "lint_diagnostics.json"
    elab_sig_file = sim_build / ".verif_elab_sig"
    verilator_bin = cfg.get("verilator_bin", "verilator") or "verilator"
    common_flags = build_common_verilator_flags(cfg)
    base_env = os.environ.copy()
    elab_sig = _elab_signature(cfg, top_module, common_flags)

    cached_ok = False
    if tree_json.exists() and meta_json.exists() and lint_json.exists() and elab_sig_file.exists():
        try:
            if elab_sig_file.read_text(encoding="utf-8").strip() == elab_sig:
                cached_ok = True
        except OSError:
            cached_ok = False

    rc = 0
    build_meta_file = sim_build / ".verif_build_meta"
    cur_meta = f"elaborate|{top_module}"
    if cached_ok:
        emit_stage("elaborating", "Cached AST JSON verified — skipping unchanged Verilator lint")
    else:
        if build_meta_file.exists():
            try:
                prev_meta = build_meta_file.read_text(encoding="utf-8").strip()
                if prev_meta and prev_meta.split("|")[-1] != top_module:
                    for stale in (tree_json, meta_json, elab_sig_file):
                        if stale.exists():
                            stale.unlink()
            except OSError:
                pass
        emit_stage("elaborating", "Verilator -Wall lint & AST elaboration")
        rc = _export_verilator_ast(
            verilator_bin,
            top_module,
            common_flags,
            rtl_files,
            tree_json,
            meta_json,
            sim_build,
            out_dir,
            base_env,
        )
        _run_verilator_lint_wall(
            verilator_bin,
            top_module,
            common_flags,
            rtl_files,
            lint_json,
            out_dir,
            base_env,
        )
        if rc == 0 and tree_json.exists() and meta_json.exists():
            try:
                elab_sig_file.write_text(elab_sig, encoding="utf-8")
                build_meta_file.write_text(cur_meta, encoding="utf-8")
            except OSError:
                pass
    analysis_json = out_dir / "analysis.json"
    need_analyze = not cached_ok or not analysis_json.exists()
    if need_analyze and tree_json.exists() and meta_json.exists():
        run_verif_analyzer(
            cfg, out_dir, tree_json, meta_json, None, base_env, lint_json=lint_json
        )
    elif analysis_json.exists():
        print(f"[ANALYSIS] {analysis_json}", flush=True)
    if rc != 0:
        print(f"[ERROR] Verilator elaborate/lint reported errors (exit {rc}).", flush=True)
        return rc
    emit_stage("done", "Elaboration complete")
    return 0


def _write_sv_trace_main(sim_build: pathlib.Path, compile_top: str, threads: int = 1) -> pathlib.Path:
    main_cpp = sim_build / "sp_sv_main.cpp"
    header = f"Vtop.h"
    content = f"""#include <cstdlib>
#include <memory>
#include "verilated.h"
#include "{header}"
#if VM_TRACE
# if VM_TRACE_FST
#  include "verilated_fst_c.h"
   using SpTraceC = VerilatedFstC;
# else
#  include "verilated_vcd_c.h"
   using SpTraceC = VerilatedVcdC;
# endif
#endif

int main(int argc, char** argv, char**) {{
    Verilated::debug(0);
    const std::unique_ptr<VerilatedContext> contextp{{new VerilatedContext}};
    contextp->traceEverOn(true);
    contextp->threads({max(1, threads)});
    contextp->commandArgs(argc, argv);

    const std::unique_ptr<Vtop> topp{{new Vtop{{contextp.get(), ""}}}};
#if VM_TRACE
    const char* traceFile = std::getenv("SP_TRACE_FILE");
    std::unique_ptr<SpTraceC> tfp;
    if (traceFile && *traceFile) {{
        tfp = std::make_unique<SpTraceC>();
        topp->trace(tfp.get(), 99);
        tfp->open(traceFile);
    }}
#endif

    while (VL_LIKELY(!contextp->gotFinish())) {{
        topp->eval();
#if VM_TRACE
        if (tfp) tfp->dump(contextp->time());
#endif
        if (!topp->eventsPending()) break;
        contextp->time(topp->nextTimeSlot());
    }}

#if VM_TRACE
    if (tfp) {{
        topp->eval();
        tfp->dump(contextp->time());
        tfp->close();
    }}
#endif

    topp->final();
#if VM_COVERAGE
    const char* covFile = std::getenv("SP_COVERAGE_FILE");
    contextp->coveragep()->write((covFile && *covFile) ? covFile : "coverage.dat");
#endif
    return 0;
}}
"""
    main_cpp.write_text(content, encoding="utf-8")
    return main_cpp


def _parse_time_to_ns(raw_val: float, unit: str) -> float:
    u = unit.lower()
    scale = {"fs": 1e-6, "ps": 1e-3, "ns": 1.0, "us": 1e3, "ms": 1e6, "s": 1e9}.get(u, 1.0)
    return round(raw_val * scale, 6)


def _synthesize_sv_results_xml(
    results_file: pathlib.Path,
    sv_top: str,
    sim_lines: list[str],
    sim_rc: int,
    timed_out: bool,
    wall_sec: float,
) -> tuple[bool, int, int, int, int]:
    pass_cases: list[tuple[str, float | None]] = []
    fail_cases: list[tuple[str, str, float | None]] = []
    last_time_ns: float | None = None

    finish_re = re.compile(r"\$finish\s+at\s+(\d+(?:\.\d+)?)\s*(fs|ps|ns|us|ms|s)\b", re.I)
    time_tag_re = re.compile(r"@\s*(\d+(?:\.\d+)?)\s*(fs|ps|ns|us|ms|s)\b", re.I)
    pass_re = re.compile(r"\[(?:PASS|OK)\]\s*([A-Za-z0-9_.:/-]+)")
    fail_re = re.compile(r"(?:\[(?:FAIL|ERR)\]|%(?:Error|Fatal)|(?:^|\s)UVM_(?:ERROR|FATAL))\b\s*(.*)")

    for line in sim_lines:
        tm = finish_re.search(line) or time_tag_re.search(line)
        if tm:
            last_time_ns = _parse_time_to_ns(float(tm.group(1)), tm.group(2))
        pm = pass_re.search(line)
        if pm:
            pass_cases.append((pm.group(1), last_time_ns))
        elif fail_re.search(line) and "Command line argument" not in line:
            msg = line.strip()
            fail_cases.append((f"{sv_top}_err_{len(fail_cases) + 1}", msg, last_time_ns))

    total_errors = len(fail_cases)
    overall_ok = (sim_rc == 0) and (not timed_out) and (total_errors == 0)

    suite = ET.Element("testsuites")
    ts = ET.SubElement(suite, "testsuite", name=sv_top, tests=str(max(1, len(pass_cases) + len(fail_cases))))

    if fail_cases:
        for name, msg, t_ns in fail_cases:
            tc = ET.SubElement(ts, "testcase", name=name, classname=sv_top, time=f"{wall_sec:.3f}")
            if t_ns is not None:
                ET.SubElement(tc, "property", name="sim_time_stop", value=str(t_ns))
            ET.SubElement(tc, "failure", message=msg[:300])
    if pass_cases:
        for name, t_ns in pass_cases:
            tc = ET.SubElement(ts, "testcase", name=name, classname=sv_top, time=f"{wall_sec:.3f}")
            if t_ns is not None:
                ET.SubElement(tc, "property", name="sim_time_stop", value=str(t_ns))

    if not fail_cases and not pass_cases:
        tc_name = f"{sv_top}_main"
        tc = ET.SubElement(ts, "testcase", name=tc_name, classname=sv_top, time=f"{wall_sec:.3f}")
        if last_time_ns is not None:
            ET.SubElement(tc, "property", name="sim_time_stop", value=str(last_time_ns))
        if not overall_ok:
            reason = "Simulation timed out" if timed_out else f"Verilator binary exited with code {sim_rc}"
            ET.SubElement(tc, "failure", message=reason)

    ET.ElementTree(suite).write(results_file, encoding="utf-8", xml_declaration=True)
    return check_results_xml(results_file)


def _merge_cov_files_python(cov_paths: list[pathlib.Path], out_cov: pathlib.Path) -> bool:
    counts: dict[str, int] = {}
    order: list[str] = []
    line_re = re.compile(r"^C\s+'([^']+)'\s+(\d+)\s*$")
    for p in cov_paths:
        try:
            for raw in p.read_text(encoding="utf-8", errors="ignore").splitlines():
                m = line_re.match(raw.strip())
                if not m:
                    continue
                key = m.group(1)
                val = int(m.group(2))
                if key not in counts:
                    order.append(key)
                    counts[key] = 0
                counts[key] += val
        except OSError:
            continue
    if not order:
        return False
    lines = ["# SystemC::Coverage-3"] + [f"C '{k}' {counts[k]}" for k in order]
    out_cov.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return True


def run_merge_coverage(cfg: dict) -> int:
    sim_build, out_dir = resolve_run_dirs(cfg)
    out_dir.mkdir(parents=True, exist_ok=True)
    cov_inputs = [pathlib.Path(str(p)) for p in cfg.get("cov_inputs", []) if str(p).strip()]
    valid_covs = [p for p in cov_inputs if p.exists() and p.stat().st_size > 0]
    if not valid_covs:
        print("[WARNING] No non-empty coverage.dat files supplied for merge.", flush=True)
        return 0

    merged_cov = out_dir / "coverage.dat"
    emit_stage("analyzing", f"Merging coverage from {len(valid_covs)} regression run(s)")
    base_env = os.environ.copy()
    vcov_bin = str(cfg.get("verilator_coverage_bin") or "").strip() or shutil.which("verilator_coverage")
    merged_ok = False
    if vcov_bin and len(valid_covs) > 1:
        rc, _ = run_streaming([vcov_bin, "--write", str(merged_cov), *[str(p) for p in valid_covs]], out_dir, base_env)
        merged_ok = rc == 0 and merged_cov.exists() and merged_cov.stat().st_size > 0
    if not merged_ok:
        if len(valid_covs) == 1:
            shutil.copy2(valid_covs[0], merged_cov)
            merged_ok = merged_cov.exists()
        else:
            merged_ok = _merge_cov_files_python(valid_covs, merged_cov)

    if not merged_ok or not merged_cov.exists():
        print("[ERROR] Failed to produce merged coverage.dat.", flush=True)
        return 1

    print(f"[COVERAGE] {merged_cov}", flush=True)
    tree_raw = str(cfg.get("tree_json") or "").strip()
    meta_raw = str(cfg.get("meta_json") or "").strip()
    tree_json = pathlib.Path(tree_raw) if tree_raw else (sim_build / "design.tree.json")
    meta_json = pathlib.Path(meta_raw) if meta_raw else (sim_build / "design.tree.meta.json")
    wave_raw = str(cfg.get("wave_file") or "").strip()
    wave_file = pathlib.Path(wave_raw) if wave_raw else None
    if wave_file and (not wave_file.exists() or wave_file.stat().st_size <= 16):
        wave_file = None

    if tree_json.exists() and meta_json.exists():
        run_verif_analyzer(cfg, out_dir, tree_json, meta_json, wave_file, base_env, merged_cov)
    emit_stage("done", "Merged regression coverage")
    return 0


def main() -> int:
    if len(sys.argv) < 2:
        print("[ERROR] Missing config JSON path", file=sys.stderr, flush=True)
        return 2

    cfg_path = pathlib.Path(sys.argv[1])
    try:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    except Exception as exc:
        print(f"[ERROR] Failed to read run config JSON: {exc}", flush=True)
        return 2

    _ensure_venv_python(cfg)

    mode = str(cfg.get("mode", "sim")).lower()
    if mode == "doctor":
        return run_doctor(cfg)
    if mode == "merge-cov":
        return run_merge_coverage(cfg)

    try:
        os.setpgrp()
    except OSError:
        pass

    global _ACTIVE_PGID_FILE
    pgid_file = cfg.get("pgid_file")
    _ACTIVE_PGID_FILE = str(pgid_file) if pgid_file else None
    if pgid_file:
        _write_pgid_file(os.getpgrp())

    try:
        if mode == "elaborate":
            return run_elaborate(cfg)

        sim_runner = str(cfg.get("sim_runner", "python") or "python").lower()
        enable_coverage = bool(cfg.get("enable_coverage", False))
        rtl_files: list[str] = cfg.get("rtl_files", [])
        if not rtl_files:
            print("[ERROR] No RTL files specified.", flush=True)
            return 2
        for fp in rtl_files:
            if not pathlib.Path(fp).exists():
                print(f"[ERROR] RTL file not found: {fp}", flush=True)
                return 2

        top_module: str = cfg.get("top_module", "").strip()
        compile_top: str = (cfg.get("compile_top_module") or top_module).strip()
        if not compile_top:
            print("[ERROR] Top module is required.", flush=True)
            return 2

        test_modules = ""
        cocotb_cfg = None
        find_libpython = None
        if sim_runner == "python":
            import cocotb_tools.config as cocotb_cfg
            import find_libpython

            test_modules = cfg.get("test_modules", "").strip()
            test_file_fallback = cfg.get("test_file", "").strip()
            if not test_modules and test_file_fallback:
                tf = pathlib.Path(test_file_fallback)
                test_modules = tf.stem
                py_p = cfg.setdefault("python_paths", [])
                if str(tf.parent) not in py_p:
                    py_p.insert(0, str(tf.parent))

            if not test_modules:
                print("[ERROR] Testbench module is required.", flush=True)
                return 2

        sim_build, out_dir = resolve_run_dirs(cfg)

        if cfg.get("clean_build") and sim_build.exists():
            emit_stage("verilating", f"Cleaning build cache {sim_build}")
            shutil.rmtree(sim_build, ignore_errors=True)

        sim_build.mkdir(parents=True, exist_ok=True)
        out_dir.mkdir(parents=True, exist_ok=True)

        results_file = out_dir / "results.xml"
        if results_file.exists():
            results_file.unlink()
        cov_file = out_dir / "coverage.dat"
        if cov_file.exists():
            cov_file.unlink()

        tree_json = sim_build / "design.tree.json"
        meta_json = sim_build / "design.tree.meta.json"

        trace_format = cfg.get("trace_format", "fst").lower()
        trace_structs = bool(cfg.get("trace_structs", True))
        verilator_bin = cfg.get("verilator_bin", "verilator") or "verilator"
        common_flags = build_common_verilator_flags(cfg)

        has_user_dumpfile = _sv_files_have_dumpfile(rtl_files) if sim_runner == "sv_binary" else False

        sig_file = sim_build / ".verif_build_sig"
        vtop_bin = sim_build / "Vtop"
        new_sig = compute_build_signature(cfg)
        need_build = True
        if vtop_bin.exists() and tree_json.exists() and meta_json.exists() and sig_file.exists():
            try:
                if sig_file.read_text(encoding="utf-8").strip() == new_sig:
                    need_build = False
            except OSError:
                need_build = True

        base_env = os.environ.copy()
        _stage_data_files(cfg, out_dir)
        build_meta_file = sim_build / ".verif_build_meta"
        cur_build_meta = f"{sim_runner}|{compile_top}"
        if need_build and build_meta_file.exists():
            try:
                prev_build_meta = build_meta_file.read_text(encoding="utf-8").strip()
                if prev_build_meta and prev_build_meta != cur_build_meta:
                    shutil.rmtree(sim_build, ignore_errors=True)
                    sim_build.mkdir(parents=True, exist_ok=True)
            except OSError:
                pass

        if need_build:
            emit_stage("verilating", "Verilating RTL design")
            if sim_runner == "sv_binary":
                verilator_cmd = [
                    verilator_bin,
                    "-Mdir",
                    str(sim_build),
                    "--top-module",
                    compile_top,
                    "--prefix",
                    "Vtop",
                    "-o",
                    "Vtop",
                ]
                use_auto_trace_main = trace_format in ("fst", "vcd") and not has_user_dumpfile
                if use_auto_trace_main:
                    verilator_cmd.extend(["--cc", "--exe", "--timing"])
                elif _supports_verilator_flag(verilator_bin, "--main"):
                    verilator_cmd.extend(["--cc", "--exe", "--main", "--timing"])
                else:
                    verilator_cmd.append("--binary")
            else:
                assert cocotb_cfg is not None
                lib_dir = str(cocotb_cfg.libs_dir)
                verilator_cmd = [
                    verilator_bin,
                    "-cc",
                    "--exe",
                    "-Mdir",
                    str(sim_build),
                    "--top-module",
                    compile_top,
                    "--vpi",
                    "--public-flat-rw",
                    "--prefix",
                    "Vtop",
                    "-o",
                    "Vtop",
                    "-LDFLAGS",
                    f"-Wl,-rpath,{lib_dir} -L{lib_dir} -lcocotbvpi_verilator",
                ]
                use_auto_trace_main = False

            if enable_coverage:
                verilator_cmd.append("--coverage")

            v_threads = int(cfg.get("verilator_threads", 0) or 0)
            eff_threads = 1
            if v_threads >= 2:
                if sim_runner != "sv_binary":
                    print("[INFO] Skipping --threads in Python/cocotb mode (cocotb VPI harness uses single-threaded VerilatedContext).", flush=True)
                elif _supports_verilator_flag(verilator_bin, "--threads"):
                    eff_threads = min(16, v_threads)
                    verilator_cmd.extend(["--threads", str(eff_threads)])

            if trace_format == "fst":
                verilator_cmd.append("--trace-fst")
                if trace_structs:
                    verilator_cmd.append("--trace-structs")
            elif trace_format == "vcd":
                verilator_cmd.append("--trace")
                if trace_structs:
                    verilator_cmd.append("--trace-structs")

            trace_depth = int(cfg.get("trace_depth", 0) or 0)
            trace_max_array = int(cfg.get("trace_max_array", 0) or 0)
            if trace_format in ("fst", "vcd"):
                if trace_depth > 0:
                    verilator_cmd.extend(["--trace-depth", str(trace_depth)])
                if trace_max_array > 0:
                    verilator_cmd.extend(["--trace-max-array", str(trace_max_array)])

            for fl in common_flags:
                if fl == "--timing" and "--timing" in verilator_cmd:
                    continue
                verilator_cmd.append(fl)
            if sim_runner == "sv_binary" and "--timing" not in verilator_cmd:
                verilator_cmd.append("--timing")
            verilator_cmd.extend(rtl_files)

            if sim_runner == "sv_binary":
                if use_auto_trace_main:
                    sv_main_cpp = _write_sv_trace_main(sim_build, compile_top, eff_threads)
                    verilator_cmd.append(str(sv_main_cpp))
            else:
                assert cocotb_cfg is not None
                verilator_cpp = str(cocotb_cfg.share_dir / "lib" / "verilator" / "verilator.cpp")
                verilator_cmd.append(verilator_cpp)

            rc, _ = run_streaming(verilator_cmd, out_dir, base_env)
            if rc != 0:
                print(f"[ERROR] Verilator failed with exit code {rc}.", flush=True)
                return rc

            elab_sig_file = sim_build / ".verif_elab_sig"
            elab_sig = _elab_signature(cfg, compile_top, common_flags)
            elab_cached = False
            if tree_json.exists() and meta_json.exists() and elab_sig_file.exists():
                try:
                    if elab_sig_file.read_text(encoding="utf-8").strip() == elab_sig:
                        elab_cached = True
                except OSError:
                    elab_cached = False

            ccache_bin = shutil.which("ccache")
            jobs = max(2, min(os.cpu_count() or 2, 16))
            make_cmd = ["make", f"-j{jobs}", "-C", str(sim_build), "-f", "Vtop.mk"]
            if ccache_bin:
                make_cmd.append("OBJCACHE=ccache")
                emit_stage("compiling", f"Compiling C++ simulation model (make -j{jobs} + ccache)")
            else:
                emit_stage("compiling", f"Compiling C++ simulation model (make -j{jobs})")

            if elab_cached:
                emit_stage("elaborating", "Reusing cached AST JSON for schematic")
                rc, _ = run_streaming(make_cmd, out_dir, base_env)
            else:
                emit_stage("elaborating", "Extracting AST JSON in parallel with C++ compile")
                with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
                    ast_fut = ex.submit(
                        _export_verilator_ast,
                        verilator_bin,
                        compile_top,
                        common_flags,
                        rtl_files,
                        tree_json,
                        meta_json,
                        sim_build,
                        out_dir,
                        base_env,
                        False,
                    )
                    make_fut = ex.submit(run_streaming, make_cmd, out_dir, base_env)
                    j_rc = ast_fut.result()
                    rc, _ = make_fut.result()
                if j_rc != 0:
                    print(
                        f"[WARNING] Verilator AST export exited with {j_rc}; schematic detail may be limited.",
                        flush=True,
                    )
                elif tree_json.exists() and meta_json.exists():
                    try:
                        elab_sig_file.write_text(elab_sig, encoding="utf-8")
                    except OSError:
                        pass

            if rc != 0:
                print(f"[ERROR] C++ compilation failed with exit code {rc}.", flush=True)
                return rc

            sig_file.write_text(new_sig, encoding="utf-8")
            try:
                build_meta_file.write_text(cur_build_meta, encoding="utf-8")
            except OSError:
                pass
        else:
            emit_stage("verilating", "Cached build verified — skipping unchanged Verilation & compile")
            emit_stage("elaborating", "Using cached AST JSON")
            emit_stage("compiling", "Reusing cached Vtop binary")

        sim_env = base_env.copy()
        sim_cmd = [str(vtop_bin)]
        wave_file: pathlib.Path | None = None
        if trace_format == "fst":
            wave_file = out_dir / "dump.fst"
        elif trace_format == "vcd":
            wave_file = out_dir / "dump.vcd"

        if enable_coverage:
            if sim_runner == "sv_binary" and trace_format in ("fst", "vcd") and not has_user_dumpfile:
                sim_env["SP_COVERAGE_FILE"] = str(cov_file)
            elif _verilator_version_tuple(verilator_bin) >= (5, 24):
                sim_cmd.append(f"+verilator+coverage+file+{cov_file}")

        sim_lines: list[str] = []
        sim_start_ts = time.time()
        timeout_sec = int(cfg.get("timeout_sec", 120) or 0)

        if sim_runner == "sv_binary":
            emit_stage("simulating", f"Running SystemVerilog simulation ({compile_top})")
            if wave_file is not None and not has_user_dumpfile:
                sim_env["SP_TRACE_FILE"] = str(wave_file)
            seed = str(cfg.get("seed", "")).strip()
            if seed:
                sim_cmd.append(f"+ntb_random_seed={seed}")
            for plusarg in cfg.get("plusargs", []):
                pa = str(plusarg).strip()
                if pa:
                    sim_cmd.append(pa)

            sim_rc, timed_out = run_streaming(
                sim_cmd, out_dir, sim_env, timeout_sec=timeout_sec, capture_lines=sim_lines
            )
            # If user's SV $dumpfile wrote under another name inside out_dir, find newest wave file
            if wave_file and (not wave_file.exists() or wave_file.stat().st_size <= 16):
                cands = [
                    p
                    for p in list(out_dir.glob("*.fst")) + list(out_dir.glob("*.vcd"))
                    if p.stat().st_size > 16 and p.stat().st_mtime >= sim_start_ts - 2.0
                ]
                if cands:
                    newest = max(cands, key=lambda p: p.stat().st_mtime)
                    if newest != wave_file:
                        shutil.copy2(newest, wave_file)
        else:
            assert cocotb_cfg is not None and find_libpython is not None
            emit_stage("simulating", "Running cocotb / pyuvm simulation")
            libpython = find_libpython.find_libpython()
            if not libpython:
                print("[ERROR] Unable to locate libpython for cocotb GPI.", flush=True)
                return 2

            sim_env["COCOTB_TOPLEVEL"] = compile_top
            sim_env["COCOTB_TEST_MODULES"] = test_modules
            sim_env["TOPLEVEL_LANG"] = "verilog"
            sim_env["COCOTB_RESULTS_FILE"] = str(results_file)
            sim_env["COCOTB_TRUST_INERTIAL_WRITES"] = "1"
            sim_env["PYGPI_PYTHON_BIN"] = sys.executable
            sim_env["GPI_USERS"] = f"{libpython};{cocotb_cfg.pygpi_entry_point()}"

            testcase = cfg.get("testcase", "").strip()
            if testcase:
                sim_env["COCOTB_TEST_FILTER"] = f"{re.escape(testcase)}$"

            seed = str(cfg.get("seed", "")).strip()
            if seed:
                sim_env["COCOTB_RANDOM_SEED"] = seed

            py_paths = [str(p) for p in cfg.get("python_paths", []) if str(p).strip()]
            if sim_env.get("PYTHONPATH"):
                py_paths.append(sim_env["PYTHONPATH"])
            sim_env["PYTHONPATH"] = os.pathsep.join(py_paths)

            if wave_file is not None:
                sim_cmd.extend(["--trace", "--trace-file", str(wave_file)])
            for plusarg in cfg.get("plusargs", []):
                pa = str(plusarg).strip()
                if pa:
                    sim_cmd.append(pa)

            sim_rc, timed_out = run_streaming(sim_cmd, out_dir, sim_env, timeout_sec=timeout_sec)

        sim_wall = max(0.001, time.time() - sim_start_ts)

        valid_wave: pathlib.Path | None = None
        if wave_file and wave_file.exists():
            if wave_file.stat().st_size > 16:
                valid_wave = wave_file
                print(f"[WAVEFORM] {wave_file}", flush=True)
            else:
                print(
                    "[WARNING] Waveform file is empty (simulation exited before recording transitions).",
                    flush=True,
                )

        if enable_coverage and cov_file.exists():
            print(f"[COVERAGE] {cov_file}", flush=True)

        run_verif_analyzer(
            cfg,
            out_dir,
            tree_json,
            meta_json,
            valid_wave,
            base_env,
            cov_file if enable_coverage and cov_file.exists() else None,
        )

        if sim_runner == "sv_binary":
            passed, total, failures, errors, skipped = _synthesize_sv_results_xml(
                results_file, compile_top, sim_lines, sim_rc, timed_out, sim_wall
            )
        else:
            passed, total, failures, errors, skipped = check_results_xml(results_file)
        print(
            f"[SUMMARY] passed={int(passed)} total={total} failures={failures} errors={errors} skipped={skipped}",
            flush=True,
        )
        emit_stage("done", "Simulation finished")

        if timed_out:
            return 124
        if sim_rc != 0:
            return sim_rc
        return 0 if passed else 1
    finally:
        if pgid_file:
            try:
                p = pathlib.Path(pgid_file)
                if p.exists():
                    p.unlink()
            except OSError:
                pass


if __name__ == "__main__":
    raise SystemExit(main())
