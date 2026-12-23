"""A chat's states (ADR 0015): what moves it between working, waiting, in review and done, the
idle rule, snoozing and deleting (chat_state.py, core/chats.py, web/chat_api.py)."""

from __future__ import annotations

import os
import subprocess
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from typer.testing import CliRunner

from agentd import chat_state, cli, decisions, git, record
from agentd.core import chats, launcher
from agentd.models import COMPACT, NOTIFICATION, RunStatus
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

# Chats on Auto run as one team, without a pick (conftest.team_chats).
pytestmark = pytest.mark.usefixtures("team_chats")

ORIGIN = {"origin": "http://localhost"}
URL = "/api/projects/demo/chats"

Later = Callable[..., None]


@pytest.fixture
def client() -> TestClient:
    return TestClient(app, base_url="http://localhost")


@pytest.fixture(autouse=True)
def no_runners(monkeypatch: pytest.MonkeyPatch) -> None:
    """Turns are queued and never run: a test ends them itself (`finish`)."""
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)
    monkeypatch.setattr(launcher, "STOP_GRACE_SECONDS", 0)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)


@pytest.fixture
def later(monkeypatch: pytest.MonkeyPatch) -> Later:
    """later(days=15): from now on it is that much later than it really is."""

    def move(**span: float) -> None:
        monkeypatch.setattr(chat_state, "clock", lambda: datetime.now(UTC) + timedelta(**span))

    return move


@pytest.fixture
def chat(orch: Orchestrator, project: str) -> str:
    """A chat whose lead's first turn is queued."""
    return orch.start_chat(project, "Fix the login")["chat"]["id"]


def post(client: TestClient, path: str, **body: Any) -> dict[str, Any]:
    reply = client.post(URL + path, json=body, headers=ORIGIN)
    assert reply.status_code == 200, reply.text
    return reply.json()


def refused(client: TestClient, path: str, **body: Any) -> str:
    reply = client.post(URL + path, json=body, headers=ORIGIN)
    assert reply.status_code == 400, reply.text
    return reply.json()["error"]


def listed(client: TestClient, query: str = "") -> list[str]:
    return [row["id"] for row in client.get(URL + query).json()["chats"]]


def view(orch: Orchestrator, chat: str) -> dict[str, Any]:
    found = [
        row
        for kind in ({}, {"archived": True}, {"snoozed": True})
        for row in orch.chat_list("demo", **kind)
        if row["id"] == chat
    ]
    assert len(found) == 1
    return found[0]


def state(orch: Orchestrator, chat: str) -> str:
    return view(orch, chat)["state"]


def finish(orch: Orchestrator, status: RunStatus = RunStatus.DONE) -> None:
    for run in orch.store.active_runs():
        orch.store.finish_run(run.id, status)


def commit(orch: Orchestrator, agent_id: str, when: datetime | None = None) -> None:
    """A commit in the agent's worktree, made now as its first turn makes it."""
    agent = orch.agent(agent_id)
    if not Path(agent.cwd).exists():
        repo = orch.project(agent.project).path
        git.add_worktree(repo, Path(agent.cwd), agent.branch, agent.base_ref)
    dates = {"GIT_COMMITTER_DATE": when.isoformat()} if when else {}
    identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"]
    subprocess.run(
        ["git", "-C", agent.cwd, *identity, "commit", "-q", "--allow-empty", "-m", "x"],
        check=True,
        env={**os.environ, **dates},
    )


# -- the events ------------------------------------------------------------------------


@pytest.mark.parametrize("ending", [RunStatus.DONE, RunStatus.FAILED, RunStatus.STOPPED])
def test_the_last_agent_that_stops_puts_the_chat_in_review(
    orch: Orchestrator, project: str, chat: str, ending: RunStatus
) -> None:
    worker = orch.create_agent(project, parent_id=chat)
    slice_run = orch.store.add_run(worker.id, "a slice", sender=chat)
    lead_run = orch.store.active_runs(chat)[0]
    assert state(orch, chat) == "working"

    orch.store.finish_run(lead_run.id, RunStatus.DONE)
    assert state(orch, chat) == "working"  # the worker still runs

    orch.store.finish_run(slice_run.id, ending)
    assert state(orch, chat) == "in_review"


def test_an_open_question_waits_on_the_owner_and_the_answer_goes_on(
    orch: Orchestrator, chat: str
) -> None:
    asked = orch.request_decision(chat, "Which one?", ["a", "b"])
    assert state(orch, chat) == "waiting"  # already while the turn runs
    finish(orch)
    assert state(orch, chat) == "waiting"

    orch.answer_decision(asked.id, "1")

    assert state(orch, chat) == "working"
    finish(orch)
    assert state(orch, chat) == "in_review"


# -- marking done ----------------------------------------------------------------------


