#!/usr/bin/env bash
# Build the Elwand 2 Linux bundle and Debian package (amd64).
#
# Usage:
#   packaging/build_linux.sh [--skip-frontend]
#
# Artifacts:
#   dist-linux/elwand2/                         PyInstaller onedir bundle
#   dist-linux/elwand2_<version>_amd64.deb      Debian package
#
# Requirements: Linux x86_64, Node.js + npm, Python >= 3.11, dpkg-deb.
# PyInstaller, application deps and the proxy runtime are installed into
# .venv-build-linux on first run (override with ELWAND_BUILD_VENV).
set -euo pipefail

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT_DIR"

VERSION="${ELWAND_VERSION:-0.1.4}"
VENV="${ELWAND_BUILD_VENV:-$ROOT_DIR/.venv-build-linux}"
BUILD_DIR="$ROOT_DIR/build/linux"
DIST_DIR="$ROOT_DIR/dist-linux"
SKIP_FRONTEND=0
if [ "${1:-}" = "--skip-frontend" ]; then
  SKIP_FRONTEND=1
fi

log() { printf '\033[1;36m[build-linux]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[build-linux]\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Linux" ] || die "This script only builds on Linux."
[ "$(uname -m)" = "x86_64" ] || die "This script builds the amd64 Linux package and must run on x86_64 (current: $(uname -m)). On Apple Silicon use an amd64 Linux container (e.g. --platform linux/amd64)."

py_ok() {
  [ -x "$1" ] || return 1
  "$1" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null
}

find_python() {
  if [ -n "${ELWAND_BUILD_PYTHON:-}" ]; then
    py_ok "$ELWAND_BUILD_PYTHON" || die "ELWAND_BUILD_PYTHON is not a Python >= 3.11: $ELWAND_BUILD_PYTHON"
    printf '%s' "$ELWAND_BUILD_PYTHON"
    return
  fi
  for candidate in python3.13 python3.12 python3.11 python3; do
    resolved=$(command -v "$candidate" 2>/dev/null || true)
    if [ -n "$resolved" ] && py_ok "$resolved"; then
      printf '%s' "$resolved"
      return
    fi
  done
  die "Python 3.11+ not found. Install it or set ELWAND_BUILD_PYTHON."
}

PY=$(find_python)
log "Python: $PY ($("$PY" --version 2>&1))"

VENV_MARKER="$VENV/.elwand-build-ready"
need_venv=0
if ! py_ok "$VENV/bin/python"; then
  need_venv=1
elif [ ! -f "$VENV_MARKER" ] || [ "$ROOT_DIR/requirements.txt" -nt "$VENV_MARKER" ] \
  || [ "$ROOT_DIR/proxy/requirements.txt" -nt "$VENV_MARKER" ]; then
  need_venv=1
fi
if [ "$need_venv" = "1" ]; then
  log "Preparing build virtualenv ($VENV)"
  if ! py_ok "$VENV/bin/python"; then
    rm -rf "$VENV"
    "$PY" -m venv "$VENV"
  fi
  "$VENV/bin/python" -m pip install --quiet --upgrade pip
  "$VENV/bin/python" -m pip install --quiet \
    -r "$ROOT_DIR/requirements.txt" \
    -r "$ROOT_DIR/proxy/requirements.txt" \
    pyinstaller
  touch "$VENV_MARKER"
fi
mkdir -p "$BUILD_DIR" "$DIST_DIR"
PYI="$VENV/bin/pyinstaller"
[ -x "$PYI" ] || die "PyInstaller not available in $VENV"

if [ "$SKIP_FRONTEND" = "0" ]; then
  command -v npm >/dev/null 2>&1 || die "npm not found; install Node.js."
  log "Installing npm dependencies and building frontend"
  npm ci --no-audit --no-fund
  npm run build
fi
[ -f "$ROOT_DIR/dist/index.html" ] || die "dist/index.html missing; build the frontend first."

# ── Icon ─────────────────────────────────────────────────────────────────
# Generated from packaging/elwand2-logo.png (Pillow in the build venv);
# regenerated whenever the logo is newer than the icons or any size is missing.
ICONS_DIR="$ROOT_DIR/packaging/icons/hicolor"
LOGO="$ROOT_DIR/packaging/elwand2-logo.png"
ICON_SIZES="16 20 22 24 32 36 40 48 64 72 96 128 192 256 512"
ICONS_STALE=0
if [ -f "$LOGO" ]; then
  for size in $ICON_SIZES; do
    icon="$ICONS_DIR/${size}x${size}/apps/elwand2.png"
    if [ ! -f "$icon" ] || [ "$LOGO" -nt "$icon" ]; then
      ICONS_STALE=1
      break
    fi
  done
fi
if [ "$ICONS_STALE" = "1" ]; then
  log "Generating app icons from packaging/elwand2-logo.png"
  "$VENV/bin/python" - "$LOGO" "$ICONS_DIR" <<'PY'
import sys
from pathlib import Path

from PIL import Image

logo = Path(sys.argv[1])
out = Path(sys.argv[2])
sizes = (16, 20, 22, 24, 32, 36, 40, 48, 64, 72, 96, 128, 192, 256, 512)
image = Image.open(logo).convert("RGBA")
for size in sizes:
    target = out / f"{size}x{size}" / "apps" / "elwand2.png"
    target.parent.mkdir(parents=True, exist_ok=True)
    image.resize((size, size), Image.LANCZOS).save(target, optimize=True)
PY
fi

log "Building frozen mitmdump"
rm -rf "$BUILD_DIR/mitmdump" "$BUILD_DIR/mitmdump-work" "$BUILD_DIR/mitmdump-spec"
"$PYI" --noconfirm --clean --onefile --name mitmdump \
  --hidden-import sqlite3 \
  --distpath "$BUILD_DIR/mitmdump" \
  --workpath "$BUILD_DIR/mitmdump-work" \
  --specpath "$BUILD_DIR/mitmdump-spec" \
  "$ROOT_DIR/proxy/mitmdump_entry.py" > "$BUILD_DIR/mitmdump-build.log" 2>&1 \
  || { tail -20 "$BUILD_DIR/mitmdump-build.log" >&2; die "mitmdump build failed"; }
[ -x "$BUILD_DIR/mitmdump/mitmdump" ] || die "mitmdump binary not produced"

log "Building Elwand 2 Linux bundle"
rm -rf "$DIST_DIR"
mkdir -p "$DIST_DIR"
ELWAND_VERSION="$VERSION" "$PYI" --noconfirm --clean \
  --distpath "$DIST_DIR" \
  --workpath "$BUILD_DIR/app-work" \
  "$ROOT_DIR/packaging/elwand2_linux.spec" > "$BUILD_DIR/app-build.log" 2>&1 \
  || { tail -30 "$BUILD_DIR/app-build.log" >&2; die "app build failed"; }
[ -x "$DIST_DIR/elwand2/elwand2" ] || die "app bundle not produced"

log "Building Debian package"
VERSION_DEB="$VERSION" "$ROOT_DIR/packaging/build_deb.sh" "$DIST_DIR/elwand2" > "$BUILD_DIR/deb-build.log" 2>&1 \
  || { tail -20 "$BUILD_DIR/deb-build.log" >&2; die "deb build failed"; }

log "Done"
ls -lh "$DIST_DIR"/*.deb
