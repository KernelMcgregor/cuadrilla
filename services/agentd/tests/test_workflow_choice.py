"""Choosing a task's workflow: `--workflow` (and its MCP and web forms) when a lead starts,
the repo's default in `.agents/config.yaml`, and the built-in `default` without either."""

from __future__ import annotations

from pathlib import Path

import click
import pytest
import yaml
from starlette.testclient import TestClient
from typer.testing import CliRunner

from agentd import cli, mcp_server, workflows
from agentd.errors import OrchestratorError
from agentd.service import Orchestrator
from agentd.web.app import app

ORIGIN = {"origin": "http://localhost"}
QUICK = {
    "name": "quick",
    "description": "A lead and one worker.",
    "roles": {"lead": {"model": "sonnet"}, "worker": {"model": "sonnet"}},
}


def repo_of(orch: Orchestrator, project: str) -> Path:
    return Path(orch.project(project).path)


def add_workflow(orch: Orchestrator, project: str, data: dict = QUICK) -> None:
    folder = repo_of(orch, project) / ".agents" / "workflows"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{data['name']}.yaml").write_text(yaml.safe_dump(data))


def repo_config(orch: Orchestrator, project: str, text: str) -> Path:
    path = repo_of(orch, project) / ".agents" / "config.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


# -- the repo's default ------------------------------------------------------------------


def test_without_a_config_file_there_is_no_repo_default(tmp_path: Path) -> None:
    assert workflows.repo_default(tmp_path) is None
    assert workflows.repo_default(None) is None


def test_the_repo_default_is_read_from_its_config_file(tmp_path: Path) -> None:
    (tmp_path / ".agents").mkdir()
    (tmp_path / ".agents" / "config.yaml").write_text("workflow: quick\nother: kept\n")

    assert workflows.repo_default(tmp_path) == "quick"


def test_a_config_file_without_a_workflow_sets_no_default(tmp_path: Path) -> None:
    (tmp_path / ".agents").mkdir()
    (tmp_path / ".agents" / "config.yaml").write_text("# nothing yet\n")

    assert workflows.repo_default(tmp_path) is None


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("workflow: [a, b]\n", "workflow: must be a workflow's name"),
        ("- workflow\n", "must be a mapping"),
        ("workflow: 'quick\n", "not valid YAML"),
    ],
)
def test_a_broken_config_file_names_the_file(tmp_path: Path, text: str, message: str) -> None:
    path = tmp_path / ".agents" / "config.yaml"
    path.parent.mkdir()
    path.write_text(text)

    with pytest.raises(workflows.WorkflowError, match=message) as raised:
        workflows.repo_default(tmp_path)
    assert str(raised.value).startswith(f"{path}: ")


# -- which workflow a lead records -------------------------------------------------------


def test_a_lead_without_a_choice_records_the_repo_default(orch: Orchestrator, project: str) -> None:
    add_workflow(orch, project)
    repo_config(orch, project, "workflow: quick\n")

    lead = orch.create_agent(project, role="lead", worktree=False)

    assert orch.agent(lead.id).workflow == "quick"


def test_a_chosen_workflow_wins_over_the_repo_default(orch: Orchestrator, project: str) -> None:
    add_workflow(orch, project)
    repo_config(orch, project, "workflow: quick\n")

    lead = orch.create_agent(project, role="lead", worktree=False, workflow="default")

    assert orch.agent(lead.id).workflow == "default"


def test_without_a_choice_or_a_repo_default_a_lead_runs_the_built_in_default(
    orch: Orchestrator, project: str
) -> None:
    lead = orch.create_agent(project, role="lead", worktree=False)

    assert orch.agent(lead.id).workflow is None  # the built-in `default`, at run time


def test_a_lead_in_a_task_keeps_the_tasks_workflow_over_the_repo_default(
    orch: Orchestrator, project: str
) -> None:
    add_workflow(orch, project)
    lead = orch.create_agent(project, role="lead", worktree=False, workflow="quick")
    repo_config(orch, project, "workflow: default\n")

    sub = orch.create_agent(project, role="lead", worktree=False, parent_id=lead.id)

    assert orch.agent(sub.id).workflow == "quick"