def test_a_chat_is_marked_done_and_a_message_brings_it_back(
    orch: Orchestrator, chat: str, client: TestClient
) -> None:
    finish(orch)

    done = post(client, f"/{chat}/done")["chat"]

    assert done["state"] == "done" and done["marked_done"]["how"] == "manual"
    orch.send(chat, "one more thing")
    assert view(orch, chat)["marked_done"] is None and state(orch, chat) == "working"
    finish(orch)
    assert state(orch, chat) == "in_review"


def test_marking_done_with_agents_at_work_asks_and_waits_for_them(
    orch: Orchestrator, chat: str, client: TestClient
) -> None:
    assert chat in post(client, f"/{chat}/done")["confirm"]
    assert view(orch, chat)["marked_done"] is None
    assert "'stop' or 'wait'" in refused(client, f"/{chat}/done", running="later")

    waiting = post(client, f"/{chat}/done", running="wait")["chat"]

    assert waiting["state"] == "working" and waiting["marked_done"]
    assert len(orch.store.active_runs(chat)) == 1
    finish(orch)
    assert state(orch, chat) == "done"


def test_marking_done_stops_the_agents_and_whoever_their_stop_wakes(
    orch: Orchestrator, project: str, chat: str, client: TestClient
) -> None:
    worker = orch.create_agent(project, parent_id=chat)
    finish(orch)
    orch.store.add_run(worker.id, "a slice", sender=chat)

    done = post(client, f"/{chat}/done", running="stop")["chat"]

    assert done["state"] == "done" and orch.store.active_runs() == []
    assert orch.store.last_run(worker.id).status == RunStatus.STOPPED


def test_a_chat_that_waits_for_an_answer_is_not_marked_done(
    orch: Orchestrator, chat: str, client: TestClient
) -> None:
    asked = orch.request_decision(chat, "Which one?", ["a", "b"])
    finish(orch)

    assert "waits for your answer" in refused(client, f"/{chat}/done")

    decisions.withdraw(orch.store, asked.id, chat)
    assert post(client, f"/{chat}/done")["chat"]["state"] == "done"


def test_the_teams_own_turns_leave_a_done_chat_done(
    orch: Orchestrator, project: str, chat: str
) -> None:
    worker = orch.create_agent(project, parent_id=chat)
    finish(orch)
    orch.mark_chat_done(project, chat)

    orch.store.add_run(chat, "[orch notification]", kind=NOTIFICATION)
    orch.store.add_run(worker.id, "a last slice", sender=chat)
    assert state(orch, chat) == "working"

    finish(orch)
    assert state(orch, chat) == "done"
    orch.send(chat, "from another task", sender=orch.lead(project).id)
    finish(orch)
    assert state(orch, chat) == "in_review"


def test_a_message_left_for_the_next_turn_ends_done_too(
    orch: Orchestrator, project: str, chat: str
) -> None:
    finish(orch)
    orch.mark_chat_done(project, chat)

    orch.queue_message(chat, "by the way")

    assert state(orch, chat) == "in_review"


# -- back to working -------------------------------------------------------------------


@pytest.mark.parametrize("was_done", [False, True])
def test_a_chat_goes_back_to_working_until_its_agents_have_worked(
    orch: Orchestrator, project: str, chat: str, client: TestClient, was_done: bool
) -> None:
    finish(orch)
    if was_done:
        orch.mark_chat_done(project, chat)

    back = post(client, f"/{chat}/working")["chat"]

    assert back["state"] == "working" and back["marked_done"] is None
    orch.store.add_run(chat, "/compact", kind=COMPACT)
    finish(orch)
    assert state(orch, chat) == "working"  # a compaction is no work on the task
    orch.send(chat, "go on")
    finish(orch)
    assert state(orch, chat) == "in_review"


def test_back_to_working_takes_back_done_once_they_finish(
    orch: Orchestrator, project: str, chat: str
) -> None:
    orch.mark_chat_done(project, chat, running="wait")

    assert orch.mark_chat_working(project, chat)["marked_done"] is None

    finish(orch)
    assert state(orch, chat) == "in_review"


# -- snoozing --------------------------------------------------------------------------


def test_a_snoozed_chat_leaves_the_list_for_a_week(
    orch: Orchestrator, chat: str, client: TestClient, later: Later
) -> None:
    finish(orch)

    snoozed = post(client, f"/{chat}/snooze")["chat"]

    assert snoozed["state"] == "in_review" and snoozed["snoozed_until"]
    assert listed(client) == [] and listed(client, "?snoozed=1") == [chat]
    later(days=6)
    assert listed(client) == []
    later(days=7, minutes=1)
    assert listed(client) == [chat] and listed(client, "?snoozed=1") == []
    assert view(orch, chat)["snoozed_until"] is None


