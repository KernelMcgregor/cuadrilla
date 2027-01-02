"""The ports of each chat (spec item 20, ADR 0015): a range of its own (table `chat_ports`), so
that two chats can run the same dev server, and the servers that run for it (`chat_servers`).

A chat gets its range the first time something of it needs one (a turn, a terminal, a dev
server) and gives it back when it is archived or deleted; back from the archive it gets another.
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from urllib.parse import quote, unquote

from . import devserver, record
from .store import Store, chat_of, now

SIZE = 10
# Below the ports the system gives out by itself (from 32768 on Linux, 49152 on macOS), and
# above the ones dev servers and databases usually take.
FIRST, LAST = 20000, 31999

CHAT_ENV = "ORCH_CHAT"  # marks what a chat's agents and terminals start (core/ports.py)
RANGE_ENV = "ORCH_PORTS"
RUN_ENV = "ORCH_RUN"  # marks what a run command of the project starts (run_commands.py)
USER = record.USER  # who started a server: the owner, in a terminal or the Preview


@dataclass(frozen=True)
class Range:
    first: int
    last: int

    def __contains__(self, port: object) -> bool:
        return isinstance(port, int) and self.first <= port <= self.last

    def ports(self) -> range:
        return range(self.first, self.last + 1)

    def view(self) -> dict[str, int]:
        return {"first": self.first, "last": self.last}


@dataclass(frozen=True)
class Server:
    """A port of the chat that something listens on. `started_by`: an agent's id, USER, or None
    when that could not be told; `run`: the name of the run command that started it, if one did."""

    chat_id: str
    port: int
    pid: int
    name: str
    started_by: str | None
    since: str = ""
    run: str | None = None


def run_mark(name: str) -> str:
    """The run command's name as RUN_ENV holds it: without spaces, where `ps` ends a variable."""
    return quote(name, safe="")


def run_of(mark: str | None) -> str | None:
    return unquote(mark) if mark else None


def ranges(store: Store) -> dict[str, Range]:
    """The ranges given out, by chat."""
    with store.connection() as conn:
        rows = conn.execute("SELECT chat_id, first FROM chat_ports").fetchall()
    return {row["chat_id"]: Range(row["first"], row["first"] + SIZE - 1) for row in rows}


def chat_id(store: Store, agent_id: str) -> str | None:
    """The chat the agent belongs to; None: there is no such agent."""
    with store.connection() as conn:
        found = chat_of(conn, agent_id)
    return found["chat"] if found else None


def range_of(store: Store, chat: str) -> Range | None:
    """The chat's range, given to it now if it has none: the lowest one no other chat has and
    nothing listens in. None: there is none left."""
    given = ranges(store)
    for first in range(FIRST, LAST - SIZE + 2, SIZE):
        if chat in given:
            return given[chat]
        if any(first == other.first for other in given.values()):
            continue
        if not all(devserver.is_free(port) for port in range(first, first + SIZE)):
            continue
        with store.connection() as conn:  # nothing when another process took either meanwhile
            conn.execute(
                "INSERT OR IGNORE INTO chat_ports (chat_id, first) VALUES (?, ?)", (chat, first)
            )
        given = ranges(store)
    return given.get(chat)


def environment(store: Store, agent_id: str) -> dict[str, str]:
    """What the agent's turns, its terminals and its dev servers get: the chat, and its ports
    when there is a range for it. PORT is the first one."""
    chat = chat_id(store, agent_id)
    if chat is None:
        return {}
    env = {CHAT_ENV: chat}
    if ports := range_of(store, chat):
        env |= {"PORT": str(ports.first), RANGE_ENV: f"{ports.first}-{ports.last}"}
    return env


def servers(store: Store) -> list[Server]:
    """The running servers of every chat, as of the last look (`sync`), by port."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT chat_id, port, pid, name, started_by, since, run FROM chat_servers"
            " ORDER BY port, chat_id"
        ).fetchall()
    return [Server(*row) for row in rows]


def sync(store: Store, found: list[Server]) -> None:
    """Make `found` the running servers. One that was not there gets a line in its chat, once
    however many processes look; one whose process changed (a restart) does not."""
    with store.transaction() as conn:
        before = {
            (row["chat_id"], row["port"])
            for row in conn.execute("SELECT chat_id, port FROM chat_servers")
        }
        after = {(server.chat_id, server.port): server for server in found}
        for key in before - after.keys():
            conn.execute("DELETE FROM chat_servers WHERE chat_id = ? AND port = ?", key)
        for key, server in after.items():
            if key in before:
                conn.execute(
                    "UPDATE chat_servers SET pid = ?, name = ?, started_by = ?, run = ?"
                    " WHERE chat_id = ? AND port = ?",
                    (server.pid, server.name, server.started_by, server.run, *key),
                )
            else:
                conn.execute(
                    "INSERT INTO chat_servers (chat_id, port, pid, name, started_by, since, run)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (*key, server.pid, server.name, server.started_by, now(), server.run),
                )
                record.chat_note(conn, server.chat_id, _line(conn, server))


def _line(conn: sqlite3.Connection, server: Server) -> str:
    text = f"Server up on port {server.port}"
    if server.started_by == USER:
        return f"{text}, started by you."
    if server.started_by is None:
        return f"{text}."
    row = conn.execute("SELECT name FROM agents WHERE id = ?", (server.started_by,)).fetchone()
    return f"{text}, started by {row['name'] if row else server.started_by}."
