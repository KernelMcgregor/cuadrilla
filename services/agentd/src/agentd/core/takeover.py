"""Taking over an agent's conversation and handing it back (docs/adr/0005-take-over.md).

While the user drives the agent interactively (its provider's attach command, such as
`claude --resume <session>`, in its worktree), no turn of it starts: messages, compactions
and notifications queue, and their runners keep waiting. Handing back lets them run in
their usual order."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

from .. import git, providers
from ..errors import OrchestratorError
from ..models import Agent
from ..store import Store
from . import folders, worktrees


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def agent(self, agent_id: str) -> Agent: ...


@dataclass(frozen=True)
class Takeover:
    """What to run, and where, to drive the agent's conversation."""

    argv: list[str]
    cwd: str


def take_over(orch: Facade, agent_id: str, by: str) -> Takeover:
    """Pause the agent for the user (`by`: who drives it, such as 'cli' or 'desktop') and
    return its attach command. Refused while a turn runs (stop it or wait), when the agent
    has no session to continue, or when someone has it taken over already."""
    agent = orch.agent(agent_id)
    if not agent.session_id:
        raise OrchestratorError(f"{agent.id} has no session yet")
    # Before the pause: a provider that cannot build its command leaves nothing paused.
    project = orch.store.get_project(agent.project) if agent.project else None
    in_folder = project is not None and folders.on_checkouts(orch.store, agent, project)
    cwd = project.path if project and in_folder else agent.cwd  # where its session is
    taken = Takeover(providers.get(agent.provider).attach_command(agent), cwd)
    refusal = orch.store.pause_for_user(agent.id, by)
    if refusal:
        raise OrchestratorError(f"cannot take over {agent.id}: {refusal}")
    try:
        worktrees.bring_back(orch.store, agent)
    except (git.GitError, OSError) as exc:
        orch.store.resume_from_user(agent.id)
        raise OrchestratorError(f"cannot take over {agent.id}: {exc}") from None
    return taken


def hand_back(orch: Facade, agent_id: str) -> bool:
    """End the take-over: the agent's queued turns run again. False: it was not taken over."""
    return orch.store.resume_from_user(orch.agent(agent_id).id)
