from __future__ import annotations

import json
import re
import tomllib
from pathlib import Path

import pytest

from agentd import config, skills


def write_skill(directory: Path, name: str, front: str, body: str = "Do the thing.\n") -> Path:
    path = directory / name / "SKILL.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"---\n{front}\n---\n{body}", encoding="utf-8")
    return path


def basic(name: str, extra: str = "") -> str:
    return f"name: {name}\ndescription: Does {name}. Use when {name} is needed.\n{extra}".strip()


@pytest.fixture
def project(tmp_path: Path) -> Path:
    path = tmp_path / "my-app"
    path.mkdir()
    return path


@pytest.fixture
def user_dir(tmp_path: Path) -> Path:
    path = tmp_path / "claude-user" / "skills"
    path.mkdir(parents=True)
    return path


def by_name(registry: skills.Registry) -> dict[str, skills.Skill]:
    return {skill.name: skill for skill in registry.skills}


# Scanning


def test_repo_and_user_skills_are_found(project: Path, user_dir: Path) -> None:
    write_skill(project / ".claude" / "skills", "check", basic("check"))
    write_skill(project / ".agents" / "skills", "lead-task", basic("lead-task"))
    write_skill(user_dir, "mine", basic("mine"))

    found = by_name(skills.scan(project, user_dir=user_dir))

    assert set(found) == {"check", "lead-task", "mine"}
    assert found["check"].file == ".claude/skills/check/SKILL.md"
    assert found["lead-task"].file == ".agents/skills/lead-task/SKILL.md"
    assert found["check"].source == {"kind": "repo"}
    assert found["mine"].source == {"kind": "user"}
    assert found["mine"].file == "~/mine/SKILL.md"


def test_entries_come_in_source_order_then_by_name(project: Path, user_dir: Path) -> None:
    write_skill(user_dir, "a-user", basic("a-user"))
    write_skill(
        project / ".agents" / "skills" / "vendor" / "set", "a-vendored", basic("a-vendored")
    )
    write_skill(project / ".claude" / "skills", "zeta", basic("zeta"))
    write_skill(project / ".claude" / "skills", "alpha", basic("alpha"))

    names = [skill.name for skill in skills.scan(project, user_dir=user_dir).skills]

    assert names == ["alpha", "zeta", "a-user", "a-vendored"]


def test_the_same_name_in_two_sources_gives_two_entries(project: Path, user_dir: Path) -> None:
    write_skill(project / ".claude" / "skills", "check", basic("check"))
    write_skill(user_dir, "check", basic("check"))

    kinds = [skill.source["kind"] for skill in skills.scan(project, user_dir=user_dir).skills]

    assert kinds == ["repo", "user"]


def test_folders_without_a_skill_file_are_ignored(project: Path, user_dir: Path) -> None:
    (project / ".claude" / "skills" / "empty").mkdir(parents=True)
    (project / ".claude" / "skills" / "notes.md").write_text("not a skill", encoding="utf-8")

    registry = skills.scan(project, user_dir=user_dir)

    assert registry.skills == []
    assert registry.problems == []


def test_missing_sources_give_an_empty_registry(project: Path, tmp_path: Path) -> None:
    registry = skills.scan(project, user_dir=tmp_path / "nowhere")

    assert registry.skills == []


def test_the_registry_is_written_as_json(project: Path, user_dir: Path) -> None:
    write_skill(project / ".claude" / "skills", "check", basic("check", "paths: src/**"))

    path = skills.write(project, skills.scan(project, user_dir=user_dir))

    assert path == project / ".agents" / "skills" / "registry.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    assert data["version"] == 1
    assert data["problems"] == []
    [entry] = data["skills"]
    assert entry == {
        "name": "check",
        "description": "Does check. Use when check is needed.",
        "tags": [],
        "paths": ["src/**"],
        "tokens": entry["tokens"],
        "file": ".claude/skills/check/SKILL.md",
        "source": {"kind": "repo"},
        "trust": "yours",
        "claude_only": ["paths"],
        "claude_overlay": {},
    }


def test_the_written_registry_is_not_scanned_as_a_skill(project: Path, user_dir: Path) -> None:
    write_skill(project / ".agents" / "skills", "lead-task", basic("lead-task"))
    skills.write(project, skills.scan(project, user_dir=user_dir))

    registry = skills.scan(project, user_dir=user_dir)

    assert [skill.name for skill in registry.skills] == ["lead-task"]
    assert registry.problems == []


