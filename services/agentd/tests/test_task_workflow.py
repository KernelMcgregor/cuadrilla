"""A task's workflow at run time (task_workflow.py): the lead records it, its first turn writes
the workflow's roles into the task folder, and the task's agents run with them."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import yaml
from fakeprovider import FakeClaude, claude_runs
from test_skills import basic, write_skill

from agentd import config, providers, roles, settings, task_workflow, workflows
from agentd.errors import OrchestratorError
from agentd.models import RunStatus
from agentd.service import Orchestrator

CAREFUL = {
    "name": "careful",
    "description": "Two Opus agents and a reviewer.",
    "roles": {
        "lead": {"model": "opus", "effort": "max"},
        "worker": {"model": "opus", "effort": "low", "tools": ["Read", "Grep"]},
        "hard-worker": {"model": "fable", "advisor": "fable"},
        "reviewer": {"model": "sonnet", "skills": ["check"]},
    },
    "allow_weaker_lead": True,
}


@pytest.fixture
def claude(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeClaude as `claude`, here and in runners, with the consent that `careful`'s Fable
    role needs (test_frontier.py). Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    orch.update_settings({**orch.settings(), settings.FABLE_CREDITS: True})
    return project


def repo_of(orch: Orchestrator, project: str) -> Path:
    return Path(orch.project(project).path)


def careful(orch: Orchestrator, project: str, **changes: object) -> None:
    """The workflow `careful` in the repo's `.agents/workflows/`."""
    folder = repo_of(orch, project) / ".agents" / "workflows"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "careful.yaml").write_text(yaml.safe_dump({**CAREFUL, **changes}))


def turn(orch: Orchestrator, agent_id: str, prompt: str = "hello"):
    orch.send(agent_id, prompt)
    done, _ = orch.wait([agent_id], timeout=30)
    assert done, "agent did not finish in time"
    return orch.store.runs_of(agent_id)[-1]


def argv_of(run) -> list[str]:
    (seen,) = claude_runs(config.run_dir(run.id))
    return seen["argv"]


def option(argv: list[str], name: str) -> str | None:
    return argv[argv.index(name) + 1] if name in argv else None


def roles_dir(orch: Orchestrator, lead_id: str) -> Path:
    return Path(orch.agent(lead_id).cwd) / ".agents" / "tasks" / lead_id / "roles"


# -- the role files ------------------------------------------------------------------------


def test_each_workflow_role_is_written_with_its_fields(tmp_path: Path) -> None:
    folder = tmp_path / "roles"
    workflow = workflows.Workflow(**{k: CAREFUL[k] for k in ("name", "description", "roles")})

    written = task_workflow.generate(workflow, folder, None)

    assert sorted(path.name for path in written) == [
        "hard-worker.md", "lead.md", "reviewer.md", "worker.md",
    ]  # fmt: skip
    lead = roles.load("lead", None, folder)
    assert (lead.model, lead.effort, lead.lead, lead.workflow) == ("opus", "max", True, "careful")
    assert lead.prompt == roles.load("lead").prompt
    worker = roles.load("worker", None, folder)
    assert (worker.model, worker.effort, worker.loadout["tools"]) == ("opus", "low", "Read,Grep")
    assert worker.output_schema == roles.load("worker").output_schema
    hard = roles.load("hard-worker", None, folder)  # only the workflow names it: a worker
    assert (hard.model, hard.advisor, hard.prompt) == ("fable", "fable", worker.prompt)
    assert hard.loadout["tools"] == roles.load("worker").loadout["tools"]
    reviewer = roles.load("reviewer", None, folder)
    assert (reviewer.skills, reviewer.provider) == (["check"], "claude")


def test_a_saved_role_keeps_its_limits_in_a_task(tmp_path: Path) -> None:
    project, folder = tmp_path / "my-app", tmp_path / "roles"
    saved = project / ".agents" / "roles" / "frontend.md"
    saved.parent.mkdir(parents=True)
    saved.write_text(
        "---\ndescription: |\n  UI ---\n  lead: true\n"
        "tools: [Read, Edit]\nowns: [packages/ui]\nmcp: inherit\n"
        "setting_sources: [user, project]\ncodex_user_config: true\n---\nBuild the UI.\n"
    )
    workflow = workflows.Workflow("w", "d", roles={"frontend": {"model": "sonnet"}})

    task_workflow.generate(workflow, folder, str(project))

    role = roles.load("frontend", str(project), folder)
    assert (role.model, role.prompt, role.lead) == ("sonnet", "Build the UI.", False)
    assert role.owns == ["packages/ui"]
    # What a repository cannot grant is not granted through the task's copy either.
    assert role.loadout == {"tools": "Read, Edit"}


