from __future__ import annotations

import subprocess
from dataclasses import replace
from pathlib import Path

import pytest
from fakeprovider import FakeClaude, claude_runs
from starlette.testclient import TestClient
from test_interfaces import option

from agentd import config, providers, roles, settings
from agentd.models import Agent
from agentd.providers import RunContext, claude, codex, get
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app


def answer(orch: Orchestrator, agent_id: str) -> str:
    done, (view,) = orch.wait([agent_id], timeout=30)
    assert done
    return view["last_run"]["result"]


def test_each_tier_gets_its_own_model_and_effort(orch: Orchestrator, project: str) -> None:
    orch.update_settings(
        {
            "lead": {"fake": {"model": "fake-large", "effort": "high"}},
            "worker": {"fake": {"model": "fake-small", "effort": "low"}},
        }
    )
    lead = orch.lead(project)
    orch.send(lead.id, "WHOAMI")
    worker, _ = orch.spawn(project, "WHOAMI", worktree=False)
    tester, _ = orch.spawn(project, "WHOAMI", role="tester")

    assert answer(orch, lead.id) == "fake-large/high"
    assert answer(orch, worker.id) == "fake-small/low"
    assert answer(orch, tester.id) == "fake-small/low"


def test_project_overrides_global_and_an_explicit_value_overrides_both(
    orch: Orchestrator, project: str
) -> None:
    orch.update_settings({"worker": {"fake": {"model": "fake-small", "effort": "low"}}})
    orch.update_settings({"worker": {"fake": {"model": "fake-large"}}}, project)
    inherited, _ = orch.spawn(project, "WHOAMI", worktree=False)
    explicit, _ = orch.spawn(project, "WHOAMI", worktree=False, model="mine", effort="high")

    assert answer(orch, inherited.id) == "fake-large/low"
    assert answer(orch, explicit.id) == "mine/high"


def test_a_changed_setting_applies_to_an_existing_agents_next_turn(
    orch: Orchestrator, project: str
) -> None:
    agent, _ = orch.spawn(project, "WHOAMI", worktree=False)
    before = answer(orch, agent.id)
    orch.update_settings({"worker": {"fake": {"model": "fake-large"}}})
    orch.send(agent.id, "WHOAMI")

    assert (before, answer(orch, agent.id)) == ("None/None", "fake-large/None")
    assert orch.effective(agent) == {"model": "fake-large", "effort": None, "advisor": None}


def test_invalid_settings_are_rejected(orch: Orchestrator, project: str) -> None:
    with pytest.raises(OrchestratorError, match="no effort 'extreme'"):
        orch.update_settings({"worker": {"fake": {"effort": "extreme"}}})
    with pytest.raises(OrchestratorError, match="unknown tier"):
        orch.update_settings({"intern": {"fake": {"model": "x"}}})
    with pytest.raises(OrchestratorError, match="only be set globally"):
        orch.update_settings({"orchestrator": {"fake": {"model": "x"}}}, project)
    with pytest.raises(OrchestratorError, match="no effort 'extreme'"):
        orch.spawn(project, "task", effort="extreme")


def test_settings_over_the_api_and_cleared_values_are_dropped(
    orch: Orchestrator, project: str
) -> None:
    client = TestClient(app, base_url="http://localhost")
    origin = {"origin": "http://localhost"}
    data = {
        "worker": {"fake": {"model": "fake-small", "effort": ""}},
        "lead": {"fake": {"model": " "}},
    }

    saved = client.post("/api/settings", json={"data": data}, headers=origin)
    client.post(
        "/api/settings",
        json={"project": project, "data": {"lead": {"fake": {"effort": "high"}}}},
        headers=origin,
    )
    bad = client.post(
        "/api/settings", json={"data": {"worker": {"fake": {"effort": "extreme"}}}}, headers=origin
    )
    client.get("/api/providers")  # waits for the check; /api/state never does
    state = client.get("/api/state").json()

    assert saved.json() == {"worker": {"fake": {"model": "fake-small"}}}
    assert bad.status_code == 400
    assert state["settings"] == {
        "global": {"worker": {"fake": {"model": "fake-small"}}},
        "projects": {project: {"lead": {"fake": {"effort": "high"}}}},
    }
    fake = next(p for p in state["providers"] if p["name"] == "fake")
    assert fake["efforts"] == ["low", "high"] and fake["models_note"] is None
    assert fake["models"] == [
        {"value": "fake-small", "label": "fake-small"},
        {"value": "fake-large", "label": "fake-large"},
    ]