def test_the_user_folder_follows_claude_config_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "custom"))
    assert config.claude_user_dir() == tmp_path / "custom"

    monkeypatch.delenv("CLAUDE_CONFIG_DIR")
    assert config.claude_user_dir() == Path("~/.claude").expanduser()


def test_the_user_folder_defaults_to_claude_user_skills(
    project: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path / "custom"))
    write_skill(tmp_path / "custom" / "skills", "mine", basic("mine"))

    assert [skill.name for skill in skills.scan(project).skills] == ["mine"]


# Frontmatter and Claude-specific fields


def test_paths_as_a_list_or_a_comma_separated_string(project: Path, user_dir: Path) -> None:
    root = project / ".claude" / "skills"
    write_skill(root, "listed", basic("listed", 'paths:\n  - "src/**/*.py"\n  - tests/**'))
    write_skill(root, "comma", basic("comma", "paths: src/**/*.ts, web/**"))
    write_skill(root, "none", basic("none"))

    found = by_name(skills.scan(project, user_dir=user_dir))

    assert found["listed"].paths == ["src/**/*.py", "tests/**"]
    assert found["comma"].paths == ["src/**/*.ts", "web/**"]
    assert found["none"].paths == []


def test_claude_only_lists_the_non_standard_keys(project: Path, user_dir: Path) -> None:
    root = project / ".claude" / "skills"
    write_skill(root, "claude", basic("claude", "paths: src/**\nmodel: opus\ncontext: fork"))
    portable = "license: MIT\ncompatibility: any\nallowed-tools: Read\nmetadata:\n  tags: git"
    write_skill(root, "portable", basic("portable", portable))

    found = by_name(skills.scan(project, user_dir=user_dir))

    assert found["claude"].claude_only == ["context", "model", "paths"]
    assert found["portable"].claude_only == []


def test_a_folded_multi_line_description(project: Path, user_dir: Path) -> None:
    front = "name: folded\ndescription: >\n  Reviews a change.\n  Use before a PR."
    write_skill(project / ".claude" / "skills", "folded", front)

    [skill] = skills.scan(project, user_dir=user_dir).skills

    assert skill.description == "Reviews a change. Use before a PR."


def test_tags_from_metadata_or_a_top_level_list(project: Path, user_dir: Path) -> None:
    root = project / ".claude" / "skills"
    write_skill(root, "meta", basic("meta", "metadata:\n  tags: git, review"))
    write_skill(root, "listed", basic("listed", "tags: [python, testing]"))

    found = by_name(skills.scan(project, user_dir=user_dir))

    assert found["meta"].tags == ["git", "review"]
    assert found["listed"].tags == ["python", "testing"]
    assert found["listed"].claude_only == ["tags"]


def test_tokens_estimate_the_body_only(project: Path, user_dir: Path) -> None:
    root = project / ".claude" / "skills"
    long_front = basic("short", "metadata:\n  note: " + "x" * 400)
    write_skill(root, "short", long_front, body="a" * 40)
    write_skill(root, "long", basic("long"), body="a" * 4000)

    found = by_name(skills.scan(project, user_dir=user_dir))

    assert found["short"].tokens == 10
    assert found["long"].tokens == 1000


# Trust and vendored sets


def test_repo_and_user_skills_are_yours(project: Path, user_dir: Path) -> None:
    write_skill(project / ".claude" / "skills", "check", basic("check"))
    write_skill(user_dir, "mine", basic("mine"))

    trust = {skill.trust for skill in skills.scan(project, user_dir=user_dir).skills}

    assert trust == {"yours"}


def test_vendored_skills_take_trust_from_the_manifest(project: Path, user_dir: Path) -> None:
    root = project / ".agents" / "skills" / "vendor" / "superpowers"
    write_skill(root / "skills", "brainstorming", basic("brainstorming"))
    write_skill(root / "skills", "debugging", basic("debugging"))
    (root / "vendor.toml").write_text(
        'upstream = "https://example.com/superpowers.git"\n'
        'commit = "0123abcd"\n'
        'reviewed = ["brainstorming"]\n',
        encoding="utf-8",
    )

    found = by_name(skills.scan(project, user_dir=user_dir))

    source = {
        "kind": "vendored",
        "set": "superpowers",
        "upstream": "https://example.com/superpowers.git",
        "commit": "0123abcd",
    }
    assert found["brainstorming"].source == source
    assert found["brainstorming"].trust == "reviewed"
    assert found["debugging"].trust == "unreviewed"
    assert found["debugging"].file == (
        ".agents/skills/vendor/superpowers/skills/debugging/SKILL.md"
    )