def test_a_chat_comes_back_from_a_snooze_waiting_when_it_asks(
    orch: Orchestrator, project: str, chat: str, client: TestClient, later: Later
) -> None:
    orch.snooze_chat(project, chat)
    orch.request_decision(chat, "Which one?", ["a", "b"])
    finish(orch)
    assert listed(client) == []

    later(days=8)

    assert listed(client) == [chat] and state(orch, chat) == "waiting"


def test_a_snooze_ends_at_the_date_by_hand_or_with_a_message(
    orch: Orchestrator, chat: str, client: TestClient, later: Later
) -> None:
    finish(orch)
    day = (datetime.now() + timedelta(days=30)).date()

    until = post(client, f"/{chat}/snooze", until=day.isoformat())["chat"]["snoozed_until"]

    assert datetime.fromisoformat(until) == datetime.combine(day, datetime.min.time()).astimezone()
    assert post(client, f"/{chat}/snooze", until=None)["chat"]["snoozed_until"] is None
    assert listed(client) == [chat]
    post(client, f"/{chat}/snooze", until="2999-01-01T09:00:00+01:00")
    assert listed(client) == []
    orch.send(chat, "go on")
    assert listed(client) == [chat]
    for wrong in ("2020-01-01", "soon", 5, "", "0001-01-01"):
        assert "snooze ends" in refused(client, f"/{chat}/snooze", until=wrong)


# -- the idle rule ---------------------------------------------------------------------


def test_an_idle_chat_in_review_is_done_after_14_days_and_says_so(
    orch: Orchestrator, project: str, chat: str, later: Later
) -> None:
    finish(orch)
    later(days=13, hours=23)
    assert orch.auto_done() == []

    later(days=14, minutes=1)

    assert orch.auto_done() == [chat] and orch.auto_done() == []
    done = view(orch, chat)
    assert done["state"] == "done" and done["marked_done"]["how"] == "auto"
    [note] = [e for e in orch.chat_record(project, chat)["entries"] if e["kind"] == "note"]
    assert note["text"] == "Moved to Done: nothing happened here for 14 days."
    run = orch.send(chat, "still here?")
    assert state(orch, chat) == "working"
    assert "left out" not in record.summary(orch.store, orch.agent(chat), run.id)


def test_only_a_chat_in_review_goes_by_itself(
    orch: Orchestrator, project: str, later: Later
) -> None:
    ids = [orch.start_chat(project, name)["chat"]["id"] for name in "abcde"]
    working, waiting, by_hand, archived, review = ids
    for chat in (waiting, by_hand, archived, review):
        for run in orch.store.active_runs(chat):
            orch.store.finish_run(run.id, RunStatus.DONE)
    orch.request_decision(waiting, "Which one?", ["a", "b"])
    orch.mark_chat_working(project, by_hand)
    orch.archive_chat(project, archived, confirm=True)
    later(days=20)

    assert orch.auto_done() == [review]
    assert [state(orch, chat) for chat in (working, waiting, by_hand)] == [
        "working",
        "waiting",
        "working",
    ]


@pytest.mark.parametrize("activity", ["commit", "turn"])
def test_a_commit_or_a_workers_turn_starts_the_idle_time_again(
    orch: Orchestrator, project: str, chat: str, later: Later, activity: str
) -> None:
    worker = orch.create_agent(project, parent_id=chat)
    ago = datetime.now(UTC) - timedelta(days=10)
    commit(orch, worker.id, when=ago)
    finish(orch)
    with orch.store.connection() as conn:
        old = chat_state.stamp(ago)
        conn.execute("UPDATE agents SET created_at = ?", (old,))
        conn.execute("UPDATE runs SET created_at = ?, ended_at = ?", (old, old))
    if activity == "commit":
        commit(orch, worker.id)
    else:
        orch.store.finish_run(orch.store.add_run(worker.id, "s", sender=chat).id, RunStatus.DONE)

    later(days=5)
    assert orch.auto_done() == []  # 15 days after the first turn, 5 after this

    later(days=15)
    assert orch.auto_done() == [chat]


def test_a_message_that_starts_no_turn_counts_as_activity(
    orch: Orchestrator, chat: str, later: Later
) -> None:
    finish(orch)
    message = orch.queue_message(chat, "by the way")
    ten_days_on = chat_state.stamp(datetime.now(UTC) + timedelta(days=10))
    with orch.store.connection() as conn:
        conn.execute("UPDATE messages SET created_at = ? WHERE id = ?", (ten_days_on, message.id))

    later(days=20)
    assert orch.auto_done() == []

    later(days=25)
    assert orch.auto_done() == [chat]


