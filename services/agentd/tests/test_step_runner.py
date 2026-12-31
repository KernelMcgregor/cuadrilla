"""The step runner (core/steps.py, step_runs.py): a chat's workflow with steps runs one step at
a time, hands over through files, retries a turn cut short once, waits on the owner at a cap,
and resumes after a crash at the right step (docs/workflows.md#running)."""

from __future__ import annotations

import signal
import subprocess
from pathlib import Path
from typing import Any

import pytest
import yaml

from agentd import (
    approvals,
    branch_flow,
    decisions,
    git,
    mcp_server,
    providers,
    record,
    runner,
    step_runs,
    task_workflow,
    workflows,
)
from agentd.core import launcher, read_only, steps
from agentd.errors import OrchestratorError
from agentd.models import COMPACT, MESSAGE, NOTIFICATION, Ask, Run, RunStatus
from agentd.service import Orchestrator

THREE: dict[str, Any] = {
    "name": "three",
    "description": "A spec, a build and a review, one after the other.",
    "steps": [
        {"id": "spec", "agent": {"instructions": "Write the spec."}, "output": "spec.md"},
        {"id": "build", "agent": {"instructions": "Build it.", "model": "haiku"}},
        {
            "id": "review",
            "agent": {"instructions": "Review it."},
            "results": ["approved", "changes_needed"],
        },
    ],
    "end": {"action": "none"},
}


@pytest.fixture(autouse=True)
def launched(monkeypatch: pytest.MonkeyPatch) -> list[Run]:
    """Turns are queued and never run: a test ends them itself (`end_turn`)."""
    runs: list[Run] = []
    monkeypatch.setattr(launcher, "launch", lambda store, run: runs.append(run))
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)
    return runs


def write(orch: Orchestrator, project: str, data: dict[str, Any] = THREE) -> Path:
    folder = Path(orch.project(project).path) / ".agents" / "workflows"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{data['name']}.yaml"
    path.write_text(yaml.safe_dump(data, sort_keys=False))
    return path


def start(orch: Orchestrator, project: str, data: dict[str, Any] = THREE) -> str:
    write(orch, project, data)
    return orch.start_chat(project, "Build the login page", workflow=data["name"])["chat"]["id"]


def end_turn(
    orch: Orchestrator,
    status: RunStatus = RunStatus.DONE,
    error: str | None = None,
    cost: float | None = None,
) -> None:
    """End every queued or running turn as `status`, as their runners would."""
    for run in orch.store.active_runs():
        fields: dict[str, Any] = {"error": error} if error else {}
        if cost is not None:
            fields["cost_usd"] = cost
        orch.store.finish_run(run.id, status, **fields)
        orch.run_ended(run.id, run.agent_id)


def run_of(orch: Orchestrator, lead: str) -> step_runs.WorkflowRun:
    found = step_runs.latest(orch.store, lead)
    assert found is not None
    return found


def current(orch: Orchestrator, lead: str) -> step_runs.StepRun:
    found = step_runs.current(orch.store, run_of(orch, lead).id)
    assert found is not None
    return found


def queued(orch: Orchestrator) -> Run:
    [run] = orch.store.active_runs()
    return run


def hand_over(orch: Orchestrator, lead: str, name: str = "spec.md") -> None:
    path = task_workflow.task_dir(orch.agent(lead)) / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("# The spec\n")


def state(orch: Orchestrator, project: str, lead: str) -> str:
    return next(chat["state"] for chat in orch.chat_list(project) if chat["id"] == lead)


def open_step_decision(orch: Orchestrator, lead: str) -> decisions.Decision:
    [found] = [
        d for d in decisions.listing(orch.store) if d.agent_id == lead and d.kind == step_runs.KIND
    ]
    return found


# -- a run, step by step ----------------------------------------------------------------------


