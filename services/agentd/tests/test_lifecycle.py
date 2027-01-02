"""The end of a run (core/lifecycle): which steps run, in which order, around the store write."""

from __future__ import annotations

import os
from typing import Any

import pytest

from agentd import desktop, notify, runner
from agentd.core import chats, compaction, launcher, lifecycle, memories
from agentd.core import steps as step_runner
from agentd.models import COMPACT, Run, RunStatus
from agentd.service import Orchestrator
from agentd.store import Store


def record_steps(monkeypatch: pytest.MonkeyPatch, fail: tuple[str, ...] = ()) -> list[Any]:
    """Replace the steps run_ended takes with recorders; those named in `fail` raise after
    recording."""
    steps: list[Any] = []

    def recorder(name: str) -> Any:
        def step(store: Store, run_id: int, *args: Any) -> None:
            steps.append((name, run_id, *args))
            if name in fail:
                raise RuntimeError(name)

        return step

    monkeypatch.setattr(compaction, "compaction_ended", recorder("compaction_ended"))
    monkeypatch.setattr(memories, "log_run", recorder("memory_log"))
    monkeypatch.setattr(notify, "run_ended", recorder("notify"))
    monkeypatch.setattr(step_runner, "run_ended", recorder("steps"))
    monkeypatch.setattr(desktop, "turn_ended", recorder("desktop"))
    return steps


def no_launch(run: Run) -> None:
    raise AssertionError("nothing is launched here")


def test_after_a_run_ended_the_parents_then_the_workflow_then_the_desktop(
    orch: Orchestrator, monkeypatch: pytest.MonkeyPatch
) -> None:
    steps = record_steps(monkeypatch)

    lifecycle.run_ended(orch.store, 7, "a", no_launch, recheck=True)

    assert steps == [
        ("memory_log", 7, "a"),
        ("notify", 7, "a", no_launch, True),
        ("steps", "a", no_launch),
        ("desktop", 7, "a"),
    ]


def test_a_compactions_runner_notes_its_outcome_first(
    orch: Orchestrator, monkeypatch: pytest.MonkeyPatch
) -> None:
    steps = record_steps(monkeypatch)

    lifecycle.run_ended(orch.store, 7, "a", no_launch, compacted=True)

    assert [step[0] for step in steps] == [
        "compaction_ended", "memory_log", "notify", "steps", "desktop",
    ]  # fmt: skip


