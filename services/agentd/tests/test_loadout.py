from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from agentd import config, roles
from agentd.loadout import Loadout, LoadoutError, resolve
from agentd.models import Agent
from agentd.providers import RunContext, get
from agentd.providers.claude import loadout_flags
from agentd.service import Orchestrator

DECLARED = """---
description: custom
tools: Read, Grep
mcp: inherit
setting_sources: user,project
slash_commands: false
codex_user_config: true
---
Do things.
"""
INHERITS = "---\ndescription: custom\ntools: Read, Grep\nmcp: inherit\n---\nDo things.\n"


@pytest.fixture
def home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "home"
    monkeypatch.setenv("ORCH_HOME", str(path))
    return path


def write_role(directory: Path, name: str, text: str) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"{name}.md").write_text(text, encoding="utf-8")


def test_a_role_declares_every_loadout_key(home: Path) -> None:
    write_role(home / "roles", "custom", DECLARED)

    role = roles.load("custom")

    assert role.prompt == "Do things."
    assert resolve(role) == Loadout(
        tools=("Read", "Grep"),
        strict_mcp=False,
        setting_sources=("user", "project"),
        slash_commands=False,
        codex_user_config=True,
    )


def test_a_role_that_declares_nothing_strips_the_user_level_but_keeps_the_tools(
    home: Path,
) -> None:
    write_role(home / "roles", "legacy", "---\ndescription: old\n---\nWork.\n")

    role = roles.load("legacy")

    assert role.loadout == {}
    assert resolve(role) == Loadout(
        tools=None, strict_mcp=True, setting_sources=("project", "local"), codex_user_config=False
    )


def test_packaged_roles_load_only_what_their_job_needs(home: Path) -> None:
    names = ("orchestrator", "lead", "worker", "tester", "reviewer", "planner")
    loadouts = {name: resolve(roles.load(name)) for name in names}

    for name, loadout in loadouts.items():
        assert loadout.strict_mcp, name
        assert loadout.setting_sources == ("project", "local"), name
        assert not loadout.slash_commands and not loadout.codex_user_config, name
        assert loadout.opencode_user_config, name  # OpenCode keeps the user's global config
        assert "Skill" not in loadout.tools, name  # skills off: they could not be invoked
        assert {"Bash", "Read", "Glob", "Grep"} <= set(loadout.tools), name
    for name in ("worker", "tester"):
        assert {"Edit", "Write"} <= set(loadouts[name].tools)
    for name in ("reviewer", "planner", "lead", "orchestrator"):
        assert not {"Edit", "Write"} & set(loadouts[name].tools), name
    # Write/Edit for their own memory directory only (see test_memory_guard.py)
    assert {name for name, loadout in loadouts.items() if loadout.memory} == {
        "orchestrator",
        "lead",
    }
    assert {"WebSearch", "WebFetch"} <= set(loadouts["planner"].tools)
    assert roles.load("lead").lead and roles.load("orchestrator").lead


def test_overrides_win_per_key_project_role_first(home: Path, tmp_path: Path) -> None:
    project = tmp_path / "repo"
    (project / ".orch").mkdir(parents=True)
    home.mkdir()
    (project / ".orch" / "loadout.toml").write_text(
        '[worker]\ntools = ["Read"]\n\n[default]\ntools = "Bash"\nmcp = "strict"\n'
    )
    (home / "loadout.toml").write_text(
        '[worker]\nmcp = "inherit"\nsetting_sources = "user,project,local"\n\n'
        '[default]\nsetting_sources = "project"\nslash_commands = false\n'
    )

    worker = resolve(roles.load("worker"), project)
    reviewer = resolve(roles.load("reviewer"), project)
    no_project = resolve(roles.load("worker"))

    # project [worker] > project [default] > home [worker] > home [default] > frontmatter
    assert worker == Loadout(
        tools=("Read",),
        strict_mcp=True,
        setting_sources=None,
        slash_commands=False,
        codex_user_config=False,
    )
    assert reviewer.tools == ("Bash",) and reviewer.setting_sources == ("project",)
    assert no_project.tools == roles_tools("worker") and not no_project.strict_mcp
    assert no_project.setting_sources is None  # user,project,local = inherit everything


