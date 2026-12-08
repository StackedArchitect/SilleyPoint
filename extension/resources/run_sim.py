#!/usr/bin/env python3
"""Execution helper invoked inside WSL2/Linux for Doctor, Fast Elaborate & Lint, Simulation, and Rust analysis."""

import hashlib
import json
import os
import pathlib
import re
import shlex
import shutil
import signal
import subprocess
import sys
import threading
import xml.etree.ElementTree as ET


def emit_stage(stage: str, detail: str = "") -> None:
    print(f"[VR_STAGE:{stage}] {detail}", flush=True)


def compute_build_signature(cfg: dict) -> str:
    h = hashlib.sha256()
    sig_payload = {
        "rtl_files": cfg.get("rtl_files", []),
        "include_dirs": cfg.get("include_dirs", []),
        "lib_dirs": cfg.get("lib_dirs", []),
        "lib_exts": cfg.get("lib_exts", []),
        "defines": cfg.get("defines", []),
        "parameters": cfg.get("parameters", []),
        "top_module": cfg.get("top_module", ""),
        "trace_format": cfg.get("trace_format", "fst"),
        "trace_structs": bool(cfg.get("trace_structs", True)),
        "trace_depth": int(cfg.get("trace_depth", 0) or 0),
        "trace_max_array": int(cfg.get("trace_max_array", 0) or 0),
        "timing": bool(cfg.get("timing", False)),
        "no_fatal": bool(cfg.get("no_fatal", False)),
        "timescale": cfg.get("timescale", "1ns/1ps"),
        "extra_verilator_args": cfg.get("extra_verilator_args", []),
        "verilator_bin": cfg.get("verilator_bin", "verilator"),
    }
    h.update(json.dumps(sig_payload, sort_keys=True).encode("utf-8"))

    for fpath in cfg.get("rtl_files", []):
        p = pathlib.Path(fpath)
        if p.exists():
            st = p.stat()
            h.update(f"{fpath}:{st.st_mtime_ns}:{st.st_size}".encode("utf-8"))

    for inc in list(cfg.get("include_dirs", [])) + list(cfg.get("lib_dirs", [])):
        ip = pathlib.Path(inc)
        if ip.is_dir():
            for ext in ("*.svh", "*.vh", "*.v", "*.sv"):
                for hp in sorted(ip.glob(ext)):
                    st = hp.stat()
                    h.update(f"{hp}:{st.st_mtime_ns}:{st.st_size}".encode("utf-8"))

    return h.hexdigest()


