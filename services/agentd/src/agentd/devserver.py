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
from collections.abc import Iterable, Iterator
from pathlib import Path

from . import config

STOP_GRACE_SECONDS = 5.0
CONNECT_TIMEOUT = 0.2
PROC = Path("/proc")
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
        entries = [
            entry
            for entry in entries
            if alive(entry.get("pid"), entry.get("since"), entry.get("mark"))
        ]
        try:
            yield entries
        finally:  # also what a failing block changed: a server it stopped is gone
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


def is_free(port: int) -> bool:
    """Whether a server could take `port` now."""
    return not listened_on(port) and _bindable(port)


def _bindable(port: int) -> bool:
    with socket.socket() as probe:
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def pick_port(preferred: int | None, taken: set[int], auto: bool, own: Iterable[int] = ()) -> int:
    """`preferred` when no dev server holds it and nothing listens there; else, with `auto`
    (or without a preferred port), a free one: of `own`, the chat's ports, while there is one."""
    if preferred and preferred not in taken and is_free(preferred):
        return preferred
    if preferred and not auto:
        raise DevServerError(f"port {preferred} is in use (set autoPort to take another)")
    for port in own:
        if port not in taken and is_free(port):
            return port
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


def started_at(pid: int) -> str:
    """When the process `pid` started, as ps shows it; "" when there is none. With the pid,
    it tells the server apart from a later process that got the same pid, where there is no
    `start_mark`."""
    try:
        done = subprocess.run(
            ["ps", "-o", "lstart=", "-p", str(pid)], capture_output=True, text=True, timeout=5
        )
    except OSError, subprocess.SubprocessError:
        return ""
    return done.stdout.strip() if done.returncode == 0 else ""


def start_mark(pid: int) -> str:
    """The boot and the clock ticks from it to the start of the process `pid`, from Linux's
    /proc; "" elsewhere, or when there is no such process. Unlike the time ps shows there,
    which it works out from the clock, it stays the same when the clock is set."""
    try:
        boot = (PROC / "sys/kernel/random/boot_id").read_text().strip()
        stat = (PROC / str(pid) / "stat").read_text(errors="replace")
        # Field 22; the second, the name in parentheses, may hold spaces and parentheses.
        return f"{boot} {stat.rpartition(')')[2].split()[19]}"
    except OSError, IndexError:
        return ""


def alive(pid: object, since: object, mark: object = None) -> bool:
    """Whether the server's process group still runs: its leader, the process `pid` that
    started at `mark` (at `since` where there are no marks, or older code recorded none), or,
    once the leader is gone, a member of its group (a pid is not given out again while a group
    of that id exists)."""
    if not isinstance(pid, int) or not _group_alive(pid):
        return False
    if mark:
        now = start_mark(pid)
        return not now or now == mark
    leader = started_at(pid)
    return not leader or not since or leader == since


def stop(pid: int, since: str, mark: str | None = None, grace: float = STOP_GRACE_SECONDS) -> None:
    """SIGTERM the server's process group, and SIGKILL what is left of it after `grace`;
    nothing when the pid is no longer the server's."""
    if not alive(pid, since, mark):
        return
    _signal(pid, signal.SIGTERM)
    deadline = time.monotonic() + grace
    while _group_alive(pid) and time.monotonic() < deadline:
        time.sleep(0.05)
    if _group_alive(pid):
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
        # macOS answers EPERM, not ESRCH, for a group of exited processes that are not reaped
        # yet: none can take a signal. Another user's group answers EPERM too, and runs.
        return not _ended(pid)
    return True


def _ended(pid: int) -> bool:
    """Whether the process `pid` is gone or a zombie, as ps shows it."""
    try:
        done = subprocess.run(
            ["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True, timeout=5
        )
    except OSError, subprocess.SubprocessError:
        return False
    state = done.stdout.strip()
    return done.returncode != 0 or not state or state.startswith("Z")