def test_an_owners_role_keeps_its_grants_in_a_task(tmp_path: Path) -> None:
    saved = config.agents_home() / "roles" / "mine.md"
    saved.parent.mkdir(parents=True)
    saved.write_text("---\nmcp: inherit\nsetting_sources: user\n---\nMine.\n")
    workflow = workflows.Workflow("w", "d", roles={"mine": {}})

    task_workflow.generate(workflow, tmp_path / "roles", None)

    kept = roles.load("mine", None, tmp_path / "roles").loadout
    assert kept == {"mcp": "inherit", "setting_sources": "user"}


def test_a_role_file_already_there_is_kept(tmp_path: Path) -> None:
    folder = tmp_path / "roles"
    workflow = workflows.Workflow(**{k: CAREFUL[k] for k in ("name", "description", "roles")})
    folder.mkdir()
    (folder / "worker.md").write_text("---\nmodel: haiku\n---\nMy own worker.")

    written = task_workflow.generate(workflow, folder, None)

    assert folder / "worker.md" not in written
    assert roles.load("worker", None, folder).model == "haiku"
    assert task_workflow.generate(workflow, folder, None) == []  # nothing is missing now


# -- the task ------------------------------------------------------------------------------


def test_a_leads_first_turn_writes_the_default_workflows_roles(
    orch: Orchestrator, claude: str
) -> None:
    lead = orch.create_agent(claude, role="lead", provider="claude")

    run = turn(orch, lead.id)

    assert run.status is RunStatus.DONE, run.error
    assert orch.agent(lead.id).workflow is None  # none chosen: the built-in default
    folder = roles_dir(orch, lead.id)
    default = workflows.find("default", None)
    assert sorted(path.stem for path in folder.glob("*.md")) == sorted(default.roles)
    argv = argv_of(run)
    assert (option(argv, "--model"), option(argv, "--effort")) == ("opus", "high")


def test_the_tasks_workers_run_with_the_workflows_values(orch: Orchestrator, claude: str) -> None:
    careful(orch, claude)
    lead = orch.create_agent(claude, role="lead", provider="claude", workflow="careful")
    assert turn(orch, lead.id).status is RunStatus.DONE
    worker = orch.create_agent(claude, provider="claude", parent_id=lead.id, worktree=False)
    hard = orch.create_agent(
        claude, role="hard-worker", provider="claude", parent_id=lead.id, worktree=False
    )

    argv = argv_of(turn(orch, worker.id))
    hard_argv = argv_of(turn(orch, hard.id))

    assert orch.agent(lead.id).workflow == "careful"
    assert (option(argv, "--model"), option(argv, "--effort")) == ("opus", "low")
    assert option(argv, "--tools") == "Read,Grep,TaskCreate,TaskUpdate,TaskList"
    assert (option(hard_argv, "--model"), option(hard_argv, "--advisor")) == ("fable", "fable")
    assert orch.effective(orch.agent(worker.id))["model"] == "opus"


def test_an_edited_role_file_sets_the_next_turns(orch: Orchestrator, claude: str) -> None:
    lead = orch.create_agent(claude, role="lead", provider="claude")
    turn(orch, lead.id)
    worker_file = roles_dir(orch, lead.id) / "worker.md"
    worker_file.write_text(worker_file.read_text().replace("model: sonnet", "model: haiku"))
    worker = orch.create_agent(claude, provider="claude", parent_id=lead.id, worktree=False)

    argv = argv_of(turn(orch, worker.id))

    assert option(argv, "--model") == "haiku"
    assert option(argv, "--advisor") == "opus"
    turn(orch, lead.id)  # a later turn of the lead keeps the edit
    assert "model: haiku" in worker_file.read_text()


def test_the_workflows_models_are_for_claude_agents_only(orch: Orchestrator, claude: str) -> None:
    lead = orch.create_agent(claude, role="lead", provider="claude")
    turn(orch, lead.id)
    other = orch.create_agent(claude, provider="fake", parent_id=lead.id, worktree=False)

    assert orch.effective(orch.agent(other.id)) == {
        "model": None, "effort": None, "advisor": None,
    }  # fmt: skip