def test_the_recorded_workflow_stays_when_the_repo_default_changes(
    orch: Orchestrator, project: str
) -> None:
    add_workflow(orch, project)
    repo_config(orch, project, "workflow: quick\n")
    lead = orch.create_agent(project, role="lead", worktree=False)

    repo_config(orch, project, "workflow: default\n")

    assert orch.agent(lead.id).workflow == "quick"


def test_the_project_lead_takes_the_repo_default(orch: Orchestrator, project: str) -> None:
    add_workflow(orch, project)
    repo_config(orch, project, "workflow: quick\n")

    assert orch.lead(project).workflow == "quick"


def test_workers_record_no_workflow_whatever_the_repo_default(
    orch: Orchestrator, project: str
) -> None:
    add_workflow(orch, project)
    repo_config(orch, project, "workflow: quick\n")

    worker = orch.create_agent(project, worktree=False)

    assert orch.agent(worker.id).workflow is None


# -- failing early -----------------------------------------------------------------------


def test_an_unknown_repo_default_fails_before_the_lead_exists(
    orch: Orchestrator, project: str
) -> None:
    path = repo_config(orch, project, "workflow: nope\n")

    with pytest.raises(OrchestratorError, match="unknown workflow 'nope'") as raised:
        orch.create_agent(project, role="lead", worktree=False)

    assert f"the repo's default workflow, in {path}" in str(raised.value)
    assert orch.store.list_agents(project) == []


def test_a_broken_config_file_fails_before_the_lead_exists(
    orch: Orchestrator, project: str
) -> None:
    repo_config(orch, project, "workflow: [quick]\n")

    with pytest.raises(OrchestratorError, match="must be a workflow's name"):
        orch.create_agent(project, role="lead", worktree=False)

    assert orch.store.list_agents(project) == []


def test_a_broken_config_file_does_not_stop_workers(orch: Orchestrator, project: str) -> None:
    repo_config(orch, project, "workflow: [quick]\n")

    worker = orch.create_agent(project, worktree=False)

    assert orch.agent(worker.id).workflow is None


def test_a_chosen_workflow_does_not_read_the_config_file(orch: Orchestrator, project: str) -> None:
    repo_config(orch, project, "workflow: [quick]\n")

    lead = orch.create_agent(project, role="lead", worktree=False, workflow="default")

    assert orch.agent(lead.id).workflow == "default"


# -- the interfaces ----------------------------------------------------------------------


def run(*args: str) -> list[str]:
    result = CliRunner().invoke(cli.app, list(args))
    assert result.exit_code == 0, result.output
    return click.unstyle(result.output).splitlines()


def test_spawn_takes_a_workflow_on_the_command_line(orch: Orchestrator, project: str) -> None:
    add_workflow(orch, project)

    lines = run("spawn", "x", "-p", project, "-r", "lead", "--no-worktree", "--workflow", "quick")

    assert orch.agent(lines[0].split()[0]).workflow == "quick"


@pytest.mark.parametrize(
    ("args", "message"),
    [
        (["-r", "lead", "--workflow", "nope"], "unknown workflow 'nope'"),
        (["--workflow", "default"], "only a lead runs a workflow"),
    ],
)
def test_spawn_refuses_a_workflow_it_cannot_run(
    orch: Orchestrator, project: str, args: list[str], message: str
) -> None:
    result = CliRunner().invoke(cli.app, ["spawn", "x", "-p", project, "--no-worktree", *args])

    assert result.exit_code == 1 and message in result.output
    assert orch.store.list_agents(project) == []


def test_spawn_agent_takes_a_workflow(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_workflow(orch, project)
    monkeypatch.delenv("ORCH_AGENT_ID", raising=False)

    reply = mcp_server.spawn_agent("x", project, role="lead", worktree=False, workflow="quick")

    assert orch.agent(reply["id"]).workflow == "quick"


def test_the_api_spawns_a_lead_with_a_workflow(orch: Orchestrator, project: str) -> None:
    add_workflow(orch, project)
    client = TestClient(app, base_url="http://localhost")

    body = {"project": project, "task": "x", "role": "lead", "worktree": False}
    spawned = client.post("/api/agents", json={**body, "workflow": "quick"}, headers=ORIGIN)
    refused = client.post("/api/agents", json={**body, "workflow": "nope"}, headers=ORIGIN)

    assert orch.agent(spawned.json()["agent_id"]).workflow == "quick"
    assert refused.status_code == 400 and "unknown workflow 'nope'" in refused.json()["error"]
