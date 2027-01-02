# ruff: noqa: F811  (the fixtures of the other tests, imported, are parameters here)
"""Ready to test (core/ready.py, #678): when a chat's change waits for the owner to try it, what
ends that, and a comment that goes to one of its workers. The repositories are real."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from test_done_means import (  # noqa: F401  (fixtures)
    answer,
    card,
    chat,
    check,
    checking,
    commits,
    means,
    names,
    said,
    turn,
)
from test_step_blocks import BUILD, SHARED, flow, git, identity, tree  # noqa: F401  (fixtures)
from test_step_end import gh, remote  # noqa: F401  (fixtures)
from test_step_runner import end_turn, launched, queued, start, state  # noqa: F401  (fixtures)

from agentd import decisions, done_rounds
from agentd.core import done_means, launcher
from agentd.errors import OrchestratorError
from agentd.service import Orchestrator
from agentd.web.app import app

DONE_MEANS = True  # conftest.work_counts_as_done


@pytest.fixture
def lead(orch: Orchestrator, project: str, tree: Path, checking: list[int]) -> str:
    """A chat of a Hands-on project that has changed a file and waits for the owner to try it."""
    orch.set_automation_profile(project, preset="hands-on", dials={"plan_first": "no"})
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    assert orch.ready_to_test() == []  # not while it is checked
    check(checking)
    return lead


def only(orch: Orchestrator) -> dict[str, Any]:
    [entry] = orch.ready_to_test()
    return entry


def test_a_hands_on_change_is_ready_to_test_and_nothing_leaves_the_worktree(
    orch: Orchestrator,
    project: str,
    lead: str,
    tree: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    delivered: list[Any] = []
    monkeypatch.setattr(launcher, "launch_deliver", lambda *given: delivered.append(given) or 1)
    entry = only(orch)
    assert (entry["chat"], entry["project"], entry["agent"]) == (lead, project, "host")
    assert (entry["preview"], entry["commits"]) == (True, "you")
    assert entry["since"] == done_rounds.of_chat(orch.store, lead)[-1].ended_at
    assert state(orch, project, lead) == "waiting"

    orch.looks_good(project, lead, entry["round"])
    assert orch.ready_to_test() == []
    assert "You said that it is done." in said(orch, lead)
    assert (commits(tree), delivered) == (0, [])  # you commit, and open the pull request


def test_a_reply_ends_it_until_the_same_agents_are_done_again(
    orch: Orchestrator, lead: str, tree: Path, checking: list[int]
) -> None:
    first = only(orch)
    orch.send(lead, "The button is still grey")
    assert orch.ready_to_test() == []  # from the message on, before its turn starts
    done_means.turn_starts(orch.store, orch.agent(lead))
    (tree / "login.py").write_text("y\n")
    end_turn(orch)
    check(checking)
    assert only(orch)["round"] != first["round"]


def test_it_is_not_ready_while_what_follows_a_turn_is_not_decided(
    orch: Orchestrator, lead: str
) -> None:
    assert only(orch)["chat"] == lead
    last = orch.store.runs_of(lead)[-1]
    orch.store.update_run(last.id, pid=os.getpid())  # its runner, which is still at it
    orch.store.mark_settling(last.id, True)
    assert orch.ready_to_test() == []

    orch.store.mark_settling(last.id, False)
    assert only(orch)["chat"] == lead


def test_a_comment_to_a_worker_is_checked_and_asked_about_again(
    orch: Orchestrator, project: str, lead: str, tree: Path, checking: list[int]
) -> None:
    worker = orch.create_agent(project, role="worker", parent_id=lead)
    first, asked = only(orch), card(orch, lead)

    def comment(text: str) -> None:
        """The Preview's comment on an element, to the agent that owns its file."""
        orch.send(worker.id, "Make this blue")
        done_means.turn_starts(orch.store, worker)
        assert decisions.listing(orch.store) == []
        (tree / "login.py").write_text(text)
        end_turn(orch)

    comment("x\n")  # it changed nothing: the same question
    assert checking == []
    assert card(orch, lead).id != asked.id
    assert only(orch)["since"] == first["since"]

    comment("blue\n")
    assert len(checking) == 1
    check(checking)
    entry = only(orch)
    [found] = [each for each in done_rounds.of_chat(orch.store, lead) if each.id == entry["round"]]
    assert found.work != "" and found.attempt == 1

    orch.looks_good(project, lead, entry["round"])  # and once more after your OK
    assert orch.ready_to_test() == []
    comment("green\n")
    check(checking)
    assert only(orch)["chat"] == lead


