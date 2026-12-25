"""The memory dialog's JSON API (core/memories.py): list and search entries, add, edit, validate
and delete one. `ROUTES` is mounted by app.py, behind its LocalOnly middleware like every route.

Memory may hold the owner's private notes, so the listing, like the code view's routes, refuses
a request another site's page makes (code_api.foreign). The writes take a JSON body, which the
middleware already requires of every POST. An entry is named by `project` (absent: the user
location only), `scope` and `id`.
"""

from __future__ import annotations

from typing import Any

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from ..service import Orchestrator, OrchestratorError
from .board_api import api
from .code_api import foreign

ROUTES: list[Route] = []


def route(path: str, post: bool = False) -> Any:
    """Add the handler below, handler(orch, request, body), to ROUTES at `path`."""

    def add(handler: Any) -> Any:
        endpoint = api(handler)

        async def guarded(request: Request) -> Response:
            if foreign(request):
                return JSONResponse({"error": "cross-origin request refused"}, status_code=403)
            return await endpoint(request)

        ROUTES.append(Route(path, guarded, methods=["POST"] if post else ["GET"]))
        return handler

    return add


def named(body: dict[str, Any]) -> tuple[str | None, str, str]:
    """The (project, scope, id) of the entry a write names."""
    scope, entry_id = body.get("scope"), body.get("id")
    if not isinstance(scope, str) or not isinstance(entry_id, str) or not entry_id:
        raise OrchestratorError("'scope' and 'id' are required")
    return body.get("project") or None, scope, entry_id


@route("/api/memory")
def listing(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`?project=&scope=&type=&q=&all=1`: the entries with their flags."""
    query = request.query_params
    entries = orch.memory_list(
        query.get("project") or None,
        query.get("scope") or None,
        query.get("type") or None,
        query.get("q") or None,
        all=query.get("all") in ("1", "true"),
        told=True,
    )
    return {"entries": entries}


@route("/api/memory/add", post=True)
def add(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`entry`: the title, body and type of a note of the owner's own, for `scope`."""
    scope, entry = body.get("scope"), body.get("entry")
    if not isinstance(scope, str) or not isinstance(entry, dict):
        raise OrchestratorError("'scope' and 'entry' are required")
    return {"entry": orch.memory_add(body.get("project") or None, scope, entry)}


@route("/api/memory/edit", post=True)
def edit(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`changes`: any of title, body, type, paths and expires ("" clears those two), and
    global (true or false, a user entry only)."""
    changes = body.get("changes")
    if not isinstance(changes, dict):
        raise OrchestratorError("'changes' must be an object")
    return {"entry": orch.memory_edit(*named(body), changes)}


@route("/api/memory/validate", post=True)
def validate(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    return {"entry": orch.memory_validate(*named(body))}


@route("/api/memory/move", post=True)
def move(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`to`: project, user or private, whom the entry applies to from now on."""
    to = body.get("to")
    if not isinstance(to, str):
        raise OrchestratorError("'to' must name a scope")
    return {"entry": orch.memory_move(*named(body), to)}


@route("/api/memory/delete", post=True)
def delete(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    return {"entry": orch.memory_remove(*named(body))}
