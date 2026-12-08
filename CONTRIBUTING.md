# Contributing to SilleyPoint

Thanks for helping make RTL verification and schematic inspection faster and cleaner inside VS Code.

## Repository Layout

```text
SilleyPoint/
├── extension/                 # VS Code extension host (TypeScript), webview UI (elkjs), Rust analyzer
│   ├── src/                   # Extension TypeScript sources
│   ├── media/                 # Webview HTML/JS/CSS & brand icons
│   ├── resources/             # Python runner, toolchain bootstrap script & bundled demos
│   └── rust/verif-analyzer/   # Native Rust AST + wellen waveform analyzer
├── examples/                  # Self-contained SystemVerilog + pyuvm / cocotb sample projects
├── docs/images/               # Documentation screenshots & logo assets
└── .github/workflows/ci.yml   # Automated Rust, TypeScript & Verilator/pyuvm CI checks
```

## Local Development Setup

### 1. Native Rust Analyzer (`verif-analyzer`)

```bash
cd extension/rust/verif-analyzer
cargo test
cargo build --release
mkdir -p ../../resources/bin
cp target/release/verif-analyzer ../../resources/bin/verif-analyzer
```

### 2. VS Code Extension Host & Schematic Bundle

```bash
cd extension
npm ci
npm run typecheck
npm run compile
```

Launch an Extension Development Host with `F5` from VS Code, or package locally:

```bash
npx @vscode/vsce package --no-dependencies
```

### 3. Simulation Backend Prerequisites

- **Verilator >= 5.0** (with `--json-only` AST emission support; 5.054+ recommended)
- **Python 3.10+** with `cocotb >= 2.0`, `pyuvm >= 4.0`, and `find-libpython`
- **VaporView** VS Code extension (`Lramseyer.vaporview`)

## Pull Request Checklist

1. Run `cargo test` inside `extension/rust/verif-analyzer`.
2. Run `npm run typecheck && npm test && npm run compile` inside `extension/`.
3. Verify the sample projects under `examples/` still elaborate and pass simulation without regressions.
4. Keep generated artifacts (`sim_out/`, `node_modules/`, `target/`, `*.vsix`) out of Git commits.
