# ruff: noqa: F811  (the fixtures of test_step_blocks, imported, are parameters here)
"""Overnight mode (overnight.py, core/overnight.py; docs/overnight.md): what it skips, the guard
rails it leaves on, and how it turns itself off with a morning summary."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from test_step_blocks import (  # noqa: F401  (fixtures)
    at_gate,
    checks,
    git,
    identity,
    notes,
    tree,
)
from test_step_end import allow, at_end, chat_work, ending, run_end
from test_step_runner import (  # noqa: F401  (turns are queued and never run)
    capped,
    current,
    end_turn,
    launched,
    open_step_decision,
    queued,
    start,
)
from test_workflow_gates import claude  # noqa: F401  (a fixture)
from test_workflow_gates import gated as plan_gated
from typer.testing import CliRunner

from agentd import cli, decisions, overnight, plans, step_runs, task_workflow
from agentd.core import memories, steps
from agentd.core import overnight as overnight_ops
from agentd.errors import OrchestratorError
from agentd.service import Orchestrator
from agentd.web.app import app

# The store stamps decisions and runs with the real time, which the summary compares with the
# window's: the test's clock starts from it.
NOW = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=1)


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[datetime]:
    """The time overnight mode reads: the test moves it on with `clock[0] = ...`."""
    now = [NOW]
    monkeypatch.setattr(overnight, "clock", lambda: now[0])
    return now


def on(orch: Orchestrator, hours: float = 8) -> dict[str, Any]:
    return orch.start_overnight((NOW + timedelta(hours=hours)).isoformat())


def ask(orch: Orchestrator, agent_id: str, *questions: dict[str, Any]) -> decisions.Decision:
    return orch.ask_owner(agent_id, list(questions)).decision


def question(text: str, options: list[str], recommendation: str | None = None) -> dict[str, Any]:
    return decisions.item(text, options, recommendation)


# -- on, off and the time -----------------------------------------------------------------------


def test_a_time_of_day_is_the_next_one_and_a_time_gone_by_is_refused() -> None:
    now = datetime(2026, 12, 23, 22, 0).astimezone()
    until = overnight.until_of("07:00", now).astimezone()
    assert (until.hour, until.minute) == (7, 0) and now < until < now + timedelta(hours=24)
    later = overnight.until_of("23:30", now).astimezone()
    assert later - now == timedelta(minutes=90)
    for wrong, why in (
        ("25:00", "no time of day"),
        ("soon", "no time"),
        ((now - timedelta(minutes=1)).isoformat(), "has gone by"),
        ((now + timedelta(hours=25)).isoformat(), "24 hours at most"),
    ):
        with pytest.raises(ValueError, match=why):
            overnight.until_of(wrong, now)


def test_it_is_on_until_its_time_and_then_off_with_one_summary(
    orch: Orchestrator, clock: list[datetime]
) -> None:
    assert orch.overnight()["on"] is False
    view = on(orch)
    assert view["on"] is True and view["until"] == overnight.stamp(NOW + timedelta(hours=8))
    assert orch.overnight_tick() is None  # still on

    clock[0] = NOW + timedelta(hours=8)  # its time: off, whether or not a tick ran
    assert overnight.active(orch.store) is False
    ended = orch.overnight_tick()
    assert ended is not None and ended.ended_at == view["until"]
    assert ended.summary == {"finished": [], "decided": [], "waiting": []}
    assert orch.overnight_tick() is None  # summed up once
    shown = orch.overnight()
    assert shown["on"] is False and shown["summary"]["id"] == ended.id

    orch.overnight_seen(ended.id)
    assert orch.overnight()["summary"] is None
    with pytest.raises(OrchestratorError, match="no ended time"):
        orch.overnight_seen(ended.id + 1)


def test_turning_it_on_again_moves_its_end_and_off_ends_it_at_once(
    orch: Orchestrator, clock: list[datetime]
) -> None:
    first = on(orch, 2)
    second = on(orch, 6)
    assert second["started_at"] == first["started_at"] and second["until"] > first["until"]
    clock[0] = NOW + timedelta(hours=1)
    assert orch.stop_overnight()["on"] is False
    summary = orch.overnight()["summary"]
    assert summary["ended_at"] == overnight.stamp(clock[0])
    assert orch.stop_overnight()["summary"]["id"] == summary["id"]  # off already: nothing new


def test_turning_it_on_after_a_time_no_tick_ended_sums_that_time_up_first(
    orch: Orchestrator, clock: list[datetime]
) -> None:
    first = on(orch, 2)
    clock[0] = NOW + timedelta(hours=3)  # the service was down at its time
    second = orch.start_overnight((clock[0] + timedelta(hours=8)).isoformat())

    assert second["on"] is True and second["started_at"] == overnight.stamp(clock[0])
    ended = second["summary"]
    assert ended is not None and ended["started_at"] == first["started_at"]
    assert ended["ended_at"] == first["until"] and ended["summary"] is not None


# -- what it skips ------------------------------------------------------------------------------


def test_a_gate_passes_as_approved_and_says_so(
    orch: Orchestrator, project: str, clock: list[datetime]
) -> None:
    on(orch)
    lead = at_gate(orch, project)

    assert current(orch, lead).step == "build"
    (gate,) = [d for d in decisions.listing(orch.store, closed=True) if d.kind == step_runs.KIND]
    assert gate.state == decisions.WITHDRAWN and gate.answered_by == overnight.BY
    assert "Gate `ok`: overnight mode approved it without you." in notes(orch, lead)


def test_a_gate_that_waited_before_it_was_on_passes_at_the_next_tick(
    orch: Orchestrator, project: str, clock: list[datetime]
) -> None:
    lead = at_gate(orch, project)
    assert current(orch, lead).status == step_runs.WAITING
    on(orch)
    orch.overnight_tick()
    assert current(orch, lead).step == "build"


def test_a_question_gets_the_agents_own_guess_recorded_as_overnight_modes(
    orch: Orchestrator, project: str, clock: list[datetime], monkeypatch: pytest.MonkeyPatch
) -> None:
    proposed: list[int] = []
    monkeypatch.setattr(memories, "propose_answers", lambda o, d: proposed.append(d.id))
    lead = orch.create_agent(project, role="lead").id
    asked = ask(
        orch,
        lead,
        question("Which port?", ["3000", "8080"], "8080, as the README says"),
        question("Which database?", ["SQLite", "Postgres"]),
    )
    on(orch)
    orch.overnight_tick()

    answered = decisions.get(orch.store, asked.id)
    assert answered is not None and answered.state == decisions.ANSWERED
    assert answered.answers == ["8080, as the README says", "SQLite"]
    assert answered.answered_by == overnight.BY
    assert overnight.ANSWER_NOTE in queued(orch).prompt
    assert proposed == []  # never offered for memory
    assert decisions.answered_questions(orch.store, project) == []  # nor reused as yours
    assert decisions.earlier_answer(orch.store, project, "Which port?") is None


def test_while_it_is_off_a_read_of_the_state_answers_nothing(
    orch: Orchestrator, project: str, clock: list[datetime]
) -> None:
    lead = at_gate(orch, project)
    asked = ask(orch, lead, question("Which port?", ["3000"], "3000"))
    orch.overview()  # what every read of the state runs, with the tick
    orch.chat_list(project)

    assert current(orch, lead).status == step_runs.WAITING
    still = decisions.get(orch.store, asked.id)
    assert still is not None and still.state == decisions.OPEN
    assert orch.store.active_runs() == []


def test_a_plan_review_is_approved(orch: Orchestrator, project: str, clock: list[datetime]) -> None:
    lead = orch.create_agent(project, role="lead")
    path = Path(lead.cwd) / ".agents/tasks" / lead.id / "plans" / f"{lead.id}-plan-1.md"
    path.parent.mkdir(parents=True)
    path.write_text("# Plan\n")
    plans.submitted_copy(path).write_text("# Plan\n")  # as plan_guard writes it
    _, review = plans.submitted(orch.store, lead, str(path))
    assert review is not None
    on(orch)
    orch.overnight_tick()

    approved = decisions.get(orch.store, review.id)
    assert approved is not None and approved.answer == plans.APPROVE
    assert approved.answered_by == overnight.BY
    assert orch.agent(lead.id).plan_state is None
    assert str(path) in queued(orch).prompt


def test_the_prompts_assume_plan_without_review_and_open_a_pull_request(
    orch: Orchestrator, project: str, clock: list[datetime]
) -> None:
    lead = orch.create_agent(project, role="lead")
    before = task_workflow.brief(orch.store, lead)
    assert "ask the user what the plan needs with request_decision and wait" in before
    on(orch)
    text = task_workflow.brief(orch.store, lead)
    assert "do not wait for answers: decide" in text
    assert "your plan needs no approval" in text
    assert "open it when the work is checked, without asking" in text


def test_a_lead_started_in_it_skips_its_workflows_plan_gate(
    orch: Orchestrator, claude: str, clock: list[datetime]
) -> None:
    assert orch.agent(plan_gated(orch, claude, plan=True)).plan_state == plans.PLANNING
    on(orch)
    assert orch.agent(plan_gated(orch, claude, plan=True)).plan_state is None


# -- the guard rails it leaves on ---------------------------------------------------------------


def test_a_cap_and_a_memory_card_still_wait_for_you(
    orch: Orchestrator, project: str, clock: list[datetime]
) -> None:
    lead = start(orch, project, capped({"turns": 1}))
    end_turn(orch)  # no spec.md, and no turn left to ask for it
    card = decisions.record(
        orch.store, orch.agent(lead), "Remember this?", ["Keep", "Forget"], None, kind="memory"
    )
    on(orch)
    orch.overnight_tick()

    assert "reached its cap of 1 turns" in open_step_decision(orch, lead).question
    kept = decisions.get(orch.store, card.id)
    assert kept is not None and kept.state == decisions.OPEN
    clock[0] = NOW + timedelta(hours=9)
    ended = orch.overnight_tick()
    assert ended is not None and ended.summary is not None
    waiting = {item["decision"] for item in ended.summary["waiting"]}
    assert {card.id, open_step_decision(orch, lead).id} <= waiting


def test_a_merge_without_the_projects_permission_still_waits(
    orch: Orchestrator,
    project: str,
    checks: list[int],
    tree: Path,
    repo: Path,
    clock: list[datetime],
) -> None:
    on(orch)
    lead = at_end(orch, project, ending("merge"))
    chat_work(tree)
    allow(repo, "allow_merge: true\nprotected_branches: [main]\n")
    before = git(repo, "rev-parse", "main")
    run_end(orch, lead)
    orch.overnight_tick()

    asked = open_step_decision(orch, lead)
    assert "`main` is a protected branch" in asked.question
    assert asked.options == [steps.TRY_END, steps.STOP]
    assert git(repo, "rev-parse", "main") == before


# -- the morning summary ------------------------------------------------------------------------


def test_the_summary_lists_what_it_decided_and_what_waits(
    orch: Orchestrator, project: str, clock: list[datetime]
) -> None:
    on(orch)
    lead = at_gate(orch, project)
    asked = ask(orch, lead, question("Which port? token ghp_" + "a" * 36, ["3000"], None))
    orch.overnight_tick()
    clock[0] = NOW + timedelta(hours=8)
    ended = orch.overnight_tick()

    assert ended is not None and ended.summary is not None
    decided = {item["decision"]: item for item in ended.summary["decided"]}
    assert decided[asked.id]["answer"] == "3000"
    assert "ghp_" not in decided[asked.id]["question"]  # redacted
    assert any(item["kind"] == step_runs.KIND for item in decided.values())


def test_the_command_turns_it_on_shows_it_and_turns_it_off(
    orch: Orchestrator, clock: list[datetime]
) -> None:
    runner = CliRunner()
    until = (NOW + timedelta(hours=8)).isoformat()
    result = runner.invoke(cli.app, ["overnight", "on", "--until", until])
    assert result.exit_code == 0, result.output
    assert "overnight mode: on until" in result.output
    result = runner.invoke(cli.app, ["overnight", "on", "--until", "soon"])
    assert result.exit_code != 0 and "no time" in result.output

    result = runner.invoke(cli.app, ["overnight", "off"])
    assert result.exit_code == 0, result.output
    assert "overnight mode: off" in result.output and "morning summary #" in result.output
    window = orch.overnight()["summary"]["id"]
    result = runner.invoke(cli.app, ["overnight", "seen", str(window)])
    assert result.exit_code == 0 and "morning summary" not in result.output
    assert overnight_ops.view(orch)["summary"] is None


def test_the_api_turns_it_on_and_off_and_the_state_shows_it(
    orch: Orchestrator, clock: list[datetime]
) -> None:
    client = TestClient(app, base_url="http://localhost")
    origin = {"origin": "http://localhost"}
    until = (NOW + timedelta(hours=8)).isoformat()
    reply = client.post("/api/overnight", json={"on": True, "until": until}, headers=origin)
    assert reply.status_code == 200 and reply.json()["on"] is True
    assert client.get("/api/state").json()["overnight"]["on"] is True
    for wrong in ({"on": True}, {"on": "yes"}, {"on": True, "until": "soon"}):
        reply = client.post("/api/overnight", json=wrong, headers=origin)
        assert reply.status_code == 400, wrong

    reply = client.post("/api/overnight", json={"on": False}, headers=origin)
    summary = reply.json()["summary"]
    assert reply.json()["on"] is False and summary is not None
    reply = client.post("/api/overnight/seen", json={"id": summary["id"]}, headers=origin)
    assert reply.status_code == 200 and client.get("/api/overnight").json()["summary"] is None
