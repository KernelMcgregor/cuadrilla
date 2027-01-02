"""Auto (core/auto_pick.py, workflow_picks.py): a new chat that names no workflow, in a project
whose config names none, runs the workflow its lead picks on its first turn, and says which and
why (docs/workflows.md#auto). Turns are queued and never run: the test ends them itself."""

from __future__ import annotations

import sqlite3
from dataclasses import replace
from pathlib import Path

import pytest
from test_step_blocks import FIRST, notes
from test_step_runner import current, end_turn, launched, queued, run_of, write  # noqa: F401

from agentd import mcp_server, roles, runner, step_runs, task_workflow, workflow_picks, workflows
from agentd.core import auto_pick, steps
from agentd.errors import OrchestratorError
from agentd.models import RunStatus
from agentd.service import Orchestrator
from agentd.store import now

TASK = "Fix the login form"
WHY = "A contained change with a known cause."


def auto(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """A chat on Auto; the MCP tools act as its lead."""
    lead = orch.start_chat(project, TASK)["chat"]["id"]
    monkeypatch.setenv("ORCH_AGENT_ID", lead)
    return lead


def listed(orch: Orchestrator, project: str, lead: str) -> tuple[str | None, bool]:
    """The chat's `workflow` and `plans` in the chat list."""
    chat = next(c for c in orch.chat_list(project) if c["id"] == lead)
    return chat["workflow"], chat["plans"]


def brief(orch: Orchestrator, lead: str) -> str:
    agent = orch.agent(lead)
    return runner.workflow_brief(orch.store, agent, roles.load(agent.role, None))


def test_a_chat_on_auto_runs_nothing_until_its_lead_picks(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)

    agent = orch.agent(lead)
    assert agent.workflow is None and agent.plan_state is None  # no plan mode for the pick
    assert step_runs.latest(orch.store, lead) is None
    assert queued(orch).prompt == TASK
    text = brief(orch, lead)
    assert text.startswith("## Workflow: Auto")
    for name in ("default", "solo", "research", "triage", "spec-build-approve"):
        assert f"- `{name}`: " in text
    assert "call pick_workflow" in text and "which workflow you picked and why" in text
    assert mcp_server.PICK_TOOL not in mcp_server.removed_tools(lead)
    # No role of any workflow is written before the pick.
    assert not runner.task_roles(orch.store, agent, orch.project(project))
    assert not (task_workflow.task_dir(agent) / "roles").exists()
    with pytest.raises(OrchestratorError, match="pick the chat's workflow first"):
        mcp_server.spawn_agent("Map the code", role="explorer")


def test_the_picked_workflow_runs_from_its_first_step_with_a_note_of_why(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)

    assert mcp_server.pick_workflow("solo", WHY)["workflow"] == "solo"
    assert step_runs.latest(orch.store, lead) is None  # it starts once the turn ends
    end_turn(orch)

    assert orch.agent(lead).workflow == "solo"
    run = run_of(orch, lead)
    assert (run.workflow, run.task) == ("solo", TASK)
    assert current(orch, lead).step == "build"
    assert queued(orch).prompt == TASK  # the first step starts with the owner's message
    assert f"Auto picked `solo`: {WHY}" in notes(orch, lead)
    assert "## Workflow `solo`: step `build`" in brief(orch, lead)
    assert mcp_server.PICK_TOOL in mcp_server.removed_tools(lead)
    with pytest.raises(OrchestratorError, match="picks no workflow"):
        mcp_server.pick_workflow("default", WHY)
    chat = next(c for c in orch.chat_list(project) if c["id"] == lead)
    assert chat["workflow"] == "solo"


def test_a_picked_workflow_may_start_with_parallel_steps(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    write(orch, project, FIRST)
    lead = auto(orch, project, monkeypatch)
    mcp_server.pick_workflow("first", WHY)
    end_turn(orch)

    rows = step_runs.inside(orch.store, current(orch, lead))
    assert [row.step for row in rows] == ["api", "web"]
    assert {run.agent_id for run in orch.store.active_runs()} == {row.agent_id for row in rows}


def test_the_chat_list_names_no_workflow_until_the_picked_one_runs(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    assert listed(orch, project, lead) == (None, False)
    mcp_server.pick_workflow("solo", WHY)
    assert listed(orch, project, lead) == (None, False)  # the pick turn has not ended
    end_turn(orch)
    assert listed(orch, project, lead) == ("solo", False)


def test_the_chat_list_names_no_workflow_while_the_picked_one_starts(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    claimed(orch, lead, now())
    assert listed(orch, project, lead) == (None, False)


def test_a_later_pick_replaces_an_earlier_one(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    mcp_server.pick_workflow("solo", WHY)
    mcp_server.pick_workflow("research", "It is a question, not a change.")
    end_turn(orch)
    assert run_of(orch, lead).workflow == "research"


def test_a_workflow_the_chat_cannot_run_is_refused_with_those_it_can(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    write(
        orch,
        project,
        {
            "name": "careful",
            "description": "One team, without steps.",
            "roles": {"lead": {"model": "opus"}},
        },
    )

    with pytest.raises(OrchestratorError, match=r"unknown workflow 'nope'.*can run: .*solo"):
        mcp_server.pick_workflow("nope", WHY)
    with pytest.raises(OrchestratorError, match="'careful' has no steps"):
        mcp_server.pick_workflow("careful", WHY)
    with pytest.raises(OrchestratorError, match="say why"):
        mcp_server.pick_workflow("solo", "  ")
    assert "`careful`" not in brief(orch, lead)
    assert workflow_picks.get(orch.store, lead).workflow is None


def test_fable_workflows_are_not_offered_without_the_owners_consent(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    on_claude = replace(orch.agent(lead), provider="claude")

    names = [w.name for w in auto_pick.choices(orch.store, on_claude)]

    assert "default" in names and "frontier" not in names
    with pytest.raises(OrchestratorError, match="runs Fable"):
        auto_pick.pick(orch.store, on_claude, "frontier", WHY)


def test_a_message_that_changes_no_file_runs_no_workflow_and_the_next_picks(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    text = brief(orch, lead)
    assert "with `none`" in text and "`quick_action`" in text

    assert mcp_server.pick_workflow("none", "")["workflow"] == "none"
    end_turn(orch)
    orch.chat_list(project)  # its sweep starts nothing either
    assert step_runs.latest(orch.store, lead) is None
    chat = next(c for c in orch.chat_list(project) if c["id"] == lead)
    assert chat["workflow"] is None and chat["needs_no_workflow"] is True
    assert chat["state"] == "in_review"
    assert notes(orch, lead) == []

    orch.send(lead, "Now fix the banner")
    mcp_server.pick_workflow("solo", WHY)
    end_turn(orch)
    run = run_of(orch, lead)
    assert (run.workflow, run.task) == ("solo", "Now fix the banner")
    chat = next(c for c in orch.chat_list(project) if c["id"] == lead)
    assert chat["workflow"] == "solo" and chat["needs_no_workflow"] is False


def test_a_turn_that_picks_nothing_runs_default_and_says_so(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    end_turn(orch)

    assert run_of(orch, lead).workflow == "default"
    assert current(orch, lead).step == "plan"
    assert "Auto: the lead picked no workflow, so this chat runs `default`." in notes(orch, lead)


def test_a_pick_that_no_longer_runs_runs_default(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    data = {
        "name": "mine",
        "description": "Mine.",
        "steps": [{"id": "do", "agent": {"instructions": "Do it."}}],
        "end": {"action": "none"},
    }
    path = write(orch, project, data)
    mcp_server.pick_workflow("mine", WHY)
    path.unlink()
    end_turn(orch)

    assert run_of(orch, lead).workflow == "default"
    assert any(n.startswith("Auto picked `mine`, which cannot run now") for n in notes(orch, lead))


def test_a_message_sent_while_picking_is_a_pick_turn_too(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    first = queued(orch)
    orch.send(lead, "Small, please")

    orch.store.finish_run(first.id, RunStatus.DONE)
    orch.run_ended(first.id, lead)
    assert workflow_picks.picking(orch.store, lead)  # the next message is still to come

    mcp_server.pick_workflow("solo", WHY)
    end_turn(orch)
    assert run_of(orch, lead).workflow == "solo"


def test_a_stopped_pick_turn_leaves_the_chat_picking(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    end_turn(orch, RunStatus.STOPPED)

    assert workflow_picks.picking(orch.store, lead)
    assert step_runs.latest(orch.store, lead) is None


def test_a_chosen_workflow_or_the_repos_default_picks_nothing(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    chosen = orch.start_chat(project, TASK, workflow="solo")["chat"]["id"]
    (repo / ".agents").mkdir(exist_ok=True)
    (repo / ".agents" / "config.yaml").write_text("workflow: research\n")
    repos = orch.start_chat(project, TASK)["chat"]["id"]

    for lead, name in ((chosen, "solo"), (repos, "research")):
        assert workflow_picks.get(orch.store, lead) is None
        assert run_of(orch, lead).workflow == name


def test_the_chat_list_starts_a_pick_that_a_crash_left(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    mcp_server.pick_workflow("solo", WHY)
    orch.store.finish_run(queued(orch).id, RunStatus.DONE)  # its runner died before run_ended

    orch.chat_list(project)

    assert run_of(orch, lead).workflow == "solo"
    orch.chat_list(project)  # once only
    assert len(orch.store.active_runs(lead)) == 1


def claimed(orch: Orchestrator, lead: str, at: str) -> None:
    """The pick claimed at `at` by a process that then died."""
    with orch.store.connection() as conn:
        conn.execute(
            "UPDATE workflow_picks SET status = ?, claimed_at = ? WHERE chat_id = ?",
            (workflow_picks.STARTING, at, lead),
        )


def test_the_chat_list_takes_over_a_start_whose_process_died(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    mcp_server.pick_workflow("solo", WHY)
    orch.store.finish_run(queued(orch).id, RunStatus.DONE)
    claimed(orch, lead, now())

    orch.chat_list(project)
    assert step_runs.latest(orch.store, lead) is None  # it may still be starting

    claimed(orch, lead, "2026-01-01T00:00:00+00:00")
    orch.chat_list(project)
    assert run_of(orch, lead).workflow == "solo"
    assert workflow_picks.get(orch.store, lead).status == workflow_picks.STARTED


def test_a_run_a_dead_process_began_is_recorded_and_goes_on(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    orch.store.finish_run(queued(orch).id, RunStatus.DONE)
    steps.begin(orch.store, orch.agent(lead), workflows.find("solo"), TASK)
    claimed(orch, lead, "2026-01-01T00:00:00+00:00")

    orch.chat_list(project)

    assert orch.agent(lead).workflow == "solo"
    assert run_of(orch, lead).workflow == "solo"
    assert queued(orch).prompt == TASK
    assert "Auto picked `solo`." in notes(orch, lead)


def test_a_run_that_cannot_begin_leaves_a_team_chat_and_asks_again(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    mcp_server.pick_workflow("solo", WHY)

    def refuse(*args: object) -> None:
        raise steps.StepError("step 'build': no role 'builder'")

    monkeypatch.setattr(steps, "begin", refuse)
    end_turn(orch)

    assert step_runs.latest(orch.store, lead) is None
    assert orch.agent(lead).workflow is None  # its next message is a turn of default's team
    assert listed(orch, project, lead) == ("default", True)
    assert workflow_picks.get(orch.store, lead).status == workflow_picks.STARTED
    [note] = notes(orch, lead)
    assert note.startswith(f"Auto picked `solo`: {WHY} Its run could not start: step 'build'")
    assert note.endswith("Send your message again: the chat runs it as `default`'s team.")
    assert not orch.store.active_runs(lead)


def test_a_titled_lead_created_without_a_workflow_opens_its_pick(
    orch: Orchestrator, project: str
) -> None:
    lead = orch.create_agent(project, role="lead", title="Fix it", worktree=False)
    assert workflow_picks.picking(orch.store, lead.id)
    assert orch.agent(lead.id).plan_state is None


def test_deleting_the_chat_deletes_its_pick(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = auto(orch, project, monkeypatch)
    orch.store.delete_agent(lead)
    with sqlite3.connect(orch.store.path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM workflow_picks").fetchone() == (0,)
