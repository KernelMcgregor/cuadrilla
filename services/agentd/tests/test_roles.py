"""Role files: vendored agent definitions, .agents/roles/ and .claude/agents/."""

from __future__ import annotations

import tomllib
from pathlib import Path

import pytest

from agentd import config, roles
from agentd.service import Orchestrator, OrchestratorError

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


# Role files: .agents/roles/ in the project and in the owner's home, and .claude/agents/


FRONTEND = """\
---
name: frontend
description: "UI work: the settings screens"
program: codex
model: gpt-6-luna
tools: [Read, Edit, Bash]
owns:
  - packages/ui/**
  - docs/ui.md
---

Use the components in packages/ui.
"""

SUBAGENT = """\
---
name: api-reviewer
description: |
  Reviews API changes.
  mcp: inherit
tools: Read, Grep, Bash(git *), Agent(worker, helper), mcp__github__*
disallowedTools: Grep
model: opus
memory: project
permissionMode: plan
color: blue
---

You review API changes.
"""


def write(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def subagent(project: Path, fields: str, name: str = "helper") -> roles.Role:
    text = f"---\nname: {name}\ndescription: Helps.\n{fields}\n---\nHelp.\n"
    write(project / ".claude" / "agents" / f"{name}.md", text)
    return roles.load(name, project)


def test_a_role_file_of_the_project(tmp_path: Path) -> None:
    path = write(tmp_path / ".agents" / "roles" / "frontend.md", FRONTEND)
    role = roles.load("frontend", tmp_path)
    assert role.description == "UI work: the settings screens"
    assert (role.provider, role.model) == ("codex", "gpt-6-luna")
    assert role.loadout == {"tools": "Read, Edit, Bash"}
    assert role.owns == ["packages/ui", "docs/ui.md"]
    assert role.prompt == "Use the components in packages/ui."
    assert role.source == str(path) and role.from_project
    assert "frontend" in {role.name for role in roles.available(tmp_path)}
    with pytest.raises(KeyError):
        roles.load("frontend")


def test_a_claude_code_subagent_is_a_role(tmp_path: Path) -> None:
    path = write(tmp_path / ".claude" / "agents" / "review" / "api.md", SUBAGENT)
    role = roles.load("api-reviewer", tmp_path)  # by its `name`, at any depth
    assert role.source == str(path) and role.from_project
    assert role.description == "Reviews API changes. mcp: inherit"
    assert (role.provider, role.model) == ("claude", "opus")
    assert role.loadout == {"tools": "Read"}
    assert role.prompt == "You review API changes."
    assert role.worktree and not role.lead
    assert "api-reviewer" in {role.name for role in roles.available(tmp_path)}
    with pytest.raises(KeyError):
        roles.load("api", tmp_path)


def test_this_repositorys_own_subagent_is_a_role() -> None:
    role = roles.load("spec-reviewer", ROOT)
    assert role.loadout == {"tools": "Read, Grep, Glob, Bash"} and role.model == "sonnet"


@pytest.mark.parametrize(
    ("fields", "tools"),
    [
        ("color: red", None),
        ("tools: '*'", "default"),
        ("tools: Bash(git *)", "none"),
        ("tools: Read, Write\ndisallowedTools: [Write]", "Read"),
        ("disallowedTools: mcp__github", None),
        ("disallowedTools: '*'", "none"),
        (
            "disallowedTools: Write, Edit, Bash(rm *)",
            "Read, NotebookEdit, Glob, Grep, WebSearch, WebFetch, Skill",
        ),
    ],
)
def test_claude_code_tools_are_never_widened(
    tmp_path: Path, fields: str, tools: str | None
) -> None:
    assert subagent(tmp_path, fields).loadout.get("tools") == tools


def test_an_inherited_model_is_no_role_model(tmp_path: Path) -> None:
    role = subagent(tmp_path, "model: inherit")
    assert role.model is None and role.provider is None


@pytest.mark.parametrize(
    "text",
    [
        "# About these agents\n",
        "---\ndescription: No name.\n---\nBody.\n",
        "---\nname: helper\n---\nNo description.\n",
        "---\nname: helper\ndescription: a: b: c\n---\nNot YAML.\n",
        "---\nname: ../helper\ndescription: Outside.\n---\nBody.\n",
    ],
)
def test_other_files_beside_the_subagents_are_no_roles(tmp_path: Path, text: str) -> None:
    before = {role.name for role in roles.available(tmp_path)}
    write(tmp_path / ".claude" / "agents" / "helper.md", text)
    assert {role.name for role in roles.available(tmp_path)} == before


@pytest.mark.parametrize("name", ["lead", "orchestrator"])
def test_a_subagent_does_not_replace_a_role_that_leads(tmp_path: Path, name: str) -> None:
    assert subagent(tmp_path, "model: haiku", name).lead


def test_a_changed_file_is_read_again(tmp_path: Path) -> None:
    assert subagent(tmp_path, "model: opus").model == "opus"
    assert subagent(tmp_path, "model: sonnet").model == "sonnet"


def test_the_lookup_is_the_project_then_the_owner_then_built_in(tmp_path: Path) -> None:
    project = tmp_path / "my-app"
    vendor(project, "reviewer", 'reviewed = ["reviewer"]\n')
    lines = "---\ndescription: {0}\n---\nBody."
    named = "---\nname: reviewer\ndescription: {0}\n---\nBody."
    places = [
        (config.user_roles_dir() / "reviewer.md", lines),
        (config.agents_home() / "roles" / "reviewer.md", named),
        (project / ".claude" / "agents" / "reviewer.md", named),
        (project / ".orch" / "roles" / "reviewer.md", lines),
        (project / ".agents" / "roles" / "reviewer.md", named),
    ]
    assert roles.load("reviewer", project).description == "Reviews reviewer changes."
    for place, text in places:  # each wins over the ones before it
        write(place, text.format(place.parent))
        role = roles.load("reviewer", project)
        assert role.description == str(place.parent)
        assert role.from_project == place.is_relative_to(project)
    names = [role.name for role in roles.available(project)]
    assert names.count("reviewer") == 1


@pytest.mark.parametrize(
    ("text", "reason"),
    [
        ("Just a prompt.\n", "a role file must start with a --- line"),
        ("---\nname: other\n---\nBody.\n", "its `name` is 'other'"),
        ("---\ntools: [Read\n---\nBody.\n", "not valid YAML"),
        ("---\nowns: src/*.py\n---\nBody.\n", "not patterns like 'src/\\*.py'"),
    ],
)
def test_a_broken_role_file_is_refused_and_not_replaced(
    orch: Orchestrator, repo: Path, text: str, reason: str
) -> None:
    project = orch.add_project(str(repo), "demo", "fake").name
    path = write(repo / ".agents" / "roles" / "reviewer.md", text)
    with pytest.raises(roles.RoleFileError, match=reason):
        roles.load("reviewer", repo)
    with pytest.raises(OrchestratorError, match=reason) as refused:
        orch.create_agent(project, role="reviewer", provider="fake")
    assert str(path) in str(refused.value)
    names = {role.name for role in roles.available(repo)}
    assert "reviewer" not in names and "worker" in names


@pytest.mark.parametrize("folder", [".agents", ".orch"])
def test_an_unreadable_role_file_breaks_no_other_role(tmp_path: Path, folder: str) -> None:
    directory = tmp_path / folder / "roles"
    (directory / "folder.md").mkdir(parents=True)
    (directory / "gone.md").symlink_to(tmp_path / "nowhere.md")
    (directory / "binary.md").write_bytes(b"---\ndescription: \xff\n---\n")
    names = {role.name for role in roles.available(tmp_path)}
    assert "worker" in names and not names & {"folder", "gone", "binary"}
    with pytest.raises(roles.RoleFileError, match=r"binary\.md"):
        roles.load("binary", tmp_path)


def test_an_agent_whose_role_file_breaks_can_still_be_viewed(
    orch: Orchestrator, repo: Path
) -> None:
    project = orch.add_project(str(repo), "demo", "fake").name
    path = write(repo / ".agents" / "roles" / "docs.md", "---\nmodel: m\n---\nBody.\n")
    agent = orch.create_agent(project, role="docs", provider="fake", worktree=False)
    path.write_text("no frontmatter\n", encoding="utf-8")
    assert orch.view(agent, detail=True)["role"] == "docs"


def test_the_output_schema_lies_beside_the_role_file(tmp_path: Path) -> None:
    folder = tmp_path / ".agents" / "roles"
    write(folder / "own.md", "---\noutput_schema: own.schema.json\n---\nBody.\n")
    write(folder / "own.schema.json", '{"type": "object"}')
    assert roles.output_schema(roles.load("own", tmp_path), tmp_path) == {"type": "object"}


def test_dashes_in_a_value_do_not_end_the_frontmatter(tmp_path: Path) -> None:
    path = tmp_path / ".orch" / "roles" / "own.md"
    write(path, "---\ndescription: a --- b\ntools: Read\n---\nBody.\n")
    role = roles.load("own", tmp_path)
    assert (role.description, role.prompt) == ("a --- b", "Body.")
    assert role.loadout == {"tools": "Read"}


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
