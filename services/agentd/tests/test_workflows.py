"""Workflow files: the format, its JSON Schema, the lookup order and the validation."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import jsonschema
import pytest
import yaml
from typer.testing import CliRunner

from agentd import cli, memory, workflows
from agentd.service import Orchestrator

VALID: dict[str, Any] = {
    "name": "mine",
    "description": "A test workflow.",
    "roles": {
        "lead": {"model": "opus", "effort": "high"},
        "worker": {"model": "sonnet", "advisor": "opus", "skills": ["tdd"]},
        "reviewer": {"model": "sonnet"},
    },
    "team": {"max_subagents": 4, "hard_slice_worker": True, "worktrees": "shared"},
    "messaging": {"scope": "siblings", "cap_chars": 2000, "blocking_budget": 5, "digest": True},
    "gates": {"questions": "wait", "plan": True, "pr": True},
    "review": {"reviewer": "reviewer", "target": "diff"},
    "finish": {"commits": "lead", "pr": True, "curator": False},
}


def write(folder: Path, data: Any, name: str = "mine", suffix: str = ".yaml") -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{name}{suffix}"
    path.write_text(data if isinstance(data, str) else yaml.safe_dump(data))
    return path


def changed(**changes: Any) -> dict[str, Any]:
    data = json.loads(json.dumps(VALID))
    for dotted, value in changes.items():
        *parents, key = dotted.split("__")
        target = data
        for parent in parents:
            target = target[parent]
        if value is ...:
            del target[key]
        else:
            target[key] = value
    return data


def error_of(tmp_path: Path, data: Any) -> str:
    with pytest.raises(workflows.WorkflowError) as info:
        workflows.load(write(tmp_path / "wf", data))
    return str(info.value)


def user_dir() -> Path:
    return Path(os.environ["ORCH_AGENTS_HOME"]) / "workflows"


# -- the format ---------------------------------------------------------------


def test_a_valid_file_loads_into_a_workflow(tmp_path: Path) -> None:
    workflow = workflows.load(write(tmp_path, VALID))

    assert workflow.name == "mine"
    assert workflow.roles["worker"]["advisor"] == "opus"
    assert workflow.team["max_subagents"] == 4
    assert workflow.source == str(tmp_path / "mine.yaml")


def test_the_builtin_default_validates_against_the_schema() -> None:
    workflow = workflows.find("default")
    schema = json.loads(workflows.schema_path().read_text())

    jsonschema.Draft202012Validator.check_schema(schema)
    jsonschema.validate(workflow.data, schema)
    assert workflow.origin == "built-in"
    assert workflow.roles["lead"]["model"] == "opus"
    assert (workflow.roles["worker"]["model"], workflow.roles["worker"]["advisor"]) == (
        "sonnet",
        "opus",
    )


def test_optional_sections_may_be_left_out(tmp_path: Path) -> None:
    data = {"name": "mine", "description": "Lead only.", "roles": {"lead": {"model": "opus"}}}

    assert workflows.load(write(tmp_path, data)).team == {}


# -- lookup -------------------------------------------------------------------


def test_the_repo_shadows_the_user_folder_which_shadows_the_builtin(tmp_path: Path) -> None:
    project = tmp_path / "my-app"
    write(user_dir(), changed(name="default", description="mine, user"), "default")
    assert workflows.find("default", project).origin == "user"

    write(project / ".agents" / "workflows", changed(name="default", description="repo"), "default")
    found = workflows.find("default", project)

    assert (found.origin, found.description) == ("repo", "repo")
    assert workflows.find("default").origin == "user"  # no project: the repo is not looked at


def test_one_variable_moves_the_user_workflows_and_the_user_memory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ORCH_AGENTS_HOME", str(tmp_path / "elsewhere"))
    write(
        tmp_path / "elsewhere" / "workflows",
        changed(name="default", description="moved"),
        "default",
    )

    found = workflows.find("default")

    assert (found.origin, found.description) == ("user", "moved")
    assert memory.root(memory.Scope.USER, None) == tmp_path / "elsewhere" / "memory"


def test_a_yml_file_is_found_too(tmp_path: Path) -> None:
    write(tmp_path / ".agents" / "workflows", VALID, suffix=".yml")

    assert workflows.find("mine", tmp_path).name == "mine"


def test_an_unknown_name_lists_the_workflows_there_are(tmp_path: Path) -> None:
    with pytest.raises(workflows.WorkflowError, match=r"unknown workflow 'nope'.*default"):
        workflows.find("nope", tmp_path)


@pytest.mark.parametrize("name", ["../escape", "a/b", "", "Upper"])
def test_a_name_that_is_no_file_name_is_refused(tmp_path: Path, name: str) -> None:
    with pytest.raises(workflows.WorkflowError, match="workflow name"):
        workflows.find(name, tmp_path)


def test_available_lists_each_name_once_and_reports_broken_files(tmp_path: Path) -> None:
    folder = tmp_path / ".agents" / "workflows"
    write(folder, VALID)
    write(folder, "name: [unclosed", "broken")
    write(user_dir(), changed(name="default", description="user"), "default")

    found, problems = workflows.available(tmp_path)

    names = [workflow.name for workflow in found]
    assert names == sorted(set(names)) and {"mine", "default"} <= set(names)
    assert next(w for w in found if w.name == "default").origin == "user"
    assert [Path(p.file).name for p in problems] == ["broken.yaml"]
    assert "YAML" in problems[0].reason


# -- validation ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        (changed(roles__worker__model="gpt-9"), "roles.worker.model: unknown model 'gpt-9'"),
        (changed(roles__worker__advisor="opux"), "roles.worker.advisor: unknown model 'opux'"),
        (changed(roles__lead__model="haiku"), "the lead runs on haiku, weaker than"),
        (changed(messaging=False), "the message bus can be tuned but not turned off"),
        (changed(messaging="off"), "the message bus can be tuned but not turned off"),
        (changed(messaging__enabled=False), "the message bus can be tuned but not turned off"),
        (changed(team__max_subagents=0), "team.max_subagents: a team needs at least one"),
        (changed(name="other"), "name 'other' must match the file name 'mine'"),
        (changed(roles__lead=...), "roles: a workflow needs a lead role"),
        (changed(review__reviewer="nobody"), "review.reviewer: 'nobody' is not one of the roles"),
        (changed(roles__lead__effort="huge"), "roles.lead.effort: unknown effort 'huge'"),
        (changed(team__max_agents=3), "team: unknown field 'max_agents'"),
        (changed(colour="blue"), "unknown field 'colour'"),
        (changed(messaging__cap_chars=5000), "messaging.cap_chars: 5000 is greater than"),
        (changed(description=...), "'description' is a required property"),
        ("name: [unclosed", "not valid YAML"),
        ("- a list", "must be a mapping"),
    ],
)
def test_each_mistake_fails_with_a_clear_message(tmp_path: Path, data: Any, expected: str) -> None:
    message = error_of(tmp_path, data)

    assert expected in message
    assert message.startswith(str(tmp_path / "wf" / "mine.yaml"))


def test_a_full_model_id_is_known(tmp_path: Path) -> None:
    data = changed(roles__worker__model="claude-sonnet-5", roles__lead__model="claude-opus-5-5")

    assert workflows.load(write(tmp_path, data)).roles["worker"]["model"] == "claude-sonnet-5"


def test_a_weaker_lead_passes_with_the_override(tmp_path: Path) -> None:
    data = changed(roles__lead__model="sonnet", roles__worker__model="opus", allow_weaker_lead=True)

    assert workflows.load(write(tmp_path, data)).allow_weaker_lead is True


def test_a_lead_equal_to_its_workers_is_not_weaker(tmp_path: Path) -> None:
    data = changed(roles__lead__model="sonnet")

    assert workflows.load(write(tmp_path, data)).roles["lead"]["model"] == "sonnet"


def test_a_role_without_a_model_is_not_compared(tmp_path: Path) -> None:
    data = changed(roles__lead__model=..., roles__worker__model="opus")

    assert "model" not in workflows.load(write(tmp_path, data)).roles["lead"]


# -- the command line ---------------------------------------------------------


def test_workflow_list_shows_each_workflow_and_its_problems(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    folder = repo / ".agents" / "workflows"
    write(folder, VALID)
    write(folder, changed(name="weak", roles__lead__model="haiku"), "weak")

    result = CliRunner().invoke(cli.app, ["workflow", "list", "-p", project])

    assert result.exit_code == 0, result.output
    lines = result.output.splitlines()
    assert any(line.startswith("default") and "built-in" in line for line in lines)
    assert any(
        line.startswith("mine") and "repo" in line and "A test workflow" in line for line in lines
    )
    assert "weak.yaml" in result.output and "weaker than" in result.output


def test_workflow_show_prints_the_resolved_file(orch: Orchestrator) -> None:
    result = CliRunner().invoke(cli.app, ["workflow", "show", "default"])

    assert result.exit_code == 0, result.output
    assert "default (built-in" in result.output
    assert "lead" in result.output and "opus" in result.output


def test_workflow_show_fails_with_the_validation_message(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    write(repo / ".agents" / "workflows", changed(team__max_subagents=0))

    result = CliRunner().invoke(cli.app, ["workflow", "show", "mine", "-p", project])

    assert result.exit_code == 1
    assert "a team needs at least one" in result.output
