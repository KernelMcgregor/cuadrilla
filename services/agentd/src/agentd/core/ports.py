"""The servers of each chat: found among the processes that listen, whoever started them, and
who holds a port that is taken.

A process belongs to a chat when it, or else its nearest parent, carries the chat's mark
(chat_ports.CHAT_ENV: agents' turns, terminals and dev servers have it). One whose mark cannot
be read, or was dropped, belongs to the chat whose own worktree it runs in; the main checkout is
nobody's, as the owner runs servers there too."""

from __future__ import annotations

from collections.abc import Iterable
from pathlib import Path
from typing import Any, Protocol

from .. import chat_ports, devserver, listeners
from ..chat_ports import CHAT_ENV, RUN_ENV, USER, Server
from ..models import Agent
from ..store import Store

AGENT_ENV = "ORCH_AGENT_ID"


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def agent(self, agent_id: str) -> Agent: ...


def chat_environment(orch: Facade, agent_id: str) -> dict[str, str]:
    """The variables a terminal of the agent's chat gets, as its turns do: PORT, ORCH_PORTS
    (`first-last`) and ORCH_CHAT. Gives the chat its range if it has none."""
    return chat_ports.environment(orch.store, orch.agent(agent_id).id)


def detect_servers(
    orch: Facade, seen: listeners.Listening | None = None
) -> listeners.Listening | None:
    """Look at what listens now and store the servers of the chats (chat_ports.sync). Ports the
    system gives out by itself are left out unless a dev server holds them: tests and tools
    listen there for a moment. Returns what listens; given back as `seen`, a look that finds
    the same costs no more. None: it could not be told, and nothing changed. While no chat has
    ports there is nothing to look for."""
    before = chat_ports.servers(orch.store)
    if not before and not chat_ports.ranges(orch.store):
        return None
    found = listeners.listening()
    if found is None or found == seen:
        return found
    low, high = listeners.given_ports()
    with devserver.registry() as entries:
        kept = {entry["port"] for entry in entries}
    shown = {(port, pid) for port, pid in found if port in kept or not low <= port <= high}
    servers = _of_chats(orch.store, shown)
    # Known before and still listening, but not traced this time (ps failed, say): it stays.
    ports = {server.port for server in servers}
    servers += [s for s in before if s.port not in ports and (s.port, s.pid) in shown]
    chat_ports.sync(orch.store, servers)
    return found


def _of_chats(store: Store, listening: Iterable[tuple[int, int]]) -> list[Server]:
    """The servers among these (port, pid) that belong to a chat, one per port."""
    listening = sorted(listening)
    if not listening:
        return []
    agents = {agent.id: agent for agent in store.list_agents()}
    table = listeners.processes()
    lines = {pid: listeners.lineage(pid, table) for _, pid in listening}
    marks = listeners.variables({each for line in lines.values() for each in line}, _MARKS)
    owners: dict[int, tuple[str, str | None, str | None]] = {}
    for pid, line in lines.items():
        mark = next((marks[each] for each in line if CHAT_ENV in marks.get(each, {})), None)
        if mark and mark[CHAT_ENV] in agents:
            owners[pid] = (
                mark[CHAT_ENV],
                mark.get(AGENT_ENV, USER),
                chat_ports.run_of(mark.get(RUN_ENV)),
            )
    lost = [pid for pid in lines if pid not in owners]
    worktrees = {
        Path(agent.cwd).resolve(): agent.id for agent in agents.values() if agent.owns_worktree
    }
    for pid, folder in listeners.directories(lost).items() if worktrees else ():
        path = Path(folder).resolve()
        agent_id = next((worktrees[at] for at in (path, *path.parents) if at in worktrees), None)
        if agent_id and (chat := chat_ports.chat_id(store, agent_id)):
            owners[pid] = (chat, None, None)
    servers: dict[int, Server] = {}
    for port, pid in listening:
        if pid in owners and port not in servers:
            chat, started_by, run = owners[pid]
            name = table[pid].name if pid in table else ""
            servers[port] = Server(chat, port, pid, name, started_by, run=run)
    return list(servers.values())


_MARKS = (CHAT_ENV, AGENT_ENV, RUN_ENV)


def running_servers(orch: Facade) -> list[dict[str, Any]]:
    """The servers that run for the chats, as of the last look, by port: {chat, project, port,
    url, name, pid, started_by, since, run}; `name` is the program's, `started_by` an agent's id,
    `user`, or null when it could not be told; `run` the run command's name, or null."""
    projects = {agent.id: agent.project for agent in orch.store.list_agents()}
    return [
        {"chat": server.chat_id, "project": projects.get(server.chat_id), **server_view(server)}
        for server in chat_ports.servers(orch.store)
    ]


def server_view(server: Server) -> dict[str, Any]:
    return {
        "port": server.port,
        "url": f"http://localhost:{server.port}",
        "name": server.name,
        "pid": server.pid,
        "started_by": server.started_by,
        "since": server.since,
        "run": server.run,
    }


def port_holder(orch: Facade, port: int) -> dict[str, Any] | None:
    """Who holds the port now: {chat, title, project, started_by, name, pid}, all null for a
    program of no chat but its `name` and `pid` when it is this user's. None: nobody."""
    store = orch.store
    with devserver.registry() as record:  # a lock: not held while lsof and ps run
        entries = [dict(entry) for entry in record]
    pids = sorted(pid for at, pid in listeners.listening() or () if at == port)
    found = _of_chats(store, [(port, pid) for pid in pids])
    chat, started_by, pid = None, None, pids[0] if pids else None
    if found:
        chat, started_by, pid = found[0].chat_id, found[0].started_by, found[0].pid
    # A dev server holds its port before it listens.
    elif entry := next((entry for entry in entries if entry["port"] == port), None):
        chat, pid = chat_ports.chat_id(store, entry["agent"]), entry["pid"]
    elif not pids and devserver.is_free(port):
        return None
    lead = store.get_agent(chat) if chat else None
    process = listeners.processes().get(pid) if pid else None
    return {
        "chat": chat,
        "title": (lead.title or lead.name) if lead else None,
        "project": lead.project if lead else None,
        "started_by": started_by,
        "name": process.name if process else None,
        "pid": pid,
    }


def held_by(holder: dict[str, Any] | None) -> str:
    """The holder in words, to follow "port 3000 is held"."""
    if holder and holder["chat"]:
        return f"by the chat '{holder['title']}'"
    if holder and holder["name"]:
        return f"by {holder['name']}, a program of no chat"
    return "by another program"
