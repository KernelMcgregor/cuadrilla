"""Gates from a task's workflow (task_workflow.Gates): the plan gate starts a lead in plan mode,
and the questions and pull request gates reach the lead's system prompt."""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml
from fakeprovider import FakeClaude, claude_runs

from agentd import config, plans, providers, task_workflow
from agentd.models import RunStatus
from agentd.service import Orchestrator
from agentd.task_workflow import ASSUME, WAIT, Gates


@pytest.fixture
def claude(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeClaude as `claude`, here and in runners. Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    return project


def gated(orch: Orchestrator, project: str, provider: str = "claude", **gates: object) -> str:
    """A lead of the workflow `gated`, with these `gates`; returns its id."""
    folder = Path(orch.project(project).path) / ".agents" / "workflows"
    folder.mkdir(parents=True, exist_ok=True)
    data = {
        "name": "gated",
        "description": "Gates to test.",
        "roles": {"lead": {"model": "opus"}, "worker": {"model": "sonnet"}},
        "gates": gates,
    }
    (folder / "gated.yaml").write_text(yaml.safe_dump(data))
    return orch.create_agent(
        project, role="lead", provider=provider, worktree=False, workflow="gated"
    ).id


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ({}, Gates(WAIT, False, True)),
        ({"questions": "assume", "plan": True, "pr": False}, Gates(ASSUME, True, False)),
        ({"questions": "later", "plan": "yes", "pr": "no"}, Gates(WAIT, False, True)),
    ],
)
def test_each_gate_has_a_safe_default(given: dict, expected: Gates) -> None:
    assert Gates.of(given) == expected


# -- the plan gate -------------------------------------------------------------------------


def test_the_plan_gate_starts_the_lead_in_plan_mode(orch: Orchestrator, claude: str) -> None:
    lead = gated(orch, claude, plan=True)
    worker = orch.create_agent(claude, provider="claude", parent_id=lead, worktree=False)

    assert orch.agent(lead).plan_state == plans.PLANNING
    assert orch.agent(worker.id).plan_state is None  # the gate is the lead's


def test_without_the_plan_gate_the_lead_starts_working(orch: Orchestrator, claude: str) -> None:
    lead = gated(orch, claude, plan=False)

    assert orch.agent(lead).plan_state is None


def test_the_default_workflow_has_the_plan_gate(orch: Orchestrator, claude: str) -> None:
    lead = orch.create_agent(claude, role="lead", provider="claude", worktree=False)

    assert orch.agent(lead.id).plan_state == plans.PLANNING


def test_a_provider_that_cannot_hold_a_plan_starts_without_the_gate(
    orch: Orchestrator, project: str
) -> None:
    lead = orch.create_agent(project, role="lead", provider="fake", worktree=False)

    assert lead.plan_state is None and lead.provider_note is None


# -- the lead's brief ----------------------------------------------------------------------


def test_the_brief_tells_the_lead_to_wait_and_ask_before_a_pr(
    orch: Orchestrator, project: str
) -> None:
    lead = gated(orch, project, provider="fake", questions="wait", pr=True)

    brief = task_workflow.brief(orch.store, orch.agent(lead))

    assert brief.startswith("## Workflow `gated`\n")
    assert "request_decision and wait for the answers" in brief
    assert "Plan: your plan needs no approval" in brief
    assert "before you open one, ask the user with request_decision" in brief


def test_the_brief_tells_the_lead_to_assume_and_open_the_pr(
    orch: Orchestrator, project: str
) -> None:
    lead = gated(orch, project, provider="fake", questions="assume", pr=False)

    brief = task_workflow.brief(orch.store, orch.agent(lead))

    assert "write each assumption you made under `## Questions and answers`" in brief
    assert "open it when the work is checked, without asking" in brief


def test_only_a_task_lead_gets_the_gates(orch: Orchestrator, project: str) -> None:
    lead = gated(orch, project, provider="fake")
    worker = orch.create_agent(project, parent_id=lead)  # in a worktree of its own
    alone = orch.create_agent(project, worktree=False)

    assert task_workflow.brief(orch.store, orch.agent(worker.id)) == ""
    assert task_workflow.brief(orch.store, orch.agent(alone.id)) == ""


def test_a_leads_turn_carries_its_brief(orch: Orchestrator, claude: str) -> None:
    lead = gated(orch, claude, pr=True)

    orch.send(lead, "hello")
    done, _ = orch.wait([lead], timeout=30)
    run = orch.store.runs_of(lead)[-1]

    assert done and run.status is RunStatus.DONE, run.error
    (seen,) = claude_runs(config.run_dir(run.id))
    prompt = seen["argv"][seen["argv"].index("--append-system-prompt") + 1]
    assert "\n\n## Workflow `gated`\n- Questions before planning:" in prompt