def test_three_steps_run_in_order_each_in_a_new_session_and_hand_over_through_files(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project)
    assert [s.step for s in step_runs.steps_of(orch.store, run_of(orch, lead).id)] == ["spec"]
    assert queued(orch).prompt == "Build the login page"
    brief = task_workflow.brief(orch.store, orch.agent(lead))
    assert "## Workflow `three`: step `spec` (1 of 3)" in brief
    assert "> Build the login page" in brief
    assert "- Your job in this step: Write the spec." in brief
    assert f"write `./.agents/tasks/{lead}/spec.md`" in brief
    assert "none in this step" in brief  # no pull request: the end says what happens

    orch.store.set_session(lead, "spec-session")
    hand_over(orch, lead)
    end_turn(orch)

    assert current(orch, lead).step == "build"
    agent = orch.agent(lead)
    assert agent.session_id is None  # a fresh context
    assert agent.model == "haiku"
    start_run = queued(orch)
    assert start_run.prompt.startswith("Step `build` (2 of 3) of the workflow `three` starts")
    brief = task_workflow.brief(orch.store, agent)
    assert f"Step `spec` handed over `./.agents/tasks/{lead}/spec.md`: read it." in brief
    assert "> Build the login page" in brief  # the task again, for the new session

    end_turn(orch)
    assert current(orch, lead).step == "review"
    assert "with the step_result tool" in task_workflow.brief(orch.store, orch.agent(lead))

    assert orch.give_step_result(lead, "approved") == {"step": "review", "result": "approved"}
    end_turn(orch)

    run = run_of(orch, lead)
    assert run.status == step_runs.DONE
    rows = step_runs.steps_of(orch.store, run.id)
    assert [(r.step, r.status, r.result) for r in rows] == [
        ("spec", "done", None),
        ("build", "done", None),
        ("review", "done", "approved"),
    ]
    assert orch.store.active_runs() == []
    assert state(orch, project, lead) == "in_review"
    assert "Its run has ended (done)" in task_workflow.brief(orch.store, orch.agent(lead))


def test_a_chat_off_claude_keeps_its_model_where_the_workflow_names_claudes(
    orch: Orchestrator, project: str
) -> None:
    write(orch, project, {**THREE, "roles": {"lead": {"model": "opus", "effort": "high"}}})

    lead = orch.start_chat(
        project, "Build the login page", workflow="three", model="m-1", effort="low"
    )["chat"]["id"]

    assert (orch.agent(lead).model, orch.agent(lead).effort) == ("m-1", "low")
    hand_over(orch, lead)
    end_turn(orch)
    assert orch.agent(lead).model == "haiku"  # the step's own model counts on any program


def test_each_step_writes_its_role_as_the_leads_when_its_turn_starts(
    orch: Orchestrator, project: str
) -> None:
    data = {
        **THREE,
        "steps": [
            {"id": "spec", "agent": {"role": "worker", "tools": ["Read"]}, "output": "spec.md"},
            *THREE["steps"][1:],
        ],
    }
    lead = start(orch, project, data)

    assert steps.write_role(orch.store, orch.agent(lead))
    role = task_workflow.role_of(orch.store, orch.agent(lead), orch.project(project).path)
    assert role.lead  # whatever the step's role is, the chat's lead stays a lead
    assert role.workflow == "three"
    assert not steps.write_role(orch.store, orch.agent(lead))  # unchanged: not written again


def test_a_step_waits_for_its_teams_turns_before_it_ends(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project)
    hand_over(orch, lead)
    worker = orch.create_agent(project, role="worker", parent_id=lead, worktree=False)
    worker_run = orch.send(worker.id, "Draft a part", sender=lead)
    lead_run = next(r for r in orch.store.active_runs() if r.agent_id == lead)
    orch.store.finish_run(lead_run.id, RunStatus.DONE)
    orch.run_ended(lead_run.id, lead)

    assert current(orch, lead).step == "spec"  # its worker is still at it

    orch.store.finish_run(worker_run.id, RunStatus.DONE)
    orch.run_ended(worker_run.id, worker.id)  # the lead hears of it: a notification turn
    assert current(orch, lead).step == "spec"
    end_turn(orch)
    assert current(orch, lead).step == "build"


def test_a_step_without_its_output_or_result_is_asked_once_more_then_waits_on_you(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project)
    end_turn(orch)  # no spec.md

    nudge = queued(orch)
    assert "still needs its output `spec.md`" in nudge.prompt
    with orch.store.connection() as conn:
        assert step_runs.is_own(conn, nudge.id)
    end_turn(orch)

    assert current(orch, lead).status == step_runs.WAITING
    asked = open_step_decision(orch, lead)
    assert "Step `spec` ended without its output `spec.md`" in asked.question
    assert asked.options == [steps.RETRY, steps.STOP]
    assert state(orch, project, lead) == "waiting"


