"""Plan review: a planning agent's turns run in plan mode, its ExitPlanMode hands the plan to a
hook (plan_guard.py), and its reviewer approves, approves with edits or sends it back
(plans.py), played with the fake CLI."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
from fakecli.claude import PLAN_FILE, PLAN_TEXT
from fakeprovider import FakeClaude, claude_runs
from starlette.testclient import TestClient

from agentd import config, decisions, plan_guard, plans, providers
from agentd.errors import OrchestratorError
from agentd.models import RunStatus
from agentd.plan_guard import SECTIONS, missing_sections, submit
from agentd.runner import PLAN_NEEDS_HOOKS, PLAN_UNSUPPORTED
from agentd.service import Orchestrator
from agentd.web.app import app


def call(plan: object, tool: str = "ExitPlanMode") -> dict:
    return {"hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": {"plan": plan}}


# -- the guard -----------------------------------------------------------------------------


def test_a_complete_plan_is_written_twice_and_recorded(tmp_path: Path) -> None:
    folder, record = tmp_path / "plans", tmp_path / "record"

    message = submit(call(PLAN_TEXT), str(folder), "lead-1a2b", str(record))

    path = folder / "lead-1a2b-plan-1.md"
    assert message == plan_guard.SUBMITTED.format(path=path)
    assert path.read_text() == PLAN_TEXT
    assert (folder / "lead-1a2b-plan-1.submitted.md").read_text() == PLAN_TEXT
    assert record.read_text() == str(path)
    submit(call(PLAN_TEXT), str(folder), "lead-1a2b", str(record))
    assert record.read_text() == str(folder / "lead-1a2b-plan-2.md")
    submit(call(PLAN_TEXT), str(folder), "api-3c4d", str(record))  # a worker in the same folder
    assert record.read_text() == str(folder / "api-3c4d-plan-1.md")


def test_a_plan_without_every_section_is_sent_back_and_not_recorded(tmp_path: Path) -> None:
    plan = PLAN_TEXT.replace("## Tests", "## Testing").replace("## Team", "### Team")

    message = submit(call(plan), str(tmp_path / "plans"), "lead-1a2b", str(tmp_path / "record"))

    assert message.endswith("## Team, ## Tests")
    assert not (tmp_path / "plans").exists() and not (tmp_path / "record").exists()
    assert missing_sections(PLAN_TEXT) == []
    assert missing_sections("") == list(SECTIONS)
    assert missing_sections(PLAN_TEXT.replace("## Tests", "## tests ##")) == []


@pytest.mark.parametrize(
    "given",
    [None, [], {"hook_event_name": "PostToolUse"}, call(PLAN_TEXT, "Write"), call(""), call(3)],
)
def test_anything_but_an_exit_plan_mode_call_with_a_plan_is_refused(
    tmp_path: Path, given: object
) -> None:
    message = submit(given, str(tmp_path / "plans"), "a-1", str(tmp_path / "record"))

    assert message.startswith("Refused (plan review)")
    assert not (tmp_path / "record").exists()


def test_the_guard_always_refuses_the_call(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr("sys.stdin.read", lambda: json.dumps(call(PLAN_TEXT)))
    assert plan_guard.main([str(tmp_path), "a-1", str(tmp_path / "record")]) == 2
    assert "Submitted for review" in capsys.readouterr().err
    assert plan_guard.main([str(tmp_path)]) == 2  # fails closed
    assert "the plan guard failed" in capsys.readouterr().err


# -- the answers ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ("1", (plans.APPROVE, "")),
        ("approve with MY edits", (plans.APPROVE_EDITED, "")),
        ("3\n> a line\nno", (plans.KEEP_PLANNING, "> a line\nno")),
    ],
)
def test_an_answer_names_its_choice_by_number_or_name(given: str, expected: tuple) -> None:
    assert plans.parse(given) == expected


@pytest.mark.parametrize("given", ["", "4", "maybe", None])
def test_an_answer_without_a_choice_is_refused(given: object) -> None:
    with pytest.raises(ValueError, match="one of: Approve"):
        plans.parse(given)


def test_each_comment_quotes_a_line_of_the_plan() -> None:
    text = "> Fix the login redirect (#12).\nAlso the logout.\n\n>None.\nName one."

    assert plans.comments(PLAN_TEXT, text) == [
        ("Fix the login redirect (#12).", "Also the logout."),
        ("None.", "Name one."),
    ]
    with pytest.raises(ValueError, match="no line 'Fix it'"):
        plans.comments(PLAN_TEXT, "> Fix it\nhow?")
    with pytest.raises(ValueError, match="start each comment"):
        plans.comments(PLAN_TEXT, "unquoted\n> None.\nx")
    with pytest.raises(ValueError, match="is empty"):
        plans.comments(PLAN_TEXT, "> None.\n")
    with pytest.raises(ValueError, match="needs comments"):
        plans.comments(PLAN_TEXT, "")


# -- the turns -----------------------------------------------------------------------------


@pytest.fixture
def claude(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeClaude as `claude`, here and in runners. Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    return project


def wait(orch: Orchestrator, agent_id: str):
    done, _ = orch.wait([agent_id], timeout=30)
    assert done, "agent did not finish in time"
    return orch.store.runs_of(agent_id)[-1]


def turn(orch: Orchestrator, agent_id: str, prompt: str):
    orch.send(agent_id, prompt)
    return wait(orch, agent_id)


def argv_of(run) -> list[str]:
    (seen,) = claude_runs(config.run_dir(run.id))
    return seen["argv"]


def option(argv: list[str], name: str) -> str:
    return argv[argv.index(name) + 1]


def planned(orch: Orchestrator, project: str) -> tuple[str, Path]:
    """A lead that has submitted its plan: its id and the plan file."""
    lead = orch.create_agent(project, role="lead", provider="claude", plan=True)
    run = turn(orch, lead.id, "PLAN")
    assert run.status is RunStatus.DONE, run.error
    path = Path(orch.agent(lead.id).cwd) / ".agents/tasks" / lead.id / "plans"
    return lead.id, path / f"{lead.id}-plan-1.md"


def test_a_planning_turn_runs_in_plan_mode_with_the_guard(orch: Orchestrator, claude: str) -> None:
    lead = orch.create_agent(claude, role="lead", provider="claude", plan=True)

    run = turn(orch, lead.id, "hello")

    assert run.status is RunStatus.DONE, run.error
    argv = argv_of(run)
    assert option(argv, "--permission-mode") == "plan"
    assert option(argv, "--permission-prompt-tool") == "stdio"  # offers ExitPlanMode
    settings = json.loads(option(argv, "--settings"))
    assert settings["plansDirectory"] == f"./.agents/tasks/{lead.id}/plans"
    guards = [g for g in settings["hooks"]["PreToolUse"] if g["matcher"] == "ExitPlanMode"]
    (command,) = [hook["command"] for hook in guards[0]["hooks"]]
    assert "plan_guard.py" in command and f" {lead.id} " in command
    assert orch.agent(lead.id).plan_state == plans.PLANNING


def test_an_incomplete_plan_keeps_the_agent_planning(orch: Orchestrator, claude: str) -> None:
    lead = orch.create_agent(claude, role="lead", provider="claude", plan=True)

    run = turn(orch, lead.id, "PLAN_PARTIAL")

    assert run.status is RunStatus.DONE and "## Tests" in run.result
    assert orch.agent(lead.id).plan_state == plans.PLANNING
    assert not decisions.listing(orch.store)


def test_a_submitted_plan_waits_for_the_owner(orch: Orchestrator, claude: str) -> None:
    lead_id, path = planned(orch, claude)

    assert path.read_text() == PLAN_TEXT
    assert orch.agent(lead_id).plan_state == plans.REVIEW
    (decision,) = decisions.listing(orch.store)
    assert decision.kind == plans.KIND and decision.plan_path == str(path)
    assert decision.options == list(plans.CHOICES)
    assert orch.store.runs_of(lead_id)[-1].result.startswith(f"Plan submitted for review: {path}")


def test_approve_starts_a_fresh_session_that_executes_the_plan(
    orch: Orchestrator, claude: str
) -> None:
    lead_id, path = planned(orch, claude)
    (decision,) = decisions.listing(orch.store)

    orch.answer_decision(decision.id, "1")
    run = wait(orch, lead_id)

    assert run.status is RunStatus.DONE, run.error
    argv = argv_of(run)
    assert "--resume" not in argv and "--session-id" in argv  # a new session
    assert option(argv, "--permission-mode") == "auto"
    deny = json.loads(option(argv, "--settings"))["permissions"]["deny"]
    assert "ExitPlanMode" in deny  # it plans no more
    assert str(path) in run.prompt and "Link the plan" in run.prompt
    assert orch.agent(lead_id).plan_state is None
    assert decisions.get(orch.store, decision.id).answer == plans.APPROVE


def test_approve_with_edits_needs_edits_and_sends_them(orch: Orchestrator, claude: str) -> None:
    lead_id, path = planned(orch, claude)
    (decision,) = decisions.listing(orch.store)

    with pytest.raises(OrchestratorError, match="unchanged"):
        orch.answer_decision(decision.id, "2")
    assert decisions.get(orch.store, decision.id).state == decisions.OPEN
    path.write_text(PLAN_TEXT.replace("Sessions stay", "Cookies stay"))
    orch.answer_decision(decision.id, "Approve with my edits")
    run = wait(orch, lead_id)

    assert "with the owner's edits" in run.prompt
    assert "-Sessions stay as they are." in run.prompt
    assert "+Cookies stay as they are." in run.prompt
    assert orch.agent(lead_id).plan_state is None


def test_keep_planning_sends_the_comments_in_the_same_session(
    orch: Orchestrator, claude: str
) -> None:
    lead_id, path = planned(orch, claude)
    (decision,) = decisions.listing(orch.store)

    with pytest.raises(OrchestratorError, match="no line"):
        orch.answer_decision(decision.id, "3\n> Ship it\nNo.")
    orch.answer_decision(decision.id, "Keep planning\n> None.\nName the API change.")
    run = wait(orch, lead_id)

    argv = argv_of(run)
    assert "--resume" in argv and option(argv, "--permission-mode") == "plan"
    assert "> None.\nName the API change." in run.prompt and str(path) in run.prompt
    assert orch.agent(lead_id).plan_state == plans.PLANNING
    resubmitted = turn(orch, lead_id, "PLAN")
    assert str(path.with_name(f"{lead_id}-plan-2.md")) in resubmitted.result


def test_a_newer_plan_replaces_the_open_review(orch: Orchestrator, claude: str) -> None:
    lead_id, _ = planned(orch, claude)
    (first,) = decisions.listing(orch.store)

    run = turn(orch, lead_id, "PLAN")  # still in plan mode while it waits

    assert option(argv_of(run), "--permission-mode") == "plan"
    (second,) = decisions.listing(orch.store)
    assert second.id != first.id
    assert decisions.get(orch.store, first.id).note == plans.SUPERSEDED


def test_a_workers_plan_goes_to_its_lead(orch: Orchestrator, claude: str) -> None:
    lead = orch.create_agent(claude, role="lead", provider="claude")
    worker = orch.create_agent(
        claude, provider="claude", share_with=lead.id, parent_id=lead.id, plan=True
    )

    run = turn(orch, worker.id, "PLAN")

    path = Path(lead.cwd) / ".agents/tasks" / lead.id / "plans" / f"{worker.id}-plan-1.md"
    assert path.read_text() == PLAN_TEXT
    assert "review_plan(" in run.result and worker.id in run.result
    assert not decisions.listing(orch.store)  # not the owner's decision
    other = orch.create_agent(claude, role="lead", provider="claude")
    with pytest.raises(OrchestratorError, match="you do not review"):
        orch.review_plan(other.id, worker.id, "Approve")

    orch.review_plan(lead.id, worker.id, "Approve")
    approved = wait(orch, worker.id)

    assert "approved by your lead" in approved.prompt and str(path) in approved.prompt
    assert orch.agent(worker.id).plan_state is None
    with pytest.raises(OrchestratorError, match="no plan waiting"):
        orch.review_plan(lead.id, worker.id, "Approve")


def test_a_worker_with_owned_paths_writes_its_plan_file_through_the_guards(
    orch: Orchestrator, claude: str
) -> None:
    lead = orch.create_agent(claude, role="lead", provider="claude")
    worker = orch.create_agent(
        claude,
        provider="claude",
        share_with=lead.id,
        parent_id=lead.id,
        plan=True,
        owned_paths=["src/api/"],
    )

    run = turn(orch, worker.id, "PLAN")

    folder = Path(lead.cwd) / ".agents/tasks" / lead.id / "plans"
    assert run.status is RunStatus.DONE, run.error
    assert (folder / PLAN_FILE).read_text() == PLAN_TEXT  # the CLI's own plan file
    assert (folder / f"{worker.id}-plan-1.md").read_text() == PLAN_TEXT
    settings = json.loads(option(argv_of(run), "--settings"))
    (owned,) = [g for g in settings["hooks"]["PreToolUse"] if "ownership_guard" in str(g)]
    assert f"--plans {folder} {lead.cwd} src/api/" in owned["hooks"][0]["command"]


def test_a_failed_turn_after_its_plan_was_submitted_still_tells_the_lead(
    orch: Orchestrator, claude: str
) -> None:
    lead = orch.create_agent(claude, role="lead", provider="claude")
    worker = orch.create_agent(
        claude, provider="claude", share_with=lead.id, parent_id=lead.id, plan=True
    )

    run = turn(orch, worker.id, "PLAN FAIL")

    assert run.status is RunStatus.FAILED
    assert "review_plan(" in run.error and f"{worker.id}-plan-1.md" in run.error
    assert orch.agent(worker.id).plan_state == plans.REVIEW


def test_without_hooks_a_planning_turn_never_starts(
    orch: Orchestrator, claude: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FAKE_HOOKS", "off")
    monkeypatch.setenv("ORCH_CANARY_SECONDS", "1")
    lead = orch.create_agent(claude, role="lead", provider="claude", plan=True)

    run = turn(orch, lead.id, "PLAN")

    assert run.status is RunStatus.FAILED and run.error == PLAN_NEEDS_HOOKS
    assert all("prompt" not in seen for seen in claude_runs(config.run_dir(run.id)))


def test_plan_review_needs_a_provider_that_can_hold_the_plan(
    orch: Orchestrator, claude: str
) -> None:
    with pytest.raises(OrchestratorError, match="fake cannot hold a plan"):
        orch.create_agent(claude, provider="fake", plan=True)
    lead = orch.create_agent(claude, role="lead", provider="claude", plan=True)
    with pytest.raises(OrchestratorError, match="fake cannot hold a plan"):
        orch.set_provider(lead.id, "fake")
    with sqlite3.connect(config.db_path()) as conn:  # however it got there
        conn.execute("UPDATE agents SET provider = 'fake' WHERE id = ?", (lead.id,))
    conn.close()

    run = turn(orch, lead.id, "hello")

    assert run.status is RunStatus.FAILED
    assert run.error == PLAN_UNSUPPORTED.format(provider="fake")


# -- the plan as the IDE reviews it --------------------------------------------------------


def test_a_plan_decision_shows_its_versions_and_heading(orch: Orchestrator, claude: str) -> None:
    lead_id, path = planned(orch, claude)
    (first,) = decisions.listing(orch.store)
    path.write_text(PLAN_TEXT.replace("None open.", "One open."))
    turn(orch, lead_id, "PLAN")  # a newer plan replaces the open review
    (second,) = decisions.listing(orch.store)

    shown = orch.decision_plan(second.id)

    assert shown["decision_id"] == second.id and shown["agent_id"] == lead_id
    assert shown["n"] == 2 and shown["path"] == str(path.with_name(f"{lead_id}-plan-2.md"))
    assert shown["heading"] == "Plan: fix the login" and shown["text"] == PLAN_TEXT
    assert shown["submitted"] == PLAN_TEXT and shown["editable"] is True
    assert [(v["n"], v["path"]) for v in shown["versions"]] == [(1, str(path)), (2, shown["path"])]
    assert "One open." in shown["versions"][0]["text"]
    assert shown["versions"][0]["heading"] == "Plan: fix the login"
    earlier = orch.decision_plan(first.id)  # withdrawn: read only, still the plan it was about
    assert earlier["n"] == 1 and earlier["editable"] is False and len(earlier["versions"]) == 2


def test_a_plans_heading_is_its_first_title() -> None:
    assert plans.heading("# Plan: x ##\n## Goal\n") == "Plan: x"
    assert plans.heading("intro\n\n#  Later\n") == "Later"
    assert plans.heading("## Goal and issue\nnone\n") is None


def test_the_owners_edits_are_saved_to_the_plan_under_review(
    orch: Orchestrator, claude: str
) -> None:
    lead_id, path = planned(orch, claude)
    (decision,) = decisions.listing(orch.store)
    edited = PLAN_TEXT.replace("Sessions stay", "Cookies stay")

    shown = orch.save_decision_plan(decision.id, edited)
    orch.answer_decision(decision.id, plans.APPROVE_EDITED)
    run = wait(orch, lead_id)

    assert shown["text"] == edited and shown["submitted"] == PLAN_TEXT
    assert path.read_text() == edited
    assert "+Cookies stay as they are." in run.prompt
    with pytest.raises(OrchestratorError, match="no longer open"):
        orch.save_decision_plan(decision.id, PLAN_TEXT)
    assert path.read_text() == edited


def test_only_a_plan_decision_has_a_plan(orch: Orchestrator, claude: str) -> None:
    lead_id, path = planned(orch, claude)
    (decision,) = decisions.listing(orch.store)
    question = orch.request_decision(lead_id, "Which port?")

    for wrong in (question.id, 9999):
        with pytest.raises(OrchestratorError, match="no plan"):
            orch.decision_plan(wrong)
        with pytest.raises(OrchestratorError, match="no plan"):
            orch.save_decision_plan(wrong, PLAN_TEXT)
    for text in (None, 3, " \n", "x" * (plans.PLAN_CHARS + 1)):
        with pytest.raises(OrchestratorError, match="plan"):
            orch.save_decision_plan(decision.id, text)
    assert path.read_text() == PLAN_TEXT
    path.unlink()
    with pytest.raises(OrchestratorError, match="cannot be read"):
        orch.decision_plan(decision.id)


def test_the_plan_routes(orch: Orchestrator, claude: str) -> None:
    client = TestClient(app, base_url="http://localhost")
    _, path = planned(orch, claude)
    (decision,) = decisions.listing(orch.store)
    route = f"/api/decisions/{decision.id}/plan"
    origin = {"origin": "http://localhost"}

    assert client.get(route).json()["heading"] == "Plan: fix the login"
    saved = client.post(route, json={"text": PLAN_TEXT + "\nMore.\n"}, headers=origin)
    refused = client.post(route, json={}, headers=origin)

    assert saved.status_code == 200 and saved.json()["text"].endswith("More.\n")
    assert path.read_text().endswith("More.\n")
    assert refused.status_code == 400 and "plan" in refused.json()["error"]
