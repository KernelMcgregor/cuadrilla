"""Plan first (plan_first.py, docs/automation.md#plan-first): the dial of the automation profile,
read as a chat's work starts, on a program that holds plans for review (Claude Code) and on one
that does not, with and without a workflow that has the owner approve a plan of its own."""

from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fakecli.claude import PLAN_TEXT
from fakeprovider import FakeClaude, claude_runs
from test_step_blocks import SHARED, agent, brief, flow
from test_step_runner import current, end_turn, run_of, state, write

from agentd import (
    automation,
    config,
    decisions,
    mcp_server,
    plan_first,
    plans,
    providers,
    record,
    step_runs,
    task_workflow,
    workflows,
)
from agentd.core import launcher, steps
from agentd.models import RunStatus
from agentd.service import Orchestrator

GATE = {"id": "approve", "gate": {"ask": "Go on?"}}
PLAIN = flow("plain", agent("build"), agent("check"))
PLANNED = flow("planned", agent("plan"), GATE, agent("build"))
TASK = "Rename the login page"


@pytest.fixture(autouse=True)
def fakes(orch: Orchestrator, monkeypatch: pytest.MonkeyPatch) -> None:
    """`claude` holds a plan for review, `fake` does not; here and in runners."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())


@pytest.fixture
def unrun(monkeypatch: pytest.MonkeyPatch) -> None:
    """Turns are queued and never run."""
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)


def chat(
    orch: Orchestrator,
    project: str,
    value: str,
    data: dict[str, Any] = PLAIN,
    provider: str = "claude",
    task: str = TASK,
) -> str:
    automation.change(orch.store, project, dials={"plan_first": value})
    write(orch, project, data)
    started = orch.start_chat(project, task, workflow=data["name"], provider=provider)
    return started["chat"]["id"]


def wait(orch: Orchestrator, agent_id: str, turn: int = 0):
    """The agent's turn number `turn`, once it has ended; a next one may already run."""
    ends = time.monotonic() + 30
    while time.monotonic() < ends:
        runs = orch.store.runs_of(agent_id)
        if len(runs) > turn and not runs[turn].status.active:
            break
        time.sleep(0.1)
    run = orch.store.runs_of(agent_id)[turn]
    assert run.status is RunStatus.DONE, run.error
    return run


def review(orch: Orchestrator) -> decisions.Decision:
    [found] = decisions.listing(orch.store)
    assert found.kind == plans.KIND
    return found


# -- each value, with and without a workflow that plans --------------------------------------


@pytest.mark.usefixtures("unrun")
@pytest.mark.parametrize("provider", ["claude", "fake"])
@pytest.mark.parametrize("value", ["always", "large", "no"])
def test_the_dial_decides_where_the_workflow_has_no_plan(
    orch: Orchestrator, project: str, value: str, provider: str
) -> None:
    lead = chat(orch, project, value, provider=provider)

    text = brief(orch, lead)
    always = plan_first.PLAN_MODE if provider == "claude" else plan_first.BY_ANSWER
    expected = {"always": always, "large": plan_first.JUDGE, "no": None}[value]
    assert orch.agent(lead).plan_state == (plans.PLANNING if value == "always" else None)
    assert (f"- Plan: {expected}." in text) if expected else ("- Plan:" not in text)


@pytest.mark.usefixtures("unrun")
@pytest.mark.parametrize("provider", ["claude", "fake"])
@pytest.mark.parametrize("value", ["always", "large", "no"])
def test_a_workflow_that_plans_wins(
    orch: Orchestrator, project: str, value: str, provider: str
) -> None:
    lead = chat(orch, project, value, PLANNED, provider)

    assert orch.agent(lead).plan_state is None
    assert "- Plan:" not in brief(orch, lead)


@pytest.mark.usefixtures("unrun")
@pytest.mark.parametrize("value", ["always", "large", "no"])
def test_the_dial_in_a_chat_without_steps(orch: Orchestrator, project: str, value: str) -> None:
    team = {"name": "crew", "description": "A test's.", "roles": {"lead": {"model": "opus"}}}
    lead = chat(orch, project, value, {**team, "gates": {"plan": False}})
    gated = chat(orch, project, value, {**team, "name": "gated", "gates": {"plan": True}})
    other = chat(orch, project, value, {**team, "name": "gated", "gates": {"plan": True}}, "fake")

    own = "Plan: your plan needs no approval"
    said = {"always": f"Plan: {plan_first.PLAN_MODE}", "large": plan_first.JUDGE, "no": own}[value]
    assert said in brief(orch, lead)
    assert orch.agent(lead).plan_state == (plans.PLANNING if value == "always" else None)
    assert orch.agent(gated).plan_state == plans.PLANNING  # the workflow's, whatever the dial
    assert "(plan mode).\n" in brief(orch, gated)
    # The gate is plan mode, which this program has not: the dial holds.
    assert orch.agent(other).plan_state == (plans.PLANNING if value == "always" else None)