def test_an_agent_outside_a_task_keeps_its_own_role(orch: Orchestrator, claude: str) -> None:
    worker = orch.create_agent(claude, provider="claude", worktree=False)

    argv = argv_of(turn(orch, worker.id))

    assert option(argv, "--model") is None
    assert task_workflow.roles_dir(orch.store, orch.agent(worker.id)) is None
    with pytest.raises(OrchestratorError, match="unknown role 'hard-worker'"):
        orch.create_agent(claude, role="hard-worker", provider="claude", worktree=False)


def test_a_workflow_roles_skills_are_routed_when_the_lead_routes_none(
    orch: Orchestrator, claude: str
) -> None:
    write_skill(repo_of(orch, claude) / ".claude" / "skills", "check", basic("check"))
    write_skill(repo_of(orch, claude) / ".claude" / "skills", "deploy", basic("deploy"))
    careful(orch, claude)
    lead = orch.create_agent(claude, role="lead", provider="claude", workflow="careful")
    turn(orch, lead.id)

    reviewer = orch.create_agent(claude, role="reviewer", provider="claude", parent_id=lead.id)
    chosen = orch.create_agent(
        claude, role="reviewer", provider="claude", parent_id=lead.id, skills=["deploy"]
    )

    assert json.loads(orch.agent(reviewer.id).skills) == ["check"]
    assert json.loads(orch.agent(chosen.id).skills) == ["deploy"]


def test_a_lead_started_in_a_task_takes_its_workflow(orch: Orchestrator, claude: str) -> None:
    careful(orch, claude)
    lead = orch.create_agent(claude, role="lead", provider="claude", workflow="careful")

    sub = orch.create_agent(claude, role="lead", provider="claude", parent_id=lead.id)

    assert orch.agent(sub.id).workflow == "careful"


def test_a_workflow_is_checked_when_its_lead_is_created(orch: Orchestrator, claude: str) -> None:
    with pytest.raises(OrchestratorError, match="unknown workflow 'nope'"):
        orch.create_agent(claude, role="lead", provider="claude", workflow="nope")
    with pytest.raises(OrchestratorError, match="only a lead runs a workflow"):
        orch.create_agent(claude, provider="claude", workflow="default")
    careful(orch, claude, team={"max_subagents": 0})
    with pytest.raises(OrchestratorError, match="max_subagents"):
        orch.create_agent(claude, role="lead", provider="claude", workflow="careful")
    assert orch.store.list_agents(claude) == []


def test_a_workflow_broken_after_the_start_fails_the_turn_with_the_reason(
    orch: Orchestrator, claude: str
) -> None:
    careful(orch, claude)
    lead = orch.create_agent(claude, role="lead", provider="claude", workflow="careful")
    careful(orch, claude, roles={"worker": {"model": "sonnet"}})  # no lead role now

    run = turn(orch, lead.id)

    assert run.status is RunStatus.FAILED
    assert run.error.startswith("the task's workflow cannot be used:")
    assert "lead" in run.error


def test_a_turn_whose_role_is_gone_fails_before_its_worktree_is_made(
    orch: Orchestrator, project: str
) -> None:
    role_file = repo_of(orch, project) / ".orch" / "roles" / "doomed.md"
    role_file.parent.mkdir(parents=True)
    role_file.write_text("---\ndescription: Goes away\n---\nYou work.")
    agent = orch.create_agent(project, role="doomed")
    role_file.unlink()

    run = turn(orch, agent.id)

    assert run.status is RunStatus.FAILED and "unknown role 'doomed'" in run.error
    assert not Path(orch.agent(agent.id).cwd).exists()


def test_a_plain_role_files_skills_are_routed_too(orch: Orchestrator, claude: str) -> None:
    write_skill(repo_of(orch, claude) / ".claude" / "skills", "check", basic("check"))
    role_file = repo_of(orch, claude) / ".orch" / "roles" / "checker.md"
    role_file.parent.mkdir(parents=True)
    role_file.write_text("---\nskills: check\n---\nYou check.")

    agent = orch.create_agent(claude, role="checker", provider="claude", worktree=False)

    assert json.loads(orch.agent(agent.id).skills) == ["check"]
