"""The keys of the MCP servers added in cuadrilla (mcp.py): for a variable that a server's entry
names (`${DOCS_TOKEN}`), a value the owner typed once. The value is in the system's keychain
(keychain.py); the table `mcp_keys` says only that there is one, so that a turn asks the keychain
for nothing else.

A turn that has the server gets the value in its private MCP configuration, in place of the
reference (`take`, `filled`), and never in its environment, which every command of the agent
inherits. A variable without a key here comes from the environment, as before.
"""

from __future__ import annotations

import contextlib
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from . import keychain
from .mcp import Server
from .providers.base import REFERENCE, server_references
from .store import Store, now

Entry = Mapping[str, Any]


@dataclass(frozen=True)
class Taken:
    """The keys of a turn's servers: {server: {variable: value}}, and why a server has to do
    without one it needs: {server: why}. The values are left out of its repr."""

    values: dict[str, dict[str, str]] = field(default_factory=dict, repr=False)
    problems: dict[str, str] = field(default_factory=dict)

    def secrets(self) -> list[str]:
        return [value for values in self.values.values() for value in values.values()]


NONE = Taken()


def stored(store: Store, server: str | None = None) -> dict[str, dict[str, str]]:
    """{server: {variable: when its key was set}}; `server`: only that one's. A key from before its
    server was added is of an earlier one of that name, which older code removed without its keys:
    it is no key of this server's, whose address may be another."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT k.server, k.variable, k.set_at FROM mcp_keys k JOIN mcp_servers s"
            " ON s.name = k.server AND k.set_at >= s.created_at"
            " WHERE ? IS NULL OR k.server = ? ORDER BY k.server, k.variable",
            (server, server),
        ).fetchall()
    found: dict[str, dict[str, str]] = {}
    for row in rows:
        found.setdefault(row["server"], {})[row["variable"]] = row["set_at"]
    return found


def shown(server: Server, have: Mapping[str, str]) -> list[dict[str, Any]]:
    """The variables the server names, and whether each has a key (`have`: of `stored`)."""
    return [
        {"variable": name, "set": name in have, "set_at": have.get(name)}
        for name in server_references(server.entry())
    ]


def save(store: Store, server: Server, variable: str, value: Any) -> None:
    """Keep the key, in place of the one before. Raises KeychainError."""
    keychain.save(server.name, variable, value)
    with store.transaction() as conn:
        conn.execute(
            "INSERT INTO mcp_keys (server, variable, set_at) VALUES (?, ?, ?)"
            " ON CONFLICT (server, variable) DO UPDATE SET set_at = excluded.set_at",
            (server.name, variable, now()),
        )


def remove(store: Store, server: str, variable: str) -> None:
    """Remove the key. Raises KeychainError, and then it is still set."""
    with contextlib.suppress(keychain.NoKeychain):  # a state brought from another machine
        keychain.remove(server, variable)
    with store.transaction() as conn:
        conn.execute("DELETE FROM mcp_keys WHERE server = ? AND variable = ?", (server, variable))


def clear(store: Store, server: str) -> None:
    """Remove what an earlier server of this name left. One that the keychain keeps is never
    asked for again."""
    with store.transaction() as conn:
        rows = conn.execute("SELECT variable FROM mcp_keys WHERE server = ?", (server,)).fetchall()
        conn.execute("DELETE FROM mcp_keys WHERE server = ?", (server,))
    for row in rows:
        with contextlib.suppress(keychain.KeychainError):
            keychain.remove(server, row["variable"])


def take(store: Store, servers: Mapping[str, Entry]) -> Taken:
    """The keys of a turn's servers (name -> entry), read from the keychain now."""
    taken, known = Taken(), stored(store) if servers else {}
    for name, entry in servers.items():
        for variable in server_references(entry):
            if variable not in known.get(name, {}):
                continue
            try:
                value = keychain.read(name, variable)
                why = "it is not in the keychain any more; set it again"
            except keychain.KeychainError as exc:
                value, why = None, str(exc)
            if value is None:
                taken.problems[name] = f"no key {variable} for {name}: {why}"
                break
            taken.values.setdefault(name, {})[variable] = value
    return taken


def filled(entry: Entry, values: Mapping[str, str]) -> dict[str, Any]:
    """The entry with the value of each variable of `values` in place of its `${NAME}`."""

    def fill(part: Any) -> Any:
        if isinstance(part, str):
            return REFERENCE.sub(lambda found: values.get(found[1], found[0]), part)
        if isinstance(part, Mapping):
            return {key: fill(value) for key, value in part.items()}
        return [fill(value) for value in part] if isinstance(part, (list, tuple)) else part

    return {key: fill(value) for key, value in entry.items()}
