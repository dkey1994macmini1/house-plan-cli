#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${HOUSE_PLAN_REPO_URL:-https://github.com/dkey1994macmini1/house-plan-cli.git}"
DEFAULT_INSTALL_DIR="${HOUSE_PLAN_HOME:-$HOME/.local/share/house-plan-cli}"
BIN_DIR="${HOUSE_PLAN_BIN_DIR:-}"
ACTION="install"

usage() {
  cat <<'EOF'
Usage: install-macos.sh [--bin-dir DIR] [--uninstall] [--help]

Installs the `house-plan` CLI on macOS and links it into a directory on PATH.
Run from a cloned repository to link the local checkout, or pipe from curl to
clone into ~/.local/share/house-plan-cli.

Options:
  --bin-dir DIR  Install the `house-plan` symlink in DIR
  --uninstall    Remove the `house-plan` symlink (and managed checkout if present)
  --help         Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --bin-dir)
      if [[ $# -lt 2 ]]; then
        echo "Error: --bin-dir requires a directory argument." >&2
        exit 1
      fi
      BIN_DIR="$2"
      shift 2
      ;;
    --uninstall)
      ACTION="uninstall"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown option '$1'" >&2
      usage >&2
      exit 1
      ;;
  esac
done

resolve_bin_dir() {
  if [[ -n "$BIN_DIR" ]]; then
    echo "$BIN_DIR"
    return
  fi
  if [[ -d "/opt/homebrew/bin" && -w "/opt/homebrew/bin" ]]; then
    echo "/opt/homebrew/bin"
  elif [[ -d "/usr/local/bin" && -w "/usr/local/bin" ]]; then
    echo "/usr/local/bin"
  else
    echo "$HOME/.local/bin"
  fi
}

check_node() {
  if ! command -v node >/dev/null 2>&1; then
    echo "Error: Node.js 22+ is required. Install it with: brew install node" >&2
    exit 1
  fi
  local major
  major="$(node -p "process.versions.node.split('.')[0]")"
  if [[ "$major" -lt 22 ]]; then
    echo "Error: Node.js 22+ is required (found v$(node -p 'process.versions.node')). Upgrade with: brew install node" >&2
    exit 1
  fi
}

detect_local_repo() {
  local script_path="${BASH_SOURCE[0]:-}"
  if [[ -n "$script_path" && -f "$script_path" ]]; then
    local candidate
    candidate="$(cd "$(dirname "$script_path")/.." && pwd)"
    if [[ -f "$candidate/package.json" && -f "$candidate/src/bin.ts" ]]; then
      echo "$candidate"
      return
    fi
  fi
  if [[ -f "./package.json" && -f "./src/bin.ts" ]]; then
    pwd
    return
  fi
  echo ""
}

uninstall_cli() {
  local removed=0
  local candidates=()
  if [[ -n "$BIN_DIR" ]]; then
    candidates+=("$BIN_DIR/house-plan")
  else
    candidates+=("/opt/homebrew/bin/house-plan" "/usr/local/bin/house-plan" "$HOME/.local/bin/house-plan")
  fi

  for link in "${candidates[@]}"; do
    if [[ -L "$link" || -f "$link" ]]; then
      rm -f "$link"
      echo "Removed $link"
      removed=1
    fi
  done

  if [[ -d "$DEFAULT_INSTALL_DIR" ]]; then
    rm -rf "$DEFAULT_INSTALL_DIR"
    echo "Removed $DEFAULT_INSTALL_DIR"
    removed=1
  fi

  if [[ "$removed" -eq 0 ]]; then
    echo "house-plan is not installed in standard locations."
  fi
}

if [[ "$ACTION" == "uninstall" ]]; then
  uninstall_cli
  exit 0
fi

check_node

TARGET_BIN_DIR="$(resolve_bin_dir)"
LOCAL_REPO="$(detect_local_repo)"

if [[ -n "$LOCAL_REPO" ]]; then
  INSTALL_DIR="$LOCAL_REPO"
  echo "Installing house-plan from local checkout: $INSTALL_DIR"
else
  if ! command -v git >/dev/null 2>&1; then
    echo "Error: git is required to clone house-plan-cli." >&2
    exit 1
  fi
  INSTALL_DIR="$DEFAULT_INSTALL_DIR"
  if [[ -d "$INSTALL_DIR/.git" ]]; then
    echo "Updating house-plan in $INSTALL_DIR..."
    git -C "$INSTALL_DIR" pull --ff-only
  else
    echo "Cloning house-plan into $INSTALL_DIR..."
    mkdir -p "$(dirname "$INSTALL_DIR")"
    git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
  fi
fi

cd "$INSTALL_DIR"

if [[ -n "$LOCAL_REPO" && -d "$INSTALL_DIR/node_modules" ]]; then
  if command -v pnpm >/dev/null 2>&1; then
    pnpm build
  else
    npm run build
  fi
elif command -v pnpm >/dev/null 2>&1; then
  CI=true pnpm install --frozen-lockfile
  pnpm build
elif command -v npm >/dev/null 2>&1; then
  npm install
  npm run build
else
  echo "Error: pnpm or npm is required to install dependencies." >&2
  exit 1
fi

chmod +x "$INSTALL_DIR/dist/bin.js"
mkdir -p "$TARGET_BIN_DIR"
ln -sfn "$INSTALL_DIR/dist/bin.js" "$TARGET_BIN_DIR/house-plan"

echo ""
echo "Installed: $TARGET_BIN_DIR/house-plan -> $INSTALL_DIR/dist/bin.js"
echo "Version:   $("$TARGET_BIN_DIR/house-plan" --version 2>/dev/null || echo 'installed')"

case ":$PATH:" in
  *":$TARGET_BIN_DIR:"*)
    echo "Run 'house-plan --help' to get started."
    ;;
  *)
    echo ""
    echo "Note: $TARGET_BIN_DIR is not on your PATH. Add it to ~/.zshrc:"
    echo "  echo 'export PATH=\"$TARGET_BIN_DIR:\$PATH\"' >> ~/.zshrc"
    echo "  source ~/.zshrc"
    ;;
esac