def test_a_result_is_given_as_data_and_only_one_the_step_declares(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project)
    with pytest.raises(OrchestratorError, match="'spec' declares no results"):
        orch.give_step_result(lead, "approved")
    hand_over(orch, lead)
    end_turn(orch)
    end_turn(orch)

    with pytest.raises(OrchestratorError, match="takes one of: approved, changes_needed"):
        orch.give_step_result(lead, "looks good")
    other = orch.start_chat(project, "Something else")["chat"]["id"]
    with pytest.raises(OrchestratorError, match="you lead no step of a workflow"):
        orch.give_step_result(other, "approved")


def test_only_the_lead_of_a_step_with_results_gets_the_result_tool(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project)
    assert mcp_server.STEP_TOOL in mcp_server.removed_tools(lead)  # spec declares none
    hand_over(orch, lead)
    end_turn(orch)
    end_turn(orch)

    assert mcp_server.STEP_TOOL not in mcp_server.removed_tools(lead)
    assert mcp_server.STEP_TOOL in mcp_server.removed_tools(None)


def test_a_branch_on_a_result_skips_ahead(orch: Orchestrator, project: str) -> None:
    data = {
        **THREE,
        "name": "branching",
        "steps": [
            THREE["steps"][2],
            {
                "id": "route",
                "branch": {
                    "cases": [{"when": {"step": "review", "result": "approved"}, "go_to": "end"}]
                },
            },
            {"id": "fix", "agent": {"instructions": "Fix what the review found."}},
        ],
    }
    lead = start(orch, project, data)
    orch.give_step_result(lead, "approved")
    end_turn(orch)

    assert run_of(orch, lead).status == step_runs.DONE
    assert [r.step for r in step_runs.steps_of(orch.store, run_of(orch, lead).id)] == ["review"]

    again = orch.start_chat(project, "Once more", workflow="branching")["chat"]["id"]
    orch.give_step_result(again, "changes_needed")
    end_turn(orch)
    assert current(orch, again).step == "fix"


def test_the_runners_own_turns_show_in_the_chat_as_its_not_the_owners(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project)
    first = queued(orch)
    record.message(orch.store, first)
    hand_over(orch, lead)
    end_turn(orch)
    record.message(orch.store, queued(orch))

    entries, _ = record.entries(orch.store, lead)
    assert [(e.kind, e.author) for e in entries] == [
        (record.MESSAGE, record.USER),
        (record.NOTICE, record.SYSTEM),
    ]


# -- a turn cut short, Retry and Stop ---------------------------------------------------------


def test_a_turn_cut_short_is_retried_once_then_the_chat_waits_on_you(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project)
    end_turn(orch, RunStatus.FAILED, error="runner process died")  # a crash mid-step

    retry = queued(orch)
    assert retry.prompt == "Build the login page"  # the same turn again
    assert current(orch, lead).retried
    end_turn(orch, RunStatus.FAILED, error="runner process died")

    assert orch.store.active_runs() == []
    asked = open_step_decision(orch, lead)
    assert "Step `spec` failed twice: runner process died" in asked.question
    assert state(orch, project, lead) == "waiting"


def test_retry_starts_the_step_again_in_a_new_session(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project)
    end_turn(orch, RunStatus.FAILED, error="boom")
    end_turn(orch, RunStatus.FAILED, error="boom")
    orch.store.set_session(lead, "old")

    orch.answer_decision(open_step_decision(orch, lead).id, "1")

    step = current(orch, lead)
    assert (step.step, step.status, step.retried) == ("spec", step_runs.RUNNING, False)
    assert orch.agent(lead).session_id is None
    assert "Start step `spec` again" in queued(orch).prompt
    hand_over(orch, lead)
    end_turn(orch)
    assert current(orch, lead).step == "build"


def test_stop_ends_the_run_and_the_chat_goes_on_without_it(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project)
    end_turn(orch, RunStatus.FAILED, error="boom")
    end_turn(orch, RunStatus.FAILED, error="boom")

    orch.answer_decision(open_step_decision(orch, lead).id, steps.STOP)

    assert run_of(orch, lead).status == step_runs.STOPPED
    assert current(orch, lead).status == step_runs.STOPPED
    assert "stopped at step `spec`" in queued(orch).prompt
    end_turn(orch)
    assert current(orch, lead).step == "spec"  # nothing moves on after a stop


