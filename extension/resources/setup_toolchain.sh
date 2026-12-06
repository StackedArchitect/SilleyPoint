#!/usr/bin/env bash
set -euo pipefail

RUST_DIR="${1:-}"
VENV_DIR="${HOME}/verif_venv"

echo "=== SilleyPoint Toolchain Bootstrap ==="
OS_NAME="$(uname -s)"
ARCH_NAME="$(uname -m)"
echo "Detected platform: ${OS_NAME} (${ARCH_NAME})"

if [ "${OS_NAME}" = "Linux" ]; then
  if command -v apt-get >/dev/null 2>&1; then
    echo "Installing/updating Verilator, ccache, Python3 venv & build tools via apt..."
    sudo apt-get update
    sudo apt-get install -y verilator ccache python3 python3-venv python3-dev make g++ perl
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y verilator ccache python3 python3-devel make gcc-c++
  fi
elif [ "${OS_NAME}" = "Darwin" ]; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing/updating Verilator, ccache & Python via Homebrew..."
    brew install verilator ccache python@3.12 || brew upgrade verilator || true
  else
    echo "Please install Homebrew from https://brew.sh and re-run setup."
    exit 1
  fi
fi

if [ ! -d "${VENV_DIR}" ]; then
  echo "Creating Python verification venv at ${VENV_DIR}..."
  python3 -m venv "${VENV_DIR}"
fi

echo "Installing cocotb, pyuvm, pytest, and find-libpython into ${VENV_DIR}..."
"${VENV_DIR}/bin/pip" install --upgrade pip
"${VENV_DIR}/bin/pip" install --upgrade cocotb pyuvm pytest find-libpython

if ! verif-analyzer --help >/dev/null 2>&1; then
  if [ -n "${RUST_DIR}" ] && [ -f "${RUST_DIR}/Cargo.toml" ]; then
    if command -v cargo >/dev/null 2>&1; then
      echo "Building native verif-analyzer for ${OS_NAME}/${ARCH_NAME}..."
      (
        cd "${RUST_DIR}"
        cargo build --release
        mkdir -p "${HOME}/.local/bin"
        cp target/release/verif-analyzer "${HOME}/.local/bin/verif-analyzer"
      )
      echo "Installed verif-analyzer into ${HOME}/.local/bin/verif-analyzer"
    else
      echo "Note: cargo not found; install Rust (https://rustup.rs) to build native verif-analyzer."
    fi
  fi
fi

echo ""
echo "Setup finished! Click Refresh/Doctor in SilleyPoint to re-verify your toolchain."
