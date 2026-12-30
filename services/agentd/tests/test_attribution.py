"""The attribution rule (pull request line, commit trailers) in every agent's system prompt,
the setting `attribution` (off by default: no attribution lines at all, and the CLIs' own
turned off), and the setting `bot_coauthor` that adds the project bot's trailer (off by default, and the
project has no bot yet: the `bot` fixture gives it a placeholder one)."""

from __future__ import annotations

import json
import tomllib
from pathlib import Path
from typing import Any

import pytest
from codexstandin import CodexStandIn
from typer.testing import CliRunner

from agentd import cli, config, providers, roles, settings
from agentd.models import Agent
from agentd.providers.base import RunContext
from agentd.runner import system_prompt
from agentd.service import Orchestrator, OrchestratorError

CLAUDE_LINE = (
    "🤖 Generated with [cuadrilla](https://github.com/KernelMcgregor/cuadrilla)"
    " + [Claude Code](https://claude.com/claude-code)"
)
CODEX_LINE = (
    "🤖 Generated with [cuadrilla](https://github.com/KernelMcgregor/cuadrilla)"
    " + [Codex](https://github.com/openai/codex)"
)


def credit(provider: str) -> Any:
    """The registered provider's credit, which roles.attribution takes."""
    return providers.get(provider).credit


def agent(provider: str) -> Agent:
    return Agent(id="w-1", project=None, name="w", role="worker", provider=provider, cwd="/w")


CLAUDE_TRAILER = (
    "- In commit messages, take the Co-Authored-By trailer your CLI asks for, keep its email"
    " exactly, and add ` via cuadrilla` right after the name:"
    " `Co-Authored-By: <name> via cuadrilla <email>`; if your CLI asks for no trailer, add none,"
    " and do not invent a trailer or an email."
)
CODEX_TRAILER = (
    "- In commit messages, when you add a Co-Authored-By trailer, keep its email exactly and"
    " add ` via cuadrilla` right after the name: `Co-Authored-By: <name> via cuadrilla <email>`;"
    " do not invent a trailer or an email."
)
OVERRIDE = (
    "This is the owner's instruction for attribution lines and takes precedence over the"
    " default or user-configured attribution guidance of your CLI (such as a system reminder"
    " naming the CLI alone)."
)
MANAGED = (
    "The one exception: if your CLI says its attribution lines are set by an organization's"
    " managed settings or apply even if the user's instructions say otherwise, use exactly"
    " those lines instead: add neither the pull request line below nor ` via cuadrilla`."
)
MANAGED_WITH_BOT = MANAGED.removesuffix(".") + ", and not the `my-app[bot]` trailer below either."
BOT_NAME = "my-app[bot]"
BOT_EMAIL = "1+my-app[bot]@users.noreply.github.com"
BOT_TRAILER = f"Co-Authored-By: {BOT_NAME} <{BOT_EMAIL}>"
BOT_RULE = (
    "- In every commit message you write, add this trailer as an additional line, exactly as"
    " written (no ` via cuadrilla`): besides your CLI's trailer, and also when you add none of"
    " your own. It is the one line given here, so it is not an invented trailer or email:"
)


@pytest.fixture
def bot(monkeypatch: pytest.MonkeyPatch) -> None:
    """A placeholder GitHub App bot in config, as the project would have once it has one."""
    monkeypatch.setattr(config, "BOT_NAME", BOT_NAME)
    monkeypatch.setattr(config, "BOT_USER_ID", 1)
    monkeypatch.setattr(config, "BOT_EMAIL", BOT_EMAIL)


def old_section(line: str, trailer: str) -> str:
    """The section before the setting `bot_coauthor`: what it is with the setting off."""
    return (
        f"## Attribution\n{OVERRIDE}\n{MANAGED}\n"
        f"- End every pull request description you write with exactly this line:\n  {line}\n"
        f"{trailer}"
    )


def lines(text: str) -> list[str]:
    return [line.strip() for line in text.splitlines()]


