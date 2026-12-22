"""Which processes of this user listen on a TCP port, and what tells where they come from:
their parents, their working directory and chosen variables of their environment. Read with
`lsof` and `ps` on macOS, from `/proc` on Linux. A process that cannot be read is left out."""

from __future__ import annotations

import os
import re
import subprocess
import sys
from collections.abc import Collection, Iterable
from dataclasses import dataclass
from pathlib import Path

PROC = Path("/proc")
TIMEOUT = 10.0
LISTEN = "0A"  # the state in /proc/net/tcp
# The ports macOS gives to a program that asks for any port (net.inet.ip.portrange).
MACOS_GIVEN = (49152, 65535)

Listening = frozenset[tuple[int, int]]  # (port, pid)


@dataclass(frozen=True)
class Process:
    ppid: int
    name: str


def _linux() -> bool:
    return sys.platform.startswith("linux")


def _run(*argv: str) -> str | None:
    """The command's output, whatever its exit code (lsof fails when it finds nothing)."""
    try:
        done = subprocess.run(
            argv, capture_output=True, text=True, errors="replace", timeout=TIMEOUT
        )
    except OSError, subprocess.SubprocessError:
        return None
    return done.stdout


def given_ports() -> tuple[int, int]:
    """The first and last port the system gives to a program that asks for any port."""
    if _linux():
        try:
            first, last = (PROC / "sys/net/ipv4/ip_local_port_range").read_text().split()
            return int(first), int(last)
        except OSError, ValueError:
            return 32768, 60999
    return MACOS_GIVEN


def listening() -> Listening | None:
    """Every (port, pid) this user's processes listen on; None: it could not be told."""
    if _linux():
        return _linux_listening()
    out = _run("lsof", "-nP", "-a", "-u", str(os.getuid()), "-iTCP", "-sTCP:LISTEN", "-Fpn")
    if out is None:
        return None
    found, pid = set(), 0
    for line in out.splitlines():
        if line.startswith("p") and line[1:].isdigit():
            pid = int(line[1:])
        elif line.startswith("n") and (port := line.rpartition(":")[2]).isdigit():
            found.add((int(port), pid))
    return frozenset(found)


def _linux_listening() -> Listening | None:
    sockets: dict[str, int] = {}  # the link of its file descriptor -> port
    read = False
    for name in ("tcp", "tcp6"):
        try:
            lines = (PROC / "net" / name).read_text().splitlines()[1:]
        except OSError:
            continue
        read = True
        for fields in map(str.split, lines):
            if len(fields) > 9 and fields[3] == LISTEN:
                sockets[f"socket:[{fields[9]}]"] = int(fields[1].rpartition(":")[2], 16)
    if not read:
        return None
    found = set()
    for folder in PROC.glob("[0-9]*/fd") if sockets else ():
        try:
            if folder.stat().st_uid != os.getuid():
                continue
            links = list(folder.iterdir())
        except OSError:  # another user's process, or one that has ended
            continue
        for link in links:
            try:
                port = sockets.get(os.readlink(link))
            except OSError:
                continue
            if port is not None:
                found.add((port, int(folder.parent.name)))
    return frozenset(found)


def processes() -> dict[int, Process]:
    """Every process by pid, with its parent and the name of its program."""
    table = {}
    for line in (_run("ps", "-A", "-ww", "-o", "pid=,ppid=,comm=") or "").splitlines():
        fields = line.split(None, 2)
        if len(fields) == 3 and fields[0].isdigit() and fields[1].isdigit():
            table[int(fields[0])] = Process(int(fields[1]), os.path.basename(fields[2].strip()))
    return table


def lineage(pid: int, table: dict[int, Process]) -> list[int]:
    """The process and its ancestors, nearest first, without the system's first process."""
    line: list[int] = []
    while pid > 1 and pid not in line:
        line.append(pid)
        pid = table[pid].ppid if pid in table else 0
    return line


def variables(pids: Iterable[int], names: Collection[str]) -> dict[int, dict[str, str]]:
    """Those of the variables `names` each process was started with. macOS hides the
    environment of its own programs (/bin/zsh)."""
    if _linux():
        found = {}
        for pid in pids:
            try:
                pairs = (PROC / str(pid) / "environ").read_bytes().decode(errors="replace")
            except OSError:
                continue
            env = dict(pair.split("=", 1) for pair in pairs.split("\0") if "=" in pair)
            found[pid] = {name: env[name] for name in names if name in env}
        return found
    listed = ",".join(map(str, pids))
    if not listed:
        return {}
    found = {}
    for line in (_run("ps", "-ww", "-E", "-o", "pid=,command=", "-p", listed) or "").splitlines():
        pid, _, rest = line.strip().partition(" ")
        if pid.isdigit():
            # The environment follows the arguments, so the last match is the variable.
            matches = {name: re.findall(rf"(?<!\S){name}=(\S+)", rest) for name in names}
            found[int(pid)] = {name: values[-1] for name, values in matches.items() if values}
    return found


def directories(pids: Iterable[int]) -> dict[int, str]:
    """The working directory of each process."""
    if _linux():
        found = {}
        for pid in pids:
            try:
                found[pid] = os.readlink(PROC / str(pid) / "cwd")
            except OSError:
                continue
        return found
    listed = ",".join(map(str, pids))
    if not listed:
        return {}
    found, pid = {}, 0
    for line in (_run("lsof", "-a", "-p", listed, "-d", "cwd", "-Fpn") or "").splitlines():
        if line.startswith("p") and line[1:].isdigit():
            pid = int(line[1:])
        elif line.startswith("n"):
            found[pid] = line[1:]
    return found
