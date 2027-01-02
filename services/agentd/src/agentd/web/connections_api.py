"""The JSON API of a project's connections (core/connections.py): the services it uses, connected,
checked, signed in to and disconnected, and what agents may do with each
(core/connection_access.py). All of it is the owner's: where the service holds the
owner's secret, each call carries it (owner.py), which an agent can't. `routes` is mounted by
app.py, which also refuses another site's page (own_site)."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from starlette.requests import Request
from starlette.routing import Route

from .. import owner
from ..service import Orchestrator, OrchestratorError
from .board_api import api


def _given(body: Any) -> dict[str, Any]:
    if not isinstance(body, dict):
        raise OrchestratorError("expected an object")
    return body


def _flag(body: Any, key: str) -> bool:
    value = _given(body).get(key, False)
    if not isinstance(value, bool):
        raise OrchestratorError(f"'{key}' must be true or false")
    return value


def _which(request: Request) -> tuple[str, str]:
    return request.path_params["name"], request.path_params["connection"]


def read(orch: Orchestrator, request: Request, body: Any) -> dict[str, Any]:
    """{project, connections, services} (project_connections), with the statuses last seen."""
    proof = request.headers.get(owner.HEADER)
    return orch.project_connections(request.path_params["name"], proof)


def connect(orch: Orchestrator, request: Request, body: Any) -> dict[str, Any]:
    """`service`, or `url` with `headers` or `command` with `args` and `env`, and a `title`;
    `environment`: test or production; `every_project`. Returns the connection."""
    proof = request.headers.get(owner.HEADER)
    return orch.connect(request.path_params["name"], _given(body), proof)


def check(orch: Orchestrator, request: Request, body: Any) -> dict[str, Any]:
    """Read the statuses older than ten minutes, as the page opens; with `now`, all (Check now).
    `connection`: only that one's. Returns what `read` does."""
    name, now = _given(body).get("connection"), _flag(body, "now")
    if name is not None and not isinstance(name, str):
        raise OrchestratorError("'connection' must be a text")
    proof = request.headers.get(owner.HEADER)
    return orch.check_connections(request.path_params["name"], name, now, proof)


def sign_in(orch: Orchestrator, request: Request, body: Any) -> dict[str, Any]:
    """Open the browser to sign in, or to sign in again. `claude_code`: the owner agrees that the
    service is added to their own Claude Code configuration. Returns the connection."""
    proof = request.headers.get(owner.HEADER)
    return orch.sign_in(*_which(request), _flag(body, "claude_code"), proof)


def cancel(orch: Orchestrator, request: Request, body: Any) -> dict[str, Any]:
    """Stop the sign-in under way. Returns the connection."""
    return orch.cancel_sign_in(*_which(request), request.headers.get(owner.HEADER))


def disconnect(orch: Orchestrator, request: Request, body: Any) -> dict[str, Any]:
    """{removed, note}: `note`, what is left for the owner to do."""
    return orch.disconnect(*_which(request), request.headers.get(owner.HEADER))


def access(orch: Orchestrator, request: Request, body: Any) -> dict[str, Any]:
    """Set what the project's agents may do with it (`access`), and what it is for
    (`environment`). Returns the connection."""
    given, proof = _given(body), request.headers.get(owner.HEADER)
    return orch.set_connection(
        *_which(request), given.get("access"), given.get("environment"), proof
    )


def tools(orch: Orchestrator, request: Request, body: Any) -> dict[str, Any]:
    """Say which of its `tools` only look things up. Returns the connection."""
    proof = request.headers.get(owner.HEADER)
    return orch.look_at_tools(*_which(request), _given(body).get("tools"), proof)


def routes(guard: Callable[[Any], Any]) -> list[Route]:
    """The routes, each behind `guard`."""
    every = "/api/projects/{name}/connections"
    one = every + "/{connection}"
    return [
        Route(every, guard(api(read))),
        Route(every, guard(api(connect)), methods=["POST"]),
        Route(every + "/check", guard(api(check)), methods=["POST"]),
        Route(one + "/sign-in", guard(api(sign_in)), methods=["POST"]),
        Route(one + "/cancel", guard(api(cancel)), methods=["POST"]),
        Route(one + "/disconnect", guard(api(disconnect)), methods=["POST"]),
        Route(one + "/access", guard(api(access)), methods=["POST"]),
        Route(one + "/tools", guard(api(tools)), methods=["POST"]),
    ]
