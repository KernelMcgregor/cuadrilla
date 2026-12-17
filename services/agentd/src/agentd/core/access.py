"""Who calls through the MCP server, and where it may act.

The calling agent's id arrives in ORCH_AGENT_ID. An agent with a project (a lead and the
agents below it) is confined to that project: its agents, board items and runs. The top-level
orchestrator (no project) and the interactive `openfleet chat` session (no id) may act everywhere.
"""

from __future__ import annotations

import os
from typing import Any, Protocol

from .. import task_workflow
from ..errors import OrchestratorError
from ..models import Agent, Project
from ..store import ANYONE, Store


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def agent(self, agent_id: str) -> Agent: ...


class Caller:
    """The caller of one MCP tool call; `id` is "" for the interactive session."""

    def __init__(self, orch: Facade, agent_id: str | None) -> None:
        self.orch = orch
        self.id = agent_id or ""

    @classmethod
    def from_env(cls, orch: Facade) -> Caller:
        return cls(orch, os.environ.get("ORCH_AGENT_ID"))

    def agent(self) -> Agent | None:
        """The calling agent; None for the interactive session."""
        agent_id = self.id
        return self.orch.agent(agent_id) if agent_id else None

    def scoped(self) -> bool:
        """True when the caller is an agent confined to one project."""
        caller = self.agent()
        return bool(caller and caller.project)

    def project(self, project: str | None) -> str:
        """Resolve the project argument; agents are confined to their own project."""
        caller = self.agent()
        if caller and caller.project:
            if project and project != caller.project:
                raise OrchestratorError(f"you may only act within project '{caller.project}'")
            return caller.project
        if not project:
            raise OrchestratorError("project is required")
        return project

    def own(self, agent_id: str) -> str:
        caller = self.agent()
        if caller and caller.project and self.orch.agent(agent_id).project != caller.project:
            raise OrchestratorError(f"agent '{agent_id}' is outside project '{caller.project}'")
        return agent_id

    def projects(self) -> list[Project]:
        """The registered projects the caller may see."""
        caller = self.agent()
        return [
            project
            for project in self.orch.store.list_projects()
            if not (caller and caller.project) or project.name == caller.project
        ]

    def sender(self) -> str | None:
        return self.id or None

    def acts_as(self) -> Any:
        """Whose queued runs the caller may withdraw or replace: its own; the interactive
        session may act on any run."""
        return self.sender() or ANYONE


def is_lead(orch: Facade, agent: Agent) -> bool:
    """Whether the agent's role is a lead role; a role that cannot be loaded is not."""
    return lead_role(orch.store, agent)


def lead_role(store: Store, agent: Agent) -> bool:
    """is_lead with the store only (the runner has no facade)."""
    return task_workflow.is_lead(store, agent)


def team(orch: Facade, agent: Agent) -> list[Agent]:
    """Whom the agent may message, in the order they were created: its parent and the
    agents with the same parent, and for a lead every agent below it as well; in a task
    whose workflow sets `messaging.scope: task`, every agent of the task too. Never
    itself, and never an agent of another project (nor the orchestrator, which has none)."""
    return members(orch.store, agent)


def members(store: Store, agent: Agent) -> list[Agent]:
    """team with the store only (the runner has no facade)."""
    agents = store.list_agents(agent.project) if agent.project else []
    reached = descendants(agents, agent.id) if lead_role(store, agent) else set()
    if task_workflow.messaging(store, agent).scope == task_workflow.TASK:
        reached |= {other.id for other in task_workflow.task_agents(store, agent)}
    return [
        other
        for other in agents
        if other.id != agent.id
        and (
            other.id in reached
            or (agent.parent_id is not None and other.id == agent.parent_id)
            or (agent.parent_id is not None and other.parent_id == agent.parent_id)
        )
    ]


def descendants(agents: list[Agent], agent_id: str) -> set[str]:
    """The ids of every agent below `agent_id` among `agents`."""
    children: dict[str | None, list[str]] = {}
    for other in agents:
        children.setdefault(other.parent_id, []).append(other.id)
    found: set[str] = set()
    pending = list(children.get(agent_id, []))
    while pending:
        current = pending.pop()
        if current not in found:
            found.add(current)
            pending += children.get(current, [])
    return found


def team_lead(orch: Facade, agent: Agent) -> str | None:
    """The lead whose team the agent's messages belong to: the agent itself when it is a
    lead, else the nearest lead above it (None: there is none)."""
    seen: set[str] = set()
    current: Agent | None = agent
    while current and current.id not in seen:
        if is_lead(orch, current):
            return current.id
        seen.add(current.id)
        current = orch.store.get_agent(current.parent_id) if current.parent_id else None
    return None


def lineage(orch: Facade, agent_id: str) -> set[str]:
    """The agent and its ancestors."""
    seen: set[str] = set()
    current = orch.store.get_agent(agent_id)
    while current and current.id not in seen:
        seen.add(current.id)
        current = orch.store.get_agent(current.parent_id) if current.parent_id else None
    return seen
