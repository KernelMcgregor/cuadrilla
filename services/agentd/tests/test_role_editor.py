"""Roles as the IDE's Roles page reads and writes them: the facade (core/role_editor.py) and
the /api/roles routes."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from agentd import config, roles
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

FRONTEND = """\
---
# who does the screens
description: UI in packages/ui
program: claude
model: sonnet # cheap enough
color: blue
owns:
- packages/ui/**
- README.md
mcp: strict
---
Use the components in packages/ui.
"""
ORIGIN = {"origin": "http://localhost"}


def fields(**values: Any) -> dict[str, Any]:
    empty = dict.fromkeys(("program", "model", "advisor", "effort"), "")
    lists: dict[str, Any] = {"owns": [], "tools": [], "skills": []}
    return {"description": "Docs.", "instructions": "Write docs.", **empty, **lists, **values}


def of(row: dict[str, Any], **values: Any) -> dict[str, Any]:
    """The row's own fields, as the page sends them back, with `values`."""
    return {key: row[key] for key in fields()} | values


def rows(orch: Orchestrator, project: str | None) -> dict[str, dict[str, Any]]:
    return {row["name"]: row for row in orch.role_list(project)["roles"]}


@pytest.fixture
def repo_roles(orch: Orchestrator, project: str) -> Path:
    folder = Path(orch.project(project).path) / ".agents" / "roles"
    folder.mkdir(parents=True)
    (folder.parent.parent / "packages" / "ui").mkdir(parents=True)
    (folder / "frontend.md").write_text(FRONTEND)
    return folder


def test_the_listing_has_each_roles_fields_origin_and_use(
    orch: Orchestrator, project: str, repo_roles: Path
) -> None:
    (repo_roles / "broken.md").write_text("---\nowns: [\n---\nx\n")
    mine = config.agents_home() / "roles"
    mine.mkdir(parents=True)
    (mine / "notes.md").write_text("---\ndescription: Notes\n---\nTake notes.\n")

    listing = orch.role_list(project)

    found = {row["name"]: row for row in listing["roles"]}
    assert found["frontend"] == {
        "name": "frontend",
        "origin": "repo",
        "file": ".agents/roles/frontend.md",
        "description": "UI in packages/ui",
        "instructions": "Use the components in packages/ui.",
        "program": "claude",
        "model": "sonnet",
        "advisor": "",
        "effort": "",
        "owns": ["packages/ui/**", "README.md"],
        "tools": [],
        "skills": [],
        "used_by": [],
    }
    assert found["notes"]["origin"] == "user"
    assert (found["reviewer"]["origin"], found["reviewer"]["file"]) == ("built-in", None)
    assert found["reviewer"]["tools"] == ["Bash", "Read", "Glob", "Grep"]
    assert "default" in found["reviewer"]["used_by"]
    assert "solo" not in found["reviewer"]["used_by"]
    assert "orchestrator" not in found
    [problem] = listing["problems"]
    assert "broken.md" in problem
    assert listing["targets"] == ["repo", "user"]
    assert orch.role_list(None)["targets"] == ["user"]


def test_a_save_changes_only_its_keys_in_the_file(
    orch: Orchestrator, project: str, repo_roles: Path
) -> None:
    row = rows(orch, project)["frontend"]
    path = repo_roles / "frontend.md"

    orch.role_save(project, "repo", "frontend", of(row), base="frontend")
    assert path.read_text() == FRONTEND  # nothing changed

    saved = orch.role_save(
        project,
        "repo",
        "frontend",
        of(row, effort="medium", owns=["packages/ui/**"], description="Screens: all of them"),
        base="frontend",
    )
    assert path.read_text() == (
        "---\n# who does the screens\ndescription: 'Screens: all of them'\nprogram: claude\n"
        "model: sonnet # cheap enough\ncolor: blue\nowns:\n- packages/ui\nmcp: strict\n"
        "effort: medium\n---\nUse the components in packages/ui.\n"
    )
    assert (saved["effort"], saved["owns"]) == ("medium", ["packages/ui/**"])

    orch.role_save(project, "repo", "frontend", of(saved, model="", owns=[]), base="frontend")
    role = roles.load("frontend", orch.project(project).path)
    assert (role.model, role.owns, role.effort) == (None, None, "medium")
    assert "# who does the screens" in path.read_text()


def test_a_file_a_key_cannot_be_told_from_is_written_anew(
    orch: Orchestrator, project: str, repo_roles: Path
) -> None:
    path = repo_roles / "frontend.md"
    path.write_text("---\ndescription: |-\n  UI\n\n  work\nskills: [a,\nb\n]\n---\nBuild.\n")
    row = rows(orch, project)["frontend"]
    assert (row["description"], row["skills"]) == ("UI work", ["a", "b"])

    saved = orch.role_save(
        project, "repo", "frontend", of(row, description="Screens", skills=["c"]), base="frontend"
    )

    assert (saved["description"], saved["skills"]) == ("Screens", ["c"])


def test_an_older_role_file_keeps_its_lines(orch: Orchestrator, project: str) -> None:
    folder = config.user_roles_dir()
    folder.mkdir(parents=True)
    path = folder / "ops.md"
    path.write_text("---\ndescription: Ops\nmcp: inherit\n---\nRun it.\n")
    row = rows(orch, project)["ops"]

    orch.role_save(
        project, "user", "ops", of(row, description="Ops: all", tools=["Bash", "Read"]), base="ops"
    )

    assert path.read_text() == (
        "---\ndescription: Ops: all\nmcp: inherit\ntools: Bash, Read\n---\nRun it.\n"
    )


def test_a_built_in_role_is_saved_as_a_copy_that_replaces_it(
    orch: Orchestrator, project: str
) -> None:
    row = rows(orch, project)["worker"]
    saved = orch.role_save(project, "repo", "worker", of(row, model="opus"), base="worker")
    assert (saved["origin"], saved["file"]) == ("repo", ".agents/roles/worker.md")
    built, own = (roles.load("worker", path) for path in (None, orch.project(project).path))
    assert (built.model, own.model) == (None, "opus")
    assert (own.output_schema, own.prompt) == (built.output_schema, built.prompt)


def test_a_claude_code_subagent_is_saved_beside_it(orch: Orchestrator, project: str) -> None:
    root = Path(orch.project(project).path)
    agent = root / ".claude" / "agents" / "roles" / "api.md"
    agent.parent.mkdir(parents=True)
    text = "---\nname: api\ndescription: The API\n---\nReview it.\n"
    agent.write_text(text)
    row = rows(orch, project)["api"]

    saved = orch.role_save(project, "repo", "api", of(row, effort="high"), base="api")

    assert saved["file"] == ".agents/roles/api.md"
    assert agent.read_text() == text


def test_a_new_role_and_a_duplicate_never_replace_one(
    orch: Orchestrator, project: str, repo_roles: Path
) -> None:
    saved = orch.role_save(project, "user", "docs", fields())
    assert saved["origin"] == "user"
    assert (config.agents_home() / "roles" / "docs.md").is_file()
    row = rows(orch, project)["frontend"]
    copy = orch.role_save(project, "repo", "frontend-copy", of(row), base="frontend")
    assert copy["owns"] == row["owns"]
    for base in (None, "backend", "docs"):
        with pytest.raises(OrchestratorError, match=r"already in|unknown role"):
            orch.role_save(project, "repo", "frontend", fields(), base=base)
    assert (repo_roles / "frontend.md").read_text() == FRONTEND


@pytest.mark.parametrize(
    ("name", "values", "said"),
    [
        ("My Role", {}, "name: "),
        ("orchestrator", {}, "name: "),
        ("docs", {"description": " "}, "description: "),
        ("docs", {"instructions": ""}, "instructions: "),
        ("docs", {"program": "nope"}, "program: "),
        ("docs", {"model": "two words"}, "model: "),
        ("docs", {"program": "claude", "effort": "extreme"}, "effort: "),
        ("docs", {"owns": ["src/*.ts"]}, "owns: "),
        ("docs", {"owns": ["../other"]}, "owns: "),
        ("docs", {"tools": ["Bash(git *)"]}, "tools: "),
        ("docs", {"skills": "a"}, "skills: "),
        ("docs", {"extra": ""}, "give the role's fields"),
    ],
)
def test_a_mistake_names_its_field_and_writes_nothing(
    orch: Orchestrator, project: str, name: str, values: dict[str, Any], said: str
) -> None:
    with pytest.raises(OrchestratorError, match=f"^{said}"):
        orch.role_save(project, "repo", name, fields(**values))
    assert not (Path(orch.project(project).path) / ".agents" / "roles").exists()


def test_the_routes(orch: Orchestrator, project: str) -> None:
    client = TestClient(app, base_url="http://localhost")
    body = {"project": project, "to": "repo", "name": "docs", "fields": fields()}
    saved = client.post("/api/roles/save", json=body, headers=ORIGIN)
    assert saved.json()["role"]["file"] == ".agents/roles/docs.md"
    listed = client.get("/api/roles", params={"project": project}).json()
    assert "docs" in {row["name"] for row in listed["roles"]}
    again = client.post("/api/roles/save", json=body, headers=ORIGIN)
    assert (again.status_code, "already" in again.json()["error"]) == (400, True)
    foreign = client.get("/api/roles", headers={"origin": "http://elsewhere.example"})
    assert foreign.status_code == 403
