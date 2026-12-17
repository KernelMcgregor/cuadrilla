"""The IDE's workflow editor's JSON API (core/workflow_editor.py): the workflows with their text
and fields, the JSON Schema, checking a workflow, and saving one. `ROUTES` is mounted by app.py,
behind its LocalOnly middleware like every route; the writes take a JSON body, which the
middleware already requires of every POST.

The reads hold the paths of the owner's files, so, like the code view's, they refuse a request
another site's page makes (code_api.foreign).
"""

from __future__ import annotations

from typing import Any

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from ..service import Orchestrator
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


@route("/api/workflows")
def listing(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`?project=`: that project's workflows too, and its repo as a place to save."""
    return orch.workflow_list(request.query_params.get("project") or None)


@route("/api/workflows/schema")
def schema(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    return orch.workflow_schema()


@route("/api/workflows/check", post=True)
def check(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`text` (YAML) or `data`: {text, data, error}."""
    return orch.workflow_check(text=body.get("text"), data=body.get("data"))


@route("/api/workflows/save", post=True)
def save(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`project`, `to` (repo or user), `text` or `data`, and `replace` to overwrite."""
    saved = orch.workflow_save(
        body.get("project") or None,
        str(body.get("to") or ""),
        text=body.get("text"),
        data=body.get("data"),
        replace=body.get("replace") is True,
    )
    return {"workflow": saved}
