"""Connections (ADR 0043): services a project uses, each reached through an MCP server added in
cuadrilla (mcp.py). This module has what a connection adds to its server: the service it is, test
or production, the project it was connected for and its last known status, in the table
`connections`; and the services ready to pick, in services.json.

Never a token: the program that signs in keeps it (providers/claude_mcp.py). The operations are in
core/connections.py.
"""

from __future__ import annotations

import functools
import json
import re
import sqlite3
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .store import Store, now

KIND = "connection"  # the kind of a decision that asks the owner to sign in again
TEST, PRODUCTION = "test", "production"
ENVIRONMENTS = (TEST, PRODUCTION)
TITLE_CHARS = 60

# How a service signs in (services.json): `claude mcp login` opens the browser; a program of its
# own did it (`sign_in_command`); or there is no way yet (`unavailable` says why).
BROWSER, PROGRAM, UNAVAILABLE = "browser", "program", "unavailable"
KEY = "key"  # a server with a key (mcp_keys.py) in place of a sign-in

# A server's status, in Claude Code's own words; SKIPPED is a turn's or a check's that left it out.
CONNECTED, NEEDS_AUTH, FAILED, SKIPPED = "connected", "needs-auth", "failed", "skipped"
PENDING = "pending"  # not known yet
# A connection's state, as the app shows it.
STATE_CONNECTED, NEEDS_SIGN_IN, STATE_FAILED = "connected", "needs_sign_in", "failed"
OFF, UNCHECKED, SIGNING_IN = "off", "unchecked", "signing_in"


@dataclass(frozen=True)
class Service:
    """A service ready to pick: reached by `url`, or by `command` with `args`."""

    id: str
    title: str
    line: str  # what it reaches, in a few words
    signs_in: str
    url: str | None = None
    command: str | None = None
    args: list[str] = field(default_factory=list)
    sign_in_command: str | None = None
    unavailable: str | None = None


@functools.cache
def services() -> dict[str, Service]:
    """The services ready to pick, by id, in the file's order."""
    text = Path(__file__).with_name("services.json").read_text(encoding="utf-8")
    return {entry["id"]: Service(**entry) for entry in json.loads(text)}


@dataclass(frozen=True)
class Connection:
    """What is kept of a server beyond its definition. `service`: of services(), None for another;
    `environment`: None where nobody said, which counts as production; `project`: None for every
    project; `in_claude`: cuadrilla added it to the owner's Claude Code configuration."""

    name: str
    service: str | None = None
    title: str | None = None
    environment: str | None = None
    project: str | None = None
    in_claude: bool = False
    status: str | None = None
    why: str | None = None
    checked_at: str | None = None
    worked_at: str | None = None  # when it was last seen connected

    @classmethod
    def from_row(cls, row: sqlite3.Row) -> Connection:
        data = {key: row[key] for key in row.keys() if key in cls.__dataclass_fields__}  # noqa: SIM118
        return cls(**{**data, "in_claude": bool(data["in_claude"])})

    @property
    def label(self) -> str:
        """`WorkOS (production)`; a server that nobody connected in the app, its name."""
        return f"{self.title or self.name}" + (f" ({self.environment})" if self.environment else "")

    @property
    def last_status(self) -> str | None:
        """The status with its reason, in one line."""
        return f"{self.status}: {self.why}" if self.status and self.why else self.status


def of(store: Store, name: str) -> Connection:
    """The connection of the server `name`; one without a row is as good as new."""
    return every(store).get(name) or Connection(name)


def every(store: Store) -> dict[str, Connection]:
    """Every row, by the server's name."""
    with store.connection() as conn:
        rows = conn.execute("SELECT * FROM connections ORDER BY name").fetchall()
    return {row["name"]: Connection.from_row(row) for row in rows}


def add(store: Store, found: Connection) -> None:
    with store.connection() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO connections (name, service, title, environment, project,"
            " in_claude) VALUES (?, ?, ?, ?, ?, 0)",
            (found.name, found.service, found.title, found.environment, found.project),
        )


def note(store: Store, name: str, status: str, why: str | None = None) -> None:
    """Keep the status just seen of the server `name`."""
    moment = now()
    with store.connection() as conn:
        conn.execute(
            "INSERT INTO connections (name, status, why, checked_at, worked_at)"
            " VALUES (?, ?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET status = excluded.status,"
            " why = excluded.why, checked_at = excluded.checked_at,"
            " worked_at = coalesce(excluded.worked_at, worked_at)",
            (name, status, why, moment, moment if status == CONNECTED else None),
        )


def added_to_claude(store: Store, name: str) -> None:
    with store.connection() as conn:
        conn.execute(
            "INSERT INTO connections (name, in_claude) VALUES (?, 1)"
            " ON CONFLICT (name) DO UPDATE SET in_claude = 1",
            (name,),
        )


def forget(store: Store, name: str) -> None:
    with store.connection() as conn:
        conn.execute("DELETE FROM connections WHERE name = ?", (name,))


def state(last_status: str | None) -> tuple[str, str | None]:
    """A server's last status as (the state the app shows, why)."""
    status, _, why = (last_status or "").partition(": ")
    if status in ("", PENDING):
        return UNCHECKED, None
    if status == CONNECTED:
        return STATE_CONNECTED, None
    if status == NEEDS_AUTH:
        return NEEDS_SIGN_IN, why or None
    return STATE_FAILED, why or None


def title_of(value: Any, url: str | None, command: str | None) -> str:
    """The title the owner gave, else the URL's host or the command's name. Raises ValueError."""
    if value is None:
        host = re.sub(r"^https?://([^/:?]*).*$", r"\1", url or "")
        return (host or Path(command or "").name)[:TITLE_CHARS] or "Service"
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > TITLE_CHARS:
        raise ValueError(f"the title must be a text of at most {TITLE_CHARS} characters")
    if "\n" in value or "\r" in value:
        raise ValueError("the title must be one line")
    return value.strip()


def server_name(title: str, environment: str, taken: set[str]) -> str:
    """A name for the server, such as `workos-test`: the sign-in belongs to it, so each connection
    has its own and keeps it."""
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:40].strip("-") or "service"
    name, number = f"{slug}-{environment}", 2
    while name in taken:
        name, number = f"{slug}-{environment}-{number}", number + 1
    return name
