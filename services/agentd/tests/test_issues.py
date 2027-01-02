"""Issue statuses that leads set through the desktop app (issues.py, ADR 0015)."""

from __future__ import annotations

import json
import os
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any

import pytest

from agentd import issues, mcp_server, owner, preview, runner
from agentd.errors import OrchestratorError
from agentd.models import Agent
from agentd.service import Orchestrator

SECRET = "test-secret"
AGENT = "fix-login-3f2a"
# The same vector is in apps/desktop/tests/trackers.test.ts: the two must agree.
VECTOR = "2b7661e19330fed6d23f3b304f1b96d18882acd523f49f3ef89893482ac075c0"
# The same vector is in apps/desktop/tests/issue-actions.test.ts.
CONFIRMED = "56f7cfe88e23242c0253b499003a813fa57b465b46d740f2d06c96f761f8f9ff"


def agent(provider: str = "claude") -> Agent:
    return Agent(
        id=AGENT, project="my-app", name="fix-login", role="lead", provider=provider, cwd="/tmp/a"
    )


class App:
    """The desktop app's end: what it was asked, and what it answers."""

    def __init__(self) -> None:
        self.asked: list[tuple[str, Any, dict[str, str]]] = []
        self.answer: tuple[int, bytes] = (200, b'{"issue": "#12", "status": "Done"}')
        app = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                body = self.rfile.read(int(self.headers["Content-Length"]))
                headers = {name.lower(): value for name, value in self.headers.items()}
                app.asked.append((self.path, json.loads(body), headers))
                self.send_response(app.answer[0])
                self.end_headers()
                self.wfile.write(app.answer[1])

            def log_message(self, *args: Any) -> None:
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}/mcp"


