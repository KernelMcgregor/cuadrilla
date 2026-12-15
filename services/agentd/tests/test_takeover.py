"""Taking over an agent's conversation: while the user drives it, no turn starts and
messages queue; handing back lets them run, in order, each once."""

from __future__ import annotations

import signal
import time
from collections.abc import Callable
from typing import Any

import pytest
from starlette.testclient import TestClient
from test_notifications import as_agent, lead, notifications, spawn, until  # noqa: F401
from typer.testing import CliRunner

from agentd import cli, providers
from agentd.models import RunStatus
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

# Longer than a few polls of a waiting runner (runner.POLL_SECONDS): a turn that could
# start would have started.
SEVERAL_POLLS = 1.5


def finished(orch: Orchestrator, *agent_ids: str) -> list[dict]:
    done, views = orch.wait(list(agent_ids), timeout=30)
    assert done, "agents did not finish in time"
    return views


def statuses(orch: Orchestrator, agent_id: str) -> list[str]:
    return [run.status.value for run in orch.store.runs_of(agent_id)]


def with_session(orch: Orchestrator, project: str) -> str:
    agent, _ = orch.spawn(project, "one", worktree=False)
    finished(orch, agent.id)
    return agent.id


def test_messages_sent_while_taken_over_run_once_each_in_order_after_hand_back(
    orch: Orchestrator, project: str
) -> None:
    agent_id = with_session(orch, project)

    taken = orch.take_over(agent_id, by="test")
    assert taken.cwd == orch.agent(agent_id).cwd and taken.argv == ["true"]
    second = orch.send(agent_id, "two")
    third = orch.send(agent_id, "three")
    time.sleep(SEVERAL_POLLS)
    assert statuses(orch, agent_id) == ["done", "waiting", "waiting"]
    assert orch.view(orch.agent(agent_id))["paused_by_user"] is True

    orch.hand_back(agent_id)
    finished(orch, agent_id)

    runs = orch.store.runs_of(agent_id)
    assert [run.result for run in runs] == [
        "echo[new]: one",
        "echo[resumed]: two",
        "echo[resumed]: three",
    ]
    assert [run.id for run in runs[1:]] == [second.id, third.id]
    assert runs[1].ended_at <= runs[2].started_at
    assert orch.view(orch.agent(agent_id))["paused_by_user"] is False


def test_a_queued_turn_cannot_start_while_the_agent_is_taken_over(
    orch: Orchestrator, project: str
) -> None:
    """The guard is in the atomic start itself, so no runner can slip past it."""
    agent = orch.create_agent(project, worktree=False)
    orch.store.set_session(agent.id, "s-1")
    run = orch.store.add_run(agent.id, "never launched")

    orch.take_over(agent.id, by="test")
    assert orch.store.take_turn(run) is False
    orch.hand_back(agent.id)
    assert orch.store.take_turn(run) is True


def test_taking_over_is_refused_while_a_turn_runs(orch: Orchestrator, project: str) -> None:
    agent, run = orch.spawn(project, "SLEEP 60", worktree=False)
    until(lambda: orch.store.get_run(run.id).status is RunStatus.RUNNING, what="the turn")
    orch.store.set_session(agent.id, "s-1")
    try:
        with pytest.raises(OrchestratorError, match="a turn is running"):
            orch.take_over(agent.id, by="test")
        assert orch.view(orch.agent(agent.id))["paused_by_user"] is False
    finally:
        orch.stop(agent.id)


def test_taking_over_needs_a_session_and_no_other_driver(orch: Orchestrator, project: str) -> None:
    agent = orch.create_agent(project, worktree=False)
    with pytest.raises(OrchestratorError, match="no session yet"):
        orch.take_over(agent.id, by="test")

    orch.store.set_session(agent.id, "s-1")
    orch.take_over(agent.id, by="desktop")
    with pytest.raises(OrchestratorError, match="already taken over"):
        orch.take_over(agent.id, by="cli")


