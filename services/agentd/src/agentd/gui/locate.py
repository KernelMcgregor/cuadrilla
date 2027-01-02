"""Find a dashboard server of this home that is already running.

`run/web.json` says on which port the last one listened; it counts only when `/api/ping` on
that port of the loopback address answers with this tool and this home. A stale file, a dead
port, another program or another home all mean "none". The host in the file is never
contacted: only 127.0.0.1 (::1 when the file names an IPv6 address).
"""

from __future__ import annotations

import json
from pathlib import Path

from .. import autostart, devserver
from ..web import serve

PING_TIMEOUT = 1.0  # seconds
OWNER_PING_TIMEOUT = 5.0  # longer: a wrong "none" would let an answer through


def loopback(host: str) -> str:
    """The loopback address to reach a server that listens on `host`."""
    return "::1" if ":" in host else "127.0.0.1"


def url_of(host: str, port: int) -> str:
    """The URL of a loopback address and port."""
    return f"http://{f'[{host}]' if ':' in host else host}:{port}/"


def _recorded(path: Path) -> tuple[str, int] | None:
    """The loopback address and port of the server that the record names, or None."""
    try:
        record = json.loads(path.read_text())
        host, port = str(record["host"]), int(record["port"])
    except OSError, ValueError, TypeError, KeyError:
        return None
    return (loopback(host), port) if 0 < port < 65536 else None


def running_server() -> str | None:
    """The URL of this home's running dashboard server, or None."""
    found = _recorded(serve.record_path())
    if found is None:
        return None
    answer, _ = autostart.ping(*found, autostart.home(), timeout=PING_TIMEOUT)
    return url_of(*found) if answer == "ours" else None


def app_answers() -> bool:
    """Whether a server of this home holds the owner's secret (owner.py), so that only the
    desktop app answers for the owner. One that listens but is too busy to say counts too."""
    found = _recorded(serve.owner_record_path())
    if found is None:
        return False
    answer, _, said = autostart.identify(*found, autostart.home(), timeout=OWNER_PING_TIMEOUT)
    if answer == "none":
        return devserver.listened_on(found[1])
    return answer == "ours" and said.get("owner_secret") is True
