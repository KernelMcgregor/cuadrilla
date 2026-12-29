"""A worker's owned paths: stored at its creation, enforced as it edits by a PreToolUse hook
(ownership_guard.py, providers/claude.py), and never run unguarded (runner.py)."""

from __future__ import annotations

import json
import os
import sqlite3
import subprocess
from pathlib import Path

import pytest
from fakeprovider import FakeClaude, claude_runs

from agentd import config, mcp_server, ownership_guard, providers, roles
from agentd.errors import OrchestratorError
from agentd.loadout import Loadout
from agentd.models import Agent, RunStatus
from agentd.ownership_guard import check_owned, refusal
from agentd.providers.base import Planning
from agentd.providers.claude import (
    agent_settings,
    loadout_flags,
    memory_hook,
    ownership,
    ownership_hook,
)
from agentd.runner import OWNERSHIP_NEEDS_HOOKS, OWNERSHIP_UNENFORCED
from agentd.service import Orchestrator

OWNED = ["src/api/", "docs/api.md"]


@pytest.fixture
def root(tmp_path: Path) -> Path:
    path = tmp_path / "worktree"
    (path / "src" / "api").mkdir(parents=True)
    (path / "src" / "web").mkdir(parents=True)
    (path / "docs").mkdir()
    return path


def call(path: object, tool: str = "Edit") -> dict:
    field = ownership_guard.PATH_FIELDS.get(tool, "file_path")
    return {"hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": {field: path}}


# -- the guard -----------------------------------------------------------------------------


def test_edits_inside_the_owned_paths_pass(root: Path) -> None:
    (root / "src" / "api" / "handler.py").write_text("x")

    for tool in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
        assert refusal(call(str(root / "src/api/handler.py"), tool), str(root), OWNED) is None
    assert refusal(call(str(root / "src/api/new/module.py")), str(root), OWNED) is None
    assert refusal(call(str(root / "docs/api.md"), "Write"), str(root), OWNED) is None


def test_an_edit_outside_them_is_refused_with_a_clear_reason(root: Path) -> None:
    target = str(root / "src/web/app.ts")

    reason = refusal(call(target), str(root), OWNED)

    assert reason is not None
    assert "Edit may only change your owned paths (src/api/, docs/api.md)" in reason
    assert f"{target} is outside them" in reason and "Ask your lead" in reason


@pytest.mark.parametrize(
    "target",
    [
        "{root}/src/apiary/x.py",  # a sibling that only starts like an owned directory
        "{root}/docs/api.md.bak",
        "{root}/src/api/../web/app.ts",  # `..` back out
        "{root}/README.md",
        "/etc/passwd",
        "src/api/x.py",  # relative: the CLI could place it anywhere
        "~/src/api/x.py",
        " {root}/src/api/x.py",  # surrounding whitespace
    ],
)
def test_paths_that_leave_or_dodge_the_owned_paths_are_refused(root: Path, target: str) -> None:
    assert refusal(call(target.format(root=root)), str(root), OWNED) is not None


def test_links_out_of_an_owned_path_are_refused(root: Path) -> None:
    (root / "src/web/app.ts").write_text("x")
    (root / "src/api/link.ts").symlink_to(root / "src/web/app.ts")
    (root / "src/api/dir").symlink_to(root / "src/web")
    os.link(root / "src/web/app.ts", root / "src/api/hard.ts")

    for name in ("link.ts", "dir/app.ts", "hard.ts"):
        assert refusal(call(str(root / "src/api" / name)), str(root), OWNED) is not None


@pytest.mark.parametrize(
    "payload",
    [
        None,
        [],
        {"hook_event_name": "PostToolUse", "tool_name": "Edit", "tool_input": {}},
        {"hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": {}},
        {"hook_event_name": "PreToolUse", "tool_name": "Edit", "tool_input": {}},
        {"hook_event_name": "PreToolUse", "tool_name": "Edit", "tool_input": {"file_path": 3}},
    ],
)
def test_malformed_calls_are_refused(root: Path, payload: object) -> None:
    assert refusal(payload, str(root), OWNED) is not None


@pytest.mark.parametrize(
    "paths", [[], [""], ["  "], ["/abs"], ["~/x"], [".."], ["../x"], ["a/../../x"], ["."]]
)
def test_owned_paths_must_name_something_inside_the_working_directory(paths: list) -> None:
    with pytest.raises(ValueError, match="owned path"):
        check_owned(paths)


def test_owned_paths_are_kept_in_order_without_duplicates() -> None:
    assert check_owned([" src/api/", "docs/api.md", "src/api/"]) == OWNED


