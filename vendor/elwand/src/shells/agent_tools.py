"""Headless implementation of the unified ``shell`` agent tool.

Actions: ``list``, ``exec``, ``wait``, ``interrupt`` and ``close``.
All traffic is recorded by :mod:`src.shells.transcript`; model-visible output is
bounded (head + tail preview) so large command output never floods the LLM
context.
"""

from __future__ import annotations

import re
import time

from . import shell_db, agent_access, transcript
from .listener import send_command, send_raw

SHELL_PREVIEW_CHARS = 5000
_SHELL_HEAD_CHARS = 3000
_SHELL_TAIL_CHARS = 2000
_PROMPT_RE = re.compile(r"(?:^|\n)[^\n]*[$#>]\s*$")
_PASSWORD_RE = re.compile(r"(?i)(?:password|passphrase).*[:：]")
_OSC_RE = re.compile(r"\x1b\][^\x07]*\x07")
_CSI_RE = re.compile(r"\x1b\[[?0-9;]*[a-zA-Z]")


def _clean_output(value: str) -> str:
    clean = _OSC_RE.sub("", str(value or ""))
    return _CSI_RE.sub("", clean)


def _preview(sid: int, command_id: int | None, text: str) -> str:
    total = len(text)
    if total <= SHELL_PREVIEW_CHARS:
        return text
    lines = text.count("\n") + (1 if text and not text.endswith("\n") else 0)
    head = text[:_SHELL_HEAD_CHARS]
    tail = text[-_SHELL_TAIL_CHARS:]
    where = f"shells/shell_{sid}.log"
    if command_id is not None:
        where += f" (command #{command_id})"
    marker = (
        f"\n\n[... output truncated: {total} chars, {lines} lines. "
        f"Full transcript: {where}; use read/grep on that file to inspect it ...]\n\n"
    )
    return head + marker + tail


def _format(
    sid: int,
    command: str,
    combined: str,
    note: str,
    command_id: int | None = None,
) -> str:
    prefix = f"Shell #{sid} [{command[:80]}]: "
    clean = _clean_output(combined)
    if not clean:
        return f"{prefix}{note}"
    return f"{prefix}{note}\n{_preview(sid, command_id, clean)}"


def _prefix_wait(sid: int) -> str:
    return f"Shell #{sid}: "


def _format_wait(
    sid: int,
    combined: str,
    note: str,
    command_id: int | None = None,
) -> str:
    prefix = _prefix_wait(sid)
    clean = _clean_output(combined)
    if not clean:
        return f"{prefix}{note}"
    return f"{prefix}{note}\n{_preview(sid, command_id, clean)}"


def _sid_from_args(args: dict) -> tuple[int, str]:
    raw = args.get("shell_id")
    if raw in (None, ""):
        return 0, "Missing shell_id."
    try:
        sid = int(raw)
    except (TypeError, ValueError):
        return 0, f"Invalid shell_id: {raw}"
    if sid <= 0:
        return 0, "Missing shell_id."
    return sid, ""


def _require_shell(sid: int):
    session = shell_db.get_session(sid)
    if not session:
        return None, f"Shell session #{sid} not found."
    return session, ""


def _require_connected(sid: int):
    session, error = _require_shell(sid)
    if not session:
        return None, error
    if session.get("status") != "connected":
        return None, (
            f"Shell #{sid} is not connected (status: {session.get('status', '?')})."
        )
    return session, ""


def _require_access(sid: int) -> str:
    if not agent_access.is_agent_allowed(sid):
        return (
            f"Agent access is disabled for shell #{sid}. "
            "Ask the user to enable Agent: ON in the Shells window first."
        )
    return ""


