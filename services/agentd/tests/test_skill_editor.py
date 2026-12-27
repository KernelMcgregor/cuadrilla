"""Editing a project's skill and copying one into it (core/skill_editor.py), as the IDE's skill
editor does."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from agentd.errors import OrchestratorError
from agentd.service import Orchestrator
from agentd.web.app import app

KEEPS = """\
---
# Ours.
name: deploy
description: >
  Ships
  it.
model: opus  # the big one
---

# Deploy

1. Do it.
"""


@pytest.fixture
def homes(monkeypatch: pytest.MonkeyPatch) -> Path:
    """Every harness's user folder at its default place under the temporary HOME."""
    for name in ("CLAUDE_CONFIG_DIR", "ORCH_AGENTS_HOME", "CODEX_HOME"):
        monkeypatch.delenv(name, raising=False)
    return Path.home()


@pytest.fixture
def root(orch: Orchestrator, project: str, homes: Path) -> Path:
    return Path(orch.project(project).path)


def write(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode())
    return path


def deploy(root: Path, text: str = KEEPS) -> Path:
    return write(root / ".claude" / "skills" / "deploy" / "SKILL.md", text)


def save(orch: Orchestrator, project: str, path: Path, **change: Any) -> dict[str, str]:
    said = orch.skill_text(project, str(path))
    fields = {key: said[key] for key in ("name", "description", "text", "version")} | change
    return orch.skill_save(project, str(path), **fields)


def test_what_did_not_change_is_not_written(orch: Orchestrator, project: str, root: Path) -> None:
    path = deploy(root)
    assert save(orch, project, path) == {"path": str(path)}
    assert path.read_text() == KEEPS


def test_the_text_alone(orch: Orchestrator, project: str, root: Path) -> None:
    path = deploy(root)
    save(orch, project, path, text="# Deploy\n\nNo.")
    assert path.read_text() == KEEPS.replace("1. Do it.", "No.")


def test_the_description_alone(orch: Orchestrator, project: str, root: Path) -> None:
    path = deploy(root)
    save(orch, project, path, description="Ships: all\nof it.")
    changed = KEEPS.replace("description: >\n  Ships\n  it.", "description: 'Ships: all of it.'")
    assert path.read_text() == changed


def test_a_description_with_an_empty_line_in_it(
    orch: Orchestrator, project: str, root: Path
) -> None:
    path = deploy(root, "---\nname: deploy\ndescription: |\n  a\n\n  b\nmodel: opus\n---\nDo.\n")
    save(orch, project, path, description="c")
    assert path.read_text() == "---\nname: deploy\nmodel: opus\ndescription: c\n---\nDo.\n"


def test_windows_line_ends_stay(orch: Orchestrator, project: str, root: Path) -> None:
    path = deploy(root, "---\r\nname: deploy\r\ndescription: a\r\n---\r\nDo.\r\n")
    save(orch, project, path, text="Do.\nThen stop.")
    want = b"---\r\nname: deploy\r\ndescription: a\r\n---\r\nDo.\r\nThen stop.\r\n"
    assert path.read_bytes() == want


def test_a_new_name_renames_the_folder(orch: Orchestrator, project: str, root: Path) -> None:
    path = deploy(root)
    write(path.parent / "run.sh", "x")
    moved = root / ".claude" / "skills" / "ship" / "SKILL.md"
    assert save(orch, project, path, name="ship") == {"path": str(moved)}
    assert "name: ship\n" in moved.read_text()
    assert (moved.parent / "run.sh").exists()
    assert not path.parent.exists()


@pytest.mark.parametrize(
    ("change", "said"),
    [
        ({"name": "Ship It"}, "name: "),
        ({"name": "../up"}, "name: "),
        ({"name": "taken"}, "name: .*already"),
        ({"description": " "}, "description: "),
        ({"text": 3}, "text"),
        ({"version": "0"}, "changed since"),
    ],
)
def test_refused(
    orch: Orchestrator, project: str, root: Path, change: dict[str, Any], said: str
) -> None:
    path = deploy(root)
    write(root / ".claude" / "skills" / "taken" / "notes.md", "x")
    with pytest.raises(OrchestratorError, match=said):
        save(orch, project, path, **change)
    assert path.read_text() == KEEPS


def test_a_skill_two_folders_lead_to(orch: Orchestrator, project: str, root: Path) -> None:
    path = write(root / ".agents" / "skills" / "deploy" / "SKILL.md", KEEPS)
    link = root / ".claude" / "skills" / "deploy"
    link.parent.mkdir(parents=True)
    link.symlink_to(path.parent)
    listed = link / "SKILL.md"
    save(orch, project, listed, text="Changed.")
    assert link.is_symlink()
    assert path.read_text().endswith("---\n\nChanged.\n")
    with pytest.raises(OrchestratorError, match="name: "):
        save(orch, project, listed, name="ship")