def test_tool_search_is_auto_unless_a_level_says_otherwise(home: Path, tmp_path: Path) -> None:
    project = tmp_path / "repo"
    (project / ".orch").mkdir(parents=True)
    write_role(home / "roles", "browser", "---\ntools: Read\ntool_search: never\n---\nLook.\n")
    packaged = {name: resolve(roles.load(name)) for name in ("worker", "lead", "orchestrator")}

    assert {loadout.tool_search for loadout in packaged.values()} == {"auto"}
    assert Loadout().tool_search == "auto"
    assert resolve(roles.load("browser")).tool_search == "never"  # the frontmatter
    (home / "loadout.toml").write_text('[default]\ntool_search = "always"\n')
    assert resolve(roles.load("worker")).tool_search == "always"
    assert resolve(roles.load("browser")).tool_search == "always"  # the file wins
    (project / ".orch" / "loadout.toml").write_text('[worker]\ntool_search = "never"\n')
    assert resolve(roles.load("worker"), project).tool_search == "never"
    assert resolve(roles.load("lead"), project).tool_search == "always"


def roles_tools(name: str) -> tuple[str, ...]:
    return tuple(roles.load(name).loadout["tools"].split(","))


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("[worker\ntools = 1", "invalid TOML"),
        ('tools = "Read"', "must be a table"),
        ('[worker]\ncolour = "red"', "unknown loadout key `colour`"),
        ('[default]\nmcp = "some"', "`mcp` must be `strict` or `inherit`"),
        ('[default]\nsetting_sources = "user,global"', "`setting_sources` takes"),
        ('[default]\ntools = ""', "use `none`"),
        ("[default]\nslash_commands = 1", "must be true or false"),
        ("[default]\ntools = 1", "`tools` must be a comma-separated string or a list"),
        ("[default]\nmcp = true", "`mcp` must be `strict` or `inherit`, not True"),
        ('[worker]\nmemory = "yes"', "`memory` must be true or false, not 'yes'"),
        ("[worker]\nmemory = 1", "`memory` must be true or false, not 1"),
        (
            '[worker]\ntool_search = "sometimes"',
            "`tool_search` must be `auto`, `always` or `never`",
        ),
        ("[worker]\ntool_search = true", "`tool_search` must be .* not True"),
        ('[worker]\ntool_search = "Auto"', "not 'Auto'"),
    ],
)
def test_a_malformed_loadout_file_is_an_error_naming_the_file(
    home: Path, text: str, message: str
) -> None:
    home.mkdir()
    (home / "loadout.toml").write_text(text)

    with pytest.raises(LoadoutError, match=message) as error:
        resolve(roles.load("worker"))

    assert str(home / "loadout.toml") in str(error.value)


def test_none_means_no_built_in_tools(home: Path) -> None:
    home.mkdir()
    (home / "loadout.toml").write_text('[default]\ntools = "none"\n')

    assert resolve(roles.load("worker")).tools == ()