def run_streaming(
    cmd: list[str],
    cwd: pathlib.Path,
    env: dict[str, str],
    timeout_sec: int = 0,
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
    timed_out = False

    def _on_timeout() -> None:
        nonlocal timed_out
        timed_out = True
        try:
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
        rc = proc.wait()
    finally:
        if timer is not None:
            timer.cancel()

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

    return flags


def _is_runnable_binary(candidate: str) -> bool:
    if not candidate or not pathlib.Path(candidate).exists():
        return False
    try:
        res = subprocess.run([candidate, "--help"], capture_output=True, text=True, timeout=3)
        return res.returncode == 0
    except OSError:
        return False


def resolve_analyzer_bin(cfg: dict) -> str:
    candidates: list[str] = []
    explicit = str(cfg.get("analyzer_bin", "") or "").strip()
    if explicit:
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
        except Exception as exc:
            report["issues"].append(f"Verilator check error: {exc}")
    else:
        report["issues"].append(f"Verilator executable not found: {verilator_bin}")

    try:
        import cocotb
        report["cocotb_ok"] = True
        report["cocotb_version"] = getattr(cocotb, "__version__", "installed")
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

    cmd = [
        analyzer_bin,
        "--top",
        cfg.get("top_module", "").strip(),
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
    if prev_analysis.exists() and wave_file and wave_file.exists() and wave_file.stat().st_size > 16:
        cmd.extend(["--prev", str(prev_analysis)])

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
    verilator_bin = cfg.get("verilator_bin", "verilator") or "verilator"
    common_flags = build_common_verilator_flags(cfg)
    base_env = os.environ.copy()

    emit_stage("elaborating", "Verilator quick lint & JSON AST elaboration")
    json_cmd = [
        verilator_bin,
        "--json-only",
        "--json-only-output",
        str(tree_json),
        "--json-only-meta-output",
        str(meta_json),
        "--top-module",
        top_module,
    ]
    json_cmd.extend(common_flags)
    json_cmd.extend(rtl_files)

    rc, _ = run_streaming(json_cmd, out_dir, base_env)
    if tree_json.exists() and meta_json.exists():
        run_verif_analyzer(cfg, out_dir, tree_json, meta_json, None, base_env)
    if rc != 0:
        print(f"[ERROR] Verilator elaborate/lint reported errors (exit {rc}).", flush=True)
        return rc
    emit_stage("done", "Elaboration complete")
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

    mode = str(cfg.get("mode", "sim")).lower()
    if mode == "doctor":
        return run_doctor(cfg)

    try:
        os.setpgrp()
    except OSError:
        pass

    pgid_file = cfg.get("pgid_file")
    if pgid_file:
        try:
            pathlib.Path(pgid_file).write_text(str(os.getpgrp()), encoding="utf-8")
        except OSError:
            pass

    try:
        if mode == "elaborate":
            return run_elaborate(cfg)

        import cocotb_tools.config as cocotb_cfg
        import find_libpython

        rtl_files: list[str] = cfg.get("rtl_files", [])
        if not rtl_files:
            print("[ERROR] No RTL files specified.", flush=True)
            return 2
        for fp in rtl_files:
            if not pathlib.Path(fp).exists():
                print(f"[ERROR] RTL file not found: {fp}", flush=True)
                return 2

        top_module: str = cfg.get("top_module", "").strip()
        test_modules: str = cfg.get("test_modules", "").strip()
        test_file_fallback = cfg.get("test_file", "").strip()
        if not test_modules and test_file_fallback:
            tf = pathlib.Path(test_file_fallback)
            test_modules = tf.stem
            py_p = cfg.setdefault("python_paths", [])
            if str(tf.parent) not in py_p:
                py_p.insert(0, str(tf.parent))

        if not top_module:
            print("[ERROR] Top module is required.", flush=True)
            return 2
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

        tree_json = sim_build / "design.tree.json"
        meta_json = sim_build / "design.tree.meta.json"

        trace_format = cfg.get("trace_format", "fst").lower()
        trace_structs = bool(cfg.get("trace_structs", True))
        verilator_bin = cfg.get("verilator_bin", "verilator") or "verilator"
        common_flags = build_common_verilator_flags(cfg)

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

        if need_build:
            emit_stage("verilating", "Verilating RTL design")
            verilator_cpp = str(cocotb_cfg.share_dir / "lib" / "verilator" / "verilator.cpp")
            lib_dir = str(cocotb_cfg.libs_dir)

            verilator_cmd = [
                verilator_bin,
                "-cc",
                "--exe",
                "-Mdir",
                str(sim_build),
                "--top-module",
                top_module,
                "--vpi",
                "--public-flat-rw",
                "--prefix",
                "Vtop",
                "-o",
                "Vtop",
                "-LDFLAGS",
                f"-Wl,-rpath,{lib_dir} -L{lib_dir} -lcocotbvpi_verilator",
            ]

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

            verilator_cmd.extend(common_flags)
            verilator_cmd.extend(rtl_files)
            verilator_cmd.append(verilator_cpp)

            rc, _ = run_streaming(verilator_cmd, out_dir, base_env)
            if rc != 0:
                print(f"[ERROR] Verilator failed with exit code {rc}.", flush=True)
                return rc

            emit_stage("elaborating", "Extracting elaborated netlist JSON for schematic")
            json_cmd = [
                verilator_bin,
                "--json-only",
                "--json-only-output",
                str(tree_json),
                "--json-only-meta-output",
                str(meta_json),
                "--bbox-sys",
                "--bbox-unsup",
                "--top-module",
                top_module,
            ]
            json_cmd.extend(common_flags)
            json_cmd.extend(rtl_files)
            j_rc, _ = run_streaming(json_cmd, out_dir, base_env)
            if j_rc != 0:
                print(
                    f"[WARNING] Verilator --json-only exited with {j_rc}; schematic detail may be limited.",
                    flush=True,
                )

            ccache_bin = shutil.which("ccache")
            jobs = max(2, min(os.cpu_count() or 2, 16))
            make_cmd = ["make", f"-j{jobs}", "-C", str(sim_build), "-f", "Vtop.mk"]
            if ccache_bin:
                make_cmd.append("OBJCACHE=ccache")
                emit_stage("compiling", f"Compiling C++ simulation model (make -j{jobs} + ccache)")
            else:
                emit_stage("compiling", f"Compiling C++ simulation model (make -j{jobs})")

            rc, _ = run_streaming(make_cmd, out_dir, base_env)
            if rc != 0:
                print(f"[ERROR] C++ compilation failed with exit code {rc}.", flush=True)
                return rc

            sig_file.write_text(new_sig, encoding="utf-8")
        else:
            emit_stage("verilating", "Cached build verified — skipping unchanged Verilation & compile")
            emit_stage("elaborating", "Using cached AST JSON")
            emit_stage("compiling", "Reusing cached Vtop binary")

        emit_stage("simulating", "Running cocotb / pyuvm simulation")
        libpython = find_libpython.find_libpython()
        if not libpython:
            print("[ERROR] Unable to locate libpython for cocotb GPI.", flush=True)
            return 2

        sim_env = base_env.copy()
        sim_env["COCOTB_TOPLEVEL"] = top_module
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

        sim_cmd = [str(vtop_bin)]
        wave_file: pathlib.Path | None = None
        if trace_format == "fst":
            wave_file = out_dir / "dump.fst"
            sim_cmd.extend(["--trace", "--trace-file", str(wave_file)])
        elif trace_format == "vcd":
            wave_file = out_dir / "dump.vcd"
            sim_cmd.extend(["--trace", "--trace-file", str(wave_file)])

        for plusarg in cfg.get("plusargs", []):
            pa = str(plusarg).strip()
            if pa:
                sim_cmd.append(pa)

        timeout_sec = int(cfg.get("timeout_sec", 120) or 0)
        sim_rc, timed_out = run_streaming(sim_cmd, out_dir, sim_env, timeout_sec=timeout_sec)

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

        run_verif_analyzer(cfg, out_dir, tree_json, meta_json, valid_wave, base_env)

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
