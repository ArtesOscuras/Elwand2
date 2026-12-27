"""Shell session bridge for the React UI.

Wraps the original Elwand shell engine (``src.shells.shell_db`` and the
``ShellListener`` service used by :mod:`service_manager`) and mirrors the
behaviour of the Tk ``ShellDetailView``:

* sessions are listed from ``shell_db`` (reverse shells received by the
  listener as well as SSH/SFTP/FTP/WinRM sessions created by the agent);
* output is drained from the session ring buffer in the same segments the Tk
  view consumes (``text`` + ``auto`` flag), with the 0.4 s Ctrl+C discard
  window handled while polling;
* commands go through ``send_command`` and raw keystrokes (Ctrl+C) through
  ``send_raw``, exactly like the original view;
* per-shell agent access uses ``src.gui.views.shell_list`` because the
  original ``shell_exec`` / ``shell_wait`` tools check that same set.
"""

from __future__ import annotations

import time
from datetime import datetime

try:
    from elwand_source import SOURCE  # noqa: F401 - inserts the engine path
except ImportError:
    pass


def _db():
    from src.shells import shell_db

    return shell_db


def _shell_list():
    # Imported lazily: the original module pulls in the Tk view package.
    from src.gui.views import shell_list

    return shell_list


def _iso(value) -> str:
    if isinstance(value, datetime):
        return value.isoformat(timespec="seconds")
    return str(value or "")


def _prompt_for(shell_type: str) -> str:
    # Same local prompts as ShellDetailView/ReverseShellDetailView.__init__:
    # reverse shells use a single space because the remote prompt is already
    # in the output stream.
    if "revers" in shell_type.lower():
        return " "
    if shell_type == "FTP":
        return "ftp> "
    if shell_type == "SFTP":
        return "sftp> "
    if shell_type == "WINRM":
        return "PS> "
    return "$ "


def _raw_capable(shell_type: str) -> bool:
    return shell_type == "SSH" or (
        "revers" in shell_type.lower() and "windows" not in shell_type.lower()
    )


def serialize(session) -> dict | None:
    if not session:
        return None
    sid = session["id"]
    try:
        agent_allowed = bool(_shell_list().is_agent_allowed(sid))
    except Exception:
        agent_allowed = False
    shell_type = str(session.get("type") or "shell")
    return {
        "id": sid,
        "ip": str(session.get("ip") or ""),
        "source_port": int(session.get("source_port") or 0),
        "listener_port": int(session.get("listener_port") or 0),
        "connected_at": _iso(session.get("connected_at")),
        "last_active": _iso(session.get("last_active")),
        "status": str(session.get("status") or ""),
        "type": shell_type,
        "os": str(session.get("os") or ""),
        "active": bool(session.get("active")),
        "connected": session.get("status") == "connected",
        "agent_allowed": agent_allowed,
        "truncated": bool(session.get("_truncated")),
        "buffer_chars": _db().buffer_chars(sid),
        "prompt": _prompt_for(shell_type),
        "raw_capable": _raw_capable(shell_type),
    }


def list_shells() -> list[dict]:
    return [serialize(item) for item in _db().get_all() if item]


def _require(sid: int):
    session = _db().get_session(sid)
    if not session:
        raise FileNotFoundError(f"Shell session #{sid} not found.")
    return session


def drain_output(sid: int, max_chars: int = 50_000) -> dict:
    db = _db()
    sid = int(sid)
    session = _require(sid)
    # ShellDetailView._poll: after Ctrl+C the view discards pending output
    # until the remote has been quiet for 0.4 s.
    if session.get("_discard") and time.time() - session.get("_discard_last", 0) > 0.4:
        db.stop_discard(sid)
    agent_cmd = db.pop_agent_touch(sid)
    segments = db.drain_output(sid, max_chars=max_chars)
    return {
        "ok": True,
        "shell": serialize(session),
        "segments": [
            {"text": text, "auto": bool(auto)} for text, auto in segments
        ],
        "agent_cmd": agent_cmd if isinstance(agent_cmd, str) else "",
        "buffer_chars": db.buffer_chars(sid),
    }


def send(
    sid: int,
    data: str = "",
    mode: str = "command",
    rows: int | None = None,
    cols: int | None = None,
) -> dict:
    db = _db()
    from src.shells import send_command, send_raw

    sid = int(sid)
    session = _require(sid)
    if session.get("status") != "connected":
        return {
            "ok": False,
            "error": f"Shell #{sid} is not connected.",
            "shell": serialize(session),
        }

    ok = False
    if mode == "command":
        ok = send_command(sid, str(data or ""))
    elif mode == "raw":
        ok = send_raw(sid, str(data or ""))
    elif mode == "interrupt":
        # Same as ShellDetailView._on_ctrl_c in line mode.
        db.start_discard(sid)
        ok = send_raw(sid, "\x03")
    elif mode == "resize":
        if _raw_capable(str(session.get("type") or "")):
            try:
                r = max(5, min(200, int(rows or 50)))
                c = max(20, min(500, int(cols or 120)))
            except (TypeError, ValueError):
                r, c = 50, 120
            ok = send_command(sid, f"stty rows {r} cols {c}", auto=True)
        else:
            ok = True
    else:
        raise ValueError(f"Unknown shell input mode: {mode}")
    return {
        "ok": bool(ok),
        "error": "" if ok else f"Could not send to shell #{sid}.",
        "shell": serialize(session),
    }


def set_agent_access(sid: int, enabled=None) -> dict:
    sid = int(sid)
    _require(sid)
    shells = _shell_list()
    allowed = bool(shells.is_agent_allowed(sid))
    if enabled is None:
        allowed = bool(shells.toggle_agent_shell(sid))
    elif bool(enabled) != allowed:
        allowed = bool(shells.toggle_agent_shell(sid))
    return {"ok": True, "id": sid, "agent_allowed": allowed}


def close(sid: int) -> dict:
    sid = int(sid)
    _require(sid)
    _db().close_session(sid)
    try:
        _shell_list()._agent_allowed.discard(sid)
    except Exception:
        pass
    return {"ok": True, "shells": list_shells()}
