"""What agents may do with the connections (connection_access.py, outside_changes.py), which the
owner sees and sets, the calls a turn makes to them, and what an agent says of a change before it asks for it.

What agents may do is the owner's alone to change, by their secret (owner.py).
"""

from __future__ import annotations

import contextlib
from typing import Any, Protocol

from .. import capabilities, connection_access, outside_changes, step_runs, task_workflow
from .. import mcp as mcp_servers
from ..errors import OrchestratorError
from ..models import Agent, Project, Run
from ..store import Store
from . import open_pr, steps


class Facade(Protocol):
    """What these functions use of the facade."""

    store: Store

    def project(self, name: str) -> Project: ...

    def agent(self, agent_id: str) -> Agent: ...

    def send(self, agent_id: str, message: str) -> Run: ...

    def project_connection(
        self, project_name: str, name: str, proof: str | None = None
    ) -> dict[str, Any]: ...


# -- what the owner sees and sets -----------------------------------------------------------------


def shown(store: Store, name: str, project: str) -> dict[str, Any]:
    """{access, always_asks, tools} of a connection, which core/connections.py shows with the rest:
    `always_asks`: it is for production; `tools`: connection_access.tools, known once a turn has
    had it."""
    found = connection_access.find(store, name, project)
    return {
        "access": found.access if found else connection_access.OFF,
        "always_asks": found is None or found.production,
        "tools": connection_access.tools(store, name),
    }


def set_connection(
    orch: Facade,
    project: str,
    name: str,
    access: Any = None,
    environment: Any = None,
    proof: str | None = None,
) -> dict[str, Any]:
    """Set what the project's agents may do with the connection (connection_access.ACCESS), and what it
    is for in every project ('test' or 'production'). It counts from an agent's next call. `proof`:
    the owner's secret. Returns project_connection."""
    open_pr.owner_only(proof)
    try:
        connection_access.change(orch.store, name, orch.project(project).name, access, environment)
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None
    return orch.project_connection(project, name, proof)


def look_at_tools(
    orch: Facade, project: str, name: str, tools: Any, proof: str | None = None
) -> dict[str, Any]:
    """The owner looked at these tools (connection_access.look), in every project. Returns
    project_connection."""
    open_pr.owner_only(proof)
    try:
        connection_access.look(orch.store, name, tools)
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None
    return orch.project_connection(project, name, proof)


# -- a turn ---------------------------------------------------------------------------------------


def held(granted: capabilities.Resolution) -> tuple[str, ...]:
    """The connections a turn has: the MCP servers added in cuadrilla that are on."""
    return tuple(
        mcp_servers.server_name(item.name)
        for item in granted.items
        if item.kind == capabilities.MCP_KIND and item.state == capabilities.ON
    )


def has_connections(orch: Facade, agent: Agent) -> bool:
    """Whether the agent's turns have a connection, and so the tool describe_change."""
    return bool(held(capabilities.resolve(orch.store, agent)))


def calls(
    store: Store, agent: Agent, run_id: int, granted: capabilities.Resolution, planning: bool
) -> outside_changes.Calls:
    """Who decides the calls of the agent's turn that starts now. `planning`: its plan is not
    approved yet."""
    outside_changes.forget_words(store, agent.id)
    lead = task_workflow.lead_of(store, agent) if agent.project else None
    run = step_runs.latest(store, lead.id) if lead else None
    not_now = None
    if planning:
        not_now = "planning"
    elif run is not None and run.trial:
        not_now = "trial"
    elif steps.reads_only(store, agent):
        not_now = "reads_only"
    return outside_changes.Calls(store, agent, run_id, held(granted), not_now)


def describe_change(orch: Facade, agent_id: str, **said: Any) -> None:
    """outside_changes.describe, by the agent."""
    try:
        outside_changes.describe(orch.store, orch.agent(agent_id), **said)
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None


def run_out(orch: Facade) -> None:
    """Close the cards that waited too long, and tell their agents, which wait for the answer."""
    for card in outside_changes.run_out(orch.store):
        with contextlib.suppress(OrchestratorError):  # gone, or it takes no message now
            orch.send(card.agent_id, outside_changes.ran_out(card))
