"""The skill registry as the IDE's Skills panel reads it: the facade (core/skill_list.py) and
`GET /api/skills`, with each skill's usage."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app


def write_skill(directory: Path, name: str, extra: str = "") -> None:
    path = directory / name / "SKILL.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    front = f"name: {name}\ndescription: Does {name}.\n{extra}".strip()
    path.write_text(f"---\n{front}\n---\nDo the thing.\n", encoding="utf-8")


@pytest.fixture(autouse=True)
def user_skills(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Never the real ~/.claude/skills."""
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "claude-config"))
    path = tmp_path / "claude-config" / "skills"
    path.mkdir(parents=True)
    return path


@pytest.fixture
def skills(orch: Orchestrator, project: str, user_skills: Path) -> Path:
    """A repo skill, a user skill, a vendored one and a broken one; returns the repo."""
    repo = Path(orch.project(project).path)
    write_skill(repo / ".claude" / "skills", "check", "paths: src/**")
    write_skill(user_skills, "mine")
    vendor = repo / ".agents" / "skills" / "vendor" / "kit"
    write_skill(vendor, "tdd")
    (vendor / "vendor.toml").write_text('upstream = "https://example.com/kit.git"\n')
    broken = repo / ".agents" / "skills" / "broken" / "SKILL.md"
    broken.parent.mkdir(parents=True)
    broken.write_text("no frontmatter\n")
    return repo


def routed(orch: Orchestrator, project: str, names: list[str] | None) -> str:
    """An agent of the project whose routed skills are `names`."""
    agent = orch.create_agent(project, worktree=False)
    with orch.store.connection() as conn:
        value = None if names is None else json.dumps(names)
        conn.execute("UPDATE agents SET skills = ? WHERE id = ?", (value, agent.id))
    return agent.id


def invoked(orch: Orchestrator, agent_id: str, *names: str) -> None:
    run_id = orch.store.add_run(agent_id, "a prompt").id
    for name in names:
        orch.store.add_event(run_id, agent_id, "skill", name)


@pytest.mark.usefixtures("skills")
def test_the_registry_with_its_problems(orch: Orchestrator, project: str) -> None:
    listing = orch.skill_list(project)

    rows = {row["name"]: row for row in listing["skills"]}
    assert set(rows) == {"check", "mine", "tdd"}
    assert rows["check"]["source"] == {"kind": "repo"}
    assert rows["check"]["trust"] == "yours"
    assert rows["check"]["paths"] == ["src/**"]
    assert rows["mine"]["source"] == {"kind": "user"}
    assert rows["mine"]["file"] == "~/mine/SKILL.md"
    assert rows["tdd"]["trust"] == "unreviewed"
    assert rows["tdd"]["source"]["upstream"] == "https://example.com/kit.git"
    assert [problem["file"] for problem in listing["problems"]] == [
        ".agents/skills/broken/SKILL.md"
    ]
    assert listing["project"] == project


def test_usage_counts_routings_and_invocations(
    orch: Orchestrator, project: str, skills: Path
) -> None:
    first = routed(orch, project, ["check", "tdd"])
    second = routed(orch, project, ["check"])
    routed(orch, project, None)  # sees every skill: routed to it is not counted
    invoked(orch, first, "check", "check", "tdd")
    invoked(orch, second, "check", "gone")  # a skill no longer in the registry

    rows = {row["name"]: row for row in orch.skill_list(project)["skills"]}

    assert rows["check"]["usage"] == {"routed": 2, "invoked": 3}
    assert rows["tdd"]["usage"] == {"routed": 1, "invoked": 1}
    assert rows["mine"]["usage"] == {"routed": 0, "invoked": 0}


def test_usage_is_the_projects_own(orch: Orchestrator, project: str, skills: Path) -> None:
    other = orch.add_project(str(skills), "other", "fake").name
    invoked(orch, routed(orch, other, ["check"]), "check")

    rows = {row["name"]: row for row in orch.skill_list(project)["skills"]}

    assert rows["check"]["usage"] == {"routed": 0, "invoked": 0}


def test_the_scan_writes_nothing(orch: Orchestrator, project: str, skills: Path) -> None:
    orch.skill_list(project)

    assert not (skills / ".agents" / "skills" / "registry.json").exists()


def test_an_unknown_project_is_refused(orch: Orchestrator) -> None:
    with pytest.raises(OrchestratorError):
        orch.skill_list("nope")


@pytest.mark.usefixtures("skills")
def test_the_route(orch: Orchestrator, project: str) -> None:
    client = TestClient(app, base_url="http://localhost")

    reply = client.get(f"/api/skills?project={project}")
    assert reply.status_code == 200
    assert {row["name"] for row in reply.json()["skills"]} == {"check", "mine", "tdd"}

    assert client.get("/api/skills").status_code == 400  # a project is required
    assert client.get("/api/skills?project=nope").status_code == 400
    foreign = client.get(f"/api/skills?project={project}", headers={"origin": "http://evil.test"})
    assert foreign.status_code == 403
