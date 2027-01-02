"""Dev servers per worktree: started on demand from the agent's `.claude/launch.json`, each on
a port no other dev server holds (the one its file names, else one of its chat's), and stopped
with the agent (archive, remove)."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol

from .. import chat_ports, config, devserver, launch, procstart
from ..errors import OrchestratorError
from ..models import Agent
from ..store import Store
from . import env_files, ports


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def agent(self, agent_id: str) -> Agent: ...


def dev_servers(orch: Facade, agent_id: str | None = None) -> list[dict[str, Any]]:
    """The running dev servers, of one agent or of all."""
    with devserver.registry() as entries:
        return [dict(entry) for entry in entries if agent_id in (None, entry["agent"])]


def dev_server_start(orch: Facade, agent_id: str, name: str | None = None) -> dict[str, Any]:
    """Start the agent's dev server `name` (the first of its launch file when not given) in
    its worktree, or return it when it runs already. `note`, only when the port its file names
    was taken: who holds it."""
    agent = orch.agent(agent_id)
    if agent.project and orch.store.archived(agent.project).get(agent.id):
        raise OrchestratorError(f"{agent.id} is archived; restore it first")
    worktree = Path(agent.cwd)
    if not worktree.is_dir():
        raise OrchestratorError(f"{agent.id} has no worktree yet (its first turn makes it)")
    configs = launch.read(worktree)
    if not configs:
        raise OrchestratorError(f"{agent.id} has no dev server: add {launch.LAUNCH_FILE}")
    chosen = next((each for each in configs if name in (None, each.name)), None)
    if chosen is None:
        raise OrchestratorError(f"no dev server named {name} in {launch.LAUNCH_FILE}")
    environment = chat_ports.environment(orch.store, agent.id)
    chat = environment.get(chat_ports.CHAT_ENV)
    own = chat_ports.range_of(orch.store, chat) if chat else None
    # Asked before the record is locked: it looks at every process that listens.
    holder = ports.port_holder(orch, chosen.port) if chosen.port else None
    with devserver.registry() as entries:
        for entry in entries:
            if (entry["agent"], entry["name"]) == (agent.id, chosen.name):
                return dict(entry)
        taken = {entry["port"] for entry in entries}
        log = _log(agent.id, chosen.name)
        note = None
        if chosen.port and (chosen.port in taken or not devserver.is_free(chosen.port)):
            note = f"port {chosen.port} is in use, held {ports.held_by(holder)}"
            if not chosen.auto_port:
                raise OrchestratorError(f"{chosen.name}: {note} (set autoPort to take another)")
        try:
            port = devserver.pick_port(
                chosen.port, taken, chosen.auto_port, own.ports() if own else ()
            )
            run = chosen.resolve(worktree, port)
            pid = devserver.spawn(run.argv, run.cwd, {**environment, **run.env}, log)
        except devserver.DevServerError as exc:
            raise OrchestratorError(f"{chosen.name}: {exc}") from None
        entry = {
            "agent": agent.id,
            "name": chosen.name,
            "pid": pid,
            "since": devserver.started_at(pid),
            "kernel_start": procstart.kernel_start(pid),
            "port": port,
            "url": run.url,
            "cwd": str(run.cwd),
            "started": datetime.now(UTC).isoformat(timespec="seconds"),
        }
        entries.append(entry)
        return {**entry, "note": note} if note else dict(entry)


def dev_server_stop(orch: Facade, agent_id: str, name: str | None = None) -> list[dict[str, Any]]:
    """Stop the agent's dev server `name`, or all of them. Returns those stopped."""
    with devserver.registry() as entries:
        stopped = [
            entry
            for entry in entries
            if entry["agent"] == agent_id and name in (None, entry["name"])
        ]
        for entry in stopped:
            devserver.stop(entry["pid"], entry["since"], entry.get("kernel_start"))
            entries.remove(entry)
    if stopped and (agent := orch.store.get_agent(agent_id)):
        for entry in stopped:
            env_files.clean(orch.store, agent, _log(agent_id, entry["name"]))
    return stopped


def _log(agent_id: str, name: str) -> Path:
    return config.logs_dir() / f"devserver-{agent_id}-{_slug(name)}.log"


def _slug(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]+", "-", name).strip("-") or "server"