def test_a_step_of_a_workflow_asks_again_after_a_comment_to_a_worker(
    orch: Orchestrator, project: str, tree: Path, checking: list[int]
) -> None:
    orch.set_automation_profile(project, preset="hands-on", dials={"plan_first": "no"})
    lead = start(orch, project, flow("short", BUILD, team=SHARED))
    (tree / "login.py").write_text("x\n")
    end_turn(orch)
    check(checking)
    worker = orch.create_agent(project, role="worker", parent_id=lead)
    assert only(orch)["chat"] == lead
    orch.send(worker.id, "Make this blue")
    done_means.turn_starts(orch.store, worker)
    (tree / "login.py").write_text("blue\n")
    end_turn(orch)
    check(checking)
    assert card(orch, lead).options == [done_means.OK, done_means.STOP]
    orch.looks_good(project, lead, only(orch)["round"])
    assert state(orch, project, lead) == "in_review"


def test_work_that_passed_is_ready_only_where_the_preview_starts_by_itself(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "true")
    means(orch, project, "tests")
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    assert orch.ready_to_test() == []
    means(orch, project, "tests", preview_autostart=True)
    entry = only(orch)
    assert (entry["preview"], entry["commits"]) == (True, "step")

    orch.mark_chat_done(project, lead)
    assert orch.ready_to_test() == []
    orch.mark_chat_working(project, lead)
    orch.looks_good(project, lead, entry["round"])
    assert orch.ready_to_test() == []


def test_your_ok_is_for_the_work_you_tried_not_for_what_came_since(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "true")
    means(orch, project, "tests", preview_autostart=True)
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    old = done_rounds.of_chat(orch.store, lead)[-1]
    worker = orch.create_agent(project, role="worker", parent_id=lead)
    orch.send(worker.id, "Make this blue")
    (tree / "login.py").write_text("blue\n")
    end_turn(orch)
    assert not done_rounds.tried(orch.store, old)
    check(checking)
    assert not done_rounds.tried(orch.store, old)
    assert only(orch)["round"] == old.id


def test_a_failure_is_not_ready_to_test(
    orch: Orchestrator, project: str, tree: Path, repo: Path, checking: list[int]
) -> None:
    names(repo, "false")
    means(orch, project, "tests", "owner", tries=1, preview_autostart=True)
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    check(checking)
    assert card(orch, lead).question.startswith("Not done")
    assert orch.ready_to_test() == []


def test_opening_the_pull_request_is_your_ok(
    orch: Orchestrator, project: str, lead: str, tree: Path, remote: Path, gh: dict[str, Any]
) -> None:
    git(tree, "add", "-A")
    git(tree, "commit", "-q", "-m", "Add the login")
    assert only(orch)["chat"] == lead  # a commit alone may be one of several
    orch.open_pull_request(project, lead, "main", "Add the login", "")
    assert orch.ready_to_test() == []
    assert decisions.listing(orch.store) == []


def test_only_the_owner_says_so_and_only_of_what_they_tried(
    orch: Orchestrator, project: str, lead: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    tried = only(orch)["round"]
    with pytest.raises(OrchestratorError, match="went on"):
        orch.looks_good(project, lead, tried + 1)
    monkeypatch.setenv("ORCH_TURN", "1-abc")
    with pytest.raises(OrchestratorError, match="only the owner"):
        orch.looks_good(project, lead, tried)


def test_the_api(orch: Orchestrator, project: str, lead: str) -> None:
    client = TestClient(app, base_url="http://localhost")
    headers = {"Origin": "http://localhost"}
    [entry] = client.get("/api/state").json()["ready"]
    path = f"/api/projects/{project}/chats/{lead}/looks-good"
    assert client.post(path, json={}, headers=headers).status_code == 400
    assert client.post(path, json={"round": entry["round"]}, headers=headers).json() == {
        "chat_id": lead
    }
    assert client.get("/api/state").json()["ready"] == []