@pytest.mark.parametrize(
    ("name", "allowed"),
    [
        ("fix-the-login-redirect.md", True),  # plan mode's own plan file
        ("lead-1a2b-plan-1.md", False),  # plan_guard's records: no agent changes them
        ("api-3c4d-plan-12.submitted.md", False),
        ("notes.txt", False),
        ("sub/plan.md", False),
        ("../escape.md", False),
    ],
)
def test_a_planning_turn_may_write_its_plan_file_and_nothing_else_there(
    root: Path, name: str, allowed: bool
) -> None:
    plans = root / ".agents/tasks/lead-1a2b/plans"
    target = str(plans / name)

    reason = refusal(call(target, "Write"), str(root), OWNED, str(plans))

    assert (reason is None) is allowed, reason
    assert refusal(call(target, "Write"), str(root), OWNED) is not None  # not planning


def test_a_plans_directory_must_be_absolute(root: Path) -> None:
    with pytest.raises(ValueError, match="not an absolute path"):
        refusal(call(str(root / "p/x.md"), "Write"), str(root), OWNED, "p")


def run_hook(stdin: str, root: Path, python: str | None = None) -> subprocess.CompletedProcess:
    """The hook command exactly as the CLI gets it, run through /bin/sh as the CLI does."""
    command = ownership_hook((str(root), OWNED))["hooks"][0]["command"]
    if python:
        command = command.replace(command.split(" ")[0], python, 1)
    return subprocess.run(
        ["/bin/sh", "-c", command], input=stdin, capture_output=True, text=True, check=False
    )


def test_the_hook_command_exits_0_inside_and_2_with_the_reason_otherwise(root: Path) -> None:
    allowed = run_hook(json.dumps(call(str(root / "src/api/x.py"))), root)
    refused = run_hook(json.dumps(call(str(root / "src/web/x.ts"))), root)
    garbage = run_hook("not json", root)
    no_python = run_hook(json.dumps(call(str(root / "src/api/x.py"))), root, "/nonexistent/py")

    assert allowed.returncode == 0 and not allowed.stderr
    assert refused.returncode == 2
    assert refused.stderr.startswith("Refused (file ownership): Edit may only change")
    assert garbage.returncode == 2 and "failed" in garbage.stderr
    assert no_python.returncode == 2  # fails closed when the guard cannot even start


# -- the settings generator ----------------------------------------------------------------


def settings_of(flags: list[str]) -> dict:
    return json.loads(flags[flags.index("--settings") + 1])


def test_the_generated_settings_are_valid_json_with_the_canary_and_the_guard(
    root: Path,
) -> None:
    flags = loadout_flags(Loadout(), Path("/c"), owned=(str(root), OWNED))

    settings = settings_of(flags)
    assert settings["hooks"]["SessionStart"][0]["hooks"][0]["command"] == "touch /c"
    (guard,) = settings["hooks"]["PreToolUse"]
    assert guard["matcher"] == "Write|Edit|MultiEdit|NotebookEdit"
    assert guard["hooks"][0]["command"].endswith(f"{root} src/api/ docs/api.md || exit 2")


def test_on_a_planning_turn_the_file_guards_get_the_plans_directory(root: Path) -> None:
    plans = root / ".agents/tasks/lead-1a2b/plans"
    planning = Planning("lead-1a2b", plans, "./.agents/tasks/lead-1a2b/plans", root / "r")
    memory = Loadout(tools=("Read",), memory=True)

    owned = settings_of(
        loadout_flags(Loadout(), Path("/c"), owned=(str(root), OWNED), planning=planning)
    )
    remembering = settings_of(loadout_flags(memory, Path("/c"), planning=planning))

    command = owned["hooks"]["PreToolUse"][0]["hooks"][0]["command"]
    assert f"ownership_guard.py --plans {plans} {root} src/api/" in command
    command = remembering["hooks"]["PreToolUse"][0]["hooks"][0]["command"]
    assert command.endswith(f"memory_guard.py --plans {plans} || exit 2")
    stdin = json.dumps(call(str(plans / "fix-the-login.md"), "Write"))
    done = subprocess.run(
        ["/bin/sh", "-c", owned["hooks"]["PreToolUse"][0]["hooks"][0]["command"]],
        input=stdin, capture_output=True, text=True, check=False,
    )  # fmt: skip
    assert done.returncode == 0, done.stderr


def test_the_generator_composes_guards() -> None:
    owned = ownership_hook(("/w", ["a/"]))

    settings = json.loads(json.dumps(agent_settings(Path("/c"), [memory_hook(), owned])))

    assert [len(group["hooks"]) for group in settings["hooks"]["PreToolUse"]] == [1, 1]
    assert "memory_guard.py" in settings["hooks"]["PreToolUse"][0]["hooks"][0]["command"]
    assert "ownership_guard.py" in settings["hooks"]["PreToolUse"][1]["hooks"][0]["command"]