def test_a_set_without_a_manifest_is_unreviewed(project: Path, user_dir: Path) -> None:
    root = project / ".agents" / "skills" / "vendor" / "loose"
    write_skill(root, "thing", basic("thing"))

    [skill] = skills.scan(project, user_dir=user_dir).skills

    assert skill.source == {"kind": "vendored", "set": "loose", "upstream": None, "commit": None}
    assert skill.trust == "unreviewed"


def test_vendored_skills_are_not_counted_as_repo_skills(project: Path, user_dir: Path) -> None:
    write_skill(project / ".agents" / "skills" / "vendor" / "set", "thing", basic("thing"))

    [skill] = skills.scan(project, user_dir=user_dir).skills

    assert skill.source["kind"] == "vendored"


def test_a_broken_manifest_is_a_problem(project: Path, user_dir: Path) -> None:
    root = project / ".agents" / "skills" / "vendor" / "set"
    write_skill(root, "thing", basic("thing"))
    (root / "vendor.toml").write_text("commit = [", encoding="utf-8")

    registry = skills.scan(project, user_dir=user_dir)

    assert registry.skills[0].trust == "unreviewed"
    [problem] = registry.problems
    assert problem.file == ".agents/skills/vendor/set/vendor.toml"


def test_a_sets_claude_tables_become_its_skills_overlays(project: Path, user_dir: Path) -> None:
    root = project / ".agents" / "skills" / "vendor" / "set"
    write_skill(root, "tdd", basic("tdd"))
    write_skill(root, "plain", basic("plain"))
    write_skill(project / ".claude" / "skills", "tdd", basic("tdd"))
    (root / "vendor.toml").write_text(
        'reviewed = ["tdd"]\n\n[claude.tdd]\nargument-hint = "<plan>"\nmodel = "opus"\n',
        encoding="utf-8",
    )

    registry = skills.scan(project, user_dir=user_dir)

    overlays = {(s.source["kind"], s.name): s.claude_overlay for s in registry.skills}
    assert overlays == {
        ("repo", "tdd"): {},
        ("vendored", "plain"): {},
        ("vendored", "tdd"): {"argument-hint": "<plan>", "model": "opus"},
    }
    assert registry.problems == []


@pytest.mark.parametrize(
    ("table", "reason"),
    [
        ('[claude.gone]\nmodel = "opus"\n', "[claude.gone] names no skill of the set"),
        ('[claude]\ntdd = "opus"\n', "[claude.tdd] is not a table"),
        ('claude = "opus"\n', "[claude] is not a table"),
        ('[claude.tdd]\nname = "other"\nmodel = "opus"\n', "[claude.tdd] cannot set name"),
    ],
)
def test_a_bad_overlay_is_a_problem(project: Path, user_dir: Path, table: str, reason: str) -> None:
    root = project / ".agents" / "skills" / "vendor" / "set"
    write_skill(root, "tdd", basic("tdd"))
    (root / "vendor.toml").write_text(table, encoding="utf-8")

    registry = skills.scan(project, user_dir=user_dir)

    [problem] = registry.problems
    assert problem.file == ".agents/skills/vendor/set/vendor.toml"
    assert reason in problem.reason
    assert registry.skills[0].claude_overlay == ({"model": "opus"} if "name" in table else {})


def test_frontmatter_merges_the_overlay_over_the_skills_own(project: Path) -> None:
    path = write_skill(project, "tdd", basic("tdd", "license: MIT"), body="Write a test.\n")

    front = skills.frontmatter(path, {"argument-hint": "<plan>", "license": "Apache-2.0"})

    assert front == {
        "name": "tdd",
        "description": "Does tdd. Use when tdd is needed.",
        "license": "Apache-2.0",
        "argument-hint": "<plan>",
    }


# Problems


