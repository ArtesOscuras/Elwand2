"""Per-shell permission flags for the Elwand agent.

Kept in the headless shells package so the HTTP bridge and agent tools do not
need to import the Tk UI modules just to check or toggle access.
"""

from __future__ import annotations

import threading

_lock = threading.RLock()
_agent_allowed: set[int] = set()


def is_agent_allowed(sid) -> bool:
    try:
        key = int(sid)
    except (TypeError, ValueError):
        return False
    with _lock:
        return key in _agent_allowed


def _sync(sid: int, allowed: bool) -> None:
    try:
        from . import transcript

        transcript.set_agent_allowed(sid, allowed)
    except Exception:
        pass


def toggle_agent_shell(sid) -> bool:
    key = int(sid)
    with _lock:
        if key in _agent_allowed:
            _agent_allowed.discard(key)
            allowed = False
        else:
            _agent_allowed.add(key)
            allowed = True
    _sync(key, allowed)
    return allowed


def enable_default_agent_access(sid) -> None:
    from src import settings

    if settings.get("agent_default_shell_access", False):
        key = int(sid)
        with _lock:
            _agent_allowed.add(key)
        _sync(key, True)


def discard_agent_access(sid) -> None:
    try:
        key = int(sid)
    except (TypeError, ValueError):
        return
    with _lock:
        _agent_allowed.discard(key)
    _sync(key, False)


def enabled_shell_ids() -> set[int]:
    with _lock:
        return set(_agent_allowed)