def test_owned_paths_never_go_without_a_canary_and_memory_writes_stay_off() -> None:
    with pytest.raises(ValueError, match="canary"):
        loadout_flags(Loadout(), owned=("/w", ["a/"]))
    memory = Loadout(tools=("Read",), memory=True)

    flags = loadout_flags(memory, Path("/c"), owned=("/w", ["a/"]))

    assert flags[flags.index("--tools") + 1] == "Read"  # no Write/Edit behind two guards
    assert len(settings_of(flags)["hooks"]["PreToolUse"]) == 1


def test_an_agent_without_owned_paths_has_no_restriction() -> None:
    agent = Agent(id="w", project="p", name="w", role="worker", provider="claude", cwd="/w")

    assert ownership(agent) is None
    agent.owned_paths = json.dumps(["a/"])
    assert ownership(agent) == ("/w", ["a/", config.identity_path("w")])  # its own identity too


# -- spawning ------------------------------------------------------------------------------


@pytest.fixture
def claude(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeClaude as `claude`, here and in runners. Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    return project


def test_a_worker_sharing_its_leads_worktree_stores_its_owned_paths(
    orch: Orchestrator, claude: str
) -> None:
    lead = orch.create_agent(claude, role="lead", provider="claude")

    worker = orch.create_agent(
        claude, provider="claude", share_with=lead.id, owned_paths=["src/api/", "docs/api.md"]
    )

    stored = orch.agent(worker.id)
    assert stored.cwd == lead.cwd and json.loads(stored.owned_paths) == OWNED
    assert orch.agent(lead.id).owned_paths is None


def test_bad_owned_paths_and_a_provider_that_cannot_enforce_them_are_refused(
    orch: Orchestrator, claude: str
) -> None:
    with pytest.raises(OrchestratorError, match="relative"):
        orch.create_agent(claude, provider="claude", owned_paths=["/etc"])
    with pytest.raises(OrchestratorError, match="cannot enforce owned paths"):
        orch.create_agent(claude, provider="fake", owned_paths=["src/"])
    assert not orch.store.list_agents(claude)


def test_an_agent_with_owned_paths_never_moves_to_a_provider_that_cannot_enforce_them(
    orch: Orchestrator, claude: str
) -> None:
    worker = orch.create_agent(claude, provider="claude", owned_paths=["src/"])

    with pytest.raises(OrchestratorError, match="fake cannot enforce owned paths"):
        orch.set_provider(worker.id, "fake")
    assert orch.agent(worker.id).provider == "claude"
    free = orch.create_agent(claude, provider="claude")
    orch.set_provider(free.id, "fake")  # without owned paths a move is as before
    assert orch.agent(free.id).provider == "fake"


def test_the_mcp_tool_reads_a_comma_separated_list() -> None:
    assert mcp_server._owned("") is None
    assert mcp_server._owned("src/api/, docs/api.md") == ["src/api/", "docs/api.md"]
    assert mcp_server._owned(" , ") == []  # refused by create_agent, never "no restriction"


# -- the turn ------------------------------------------------------------------------------


def turn(orch: Orchestrator, agent_id: str, prompt: str):
    orch.send(agent_id, prompt)
    done, _ = orch.wait([agent_id], timeout=30)
    assert done, "agent did not finish in time"
    return orch.store.runs_of(agent_id)[-1]


def test_a_turn_with_owned_paths_runs_the_guard(orch: Orchestrator, claude: str) -> None:
    worker = orch.create_agent(claude, provider="claude", owned_paths=["src/api/"])

    run = turn(orch, worker.id, "hello")

    assert run.status is RunStatus.DONE, run.error
    (seen,) = claude_runs(config.run_dir(run.id))
    guard, _warning = settings_of(seen["argv"])["hooks"]["PreToolUse"]
    identity = config.identity_path(worker.id)
    assert guard["hooks"][0]["command"].endswith(f"{worker.cwd} src/api/ {identity} || exit 2")


def test_without_hooks_a_turn_with_owned_paths_fails_and_never_runs_unguarded(
    orch: Orchestrator, claude: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FAKE_HOOKS", "off")
    monkeypatch.setenv("ORCH_CANARY_SECONDS", "1")
    worker = orch.create_agent(claude, provider="claude", owned_paths=["src/api/"])

    run = turn(orch, worker.id, "hello")

    assert run.status is RunStatus.FAILED and run.error == OWNERSHIP_NEEDS_HOOKS
    launched = claude_runs(config.run_dir(run.id))
    assert all("prompt" not in seen for seen in launched)  # no prompt ever reached a CLI


def test_a_turn_on_a_provider_that_cannot_enforce_owned_paths_never_starts(
    orch: Orchestrator, claude: str
) -> None:
    """However the agent got there (a database edited by hand, older code moving it)."""
    worker = orch.create_agent(claude, provider="claude", owned_paths=["src/"])
    with sqlite3.connect(config.db_path()) as conn:
        conn.execute("UPDATE agents SET provider = 'fake' WHERE id = ?", (worker.id,))
    conn.close()

    run = turn(orch, worker.id, "TOUCH escaped.txt")

    assert run.status is RunStatus.FAILED
    assert run.error == OWNERSHIP_UNENFORCED.format(provider="fake")
    assert not (Path(worker.cwd) / "escaped.txt").exists()


# -- a role's owned paths ------------------------------------------------------------------


def write_role(name: str, owns: str, provider: str = "claude") -> None:
    config.user_roles_dir().mkdir(parents=True, exist_ok=True)
    text = f"---\nprovider: {provider}\nowns: {owns}\n---\nYou edit docs.\n"
    (config.user_roles_dir() / f"{name}.md").write_text(text)


def test_a_role_reads_its_owned_paths_from_the_frontmatter() -> None:
    write_role("docs-writer", "docs/, README.md")

    assert roles.load("docs-writer").owns == ["docs/", "README.md"]
    assert roles.load("worker").owns is None
    assert roles.load("curator").owns == [".knowledge/"]


def test_a_curator_may_edit_only_the_knowledge_base(
    orch: Orchestrator, claude: str, root: Path
) -> None:
    curator = orch.create_agent(claude, role="curator")

    owned = json.loads(orch.agent(curator.id).owned_paths)
    assert owned == [".knowledge/"]
    assert refusal(call(str(root / ".knowledge/decisions.md")), str(root), owned) is None
    reason = refusal(call(str(root / "src/api/handler.py")), str(root), owned)
    assert reason is not None and "owned paths (.knowledge/)" in reason


def test_a_curators_turn_runs_the_guard_on_the_knowledge_base(
    orch: Orchestrator, claude: str
) -> None:
    curator = orch.create_agent(claude, role="curator")

    run = turn(orch, curator.id, "hello")

    assert run.status is RunStatus.DONE, run.error
    (seen,) = claude_runs(config.run_dir(run.id))
    (guard,) = settings_of(seen["argv"])["hooks"]["PreToolUse"]
    identity = config.identity_path(curator.id)
    assert guard["hooks"][0]["command"].endswith(f"{curator.cwd} .knowledge/ {identity} || exit 2")


def test_a_spawn_may_narrow_a_roles_owned_paths_but_never_widen_them(
    orch: Orchestrator, claude: str
) -> None:
    write_role("docs-writer", "docs/, README.md")

    narrow = orch.create_agent(claude, role="docs-writer", owned_paths=["docs/api/", "./README.md"])

    assert json.loads(orch.agent(narrow.id).owned_paths) == ["docs/api/", "./README.md"]
    for wider in (["src/"], ["docs/", "src/x.py"], ["docs/../src/"], ["READMEs/"]):
        with pytest.raises(OrchestratorError, match="docs-writer role owns only docs/, README.md"):
            orch.create_agent(claude, role="docs-writer", owned_paths=wider)
    assert [a.id for a in orch.store.list_agents(claude)] == [narrow.id]


def test_the_agents_a_curator_starts_get_its_owned_paths_and_may_only_narrow_them(
    orch: Orchestrator, claude: str
) -> None:
    curator = orch.create_agent(claude, role="curator")

    helper = orch.create_agent(claude, provider="claude", parent_id=curator.id)
    assert json.loads(orch.agent(helper.id).owned_paths) == [".knowledge/"]
    with pytest.raises(OrchestratorError, match="the agents it starts may only narrow them"):
        orch.create_agent(claude, provider="claude", parent_id=curator.id, owned_paths=["src/"])
    with pytest.raises(OrchestratorError, match="fake cannot enforce owned paths"):
        orch.create_agent(claude, provider="fake", parent_id=curator.id)


def test_a_role_with_owned_paths_never_starts_on_a_provider_that_cannot_enforce_them(
    orch: Orchestrator, claude: str
) -> None:
    write_role("fake-writer", "docs/", provider="fake")

    with pytest.raises(OrchestratorError, match="fake cannot enforce owned paths"):
        orch.create_agent(claude, role="curator", provider="fake")
    with pytest.raises(OrchestratorError, match="fake cannot enforce owned paths"):
        orch.create_agent(claude, role="fake-writer")
    assert not orch.store.list_agents(claude)


def test_a_role_with_unusable_owned_paths_is_refused(orch: Orchestrator, claude: str) -> None:
    write_role("bad", "/etc")

    with pytest.raises(OrchestratorError, match="role 'bad'.*relative"):
        orch.create_agent(claude, role="bad")
