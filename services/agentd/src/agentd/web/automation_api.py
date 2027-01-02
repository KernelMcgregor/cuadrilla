"""The automation profiles' JSON API (core/automation.py): read one and change it. `ROUTES` is
mounted by app.py, behind its LocalOnly middleware like every route. `project` and `chat` name
the level: neither, the owner's defaults; the project; or one chat of it."""

from __future__ import annotations

from typing import Any

from starlette.requests import Request
from starlette.routing import Route

from ..service import Orchestrator, OrchestratorError
from .board_api import api

CHANGES = ("preset", "dials", "merge_branches", "plan_diagrams", "profile_wins")


def _level(given: Any) -> tuple[str | None, str | None]:
    names = given.get("project"), given.get("chat")
    if any(name is not None and not isinstance(name, str) for name in names):
        raise OrchestratorError("'project' and 'chat' must be texts")
    # An empty name must not reach another level: a chat's change would become the project's.
    if "" in names:
        raise OrchestratorError("'project' and 'chat' must not be empty")
    return names


def read(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`?project=&chat=`: the effective profile, each dial with its source. `?project=&preset=`:
    the one a new chat would have on that preset."""
    query = request.query_params
    return orch.automation_profile(*_level(query), preset=query.get("preset"))


def change(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`preset` (null: follow the level before), `dials` ({dial: value}, null takes one back)
    `merge_branches` (null takes the list back) and `plan_diagrams` (always, large or never; null
    takes it back); what is absent stays. `profile_wins`
    ({dial, file, on}): whether the project's profile wins over the skill at `file`. Returns
    the effective profile."""
    if not isinstance(body, dict):
        raise OrchestratorError("the body must be an object")
    if unknown := body.keys() - {"project", "chat", *CHANGES}:
        raise OrchestratorError(f"unknown: {', '.join(sorted(unknown))}")
    changes = {key: body[key] for key in CHANGES if key in body}
    if not changes:
        raise OrchestratorError(f"give one of: {', '.join(CHANGES)}")
    for key in ("dials", "profile_wins"):
        if key in changes and not isinstance(changes[key], dict):
            raise OrchestratorError(f"'{key}' must be an object")
    return orch.set_automation_profile(*_level(body), **changes)


ROUTES = [
    Route("/api/automation", api(read)),
    Route("/api/automation", api(change), methods=["POST"]),
]
