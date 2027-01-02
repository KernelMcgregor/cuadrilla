"""The desktop app's browser tools for agents (packages/browser-tools, ADR 0005): the
`preview` capability's MCP server, signed for each agent.

The desktop app serves the tools over local HTTP and passes the service it starts the server's
URL and a secret (URL_ENV, SECRET_ENV). A Claude turn with `preview` on gets the server as an
`http` entry whose headers name the agent and its worktree, with an HMAC of the two under the
secret; the app acts only for a caller whose signature checks out, and shows it only its own
tabs and those you shared with it.

The secret never reaches what an agent runs: runner._child_env removes it from the turn's
environment. It reaches a Claude lead's own `orch` server (runner.mcp_server), whose config
file is private, because that server starts the turns of the lead's sub-agents.
"""

from __future__ import annotations

import hashlib
import hmac
import os
from urllib.parse import quote

from .models import Agent
from .providers.base import Wiring

URL_ENV = "OPENFLEET_BROWSER_URL"
SECRET_ENV = "OPENFLEET_BROWSER_SECRET"
SERVER = "preview"  # the tools are mcp__preview__<tool> in a turn
# As the app reads them (case doesn't matter). Internal names: they keep the project's former
# name through a rename (docs/adr/0004-working-name.md).
AGENT_HEADER = "X-Openfleet-Agent"
WORKTREE_HEADER = "X-Openfleet-Worktree"

NO_DESKTOP = (
    "needs the desktop app: only a service it started has its browser tools"
    f" ({URL_ENV} and {SECRET_ENV} are not set)"
)


_taken: str | None = None  # the secret, once take_secret has moved it out of os.environ


def take_secret() -> None:
    """Moves the secret out of this process's environment and keeps it here, so nothing this
    process starts inherits it (git, a project's hooks, the CLI): a runner calls it first."""
    global _taken
    secret = os.environ.pop(SECRET_ENV, None)
    if secret:
        _taken = secret


def configured() -> tuple[str, str] | None:
    """The server's URL and the secret, when this process was given both."""
    url, secret = os.environ.get(URL_ENV, ""), os.environ.get(SECRET_ENV) or _taken or ""
    return (url, secret) if url and secret else None


def own_env() -> dict[str, str]:
    """The two variables, for a process of ours that opens a page itself (core/done_check.py) and
    calls take_secret first; {} without the desktop."""
    found = configured()
    return {URL_ENV: found[0], SECRET_ENV: found[1]} if found else {}


def sign(secret: str, agent_id: str, worktree: str) -> str:
    """The hex HMAC-SHA256 of `agent + "\\n" + worktree`: the same as the app's
    (packages/browser-tools/src/auth.ts); both test suites check one vector."""
    message = f"{agent_id}\n{worktree}".encode()
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()


def wiring(agent: Agent) -> Wiring | str:
    """The server for the agent's turn, signed for it and its worktree (its working
    directory, whose preview session its tabs use); the reason it can't have one otherwise."""
    found = configured()
    if found is None:
        return NO_DESKTOP
    url, secret = found
    entry = {
        "type": "http",
        "url": url,
        "headers": {
            AGENT_HEADER: agent.id,
            # A header holds ASCII only: the app decodes it (decodeURIComponent).
            WORKTREE_HEADER: quote(agent.cwd, safe=""),
            "Authorization": f"Bearer {sign(secret, agent.id, agent.cwd)}",
        },
    }
    return Wiring(mcp_servers={SERVER: entry}, mcp_tools=True)


def passed_env(agent: Agent) -> dict[str, str]:
    """What a lead's `orch` server is given of the two, so that the turns it starts for
    sub-agents can sign theirs: a Claude lead's only (its MCP config is a private file)."""
    found = configured()
    if found is None or agent.provider != "claude":
        return {}
    return {URL_ENV: found[0], SECRET_ENV: found[1]}
