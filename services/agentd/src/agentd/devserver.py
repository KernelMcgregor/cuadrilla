"""Dev server processes: a free port, the process in a group of its own, and the record of
the running ones in `run/devservers.json`, shared by every process of the service."""

from __future__ import annotations

import contextlib
import fcntl
import json
import os
import signal
import socket
import subprocess
import threading
import time
from collections.abc import Iterator
from pathlib import Path

from . import config

STOP_GRACE_SECONDS = 5.0
CONNECT_TIMEOUT = 0.2
TURN_ENV = "ORCH_TURN"  # runner.TURN_ENV: a turn's end kills the processes that carry it


class DevServerError(Exception):
    """A port that is taken, a command that cannot start."""


def registry_path() -> Path:
    return config.runtime_dir() / "devservers.json"


@contextlib.contextmanager
def registry() -> Iterator[list[dict]]:
    """The running dev servers (those whose process is gone are dropped), under a lock held
    until the block ends; changes to the list are saved then."""
    path = registry_path()
    with open(path.with_name(f"{path.name}.lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            entries = json.loads(path.read_text())
        except OSError, ValueError:
            entries = []
        entries = [entry for entry in entries if _group_alive(entry.get("pid"))]
        yield entries
        temp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
        temp.write_text(json.dumps(entries, indent=1))
        temp.replace(path)


def listened_on(port: int) -> bool:
    """Whether a program accepts connections on `port` of the loopback addresses (as
    gui.window.listened_on: a bind alone can succeed beside a wildcard listener on macOS)."""
    for family, host in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
        try:
            with socket.socket(family, socket.SOCK_STREAM) as probe:
                probe.settimeout(CONNECT_TIMEOUT)
                if probe.connect_ex((host, port)) == 0:
                    return True
        except OSError:  # no IPv6 here, and the like
            continue
    return False


def _bindable(port: int) -> bool:
    with socket.socket() as probe:
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def pick_port(preferred: int | None, taken: set[int], auto: bool) -> int:
    """`preferred` when no dev server holds it and nothing listens there; else, with `auto`
    (or without a preferred port), a free one."""
    if preferred and preferred not in taken and not listened_on(preferred) and _bindable(preferred):
        return preferred
    if preferred and not auto:
        raise DevServerError(f"port {preferred} is in use (set autoPort to take another)")
    while True:
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        if port not in taken:
            return port


def spawn(argv: list[str], cwd: Path, env: dict[str, str], log: Path) -> int:
    """Start a dev server in a session of its own, outside any turn. Returns its pid."""
    environ = {key: value for key, value in os.environ.items() if key != TURN_ENV}
    with open(log, "w") as out:
        try:
            proc = subprocess.Popen(
                argv,
                cwd=cwd,
                env={**environ, **env},
                stdin=subprocess.DEVNULL,
                stdout=out,
                stderr=out,
                start_new_session=True,  # survives the caller; also makes a killable group
            )
        except OSError as exc:
            raise DevServerError(f"cannot start {argv[0]}: {exc}") from None
    # Reap it if this process outlives it, so a dead server is not a zombie that looks alive.
    threading.Thread(target=proc.wait, daemon=True).start()
    return proc.pid


def stop(pid: int, grace: float = STOP_GRACE_SECONDS) -> None:
    """SIGTERM the server's process group, and SIGKILL what is left of it after `grace`."""
    _signal(pid, signal.SIGTERM)
    deadline = time.monotonic() + grace
    while _group_alive(pid) and time.monotonic() < deadline:
        time.sleep(0.05)
    _signal(pid, signal.SIGKILL)


def _signal(pid: int, sig: int) -> None:
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(pid, sig)


def _group_alive(pid: object) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.killpg(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True
