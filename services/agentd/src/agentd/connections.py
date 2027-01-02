"""Connections (ADR 0043): the MCP servers added in cuadrilla (mcp.py) as services the project uses.
Each is for test or for production, and the owner says, per project, what agents may do with it
(ACCESS) and which of its tools only look things up. outside_changes.py holds the calls to it.

Nothing here is read from a repository, so that no skill, role, workflow or file of one can loosen
it. A connection that the owner said nothing of counts as production and asks before changes.

A tool is a read only when the owner marked it so, or its server says so and the owner accepted
that (`look`). One that is new, or of which the server says something else since, is a change until
the owner looks at it again. What the server says is what the agent's program reports: for Claude
Code the tool's hints, and not its description or arguments.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from . import mcp
from .store import Store, now

TEST, PRODUCTION = "test", "production"
OFF, READ, ASK, ALLOW = "off", "read", "ask", "allow"
ACCESS = {  # what agents may do with a connection
    OFF: "nothing",
    READ: "look things up",
    ASK: "ask before changes",
    ALLOW: "change things without asking",
}
READS, CHANGES = "read", "change"  # the owner's mark of a tool
NO_PROJECT = ""  # the agents of no project
OFF_NOTE = "you let agents do nothing with it here"


@dataclass(frozen=True)
class Connection:
    """A connection as the agents of one project have it. `seal`: of its definition and what it is
    for, which a confirmed call must still find as they were."""

    name: str
    environment: str
    access: str
    seal: str

    @property
    def production(self) -> bool:
        return self.environment == PRODUCTION


def find(store: Store, name: str, project: str | None) -> Connection | None:
    """The connection for the agents of `project`; None: there is no such server."""
    row = store.get_mcp_server(name)
    if row is None:
        return None
    with store.connection() as conn:
        kind = conn.execute(
            "SELECT environment FROM connections WHERE server = ?", (name,)
        ).fetchone()
        given = conn.execute(
            "SELECT access FROM connection_access WHERE server = ? AND project = ?",
            (name, project or NO_PROJECT),
        ).fetchone()
    environment = TEST if kind and kind["environment"] == TEST else PRODUCTION
    access = given["access"] if given else ASK
    if access not in ACCESS:  # a newer version's
        access = READ
    if access == ALLOW and environment == PRODUCTION:
        access = ASK
    parts = [name, row["transport"], row["definition"], row["created_at"], environment]
    seal = hashlib.sha256(json.dumps(parts).encode()).hexdigest()
    return Connection(name, environment, access, seal)


def change(
    store: Store,
    name: str,
    project: str | None,
    access: str | None = None,
    environment: str | None = None,
) -> Connection:
    """Set what the connection is for, and what the agents of `project` may do with it. One that
    becomes production asks again wherever changes were allowed. Raises ValueError."""
    found = find(store, name, project)
    if found is None:
        raise ValueError(f"there is no connection {name!r}")
    if environment not in (None, TEST, PRODUCTION):
        raise ValueError(f"environment must be one of: {TEST}, {PRODUCTION}")
    if access is not None and access not in ACCESS:
        raise ValueError(f"access must be one of: {', '.join(ACCESS)}")
    if access == ALLOW and (environment or found.environment) == PRODUCTION:
        raise ValueError("production always asks before a change: allow changes for test only")
    with store.transaction() as conn:
        if environment is not None:
            conn.execute(
                "INSERT OR REPLACE INTO connections (server, environment, updated_at)"
                " VALUES (?, ?, ?)",
                (name, environment, now()),
            )
        if environment == PRODUCTION:
            conn.execute(
                "UPDATE connection_access SET access = ?, updated_at = ?"
                " WHERE server = ? AND access = ?",
                (ASK, now(), name, ALLOW),
            )
        if access is not None:
            conn.execute(
                "INSERT OR REPLACE INTO connection_access (server, project, access, updated_at)"
                " VALUES (?, ?, ?, ?)",
                (name, project or NO_PROJECT, access, now()),
            )
    changed = find(store, name, project)
    assert changed is not None
    return changed


# -- its tools ------------------------------------------------------------------------------------


def tool_key(name: str) -> str:
    """A tool's name as the agent's program writes it in `mcp__<server>__<tool>`."""
    return re.sub(r"[^A-Za-z0-9_-]", "_", name)


def said_of(annotations: Any) -> str:
    """What a server says of a tool, as it is stored and compared."""
    return json.dumps(annotations if isinstance(annotations, dict) else {}, sort_keys=True)


def _says_read(said: str) -> bool:
    hints = json.loads(said)
    return hints.get("readOnly") is True and not hints.get("destructive")


def _reads(row: Mapping[str, Any]) -> bool:
    if row["looked"] != row["said"]:
        return False
    return row["mark"] == READS or (row["mark"] is None and _says_read(row["said"]))


def saw(store: Store, name: str, tools: Mapping[str, str]) -> None:
    """Keep what the server says of its tools now: {tool_key: said_of}."""
    with store.connection() as conn:
        rows = conn.execute("SELECT tool, said FROM connection_tools WHERE server = ?", (name,))
        known = {row["tool"]: row["said"] for row in rows}
        if changed := [each for each in tools.items() if known.get(each[0]) != each[1]]:
            conn.executemany(
                "INSERT INTO connection_tools (server, tool, said, updated_at) VALUES (?, ?, ?, ?)"
                " ON CONFLICT (server, tool) DO UPDATE"
                " SET said = excluded.said, updated_at = excluded.updated_at",
                [(name, tool, said, now()) for tool, said in changed],
            )


def reads(store: Store, name: str, tool: str) -> bool:
    """Whether the tool only looks things up, by the owner's word or the server's accepted one."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT said, looked, mark FROM connection_tools WHERE server = ? AND tool = ?",
            (name, tool),
        ).fetchone()
    return row is not None and _reads(row)


