"""Persistent shell transcript storage for the active session.

Every shell session is bound to the session directory that was active when it
connected. The transcript is stored in two complementary formats:

* ``<session>/databases/shells.dbs`` — structured SQLite archive with shell
  metadata, command inputs and streaming output chunks;
* ``<session>/workingdirectory/shells/shell_<id>.log`` — human-readable
  per-shell transcript (also visible from the Files workspace and readable by
  the agent with the normal read/grep tools).

All writes are fail-open: a transcript error must never break a live shell.
"""

from __future__ import annotations

import sqlite3
import threading
import time
from datetime import datetime
from pathlib import Path

_lock = threading.RLock()
_connections: dict[str, sqlite3.Connection] = {}
_shell_dirs: dict[int, Path] = {}
_active_commands: dict[int, int] = {}
_command_dirs: dict[int, Path] = {}

_SCHEMA = """
CREATE TABLE IF NOT EXISTS shells (
    shell_id INTEGER PRIMARY KEY,
    ip TEXT NOT NULL DEFAULT '',
    source_port INTEGER NOT NULL DEFAULT 0,
    listener_port INTEGER NOT NULL DEFAULT 0,
    type TEXT NOT NULL DEFAULT '',
    os TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    connected_at TEXT NOT NULL DEFAULT '',
    last_active TEXT NOT NULL DEFAULT '',
    closed_at TEXT,
    session_dir TEXT NOT NULL DEFAULT '',
    agent_allowed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS shell_commands (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shell_id INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'user',
    input TEXT NOT NULL DEFAULT '',
    started_at REAL NOT NULL,
    started_iso TEXT NOT NULL,
    finished_at REAL,
    finished_iso TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    output_bytes INTEGER NOT NULL DEFAULT 0,
    output_lines INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_shell_commands_shell
    ON shell_commands(shell_id, id);
CREATE TABLE IF NOT EXISTS shell_output_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shell_id INTEGER NOT NULL,
    command_id INTEGER,
    ts REAL NOT NULL,
    ts_iso TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    bytes INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_shell_output_command
    ON shell_output_chunks(command_id, id);
CREATE INDEX IF NOT EXISTS idx_shell_output_shell
    ON shell_output_chunks(shell_id, id);
"""


def _iso(ts: float | None = None) -> str:
    return datetime.fromtimestamp(ts if ts is not None else time.time()).isoformat(
        timespec="seconds"
    )


def _value_iso(value) -> str:
    if isinstance(value, datetime):
        return value.isoformat(timespec="seconds")
    return str(value or "")


def _active_session_dir() -> Path:
    try:
        from src.elwand_paths import active_session_dir

        return Path(active_session_dir())
    except Exception:
        return Path.cwd()


def _db_path(session_dir: Path) -> Path:
    return session_dir / "databases" / "shells.dbs"


def _log_path(session_dir: Path, sid: int) -> Path:
    return session_dir / "workingdirectory" / "shells" / f"shell_{sid}.log"


def _chown(path: Path) -> None:
    try:
        from src.elwand_paths import chown_to_real_user

        chown_to_real_user(str(path))
    except Exception:
        pass


def _ensure_dirs(session_dir: Path, sid: int | None = None) -> None:
    db_dir = session_dir / "databases"
    db_dir.mkdir(parents=True, exist_ok=True)
    _chown(db_dir)
    log_dir = session_dir / "workingdirectory" / "shells"
    log_dir.mkdir(parents=True, exist_ok=True)
    _chown(log_dir)
    if sid is not None:
        path = _log_path(session_dir, sid)
        if not path.exists():
            try:
                path.touch()
                _chown(path)
            except OSError:
                pass


def _conn(session_dir: Path) -> sqlite3.Connection:
    key = str(session_dir)
    conn = _connections.get(key)
    if conn is not None:
        return conn
    _ensure_dirs(session_dir)
    path = _db_path(session_dir)
    conn = sqlite3.connect(str(path), timeout=20, check_same_thread=False)
    conn.executescript(_SCHEMA)
    conn.commit()
    _connections[key] = conn
    _chown(path)
    return conn


def _append_log(session_dir: Path, sid: int, text: str) -> None:
    if not text:
        return
    _ensure_dirs(session_dir, sid)
    path = _log_path(session_dir, sid)
    try:
        with open(path, "a", encoding="utf-8", errors="replace") as handle:
            handle.write(text)
        _chown(path)
    except OSError:
        pass


