"""Claude Code's own commands for MCP servers: signing in to one, its status, and the owner's
configuration. Claude Code runs the sign-in and keeps the token; nothing here reads one, and what
a command prints is thrown away, as a sign-in's holds its address. Seen with 2.1.358.

It finds a sign-in only by the same name, URL and headers, so each call gets the definition a turn
gets (claude.config_entry), and `env` must have the turn's CLAUDE_CONFIG_DIR.
"""

from __future__ import annotations

import contextlib
import json
import os
import pty
import queue
import select
import shutil
import signal
import subprocess
import tempfile
import termios
import threading
import time
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from ..redact import redact
from .base import REFERENCE, brief, server_references
from .claude import PARENT_SESSION_ENV, config_entry
from .locate import run_cli, search_path

COMMAND_SECONDS = 60.0
# Claude Code gives a server 30 seconds (MCP_TIMEOUT); `npx` may download one first.
STATUS_SECONDS = 60.0
ASK_AGAIN_SECONDS = 0.5
WHY_CHARS = 300
CONNECTED, NEEDS_AUTH, FAILED, SKIPPED = "connected", "needs-auth", "failed", "skipped"
PENDING = "pending"

# How a sign-in ended.
DONE, CANCELLED, TIMED_OUT, NOT_DONE = "done", "cancelled", "timed_out", "not_done"


class ClaudeMcpError(Exception):
    """A command of Claude Code could not do it."""


def _environment(env: Mapping[str, str]) -> dict[str, str]:
    found = {key: value for key, value in env.items() if key not in PARENT_SESSION_ENV}
    return found | {"PATH": search_path(env.get("PATH"))}


def _run(env: Mapping[str, str], *args: str, stdin: str | None = None) -> int:
    """The exit code of `claude mcp <args>`, run where no project's servers count."""
    with tempfile.TemporaryDirectory(prefix="orch-mcp-") as cwd:
        try:
            argv = ["claude", "mcp", *args]
            return run_cli(argv, COMMAND_SECONDS, stdin, _environment(env), cwd)[0]
        except FileNotFoundError:
            raise ClaudeMcpError("Claude Code is not installed.") from None
        except (OSError, subprocess.SubprocessError) as exc:
            raise ClaudeMcpError(f"Claude Code did not answer ({type(exc).__name__}).") from None


def has(name: str, env: Mapping[str, str]) -> bool:
    """Whether the owner's Claude Code configuration has a server of this name."""
    return _run(env, "get", name) == 0


def add(name: str, entry: Mapping[str, Any], env: Mapping[str, str]) -> None:
    """Add the server to the owner's Claude Code configuration, for all their sessions."""
    definition = json.dumps(config_entry(entry))
    if _run(env, "add-json", "--scope", "user", name, "-", stdin=definition) != 0:
        raise ClaudeMcpError("Claude Code did not take the server into its configuration.")


def remove(name: str, env: Mapping[str, str]) -> None:
    """Sign out of the server, and take it out of the owner's Claude Code configuration."""
    signed_out = _run(env, "logout", name) == 0
    if _run(env, "remove", "--scope", "user", name) != 0 or not signed_out:
        raise ClaudeMcpError("Claude Code did not sign out of the server and remove it.")


def login(name: str, seconds: float, cancelled: threading.Event, env: Mapping[str, str]) -> str:
    """Run `claude mcp login` on a pseudo-terminal, without which it refuses: it opens the owner's
    browser, and ends once they have signed in there. DONE, CANCELLED, TIMED_OUT or NOT_DONE."""
    ours, theirs = pty.openpty()
    child = None
    with tempfile.TemporaryDirectory(prefix="orch-mcp-") as cwd:
        try:
            termios.tcsetwinsize(theirs, (24, 80))
            child = subprocess.Popen(
                ["claude", "mcp", "login", name],
                stdin=theirs,
                stdout=theirs,
                stderr=theirs,
                cwd=cwd,
                env=_environment(env),
                start_new_session=True,
            )
            os.close(theirs)
            theirs = -1
            deadline = time.monotonic() + seconds
            while child.poll() is None:
                if cancelled.is_set():
                    return CANCELLED
                if time.monotonic() >= deadline:
                    return TIMED_OUT
                _discard(ours)
            return DONE if child.returncode == 0 else NOT_DONE
        except FileNotFoundError:
            raise ClaudeMcpError("Claude Code is not installed.") from None
        finally:
            if child is not None:
                _end(child)
            for each in (ours, theirs):
                if each >= 0:
                    os.close(each)