def test_a_stop_by_the_owner_neither_retries_nor_moves_on(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project)
    hand_over(orch, lead)
    end_turn(orch, RunStatus.STOPPED, error="stopped")

    assert orch.store.active_runs() == []
    assert current(orch, lead).step == "spec"
    orch.send(lead, "Go on")  # the owner's next message goes on with the step
    end_turn(orch)
    assert current(orch, lead).step == "build"


# -- caps -------------------------------------------------------------------------------------


def capped(caps: dict[str, Any]) -> dict[str, Any]:
    steps_ = [dict(step) for step in THREE["steps"]]
    steps_[0]["caps"] = caps
    return {**THREE, "name": "capped", "steps": steps_}


def test_a_turn_cap_stops_the_step_instead_of_asking_once_more(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project, capped({"turns": 1}))
    end_turn(orch)  # no spec.md, and no turn left to ask for it

    assert orch.store.active_runs() == []
    assert (
        "reached its cap of 1 turns, without its output" in open_step_decision(orch, lead).question
    )


def test_a_cost_cap_counts_the_whole_teams_turns(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project, capped({"cost_usd": 1}))
    worker = orch.create_agent(project, role="worker", parent_id=lead, worktree=False)
    orch.send(worker.id, "Draft a part")
    lead_run = next(r for r in orch.store.active_runs() if r.agent_id == lead)
    orch.store.finish_run(lead_run.id, RunStatus.DONE, cost_usd=0.6)
    orch.run_ended(lead_run.id, lead)
    assert current(orch, lead).status == step_runs.RUNNING

    worker_run = next(r for r in orch.store.active_runs() if r.agent_id == worker.id)
    orch.store.finish_run(worker_run.id, RunStatus.DONE, cost_usd=0.6)
    orch.run_ended(worker_run.id, worker.id)

    assert current(orch, lead).status == step_runs.WAITING  # while the lead hears of it
    assert "cap of $1 (spent $1.20)" in open_step_decision(orch, lead).question


def test_a_time_cap_stops_a_turn_when_the_steps_time_is_up(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project, capped({"minutes": 30}))
    seconds, why = steps.deadline(orch.store, orch.agent(lead)) or (0, "")
    assert 29 * 60 < seconds <= 30 * 60
    assert why == "step `spec` reached its cap of 30 minutes"

    with orch.store.connection() as conn:
        conn.execute("UPDATE step_runs SET started_at = '2026-01-01T00:00:00+00:00'")
    end_turn(orch, RunStatus.STOPPED, error=f"stopped: {why}")

    assert "Step `spec` reached its cap of 30 minutes" in open_step_decision(orch, lead).question
    assert steps.deadline(orch.store, orch.agent(lead)) is None  # it waits: no timer holds it


# -- resuming after a crash -------------------------------------------------------------------


def test_a_step_written_but_never_started_is_started_by_the_sweep(
    orch: Orchestrator, project: str, launched: list[Run], monkeypatch: pytest.MonkeyPatch
) -> None:
    write(orch, project)
    lead = orch.create_agent(project, role="lead", title="Build", worktree=False, workflow="three")
    run = step_runs.start(orch.store, lead.id, steps.workflows.find("three", orch.project(project).path),
                          "Build the login page", lead.provider, None, None)  # fmt: skip
    # The service died before the owner's message was queued.

    steps.resume(orch.store, orch._launch)
    assert orch.store.active_runs() == []  # too soon: another process may be writing

    monkeypatch.setattr(steps, "GRACE_SECONDS", 0)
    steps.resume(orch.store, orch._launch)

    started = queued(orch)
    assert started.prompt == "Build the login page"
    assert current(orch, lead.id).start_run == started.id
    assert launched[-1].id == started.id
    assert run_of(orch, lead.id).id == run.id


