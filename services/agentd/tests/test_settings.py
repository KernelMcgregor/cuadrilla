from __future__ import annotations

import subprocess
from dataclasses import replace
from pathlib import Path

import pytest
from fakeprovider import FakeClaude, claude_runs
from starlette.testclient import TestClient
from test_interfaces import option
from typer.testing import CliRunner

from agentd import cli, config, providers, roles, settings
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
        {"value": "fake-small", "label": "fake-small", "vendor": None},
        {"value": "fake-large", "label": "fake-large", "vendor": None},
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

    assert listed["codex"]["models"] == [{"value": "gpt-x", "label": "gpt-x", "vendor": "openai"}]
    assert listed["claude"]["models_note"] is None
    mythos = {"value": "claude-mythos-5-1", "label": "Mythos 5.1", "vendor": "anthropic"}
    assert mythos in listed["claude"]["models"]
    assert listed["claude"]["models"][0] == {
        "value": "default",
        "label": "Claude Code default (now claude-mythos-5-2)",
        "vendor": "anthropic",
    }
    assert listed["fake"]["models"][0] == {
        "value": "fake-small",
        "label": "fake-small",
        "vendor": None,
    }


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
    assert listed["claude"]["models"][0] == {
        "value": "fable",
        "label": "fable",
        "vendor": "anthropic",
    }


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
    for name in ("codex", "opencode", "cursor", "gemini", "agy", "grok", "droid"):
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


def test_role_models_sit_between_the_agent_and_the_role_file(
    orch: Orchestrator, project: str
) -> None:
    orch.update_settings({"worker": {"fake": {"model": "tier", "effort": "low"}}})
    orch.update_settings(
        {settings.ROLE_MODELS: {"coder": {"fake": {"model": "global", "effort": "low"}}}}
    )
    orch.update_settings({settings.ROLE_MODELS: {"coder": {"fake": {"model": "here"}}}}, project)
    agent = orch.create_agent(project, worktree=False)
    explicit = orch.create_agent(project, worktree=False, model="mine")
    coder = roles.Role("coder", "Code.", model="file", effort="high", advisor="opus")
    other = roles.Role("other", "Other.", model="file")

    assert settings.resolve(orch.store, agent, coder) == {
        "model": "here",  # the project's role setting
        "effort": "low",  # the global role setting, over the role file's
        "advisor": "opus",  # no role setting names one: the role file's
    }
    assert settings.resolve(orch.store, explicit, coder)["model"] == "mine"
    assert settings.resolve(orch.store, agent, other)["model"] == "file"
    orch.store.set_settings(project, {})
    assert settings.resolve(orch.store, agent, coder)["model"] == "global"


def test_role_models_apply_per_provider_and_set_claudes_advisor(
    orch: Orchestrator, project: str
) -> None:
    orch.update_settings(
        {
            settings.ROLE_MODELS: {
                "coder": {"claude": {"model": "sonnet", "advisor": "opus"}, "fake": {}}
            }
        }
    )
    agent = orch.create_agent(project, worktree=False)
    claude_agent = replace(agent, provider="claude")
    coder = roles.Role("coder", "Code.", model="file")

    assert orch.settings()[settings.ROLE_MODELS] == {
        "coder": {"claude": {"model": "sonnet", "advisor": "opus"}}
    }
    assert settings.resolve(orch.store, agent, coder) == {
        "model": "file",
        "effort": None,
        "advisor": None,
    }
    assert settings.resolve(orch.store, claude_agent, coder) == {
        "model": "sonnet",
        "effort": None,
        "advisor": "opus",
    }


def test_a_tasks_workflow_role_wins_over_role_models(orch: Orchestrator, project: str) -> None:
    orch.update_settings(
        {settings.ROLE_MODELS: {"worker": {"claude": {"model": "haiku", "effort": "low"}}}}
    )
    agent = replace(orch.create_agent(project, worktree=False), provider="claude")
    from_workflow = roles.Role("worker", "Work.", model="sonnet", workflow="default")

    assert settings.resolve(orch.store, agent, from_workflow) == {
        "model": "sonnet",
        "effort": "low",  # the workflow names none: the role setting's
        "advisor": None,
    }


def test_invalid_role_models_are_rejected(orch: Orchestrator) -> None:
    for value, error in (
        ([], "role_models must be an object"),
        ({" ": {"fake": {"model": "m"}}}, "role names must be non-empty"),
        ({"coder": "sonnet"}, "role_models.coder must be an object of providers"),
        ({"coder": {"nope": {"model": "m"}}}, "nope"),
        ({"coder": {"fake": {"effort": "extreme"}}}, "role_models.coder/fake: fake has no effort"),
        ({"coder": {"fake": {"model": "-x"}}}, "role_models.coder/fake: model '-x'"),
        ({"coder": {"fake": {"advisor": "opus"}}}, "only Claude has an advisor"),
        ({"coder": {"claude": {"advisor": "two words"}}}, "advisor 'two words' must be one word"),
    ):
        with pytest.raises(OrchestratorError, match=error):
            orch.update_settings({settings.ROLE_MODELS: value})
    assert orch.settings() == {}