def test_a_chat_whose_commits_cannot_be_read_stays(
    orch: Orchestrator, project: str, chat: str, later: Later, monkeypatch: pytest.MonkeyPatch
) -> None:
    commit(orch, orch.create_agent(project, parent_id=chat).id)
    finish(orch)
    later(days=20)

    def fails(*args: Any) -> None:
        raise git.GitError("fatal: simulated failure")

    with monkeypatch.context() as patch:
        patch.setattr(git, "last_commit", fails)
        assert orch.auto_done() == []
    assert orch.auto_done() == [chat]


def test_a_snooze_puts_the_idle_rule_off(
    orch: Orchestrator, project: str, chat: str, later: Later
) -> None:
    finish(orch)
    day = datetime.now(UTC) + timedelta(days=30)
    orch.snooze_chat(project, chat, day.isoformat())

    for days in (20, 31, 43):
        later(days=days)
        assert orch.auto_done() == []

    later(days=45)
    assert orch.auto_done() == [chat]


def test_a_message_that_arrives_during_the_check_wins(orch: Orchestrator, chat: str) -> None:
    finish(orch)
    cutoff = chat_state.stamp(datetime.now(UTC) + timedelta(days=1))
    orch.store.add_run(chat, "wait")

    assert not chat_state.settle(orch.store, chat, {chat}, cutoff, "note")

    assert not chat_state.mark(orch.store, chat, chat_state.DONE, idle={chat})
    assert chat_state.read(orch.store) == {}

    finish(orch)
    assert chat_state.settle(orch.store, chat, {chat}, cutoff, "note")


def test_the_number_of_days_is_a_setting(
    orch: Orchestrator, project: str, chat: str, later: Later
) -> None:
    def config(*args: str) -> str:
        result = CliRunner().invoke(cli.app, ["config", *args])
        assert result.exit_code == 0, result.output
        return result.output

    finish(orch)
    later(days=20)
    assert "done after 14 idle days (default)" in config("show")
    assert "done after off (never by themselves)" in config("done-after", "off")
    assert orch.auto_done() == []
    assert "done after 30 idle days" in config("done-after", "30", "-p", project)
    assert orch.auto_done() == []
    orch.update_settings({"archive_after_hours": 5}, project)  # not named: kept
    assert orch.settings(project)["done_after_days"] == 30
    config("done-after", "2.5", "-p", project)
    assert orch.auto_done() == [chat]
    for wrong in ("soon", -1, True):
        with pytest.raises(OrchestratorError, match="done_after_days must be"):
            orch.update_settings({"done_after_days": wrong})


def test_the_idle_rule_runs_from_the_listings_and_not_at_every_one(
    orch: Orchestrator, project: str, chat: str, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[int] = []
    monkeypatch.setattr(Orchestrator, "auto_done", lambda self: calls.append(1) or [])

    client.get(URL)
    client.get(URL)
    client.get("/api/state")
    assert len(calls) == 1

    monkeypatch.setattr(chats, "AUTO_DONE_EVERY", 0)
    client.get("/api/state")
    assert len(calls) == 2


# -- deleting --------------------------------------------------------------------------


def test_deleting_a_chat_asks_and_leaves_nothing_of_it(
    orch: Orchestrator, project: str, chat: str, client: TestClient
) -> None:
    worker = orch.create_agent(project, parent_id=chat)
    second = orch.create_agent(project, parent_id=chat)
    assert second.cwd == worker.cwd
    commit(orch, worker.id)
    other = orch.start_chat(project, "Another")["chat"]["id"]
    assert "stop it first" in refused(client, f"/{chat}/delete", confirm=True)
    finish(orch)
    orch.mark_chat_done(project, chat)

    asked = post(client, f"/{chat}/delete")["confirm"]

    assert "'Fix the login' for good" in asked and worker.branch in asked
    assert f"{worker.id} has 1 commit not merged" in asked
    assert Path(worker.cwd).exists() and chat in listed(client)
    gone = post(client, f"/{chat}/delete", confirm=True)
    assert gone["deleted"] == chat and set(gone["agents"]) == {chat, worker.id, second.id}
    repo = orch.project(project).path
    assert not Path(worker.cwd).exists() and not git.branch_exists(repo, worker.branch)
    assert listed(client) == [other]
    assert chat_state.read(orch.store) == {}
    assert record.entries(orch.store, chat, None, 10) == ([], False)


def test_a_chat_whose_worktree_another_task_uses_is_not_deleted(
    orch: Orchestrator, project: str, chat: str
) -> None:
    worker = orch.create_agent(project, parent_id=chat)
    commit(orch, worker.id)
    outside = orch.create_agent(project, share_with=worker.id)
    finish(orch)

    with pytest.raises(OrchestratorError, match=f"shared with {outside.id}"):
        orch.delete_chat(project, chat, confirm=True)

    assert orch.store.archived() == {} and len(orch.store.list_agents(project)) == 3
