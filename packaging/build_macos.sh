#!/usr/bin/env bash
# Build the Elwand 2 macOS app bundle and DMG (Apple Silicon by default).
#
# Usage:
#   packaging/build_macos.sh [--skip-frontend]
#
# Artifacts:
#   dist-macos/Elwand 2.app
#   dist-macos/Elwand2-<version>-macOS-<arch>.dmg
#   dist-macos/SHA256SUMS
#
# Requirements: macOS, Xcode command line tools, Node.js + npm, and a Python
# >= 3.11 interpreter (Homebrew python3.13 recommended; override with
# ELWAND_BUILD_PYTHON). PyInstaller, application deps and the proxy runtime are
# installed into .venv-build on first run.
set -euo pipefail

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT_DIR"

VERSION="${ELWAND_VERSION:-0.1.4}"
ARCH="${ELWAND_MACOS_ARCH:-$(uname -m)}"
APP_NAME="Elwand 2"
VENV="$ROOT_DIR/.venv-build"
BUILD_DIR="$ROOT_DIR/build/macos"
DIST_DIR="$ROOT_DIR/dist-macos"
SKIP_FRONTEND=0
if [ "${1:-}" = "--skip-frontend" ]; then
  SKIP_FRONTEND=1
fi

log() { printf '\033[1;36m[build-macos]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[build-macos]\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || die "This script only builds on macOS."

# ── Python (>= 3.11) for the build virtualenv ────────────────────────────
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
  for candidate in python3.13 python3.12 python3.11; do
    resolved=$(command -v "$candidate" 2>/dev/null || true)
    if [ -n "$resolved" ] && py_ok "$resolved"; then
      printf '%s' "$resolved"
      return
    fi
  done
  die "Python 3.11+ not found. Install it (e.g. brew install python@3.13) or set ELWAND_BUILD_PYTHON."
}

PY=$(find_python)
log "Python: $PY ($("$PY" --version 2>&1))"

# ── Build virtualenv ─────────────────────────────────────────────────────
VENV_MARKER="$VENV/.elwand-build-ready"
need_venv=0
if ! py_ok "$VENV/bin/python"; then
  need_venv=1
elif [ ! -f "$VENV_MARKER" ] || [ "$ROOT_DIR/requirements.txt" -nt "$VENV_MARKER" ] \
  || [ "$ROOT_DIR/proxy/requirements.txt" -nt "$VENV_MARKER" ]; then
  need_venv=1
fi
if [ "$need_venv" = "1" ]; then
  log "Preparing build virtualenv (.venv-build)"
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

# ── Frontend ─────────────────────────────────────────────────────────────
if [ "$SKIP_FRONTEND" = "0" ]; then
  command -v npm >/dev/null 2>&1 || die "npm not found; install Node.js."
  log "Installing npm dependencies and building frontend"
  npm ci --no-audit --no-fund
  npm run build
fi
[ -f "$ROOT_DIR/dist/index.html" ] || die "dist/index.html missing; build the frontend first."

# ── Icon ─────────────────────────────────────────────────────────────────
# Generated from packaging/elwand2-logo.png (Pillow in the build venv +
# macOS iconutil); regenerated whenever the logo is newer than the .icns.
ICON="$ROOT_DIR/packaging/elwand2.icns"
LOGO="$ROOT_DIR/packaging/elwand2-logo.png"
if [ -f "$LOGO" ] && { [ ! -f "$ICON" ] || [ "$LOGO" -nt "$ICON" ]; }; then
  log "Generating app icon from packaging/elwand2-logo.png"
  ICONSET="$BUILD_DIR/icon.iconset"
  rm -rf "$ICONSET" && mkdir -p "$ICONSET"
  "$VENV/bin/python" - "$LOGO" "$ICONSET" <<'PY'
import sys
from pathlib import Path

from PIL import Image

logo = Path(sys.argv[1])
out = Path(sys.argv[2])
image = Image.open(logo).convert("RGBA")
sizes = {
    "16x16": 16, "16x16@2x": 32,
    "32x32": 32, "32x32@2x": 64,
    "128x128": 128, "128x128@2x": 256,
    "256x256": 256, "256x256@2x": 512,
    "512x512": 512, "512x512@2x": 1024,
}
for name, size in sizes.items():
    image.resize((size, size), Image.LANCZOS).save(out / f"icon_{name}.png")
PY
  iconutil -c icns "$ICONSET" -o "$ICON"
fi

# ── Frozen mitmdump (traffic proxy) ──────────────────────────────────────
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

# ── Frozen Elwand 2 app bundle ───────────────────────────────────────────
log "Building Elwand 2.app"
rm -rf "$DIST_DIR"
mkdir -p "$DIST_DIR"
ELWAND_VERSION="$VERSION" "$PYI" --noconfirm --clean \
  --distpath "$DIST_DIR" \
  --workpath "$BUILD_DIR/app-work" \
  "$ROOT_DIR/packaging/elwand2_macos.spec" > "$BUILD_DIR/app-build.log" 2>&1 \
  || { tail -30 "$BUILD_DIR/app-build.log" >&2; die "app build failed"; }
APP="$DIST_DIR/$APP_NAME.app"
[ -d "$APP" ] || die "app bundle not produced"

log "Verifying ad-hoc signature"
codesign --verify --deep --strict "$APP" || die "codesign verification failed"

# ── DMG ──────────────────────────────────────────────────────────────────
DMG_NAME="Elwand2-${VERSION}-macOS-${ARCH}.dmg"
DMG="$DIST_DIR/$DMG_NAME"
STAGE="$BUILD_DIR/dmg-stage"
log "Creating $DMG_NAME"
rm -rf "$STAGE" && mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/$APP_NAME.app"
ln -s /Applications "$STAGE/Applications"
hdiutil create -volname "Elwand 2" -srcfolder "$STAGE" -ov -format UDZO \
  "$DMG" > "$BUILD_DIR/hdiutil.log" 2>&1 \
  || { tail -10 "$BUILD_DIR/hdiutil.log" >&2; die "hdiutil failed"; }

(cd "$DIST_DIR" && shasum -a 256 "$DMG_NAME" > SHA256SUMS)
log "Done"
ls -lh "$APP" "$DMG" "$DIST_DIR/SHA256SUMS" 2>/dev/null || true
cat "$DIST_DIR/SHA256SUMS"
