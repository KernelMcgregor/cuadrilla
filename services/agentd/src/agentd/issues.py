"""Issue statuses set by leads, and the issues they file and change (core/issue_actions.py), in the
trackers the desktop app holds (ADR 0015, ADR 0043).

The trackers (GitHub, `.agents/issues/`), the sign-ins to them and what agents may change are
the app's (apps/desktop/src/main/trackers.ts). It takes a status, or an action on issues, over
local HTTP, on the server of its browser tools (preview.py), from an agent with a token: an HMAC of
the agent's id under the app's secret. The token is good for these alone, so it can go where the
secret can't: into the configuration of any agent's `orch` server. With it the app changes
nothing that the owner has to confirm: what they did confirm is signed by this service
with the owner's secret (`confirmed_token`, owner.py), which no agent is given.
"""

from __future__ import annotations

import hashlib
import hmac
import http.client
import json
import os
from typing import Any
from urllib.parse import urlsplit

from . import owner, preview
from .errors import OrchestratorError
from .models import Agent

URL_ENV = "ORCH_ISSUES_URL"
TOKEN_ENV = "ORCH_ISSUES_TOKEN"
PATH = "/issues/status"  # apps/desktop/src/main/issueBridge.ts
ACTION_PATH = "/issues/action"
# The app may ask a host several things for one change (a GitHub Project: up to five requests).
TIMEOUT = 60.0
ACT_TIMEOUT = 300.0  # an epic with its issues is a hundred requests
CLOSED = "the desktop app can't be reached, so the status was not changed; go on without it"
NO_APP = (
    "issues are reached through the desktop app, which isn't running or didn't start this service:"
    " nothing was done. Tell the user to open it, then try again"
)
UNKNOWN = (
    "the desktop app stopped answering, so it is not known whether this was done: look for the"
    " issue before you try it again"
)


class NotKnown(OrchestratorError):
    """An action was cut off: it may have been done."""


_token: str | None = None  # once take_token has moved it out of os.environ


def token(secret: str, agent_id: str) -> str:
    """The same as the app's (issueBridge.ts); both test suites check one vector."""
    return hmac.new(secret.encode(), f"issues:{agent_id}".encode(), hashlib.sha256).hexdigest()


def confirmed_token(secret: str, agent_id: str) -> str:
    """Signs, with the owner's secret, what they confirmed; the same as the app's, as `token` is."""
    message = f"issues-confirmed:{agent_id}".encode()
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()


def passed_env(agent: Agent) -> dict[str, str]:
    """What the agent's `orch` server is given to reach the app; nothing without the app."""
    found = preview.configured()
    if found is None:
        return {}
    url, secret = found
    return {URL_ENV: url, TOKEN_ENV: token(secret, agent.id)}


def take_token() -> None:
    """Moves the token out of this process's environment and keeps it here: the turns this
    server starts are other agents'."""
    global _token
    _token = os.environ.pop(TOKEN_ENV, None) or _token


def reachable() -> bool:
    return bool(_token and os.environ.get(URL_ENV) and os.environ.get("ORCH_AGENT_ID"))


def set_status(issue: str | None, status: str) -> dict[str, Any]:
    """The issue as it is now; a refusal, of the app or of the tracker, says why."""
    if not reachable():
        raise OrchestratorError(CLOSED)
    url, agent_id = os.environ[URL_ENV], os.environ["ORCH_AGENT_ID"]
    asked = {"issue": issue, "status": status}
    try:
        return _post(url, PATH, asked, agent_id, _token or "", TIMEOUT, CLOSED)
    except (OSError, http.client.HTTPException, ValueError) as exc:
        raise OrchestratorError(CLOSED) from exc


def confirms() -> bool:
    """Whether this process can have the app do what the owner confirmed: the service it started."""
    return preview.configured() is not None and owner.held() is not None


def action(agent_id: str, asked: dict[str, Any], confirmed: bool = False) -> dict[str, Any]:
    """What the app says to `asked` (issueActions.ts), for the agent: a search, a read, a look at
    what an action would do, or the action. `confirmed`: the owner did, on a card."""
    found = preview.configured()
    if confirmed:
        secret = owner.held()
        if found is None or secret is None:
            raise OrchestratorError(NO_APP)
        url, bearer = found[0], confirmed_token(secret, agent_id)
    elif reachable() and os.environ["ORCH_AGENT_ID"] == agent_id:
        url, bearer = os.environ[URL_ENV], _token or ""
    elif found is not None:
        url, bearer = found[0], token(found[1], agent_id)
    else:
        raise OrchestratorError(NO_APP)
    acts = asked["do"] == "act"
    timeout = ACT_TIMEOUT if acts else TIMEOUT
    try:
        return _post(url, ACTION_PATH, asked, agent_id, bearer, timeout, NO_APP)
    except ConnectionRefusedError as exc:
        raise OrchestratorError(NO_APP) from exc
    except (OSError, http.client.HTTPException, ValueError) as exc:
        raise (NotKnown(UNKNOWN) if acts else OrchestratorError(NO_APP)) from exc


def _post(
    url: str,
    path: str,
    asked: dict[str, Any],
    agent_id: str,
    bearer: str,
    timeout: float,
    unsaid: str,
) -> dict[str, Any]:
    """The app's answer; its refusal is an OrchestratorError, with `unsaid` when it gives no why."""
    where = urlsplit(url)
    # Not urllib.request, which would send it through a configured proxy.
    connection = http.client.HTTPConnection(where.hostname or "", where.port, timeout=timeout)
    headers = {
        "Content-Type": "application/json",
        preview.AGENT_HEADER: agent_id,
        "Authorization": f"Bearer {bearer}",
    }
    try:
        connection.request("POST", path, json.dumps(asked), headers)
        response = connection.getresponse()
        reply = json.loads(response.read())
    finally:
        connection.close()
    if response.status != 200:
        raise OrchestratorError(str(reply.get("error") or unsaid))
    return reply
