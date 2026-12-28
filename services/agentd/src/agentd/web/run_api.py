"""The run commands' JSON API (core/run_commands.py): read a project's, confirm them, and what a
chat runs. `routes` is mounted by app.py, which also refuses another site's page (own_site)."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from starlette.requests import Request
from starlette.routing import Route

from .. import owner
from ..service import Orchestrator, OrchestratorError
from .board_api import api


def read(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{project, confirmed, commands, detected, repos} (project_commands)."""
    return orch.project_commands(request.path_params["name"])


def confirm(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`commands`: [{repo, name, command, port}], or null to find them again."""
    if not isinstance(body, dict) or "commands" not in body:
        raise OrchestratorError("give 'commands'")
    proof = request.headers.get(owner.HEADER)  # the desktop app's (owner.py)
    return orch.confirm_project_commands(request.path_params["name"], body["commands"], proof)


def to_run(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`name`: only that one. {commands: [{name, command, cwd, env}]} for the terminals."""
    name = body.get("name") if isinstance(body, dict) else None
    if name is not None and not isinstance(name, str):
        raise OrchestratorError("'name' must be a text")
    return {"commands": orch.commands_to_run(request.path_params["agent_id"], name)}


def routes(guard: Callable[[Any], Any]) -> list[Route]:
    """The routes, each behind `guard`: they read the owner's files."""
    return [
        Route("/api/projects/{name}/run-commands", guard(api(read))),
        Route("/api/projects/{name}/run-commands", guard(api(confirm)), methods=["POST"]),
        Route("/api/agents/{agent_id}/run-commands", guard(api(to_run)), methods=["POST"]),
    ]