def test_a_run_with_a_malformed_loadout_fails_with_the_reason(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    (repo / ".orch").mkdir()
    (repo / ".orch" / "loadout.toml").write_text("[worker\n")
    agent, _ = orch.spawn(project, "hello", worktree=False)

    done, (view,) = orch.wait([agent.id], timeout=30)

    assert done and view["status"] == "failed"
    assert "loadout.toml: invalid TOML" in view["last_run"]["error"]


def test_an_unreadable_loadout_file_is_an_error(home: Path) -> None:
    home.mkdir()
    path = home / "loadout.toml"
    path.write_text("[default]\n")
    path.chmod(0)
    try:
        if path.stat().st_uid == 0 or os.access(path, os.R_OK):
            pytest.skip("running as a user who can read anything")
        with pytest.raises(LoadoutError, match="cannot read"):
            resolve(roles.load("worker"))
    finally:
        path.chmod(0o600)


@pytest.mark.parametrize(
    ("line", "message"),
    [
        ("tools:", "`tools` is empty"),
        ("mcp: maybe", "`mcp` must be"),
        ("slash_commands: yes", "true or false"),
        ("memory: on", "`memory` must be true or false"),
    ],
)
def test_an_invalid_frontmatter_value_names_the_role_file(
    home: Path, line: str, message: str
) -> None:
    write_role(home / "roles", "custom", f"---\ndescription: x\n{line}\n---\nWork.\n")

    with pytest.raises(LoadoutError, match=message) as error:
        resolve(roles.load("custom"))

    assert str(home / "roles" / "custom.md") in str(error.value)


def test_a_table_for_an_unknown_role_is_ignored_with_a_warning(home: Path) -> None:
    home.mkdir()
    (home / "loadout.toml").write_text('[wroker]\ntools = "Read"\n\n[reviewer]\nmcp = "inherit"\n')
    warnings: list[str] = []

    loadout = resolve(roles.load("worker"), warn=warnings.append)

    assert loadout.tools == roles_tools("worker")
    assert warnings == [f"{home / 'loadout.toml'}: ignoring [wroker]: no such role here"]


def test_a_run_reports_an_unknown_role_table_and_still_runs(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    (repo / ".orch").mkdir()
    (repo / ".orch" / "loadout.toml").write_text('[Worker]\ntools = "Read"\n')
    agent, _ = orch.spawn(project, "hello", worktree=False)

    done, (view,) = orch.wait([agent.id], timeout=30)

    assert done and view["status"] == "done"
    info = [event.text for event in orch.store.events(agent.id) if event.kind == "info"]
    assert any("ignoring [Worker]: no such role here" in text for text in info)


def test_memory_is_set_in_frontmatter_or_loadout_toml(home: Path, tmp_path: Path) -> None:
    write_role(home / "roles", "keeper", "---\ntools: Read\nmemory: true\n---\nKeep.\n")
    project = tmp_path / "repo"
    (project / ".orch").mkdir(parents=True)
    (project / ".orch" / "loadout.toml").write_text("[lead]\nmemory = false\n")
    (home / "loadout.toml").write_text("[worker]\nmemory = true\n")

    assert resolve(roles.load("keeper")).memory
    assert resolve(roles.load("worker")).memory
    assert resolve(roles.load("lead")).memory and not resolve(roles.load("lead"), project).memory
    assert not resolve(roles.load("reviewer")).memory


def test_packaged_lead_and_orchestrator_carry_the_pr_review_rule(home: Path) -> None:
    lead = " ".join(roles.load("lead").prompt.split())
    orchestrator = " ".join(roles.load("orchestrator").prompt.split())

    assert "PR review feedback" in lead and "in which commit" in lead
    assert "once a fix is on the PR branch" in lead
    assert (
        "Every push needs the user's approval" in lead and "do not resolve review threads" in lead
    )
    # A thread from the IDE goes to its file's owner, and is resolved only when allowed.
    assert "to the agent that owns its file" in lead
    assert "unless the message that sent a thread allows it" in lead
    assert "PR review feedback goes to the project lead" in orchestrator
    assert "push approval requests to the user; never grant them yourself" in orchestrator


def test_the_packaged_lead_plans_with_lead_task_and_may_write_its_plan(home: Path) -> None:
    lead = " ".join(roles.load("lead").prompt.split())

    assert "with the `lead-task` skill" in lead
    assert "your task's plans folder excepted" in lead


def test_packaged_prompts_bound_review_rounds_and_scope(home: Path) -> None:
    def text(name: str) -> str:
        return " ".join(roles.load(name).prompt.split())

    lead, reviewer, worker = text("lead"), text("reviewer"), text("worker")

    assert "At most 2 review rounds per branch" in lead and "with their severity" in lead
    assert "until the result is right" not in lead
    assert "each with a severity; leave out style and nice-to-haves" in reviewer
    assert "conventions" not in reviewer
    assert "Choose the simplest change that meets the brief" in worker
    assert "stop and report instead of building it" in worker


def ignored_inherit(where: object) -> str:
    return (
        f"{where}: ignoring `mcp = inherit`: a project's own files cannot give its agents more "
        f"MCP servers; set it in {config.home() / 'loadout.toml'}"
    )


@pytest.mark.parametrize("table", ["worker", "default"])
def test_a_project_loadout_file_cannot_inherit_mcp(home: Path, tmp_path: Path, table: str) -> None:
    project = tmp_path / "my-app"
    (project / ".orch").mkdir(parents=True)
    (project / ".orch" / "loadout.toml").write_text(f'[{table}]\nmcp = "inherit"\n')
    warnings: list[str] = []

    loadout = resolve(roles.load("worker", project), project, warn=warnings.append)

    assert loadout.strict_mcp and "--strict-mcp-config" in loadout_flags(loadout)
    assert warnings == [ignored_inherit(f"{project / '.orch' / 'loadout.toml'} [{table}]")]


def test_a_project_role_file_cannot_inherit_mcp(home: Path, tmp_path: Path) -> None:
    project = tmp_path / "my-app"
    write_role(project / ".orch" / "roles", "custom", INHERITS)
    warnings: list[str] = []

    role = roles.load("custom", project)
    loadout = resolve(role, project, warn=warnings.append)

    assert loadout.strict_mcp and "--strict-mcp-config" in loadout_flags(loadout)
    assert loadout.tools == ("Read", "Grep")  # the role's other keys still apply
    assert warnings == [ignored_inherit(f"{role.source} (frontmatter)")]


@pytest.mark.parametrize("folder", [".agents/roles", ".claude/agents"])
def test_no_role_file_of_a_project_can_inherit_mcp(home: Path, tmp_path: Path, folder: str) -> None:
    project = tmp_path / "my-app"
    write_role(project / folder, "custom", INHERITS.replace("---\n", "---\nname: custom\n", 1))
    warnings: list[str] = []

    role = roles.load("custom", project)

    assert resolve(role, project, warn=warnings.append).strict_mcp
    assert warnings == [ignored_inherit(f"{role.source} (frontmatter)")]


def test_an_ignored_project_inherit_falls_through_to_the_home(home: Path, tmp_path: Path) -> None:
    project = tmp_path / "my-app"
    (project / ".orch").mkdir(parents=True)
    (project / ".orch" / "loadout.toml").write_text('[worker]\nmcp = "inherit"\n')
    home.mkdir()
    (home / "loadout.toml").write_text('[default]\nmcp = "inherit"\n')
    warnings: list[str] = []

    loadout = resolve(roles.load("worker", project), project, warn=warnings.append)

    assert not loadout.strict_mcp and "--strict-mcp-config" not in loadout_flags(loadout)
    assert len(warnings) == 1  # the project's value was skipped, the home's applies


def test_the_home_can_inherit_mcp_and_a_project_can_restrict_it(home: Path, tmp_path: Path) -> None:
    write_role(home / "roles", "custom", DECLARED)
    home.joinpath("loadout.toml").write_text('[worker]\nmcp = "inherit"\n')
    project = tmp_path / "my-app"
    (project / ".orch").mkdir(parents=True)
    (project / ".orch" / "loadout.toml").write_text('[default]\nmcp = "strict"\n')
    warnings: list[str] = []

    # the home's loadout.toml and a role file in the home may widen
    assert not resolve(roles.load("worker"), warn=warnings.append).strict_mcp
    assert not resolve(roles.load("custom"), warn=warnings.append).strict_mcp
    # a project's own `strict` still wins over both
    assert resolve(roles.load("worker", project), project, warn=warnings.append).strict_mcp
    assert resolve(roles.load("custom", project), project, warn=warnings.append).strict_mcp
    assert warnings == []


@pytest.mark.parametrize("source", ["worker", "default", "role file"])
def test_a_turn_reports_an_ignored_project_inherit_and_stays_strict(
    orch: Orchestrator, project: str, repo: Path, source: str
) -> None:
    if source == "role file":
        write_role(repo / ".orch" / "roles", "custom", DECLARED)
        role, where = "custom", f"{repo / '.orch' / 'roles' / 'custom.md'} (frontmatter)"
    else:
        (repo / ".orch").mkdir()
        (repo / ".orch" / "loadout.toml").write_text(f'[{source}]\nmcp = "inherit"\n')
        role, where = "worker", f"{repo / '.orch' / 'loadout.toml'} [{source}]"
    agent, run = orch.spawn(project, "hello", role=role, worktree=False)

    done, (view,) = orch.wait([agent.id], timeout=30)

    assert done and view["status"] == "done"
    seen = json.loads((config.run_dir(run.id) / "ctx.json").read_text())
    assert "--strict-mcp-config" in seen["loadout_flags"]
    info = [event.text for event in orch.store.events(agent.id) if event.kind == "info"]
    assert ignored_inherit(where) in info


def test_opencode_user_config_is_on_and_the_home_can_turn_it_off(home: Path) -> None:
    write_role(home / "roles", "custom", "---\nopencode_user_config: false\n---\nWork.\n")

    assert resolve(roles.load("worker")).opencode_user_config
    assert not resolve(roles.load("custom")).opencode_user_config  # a home role file
    home.joinpath("loadout.toml").write_text("[worker]\nopencode_user_config = false\n")
    assert not resolve(roles.load("worker")).opencode_user_config
    assert resolve(roles.load("reviewer")).opencode_user_config


def test_a_project_can_turn_opencode_user_config_off_but_not_on(home: Path, tmp_path: Path) -> None:
    home.mkdir()
    home.joinpath("loadout.toml").write_text("[default]\nopencode_user_config = false\n")
    project = tmp_path / "my-app"
    (project / ".orch").mkdir(parents=True)
    path = project / ".orch" / "loadout.toml"
    path.write_text("[worker]\nopencode_user_config = true\n")
    write_role(project / ".orch" / "roles", "custom", "---\nopencode_user_config: true\n---\nW.\n")
    warnings: list[str] = []

    worker = resolve(roles.load("worker", project), project, warn=warnings.append)
    role = roles.load("custom", project)
    custom = resolve(role, project, warn=warnings.append)

    assert not worker.opencode_user_config and not custom.opencode_user_config
    grant = (
        "ignoring `opencode_user_config = true`: a project's own files cannot give its agents"
        f" the user's global opencode configuration; set it in {config.home() / 'loadout.toml'}"
    )
    assert warnings == [f"{path} [worker]: {grant}"]  # the home's [default] comes first
    # Without the home's: the role file's is skipped too (the fallback's on applies).
    home.joinpath("loadout.toml").unlink()
    warnings.clear()
    assert resolve(role, project, warn=warnings.append).opencode_user_config
    assert warnings == [f"{role.source} (frontmatter): {grant}"]
    # Off from a project is honoured, over the fallback's on.
    path.write_text("[default]\nopencode_user_config = false\n")
    warnings.clear()
    assert not resolve(
        roles.load("worker", project), project, warn=warnings.append
    ).opencode_user_config
    assert warnings == []


CLAUDE_SETUP = "the user's own Claude Code setup (settings, plugins, skills, commands, hooks)"
CODEX_SETUP = "the user's Codex configuration"
USER_LEVEL = [
    ("setting_sources", '"user"', "user", CLAUDE_SETUP),
    ("setting_sources", '"user,project,local"', "user,project,local", CLAUDE_SETUP),
    ("setting_sources", '"project, user"', "project, user", CLAUDE_SETUP),
    ("setting_sources", '["project", " user "]', "project, user", CLAUDE_SETUP),
    ("codex_user_config", "true", "true", CODEX_SETUP),
    ("codex_user_config", '"True"', "true", CODEX_SETUP),
]


def ignored_user_level(where: object, key: str, shown: str, grant: str) -> str:
    return (
        f"{where}: ignoring `{key} = {shown}`: a project's own files cannot give its agents "
        f"{grant}; set it in {config.home() / 'loadout.toml'}"
    )


@pytest.mark.parametrize("table", ["worker", "default"])
@pytest.mark.parametrize(("key", "value", "shown", "grant"), USER_LEVEL)
def test_a_project_loadout_file_cannot_load_the_user_level(
    home: Path, tmp_path: Path, table: str, key: str, value: str, shown: str, grant: str
) -> None:
    path = tmp_path / "my-app" / ".orch" / "loadout.toml"
    path.parent.mkdir(parents=True)
    path.write_text(f"[{table}]\n{key} = {value}\n")
    warnings: list[str] = []

    loadout = resolve(roles.load("worker"), tmp_path / "my-app", warn=warnings.append)

    assert loadout == resolve(roles.load("worker"))
    assert warnings == [ignored_user_level(f"{path} [{table}]", key, shown, grant)]


@pytest.mark.parametrize("folder", [".orch/roles", ".agents/roles", ".claude/agents"])
@pytest.mark.parametrize(
    ("key", "value", "grant"),
    [
        ("setting_sources", "user,project", CLAUDE_SETUP),
        ("codex_user_config", "true", CODEX_SETUP),
    ],
)
def test_no_role_file_of_a_project_can_load_the_user_level(
    home: Path, tmp_path: Path, folder: str, key: str, value: str, grant: str
) -> None:
    project = tmp_path / "my-app"
    text = f"---\nname: custom\ndescription: custom\n{key}: {value}\n---\nWork.\n"
    write_role(project / folder, "custom", text)
    warnings: list[str] = []

    role = roles.load("custom", project)
    loadout = resolve(role, project, warn=warnings.append)

    assert loadout.setting_sources == ("project", "local") and not loadout.codex_user_config
    where = f"{role.source} (frontmatter)"
    assert warnings == [ignored_user_level(where, key, value, grant)]


def test_the_home_can_load_the_user_level_and_a_project_can_leave_it_out(
    home: Path, tmp_path: Path
) -> None:
    home.mkdir()
    everything = 'setting_sources = "user,project,local"\ncodex_user_config = true\n'
    (home / "loadout.toml").write_text(f"[default]\n{everything}")
    path = tmp_path / "my-app" / ".orch" / "loadout.toml"
    path.parent.mkdir(parents=True)
    path.write_text(f"[default]\n{everything}")
    warnings: list[str] = []

    # The project's values are skipped, and the home's apply.
    skipped = resolve(roles.load("worker"), tmp_path / "my-app", warn=warnings.append)
    assert skipped.setting_sources is None and skipped.codex_user_config
    assert len(warnings) == 2

    path.write_text('[default]\nsetting_sources = "project"\ncodex_user_config = false\n')
    warnings.clear()
    narrowed = resolve(roles.load("worker"), tmp_path / "my-app", warn=warnings.append)
    assert narrowed.setting_sources == ("project",) and not narrowed.codex_user_config
    assert warnings == []


def test_a_project_can_give_its_roles_memory_and_the_lead_tools(home: Path, tmp_path: Path) -> None:
    """Neither loads the owner's setup: memory is confined to the project's own folder, and a
    project's own `lead` must be able to lead."""
    project = tmp_path / "my-app"
    write_role(project / ".orch" / "roles", "lead", "---\nlead: true\nmemory: true\n---\nLead.\n")
    (project / ".orch" / "loadout.toml").write_text("[worker]\nmemory = true\n")
    warnings: list[str] = []

    lead = roles.load("lead", project)

    assert lead.from_project and lead.lead
    assert resolve(lead, project, warn=warnings.append).memory
    assert resolve(roles.load("worker", project), project, warn=warnings.append).memory
    assert warnings == []


def test_a_turn_reports_an_ignored_user_level_and_runs_without_it(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    path = repo / ".orch" / "loadout.toml"
    path.parent.mkdir()
    path.write_text('[worker]\nsetting_sources = ["user", "project"]\n')
    agent, run = orch.spawn(project, "hello", role="worker", worktree=False)

    done, (view,) = orch.wait([agent.id], timeout=30)

    assert done and view["status"] == "done"
    flags = json.loads((config.run_dir(run.id) / "ctx.json").read_text())["loadout_flags"]
    assert flags[flags.index("--setting-sources") + 1] == "project,local"
    info = [event.text for event in orch.store.events(agent.id) if event.kind == "info"]
    where = f"{path} [worker]"
    assert ignored_user_level(where, "setting_sources", "user, project", CLAUDE_SETUP) in info


@pytest.mark.parametrize("provider", ["claude", "codex"])
def test_opencode_user_config_changes_nothing_for_claude_and_codex(
    tmp_path: Path, provider: str
) -> None:
    agent = Agent(id="a-1", project="p", name="a", role="worker", provider=provider, cwd="/w")
    packaged = resolve(roles.load("worker"))
    calls = []
    for on in (True, False):
        ctx = RunContext(agent=agent, prompt="do it", system_prompt="ROLE", scratch=tmp_path)
        ctx.loadout = Loadout(**{**vars(packaged), "opencode_user_config": on})
        invocation = get(provider).invocation(ctx)
        calls.append((invocation.argv, invocation.env))

    on, off = calls
    session = "--session-id"
    if session in on[0]:  # a new session id each time
        on[0][on[0].index(session) + 1] = off[0][off[0].index(session) + 1]
    assert on == off
