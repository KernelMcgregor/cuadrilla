"""Workflow files as the IDE's editor reads and writes them: workflows.py's check, parse, dump
and save, the facade (core/workflow_editor.py) and the /api/workflows routes."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
import yaml
from starlette.testclient import TestClient

from agentd import config, step_runs, workflows
from agentd.core import launcher
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

VALID: dict[str, Any] = {
    "name": "mine",
    "description": "A test workflow.",
    "roles": {"lead": {"model": "opus"}, "worker": {"model": "sonnet"}},
}
ORIGIN = {"origin": "http://localhost"}  # the page's own POSTs carry it (app.LocalOnly)


def with_(**fields: Any) -> dict[str, Any]:
    return {**json.loads(json.dumps(VALID)), **fields}


def repo_folder(orch: Orchestrator, project: str) -> Path:
    return Path(orch.project(project).path) / ".agents" / "workflows"


@pytest.fixture
def client() -> TestClient:
    return TestClient(app, base_url="http://localhost")


# workflows.py


def test_check_names_the_field_of_the_error() -> None:
    assert workflows.check(VALID, "mine") is None
    bad = with_(roles={"lead": {"model": "gpt"}})
    assert workflows.check(bad, "mine") == (
        "roles.lead.model",
        "unknown model 'gpt' (use haiku, sonnet, opus, opusplan, fable or a full id such as"
        " claude-sonnet-5)",
    )
    field, message = workflows.check(with_(team={"max_subagents": 99}), "mine") or ("", "")
    assert field == "team.max_subagents"
    assert "99" in message
    assert workflows.check(with_(name="other"), "mine") == (
        "name",
        "name 'other' must match the file name 'mine'",
    )
    assert workflows.check(with_(extra=1), "mine") == (
        "",
        "unknown field 'extra' (use: name, description, roles, steps, end, team, messaging, gates,"
        " review, finish, allow_weaker_lead)",
    )


def test_parse_and_dump_round_trip() -> None:
    text = workflows.dump(VALID)
    assert text.startswith("name: mine\n")  # the schema's order, not sorted
    assert workflows.parse(text) == VALID
    with pytest.raises(workflows.WorkflowError, match="line 1"):
        workflows.parse("a: b: c\n")
    with pytest.raises(workflows.WorkflowError, match="mapping"):
        workflows.parse("- a list\n")


def test_save_writes_a_new_file_and_refuses_to_replace_one_unasked(tmp_path: Path) -> None:
    folder = tmp_path / "workflows"
    path = workflows.save(folder, VALID, None)
    assert path == folder / "mine.yaml"
    assert yaml.safe_load(path.read_text()) == VALID
    with pytest.raises(workflows.WorkflowError, match="already"):
        workflows.save(folder, VALID, None)
    text = "# kept\n" + workflows.dump(with_(description="Changed."))
    assert workflows.save(folder, workflows.parse(text), text, replace=True) == path
    assert path.read_text().startswith("# kept\n")


def test_save_writes_a_plain_file_and_leaves_no_temporary_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = tmp_path / "workflows"
    path = workflows.save(folder, VALID, None)
    assert path.stat().st_mode & 0o777 == 0o644

    def fail(*args: Any) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(workflows.os, "replace", fail)
    with pytest.raises(OSError):
        workflows.save(folder, VALID, None, replace=True)
    assert sorted(each.name for each in folder.iterdir()) == ["mine.yaml"]


def test_save_keeps_a_yml_file_and_refuses_an_invalid_workflow(tmp_path: Path) -> None:
    folder = tmp_path / "workflows"
    folder.mkdir()
    (folder / "mine.yml").write_text(workflows.dump(VALID))
    assert workflows.save(folder, VALID, None, replace=True) == folder / "mine.yml"
    assert not (folder / "mine.yaml").exists()
    with pytest.raises(workflows.WorkflowError, match="roles.lead.model"):
        workflows.save(folder, with_(roles={"lead": {"model": "gpt"}}), None, replace=True)


# The facade


def test_the_listing_has_text_data_origin_and_targets(orch: Orchestrator, project: str) -> None:
    folder = repo_folder(orch, project)
    folder.mkdir(parents=True)
    (folder / "mine.yaml").write_text("# a comment\n" + workflows.dump(VALID))
    (folder / "broken.yaml").write_text("name: [\n")

    listing = orch.workflow_list(project)

    rows = {row["name"]: row for row in listing["workflows"]}
    assert rows["mine"]["origin"] == "repo"
    assert rows["mine"]["text"].startswith("# a comment\n")
    assert rows["mine"]["data"] == VALID
    assert rows["mine"]["file"] == str(folder / "mine.yaml")
    assert rows["default"]["origin"] == "built-in"
    assert [problem["file"] for problem in listing["problems"]] == [str(folder / "broken.yaml")]
    assert listing["targets"] == ["repo", "user"]
    assert orch.workflow_list(None)["targets"] == ["user"]


def test_the_listing_counts_a_projects_chats_and_shows_those_running(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)  # turns stay queued
    config = Path(orch.project(project).path) / ".agents" / "config.yaml"
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text("workflow: solo\n")
    first = orch.start_chat(project, "Fix the login", workflow="solo")["chat"]["id"]
    page = orch.start_chat(project, "Add a page", workflow="solo")["chat"]["id"]
    field = orch.start_chat(project, "Rename a field", workflow="default")["chat"]["id"]
    built = workflows.from_data(
        {
            "name": "build-it",
            "description": "One step.",
            "steps": [{"id": "build", "agent": {"instructions": "Build it."}}],
            "end": {"action": "none"},
        }
    )
    step_runs.start(orch.store, first, built, "Fix the login", "fake", None, None)

    listing = orch.workflow_list(project)

    assert listing["uses"] == {"solo": 2, "default": 1}
    running = {each["chat"]: each for each in listing["running"]}
    assert running[first] == {  # its latest run
        "chat": first,
        "title": "Fix the login",
        "workflow": "build-it",
        "step": "build",
        "place": "1 of 1",
        "waiting": False,
    }
    assert (running[page]["workflow"], running[page]["place"]) == ("solo", "1 of 1")
    assert (running[field]["step"], running[field]["place"]) == ("plan", "1 of 3")
    assert len(running) == 3
    assert listing["default"] == "solo"
    assert orch.workflow_list(None) | {"workflows": [], "problems": []} == {
        "workflows": [],
        "problems": [],
        "targets": ["user"],
        "uses": {},
        "running": [],
        "default": None,
    }
    config.write_text("workflow: [\n")
    assert orch.workflow_list(project)["default"] is None  # a broken config shows no default


def test_check_converts_either_form(orch: Orchestrator) -> None:
    from_data = orch.workflow_check(data=VALID)
    assert from_data == {
        "text": workflows.dump(VALID),
        "data": VALID,
        "error": None,
        "refused": None,
    }
    text = "# mine\n" + workflows.dump(VALID)
    checked = orch.workflow_check(text=text)
    assert checked == {"text": text, "data": VALID, "error": None, "refused": None}
    bad = orch.workflow_check(data=with_(gates={"plan": "yes"}))
    assert bad["error"]["field"] == "gates.plan"
    broken = orch.workflow_check(text="name: [\n")
    assert broken["data"] is None
    assert broken["error"]["field"] == ""
    assert "not valid YAML" in broken["error"]["message"]
    with pytest.raises(OrchestratorError):
        orch.workflow_check()


def test_check_says_why_a_chat_would_not_start_and_still_lets_it_save(
    orch: Orchestrator,
) -> None:
    build = {"id": "build", "agent": {"instructions": "Build it."}}
    branch = {"id": "route", "branch": {"cases": [{"when": "checks_pass", "go_to": "end"}]}}
    data = with_(steps=[build, branch], end={"action": "none"}, team={"worktrees": "shared"})
    checked = orch.workflow_check(data=data)
    assert checked["error"] is None
    assert "checks_pass in a branch (step 'route')" in checked["refused"]
    assert orch.workflow_save(None, "user", data=data)["name"] == "mine"
    invalid = orch.workflow_check(data={**data, "gates": {"plan": "yes"}})
    assert invalid["refused"] is None  # its mistake comes first


def test_save_to_the_repo_or_the_user_folder(orch: Orchestrator, project: str) -> None:
    saved = orch.workflow_save(project, "repo", data=VALID)
    assert saved["origin"] == "repo"
    assert Path(saved["file"]) == repo_folder(orch, project) / "mine.yaml"

    copy = with_(name="default", description="My default.")
    saved = orch.workflow_save(None, "user", data=copy)
    assert Path(saved["file"]) == config.agents_home() / "workflows" / "default.yaml"
    # The user's default now shadows the built-in one.
    assert orch.workflow("default").description == "My default."


def test_save_refuses_the_built_ins_and_a_repo_without_a_project(orch: Orchestrator) -> None:
    with pytest.raises(OrchestratorError, match="repo or user"):
        orch.workflow_save(None, "built-in", data=VALID)
    with pytest.raises(OrchestratorError, match="project"):
        orch.workflow_save(None, "repo", data=VALID)
    with pytest.raises(OrchestratorError, match="roles"):
        orch.workflow_save(None, "user", data=with_(roles={}))


# The routes


def test_the_routes(client: TestClient, orch: Orchestrator, project: str) -> None:
    listing = client.get(f"/api/workflows?project={project}").json()
    assert "default" in {row["name"] for row in listing["workflows"]}
    schema = client.get("/api/workflows/schema").json()
    assert schema["title"] == "Workflow"

    checked = client.post("/api/workflows/check", json={"data": VALID}, headers=ORIGIN).json()
    assert checked["error"] is None

    reply = client.post(
        "/api/workflows/save",
        json={"project": project, "to": "repo", "text": checked["text"]},
        headers=ORIGIN,
    )
    assert reply.status_code == 200
    assert reply.json()["workflow"]["name"] == "mine"
    again = client.post(
        "/api/workflows/save",
        json={"project": project, "to": "repo", "data": VALID},
        headers=ORIGIN,
    )
    assert again.status_code == 400
    assert "already" in again.json()["error"]
    replaced = client.post(
        "/api/workflows/save",
        json={"project": project, "to": "repo", "data": VALID, "replace": True},
        headers=ORIGIN,
    )
    assert replaced.status_code == 200


def test_the_reads_refuse_another_site(client: TestClient) -> None:
    for path in ("/api/workflows", "/api/workflows/schema"):
        assert client.get(path, headers={"origin": "http://evil.test"}).status_code == 403