@pytest.fixture(autouse=True)
def no_token(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (issues.URL_ENV, issues.TOKEN_ENV, preview.URL_ENV, preview.SECRET_ENV):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(issues, "_token", None)
    monkeypatch.setattr(preview, "_taken", None)


@pytest.fixture
def app(monkeypatch: pytest.MonkeyPatch) -> Iterator[App]:
    app = App()
    thread = threading.Thread(target=app.server.serve_forever, daemon=True)
    thread.start()
    monkeypatch.setenv(issues.URL_ENV, app.url)
    monkeypatch.setenv(issues.TOKEN_ENV, VECTOR)
    monkeypatch.setenv("ORCH_AGENT_ID", AGENT)
    issues.take_token()
    yield app
    app.server.shutdown()
    app.server.server_close()
    thread.join()


@pytest.mark.parametrize("provider", ["claude", "codex"])
def test_every_provider_gets_a_token_but_not_the_secret_for_it(
    monkeypatch: pytest.MonkeyPatch, provider: str
) -> None:
    assert issues.passed_env(agent(provider)) == {}
    monkeypatch.setenv(preview.URL_ENV, "http://127.0.0.1:41234/mcp")
    monkeypatch.setenv(preview.SECRET_ENV, SECRET)
    env = runner.mcp_server(agent(provider)).env
    assert env[issues.TOKEN_ENV] == VECTOR
    assert env[issues.URL_ENV] == "http://127.0.0.1:41234/mcp"
    assert SECRET not in issues.passed_env(agent(provider)).values()


def test_the_token_does_not_sign_for_the_browser_tools() -> None:
    assert issues.token(SECRET, AGENT) == VECTOR
    assert preview.sign(SECRET, AGENT, "/tmp/a") != VECTOR


def test_it_asks_the_app_as_the_agent(app: App) -> None:
    assert issues.TOKEN_ENV not in os.environ  # nothing this server starts inherits it
    reply = mcp_server.set_issue_status("Done")
    assert reply == {"issue": "#12", "status": "Done"}
    mcp_server.set_issue_status("Done", "T-3")
    (path, body, headers), (_, named, _) = app.asked
    assert path == "/issues/status"
    assert body == {"issue": None, "status": "Done"}
    assert named == {"issue": "T-3", "status": "Done"}
    assert headers[preview.AGENT_HEADER.lower()] == AGENT
    assert headers["authorization"] == f"Bearer {VECTOR}"


def test_a_refusal_carries_the_apps_reason(app: App) -> None:
    app.answer = (409, b'{"error": "There is no status Doing."}')
    with pytest.raises(OrchestratorError, match="There is no status Doing"):
        issues.set_status("12", "Doing")


def test_an_app_that_is_gone_or_answers_nonsense_is_said_so(
    app: App, monkeypatch: pytest.MonkeyPatch
) -> None:
    app.answer = (200, b"<html>")
    with pytest.raises(OrchestratorError, match="can't be reached"):
        issues.set_status(None, "Done")
    monkeypatch.setenv(issues.URL_ENV, "http://127.0.0.1:1/mcp")
    with pytest.raises(OrchestratorError, match="can't be reached"):
        issues.set_status(None, "Done")


def test_what_the_owner_confirmed_is_signed_by_the_service_alone(
    app: App, monkeypatch: pytest.MonkeyPatch
) -> None:
    app.answer = (200, b'{"done": []}')
    asked = {"do": "act", "action": "close"}
    with pytest.raises(OrchestratorError, match="through the desktop app"):
        issues.action(AGENT, asked, confirmed=True)
    issues.action(AGENT, asked)
    monkeypatch.setenv(preview.URL_ENV, app.url)
    monkeypatch.setenv(preview.SECRET_ENV, SECRET)
    assert not issues.confirms()
    with pytest.raises(OrchestratorError, match="through the desktop app"):
        issues.action(AGENT, asked, confirmed=True)  # all that a Claude lead's server has
    monkeypatch.setenv(owner.ENV, "owner-secret")
    assert issues.confirms()
    assert issues.action(AGENT, asked, confirmed=True) == {"done": []}
    assert [path for path, _, _ in app.asked] == ["/issues/action"] * 2
    bearers = [headers["authorization"] for _, _, headers in app.asked]
    assert bearers == [f"Bearer {VECTOR}", f"Bearer {CONFIRMED}"]


def test_an_action_says_whether_it_can_have_been_done(
    app: App, monkeypatch: pytest.MonkeyPatch
) -> None:
    app.answer = (200, b"<html>")  # it stopped halfway through its answer
    with pytest.raises(OrchestratorError, match="not known whether this was done"):
        issues.action(AGENT, {"do": "act"})
    with pytest.raises(OrchestratorError, match="nothing was done"):
        issues.action(AGENT, {"do": "look"})
    monkeypatch.setenv(issues.URL_ENV, "http://127.0.0.1:1/mcp")
    with pytest.raises(OrchestratorError, match="nothing was done"):
        issues.action(AGENT, {"do": "act"})


def test_a_trial_leaves_every_issue_alone(
    app: App, orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    chat = orch.start_chat(project, "Fix the login", workflow="solo", trial=True)["chat"]
    monkeypatch.setenv("ORCH_AGENT_ID", chat["id"])
    for issue in ("", "12"):
        with pytest.raises(OrchestratorError, match="this chat is a trial of its workflow"):
            mcp_server.set_issue_status("Done", issue)
    assert app.asked == []


@pytest.mark.parametrize("with_app", [True, False])
def test_the_tool_is_listed_only_with_the_app(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch, with_app: bool
) -> None:
    lead, _ = orch.spawn(project, "Fix the login", role="lead")
    if with_app:
        monkeypatch.setenv(issues.URL_ENV, "http://127.0.0.1:41234/mcp")
        monkeypatch.setenv(issues.TOKEN_ENV, VECTOR)
    monkeypatch.setenv("ORCH_AGENT_ID", lead.id)
    removed: list[str] = []
    monkeypatch.setattr(mcp_server.server, "remove_tool", removed.append)
    monkeypatch.setattr(mcp_server.server, "run", lambda transport: None)
    mcp_server.main()
    assert ("set_issue_status" not in removed) is with_app
