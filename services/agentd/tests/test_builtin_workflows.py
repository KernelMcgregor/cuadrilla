"""The workflows built into cuadrilla (src/agentd/workflows/): each loads and validates, and a
smoke run with the fake Claude CLI starts its lead and one agent of each of its roles."""

from __future__ import annotations

import json
from pathlib import Path

import jsonschema
import pytest
import yaml
from fakeprovider import FakeClaude, claude_runs

from agentd import config, providers, settings, workflows
from agentd.models import RunStatus
from agentd.providers.claude import TASK_TOOLS
from agentd.service import Orchestrator

BUILTIN = Path(str(workflows.folders()[-1][1]))
NAMES = ["default", "solo", "frontier", "budget", "review-pr", "research", "best-of-n", "debug"]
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
    # Written before steps: one step, for the lead, that ends as `finish.pr` says.
    assert workflow.steps == [{"id": "lead", "agent": {"role": "lead"}}]
    pr = workflow.finish.get("pr", True)
    assert workflow.end == {"action": "pull_request" if pr else "report"}


@pytest.mark.parametrize("name", ["review-pr", "research"])
def test_the_team_of_a_read_only_workflow_cannot_write(name: str) -> None:
    workflow = workflows.find(name)

    for role, values in workflow.roles.items():
        if role not in ("lead", "curator"):  # the curator writes only `.knowledge/` (owns)
            assert values.get("tools") == READ_ONLY, role
            assert not WRITING & set(values["tools"]), role
    assert workflow.finish["pr"] is False


def test_best_of_n_and_debug_work_in_separate_worktrees() -> None:
    for name in ("best-of-n", "debug"):
        assert workflows.find(name).team["worktrees"] == "separate"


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
