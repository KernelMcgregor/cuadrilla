"""A project's run commands (run_commands.py) read and changed, and what a chat needs to run them:
the folder, the port and the variables of each. The desktop app runs them, in its terminals. The
facade binds these functions."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Protocol

from .. import chat_ports, devserver, owner, run_commands
from ..env_files import Mark
from ..errors import OrchestratorError
from ..models import Agent, Project
from ..store import Store
from . import env_files


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def project(self, name: str) -> Project: ...

    def agent(self, agent_id: str) -> Agent: ...


def project_commands(orch: Facade, project_name: str) -> dict[str, Any]:
    """{project, confirmed, commands, detected, repos}. `commands`: [{repo, name, command,
    port}], the confirmed ones or, until then (`confirmed` false), those found; `detected`: all
    that was found in the project's files; `repos`: where one can run ('': the folder)."""
    project = orch.project(project_name)
    kept = run_commands.confirmed(orch.store, project.name)
    taken, every = run_commands.detect(project)
    return {
        "project": project.name,
        "confirmed": kept is not None,
        "commands": [each.view() for each in (taken if kept is None else kept)],
        "detected": [each.view() for each in every],
        "repos": run_commands.repos(project),
    }


def confirm_project_commands(
    orch: Facade, project_name: str, commands: Any, proof: str | None = None
) -> dict[str, Any]:
    """Keep `commands` as the project's (None: find them again); returns project_commands.
    `proof`: what the caller gave of the owner's secret, needed where the service holds one
    (owner.py): the app's next Run runs what is kept."""
    if not owner.confirmed(proof):
        raise OrchestratorError(f"only the owner confirms what a project runs: {owner.IN_THE_APP}")
    project = orch.project(project_name)
    run_commands.confirm(orch.store, project, commands)
    return project_commands(orch, project.name)


def commands_to_run(orch: Facade, agent_id: str, name: str | None = None) -> list[dict[str, Any]]:
    """What to start for the confirmed commands, or for the one named, in the worktree the agent
    works in: [{name, command, cwd, env}]. `env` has the chat's variables, with a PORT of the
    command's own, and its mark (chat_ports.RUN_ENV). Refused while none are confirmed."""
    agent = orch.agent(agent_id)
    commands = run_commands.confirmed(orch.store, agent.project or "")
    if commands is None:
        raise OrchestratorError("Confirm the project's run commands first.")
    if name is not None and all(each.name != name for each in commands):
        raise OrchestratorError(f"The project has no run command {name}.")
    environment = chat_ports.environment(orch.store, agent.id)
    chat = environment.get(chat_ports.CHAT_ENV)
    own = chat_ports.range_of(orch.store, chat) if chat else None
    project = orch.project(agent.project or "")
    ports = _ports(
        commands, own, _moved(commands, env_files.placed(orch.store, agent, project))
    )  # of all of them, so that one alone takes no other's
    found = []
    for each, port in zip(commands, ports, strict=True):
        if name not in (None, each.name):
            continue
        cwd = Path(agent.cwd, each.repo)
        if not cwd.is_dir():
            raise OrchestratorError(f"{each.name}: there is no folder {cwd}.")
        env = environment | {
            "PORT": str(port),
            chat_ports.RUN_ENV: chat_ports.run_mark(each.name),
        }
        found.append({"name": each.name, "command": each.command, "cwd": str(cwd), "env": env})
    return found


def _moved(commands: list[run_commands.Command], marks: dict[str, Mark]) -> list[int | None]:
    """For each command the port of the chat's that its env files name in place of the fixed one
    (env_files.own_ports): the one it asks for, or what PORT is in its repository, for the first
    command there. The addresses in the files lead to it."""
    found, seen = [], set()
    ports = {old: new for mark in marks.values() for old, new in mark.ports.items()}
    for each in commands:
        mark = marks.get(each.repo)
        port = ports.get(each.port) if each.port else None
        if mark and not each.port and each.repo not in seen:
            port = mark.port
        seen.add(each.repo)
        found.append(port)
    return found


def _ports(
    commands: list[run_commands.Command],
    own: chat_ports.Range | None,
    moved: list[int | None] | None = None,
) -> list[int]:
    """A port for each command, no two the same: the one in `moved`, else the one it asks for, when nothing listens there
    (another chat's may), else its own of the chat's: counted from the last, as the first is the
    PORT of the chat's agents. Only a listener is looked for: one that just closed leaves its port
    bound a while."""
    taken = {each.port for each in commands if each.port}
    ports = []
    for at, each in enumerate(commands):
        named = moved[at] if moved else None
        if named and named not in taken and not devserver.listened_on(named):
            taken.add(named)
            ports.append(named)
            continue
        if each.port and not devserver.listened_on(each.port):
            ports.append(each.port)
            continue
        # Its own first, then those that are no other command's.
        mine = [own.last - at, *range(own.last - len(commands), own.first - 1, -1)] if own else []
        port = next(
            (one for one in mine if one not in taken and not devserver.listened_on(one)), None
        )
        port = port or devserver.pick_port(None, taken, True)
        taken.add(port)
        ports.append(port)
    return ports
