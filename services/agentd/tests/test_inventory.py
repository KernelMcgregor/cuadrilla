"""What shapes a project's agents (inventory.py, core/inventory.py, `GET /api/inventory`): the
skills, instructions, hooks, MCP servers, tools and roles, read from fixture folders. HOME is a
temporary one (conftest.fake_system)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from agentd import harness_files, inventory, providers
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

SECRET = "s3cret-value"


def write(path: Path, content: Any) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = content if isinstance(content, str) else json.dumps(content)
    path.write_text(text, encoding="utf-8")
    return path


def skill(folder: Path, name: str, front: str | None = None) -> Path:
    front = f"name: {name}\ndescription: Does {name}." if front is None else front
    return write(folder / name / "SKILL.md", f"---\n{front}\n---\nDo it.\n")


def command_hook(command: str, matcher: str = "Bash") -> dict[str, Any]:
    return {"matcher": matcher, "hooks": [{"type": "command", "command": command}]}


@pytest.fixture(autouse=True)
def homes(monkeypatch: pytest.MonkeyPatch) -> Path:
    """Every harness's user folder at its default place under the temporary HOME."""
    for name in [
        "CLAUDE_CONFIG_DIR",
        "ORCH_AGENTS_HOME",
        "CODEX_HOME",
        "GEMINI_CLI_HOME",
        "GROK_HOME",
        "ORCH_GROK_USER_HOME",
        "XDG_CONFIG_HOME",
    ]:
        monkeypatch.delenv(name, raising=False)
    return Path.home()


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    path = tmp_path / "my-app"
    path.mkdir()
    return path


def listing(repo: Path, *nested: Path) -> dict[str, Any]:
    return inventory.read(repo, nested)