@pytest.mark.parametrize(
    ("provider", "line", "trailer"),
    [("claude", CLAUDE_LINE, CLAUDE_TRAILER), ("codex", CODEX_LINE, CODEX_TRAILER)],
)
@pytest.mark.usefixtures("bot")
def test_every_agent_credits_cuadrilla_and_its_cli(provider: str, line: str, trailer: str) -> None:
    packaged = system_prompt(
        agent(provider), None, roles.load("worker"), attribution=True, bot_coauthor=True
    )
    custom_file = config.home() / "roles" / "worker.md"
    custom_file.parent.mkdir(parents=True)
    custom_file.write_text("---\ndescription: mine\n---\nDo it my way.\n")
    custom = system_prompt(
        agent(provider), None, roles.load("worker"), attribution=True, bot_coauthor=True
    )

    for prompt in (packaged, custom):
        assert line in lines(prompt)
        assert trailer in lines(prompt)
        assert OVERRIDE in lines(prompt)
        assert MANAGED_WITH_BOT in lines(prompt) and MANAGED not in lines(prompt)
        assert BOT_RULE in lines(prompt)
        assert f"\n  {BOT_TRAILER}\n" in prompt  # its own line, exactly as given
        assert "## Attribution" in lines(prompt)
        assert prompt.index("## Attribution") < prompt.index("## Context")
        section = prompt[prompt.index("## Attribution") : prompt.index("\n\n## Context")]
        assert section == roles.attribution(credit(provider), on=True, bot_coauthor=True)
        assert section == (
            old_section(line, trailer).replace(MANAGED, MANAGED_WITH_BOT)
            + f"\n{BOT_RULE}\n  {BOT_TRAILER}"
        )
    assert custom.startswith("Do it my way.")
    other = CODEX_LINE if line == CLAUDE_LINE else CLAUDE_LINE
    assert other not in packaged
    assert "Opus" not in packaged and "Sonnet" not in packaged  # no model name hard-coded


@pytest.mark.parametrize(
    ("provider", "line", "trailer"),
    [("claude", CLAUDE_LINE, CLAUDE_TRAILER), ("codex", CODEX_LINE, CODEX_TRAILER)],
)
@pytest.mark.parametrize("custom", [False, True])
def test_switched_off_the_section_is_the_one_from_before(
    provider: str, line: str, trailer: str, custom: bool
) -> None:
    if custom:
        custom_file = config.home() / "roles" / "worker.md"
        custom_file.parent.mkdir(parents=True)
        custom_file.write_text("Do it my way.\n")
    prompt = system_prompt(
        agent(provider), None, roles.load("worker"), attribution=True, bot_coauthor=False
    )

    assert roles.attribution(credit(provider), on=True, bot_coauthor=False) == old_section(
        line, trailer
    )
    section = prompt[prompt.index("## Attribution") : prompt.index("\n\n## Context")]
    assert section == old_section(line, trailer)
    assert "[bot]" not in prompt and "noreply.github.com" not in prompt


@pytest.mark.usefixtures("bot")
@pytest.mark.parametrize("bot_coauthor", [True, False])
def test_a_provider_without_a_credit_gets_no_rule(bot_coauthor: bool) -> None:
    prompt = system_prompt(
        agent("fake"), None, roles.load("worker"), attribution=True, bot_coauthor=bot_coauthor
    )
    assert "## Attribution" not in prompt and "Generated with" not in prompt
    assert BOT_NAME not in prompt


@pytest.mark.parametrize("bot_coauthor", [True, False])
def test_an_unregistered_provider_gets_no_rule(bot_coauthor: bool) -> None:
    prompt = system_prompt(
        agent("gone"), None, roles.load("worker"), attribution=True, bot_coauthor=bot_coauthor
    )
    assert "## Attribution" not in prompt and "Generated with" not in prompt
    assert roles.attribution(None, on=True, bot_coauthor=bot_coauthor) == ""


def test_a_plugin_with_a_credit_gets_its_rule(monkeypatch: pytest.MonkeyPatch) -> None:
    """The rule follows the provider's `credit`, under any name."""
    monkeypatch.setitem(providers.PROVIDERS, "my-cli", CodexStandIn())

    prompt = system_prompt(
        agent("my-cli"), None, roles.load("worker"), attribution=True, bot_coauthor=False
    )

    section = prompt[prompt.index("## Attribution") : prompt.index("\n\n## Context")]
    assert section == old_section(CODEX_LINE, CODEX_TRAILER)