def test_a_failing_step_never_keeps_the_next_from_running(
    orch: Orchestrator, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    steps = record_steps(monkeypatch, fail=("compaction_ended", "memory_log", "notify", "steps"))

    lifecycle.run_ended(orch.store, 7, "a", no_launch, compacted=True)  # no exception

    assert [step[0] for step in steps] == [
        "compaction_ended", "memory_log", "notify", "steps", "desktop",
    ]  # fmt: skip
    err = capsys.readouterr().err
    assert "checking the compaction's outcome failed" in err
    assert "writing the memory log failed" in err
    assert "notifying the parents of a failed" in err
    assert "moving the workflow of a on failed" in err


def test_the_facade_and_reconcile_take_the_same_steps_without_the_compaction_note(
    orch: Orchestrator, monkeypatch: pytest.MonkeyPatch
) -> None:
    steps = record_steps(monkeypatch)

    orch.run_ended(7, "a")
    orch.store.on_run_end(8, "b", True)

    assert [step[:3] for step in steps] == [
        ("memory_log", 7, "a"),
        ("notify", 7, "a"),
        ("steps", "a", orch._launch),
        ("desktop", 7, "a"),
        ("memory_log", 8, "b"),
        ("notify", 8, "b"),
        ("steps", "b", orch._launch),
        ("desktop", 8, "b"),
    ]
    assert steps[1][3] == orch._launch and steps[5][4] is True


def test_a_runners_store_ends_reconciled_runs_through_run_ended(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = Store()
    steps = record_steps(monkeypatch)

    launch = lifecycle.attach(store)
    store.on_run_end(8, "b", True)

    assert steps == [
        ("memory_log", 8, "b"),
        ("notify", 8, "b", launch, True),
        ("steps", "b", launch),
        ("desktop", 8, "b"),
    ]


def runner_steps(monkeypatch: pytest.MonkeyPatch) -> list[tuple[Any, ...]]:
    """What runner.main does at the end of a run, with the run's status at each step."""
    seen: list[tuple[Any, ...]] = []
    finish = runner.Store.finish_run
    turn_done = lifecycle.turn_done

    def status(store: Store, run_id: int) -> str:
        return store.get_run(run_id).status.value

    def finishing(self: Store, run_id: int, run_status: RunStatus, **fields: Any) -> None:
        seen.append(("store", run_status.value))
        finish(self, run_id, run_status, **fields)

    def done(store: Store, run_id: int, launch: Any) -> Run | None:
        seen.append(("turn_done", status(store, run_id)))
        return turn_done(store, run_id, launch)

    def ended(store: Store, run_id: int, agent_id: str, launch: Any, **kw: Any) -> None:
        seen.append(("run_ended", status(store, run_id), kw))

    monkeypatch.setattr(runner.Store, "finish_run", finishing)
    monkeypatch.setattr(lifecycle, "turn_done", done)
    monkeypatch.setattr(lifecycle, "run_ended", ended)
    return seen


def test_a_succeeded_turn_checks_for_a_compaction_before_it_is_stored(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen = runner_steps(monkeypatch)
    agent = orch.create_agent(project, name="w", worktree=False)
    run = orch.store.add_run(agent.id, "hello")

    runner.main(run.id)

    assert seen == [
        ("turn_done", "running"),  # the turn still holds the agent
        ("store", "done"),
        ("run_ended", "done", {"compacted": False}),
    ]


def test_a_failed_turn_has_no_compaction_check(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen = runner_steps(monkeypatch)
    agent = orch.create_agent(project, name="w", worktree=False)
    run = orch.store.add_run(agent.id, "FAIL")

    runner.main(run.id)

    assert seen == [("store", "failed"), ("run_ended", "failed", {"compacted": False})]


def test_a_compaction_has_no_compaction_check_and_notes_its_outcome(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen = runner_steps(monkeypatch)
    agent = orch.create_agent(project, name="w", worktree=False)
    run = orch.store.add_run(agent.id, "/compact", kind=COMPACT)

    runner.main(run.id)

    assert [step[0] for step in seen] == ["store", "run_ended"]
    assert seen[-1][2] == {"compacted": True}


def test_a_run_that_is_no_longer_active_ends_nothing(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = orch.create_agent(project, name="w", worktree=False)
    run = orch.store.add_run(agent.id, "hello")
    orch.store.finish_run(run.id, RunStatus.FAILED, error="gone")
    seen = runner_steps(monkeypatch)

    runner.main(run.id)
    runner.main(run.id + 100)  # missing

    assert seen == []


def chat_state_of(orch: Orchestrator, project: str, chat: str) -> tuple[str, bool]:
    """The chat's state, and whether the live state lists it as checked."""
    (view,) = [view for view in orch.chat_list(project) if view["id"] == chat]
    return view["state"], chat in orch.checking()


@pytest.fixture
def chat(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> tuple[str, int]:
    """A chat whose first turn is queued, for the test to run: its id and the run's."""
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)
    # The chat list's sweep would move the workflow on itself.
    monkeypatch.setattr(step_runner, "resume", lambda store, launch: None)
    started = orch.start_chat(project, "hello", workflow="solo")
    return started["chat"]["id"], started["run_id"]


def test_a_chat_works_until_what_follows_its_turn_is_decided(
    orch: Orchestrator, project: str, chat: tuple[str, int], monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, run_id = chat
    seen: list[Any] = []

    def moving_on(store: Store, *args: Any) -> None:
        seen.append((store.get_run(run_id).status.value, *chat_state_of(orch, project, lead)))

    monkeypatch.setattr(step_runner, "run_ended", moving_on)

    runner.main(run_id)

    assert seen == [("done", "working", True)]
    assert chat_state_of(orch, project, lead) == ("in_review", False)


def test_a_runner_that_died_before_it_decided_leaves_no_chat_working(
    orch: Orchestrator, project: str, chat: tuple[str, int], monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, run_id = chat
    monkeypatch.setattr(lifecycle, "run_ended", lambda *args, **more: None)
    runner.main(run_id)
    assert chat_state_of(orch, project, lead) == ("working", True)
    orch.store.mark_checked(run_id)  # it died after the notifications: nobody ends the run again

    orch.store.update_run(run_id, pid=2**30)  # no such process

    assert orch.store.at_work() == (set(), set())
    orch.store.reconcile()
    assert orch.store.meta(run_id).settling == 0


def test_a_check_that_died_before_it_decided_leaves_no_chat_working(
    orch: Orchestrator, project: str, chat: tuple[str, int]
) -> None:
    lead, run_id = chat
    runner.main(run_id)
    orch.store.mark_check_settling(lead, os.getpid(), True)
    assert chat_state_of(orch, project, lead) == ("working", True)
    orch.store.mark_check_settling(lead, os.getpid(), False)

    orch.store.mark_check_settling(lead, 2**30, True)  # no such process

    assert orch.store.at_work() == (set(), set())
    orch.store.reconcile()
    with orch.store.connection() as conn:
        assert conn.execute("SELECT * FROM checks_settling").fetchall() == []


def test_a_check_that_ends_while_the_chats_are_read_is_not_missed(
    orch: Orchestrator, project: str, chat: tuple[str, int], monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, run_id = chat
    runner.main(run_id)
    running = {lead}
    at_work = Store.at_work

    def ending(store: Store) -> tuple[set[str], set[str]]:
        read = at_work(store)
        running.clear()  # the check ends right after the turns were read
        return read

    monkeypatch.setattr(chats, "_checked", lambda store: set(running))
    monkeypatch.setattr(Store, "at_work", ending)
    assert orch.checking() == [lead]

    running.add(lead)
    reader = chats._Reader(orch, orch.project(project))
    assert reader.state(orch.agent(lead)) == "working"


def test_a_chat_marked_done_as_its_turn_ends_is_done(
    orch: Orchestrator, project: str, chat: tuple[str, int], monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, run_id = chat
    monkeypatch.setattr(lifecycle, "run_ended", lambda *args, **more: None)
    runner.main(run_id)

    assert orch.mark_chat_done(project, lead)["state"] == "done"