def test_a_workflow_plans_itself_with_a_gate_between_its_steps() -> None:
    def itself(*steps: dict[str, Any]) -> bool:
        return workflows.plans_itself(workflows.from_data(flow("f", *steps)))

    assert itself(agent("plan"), GATE, agent("build"))
    assert itself(agent("map"), agent("plan"), GATE, agent("build"))
    assert not itself(agent("build"), GATE)  # approves the work, not a plan
    assert not itself(agent("build"))
    planning = {f.name for f in workflows.available()[0] if workflows.plans_itself(f)}
    assert planning == {"default", "frontier", "budget", "best-of-n", "spec-build-approve"}


# -- the plan and what follows it ------------------------------------------------------------


def test_a_program_without_plan_review_posts_its_plan_and_waits(
    orch: Orchestrator, project: str
) -> None:
    lead = chat(orch, project, "always", provider="fake", task=PLAN_TEXT)  # it echoes the task

    wait(orch, lead)

    asked = review(orch)
    path = Path(asked.plan_path or "")
    assert plans.last(orch.store, orch.agent(lead)) == path and PLAN_TEXT in path.read_text()
    assert orch.agent(lead).plan_state == plans.REVIEW
    assert state(orch, project, lead) == "waiting"
    said = [entry.text for entry in record.entries(orch.store, lead, None, 100)[0]]
    assert sum("## Risks and out of scope" in text for text in said) == 2  # the task, the plan
    assert any(text.startswith("Plan submitted for review") for text in said)
    assert current(orch, lead).step == "build"  # the step is not done

    orch.answer_decision(asked.id, "Keep planning\n> None.\nName the API change.")
    again = wait(orch, lead, 1)
    assert "whole revised plan as your answer" in again.prompt
    assert "ExitPlanMode" not in again.prompt
    assert orch.agent(lead).plan_state is not None


def test_an_approved_plan_is_carried_out_and_the_run_goes_on(
    orch: Orchestrator, project: str
) -> None:
    lead = chat(orch, project, "always", provider="fake", task=PLAN_TEXT)
    wait(orch, lead)
    asked = review(orch)

    orch.answer_decision(asked.id, "Approve")
    wait(orch, lead, 1)

    assert orch.agent(lead).plan_state is None
    prompts = [run.prompt for run in orch.store.runs_of(lead)]
    assert "Your plan was approved" in prompts[1]
    said = plan_first.line(orch.store, orch.agent(lead), plan_first.NO)
    assert said == f"the user approved your plan, `{asked.plan_path}`: carry it out"
    ends = time.monotonic() + 30
    while run_of(orch, lead).status != step_runs.DONE and time.monotonic() < ends:
        time.sleep(0.1)
    assert run_of(orch, lead).status == step_runs.DONE
    assert not decisions.listing(orch.store)  # no second plan


def test_claude_plans_in_plan_mode(orch: Orchestrator, project: str) -> None:
    lead = chat(orch, project, "always", task="PLAN")

    run = wait(orch, lead)

    [seen] = claude_runs(config.run_dir(run.id))
    assert seen["argv"][seen["argv"].index("--permission-mode") + 1] == "plan"
    assert review(orch).plan_path
    assert current(orch, lead).step == "build"


@pytest.mark.parametrize("provider", ["claude", "fake"])
def test_a_lead_that_judges_its_task_large_has_its_plan_reviewed(
    orch: Orchestrator, project: str, provider: str
) -> None:
    lead = chat(orch, project, "large", provider=provider, task=PLAN_TEXT)

    wait(orch, lead)

    assert Path(review(orch).plan_path or "").exists()
    assert orch.agent(lead).plan_state == plans.REVIEW


# -- the edges -------------------------------------------------------------------------------