def test_a_step_done_without_the_next_written_is_moved_on_by_the_sweep(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = start(orch, project)
    hand_over(orch, lead)
    for run in orch.store.active_runs():
        orch.store.finish_run(run.id, RunStatus.DONE)
    step_runs.finish(orch.store, current(orch, lead))  # then the runner died

    monkeypatch.setattr(steps, "GRACE_SECONDS", 0)
    steps.resume(orch.store, orch._launch)

    assert current(orch, lead).step == "build"
    assert queued(orch).prompt.startswith("Step `build`")


def test_a_turn_queued_but_never_launched_is_launched_by_the_sweep(
    orch: Orchestrator, project: str, launched: list[Run], monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = start(orch, project)
    first = queued(orch)
    launched.clear()  # its launch was lost

    monkeypatch.setattr(steps, "GRACE_SECONDS", 0)
    steps.resume(orch.store, orch._launch)

    assert [run.id for run in launched] == [first.id]
    assert current(orch, lead).step == "spec"
    steps.resume(orch.store, orch._launch)  # another sweep: it was claimed, not launched twice
    assert [run.id for run in launched] == [first.id]


def test_two_drives_at_once_start_the_next_step_once(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project)
    hand_over(orch, lead)
    [run] = orch.store.active_runs()
    orch.store.finish_run(run.id, RunStatus.DONE)

    orch.run_ended(run.id, lead)
    orch.run_ended(run.id, lead)  # reconcile in another process saw it too
    steps.drive(orch.store, lead, orch._launch)

    assert [r.step for r in step_runs.steps_of(orch.store, run_of(orch, lead).id)] == [
        "spec",
        "build",
    ]
    assert len(orch.store.active_runs()) == 1


# -- the workflow a run keeps -----------------------------------------------------------------


def test_a_run_keeps_the_workflow_it_started_with(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project)
    write(
        orch,
        project,
        {
            **THREE,
            "steps": [THREE["steps"][0], {"id": "other", "agent": {"instructions": "Else."}}],
        },
    )
    hand_over(orch, lead)
    end_turn(orch)

    assert current(orch, lead).step == "build"  # as the file said when the chat started
    assert task_workflow.of_lead(orch.store, orch.agent(lead), None).steps[1]["id"] == "build"


def test_a_sub_lead_in_a_chat_with_steps_runs_the_default(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project)

    sub = orch.create_agent(project, role="lead", parent_id=lead, worktree=False)

    assert sub.workflow == task_workflow.DEFAULT
    with pytest.raises(OrchestratorError, match="has steps, which only a new chat runs"):
        orch.create_agent(project, role="lead", parent_id=lead, worktree=False, workflow="three")


def test_deleting_the_chat_deletes_its_runs(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project)
    end_turn(orch)

    orch.store.delete_agent(lead)

    assert step_runs.latest(orch.store, lead) is None
    with orch.store.connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM step_runs").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM step_turns").fetchone()[0] == 0


def test_the_runner_stops_a_turn_when_the_steps_time_is_up(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = orch.agent(start(orch, project, capped({"minutes": 30})))
    why = "step `spec` reached its cap of 30 minutes"
    monkeypatch.setattr(steps, "deadline", lambda store, agent: (0.0, why))
    assert runner.step_timer(orch.store, lead, MESSAGE) == why  # refused before it starts
    assert runner.step_timer(orch.store, lead, NOTIFICATION) is None  # it reports work done
    monkeypatch.setattr(steps, "deadline", lambda store, agent: (600.0, why))
    assert runner.step_timer(orch.store, lead, COMPACT) is None
    assert signal.getitimer(signal.ITIMER_REAL)[0] == 0  # no timer on a compaction

    signals: list[int] = []
    monkeypatch.setattr(runner.os, "kill", lambda pid, sig: signals.append(sig))
    monkeypatch.setattr(steps, "deadline", lambda store, agent: (600.0, why))
    before = signal.getsignal(signal.SIGALRM)
    try:
        assert runner.step_timer(orch.store, lead, MESSAGE) is None
        assert 0 < signal.getitimer(signal.ITIMER_REAL)[0] <= 600
        signal.getsignal(signal.SIGALRM)(signal.SIGALRM, None)  # the time is up
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, before)
        runner.capped.clear()
    assert signals == [signal.SIGTERM]  # stopped as a stop does


# -- owned paths ------------------------------------------------------------------------------


def first_step(**spec: Any) -> dict[str, Any]:
    """THREE with `spec` added to its first step's agent."""
    first = {**THREE["steps"][0], "agent": {**THREE["steps"][0]["agent"], **spec}}
    return {**THREE, "steps": [first, *THREE["steps"][1:]]}


@pytest.fixture
def enforcing(orch: Orchestrator, monkeypatch: pytest.MonkeyPatch) -> None:
    """The fake program (`orch` registers it) enforces owned paths, as Claude does."""
    monkeypatch.setattr(providers.PROVIDERS["fake"], "enforces_ownership", True, raising=False)


@pytest.mark.usefixtures("enforcing")
def test_a_step_owns_its_paths_while_it_runs_and_the_next_one_does_not(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project, first_step(owns=["docs/", "README.md"]))
    assert orch.agent(lead).owned_paths == '["docs/", "README.md"]'
    worker = orch.create_agent(project, parent_id=lead)
    assert worker.owned_paths == '["docs/", "README.md"]'  # its agents get them too
    narrower = orch.create_agent(project, parent_id=lead, owned_paths=["docs/api/"])
    assert narrower.owned_paths == '["docs/api/"]'
    with pytest.raises(OrchestratorError, match="may only narrow them"):
        orch.create_agent(project, parent_id=lead, owned_paths=["src/"])

    hand_over(orch, lead)
    end_turn(orch)
    assert current(orch, lead).step == "build"
    assert orch.agent(lead).owned_paths is None
    assert orch.create_agent(project, parent_id=lead, owned_paths=["src/"]).owned_paths


@pytest.mark.usefixtures("enforcing")
def test_the_chat_goes_on_without_the_owned_paths_of_its_last_step(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project, {**THREE, "steps": first_step(owns=["docs/"])["steps"][:1]})
    assert orch.agent(lead).owned_paths == '["docs/"]'
    hand_over(orch, lead)
    end_turn(orch)
    assert run_of(orch, lead).status == step_runs.DONE
    assert orch.agent(lead).owned_paths is None


def test_owned_paths_on_a_program_that_cannot_enforce_them_are_refused(
    orch: Orchestrator, project: str
) -> None:
    with pytest.raises(OrchestratorError, match="codex cannot enforce them"):
        start(orch, project, first_step(owns=["docs/"], program="codex"))
    with pytest.raises(OrchestratorError, match="fake cannot enforce them"):
        start(orch, project, first_step(owns=["docs/"]))  # the chat's program, known once seated
    with pytest.raises(OrchestratorError, match="leads out of the working directory"):
        start(orch, project, first_step(owns=["../elsewhere"]))


def test_a_later_step_that_owns_paths_on_such_a_program_waits_on_you(
    orch: Orchestrator, project: str
) -> None:
    second = {**THREE["steps"][1], "agent": {"instructions": "Build it.", "owns": ["src/"]}}
    lead = start(orch, project, {**THREE, "steps": [THREE["steps"][0], second]})
    hand_over(orch, lead)
    end_turn(orch)
    step = current(orch, lead)
    assert (step.step, step.status) == ("build", step_runs.WAITING)
    assert "fake cannot enforce them" in open_step_decision(orch, lead).question


# -- read-only steps --------------------------------------------------------------------------


def worktree_of_worker(orch: Orchestrator, project: str, lead: str) -> Path:
    """A worker of the chat with its worktree made, as its first turn would make it."""
    worker = orch.create_agent(project, parent_id=lead)
    git.add_worktree(orch.project(project).path, worker.cwd, worker.branch, worker.base_ref)
    return Path(worker.cwd)


def commit(cwd: Path) -> None:
    subprocess.run(["git", "-C", str(cwd), "add", "-A"], check=True)
    who = ["-c", "user.name=t", "-c", "user.email=t@example.com"]
    subprocess.run(["git", "-C", str(cwd), *who, "commit", "-qm", "work"], check=True)


def test_a_read_only_step_that_changed_nothing_moves_on(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project, first_step(read_only=True))
    assert current(orch, lead).tree is not None
    assert steps.reads_only(orch.store, orch.agent(lead))
    assert "This step is read-only" in task_workflow.brief(orch.store, orch.agent(lead))
    worktree_of_worker(orch, project, lead)  # a new worktree, with nothing in it

    hand_over(orch, lead)
    end_turn(orch)

    assert current(orch, lead).step == "build"
    assert not steps.reads_only(orch.store, orch.agent(lead))


@pytest.mark.parametrize(
    ("change", "found"),
    [
        (lambda cwd: (cwd / "notes.md").write_text("mine\n"), "has uncommitted changes"),
        (lambda cwd: ((cwd / "notes.md").write_text("mine\n"), commit(cwd)), "has new commits"),
    ],
)
def test_a_read_only_step_that_changed_a_new_worktree_waits_on_you(
    orch: Orchestrator, project: str, change: Any, found: str
) -> None:
    lead = start(orch, project, first_step(read_only=True))
    change(worktree_of_worker(orch, project, lead))

    hand_over(orch, lead)
    end_turn(orch)

    step = current(orch, lead)
    assert (step.step, step.status) == ("spec", step_runs.WAITING)
    question = open_step_decision(orch, lead).question
    assert "Step `spec` is read-only, and it changed the work" in question
    assert found in question

    orch.answer_decision(open_step_decision(orch, lead).id, "1")  # Retry: from the work as it is
    end_turn(orch)
    assert current(orch, lead).step == "build"


def test_a_read_only_step_that_changed_a_worktree_of_an_earlier_step_waits_on_you(
    orch: Orchestrator, project: str
) -> None:
    second = {**THREE["steps"][1], "agent": {"instructions": "Review it.", "read_only": True}}
    lead = start(orch, project, {**THREE, "steps": [THREE["steps"][0], second]})
    cwd = worktree_of_worker(orch, project, lead)
    (cwd / "app.py").write_text("print('one')\n")
    hand_over(orch, lead)
    end_turn(orch)
    assert current(orch, lead).step == "build"

    (cwd / "app.py").write_text("print('two')\n")  # the same file, uncommitted still
    end_turn(orch)
    assert "worktree has changed files" in open_step_decision(orch, lead).question


def test_a_read_only_steps_turn_runs_without_file_writing_tools(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake = providers.get("fake")
    invocation = fake.invocation
    seen: list[Any] = []
    monkeypatch.setattr(
        fake, "invocation", lambda ctx: (seen.append(ctx.loadout.tools), invocation(ctx))[1]
    )
    lead = start(orch, project, first_step(read_only=True, tools=["Bash", "Read", "Edit"]))
    hand_over(orch, lead)
    runner.main(queued(orch).id)
    assert seen == [("Bash", "Read")]

    assert current(orch, lead).step == "build"
    runner.main(queued(orch).id)  # the lead role's own, in a step that is not read-only
    assert seen[-1] == ("Bash", "Read", "Glob", "Grep")


def test_a_read_only_step_on_a_base_that_names_no_commit_is_refused(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(branch_flow, "start_ref", lambda *args: None)  # nor is another known
    with orch.store.connection() as conn:
        conn.execute("UPDATE projects SET base_branch = 'gone' WHERE name = ?", (project,))
    with pytest.raises(OrchestratorError, match="the base branch 'gone' names no commit"):
        start(orch, project, first_step(read_only=True))


def test_a_read_only_step_has_no_file_writing_tools() -> None:
    assert read_only.tools(("Bash", "Read", "Edit", "Write", "Grep")) == ("Bash", "Read", "Grep")
    assert "Bash" in read_only.tools(None) and "Edit" not in read_only.tools(None)
    assert read_only.tools(()) == ()


def test_a_read_only_step_needs_git() -> None:
    workflow = workflows.from_data(first_step(read_only=True))
    assert steps.unsupported(workflow) is None
    assert "read-only step ('spec'), which is checked with Git" in (
        steps.unsupported(workflow, with_git=False) or ""
    )


# -- what the profile lets the step's agents do (approvals.py) ----------------------------------


def test_a_change_of_the_profile_applies_from_the_next_step(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project)
    assert approvals.level(orch.store, orch.agent(lead)) == "safe_commands"

    orch.set_automation_profile(project, preset="hands-on")
    assert approvals.level(orch.store, orch.agent(lead)) == "safe_commands"  # the same step
    worker = orch.create_agent(project, role="worker", provider="fake", parent_id=lead)
    assert approvals.level(orch.store, worker) == "safe_commands"  # nor its workers
    hand_over(orch, lead)
    end_turn(orch)

    assert current(orch, lead).step == "build"
    assert approvals.level(orch.store, orch.agent(lead)) == "edit"
    orch.store.delete_agent(lead)
    with orch.store.connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM step_permissions").fetchone()[0] == 0


def test_a_step_waits_while_the_owner_is_asked_for_approval(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project)
    hand_over(orch, lead)
    asked = approvals.ask(orch.store, orch.agent(lead), Ask.of("Bash", {"command": "npm test"}))
    end_turn(orch)
    assert current(orch, lead).step == "spec" and state(orch, project, lead) == "waiting"

    orch.answer_decision(asked.id, approvals.ALLOW)
    end_turn(orch)
    assert current(orch, lead).step == "build"
