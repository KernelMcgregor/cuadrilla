"""Roles from vendored agent definitions (.agents/agents/vendor/<set>/)."""

from __future__ import annotations

import tomllib
from pathlib import Path

import pytest

from agentd import config, roles
from agentd.service import Orchestrator

AGENT = """\
---
name: {name}
description: Reviews {name} changes.
tools: Read, Grep, Glob, Bash
model: sonnet
color: blue
---

You review code.

---

Review with care.
"""


def vendor(project: Path, name: str, manifest: str | None = None, set_name: str = "set") -> Path:
    root = project / ".agents" / "agents" / "vendor" / set_name
    root.mkdir(parents=True, exist_ok=True)
    (root / f"{name}.md").write_text(AGENT.format(name=name), encoding="utf-8")
    if manifest is not None:
        (root / "vendor.toml").write_text(manifest, encoding="utf-8")
    return root


def test_a_reviewed_vendored_agent_is_a_role(tmp_path: Path) -> None:
    vendor(tmp_path, "py-reviewer", 'reviewed = ["py-reviewer"]\n')
    role = roles.load("py-reviewer", tmp_path)
    assert role.description == "Reviews py-reviewer changes."
    assert role.prompt == "You review code.\n\n---\n\nReview with care."
    assert role.model == "sonnet"
    assert role.loadout == {"tools": "Read, Grep, Glob, Bash"}
    assert role.worktree and not role.lead
    assert role.source.endswith(".agents/agents/vendor/set/py-reviewer.md")


def test_the_manifest_table_is_merged_over_the_frontmatter(tmp_path: Path) -> None:
    vendor(
        tmp_path,
        "py-reviewer",
        'reviewed = ["py-reviewer"]\n'
        "[role.py-reviewer]\n"
        'worktree = false\nprovider = "claude"\nmodel = "opus"\nslash_commands = false\n'
        'skills = ["python-patterns", "python-testing"]\n',
    )
    role = roles.load("py-reviewer", tmp_path)
    assert not role.worktree
    assert role.provider == "claude"
    assert role.model == "opus"
    assert role.loadout == {"tools": "Read, Grep, Glob, Bash", "slash_commands": "false"}
    assert role.skills == ["python-patterns", "python-testing"]


@pytest.mark.parametrize(
    "manifest",
    [None, "reviewed = []\n", 'reviewed = ["other"]\n', "reviewed = [\n"],
    ids=["no manifest", "none reviewed", "another reviewed", "bad toml"],
)
def test_an_unreviewed_vendored_agent_is_no_role(tmp_path: Path, manifest: str | None) -> None:
    vendor(tmp_path, "py-reviewer", manifest)
    with pytest.raises(KeyError):
        roles.load("py-reviewer", tmp_path)
    assert "py-reviewer" not in {role.name for role in roles.available(tmp_path)}


@pytest.mark.parametrize(
    "text", ["no frontmatter\n", "---\nnot: [closed\n---\nBody.\n", "---\n- a list\n---\nBody.\n"]
)
def test_a_reviewed_agent_that_cannot_be_read_is_no_role(tmp_path: Path, text: str) -> None:
    root = vendor(tmp_path, "py-reviewer", 'reviewed = ["py-reviewer", "broken"]\n')
    (root / "broken.md").write_text(text, encoding="utf-8")
    with pytest.raises(KeyError):
        roles.load("broken", tmp_path)
    names = {role.name for role in roles.available(tmp_path)}
    assert "py-reviewer" in names and "broken" not in names


@pytest.mark.parametrize("name", ["../outside", "sub/inner", "..", "."])
def test_a_reviewed_name_must_be_a_plain_file_name(tmp_path: Path, name: str) -> None:
    root = vendor(tmp_path, "inner", f"reviewed = [{name!r}]\n".replace("'", '"'))
    (root / "sub").mkdir()
    (root / "sub" / "inner.md").write_text(AGENT.format(name="inner"), encoding="utf-8")
    (root.parent / "outside.md").write_text(AGENT.format(name="outside"), encoding="utf-8")
    with pytest.raises(KeyError):
        roles.load(name, tmp_path)
    assert name not in {role.name for role in roles.available(tmp_path)}


def test_vendored_agents_need_a_project(tmp_path: Path) -> None:
    vendor(tmp_path, "py-reviewer", 'reviewed = ["py-reviewer"]\n')
    with pytest.raises(KeyError):
        roles.load("py-reviewer")