@pytest.mark.parametrize(
    ("provider", "line", "trailer"),
    [("claude", CLAUDE_LINE, CLAUDE_TRAILER), ("codex", CODEX_LINE, CODEX_TRAILER)],
)
def test_without_a_bot_switched_on_adds_no_trailer(provider: str, line: str, trailer: str) -> None:
    """The project has no GitHub App yet, and credits no one else's (upstream's) bot."""
    assert config.BOT_NAME is None and config.BOT_USER_ID is None and config.BOT_EMAIL is None
    assert roles.bot_trailer() is None

    prompt = system_prompt(
        agent(provider), None, roles.load("worker"), attribution=True, bot_coauthor=True
    )

    assert roles.attribution(credit(provider), on=True, bot_coauthor=True) == old_section(
        line, trailer
    )
    section = prompt[prompt.index("## Attribution") : prompt.index("\n\n## Context")]
    assert section == old_section(line, trailer)
    assert "[bot]" not in prompt and "noreply.github.com" not in prompt
    assert "spartito" not in prompt.lower()


@pytest.mark.usefixtures("bot")
def test_the_bot_trailer_comes_from_config() -> None:
    assert roles.bot_trailer() == BOT_TRAILER
    section = roles.attribution(credit("codex"), on=True, bot_coauthor=True)
    assert section.endswith(f"\n  {BOT_TRAILER}")
    assert MANAGED_WITH_BOT in lines(section)


def test_the_project_url_is_openfleets_and_the_homepage() -> None:
    assert config.PROJECT_URL == "https://github.com/KernelMcgregor/cuadrilla"
    pyproject = Path(__file__).resolve().parent.parent / "pyproject.toml"
    urls = tomllib.loads(pyproject.read_text())["project"]["urls"]
    assert urls["Homepage"] == config.PROJECT_URL
    assert all(url.startswith(config.PROJECT_URL) for url in urls.values())


def chat_prompt(monkeypatch: pytest.MonkeyPatch) -> str:
    argv = chat_argv(monkeypatch)
    return argv[argv.index("--append-system-prompt") + 1]