def tools(store: Store, name: str) -> list[dict[str, Any]]:
    """Its tools by name, as far as a turn has seen them: {name, says: READS or CHANGES (the
    server's word), mark, reads, look: whether the owner has yet to look at it, said}."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT tool, said, looked, mark FROM connection_tools WHERE server = ? ORDER BY tool",
            (name,),
        ).fetchall()
    return [
        {
            "name": row["tool"],
            "says": READS if _says_read(row["said"]) else CHANGES,
            "mark": row["mark"],
            "reads": _reads(row),
            "look": row["looked"] != row["said"],
            "said": row["said"],
        }
        for row in rows
    ]


def look(store: Store, name: str, looked: Any) -> None:
    """The owner looked at these tools: [{name, said: as they were shown, mark: READS, CHANGES or
    null (the server's word holds)}]. All or none. Raises ValueError, also for one of which the
    server says something else by now."""
    if not isinstance(looked, list) or not all(isinstance(each, dict) for each in looked):
        raise ValueError("tools must be a list of {name, said, mark}")
    with store.transaction() as conn:
        for each in looked:
            tool, said, mark = each.get("name"), each.get("said"), each.get("mark")
            if not isinstance(tool, str) or not isinstance(said, str):
                raise ValueError("each tool has its name, and what its server said of it")
            if mark not in (None, READS, CHANGES):
                raise ValueError(f"mark must be {READS}, {CHANGES} or null")
            done = conn.execute(
                "UPDATE connection_tools SET looked = said, mark = ?, updated_at = ?"
                " WHERE server = ? AND tool = ? AND said = ?",
                (mark, now(), name, tool, said),
            )
            if done.rowcount == 0:
                raise ValueError(f"{tool} is not as it was shown: look at it again")


def added(store: Store) -> list[str]:
    """The names of the connections."""
    return [server.name for server in mcp.servers(store)]