def _discard(terminal: int) -> None:
    """Take what was printed, for a moment: a full terminal would block the program."""
    if not select.select([terminal], [], [], 0.2)[0]:
        return
    try:
        if os.read(terminal, 65536):
            return
    except OSError:  # it closed its end
        pass
    time.sleep(0.1)


def _end(child: subprocess.Popen[Any]) -> None:
    """End the program and what it started, unless it ended by itself."""
    for sign in (signal.SIGTERM, signal.SIGKILL):
        if child.poll() is not None:
            return
        # macOS answers EPERM for a group that has just ended.
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(child.pid, sign)
        with contextlib.suppress(subprocess.TimeoutExpired):
            child.wait(timeout=5)


def status(name: str, entry: Mapping[str, Any], env: Mapping[str, str]) -> tuple[str, str | None]:
    """(status, why) of one server, as a turn would find it: Claude Code starts with only that
    server, is asked for its status until it has one, and ends. No model is called."""
    env = _environment(env)
    missing = [each for each in server_references(entry) if each not in env]
    if missing:
        return SKIPPED, f"{', '.join(missing)} {'is' if len(missing) == 1 else 'are'} not set"
    command = entry.get("command")
    if command and not REFERENCE.search(command) and not shutil.which(command, path=env["PATH"]):
        return FAILED, f"{command} is not installed"
    with tempfile.TemporaryDirectory(prefix="orch-mcp-") as cwd:
        config = Path(cwd, "mcp.json")
        config.write_text(json.dumps({"mcpServers": {name: config_entry(entry)}}))
        config.chmod(0o600)
        argv = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json"]
        argv += ["--verbose", "--strict-mcp-config", "--mcp-config", str(config)]
        argv += ["--setting-sources", "project,local", "--no-session-persistence"]
        try:
            child = subprocess.Popen(
                argv,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                errors="replace",
                cwd=cwd,
                env=env,
                start_new_session=True,
            )
        except FileNotFoundError:
            return FAILED, "Claude Code is not installed"
        try:
            found, why = _ask(child, name)
        finally:
            _end(child)
            for pipe in (child.stdin, child.stdout):
                with contextlib.suppress(OSError):
                    if pipe:
                        pipe.close()
    return found, _told(why, entry, env)


def _ask(child: subprocess.Popen[str], name: str) -> tuple[str, str | None]:
    assert child.stdin and child.stdout
    lines: queue.Queue[str | None] = queue.Queue()
    out = child.stdout

    def read() -> None:
        with contextlib.suppress(OSError, ValueError):  # closed under it, at the end
            for line in out:
                lines.put(line)
        lines.put(None)

    threading.Thread(target=read, daemon=True).start()

    def send(number: int, subtype: str) -> None:
        request = {"type": "control_request", "request_id": f"orch-{number}"}
        line = json.dumps({**request, "request": {"subtype": subtype}})
        child.stdin.write(line + "\n")
        child.stdin.flush()

    deadline, number = time.monotonic() + STATUS_SECONDS, 1
    try:
        send(0, "initialize")
        send(number, "mcp_status")
        while (left := deadline - time.monotonic()) > 0:
            line = lines.get(timeout=left)
            if line is None:
                break
            server = _server(line, f"orch-{number}", name)
            if server is None:
                continue
            found = server.get("status")
            if found != PENDING:
                known = found in (CONNECTED, NEEDS_AUTH)
                return (found, None) if known else (FAILED, server.get("error") or str(found))
            time.sleep(ASK_AGAIN_SECONDS)
            number += 1
            send(number, "mcp_status")
    except queue.Empty:
        pass
    except OSError:  # it is gone
        return FAILED, "Claude Code ended without saying"
    if time.monotonic() >= deadline:
        return FAILED, f"no answer in {STATUS_SECONDS:g} seconds"
    return FAILED, "Claude Code ended without saying"


def _server(line: str, request: str, name: str) -> dict[str, Any] | None:
    """The server's entry in the answer to `request`; None: the line is something else."""
    try:
        response = json.loads(line)["response"]
        if response["request_id"] != request:
            return None
        servers = (response.get("response") or {}).get("mcpServers") or []
        return next((each for each in servers if each["name"] == name), {"status": "not listed"})
    except ValueError, KeyError, TypeError, AttributeError:
        return None


def _told(why: Any, entry: Mapping[str, Any], env: Mapping[str, str]) -> str | None:
    """The reason in one line, without the value of any variable the server uses."""
    if not why:
        return None
    text = str(why)
    for value in filter(None, (env.get(each) for each in server_references(entry))):
        text = text.replace(value, "…")
    return brief(redact(text), WHY_CHARS)