def test_a_text_with_a_token_is_not_edited(orch: Orchestrator, project: str, root: Path) -> None:
    """The app shows it without the token, and would save it so."""
    secret = KEEPS + "\nghp_" + "a" * 36 + "\n"
    path = deploy(root, secret)
    assert orch.skill_text(project, str(path))["locked"] is True
    with pytest.raises(OrchestratorError, match="token"):
        save(orch, project, path, text="x")
    assert path.read_text() == secret


def test_only_the_projects_own_are_editable(
    orch: Orchestrator, project: str, root: Path, homes: Path
) -> None:
    mine = write(homes / ".claude" / "skills" / "mine" / "SKILL.md", KEEPS)
    linked = root / ".claude" / "skills" / "linked"
    linked.parent.mkdir(parents=True)
    write(homes / "elsewhere" / "SKILL.md", KEEPS)
    linked.symlink_to(homes / "elsewhere")
    own = deploy(root)
    rows = {row["path"]: row["editable"] for row in orch.inventory(project)["skills"]}
    assert rows == {str(own): True, str(linked / "SKILL.md"): False, str(mine): False}
    for path in (mine, linked / "SKILL.md"):
        with pytest.raises(OrchestratorError, match="only read"):
            save(orch, project, path, text="x")
    with pytest.raises(OrchestratorError, match="no skill"):
        orch.skill_save(project, str(root / "x.md"), "x", "x", "x", "0")


def test_a_new_skill(orch: Orchestrator, project: str, root: Path) -> None:
    path = root / ".claude" / "skills" / "ship" / "SKILL.md"
    assert orch.skill_save(project, None, "ship", "Ships: it", "# Ship") == {"path": str(path)}
    assert path.read_text() == "---\nname: ship\ndescription: 'Ships: it'\n---\n\n# Ship\n"
    with pytest.raises(OrchestratorError, match="name: .*already"):
        orch.skill_save(project, None, "ship", "Again", "x")


def test_nothing_is_made_outside_the_project(
    orch: Orchestrator, project: str, root: Path, homes: Path
) -> None:
    mine = write(homes / ".claude" / "skills" / "mine" / "SKILL.md", KEEPS)
    away = homes / "away"
    away.mkdir()
    (root / ".claude").symlink_to(away)
    with pytest.raises(OrchestratorError, match="out of the project"):
        orch.skill_save(project, None, "ship", "Ships", "x")
    with pytest.raises(OrchestratorError, match="out of the project"):
        orch.skill_copy(project, str(mine))
    assert list(away.iterdir()) == []


@pytest.mark.parametrize("folder", [".claude", ".agents", ".codex"])
def test_copy_yours_to_the_project(
    orch: Orchestrator, project: str, root: Path, homes: Path, folder: str
) -> None:
    mine = write(homes / folder / "skills" / "deploy" / "SKILL.md", KEEPS)
    write(mine.parent / "scripts" / "run.sh", "x")
    write(homes / "secret", "s")
    (mine.parent / "out").symlink_to(homes / "secret")
    copy = root / folder / "skills" / "deploy" / "SKILL.md"
    assert orch.skill_copy(project, str(mine)) == {"path": str(copy)}
    assert copy.read_text() == KEEPS
    assert (copy.parent / "scripts" / "run.sh").exists()
    assert not (copy.parent / "out").exists()
    with pytest.raises(OrchestratorError, match="already"):
        orch.skill_copy(project, str(mine))
    with pytest.raises(OrchestratorError, match="this project"):
        orch.skill_copy(project, str(copy))


def test_the_routes(orch: Orchestrator, project: str, root: Path, homes: Path) -> None:
    client = TestClient(app, base_url="http://localhost", headers={"origin": "http://localhost"})
    fields = {"name": "ship", "description": "Ships", "text": "Do."}
    made = client.post("/api/inventory/skill/save", json={"project": project, **fields}).json()
    assert made == {"path": str(root / ".claude" / "skills" / "ship" / "SKILL.md")}
    wrong = client.post("/api/inventory/skill/save", json={"project": project})
    assert wrong.status_code == 400
    mine = write(homes / ".claude" / "skills" / "deploy" / "SKILL.md", KEEPS)
    asked = {"project": project, "path": str(mine)}
    copied = client.post("/api/inventory/skill/copy", json=asked).json()
    assert copied == {"path": str(root / ".claude" / "skills" / "deploy" / "SKILL.md")}
