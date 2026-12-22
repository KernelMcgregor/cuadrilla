"""Issue statuses set by leads, in the trackers the desktop app holds (ADR 0015).

The trackers (GitHub, `.agents/issues/`), the sign-ins to them and what agents may change are
the app's (apps/desktop/src/main/trackers.ts). It takes a status over local HTTP, on the server
of its browser tools (preview.py), from an agent with a token: an HMAC of the agent's id under
the app's secret. The token is good for this alone, so it can go where the secret can't: into
the configuration of any agent's `orch` server.
"""

from __future__ import annotations

import hashlib
import hmac
import http.client
import json
import os
from typing import Any
from urllib.parse import urlsplit

from . import preview
from .errors import OrchestratorError
from .models import Agent

URL_ENV = "ORCH_ISSUES_URL"
TOKEN_ENV = "ORCH_ISSUES_TOKEN"
PATH = "/issues/status"  # apps/desktop/src/main/issueBridge.ts
# The app may ask a host several things for one change (a GitHub Project: up to five requests).
TIMEOUT = 60.0
CLOSED = "the desktop app can't be reached, so the status was not changed; go on without it"

_token: str | None = None  # once take_token has moved it out of os.environ


def token(secret: str, agent_id: str) -> str:
    """The same as the app's (issueBridge.ts); both test suites check one vector."""
    return hmac.new(secret.encode(), f"issues:{agent_id}".encode(), hashlib.sha256).hexdigest()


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
    where = urlsplit(os.environ[URL_ENV])
    # Not urllib.request, which would send it through a configured proxy.
    connection = http.client.HTTPConnection(where.hostname or "", where.port, timeout=TIMEOUT)
    try:
        connection.request(
            "POST",
            PATH,
            json.dumps({"issue": issue, "status": status}),
            {
                "Content-Type": "application/json",
                preview.AGENT_HEADER: os.environ["ORCH_AGENT_ID"],
                "Authorization": f"Bearer {_token}",
            },
        )
        response = connection.getresponse()
        reply = json.loads(response.read())
    except (OSError, http.client.HTTPException, ValueError) as exc:
        raise OrchestratorError(CLOSED) from exc
    finally:
        connection.close()
    if response.status != 200:
        raise OrchestratorError(str(reply.get("error") or CLOSED))
    return reply