def _action_list(args: dict, ctx=None) -> str:
    sessions = shell_db.get_all()
    if not sessions:
        return "No active shell sessions."
    lines = [f"Shell sessions ({len(sessions)}):"]
    for session in sessions:
        sid = session["id"]
        shell_type = session.get("type", "?")
        status = session.get("status", "?")
        ip = session.get("ip", "?")
        port = session.get("source_port", "?")
        lport = session.get("listener_port", 0)
        shell_os = session.get("os", "")
        access = "ON" if agent_access.is_agent_allowed(sid) else "OFF"
        flags = []
        if session.get("active"):
            flags.append("active")
        if shell_os:
            flags.append(shell_os)
        line = f"  #{sid} [{shell_type}] {status} {ip}:{port} agent={access}"
        if lport:
            line += f" (listener: {lport})"
        if flags:
            line += f" ({', '.join(flags)})"
        connected_at = session.get("connected_at")
        last_active = session.get("last_active")
        if connected_at:
            line += f" connected: {connected_at.isoformat()}"
        if last_active:
            line += f" last: {last_active.isoformat()}"
        lines.append(line)
    return "\n".join(lines)


def _action_exec(args: dict, ctx=None) -> str:
    sid, error = _sid_from_args(args)
    if error:
        return error
    command = str(args.get("command") or "")
    if not command.strip():
        return "Error: command is required for shell action 'exec'."
    session, error = _require_connected(sid)
    if not session:
        return error
    error = _require_access(sid)
    if error:
        return error

    shell_db.enable_agent_buffer(sid)
    shell_db.drain_agent_output(sid)
    shell_db.touch_agent(sid, command)
    if not send_command(sid, command, source="agent"):
        transcript.finish_command(sid, "error")
        return f"Failed to send command to shell #{sid}."
    command_id = transcript.active_command_id(sid)
    prefix = f"Shell #{sid} [{command[:80]}]: "
    all_out: list[str] = []
    stop_event = getattr(ctx, "_agent_stop_event", None) if ctx is not None else None
    for _ in range(20):
        if stop_event is not None and stop_event.is_set():
            send_raw(sid, "\x03", source="agent")
            time.sleep(0.3)
            out = shell_db.drain_agent_output(sid)
            if out:
                all_out.append(out)
            combined = "".join(all_out)
            transcript.finish_command(sid, "interrupted")
            if combined:
                return _format(sid, command, combined, "stopped by user", command_id)
            return f"{prefix}stopped by user before output arrived"
        time.sleep(0.1)
        out = shell_db.drain_agent_output(sid)
        if out:
            all_out.append(out)
    if not all_out:
        return (
            f"{prefix}no immediate output [running] -- "
            f"use shell(action=\"wait\", shell_id={sid}) for more output or "
            f"shell(action=\"interrupt\", shell_id={sid}) to stop it"
        )
    combined = "".join(all_out)
    clean = _clean_output(combined)
    if _PASSWORD_RE.search(clean):
        send_raw(sid, "\x03", source="agent")
        time.sleep(0.5)
        out = shell_db.drain_agent_output(sid)
        if out:
            all_out.append(out)
        combined = "".join(all_out)
        transcript.finish_command(sid, "interrupted")
        return _format(
            sid,
            command,
            combined,
            "password prompt detected, interrupted",
            command_id,
        )
    if _PROMPT_RE.search(clean):
        transcript.finish_command(sid, "finished")
        return _format(sid, command, combined, "[finished]", command_id)
    return _format(
        sid,
        command,
        combined,
        f"[running] -- use shell(action=\"wait\", shell_id={sid}) for more "
        f"output, shell(action=\"interrupt\", shell_id={sid}) to stop it",
        command_id,
    )