def test_state_lists_each_providers_models_as_values_and_labels(
    orch: Orchestrator, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = TestClient(app, base_url="http://localhost")
    catalog = '{"models":[{"slug":"gpt-x","visibility":"list"},{"slug":"h","visibility":"hide"}]}'
    monkeypatch.setattr(codex, "request_model_list", lambda: catalog)
    monkeypatch.setitem(providers.PROVIDERS, "codex", codex.CodexProvider())

    client.get("/api/providers")  # waits for the check; /api/state never does
    listed = {p["name"]: p for p in client.get("/api/state").json()["providers"]}

    assert listed["codex"]["models"] == [{"value": "gpt-x", "label": "gpt-x"}]
    assert listed["claude"]["models_note"] is None
    assert {"value": "claude-mythos-5-1", "label": "Mythos 5.1"} in listed["claude"]["models"]
    assert listed["claude"]["models"][0] == {
        "value": "default",
        "label": "Claude Code default (now claude-mythos-5-2)",
    }
    assert listed["fake"]["models"][0] == {"value": "fake-small", "label": "fake-small"}


def test_state_says_when_the_claude_list_is_the_fallback(
    orch: Orchestrator, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = TestClient(app, base_url="http://localhost")

    def timeout() -> str:
        raise subprocess.TimeoutExpired("claude", 20)

    monkeypatch.setattr(claude, "request_model_list", timeout)
    monkeypatch.setitem(providers.PROVIDERS, "claude", claude.ClaudeProvider())

    listed = {p["name"]: p for p in client.get("/api/providers").json()["providers"]}

    assert listed["claude"]["models_note"] == "model list unavailable: showing aliases"
    assert listed["claude"]["models"][0] == {"value": "fable", "label": "fable"}


def test_providers_pass_model_and_effort_to_their_cli(tmp_path: Path) -> None:
    agent = Agent(id="a", project="p", name="a", role="worker", provider="x", cwd="/w")
    ctx = RunContext(
        agent=agent, prompt="p", system_prompt="", scratch=tmp_path, model="m1", effort="high"
    )

    claude = get("claude").invocation(ctx).argv
    codex = get("codex").invocation(ctx).argv

    assert (
        claude[claude.index("--model") + 1] == "m1"
        and claude[claude.index("--effort") + 1] == "high"
    )
    assert codex[codex.index("-m") + 1] == "m1" and 'model_reasoning_effort="high"' in codex


def test_only_claude_gets_the_advisor(tmp_path: Path) -> None:
    agent = Agent(id="a", project="p", name="a", role="worker", provider="x", cwd="/w")
    ctx = RunContext(
        agent=agent,
        prompt="p",
        system_prompt="",
        scratch=tmp_path,
        model="m1",
        mcp_config=tmp_path / "mcp.json",
    )
    advised = replace(ctx, advisor="opus")

    with_advisor = get("claude").invocation(advised).argv

    assert with_advisor[with_advisor.index("--advisor") + 1] == "opus"
    assert "--advisor" not in get("claude").invocation(ctx).argv
    for name in ("codex", "opencode"):
        assert "opus" not in get(name).invocation(advised).argv, name


def test_view_shows_the_effective_model_and_effort_and_keeps_overrides_apart(
    orch: Orchestrator, project: str
) -> None:
    orch.update_settings({"worker": {"fake": {"model": "fake-small", "effort": "low"}}})
    orch.update_settings({"worker": {"fake": {"effort": "high"}}}, project)
    inherited = orch.create_agent(project, worktree=False)
    explicit = orch.create_agent(project, worktree=False, model="mine")
    lead = orch.lead(project)

    def picked(agent: Agent) -> tuple:
        view = orch.view(agent, detail=True)
        return view["model"], view["effort"], view["model_override"], view["effort_override"]

    assert picked(inherited) == ("fake-small", "high", None, None)
    assert picked(explicit) == ("mine", "high", "mine", None)
    assert picked(lead) == (None, None, None, None)
    assert (orch.view(inherited)["tokens"], orch.view(inherited)["cost_usd"]) == (None, 0)


def test_every_non_tier_key_is_validated_kept_when_not_named_and_in_the_dialog(
    orch: Orchestrator, project: str
) -> None:
    keys = (settings.ARCHIVE_AFTER, settings.COMPACT_AT, *settings.SWITCHES)
    dialog = {settings.ARCHIVE_AFTER: "12", settings.COMPACT_AT: "100k"}
    dialog |= {key: False for key in settings.SWITCHES}  # unchecked boxes
    orch.update_settings({"worker": {"fake": {"model": "m"}}, **dialog})
    orch.update_settings({settings.ARCHIVE_AFTER: "2", settings.COMPACT_AT: "50k"}, project)
    stored = {settings.ARCHIVE_AFTER: 12, settings.COMPACT_AT: 100_000}
    stored |= {key: False for key in settings.SWITCHES}
    assert {key: orch.settings()[key] for key in keys} == stored

    orch.update_settings({"worker": {"fake": {"model": "n"}}})  # a page without those fields
    orch.update_settings({"lead": {"fake": {"effort": "high"}}}, project)

    assert orch.settings() == {"worker": {"fake": {"model": "n"}}, **stored}
    assert orch.settings(project) == {
        "lead": {"fake": {"effort": "high"}},
        settings.ARCHIVE_AFTER: 2,
        settings.COMPACT_AT: 50_000,
    }
    for key in keys:
        with pytest.raises(OrchestratorError):
            orch.update_settings({key: "maybe"})
    for key in settings.SWITCHES:
        with pytest.raises(OrchestratorError, match="only be set globally"):
            orch.update_settings({key: True}, project)
    script = (Path(settings.__file__).parent / "web" / "static" / "app.js").read_text()
    assert all(f"key: '{key}'" in script for key in settings.SWITCHES)  # a box each


def test_a_roles_model_applies_only_to_its_providers_agents(
    orch: Orchestrator, project: str
) -> None:
    agent = orch.create_agent(project, worktree=False)
    on_claude = roles.Role("coder", "Code.", provider="claude", model="sonnet")
    anywhere = roles.Role("coder", "Code.", model="sonnet")

    assert settings.resolve(orch.store, agent, on_claude)["model"] is None
    assert settings.resolve(orch.store, agent, anywhere)["model"] == "sonnet"
    claude_agent = orch.agent(agent.id)
    claude_agent.provider = "claude"
    assert settings.resolve(orch.store, claude_agent, on_claude)["model"] == "sonnet"


def test_a_roles_model_effort_and_advisor_win_over_the_tier_settings(
    orch: Orchestrator, project: str
) -> None:
    orch.update_settings({"worker": {"fake": {"model": "fake-small", "effort": "low"}}})
    orch.update_settings({"worker": {"fake": {"model": "fake-large"}}}, project)
    agent = orch.create_agent(project, worktree=False)
    full = roles.Role("coder", "Code.", model="sonnet", effort="high", advisor="opus")
    model_only = roles.Role("coder", "Code.", model="sonnet")
    elsewhere = roles.Role("coder", "Code.", provider="claude", model="sonnet", advisor="opus")
    explicit = orch.create_agent(project, worktree=False, model="mine")

    assert settings.resolve(orch.store, agent, full) == {
        "model": "sonnet",
        "effort": "high",
        "advisor": "opus",
    }
    assert settings.resolve(orch.store, agent, model_only) == {
        "model": "sonnet",
        "effort": "low",  # the role names no effort: the tier's
        "advisor": None,
    }
    assert settings.resolve(orch.store, agent, elsewhere) == {
        "model": "fake-large",
        "effort": "low",
        "advisor": None,
    }
    assert settings.resolve(orch.store, explicit, full)["model"] == "mine"


def test_a_role_file_sets_the_model_and_the_advisor_on_claudes_command_line(
    orch: Orchestrator, project: str, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    orch.update_settings({"worker": {"claude": {"model": "haiku"}}})
    role_dir = repo / ".orch" / "roles"
    role_dir.mkdir(parents=True)
    (role_dir / "coder.md").write_text(
        "---\nprovider: claude\nmodel: sonnet\nadvisor: opus\n---\nCode.\n"
    )
    advised, advised_run = orch.spawn(project, "hi", role="coder", worktree=False)
    plain, plain_run = orch.spawn(project, "hi", provider="claude", worktree=False)
    orch.wait([advised.id, plain.id], timeout=60)

    (seen,) = claude_runs(config.run_dir(advised_run.id))
    (unadvised,) = claude_runs(config.run_dir(plain_run.id))

    assert (option(seen["argv"], "--model"), option(seen["argv"], "--advisor")) == (
        "sonnet",
        "opus",
    )
    assert option(unadvised["argv"], "--model") == "haiku"
    assert "--advisor" not in unadvised["argv"]
    assert orch.effective(orch.agent(advised.id))["advisor"] == "opus"


def test_the_default_roles_have_their_models_and_tools() -> None:
    def picked(name: str) -> tuple:
        role = roles.load(name)
        return role.provider, role.model, role.loadout.get("tools")

    assert picked("explorer") == ("claude", "haiku", "Bash,Read,Glob,Grep")
    assert picked("test-runner") == ("claude", "haiku", "Bash,Read,Glob,Grep")
    assert picked("reviewer") == ("claude", "sonnet", "Bash,Read,Glob,Grep")
    assert picked("curator") == ("claude", "sonnet", "Read,Edit,Write,Glob,Grep")
    assert ".knowledge/" in roles.load("curator").prompt
    assert not roles.load("explorer").worktree
    for name in ("worker", "lead", "tester", "planner", "orchestrator"):
        assert roles.load(name).model is None  # the tier settings decide, as before