def test_role_models_are_kept_when_a_request_does_not_name_them(
    orch: Orchestrator, project: str
) -> None:
    per_role = {"coder": {"fake": {"model": "m"}}}
    orch.update_settings({settings.ROLE_MODELS: per_role})
    orch.update_settings({settings.ROLE_MODELS: per_role}, project)

    orch.update_settings({"worker": {"fake": {"model": "n"}}})
    orch.update_settings({"lead": {"fake": {"effort": "high"}}}, project)
    assert orch.settings()[settings.ROLE_MODELS] == per_role
    assert orch.settings(project)[settings.ROLE_MODELS] == per_role

    orch.update_settings({settings.ROLE_MODELS: {"coder": {"fake": {"model": ""}}}})
    assert settings.ROLE_MODELS not in orch.settings()


def test_an_unreadable_stored_role_models_value_is_ignored(
    orch: Orchestrator, project: str
) -> None:
    """A value written by another version must not fail every turn."""
    orch.store.set_settings("", {settings.ROLE_MODELS: {"coder": ["sonnet"], "other": 3}})
    agent = orch.create_agent(project, worktree=False)

    assert settings.resolve(orch.store, agent, roles.Role("coder", "Code.", model="f")) == {
        "model": "f",
        "effort": None,
        "advisor": None,
    }


def test_config_set_role_writes_role_models_and_show_lists_them(
    orch: Orchestrator, project: str
) -> None:
    runner = CliRunner()
    first = runner.invoke(
        cli.app,
        ["config", "set", "--role", "coder", "--provider", "claude", "--model", "sonnet",
         "--effort", "high", "--advisor", "opus"],
    )  # fmt: skip
    in_project = runner.invoke(
        cli.app,
        ["config", "set", "--role", "coder", "--provider", "fake", "--model", "m", "-p", project],
    )  # fmt: skip
    cleared = runner.invoke(cli.app, ["config", "set", "--role", "coder", "--advisor", ""])
    both = runner.invoke(cli.app, ["config", "set", "worker", "--role", "coder"])
    neither = runner.invoke(cli.app, ["config", "set", "--model", "m"])
    advisor_on_tier = runner.invoke(cli.app, ["config", "set", "worker", "--advisor", "opus"])

    assert first.exit_code == 0, first.output
    assert "coder" in first.output and "advisor=opus" in first.output
    assert in_project.exit_code == 0 and "coder" in in_project.output
    assert cleared.exit_code == 0
    assert orch.settings()[settings.ROLE_MODELS] == {
        "coder": {"claude": {"model": "sonnet", "effort": "high"}}
    }
    assert orch.settings(project)[settings.ROLE_MODELS] == {"coder": {"fake": {"model": "m"}}}
    assert both.exit_code == 1 and "a tier or --role, not both" in both.output
    assert neither.exit_code == 1 and "a tier or --role" in neither.output
    assert advisor_on_tier.exit_code == 1 and "--advisor needs --role" in advisor_on_tier.output


def test_the_settings_dialog_has_a_per_role_tab(orch: Orchestrator) -> None:
    script = (Path(settings.__file__).parent / "web" / "static" / "app.js").read_text()
    client = TestClient(app, base_url="http://localhost")

    state = client.get("/api/state").json()

    assert state["role_models_key"] == settings.ROLE_MODELS
    assert state["advisor_providers"] == [settings.ADVISOR_PROVIDER]
    assert "add('roles', roleModelsBox(" in script  # its behaviour: test_dashboard_providers.py


def test_one_switch_changes_and_the_other_settings_stay(orch: Orchestrator, project: str) -> None:
    orch.update_settings({"worker": {"fake": {"effort": "low"}}, "weekly_limit_usd": 40})
    client = TestClient(app, base_url="http://localhost")
    origin = {"origin": "http://localhost"}
    url = "/api/settings/switch"
    reply = client.post(url, json={"key": "keep_awake", "on": False}, headers=origin)
    assert reply.json() == {"key": "keep_awake", "on": False}
    assert orch.settings() == {
        "worker": {"fake": {"effort": "low"}}, "weekly_limit_usd": 40, "keep_awake": False,
    }  # fmt: skip
    for body in ({"key": "worker", "on": True}, {"key": "keep_awake"}, {"on": True}):
        assert client.post(url, json=body, headers=origin).status_code == 400
    assert orch.settings()["keep_awake"] is False
