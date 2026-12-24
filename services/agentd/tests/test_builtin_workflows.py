"""The workflows built into cuadrilla (src/agentd/workflows/), the presets: each loads,
validates and is one a chat can run; outside a chat each runs as one team, the eight that came
before steps as they did; and a smoke run with the fake Claude CLI starts its lead and one agent
of each of its roles. test_presets.py runs each through its steps."""

from __future__ import annotations

import json
import re
from pathlib import Path

import jsonschema
import pytest
import yaml
from fakeprovider import FakeClaude, claude_runs

from agentd import config, providers, settings, workflows
from agentd.core import steps
from agentd.models import RunStatus
from agentd.providers.claude import TASK_TOOLS
from agentd.service import Orchestrator

BUILTIN = Path(str(workflows.folders()[-1][1]))
NAMES = [
    "default",
    "solo",
    "frontier",
    "budget",
    "review-pr",
    "research",
    "best-of-n",
    "debug",
    "spec-build-approve",
    "loop-until-green",
    "triage",
]
# What the eight written before steps set for a lead that runs no steps (#416): its questions,
# plan and pull request gates, reviewer and target, pull request, curator and worktrees, which
# their team view keeps.
BEFORE_STEPS = {
    "default": ("wait", True, True, ("reviewer", "diff"), True, True, "shared"),
    "solo": ("wait", False, True, (None, "none"), True, False, "shared"),
    "frontier": ("wait", True, True, ("reviewer", "diff"), True, True, "shared"),
    "budget": ("wait", True, True, ("reviewer", "diff"), True, True, "shared"),
    "review-pr": ("assume", False, False, (None, "none"), False, False, "shared"),
    "research": ("wait", False, False, (None, "none"), False, True, "shared"),
    "best-of-n": ("wait", True, True, ("reviewer", "slices"), True, True, "separate"),
    "debug": ("wait", False, True, ("reviewer", "diff"), True, True, "separate"),
}
READ_ONLY = ["Bash", "Read", "Glob", "Grep"]
WRITING = {"Edit", "Write", "NotebookEdit"}


@pytest.fixture
def claude(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeClaude as `claude`, here and in runners, with the consent `frontier` needs
    (test_frontier.py). Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    orch.update_settings({**orch.settings(), settings.FABLE_CREDITS: True})
    return project


def turn(orch: Orchestrator, agent_id: str):
    orch.send(agent_id, "hello")
    done, _ = orch.wait([agent_id], timeout=30)
    assert done, "agent did not finish in time"
    return orch.store.runs_of(agent_id)[-1]


def option(run, name: str) -> str | None:
    (seen,) = claude_runs(config.run_dir(run.id))
    argv = seen["argv"]
    return argv[argv.index(name) + 1] if name in argv else None


def test_these_are_the_builtin_workflows() -> None:
    assert sorted(path.stem for path in BUILTIN.glob("*.yaml")) == sorted(NAMES)


@pytest.mark.parametrize("name", NAMES)
def test_each_builtin_loads_and_validates(name: str) -> None:
    path = BUILTIN / f"{name}.yaml"
    schema = json.loads(workflows.schema_path().read_text())
    jsonschema.validate(yaml.safe_load(path.read_text()), schema)

    workflow = workflows.find(name)

    assert workflow.origin == "built-in"
    assert workflow.roles["lead"].get("model")
    assert len(workflow.description) >= 100  # a paragraph for the picker, not a label
    assert workflow.stepped
    steps.check(workflow, None)  # a chat can run it
    assert workflows.as_team(workflow) is not None


@pytest.mark.parametrize("name", BEFORE_STEPS)
def test_outside_a_chat_the_eight_run_as_they_did_before_steps(name: str) -> None:
    team = workflows.as_team(workflows.find(name))

    assert team is not None and not team.stepped
    questions, plan, pr_gate, (reviewer, target), pr, curator, worktrees = BEFORE_STEPS[name]
    assert team.gates == {"questions": questions, "plan": plan, "pr": pr_gate}
    assert team.review.get("reviewer") == reviewer
    assert team.review["target"] == target
    assert team.finish == {"commits": "lead", "pr": pr, "curator": curator}
    assert team.team["worktrees"] == worktrees
    assert team.end == {"action": "pull_request" if pr else "report"}


@pytest.mark.parametrize("name", ["review-pr", "research", "triage"])
def test_the_team_of_a_read_only_workflow_cannot_write(name: str) -> None:
    workflow = workflows.find(name)

    for role, values in workflow.roles.items():
        if role not in ("lead", "curator"):  # the curator writes only `.knowledge/` (owns)
            assert values.get("tools") == READ_ONLY, role
            assert not WRITING & set(values["tools"]), role
    for step in workflow.steps:  # each led by the lead, which changes no file itself
        assert step["agent"]["role"] == "lead"
        assert set(step["agent"].get("sub_agents", {}).get("roles", [])) <= set(workflow.roles)
    assert workflow.end["action"] in ("none", "report")


def test_best_of_n_and_debug_work_in_separate_worktrees() -> None:
    for name in ("best-of-n", "debug"):
        workflow = workflows.find(name)
        [apart] = [step for step in workflow.steps if "sub_agents" in step.get("agent", {})]
        assert apart["agent"]["sub_agents"]["worktrees"] == "separate"
        assert workflow.team["worktrees"] == "shared"  # the chat's, which the end delivers


def test_no_preset_names_a_branch_or_a_command() -> None:
    named = re.compile(r"\b(main|master|develop|trunk|npm|pnpm|yarn|pytest|cargo|gh)\b")
    for name in NAMES:
        found = named.search((BUILTIN / f"{name}.yaml").read_text())
        assert found is None, (name, found)


@pytest.mark.parametrize("name", NAMES)
def test_a_smoke_run_starts_the_lead_and_each_role(
    orch: Orchestrator, claude: str, name: str
) -> None:
    workflow = workflows.find(name)
    lead = orch.create_agent(claude, role="lead", provider="claude", workflow=name)

    run = turn(orch, lead.id)

    assert run.status is RunStatus.DONE, run.error
    assert option(run, "--model") == workflow.roles["lead"]["model"]
    folder = Path(orch.agent(lead.id).cwd) / ".agents" / "tasks" / lead.id / "roles"
    assert sorted(path.stem for path in folder.glob("*.md")) == sorted(workflow.roles)
    for role, values in workflow.roles.items():
        if role == "lead":
            continue
        agent = orch.create_agent(
            claude, role=role, provider="claude", parent_id=lead.id, worktree=False
        )
        run = turn(orch, agent.id)
        assert run.status is RunStatus.DONE, (role, run.error)
        assert option(run, "--model") == values.get("model"), role
        if "tools" in values:
            assert option(run, "--tools") == ",".join([*values["tools"], *TASK_TOOLS]), role