@pytest.mark.parametrize(
    ("text", "reason"),
    [
        ("No frontmatter at all.\n", "no frontmatter"),
        ("---\nname: [unclosed\n---\nbody", "frontmatter is not valid YAML"),
        ("---\n- a\n- b\n---\nbody", "frontmatter is not a mapping"),
        ("---\nname: bad\n---\nbody", "missing description"),
        ("---\ndescription: Something.\n---\nbody", "missing name"),
        ("---\nname: other\ndescription: Something.\n---\nbody", "name 'other' does not match"),
    ],
)
def test_a_bad_skill_is_a_problem_not_a_crash(
    project: Path, user_dir: Path, text: str, reason: str
) -> None:
    root = project / ".claude" / "skills"
    write_skill(root, "good", basic("good"))
    (root / "bad").mkdir()
    (root / "bad" / "SKILL.md").write_text(text, encoding="utf-8")

    registry = skills.scan(project, user_dir=user_dir)

    assert [skill.name for skill in registry.skills] == ["good"]
    [problem] = registry.problems
    assert problem.file == ".claude/skills/bad/SKILL.md"
    assert reason in problem.reason


# The skill sets vendored in this repository (.agents/skills/vendor/)

ROOT = Path(__file__).resolve().parents[3]
VENDOR = ROOT / ".agents" / "skills" / "vendor"
SETS = {
    "superpowers": {
        "brainstorming",
        "diagnosing-superpowers",
        "dispatching-parallel-agents",
        "executing-plans",
        "finishing-a-development-branch",
        "receiving-code-review",
        "requesting-code-review",
        "subagent-driven-development",
        "systematic-debugging",
        "test-driven-development",
        "using-git-worktrees",
        "using-superpowers",
        "verification-before-completion",
        "writing-plans",
        "writing-skills",
    },
    "anthropic": {"skill-creator"},
    "ecc": {
        "tdd-workflow",
        "security-review",
        "verification-loop",
        "search-first",
        "python-testing",
        "python-patterns",
        "typescript-patterns",
        "e2e-testing",
    },
}


def manifest(name: str) -> dict:
    return tomllib.loads((VENDOR / name / "vendor.toml").read_text(encoding="utf-8"))


@pytest.fixture
def vendored(user_dir: Path) -> skills.Registry:
    registry = skills.scan(ROOT, user_dir=user_dir)
    registry.skills = [s for s in registry.skills if s.source["kind"] == "vendored"]
    return registry


def test_the_vendored_sets_are_the_adopted_ones(vendored: skills.Registry) -> None:
    found: dict[str, set[str]] = {}
    for skill in vendored.skills:
        found.setdefault(skill.source["set"], set()).add(skill.name)

    assert found == SETS
    assert [p for p in vendored.problems if p.file.startswith(".agents/skills/vendor/")] == []


@pytest.mark.parametrize("name", sorted(SETS))
def test_each_set_is_pinned_to_a_full_commit(name: str) -> None:
    data = manifest(name)

    assert data["upstream"].startswith("https://github.com/")
    assert re.fullmatch(r"[0-9a-f]{40}", data["commit"])
    assert data["license"] in {"MIT", "Apache-2.0"}


@pytest.mark.parametrize("name", sorted(SETS))
def test_each_vendored_skill_keeps_its_licence_notice(name: str) -> None:
    for skill in SETS[name]:
        folders = (VENDOR / name, VENDOR / name / skill)
        assert any(f.is_file() for d in folders for f in d.glob("LICENSE*")), skill


def test_vendored_skills_carry_their_set_commit_and_trust(vendored: skills.Registry) -> None:
    for skill in vendored.skills:
        data = manifest(skill.source["set"])
        assert skill.source["commit"] == data["commit"]
        assert skill.trust == ("reviewed" if skill.name in data["reviewed"] else "unreviewed")


@pytest.mark.parametrize("name", sorted(SETS))
def test_reviewed_and_overlay_names_are_skills_of_the_set(name: str) -> None:
    data = manifest(name)

    assert set(data["reviewed"]) <= SETS[name]
    assert set(data.get("claude", {})) <= SETS[name]


def test_vendored_skills_use_only_agent_skills_frontmatter(vendored: skills.Registry) -> None:
    # Claude-only keys go in the set's [claude.<skill>] overlay in vendor.toml.
    assert {s.name: s.claude_only for s in vendored.skills if s.claude_only} == {}


def test_tdd_workflows_overlay_is_read_from_its_set(vendored: skills.Registry) -> None:
    found = {s.name: s.claude_overlay for s in vendored.skills if s.claude_overlay}

    assert found == {"tdd-workflow": {"argument-hint": "<path/to/*.plan.md>"}}