def _resolve_dir(sid: int) -> Path:
    session_dir = _shell_dirs.get(sid)
    if session_dir is not None:
        return session_dir
    try:
        from . import shell_db

        session = shell_db.get_session(sid)
    except Exception:
        session = None
    if session and session.get("_session_dir"):
        session_dir = Path(str(session["_session_dir"]))
    else:
        session_dir = _active_session_dir()
    _shell_dirs[sid] = session_dir
    return session_dir


def register_shell(session) -> None:
    if not isinstance(session, dict):
        return
    try:
        sid = int(session.get("id") or 0)
    except (TypeError, ValueError):
        return
    if not sid:
        return
    try:
        session_dir = Path(
            str(session.get("_session_dir") or _active_session_dir())
        )
        now = _iso()
        with _lock:
            _shell_dirs[sid] = session_dir
            conn = _conn(session_dir)
            conn.execute(
                """
                INSERT INTO shells(
                    shell_id, ip, source_port, listener_port, type, os, status,
                    connected_at, last_active, closed_at, session_dir,
                    agent_allowed
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
                ON CONFLICT(shell_id) DO UPDATE SET
                    ip=excluded.ip,
                    source_port=excluded.source_port,
                    listener_port=excluded.listener_port,
                    type=excluded.type,
                    os=excluded.os,
                    status=excluded.status,
                    connected_at=excluded.connected_at,
                    last_active=excluded.last_active,
                    closed_at=NULL,
                    session_dir=excluded.session_dir
                """,
                (
                    sid,
                    str(session.get("ip") or ""),
                    int(session.get("source_port") or 0),
                    int(session.get("listener_port") or 0),
                    str(session.get("type") or ""),
                    str(session.get("os") or ""),
                    str(session.get("status") or ""),
                    _value_iso(session.get("connected_at") or now),
                    _value_iso(session.get("last_active") or now),
                    str(session_dir),
                    0,
                ),
            )
            conn.commit()
            _ensure_dirs(session_dir, sid)
            _append_log(
                session_dir,
                sid,
                f"[{now}] connected #{sid} {session.get('type') or 'shell'} "
                f"{session.get('ip') or '?'}:{session.get('source_port') or '?'}"
                f" (listener :{session.get('listener_port') or '?'})\n",
            )
    except Exception:
        pass


def sync_shell(session) -> None:
    if not isinstance(session, dict):
        return
    try:
        sid = int(session.get("id") or 0)
    except (TypeError, ValueError):
        return
    if not sid:
        return
    try:
        with _lock:
            session_dir = _resolve_dir(sid)
            conn = _conn(session_dir)
            conn.execute(
                """
                UPDATE shells
                   SET type=?, os=?, status=?, last_active=?
                 WHERE shell_id=?
                """,
                (
                    str(session.get("type") or ""),
                    str(session.get("os") or ""),
                    str(session.get("status") or ""),
                    _value_iso(session.get("last_active") or _iso()),
                    sid,
                ),
            )
            conn.commit()
            status = str(session.get("status") or "")
            if status and status != "connected":
                _finish_active_locked(conn, session_dir, sid, "closed")
    except Exception:
        pass


def set_agent_allowed(sid, allowed: bool) -> None:
    try:
        sid = int(sid)
    except (TypeError, ValueError):
        return
    try:
        with _lock:
            session_dir = _resolve_dir(sid)
            conn = _conn(session_dir)
            cursor = conn.execute(
                "UPDATE shells SET agent_allowed=? WHERE shell_id=?",
                (1 if allowed else 0, sid),
            )
            conn.commit()
            if cursor.rowcount:
                _append_log(
                    session_dir,
                    sid,
                    f"[{_iso()}] agent access {'ON' if allowed else 'OFF'}\n",
                )
    except Exception:
        pass


def begin_command(sid, text, source: str = "user") -> int | None:
    try:
        sid = int(sid)
    except (TypeError, ValueError):
        return None
    source = str(source or "user")
    text = str(text if text is not None else "")
    try:
        with _lock:
            session_dir = _resolve_dir(sid)
            conn = _conn(session_dir)
            previous = _active_commands.get(sid)
            if previous is not None:
                _finish_command_locked(
                    conn, session_dir, sid, previous, "finished", log=True
                )
            now = time.time()
            iso = _iso(now)
            cursor = conn.execute(
                """
                INSERT INTO shell_commands(
                    shell_id, source, input, started_at, started_iso, status
                ) VALUES (?, ?, ?, ?, ?, 'running')
                """,
                (sid, source, text, now, iso),
            )
            command_id = int(cursor.lastrowid)
            conn.commit()
            _active_commands[sid] = command_id
            _command_dirs[command_id] = session_dir
            _append_log(session_dir, sid, f"\n[{iso}] {source} $ {text}\n")
            return command_id
    except Exception:
        return None