def _action_wait(args: dict, ctx=None) -> str:
    sid, error = _sid_from_args(args)
    if error:
        return error
    session, error = _require_connected(sid)
    if not session:
        return error
    error = _require_access(sid)
    if error:
        return error
    shell_db.enable_agent_buffer(sid)
    command_id = transcript.active_command_id(sid)
    all_out: list[str] = []
    stale = 0
    stop_event = getattr(ctx, "_agent_stop_event", None) if ctx is not None else None
    for _ in range(100):
        if stop_event is not None and stop_event.is_set():
            send_raw(sid, "\x03", source="agent")
            time.sleep(0.3)
            out = shell_db.drain_agent_output(sid)
            if out:
                all_out.append(out)
            combined = "".join(all_out)
            transcript.finish_command(sid, "interrupted")
            if combined:
                return _format_wait(sid, combined, "stopped by user", command_id)
            return f"{_prefix_wait(sid)}stopped by user, no output"
        time.sleep(0.1)
        out = shell_db.drain_agent_output(sid)
        if out:
            all_out.append(out)
            stale = 0
        else:
            stale += 1
        if all_out:
            combined = "".join(all_out)
            clean = _clean_output(combined)
            if _PROMPT_RE.search(clean):
                transcript.finish_command(sid, "finished")
                return _format_wait(sid, combined, "[finished]", command_id)
        if stale > 20:
            if all_out:
                combined = "".join(all_out)
                return _format_wait(
                    sid,
                    combined,
                    "[paused] -- output stopped, may be waiting for input or finished",
                    command_id,
                )
            return (
                f"{_prefix_wait(sid)}[idle] -- no output, no command may be running"
            )
    combined = "".join(all_out)
    if combined:
        return _format_wait(sid, combined, "[running]", command_id)
    return f"{_prefix_wait(sid)}[running] still no output after 10s"


def _action_interrupt(args: dict, ctx=None) -> str:
    sid, error = _sid_from_args(args)
    if error:
        return error
    session, error = _require_connected(sid)
    if not session:
        return error
    error = _require_access(sid)
    if error:
        return error
    shell_db.enable_agent_buffer(sid)
    command_id = transcript.active_command_id(sid)
    send_raw(sid, "\x03", source="agent")
    transcript.finish_command(sid, "interrupted")
    all_out: list[str] = []
    stop_event = getattr(ctx, "_agent_stop_event", None) if ctx is not None else None
    for _ in range(20):
        time.sleep(0.1)
        if stop_event is not None and stop_event.is_set():
            out = shell_db.drain_agent_output(sid)
            if out:
                all_out.append(out)
            combined = "".join(all_out)
            if combined:
                return _format_wait(
                    sid, combined, "interrupted, also stopped by user", command_id
                )
            return f"{_prefix_wait(sid)}interrupted, also stopped by user"
        out = shell_db.drain_agent_output(sid)
        if out:
            all_out.append(out)
        combined = "".join(all_out)
        if combined:
            clean = _clean_output(combined)
            if _PROMPT_RE.search(clean):
                return _format_wait(sid, combined, "[interrupted]", command_id)
    combined = "".join(all_out)
    if combined:
        return _format_wait(sid, combined, "[interrupted]", command_id)
    return f"{_prefix_wait(sid)}[interrupted] no output after Ctrl+C"


def _action_close(args: dict, ctx=None) -> str:
    sid, error = _sid_from_args(args)
    if error:
        return error
    session, error = _require_shell(sid)
    if not session:
        return error
    error = _require_access(sid)
    if error:
        return error
    shell_db.close_session(sid)
    agent_access.discard_agent_access(sid)
    return f"Shell #{sid} closed and removed from the session."


def shell_tool(args: dict, ctx=None) -> str:
    if not isinstance(args, dict):
        args = {}
    action = str(args.get("action") or "").strip().lower()
    if action == "list":
        return _action_list(args, ctx)
    if action == "exec":
        return _action_exec(args, ctx)
    if action == "wait":
        return _action_wait(args, ctx)
    if action == "interrupt":
        return _action_interrupt(args, ctx)
    if action == "close":
        return _action_close(args, ctx)
    return (
        f"Unknown shell action: {action or '(missing)'}. "
        "Use list, exec, wait, interrupt or close."
    )
