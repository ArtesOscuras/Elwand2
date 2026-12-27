#!/usr/bin/env sh
# Create .venv-proxy with mitmproxy (needs Python >= 3.12).
#
# Interpreter lookup order:
#   1. $PYTHON
#   2. an existing .venv-proxy interpreter (reused when valid)
#   3. python3.13, python3.12, python3.14 or python3 on PATH (must be >= 3.12)
#      (the macOS system python3 is 3.9 and is skipped)
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
VENV="$DIR/.venv-proxy"

py_ok() {
  [ -x "$1" ] || return 1
  "$1" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 12) else 1)' 2>/dev/null
}

PY="${PYTHON:-}"
if [ -z "$PY" ] && py_ok "$VENV/bin/python"; then
  PY="$VENV/bin/python"
fi
if [ -z "$PY" ]; then
  for candidate in python3.13 python3.12 python3.14 python3; do
    resolved=$(command -v "$candidate" 2>/dev/null || true)
    if [ -n "$resolved" ] && py_ok "$resolved"; then
      PY="$resolved"
      break
    fi
  done
fi
if [ -z "$PY" ]; then
  echo "mitmproxy needs Python 3.12+. Install one (e.g. via Homebrew) or set PYTHON." >&2
  exit 1
fi

if ! py_ok "$VENV/bin/python"; then
  rm -rf "$VENV"
  "$PY" -m venv "$VENV"
fi
"$VENV/bin/pip" install --upgrade pip
"$VENV/bin/pip" install -r "$DIR/proxy/requirements.txt"
echo "Proxy runtime ready: $VENV/bin/mitmdump"
