# ruff: noqa: F811  (the fixtures of the other tests, imported, are parameters here)
"""What happened in a chat (core/outcome.py, #731): its last words, repositories, checks and next
step. The repositories are real, the remote a bare one, and `gh` a script."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from test_chat_repos import commit, folder, run_git  # noqa: F401  (fixtures)
from test_chat_repos_steps import workspace
from test_done_means import chat, check, checking, turn  # noqa: F401  (fixtures)
from test_step_blocks import committed, git, identity, tree  # noqa: F401  (fixtures)
from test_step_end import gh, remote  # noqa: F401  (fixtures)
from test_step_runner import launched  # noqa: F401  (fixtures)

from agentd import record
from agentd.core import outcome
from agentd.models import RunStatus, ToolCall
from agentd.service import Orchestrator
from agentd.web.app import app

DONE_MEANS = True  # conftest.work_counts_as_done
URL = "https://github.com/example/my-app/pull/7"


@pytest.fixture
def lead(orch: Orchestrator, project: str, tree: Path) -> str:
    """A chat in review that has changed nothing."""
    return chat(orch, project)


def on_host(gh: dict[str, Any], state: str) -> None:
    gh["open"].write_text(json.dumps([{"url": URL, "isDraft": False, "state": state}]))


def reply(orch: Orchestrator, lead: str, text: str) -> None:
    record.reply(orch.store, orch.store.last_run(lead), text)


# -- the next step ------------------------------------------------------------------------------


def test_a_chat_that_changed_nothing_is_marked_done(
    orch: Orchestrator, project: str, lead: str, remote: Path, gh: dict[str, Any]
) -> None:
    found = orch.chat_outcome(project, lead)
    assert (found["state"], found["ended"], found["repos"]) == ("in_review", "done", [])
    assert found["next"] == "mark_done"
    orch.mark_chat_done(project, lead)
    assert orch.chat_outcome(project, lead)["next"] is None


@pytest.mark.parametrize(
    ("state", "step"),
    [(None, "open_pr"), ("CLOSED", "open_pr"), ("OPEN", "merge"), ("MERGED", "mark_done")],
)
def test_the_pull_request_decides_the_next_step(
    orch: Orchestrator,
    project: str,
    lead: str,
    tree: Path,
    remote: Path,
    gh: dict[str, Any],
    state: str | None,
    step: str,
) -> None:
    committed(tree, "login.py", "x\n")
    if state:
        on_host(gh, state)
    found = orch.chat_outcome(project, lead)
    [repo] = found["repos"]
    assert (repo["files"], repo["added"], repo["commits"]) == (1, 1, 1)
    assert "branches" not in repo
    assert (repo["pull_request"] or {}).get("state") == (state.lower() if state else None)
    assert found["next"] == step


def test_work_that_cannot_leave_the_worktree_is_not_called_finished(
    orch: Orchestrator, project: str, lead: str, tree: Path
) -> None:
    (tree / "login.py").write_text("x\n")
    found = orch.chat_outcome(project, lead)
    assert found["repos"][0]["uncommitted"] == 1 and found["next"] is None
    committed(tree, "login.py", "x\n")  # and there is no remote
    found = orch.chat_outcome(project, lead)
    assert "no remote" in found["repos"][0]["blocked"] and found["next"] is None


def test_a_change_to_try_comes_first(
    orch: Orchestrator, project: str, tree: Path, checking: list[int]
) -> None:
    orch.set_automation_profile(project, preset="hands-on", dials={"plan_first": "no"})
    lead = chat(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    assert orch.chat_outcome(project, lead)["next"] is None  # it is being checked
    check(checking)
    found = orch.chat_outcome(project, lead)
    assert (found["state"], found["next"]) == ("waiting", "test")
    assert found["checks"]["state"] == "waiting"


def test_a_chat_at_work_or_failed_has_no_next_step(
    orch: Orchestrator, project: str, lead: str
) -> None:
    run = orch.send(lead, "Go on")
    assert orch.chat_outcome(project, lead)["next"] is None
    orch.store.finish_run(run.id, RunStatus.FAILED, error="The model is overloaded.")
    record.run_ended(orch.store, run.id)
    found = orch.chat_outcome(project, lead)
    assert (found["ended"], found["said"]) == ("failed", "The model is overloaded.")
    assert found["next"] is None


# -- what was said and checked ------------------------------------------------------------------


def test_it_says_the_leads_last_words(orch: Orchestrator, project: str, lead: str) -> None:
    reply(orch, lead, "An earlier reply.")
    reply(orch, lead, "## Done\n\nThe button is blue. Tests pass. More to read.\n\n- a file")
    assert orch.chat_outcome(project, lead)["said"] == "The button is blue. Tests pass."


@pytest.mark.parametrize(
    ("text", "said"),
    [
        ("", ""),
        ("# Only a heading", ""),
        ("```sh\nmake. Now\n```\nIt builds.", "It builds."),
        ("- First thing\n- Second thing", "First thing"),
        ("One line\ngoes on, e.g. Here. Then 2. Third.", "One line goes on, e.g. Here. Then 2."),
        ("Changed `a.py` to v1.2 today", "Changed `a.py` to v1.2 today"),
    ],
)
def test_the_first_sentences(text: str, said: str) -> None:
    assert outcome.first_sentences(text) == said


def test_a_structured_answer_gives_its_summary() -> None:
    entry = record.Entry(1, "c", "c", "", record.REPLY, "c", "{}")
    entry.answer = {"data": {"status": "done", "summary": "The login works."}, "said": ""}
    assert outcome._said(entry) == "The login works."


def test_the_last_test_run_counts_until_the_next_edit(
    orch: Orchestrator, project: str, lead: str
) -> None:
    def ran(call: str, command: str, ok: bool) -> None:
        given = ToolCall(id=call, name="Bash", input={"command": command}, ok=ok)
        record.tool(orch.store, orch.store.last_run(lead), given)

    assert orch.chat_outcome(project, lead)["tests"] is None
    ran("1", "uv run pytest", False)
    ran("2", "uv run pytest -q", True)
    ran("3", "ls", True)
    assert orch.chat_outcome(project, lead)["tests"] == {"command": "uv run pytest -q", "ok": True}
    with orch.store.connection() as conn:
        record._add(conn, lead, record.EDIT, lead, "", ok=1)
    assert orch.chat_outcome(project, lead)["tests"] is None


# -- several repositories, and the route --------------------------------------------------------


def test_each_changed_repository_is_named(orch: Orchestrator, folder: Path) -> None:
    lead = orch.start_chat("my-app", "Build the login page")["chat"]["id"]
    _, root = workspace(orch, lead)
    commit(root / "backend", "api.txt", "a\n")
    assert [each["name"] for each in orch.chat_outcome("my-app", lead)["repos"]] == ["backend"]
    commit(root / "frontend", "page.txt", "p\n")
    names = [each["name"] for each in orch.chat_outcome("my-app", lead)["repos"]]
    assert names == ["backend", "frontend"]


def test_the_route_gives_it_and_refuses_another_site(
    orch: Orchestrator, project: str, lead: str
) -> None:
    client = TestClient(app, base_url="http://localhost")
    path = f"/api/projects/{project}/chats/{lead}/outcome"
    assert client.get(path).json() == orch.chat_outcome(project, lead)
    assert client.get(path, headers={"Origin": "https://example.com"}).status_code == 403
    assert "error" in client.get(f"/api/projects/{project}/chats/none/outcome").json()