def test_a_provider_that_cannot_build_its_command_leaves_nothing_paused(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = orch.create_agent(project, worktree=False)
    orch.store.set_session(agent.id, "s-1")

    def broken(agent: Any) -> list[str]:
        raise RuntimeError("no attach command")

    monkeypatch.setattr(providers.get(agent.provider), "attach_command", broken)

    with pytest.raises(RuntimeError):
        orch.take_over(agent.id, by="desktop")
    assert orch.store.paused(agent.id) is None


def test_handing_back_an_agent_that_is_not_taken_over_changes_nothing(
    orch: Orchestrator, project: str
) -> None:
    agent = orch.create_agent(project, worktree=False)

    orch.hand_back(agent.id)

    assert orch.view(agent)["paused_by_user"] is False


def test_a_notification_waits_for_the_hand_back_too(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
) -> None:
    parent = lead(orch, project)
    orch.store.set_session(parent, "s-1")
    orch.take_over(parent, by="test")
    spawn(as_agent, parent, "child work")

    (note,) = until(lambda: notifications(orch, parent), what="the notification run")
    time.sleep(SEVERAL_POLLS + 1)  # the settle delay, then several polls
    assert orch.store.get_run(note.id).status is RunStatus.WAITING

    orch.hand_back(parent)
    until(lambda: not orch.store.get_run(note.id).status.active, what="the notification")
    assert orch.store.get_run(note.id).status is RunStatus.DONE


def test_removing_an_agent_drops_its_pause(orch: Orchestrator, project: str) -> None:
    agent = orch.create_agent(project, worktree=False)
    orch.store.set_session(agent.id, "s-1")
    orch.take_over(agent.id, by="test")
    orch.archive(agent.id, confirm=True)

    orch.remove(agent.id)

    assert orch.store.paused(agent.id) is None


# -- the command line ----------------------------------------------------------


class Driven:
    """Stands in for the interactive CLI the user drives (subprocess.Popen)."""

    def __init__(self, orch: Orchestrator, agent_id: str, code: int = 0) -> None:
        self.orch, self.agent_id, self.code = orch, agent_id, code
        self.calls: list[dict[str, Any]] = []

    def __call__(self, argv: list[str], **kwargs: Any) -> Driven:
        self.calls.append({"argv": argv, **kwargs})
        return self

    def wait(self) -> int:
        self.paused_while_driving = self.orch.store.paused(self.agent_id) is not None
        return self.code

    def send_signal(self, sig: int) -> None:
        pass


@pytest.mark.parametrize("code", [0, 3])
def test_attach_takes_over_runs_the_cli_and_hands_back_however_it_ends(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch, code: int
) -> None:
    agent = orch.create_agent(project, worktree=False)
    orch.store.set_session(agent.id, "s-1")
    driven = Driven(orch, agent.id, code)
    monkeypatch.setattr(cli.shutil, "which", lambda name, path=None: f"/bin/{name}")
    monkeypatch.setattr(cli.subprocess, "Popen", driven)
    monkeypatch.setenv("PWD", "/somewhere/else")

    result = CliRunner().invoke(cli.app, ["attach", agent.id])

    assert result.exit_code == code, result.output
    (call,) = driven.calls
    assert call["argv"] == ["true"] and call["cwd"] == agent.cwd
    assert call["env"]["PWD"] == agent.cwd
    assert driven.paused_while_driving
    assert orch.store.paused(agent.id) is None


def test_attach_hands_back_when_the_cli_is_missing(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = orch.create_agent(project, worktree=False)
    orch.store.set_session(agent.id, "s-1")
    monkeypatch.setattr(cli.shutil, "which", lambda name, path=None: None)

    result = CliRunner().invoke(cli.app, ["attach", agent.id])

    assert result.exit_code == 1 and "not available" in result.output
    assert orch.store.paused(agent.id) is None


def test_attach_forwards_hangup_and_terminate_to_the_cli(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Closing the terminal must end the CLI first and still hand back."""
    agent = orch.create_agent(project, worktree=False)
    orch.store.set_session(agent.id, "s-1")
    forwarded: list[int] = []

    class Hungup(Driven):
        def wait(self) -> int:
            signal.raise_signal(signal.SIGHUP)
            return -signal.SIGHUP

        def send_signal(self, sig: int) -> None:
            forwarded.append(sig)

    monkeypatch.setattr(cli.shutil, "which", lambda name, path=None: f"/bin/{name}")
    monkeypatch.setattr(cli.subprocess, "Popen", Hungup(orch, agent.id))
    before = signal.getsignal(signal.SIGHUP)

    CliRunner().invoke(cli.app, ["attach", agent.id])

    assert forwarded == [signal.SIGHUP]
    assert signal.getsignal(signal.SIGHUP) == before
    assert orch.store.paused(agent.id) is None


def test_handback_clears_a_pause_left_behind(orch: Orchestrator, project: str) -> None:
    agent = orch.create_agent(project, worktree=False)
    orch.store.set_session(agent.id, "s-1")
    orch.take_over(agent.id, by="desktop")

    result = CliRunner().invoke(cli.app, ["handback", agent.id])

    assert result.exit_code == 0, result.output
    assert orch.store.paused(agent.id) is None


# -- HTTP ----------------------------------------------------------------------


def post(client: TestClient, path: str) -> Any:
    return client.post(path, json={}, headers={"origin": "http://localhost"})


def test_the_http_routes_take_over_and_hand_back(orch: Orchestrator, project: str) -> None:
    agent = orch.create_agent(project, worktree=False)
    orch.store.set_session(agent.id, "s-1")
    client = TestClient(app, base_url="http://localhost")

    taken = post(client, f"/api/agents/{agent.id}/takeover")
    assert taken.status_code == 200 and taken.json() == {"argv": ["true"], "cwd": agent.cwd}
    assert orch.store.paused(agent.id)["by"] == "desktop"
    again = post(client, f"/api/agents/{agent.id}/takeover")
    assert again.status_code == 400 and "already taken over" in again.json()["error"]

    assert post(client, f"/api/agents/{agent.id}/handback").status_code == 200
    assert orch.store.paused(agent.id) is None


def test_the_state_shows_who_drives_an_agent(orch: Orchestrator, project: str) -> None:
    agent = orch.create_agent(project, worktree=False)
    orch.store.set_session(agent.id, "s-1")
    orch.take_over(agent.id, by="desktop")

    state = TestClient(app, base_url="http://localhost").get("/api/state").json()
    (shown,) = state["projects"][0]["agents"]

    assert shown["paused_by_user"] is True and shown["paused_at"]