@pytest.mark.usefixtures("unrun")
def test_a_turn_without_its_plan_is_asked_for_it_and_never_ends_the_step(
    orch: Orchestrator, project: str
) -> None:
    lead = chat(orch, project, "always", provider="fake")

    end_turn(orch)
    [nudge] = orch.store.active_runs()
    assert "still needs a plan for the owner's approval" in nudge.prompt
    end_turn(orch)
    [asked] = decisions.listing(orch.store)
    assert asked.kind == step_runs.KIND and current(orch, lead).step == "build"

    orch.answer_decision(asked.id, "Stop the workflow")
    assert orch.agent(lead).plan_state is None


@pytest.mark.usefixtures("unrun")
def test_a_lead_that_went_ahead_is_not_asked_to_judge_again(
    orch: Orchestrator, project: str
) -> None:
    lead = chat(orch, project, "large")
    orch.create_agent(project, name="map", parent_id=lead, worktree=False)
    assert task_workflow.plans_by_answer(orch.store, orch.agent(lead))  # it may still read first

    orch.create_agent(project, name="build", parent_id=lead, worktree=True)

    assert not task_workflow.plans_by_answer(orch.store, orch.agent(lead))
    assert plan_first.JUDGE not in brief(orch, lead)


@pytest.mark.usefixtures("unrun")
def test_a_stopped_run_leaves_no_plan_to_review(orch: Orchestrator, project: str) -> None:
    lead = chat(orch, project, "always")
    plans.submitted(orch.store, orch.agent(lead), "plan.md")

    steps.stop_run(orch.store, lead)

    assert not decisions.listing(orch.store) and orch.agent(lead).plan_state is None


@pytest.mark.usefixtures("unrun")
def test_only_the_first_step_plans(orch: Orchestrator, project: str) -> None:
    lead = chat(orch, project, "large")

    end_turn(orch)

    assert current(orch, lead).step == "check"
    assert "- Plan:" not in brief(orch, lead)


@pytest.mark.usefixtures("unrun")
def test_the_agents_of_a_parallel_first_step_each_plan_for_the_owner(
    orch: Orchestrator, project: str
) -> None:
    both = {"id": "both", "parallel": {"steps": [agent("api"), agent("web")]}}
    lead = chat(orch, project, "always", flow("fanned", both, agent("wrap"), team=SHARED), "fake")

    rows = step_runs.inside(orch.store, current(orch, lead))
    for row in rows:
        found = orch.agent(row.agent_id or "")
        assert found.plan_state == plans.PLANNING
        assert plan_first.BY_ANSWER in brief(orch, found.id)
        assert plans.reviewer(orch.store, found) is None
        assert plans.task_id(orch.store, found) == found.id
    assert len(rows) == 2 and orch.agent(lead).plan_state is None


@pytest.mark.usefixtures("unrun")
def test_a_chat_on_auto_plans_once_it_has_picked(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    automation.change(orch.store, project, dials={"plan_first": "always"})
    lead = orch.start_chat(project, TASK, provider="claude")["chat"]["id"]
    monkeypatch.setenv("ORCH_AGENT_ID", lead)
    assert orch.agent(lead).plan_state is None  # it only picks

    mcp_server.pick_workflow("solo", "A contained change.")
    end_turn(orch)

    assert orch.agent(lead).plan_state == plans.PLANNING


@pytest.mark.usefixtures("unrun")
def test_overnight_mode_plans_nothing_first(orch: Orchestrator, project: str) -> None:
    orch.start_overnight((datetime.now(UTC) + timedelta(hours=8)).isoformat())

    lead = chat(orch, project, "always")

    assert orch.agent(lead).plan_state is None and "- Plan:" not in brief(orch, lead)


@pytest.mark.usefixtures("unrun")
def test_the_chat_list_says_that_a_chat_plans(orch: Orchestrator, project: str) -> None:
    planning, free = chat(orch, project, "always"), chat(orch, project, "no")

    shown = {each["id"]: each["plans"] for each in orch.chat_list(project)}
    assert shown == {planning: True, free: False}


@pytest.mark.parametrize("task", ["Small, so I go ahead.", f"As in:\n```\n{PLAN_TEXT}\n```\nDone."])
def test_an_answer_without_every_section_is_no_plan(
    orch: Orchestrator, project: str, task: str
) -> None:
    lead = chat(orch, project, "large", provider="fake", task=task)

    run = wait(orch, lead)

    assert run.status is RunStatus.DONE
    assert plans.last(orch.store, orch.agent(lead)) is None
    assert orch.agent(lead).plan_state is None
