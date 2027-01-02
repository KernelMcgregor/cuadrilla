"""The JSON API of what a project keeps beside its profile: its run commands (core/run_commands.py),
read and confirmed, and what a chat runs; what sets up each new worktree (core/worktree_setup.py)
and which env files it gets (core/env_files.py);
its branch flow (core/branch_flow.py), and Release. `routes` is mounted by app.py, which also refuses another site's page (own_site)."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from starlette.requests import Request
from starlette.routing import Route

from .. import owner
from ..service import Orchestrator, OrchestratorError
from .board_api import api

TEXTS = ("repo", "work", "release", "prefix")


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


def setup(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """What sets up each new worktree of the project (project_setup)."""
    return orch.project_setup(request.path_params["name"])


def confirm_setup(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`repo` and its `command`: "" for none, null to find it again. The owner's (owner.py)."""
    if not isinstance(body, dict) or not {"repo", "command"} <= body.keys():
        raise OrchestratorError("give 'repo' and 'command'")
    proof = request.headers.get(owner.HEADER)
    name = request.path_params["name"]
    return orch.confirm_project_setup(name, body["repo"], body["command"], proof)


def env_files(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """Which env files each new worktree of the project gets (project_env_files)."""
    return orch.project_env_files(request.path_params["name"])


def choose_env_files(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`repo`, and what changes of `mode`, `files` (null: those found) and `start`. The owner's."""
    if not isinstance(body, dict) or "repo" not in body:
        raise OrchestratorError("give 'repo' and what to change")
    proof = request.headers.get(owner.HEADER)
    return orch.set_project_env_files(request.path_params["name"], body, proof)


def flow(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """The project's branch flow (project_branch_flow)."""
    return orch.project_branch_flow(request.path_params["name"])


def change_flow(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`repo` with `work` and `release` (null: the default), `release_button`, `prefix`: what is
    absent stays. Returns the flow. The owner's (owner.py)."""
    if not isinstance(body, dict) or not body:
        raise OrchestratorError("give what to change")
    if any(body.get(k) is not None and not isinstance(body[k], str) for k in TEXTS):
        raise OrchestratorError(f"{', '.join(TEXTS)} must be texts")
    proof = request.headers.get(owner.HEADER)
    return orch.set_branch_flow(request.path_params["name"], body, proof)


def release(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """{repos}: the pull request of each repository with something to release (release)."""
    return orch.release(request.path_params["name"])


def routes(guard: Callable[[Any], Any]) -> list[Route]:
    """The routes, each behind `guard`: they read the owner's files."""
    return [
        Route("/api/projects/{name}/run-commands", guard(api(read))),
        Route("/api/projects/{name}/run-commands", guard(api(confirm)), methods=["POST"]),
        Route("/api/agents/{agent_id}/run-commands", guard(api(to_run)), methods=["POST"]),
        Route("/api/projects/{name}/setup", guard(api(setup))),
        Route("/api/projects/{name}/setup", guard(api(confirm_setup)), methods=["POST"]),
        Route("/api/projects/{name}/env-files", guard(api(env_files))),
        Route("/api/projects/{name}/env-files", guard(api(choose_env_files)), methods=["POST"]),
        Route("/api/projects/{name}/branch-flow", guard(api(flow))),
        Route("/api/projects/{name}/branch-flow", guard(api(change_flow)), methods=["POST"]),
        Route("/api/projects/{name}/release", guard(api(release)), methods=["POST"]),
    ]