def chat_argv(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    calls: list[list[str]] = []
    monkeypatch.setattr(cli.shutil, "which", lambda name, path=None: f"/bin/{name}")
    monkeypatch.setattr(cli.os, "execvpe", lambda file, argv, env: calls.append(argv))

    result = CliRunner().invoke(cli.app, ["chat", "--here"])

    assert result.exit_code == 0
    (argv,) = calls
    return argv


@pytest.mark.usefixtures("bot")
@pytest.mark.parametrize("custom", [False, True])
def test_the_orchestrator_session_gets_the_rule(
    orch: Orchestrator, monkeypatch: pytest.MonkeyPatch, custom: bool
) -> None:
    orch.update_settings({settings.ATTRIBUTION: True, settings.BOT_COAUTHOR: True})
    if custom:
        custom_file = config.home() / "roles" / "orchestrator.md"
        custom_file.parent.mkdir(parents=True)
        custom_file.write_text("Steer it my way.\n")
    prompt = chat_prompt(monkeypatch)

    role = roles.load("orchestrator").prompt
    assert role.startswith("Steer it my way.") == custom
    rule = roles.attribution(credit("claude"), on=True, bot_coauthor=True)
    assert prompt == f"{role}\n\n{cli.CHAT_NOTE}\n\n{rule}"  # the session's note before it
    assert CLAUDE_LINE in lines(prompt)
    assert CLAUDE_TRAILER in lines(prompt)
    assert OVERRIDE in lines(prompt)
    assert MANAGED_WITH_BOT in lines(prompt)
    assert BOT_RULE in lines(prompt)
    assert prompt.endswith(f"\n  {BOT_TRAILER}")


@pytest.mark.usefixtures("bot")
@pytest.mark.parametrize("value", [None, False])
def test_the_orchestrator_session_without_the_bot_trailer(
    orch: Orchestrator, monkeypatch: pytest.MonkeyPatch, value: bool | None
) -> None:
    bot_setting = {} if value is None else {settings.BOT_COAUTHOR: value}
    orch.update_settings({settings.ATTRIBUTION: True, **bot_setting})
    prompt = chat_prompt(monkeypatch)

    role = roles.load("orchestrator").prompt
    assert prompt == f"{role}\n\n{cli.CHAT_NOTE}\n\n{old_section(CLAUDE_LINE, CLAUDE_TRAILER)}"


# -- the setting -------------------------------------------------------------


def test_the_setting_is_global_off_by_default_and_kept(orch: Orchestrator) -> None:
    key = settings.BOT_COAUTHOR
    orch.update_settings({settings.ATTRIBUTION: True})  # it counts only with attribution on
    assert not settings.bot_coauthor(orch.store) and key not in orch.settings()
    shown = CliRunner().invoke(cli.app, ["config", "show"])
    assert "bot co-author trailer in agents' commits: off (default)" in shown.output

    result = CliRunner().invoke(cli.app, ["config", "bot-coauthor", "on"])
    assert result.exit_code == 0
    assert "bot co-author trailer in agents' commits: on (no bot yet: no trailer)" in result.output
    assert orch.settings()[key] is True and settings.bot_coauthor(orch.store)
    assert settings.bot_coauthor(Orchestrator().store)  # kept in the database
    orch.update_settings({"worker": {}})  # the settings dialog of a project-less save
    assert orch.settings()[key] is True
    with pytest.raises(OrchestratorError, match="must be on or off"):
        orch.update_settings({key: "maybe"})

    result = CliRunner().invoke(cli.app, ["config", "bot-coauthor", "off"])
    assert result.exit_code == 0 and orch.settings()[key] is False
    assert "bot co-author trailer in agents' commits: off" in result.output
    assert "commits: off (default)" not in result.output
    assert not settings.bot_coauthor(orch.store)
    CliRunner().invoke(cli.app, ["config", "bot-coauthor", ""])
    assert key not in orch.settings() and not settings.bot_coauthor(orch.store)


@pytest.mark.usefixtures("bot")
def test_with_a_bot_the_setting_on_is_shown_plainly(orch: Orchestrator) -> None:
    orch.update_settings({settings.ATTRIBUTION: True})
    result = CliRunner().invoke(cli.app, ["config", "bot-coauthor", "on"])
    assert "bot co-author trailer in agents' commits: on\n" in result.output


def test_an_unreadable_value_counts_as_off(orch: Orchestrator) -> None:
    orch.store.set_settings(settings.GLOBAL, {settings.BOT_COAUTHOR: "maybe"})
    assert not settings.bot_coauthor(orch.store)


def test_the_setting_cannot_be_set_per_project(orch: Orchestrator, project: str) -> None:
    with pytest.raises(OrchestratorError, match="can only be set globally"):
        orch.update_settings({settings.BOT_COAUTHOR: False}, project)


def turn_system_prompt(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """The system prompt a real turn's provider receives, for a `codex` agent: the fake
    provider with Codex's credit stands in for Codex (in the runner too), so the attribution
    rule stays Codex's."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,codex=codexstandin:CodexStandIn"
    )
    monkeypatch.setitem(providers.PROVIDERS, "codex", CodexStandIn())
    agent, run = orch.spawn(project, "hello", worktree=False, provider="codex")
    done, _ = orch.wait([agent.id], timeout=30)
    assert done, "agent did not finish in time"
    return json.loads((config.run_dir(run.id) / "ctx.json").read_text())["system_prompt"]


@pytest.mark.parametrize("value", [None, "on", "off"])
def test_a_turn_gets_no_bot_trailer(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch, value: str | None
) -> None:
    """Off by default, and on adds nothing without a bot (the runner's process reads config,
    so the `bot` fixture cannot reach it)."""
    orch.update_settings({settings.ATTRIBUTION: True})
    if value is not None:
        result = CliRunner().invoke(cli.app, ["config", "bot-coauthor", value])
        assert result.exit_code == 0
    prompt = turn_system_prompt(orch, project, monkeypatch)

    section = old_section(CODEX_LINE, CODEX_TRAILER)
    assert f"\n\n{section}\n\n## Context\n" in prompt
    assert "[bot]" not in prompt and "noreply.github.com" not in prompt


# -- attribution off (the default) -------------------------------------------


@pytest.mark.usefixtures("bot")
@pytest.mark.parametrize("provider", ["claude", "codex", "opencode", "fake", "gone"])
def test_off_every_agent_is_told_to_add_no_lines(provider: str) -> None:
    prompt = system_prompt(agent(provider), None, roles.load("worker"), bot_coauthor=True)

    section = prompt[prompt.index("## Attribution") : prompt.index("\n\n## Context")]
    assert section == roles.NO_ATTRIBUTION
    assert "add no trailer" in section and "no Co-Authored-By trailer" in section
    assert "set by an organization's managed settings" in section  # which still win
    assert "🤖" not in prompt and "via cuadrilla" not in prompt and BOT_NAME not in prompt


def context(tmp_path: Path, provider: str, attribution: bool) -> RunContext:
    return RunContext(
        agent=agent(provider),
        prompt="do it",
        system_prompt="ROLE",
        scratch=tmp_path,
        attribution=attribution,
    )


CLAUDE_OFF = {"commit": "", "pr": "", "sessionUrl": False}


def test_off_claude_codes_own_attribution_is_off(tmp_path: Path) -> None:
    def given(attribution: bool) -> dict[str, Any]:
        argv = providers.get("claude").invocation(context(tmp_path, "claude", attribution)).argv
        return json.loads(argv[argv.index("--settings") + 1])

    off, on = given(False), given(True)
    assert off.pop("attribution") == CLAUDE_OFF
    assert off == on  # the turn's other settings stay


def test_off_cursors_own_attribution_is_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = tmp_path / "user-cursor"
    user.mkdir()
    own = {"attributeCommitsToAgent": True, "attributePRsToAgent": True}
    (user / "cli-config.json").write_text(json.dumps({"attribution": own}))
    monkeypatch.setenv("CURSOR_CONFIG_DIR", str(user))

    def given(attribution: bool) -> dict[str, Any]:
        built = providers.get("cursor").invocation(context(tmp_path, "cursor", attribution))
        (text,) = (t for p, t in built.private_files.items() if p.name == "cli-config.json")
        return json.loads(text)["attribution"]

    assert given(False) == {"attributeCommitsToAgent": False, "attributePRsToAgent": False}
    assert given(True) == own


def test_off_droids_own_trailer_is_off(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FACTORY_HOME_OVERRIDE", str(tmp_path / "user-droid"))
    built = providers.get("droid").invocation(context(tmp_path, "droid", False))
    path = Path(built.argv[built.argv.index("--settings") + 1])
    assert json.loads(built.private_files[path]) == {"includeCoAuthoredByDroid": False}
    on = providers.get("droid").invocation(context(tmp_path, "droid", True))
    assert "--settings" not in on.argv


@pytest.mark.parametrize("value", [None, True])
def test_the_orchestrator_session_follows_the_setting(
    orch: Orchestrator, monkeypatch: pytest.MonkeyPatch, value: bool | None
) -> None:
    if value:
        orch.update_settings({settings.ATTRIBUTION: value})
    argv = chat_argv(monkeypatch)
    prompt = argv[argv.index("--append-system-prompt") + 1]
    given = json.loads(argv[argv.index("--settings") + 1]) if "--settings" in argv else {}
    assert given.get("attribution") == (None if value else CLAUDE_OFF)
    assert prompt.endswith(roles.NO_ATTRIBUTION) != bool(value)


@pytest.mark.parametrize("value", [None, "on"])
def test_a_turn_follows_the_setting(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch, value: str | None
) -> None:
    if value is not None:
        assert CliRunner().invoke(cli.app, ["config", "attribution", value]).exit_code == 0
    prompt = turn_system_prompt(orch, project, monkeypatch)
    section = roles.NO_ATTRIBUTION if value is None else old_section(CODEX_LINE, CODEX_TRAILER)
    assert f"\n\n{section}\n\n## Context\n" in prompt


def test_attribution_is_off_by_default_and_a_database_keeps_its_value(orch: Orchestrator) -> None:
    key = settings.ATTRIBUTION
    line = "attribution lines in agents' commits and pull requests:"
    # A database from before the setting: the bot's value is kept, and attribution is off.
    orch.store.set_settings(settings.GLOBAL, {settings.BOT_COAUTHOR: True})
    assert not settings.attribution(orch.store) and settings.bot_coauthor(orch.store)
    shown = CliRunner().invoke(cli.app, ["config", "show"]).output
    assert f"{line} off (default)" in shown
    assert "commits: on (attribution is off: no trailer)" in shown

    result = CliRunner().invoke(cli.app, ["config", "attribution", "on"])
    assert result.exit_code == 0 and f"{line} on\n" in result.output
    assert settings.attribution(Orchestrator().store)  # kept in the database
    assert orch.settings()[settings.BOT_COAUTHOR] is True
    CliRunner().invoke(cli.app, ["config", "attribution", ""])
    assert key not in orch.settings() and not settings.attribution(orch.store)
    orch.store.set_settings(settings.GLOBAL, {key: "maybe"})  # unreadable: off
    assert not settings.attribution(orch.store)


def test_attribution_cannot_be_set_per_project(orch: Orchestrator, project: str) -> None:
    with pytest.raises(OrchestratorError, match="can only be set globally"):
        orch.update_settings({settings.ATTRIBUTION: True}, project)