def test_project_and_user_roles_win_over_a_vendored_one(tmp_path: Path) -> None:
    vendor(tmp_path, "py-reviewer", 'reviewed = ["py-reviewer"]\n')
    user = config.user_roles_dir()
    user.mkdir(parents=True, exist_ok=True)
    (user / "py-reviewer.md").write_text("---\ndescription: user\n---\nUser.", encoding="utf-8")
    assert roles.load("py-reviewer", tmp_path).description == "user"
    own = tmp_path / ".orch" / "roles"
    own.mkdir(parents=True)
    (own / "py-reviewer.md").write_text("---\ndescription: own\n---\nOwn.", encoding="utf-8")
    assert roles.load("py-reviewer", tmp_path).description == "own"


def test_a_vendored_agent_wins_over_a_packaged_role(tmp_path: Path) -> None:
    vendor(tmp_path, "reviewer", 'reviewed = ["reviewer"]\n')
    assert roles.load("reviewer", tmp_path).description == "Reviews reviewer changes."
    assert roles.load("reviewer").description != "Reviews reviewer changes."


def test_available_lists_reviewed_vendored_agents_once(tmp_path: Path) -> None:
    vendor(tmp_path, "py-reviewer", 'reviewed = ["py-reviewer"]\n', "one")
    vendor(tmp_path, "py-reviewer", 'reviewed = ["py-reviewer"]\n', "two")
    vendor(tmp_path, "left-out", "reviewed = []\n")
    names = [role.name for role in roles.available(tmp_path)]
    assert names.count("py-reviewer") == 1
    assert "left-out" not in names
    assert "worker" in names


def test_the_first_set_in_name_order_wins(tmp_path: Path) -> None:
    vendor(
        tmp_path,
        "py-reviewer",
        'reviewed = ["py-reviewer"]\n[role.py-reviewer]\nmodel = "a"\n',
        "a",
    )
    vendor(
        tmp_path,
        "py-reviewer",
        'reviewed = ["py-reviewer"]\n[role.py-reviewer]\nmodel = "b"\n',
        "b",
    )
    assert roles.load("py-reviewer", tmp_path).model == "a"


def test_an_agent_is_created_with_a_vendored_role(orch: Orchestrator, repo: Path) -> None:
    project = orch.add_project(str(repo), "demo", "fake").name
    vendor(repo, "py-reviewer", 'reviewed = ["py-reviewer"]\n[role.py-reviewer]\nskills = "pat"\n')
    skill = repo / ".agents" / "skills" / "pat"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text("---\nname: pat\ndescription: Patterns.\n---\nUse them.\n")
    agent = orch.create_agent(project, role="py-reviewer", provider="fake", worktree=False)
    view = orch.view(agent, detail=True)
    assert view["role"] == "py-reviewer"
    assert view["skills"] == ["pat"]


# The agent definitions vendored in this repository (.agents/agents/vendor/)

ROOT = Path(__file__).resolve().parents[3]
ECC = ROOT / ".agents" / "agents" / "vendor" / "ecc"
SKILLS = ROOT / ".agents" / "skills" / "vendor" / "ecc"


@pytest.mark.parametrize(
    ("name", "skill"),
    [("python-reviewer", "python-patterns"), ("typescript-reviewer", "typescript-patterns")],
)
def test_the_ecc_reviewers_are_read_only_roles(name: str, skill: str) -> None:
    role = roles.load(name, ROOT)
    assert role.source == str(ECC / f"{name}.md")
    assert role.description and role.prompt.startswith("## Prompt Defense Baseline")
    assert role.provider == "claude" and role.model == "sonnet"
    assert not role.worktree and not role.lead
    assert role.loadout == {
        "tools": "Read, Grep, Glob, Bash",
        "mcp": "strict",
        "setting_sources": "project,local",
        "slash_commands": "false",
        "codex_user_config": "false",
    }
    assert role.skills == [skill]
    assert name in {role.name for role in roles.available(ROOT)}


def test_the_ecc_reviewers_are_pinned_reviewed_and_licensed() -> None:
    manifest = tomllib.loads((ECC / "vendor.toml").read_text(encoding="utf-8"))
    skills = tomllib.loads((SKILLS / "vendor.toml").read_text(encoding="utf-8"))
    assert manifest["upstream"] == skills["upstream"]
    assert len(manifest["commit"]) == 40
    assert manifest["license"] == "MIT"
    assert sorted(manifest["reviewed"]) == ["python-reviewer", "typescript-reviewer"]
    assert set(manifest["role"]) == set(manifest["reviewed"])
    assert sorted(path.stem for path in ECC.glob("*.md")) == manifest["reviewed"]
    assert (ECC / "LICENSE").read_text(encoding="utf-8").startswith("MIT License")
    assert ".agents/agents/vendor/ecc/LICENSE" in (ROOT / "NOTICE").read_text(encoding="utf-8")
