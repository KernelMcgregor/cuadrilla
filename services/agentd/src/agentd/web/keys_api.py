"""The JSON API of the connections' keys (core/mcp.py): the owner sets and removes one. Which
there are is in the server's entry; no answer holds a key. `routes` is mounted by app.py, which
also refuses another site's page (own_site)."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from starlette.requests import Request
from starlette.routing import Route

from .. import owner
from ..service import Orchestrator, OrchestratorError
from .board_api import api


def save(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`variable` and its `value`. Returns the server's entry. The owner's (owner.py)."""
    if not isinstance(body, dict) or not {"variable", "value"} <= body.keys():
        raise OrchestratorError("give 'variable' and 'value'")
    name, proof = request.path_params["name"], request.headers.get(owner.HEADER)
    return orch.mcp_set_key(name, body["variable"], body["value"], proof=proof)


def remove(orch: Orchestrator, request: Request, body: dict[str, Any]) -> dict[str, Any]:
    """`variable`. Returns the server's entry. The owner's (owner.py)."""
    if not isinstance(body, dict) or "variable" not in body:
        raise OrchestratorError("give 'variable'")
    name, proof = request.path_params["name"], request.headers.get(owner.HEADER)
    return orch.mcp_remove_key(name, body["variable"], proof=proof)


def routes(guard: Callable[[Any], Any]) -> list[Route]:
    return [
        Route("/api/mcp/servers/{name}/keys", guard(api(save)), methods=["POST"]),
        Route("/api/mcp/servers/{name}/keys/remove", guard(api(remove)), methods=["POST"]),
    ]