def active_command_id(sid) -> int | None:
    try:
        key = int(sid)
    except (TypeError, ValueError):
        return None
    with _lock:
        return _active_commands.get(key)


def _finish_command_locked(
    conn: sqlite3.Connection,
    session_dir: Path,
    sid: int,
    command_id: int,
    status: str,
    *,
    log: bool = False,
) -> None:
    now = time.time()
    iso = _iso(now)
    conn.execute(
        """
        UPDATE shell_commands
           SET finished_at=?, finished_iso=?, status=?
         WHERE id=?
        """,
        (now, iso, str(status), int(command_id)),
    )
    conn.commit()
    if log:
        _append_log(session_dir, sid, f"[{iso}] [{status}]\n")


def finish_command(sid, status: str = "finished") -> None:
    try:
        sid = int(sid)
    except (TypeError, ValueError):
        return
    try:
        with _lock:
            command_id = _active_commands.pop(sid, None)
            if command_id is None:
                return
            session_dir = _command_dirs.get(command_id) or _resolve_dir(sid)
            conn = _conn(session_dir)
            _finish_command_locked(
                conn, session_dir, sid, command_id, str(status), log=True
            )
    except Exception:
        pass


def mark_interrupt(sid, source: str = "user") -> None:
    try:
        sid = int(sid)
    except (TypeError, ValueError):
        return
    try:
        with _lock:
            session_dir = _resolve_dir(sid)
            _append_log(
                session_dir,
                sid,
                f"[{_iso()}] {str(source or 'user')} ! interrupt (Ctrl+C)\n",
            )
            command_id = _active_commands.pop(sid, None)
            if command_id is not None:
                conn = _conn(session_dir)
                _finish_command_locked(
                    conn, session_dir, sid, command_id, "interrupted", log=True
                )
    except Exception:
        pass


def record_raw_input(sid, data, source: str = "user") -> None:
    try:
        sid = int(sid)
    except (TypeError, ValueError):
        return
    text = data.decode("utf-8", errors="replace") if isinstance(data, bytes) else str(data)
    if not text:
        return
    try:
        with _lock:
            session_dir = _resolve_dir(sid)
            printable = (
                text.replace("\x1b", "\\x1b")
                .replace("\r", "\\r")
                .replace("\n", "\\n")
            )
            _append_log(
                session_dir,
                sid,
                f"[{_iso()}] {str(source or 'user')} raw {printable}\n",
            )
    except Exception:
        pass


def append_output(sid, text) -> None:
    try:
        sid = int(sid)
    except (TypeError, ValueError):
        return
    if text is None:
        return
    text = str(text)
    if not text:
        return
    try:
        encoded = text.encode("utf-8", errors="replace")
        with _lock:
            session_dir = _resolve_dir(sid)
            conn = _conn(session_dir)
            now = time.time()
            command_id = _active_commands.get(sid)
            conn.execute(
                """
                INSERT INTO shell_output_chunks(
                    shell_id, command_id, ts, ts_iso, text, bytes
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (sid, command_id, now, _iso(now), text, len(encoded)),
            )
            if command_id is not None:
                conn.execute(
                    """
                    UPDATE shell_commands
                       SET output_bytes = output_bytes + ?,
                           output_lines = output_lines + ?
                     WHERE id = ?
                    """,
                    (len(encoded), text.count("\n"), command_id),
                )
            conn.commit()
            _append_log(session_dir, sid, text)
    except Exception:
        pass


def close_shell(sid) -> None:
    try:
        sid = int(sid)
    except (TypeError, ValueError):
        return
    try:
        with _lock:
            session_dir = _resolve_dir(sid)
            conn = _conn(session_dir)
            command_id = _active_commands.pop(sid, None)
            if command_id is not None:
                _finish_command_locked(
                    conn, session_dir, sid, command_id, "closed", log=True
                )
            now = _iso()
            conn.execute(
                """
                UPDATE shells
                   SET status='closed', closed_at=?, last_active=?
                 WHERE shell_id=?
                """,
                (now, now, sid),
            )
            conn.commit()
            _append_log(session_dir, sid, f"[{now}] closed\n")
    except Exception:
        pass


def get_command_output(command_id) -> str:
    """Return the complete archived output for one command (for tests/future)."""
    try:
        cid = int(command_id)
    except (TypeError, ValueError):
        return ""
    try:
        with _lock:
            session_dir = _command_dirs.get(cid)
            if session_dir is None:
                return ""
            conn = _conn(session_dir)
            rows = conn.execute(
                "SELECT text FROM shell_output_chunks WHERE command_id=? ORDER BY id",
                (cid,),
            ).fetchall()
            return "".join(str(row[0] or "") for row in rows)
    except Exception:
        return ""
