#!/usr/bin/env sh
# Start the Elwand 2 API/UI server (development).
#
# Interpreter lookup order:
#   1. $ELWAND_PYTHON
#   2. a local .venv / .venv-build in the repository
#   3. the pipx virtualenv of Elwand (Linux ~/.local/share/pipx, older pipx ~/.local/pipx)
#   4. python3.13, python3.12, python3.11 or python3 on PATH (must be >= 3.11)
set -eu
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

py_ok() {
  [ -x "$1" ] || return 1
  "$1" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null
}

PY="${ELWAND_PYTHON:-}"
if [ -z "$PY" ]; then
  for candidate in \
    "$DIR/../.venv/bin/python" \
    "$DIR/../.venv-build/bin/python" \
    "$HOME/.local/share/pipx/venvs/elwand/bin/python" \
    "$HOME/.local/pipx/venvs/elwand/bin/python"; do
    if py_ok "$candidate"; then
      PY="$candidate"
      break
    fi
  done
fi

if [ -z "$PY" ] && [ -n "${SUDO_USER:-}" ]; then
  SUDO_HOME=$(getent passwd "$SUDO_USER" 2>/dev/null | cut -d: -f6 || true)
  if [ -n "$SUDO_HOME" ]; then
    for candidate in \
      "$SUDO_HOME/.local/share/pipx/venvs/elwand/bin/python" \
      "$SUDO_HOME/.local/pipx/venvs/elwand/bin/python"; do
      if py_ok "$candidate"; then
        PY="$candidate"
        break
      fi
    done
  fi
fi

if [ -z "$PY" ]; then
  for candidate in python3.13 python3.12 python3.11 python3; do
    resolved=$(command -v "$candidate" 2>/dev/null || true)
    if [ -n "$resolved" ] && py_ok "$resolved"; then
      PY="$resolved"
      break
    fi
  done
fi

if [ -z "$PY" ]; then
  echo "Elwand 2 needs Python 3.11+. Install one (e.g. via Homebrew) or set ELWAND_PYTHON." >&2
  exit 1
fi

exec "$PY" "$DIR/session_server.py" "$@"