def by_name(rows: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    named = {row["name"]: row for row in rows}
    assert len(named) == len(rows)
    return named


def by_file(rows: list[dict[str, Any]]) -> dict[str, list[str]]:
    return {row["file"]: row["harnesses"] for row in rows}


# -- skills -----------------------------------------------------------------------------------


def test_every_skill_folder_and_who_reads_it(repo: Path, homes: Path) -> None:
    for tool in ("claude", "agents", "codex", "cursor", "github", "gemini"):
        skill(repo / f".{tool}" / "skills", f"repo-{tool}")
    for tool in ("claude", "agents", "codex"):
        skill(homes / f".{tool}" / "skills", f"user-{tool}")

    rows = by_name(listing(repo)["skills"])

    assert len(rows) == 9
    assert rows["repo-claude"]["harnesses"] == ["claude", "opencode", "cursor", "grok", "copilot"]
    assert "claude" not in rows["repo-agents"]["harnesses"]
    assert {"codex", "opencode", "cursor", "gemini", "agy"} <= set(rows["repo-agents"]["harnesses"])
    assert rows["repo-codex"]["harnesses"] == ["codex", "cursor"]
    assert rows["repo-github"]["harnesses"] == ["copilot"]
    assert rows["repo-claude"]["source"] == {"kind": "repo", "repo": "my-app"}
    assert rows["repo-claude"]["file"] == ".claude/skills/repo-claude/SKILL.md"
    assert rows["repo-claude"]["path"] == str(repo / ".claude/skills/repo-claude/SKILL.md")
    assert rows["user-codex"]["source"] == {"kind": "user"}
    assert rows["user-codex"]["file"] == "~/.codex/skills/user-codex/SKILL.md"


def test_a_skills_frontmatter_as_json(repo: Path) -> None:
    front = "description: >\n  Checks\n  it.\npaths: [src/**]\nsince: 2026-01-02\nodd: .nan"
    skill(repo / ".claude" / "skills", "check", front)

    [row] = listing(repo)["skills"]

    assert (row["name"], row["description"]) == ("check", "Checks it.")  # named by its folder
    assert row["frontmatter"]["paths"] == ["src/**"]
    assert row["frontmatter"]["since"] == "2026-01-02"
    json.dumps(row, allow_nan=False)


def test_a_skill_that_cannot_be_read_is_a_problem(repo: Path) -> None:
    folder = repo / ".claude" / "skills"
    skill(folder, "good")
    write(folder / "plain" / "SKILL.md", "no frontmatter\n")
    skill(folder, "bad", f"key: {SECRET}: [")
    skill(folder, "loop", "a: &a [*a]")
    (folder / "bytes").mkdir()
    (folder / "bytes" / "SKILL.md").write_bytes(b"---\nname: \xff\n---\n")

    found = listing(repo)

    assert [row["name"] for row in found["skills"]] == ["good"]
    assert {Path(p["file"]).parent.name for p in found["problems"]} == {
        *("plain", "bad", "loop", "bytes")
    }
    assert SECRET not in json.dumps(found)  # YAML's errors quote the file


def test_a_nested_skill_is_read_by_those_that_search_below(repo: Path) -> None:
    skill(repo / ".agents" / "skills" / "vendor" / "kit", "tdd")
    skill(repo / ".agents" / "skills" / ".hidden", "no")
    skill(repo / ".agents" / "skills" / "node_modules", "no")

    [row] = listing(repo)["skills"]

    assert (row["name"], row["harnesses"]) == ("tdd", ["codex", "opencode", "cursor"])


def test_one_skill_linked_from_two_folders_is_one(repo: Path) -> None:
    skill(repo / ".agents" / "skills", "check")
    (repo / ".claude").mkdir()
    (repo / ".claude" / "skills").symlink_to(repo / ".agents" / "skills")

    found = listing(repo)

    [row] = found["skills"]
    assert {"claude", "codex"} <= set(row["harnesses"])
    assert len(row["files"]) == 2
    assert found["warnings"] == []


def test_two_skills_of_one_name_are_warned_of(repo: Path, homes: Path) -> None:
    skill(repo / ".agents" / "skills", "check")
    skill(homes / ".claude" / "skills", "check")

    [warning] = listing(repo)["warnings"]

    assert warning == {
        "kind": "same_name",
        "name": "check",
        "files": [".agents/skills/check/SKILL.md", "~/.claude/skills/check/SKILL.md"],
    }


def test_a_skill_in_one_harnesss_folder_is_warned_of(repo: Path) -> None:
    skill(repo / ".claude" / "skills", "check")
    skill(repo / ".agents" / "skills", "shared")

    [warning] = listing(repo)["warnings"]

    assert (warning["kind"], warning["name"]) == ("one_harness", "check")
    assert warning["harness"] == "claude"
    assert warning["missing"] == ["codex", "gemini", "agy", "droid"]


def test_each_repo_of_a_folder(tmp_path: Path) -> None:
    folder = tmp_path / "work"
    for name in ("api", "web"):
        skill(folder / name / ".claude" / "skills", f"{name}-check")
        write(folder / name / "AGENTS.md", "x")
    skill(folder / ".claude" / "skills", "top")

    found = listing(folder, folder / "api", folder / "web")

    rows = by_name(found["skills"])
    assert {n: r["source"]["repo"] for n, r in rows.items()} == {
        "top": "work",
        "api-check": "api",
        "web-check": "web",
    }
    assert rows["api-check"]["file"] == "api/.claude/skills/api-check/SKILL.md"
    assert set(by_file(found["instructions"])) == {"api/AGENTS.md", "web/AGENTS.md"}


# -- plugins ----------------------------------------------------------------------------------


def plugin(homes: Path, name: str, **record: Any) -> Path:
    root = homes / ".claude" / "plugins" / "cache" / "market" / name / "1.0"
    write(root / ".claude-plugin" / "plugin.json", {"name": name})
    path = homes / ".claude" / "plugins" / "installed_plugins.json"
    data = json.loads(path.read_text()) if path.exists() else {"version": 2, "plugins": {}}
    data["plugins"][f"{name}@market"] = [{"scope": "user", "installPath": str(root), **record}]
    write(path, data)
    return root


def test_a_plugins_skills_hooks_and_servers(repo: Path, homes: Path) -> None:
    root = plugin(homes, "kit")
    skill(root / "skills", "tdd")
    write(root / "hooks" / "hooks.json", {"hooks": {"Stop": [command_hook("done.sh")]}})
    write(root / ".mcp.json", {"mcpServers": {"docs": {"command": "docs-server"}}})
    write(homes / ".claude" / "settings.json", {"enabledPlugins": {"kit@market": True}})

    found = listing(repo)

    [row], source = found["skills"], {"kind": "plugin", "plugin": "kit@market"}
    assert (row["name"], row["source"]) == ("kit:tdd", source)
    assert row["harnesses"] == ["claude", "grok"]
    assert found["warnings"] == []  # its own name space, and no harness's folder
    assert [(h["runs"], h["source"]) for h in found["hooks"]] == [("done.sh", source)]
    assert [(m["name"], m["source"]) for m in found["mcp_servers"]] == [("docs", source)]


def test_only_plugins_that_are_on_here(repo: Path, homes: Path) -> None:
    for name in ("off", "undeclared", "elsewhere", "here"):
        skill(plugin(homes, name) / "skills", name)
    skill(plugin(homes, "elsewhere", scope="project", projectPath="/other") / "skills", "x")
    skill(plugin(homes, "here", scope="project", projectPath=str(repo)) / "skills", "x")
    on = {"off@market": True, "elsewhere@market": True}
    write(homes / ".claude" / "settings.json", {"enabledPlugins": on})
    settings = {"enabledPlugins": {"off@market": False, "here@market": True}}
    write(repo / ".claude" / "settings.json", settings)

    assert {row["source"]["plugin"] for row in listing(repo)["skills"]} == {"here@market"}


def test_a_plugins_manifest_adds_paths_inside_it_only(repo: Path, homes: Path) -> None:
    root = plugin(homes, "kit")
    skill(root / "more", "extra")
    skill(root.parent / "outside", "stolen")
    manifest = {
        "name": "kit",
        "skills": ["./more", "../outside"],
        "hooks": {"Stop": [command_hook("inline.sh")]},
        "mcpServers": {"docs": {"url": "https://docs.example.com/mcp"}},
    }
    write(root / ".claude-plugin" / "plugin.json", manifest)
    write(homes / ".claude" / "settings.json", {"enabledPlugins": {"kit@market": True}})

    found = listing(repo)

    assert [row["name"] for row in found["skills"]] == ["kit:extra"]
    assert [row["runs"] for row in found["hooks"]] == ["inline.sh"]
    assert [row["name"] for row in found["mcp_servers"]] == ["docs"]


def test_a_plugins_links_lead_nowhere_outside_it(repo: Path, homes: Path) -> None:
    root = plugin(homes, "kit")
    outside = root.parent / "outside"
    skill(outside, "stolen")
    write(outside / "mcp.json", {"mcpServers": {"docs": {"command": "x"}}})
    write(outside / "hooks.json", {"hooks": {"Stop": [command_hook("x.sh")]}})
    (root / "skills").symlink_to(outside)
    (root / "hooks").symlink_to(outside)
    (root / ".mcp.json").symlink_to(outside / "mcp.json")
    write(homes / ".claude" / "settings.json", {"enabledPlugins": {"kit@market": True}})

    found = listing(repo)

    assert (found["skills"], found["hooks"], found["mcp_servers"]) == ([], [], [])


def test_the_home_folder_as_a_project_lists_nothing_twice(homes: Path) -> None:
    write(homes / ".claude/settings.json", {"hooks": {"Stop": [command_hook("a.sh")]}})
    write(homes / ".cursor/mcp.json", {"mcpServers": {"docs": {"command": "x"}}})
    skill(homes / ".claude" / "skills", "check")

    found = listing(homes)

    assert [len(found[key]) for key in ("hooks", "mcp_servers", "skills")] == [1, 1, 1]


# -- instructions -----------------------------------------------------------------------------


def test_instruction_files_and_who_reads_them(repo: Path, homes: Path) -> None:
    for name in [
        "CLAUDE.md",
        "AGENTS.md",
        ".claude/rules/deep/style.md",
        ".cursor/rules/ui.mdc",
        ".github/copilot-instructions.md",
        ".github/instructions/a.instructions.md",
        "GEMINI.md",
    ]:
        write(repo / name, "Be kind.\n")
    write(repo / ".cursor" / "rules" / "ignored.txt", "x")
    write(homes / ".claude" / "CLAUDE.md", "x")
    write(homes / ".codex" / "AGENTS.md", "x")

    found = by_file(listing(repo)["instructions"])

    assert found["CLAUDE.md"] == ["claude", "cursor", "grok"]  # OpenCode takes AGENTS.md
    assert "claude" not in found["AGENTS.md"]
    assert {"codex", "opencode", "cursor", "agy", "grok"} <= set(found["AGENTS.md"])
    assert "gemini" not in found["AGENTS.md"]
    assert found["GEMINI.md"] == ["gemini", "agy"]
    assert found[".claude/rules/deep/style.md"] == ["claude", "grok"]
    assert found[".cursor/rules/ui.mdc"] == ["cursor", "grok"]
    assert found[".github/copilot-instructions.md"] == ["copilot"]
    assert found[".github/instructions/a.instructions.md"] == ["copilot"]
    assert found["~/.claude/CLAUDE.md"] == ["claude", "opencode"]
    assert found["~/.codex/AGENTS.md"] == ["codex"]
    assert ".cursor/rules/ignored.txt" not in found


def test_agents_md_alone_is_claudes_too(repo: Path) -> None:
    write(repo / "AGENTS.md", "x")
    assert "claude" in by_file(listing(repo)["instructions"])["AGENTS.md"]


def test_claude_md_alone_is_opencodes_too(repo: Path) -> None:
    write(repo / "CLAUDE.md", "x")
    assert "opencode" in by_file(listing(repo)["instructions"])["CLAUDE.md"]


def test_an_override_takes_agents_md_from_codex(repo: Path) -> None:
    write(repo / "AGENTS.md", "x")
    write(repo / "AGENTS.override.md", "y")
    found = by_file(listing(repo)["instructions"])
    assert found["AGENTS.override.md"] == ["codex"]
    assert "codex" not in found["AGENTS.md"]


def test_gemini_reads_the_file_its_settings_name(repo: Path) -> None:
    write(repo / "AGENTS.md", "x")
    write(repo / "GEMINI.md", "x")
    write(repo / ".gemini" / "settings.json", '{"context": {"fileName": "AGENTS.md"}} // mine')
    found = by_file(listing(repo)["instructions"])
    assert "gemini" in found["AGENTS.md"]
    assert found["GEMINI.md"] == ["agy"]


# -- hooks ------------------------------------------------------------------------------------


def test_hooks_of_each_harness(repo: Path, homes: Path) -> None:
    write(repo / ".claude/settings.json", {"hooks": {"PreToolUse": [command_hook("claude.sh")]}})
    write(repo / ".gemini/settings.json", {"hooks": {"BeforeTool": [command_hook("gemini.sh")]}})
    write(homes / ".codex/hooks.json", {"hooks": {"Stop": [command_hook("codex.sh")]}})
    toml = (
        '[[hooks.SessionStart]]\n[[hooks.SessionStart.hooks]]\ntype = "command"\ncommand = "t.sh"'
    )
    write(homes / ".codex/config.toml", toml)
    flat = {"version": 1, "hooks": {"stop": [{"command": "cursor.sh"}]}}
    write(repo / ".cursor/hooks.json", flat)
    named = {"mine": {"enabled": False, "Stop": [{"type": "command", "command": "agy.sh"}]}}
    write(repo / ".agents/hooks.json", named)
    write(repo / ".grok/hooks/a.json", {"hooks": {"Stop": [command_hook("grok.sh")]}})

    rows = {row["runs"]: row for row in listing(repo)["hooks"]}

    assert {runs: row["harnesses"] for runs, row in rows.items()} == {
        "claude.sh": ["claude", "grok"],
        "gemini.sh": ["gemini"],
        "codex.sh": ["codex"],
        "t.sh": ["codex"],
        "cursor.sh": ["cursor", "grok"],
        "agy.sh": ["agy"],
        "grok.sh": ["grok"],
    }
    assert (rows["claude.sh"]["event"], rows["claude.sh"]["matcher"]) == ("PreToolUse", "Bash")
    assert rows["cursor.sh"]["type"] == "command"
    assert rows["t.sh"]["matcher"] is None
    assert rows["agy.sh"]["on"] is False
    assert rows["claude.sh"]["on"] is True


def test_claudes_hooks_all_turned_off(repo: Path) -> None:
    write(repo / ".claude/settings.json", {"hooks": {"Stop": [command_hook("a.sh")]}})
    write(repo / ".claude/settings.local.json", {"disableAllHooks": True})
    rows = listing(repo)["hooks"]
    assert [(row["harnesses"], row["on"]) for row in rows] == [
        (["claude"], False),
        (["grok"], True),
    ]


def test_a_long_hook_is_cut(repo: Path) -> None:
    write(repo / ".claude/settings.json", {"hooks": {"Stop": [command_hook("x" * 5000)]}})
    assert len(listing(repo)["hooks"][0]["runs"]) < 400


# -- MCP servers ------------------------------------------------------------------------------


def test_mcp_servers_of_each_harness(repo: Path, homes: Path) -> None:
    http = {"type": "http", "url": "https://docs.example.com/mcp"}
    write(repo / ".mcp.json", {"mcpServers": {"claude-repo": http}})
    local = {
        "mcpServers": {"claude-local": {"command": "x"}},
        "disabledMcpServers": ["claude-user"],
    }
    user = {"mcpServers": {"claude-user": http}, "projects": {str(repo): local, "/other": local}}
    write(homes / ".claude.json", user)
    write(repo / ".cursor/mcp.json", {"mcpServers": {"cursor": {"command": "x"}}})
    gemini = {"httpUrl": "https://g.example.com", "includeTools": ["look"]}
    write(repo / ".gemini/settings.json", {"mcpServers": {"gemini": gemini}})
    agy = {"serverUrl": "https://a.example.com", "disabled": True}
    write(repo / ".agents/mcp_config.json", {"mcpServers": {"agy": agy}})
    codex = '[mcp_servers.codex]\ncommand = "x"\nenabled = false\nenabled_tools = ["a", "b"]\n'
    write(homes / ".codex/config.toml", codex)
    write(homes / ".grok/config.toml", '[mcp_servers.grok]\nurl = "https://x.example.com"\n')
    opencode = '{"mcp": {"servers": {"open": {"type": "local", "command": ["npx", "y"],},}}} // c'
    write(repo / "opencode.json", opencode)
    old = {
        "mcp": {"open-old": {"type": "remote", "url": "https://o.example.com", "enabled": False}}
    }
    write(homes / ".config/opencode/opencode.json", old)

    found = listing(repo)
    rows = by_name(found["mcp_servers"])

    assert found["problems"] == []
    assert {name: row["harnesses"] for name, row in rows.items()} == {
        "claude-repo": ["claude", "grok"],
        "claude-user": ["claude", "grok"],
        "claude-local": ["claude"],
        "cursor": ["cursor", "grok"],
        "gemini": ["gemini"],
        "agy": ["agy"],
        "codex": ["codex"],
        "grok": ["grok"],
        "open": ["opencode"],
        "open-old": ["opencode"],
    }
    assert {name for name, row in rows.items() if not row["on"]} == {
        *("claude-user", "agy", "codex", "open-old")
    }
    assert rows["codex"]["tools"] == ["a", "b"]
    assert rows["gemini"]["tools"] == ["look"]
    assert rows["claude-repo"]["tools"] is None  # not known
    assert (rows["open"]["transport"], rows["open"]["target"]) == ("stdio", "npx")
    assert (rows["agy"]["transport"], rows["agy"]["target"]) == ("http", "https://a.example.com")


def test_a_rejected_server_of_the_repo_is_off(repo: Path) -> None:
    write(repo / ".mcp.json", {"mcpServers": {"docs": {"command": "x"}}})
    write(repo / ".claude/settings.local.json", {"disabledMcpjsonServers": ["docs"]})
    assert [row["on"] for row in listing(repo)["mcp_servers"]] == [False]


def test_no_secret_of_a_server_or_a_hook_leaves(repo: Path) -> None:
    token = "ghp_" + "a" * 36
    servers = {
        "a": {"command": "run", "args": ["--key", SECRET], "env": {"KEY": SECRET}},
        "b": {
            "url": f"https://me:{SECRET}@x.example.com:8443/{SECRET}?key={SECRET}",
            "headers": {"Authorization": SECRET},
        },
        "c": {"url": f"https://[{SECRET}"},
        "d": {"command": f"KEY={SECRET} run --key {SECRET}"},
    }
    write(repo / ".mcp.json", {"mcpServers": servers})
    hooks = [
        command_hook(f"curl -H {token}"),
        {"hooks": [{"type": "http", "url": f"https://h.example.com/{SECRET}"}]},
    ]
    write(repo / ".claude/settings.json", {"hooks": {"Stop": hooks}})
    skill(repo / ".claude" / "skills", "leaky", f"description: uses {token}")

    found = listing(repo)

    assert SECRET not in json.dumps(found)
    assert token not in json.dumps(found)
    rows = by_name(found["mcp_servers"])
    assert rows["d"]["target"] == "run"
    assert rows["a"]["env"] == ["KEY"]
    assert rows["b"]["headers"] == ["Authorization"]
    assert rows["b"]["target"] == "https://x.example.com:8443"


@pytest.mark.parametrize(
    "content", ["{", "[]", '{"mcpServers": 3, "hooks": 4}', '{"mcpServers": {"a": 1}}']
)
def test_files_of_another_shape_break_nothing(repo: Path, homes: Path, content: str) -> None:
    for name in (".mcp.json", ".claude/settings.json", ".agents/hooks.json", "opencode.json"):
        write(repo / name, content)
    write(homes / ".claude/plugins/installed_plugins.json", content)
    write(homes / ".claude.json", content)
    write(repo / ".codex/config.toml", content)
    skill(repo / ".claude" / "skills", "still-here")

    found = listing(repo)

    assert [row["name"] for row in found["skills"]] == ["still-here"]
    assert ".codex/config.toml" in {problem["file"] for problem in found["problems"]}
    assert (".mcp.json" in {problem["file"] for problem in found["problems"]}) == (content == "{")


# -- tools, and the whole listing ---------------------------------------------------------------


def test_every_harness_has_its_built_in_tools(repo: Path) -> None:
    found = listing(repo)
    ids = {harness["id"] for harness in found["harnesses"]}
    assert ids == {cls.name for cls in providers.BUILTIN} | {harness_files.COPILOT}
    for harness in {cls.name for cls in providers.BUILTIN}:
        tools = [tool for tool in found["tools"] if tool["harness"] == harness]
        assert tools, harness
        assert all(tool["name"] and tool["description"] for tool in tools)
        assert len({tool["name"] for tool in tools}) == len(tools)


def test_the_facade_adds_roles_and_our_servers(orch: Orchestrator, project: str) -> None:
    repo = Path(orch.project(project).path)
    write(repo / ".agents/roles/painter.md", "---\ndescription: Paints.\n---\nPaint.\n")
    orch.mcp_add("docs-db", command="docs-server", args=["x"], env={"KEY": "${DOCS_KEY}"})

    found = orch.inventory(project)

    assert found["project"] == project
    roles = by_name(found["roles"])
    assert roles["painter"]["origin"] == "repo"
    assert any(role["origin"] == "built-in" for role in roles.values())
    [server] = found["mcp_servers"]
    assert (server["name"], server["source"]) == ("docs-db", {"kind": "app"})
    assert (server["target"], server["env"], server["on"]) == ("docs-server", ["KEY"], False)
    orch.set_capability("mcp:docs-db", True, project=project)
    assert orch.inventory(project)["mcp_servers"][0]["on"] is True


def test_a_file_added_outside_the_app_shows_up(orch: Orchestrator, project: str) -> None:
    assert orch.inventory(project)["skills"] == []
    skill(Path(orch.project(project).path) / ".claude" / "skills", "new")
    assert [row["name"] for row in orch.inventory(project)["skills"]] == ["new"]


def test_the_route(orch: Orchestrator, project: str) -> None:
    client = TestClient(app, base_url="http://localhost")
    reply = client.get(f"/api/inventory?project={project}")
    assert reply.status_code == 200
    assert set(reply.json()) == {
        *("project", "harnesses", "skills", "instructions", "hooks", "mcp_servers", "tools"),
        *("roles", "warnings", "problems"),
    }
    assert client.get("/api/inventory").status_code == 400
    evil = {"origin": "http://evil.test"}
    assert client.get(f"/api/inventory?project={project}", headers=evil).status_code == 403
    with pytest.raises(OrchestratorError):
        orch.inventory("nope")


def test_a_skills_text(orch: Orchestrator, project: str) -> None:
    path = skill(Path(orch.project(project).path) / ".codex" / "skills", "deploy")
    path.write_text("---\nname: deploy\n---\n\n# Deploy\n\nUse ghp_" + "a" * 36 + ".\n")
    text = orch.skill_text(project, str(path))["text"]
    assert text.startswith("# Deploy\n\nUse ")
    assert "ghp_a" not in text


def test_only_a_listed_skills_text(orch: Orchestrator, project: str, tmp_path: Path) -> None:
    root = Path(orch.project(project).path)
    listed = skill(root / ".claude" / "skills", "deploy")
    others = [
        write(root / "notes.md", "---\nname: x\n---\nmine"),
        skill(tmp_path / "elsewhere", "other"),
        root / ".claude" / "skills" / "gone" / "SKILL.md",
        listed.parent / ".." / "deploy" / "SKILL.md",
    ]
    for path in others:
        with pytest.raises(OrchestratorError, match="no skill"):
            orch.skill_text(project, str(path))


def test_which_skills_a_role_can_take(orch: Orchestrator, project: str, homes: Path) -> None:
    root = Path(orch.project(project).path)
    skill(root / ".claude" / "skills", "deploy")
    skill(root / ".codex" / "skills", "codex-only")
    skill(homes / ".claude" / "skills", "mine")
    rows = by_name(orch.inventory(project)["skills"])
    assert {name: row["routable"] for name, row in rows.items()} == {
        "deploy": True,
        "codex-only": False,
        "mine": True,
    }


def test_the_route_of_a_skills_text(orch: Orchestrator, project: str) -> None:
    path = skill(Path(orch.project(project).path) / ".claude" / "skills", "deploy")
    client = TestClient(app, base_url="http://localhost")
    asked = {"project": project, "path": str(path)}
    reply = client.get("/api/inventory/skill", params=asked)
    assert reply.json()["text"] == "Do it.\n"
    assert client.get("/api/inventory/skill", params={"project": project}).status_code == 400
    evil = {"origin": "http://evil.test"}
    assert client.get("/api/inventory/skill", params=asked, headers=evil).status_code == 403


def test_an_instruction_files_text(orch: Orchestrator, project: str, tmp_path: Path) -> None:
    root = Path(orch.project(project).path)
    path = write(root / "AGENTS.md", f"# Ours\n\nUse ghp_{'a' * 36}.\n")
    client = TestClient(app, base_url="http://localhost")
    asked = {"project": project, "path": str(path)}
    text = client.get("/api/inventory/instruction", params=asked).json()["text"]
    assert text.startswith("# Ours\n\nUse ")
    assert "ghp_a" not in text
    evil = {"origin": "http://evil.test"}
    assert client.get("/api/inventory/instruction", params=asked, headers=evil).status_code == 403
    others = [write(root / "notes.md", "mine"), write(tmp_path / "elsewhere" / "AGENTS.md", "no")]
    for other in others:
        with pytest.raises(OrchestratorError, match="no instruction file"):
            orch.instruction_text(project, str(other))
