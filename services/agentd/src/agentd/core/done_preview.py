"""The Preview of what *done* means (`preview`; core/done_check.py): the worktree's dev server
starts, and its page opens in the desktop app's browser without an error in the console.

The server is the first of `.claude/launch.json` (launch.py). One that runs already is used as it
is; one started here is stopped after. The page is opened through the browser tools the app serves
(preview.py), signed for the agent whose worktree it is, in a tab of its own that later checks use
again.
"""

from __future__ import annotations

import json
import re
import time
import urllib.request
from typing import Any

from .. import devserver, done_rounds, launch, preview
from ..errors import OrchestratorError
from ..models import Agent
from ..redact import redact
from ..store import Store
from ..textfmt import fit_line
from . import devservers

START_SECONDS = 90.0
LOOK_SECONDS = 3.0  # after the page has loaded: what its scripts say as they start
CALL_SECONDS = 60.0
SHOWN = 5  # errors listed
ERRORS = re.compile(r"^\[(?:error|exception|assert)\] ", re.MULTILINE)


class _Facade:
    """What core/devservers.py uses of the facade."""

    def __init__(self, store: Store) -> None:
        self.store = store

    def agent(self, agent_id: str) -> Agent:
        found = self.store.get_agent(agent_id)
        if found is None:
            raise OrchestratorError(f"unknown agent '{agent_id}'")
        return found


class ToolError(Exception):
    """A browser tool that failed; the message says why."""


def check(store: Store, owner: Agent) -> tuple[str, str | None]:
    """The check's state, and why it did not pass."""
    try:
        configs = launch.read(owner.cwd)
    except OrchestratorError as exc:
        return done_rounds.FAILED, f"The Preview cannot start: {exc}"
    if not configs:
        why = f"the project has no dev server in `{launch.LAUNCH_FILE}`"
        return done_rounds.UNCHECKED, f"The Preview is not checked: {why}."
    if preview.configured() is None:
        return done_rounds.UNCHECKED, "The Preview is not checked: only the app can open it."
    orch = _Facade(store)
    name = configs[0].name
    ran = any(each["name"] == name for each in devservers.dev_servers(orch, owner.id))
    try:
        server = devservers.dev_server_start(orch, owner.id, name)
    except OrchestratorError as exc:
        return done_rounds.FAILED, f"The Preview did not start: {exc}"
    try:
        return _look(owner, server)
    finally:
        if not ran:
            devservers.dev_server_stop(orch, owner.id, name)


def _look(owner: Agent, server: dict[str, Any]) -> tuple[str, str | None]:
    if not _listens(server):
        return done_rounds.FAILED, f"The Preview did not start: `{server['name']}` did not listen" \
            f" on port {server['port']} in {START_SECONDS:g} seconds"  # fmt: skip
    try:
        errors = _errors(owner, server["url"])
    except ToolError as exc:
        return done_rounds.FAILED, f"The Preview could not open {server['url']}: {exc}"
    except (OSError, ValueError) as exc:  # the app is gone, or answers something else
        return done_rounds.ERROR, f"The app could not open the Preview: {exc}"
    if not errors:
        return done_rounds.PASSED, None
    more = f"\n- and {len(errors) - SHOWN} more" if errors[SHOWN:] else ""
    listed = "\n".join(f"- {fit_line(redact(each), 300)}" for each in errors[:SHOWN])
    return done_rounds.FAILED, f"The Preview has errors in its console:\n{listed}{more}"


def _listens(server: dict[str, Any]) -> bool:
    deadline = time.monotonic() + START_SECONDS
    while time.monotonic() < deadline:
        if devserver.listened_on(server["port"]):
            return True
        if not devserver.alive(server["pid"], server["since"], server.get("kernel_start")):
            return False
        time.sleep(0.3)
    return False


def _errors(owner: Agent, url: str) -> list[str]:
    """The errors in the page's console once it has loaded. Raises ToolError, OSError and
    ValueError."""
    page = next(
        (
            line.split()[0]
            for line in _call(owner, "list_pages").splitlines()
            if "(you opened it)" in line and line.split()[1].startswith(url.rstrip("/"))
        ),
        None,
    )
    if page:
        _call(owner, "read_console", page=page, clear=True)
        _call(owner, "navigate_page", page=page, url=url)
    else:
        opened = re.match(r"Opened (\S+):", _call(owner, "open_page", url=url))
        if opened is None:
            raise ValueError("it did not say which page it opened")
        page = opened[1]
    time.sleep(LOOK_SECONDS)
    console = _call(owner, "read_console", page=page)
    return [line for line in console.splitlines() if ERRORS.match(line)]


def _call(owner: Agent, tool: str, **arguments: Any) -> str:
    """The text of one browser tool's answer."""
    wired = preview.wiring(owner)
    if isinstance(wired, str):
        raise OSError(wired)
    entry = wired.mcp_servers[preview.SERVER]
    body = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": tool, "arguments": arguments},
    }
    request = urllib.request.Request(
        entry["url"],
        json.dumps(body).encode(),
        {**entry["headers"], "Content-Type": "application/json"},
    )
    # The app is on the loopback: no proxy of the environment is asked.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(request, timeout=CALL_SECONDS) as reply:
        answer = json.loads(reply.read())
    if "error" in answer:
        raise ValueError(str(answer["error"].get("message")))
    result = answer["result"]
    text = "\n".join(each["text"] for each in result["content"] if each["type"] == "text")
    if result.get("isError"):
        raise ToolError(text)
    return text
