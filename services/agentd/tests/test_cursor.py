"""The Cursor provider (providers/cursor.py): its command line, the agent's own configuration
folder, the `orch` MCP server as a local plugin, the stream, the model list, the availability
check and a team that turned headless mode off; and turns through the runner on the fake CLI
(tests/fakecli/cursor.py). No real `cursor-agent` runs."""

from __future__ import annotations

import json
import sys
from dataclasses import replace
from pathlib import Path

import pytest
from conftest import CURSOR_MODELS, REAL_PROBE
from fakecli import ENGINE
from fakecli import cursor as cursor_dialect
from fakeprovider import FakeCursor, cursor_runs

from agentd import config, providers
from agentd.core import availability
from agentd.errors import OrchestratorError
from agentd.models import Agent, RunStatus
from agentd.providers import McpServer, RunContext, cursor, kit
from agentd.providers.cursor import CursorProvider

# The real lookup; conftest replaces the module attribute with a recorded answer.
REAL_REQUEST_MODEL_LIST = cursor.request_model_list
AGENT_ID = "fix-login-3f2a"
OWN = McpServer(command="python", args=["-m", "agentd.mcp_server"], env={"A": "1"})


@pytest.fixture
def user_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The user's own Cursor configuration folder, with settings in it."""
    path = tmp_path / "user-cursor"
    path.mkdir()
    settings = {
        "version": 1,
        "approvalMode": "unrestricted",
        "permissions": {"allow": ["Shell(ls)"], "deny": ["Shell(rm)"]},
    }
    (path / "cli-config.json").write_text(json.dumps(settings))
    monkeypatch.setenv("CURSOR_CONFIG_DIR", str(path))
    return path


def context(tmp_path: Path, prompt: str = "do it", **agent_fields) -> RunContext:
    agent = Agent(
        id=AGENT_ID,
        project="my-app",
        name="a",
        role="worker",
        provider="cursor",
        cwd="/w",
        **agent_fields,
    )
    return RunContext(agent=agent, prompt=prompt, system_prompt="ROLE", scratch=tmp_path)


def option(argv: list[str], name: str) -> str | None:
    return argv[argv.index(name) + 1] if name in argv else None


def written_config(invocation) -> dict:
    (text,) = [
        text for path, text in invocation.private_files.items() if path.name == "cli-config.json"
    ]
    return json.loads(text)


# -- the command line ---------------------------------------------------------------------------


def test_a_first_turn_runs_print_mode_with_the_role_and_prompt_in_argv(
    tmp_path: Path, user_dir: Path
) -> None:
    built = CursorProvider().invocation(context(tmp_path))

    assert built.argv[:4] == ["cursor-agent", "-p", "--output-format", "stream-json"]
    assert "--trust" in built.argv and option(built.argv, "--sandbox") == "enabled"
    assert "--resume" not in built.argv and "--force" not in built.argv
    assert built.argv[-2:] == ["--", "ROLE\n\n---\n\ndo it"] and built.stdin == ""


def test_a_resumed_turn_takes_the_chat_model_effort_and_force(
    tmp_path: Path, user_dir: Path
) -> None:
    ctx = context(tmp_path, session_id="chat-1", permission="force")
    ctx.model, ctx.effort, ctx.writable_dirs = "gpt-5", "high", ["/src/.git"]

    built = CursorProvider().invocation(ctx)

    assert option(built.argv, "--resume") == "chat-1"
    assert option(built.argv, "--model") == "gpt-5[effort=high]"
    assert option(built.argv, "--add-dir") == "/src/.git"
    assert "--force" in built.argv and "--sandbox" not in built.argv
    assert built.argv[-1] == "do it"


@pytest.mark.parametrize(
    ("model", "effort", "expected"),
    [
        ("gpt-5", None, "gpt-5"),
        ("opus[context=1m]", "high", "opus[context=1m,effort=high]"),
        ("opus[effort=low]", "high", "opus[effort=low]"),
        (None, None, None),
    ],
)
def test_the_effort_is_a_parameter_of_the_model(
    model: str | None, effort: str | None, expected: str | None
) -> None:
    assert cursor.model_argument(model, effort, []) == expected


def test_an_effort_without_a_model_is_ignored_with_a_note(tmp_path: Path, user_dir: Path) -> None:
    ctx = context(tmp_path)
    ctx.effort = "high"

    built = CursorProvider().invocation(ctx)

    assert "--model" not in built.argv
    assert built.notes == ["effort high is ignored: Cursor needs a model for an effort"]


@pytest.mark.parametrize("prompt", ["login", "x " * cursor.MAX_ARGV_PROMPT])
def test_a_prompt_argv_cannot_carry_goes_to_stdin(
    tmp_path: Path, user_dir: Path, prompt: str
) -> None:
    """A single word could name a subcommand; Linux limits the size of one argument."""
    built = CursorProvider().invocation(context(tmp_path, prompt, session_id="chat-1"))

    assert "--" not in built.argv and built.stdin == prompt


def test_another_permission_mode_is_refused(tmp_path: Path, user_dir: Path) -> None:
    with pytest.raises(ValueError, match="default or force, not 'auto'"):
        CursorProvider().invocation(context(tmp_path, permission="auto"))


def test_the_answer_schema_is_asked_for_in_the_prompt(tmp_path: Path, user_dir: Path) -> None:
    ctx = context(tmp_path)
    ctx.output_schema = {"type": "object"}
    provider = CursorProvider()

    built = provider.invocation(ctx)
    stream = provider.stream()
    stream.feed(json.dumps(cursor_dialect.Dialect([]).message("assistant", '{"ok": true}')))
    (event,) = stream.feed('{"type": "result", "is_error": false, "result": "x"}')

    assert kit.SCHEMA_ASK in built.argv[-1]
    assert event.structured == {"ok": True}


def test_the_attach_command_opens_the_chat(tmp_path: Path) -> None:
    agent = context(tmp_path, session_id="chat-1").agent
    assert CursorProvider().attach_command(agent) == ["cursor-agent", "--resume", "chat-1"]


# -- the agent's configuration folder and the orch server ---------------------------------------


def test_the_agent_gets_its_own_settings_on_top_of_the_users(
    tmp_path: Path, user_dir: Path
) -> None:
    before = (user_dir / "cli-config.json").read_text()

    built = CursorProvider().invocation(context(tmp_path))

    home = Path(built.env["CURSOR_CONFIG_DIR"])
    assert home == config.agent_files_dir(AGENT_ID) / cursor.CONFIG_HOME
    settings = written_config(built)
    # Run Everything in the user's own settings must not lift the turn's sandbox.
    assert settings["approvalMode"] == "allowlist"
    assert settings["permissions"] == {"allow": ["Shell(ls)"], "deny": ["Shell(rm)"]}
    assert (home / "chats").resolve() == (user_dir / "chats").resolve()  # for `attach`
    assert (user_dir / "cli-config.json").read_text() == before


@pytest.mark.parametrize("text", [None, "{broken", "[]", '{"permissions": []}'])
def test_unusable_user_settings_are_left_out(
    tmp_path: Path, user_dir: Path, text: str | None
) -> None:
    path = user_dir / "cli-config.json"
    path.unlink() if text is None else path.write_text(text)
    ctx = context(tmp_path)
    ctx.mcp = OWN

    settings = written_config(CursorProvider().invocation(ctx))

    assert settings["version"] == 1 and len(settings["permissions"]["allow"]) > 0


@pytest.mark.parametrize("lead", [True, False])
def test_the_orch_server_comes_as_a_plugin_with_its_tools_allowed(
    tmp_path: Path, user_dir: Path, lead: bool
) -> None:
    ctx = replace(context(tmp_path), mcp=OWN, lead=lead)

    built = CursorProvider().invocation(ctx)

    plugin = Path(option(built.argv, "--plugin-dir"))
    manifest = json.loads((plugin / ".cursor-plugin" / "plugin.json").read_text())
    assert manifest["name"] == cursor.PLUGIN
    server = json.loads(built.private_files[plugin / ".mcp.json"])["mcpServers"]["orch"]
    assert (server["command"], server["args"]) == (OWN.command, OWN.args)
    # A sub-agent the server starts finds the user's folder, not this agent's.
    assert server["env"] == {"A": "1", cursor.USER_DIR_ENV: str(user_dir)}
    allowed = written_config(built)["permissions"]["allow"]
    tools = ["*"] if lead else list(kit.MESSAGING_TOOLS)
    for name in tools:
        assert f"Mcp({cursor.PLUGIN_SERVER}:{name})" in allowed
    assert (f"Mcp({cursor.PLUGIN_SERVER}:*)" in allowed) is lead
    assert "--approve-mcps" not in built.argv  # it would approve the project's servers too


def test_a_nested_turn_starts_from_the_users_folder(
    tmp_path: Path, user_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("CURSOR_CONFIG_DIR", str(tmp_path / "a-leads-own"))
    monkeypatch.setenv(cursor.USER_DIR_ENV, str(user_dir))

    assert cursor.user_config_dir() == user_dir


# -- the stream ---------------------------------------------------------------------------------


def test_the_stream_becomes_events() -> None:
    stream = cursor.Stream()
    line = cursor_dialect.Dialect([]).line
    failed = {"shellToolCall": {"args": {"command": "ls"}, "result": {"error": {"error": "no"}}}}
    call = {"mcpToolCall": {"args": {"providerIdentifier": "p", "toolName": "t", "args": {}}}}
    fed = [
        line("system", subtype="init", model="Auto"),
        line("user", message={"content": [{"type": "text", "text": "the prompt"}]}),
        line("thinking", subtype="delta", text="hm"),
        line("tool_call", subtype="started", tool_call=failed),
        line("tool_call", subtype="completed", tool_call=failed),
        line("tool_call", subtype="started", tool_call=call),
        line("connection", subtype="reconnecting", attempt=2),
        line("connection", subtype="reconnected"),
        line("error", message="quota"),
    ]

    events = [event for data in fed for event in stream.feed(json.dumps(data))]

    assert [(e.kind, e.text) for e in events] == [
        ("session", ""),
        ("tool", 'shell {"command": "ls"}'),
        ("tool_result", "error: no"),
        ("tool", "p.t {}"),
        ("info", "connection lost, reconnecting (attempt 2)"),
        ("error", "quota"),
    ]
    assert (events[0].session_id, events[0].model) == (cursor_dialect.SESSION, "Auto")


def test_the_result_is_the_last_text_not_all_of_them_run_together() -> None:
    stream = cursor.Stream()
    said = cursor_dialect.Dialect([]).message
    for text in ("Looking.", "Done."):
        stream.feed(json.dumps(said("assistant", text)))

    (event,) = stream.feed('{"type": "result", "is_error": false, "result": "Looking.Done."}')

    assert (event.kind, event.text, event.is_error) == ("result", "Done.", False)
    assert event.usage is None and event.cost_usd is None


# -- models, version and login ------------------------------------------------------------------


@pytest.fixture
def fake_on_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The fake CLI as `cursor-agent`, alone on PATH."""
    folder = tmp_path / "bin"
    folder.mkdir()
    script = folder / "cursor-agent"
    script.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{ENGINE}" cursor "$@"\n')
    script.chmod(0o755)
    monkeypatch.setenv("PATH", str(folder))
    for name in ("CURSOR_API_KEY", "CURSOR_AUTH_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    return script


def test_the_model_list_is_ids_with_their_names(fake_on_path: Path) -> None:
    listed = cursor.parse_model_list(REAL_REQUEST_MODEL_LIST())

    assert listed == [("auto", "Auto"), ("gpt-5", "GPT-5")]
    assert cursor.parse_model_list(CURSOR_MODELS) == listed
    assert cursor.parse_model_list("No models available for this account.") == []


@pytest.mark.parametrize(
    ("version", "login", "status", "reason"),
    [
        (None, None, "available", "logged in"),
        (None, '{"isAuthenticated": false}', "not_logged_in", "not logged in"),
        (None, "not json", "available", "login not checked"),
        ("2.0.15", None, "not_installed", "version 2.0.15 is older than 2026.1"),  # grok's CLI
    ],
)
def test_the_check_reads_the_version_and_the_login(
    fake_on_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    version: str | None,
    login: str | None,
    status: str,
    reason: str,
) -> None:
    if version:
        monkeypatch.setenv("FAKE_CURSOR_VERSION", version)
    if login:
        monkeypatch.setenv("FAKE_CURSOR_STATUS", login)

    found = REAL_PROBE(CursorProvider())

    assert found.status == status and reason in found.reason


def test_an_api_key_may_stand_in_for_a_login(
    fake_on_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FAKE_CURSOR_STATUS", '{"isAuthenticated": false}')
    monkeypatch.setenv("CURSOR_API_KEY", "placeholder")

    found = REAL_PROBE(CursorProvider())

    assert found.status == "unknown" and "CURSOR_API_KEY is set" in found.reason


# -- turns through the runner on the fake CLI ---------------------------------------------------


@pytest.fixture
def cursor_turns(orch, project: str, user_dir: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeCursor as `cursor`, here and in runners. Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,cursor=fakeprovider:FakeCursor"
    )
    monkeypatch.setitem(providers.PROVIDERS, "cursor", FakeCursor())
    return project


def finished(orch, agent_id: str) -> None:
    idle, _ = orch.wait([agent_id], timeout=60)
    assert idle


def test_a_turn_and_its_resumed_turn(orch, cursor_turns: str, user_dir: Path) -> None:
    agent, first = orch.spawn(cursor_turns, "hello TOOL TOKENS 1000", provider="cursor")
    finished(orch, agent.id)

    run = orch.store.get_run(first.id)
    assert run.status is RunStatus.DONE, run.error
    assert run.result.startswith("done: ") and "Looking." not in run.result
    assert orch.store.get_agent(agent.id).session_id == cursor_dialect.SESSION
    (seen,) = cursor_runs(config.run_dir(first.id))
    assert "--resume" not in seen["argv"]
    assert seen["prompt"].endswith("\n\n---\n\nhello TOOL TOKENS 1000")  # the role opens it
    assert seen["mode"] == "0o600" and seen["chats"] == str((user_dir / "chats").resolve())
    assert seen["servers"]["orch"]["env"]["ORCH_AGENT_ID"] == agent.id
    home = config.agent_files_dir(agent.id) / cursor.CONFIG_HOME
    assert not (home / "cli-config.json").exists()  # the copy goes with the turn
    usage = orch.store.usage_of(agent.id)[first.id]
    tokens = (usage.input_tokens, usage.output_tokens, usage.cache_read_tokens)
    assert tokens == (1000, 100, 2000) and usage.cache_creation_tokens == 500
    assert run.cost_usd is None and usage.cumulative is False
    tools = [e.text for e in orch.store.events(agent.id) if e.kind == "tool"]
    assert tools == ['read {"path": "README.md"}']

    second = orch.send(agent.id, "FAIL")
    finished(orch, agent.id)

    run = orch.store.get_run(second.id)
    assert run.status is RunStatus.FAILED and run.error == "boom"
    (seen,) = cursor_runs(config.run_dir(second.id))
    assert option(seen["argv"], "--resume") == cursor_dialect.SESSION
    assert seen["prompt"].startswith("## Identity\n") and "## Context" not in seen["prompt"]


def test_headless_mode_turned_off_is_the_reason_until_a_turn_runs_again(
    orch, cursor_turns: str, fake_on_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PATH", f"{fake_on_path.parent}:/usr/bin:/bin")
    assert REAL_PROBE(CursorProvider()).status == "available"
    monkeypatch.setenv("FAKE_CURSOR_HEADLESS_OFF", "1")
    agent, run = orch.spawn(cursor_turns, "hello there", provider="cursor", worktree=False)
    finished(orch, agent.id)

    failed = orch.store.get_run(run.id)
    assert failed.status is RunStatus.FAILED and failed.error == cursor.HEADLESS_OFF
    found = REAL_PROBE(CursorProvider())
    # Still usable: only a turn can tell that the administrator turned it on again.
    assert found.status == "unknown" and cursor.HEADLESS_OFF in found.reason
    assert found.status in availability.USABLE

    monkeypatch.delenv("FAKE_CURSOR_HEADLESS_OFF")
    again = orch.send(agent.id, "hello again")
    finished(orch, agent.id)

    assert orch.store.get_run(again.id).status is RunStatus.DONE
    assert REAL_PROBE(CursorProvider()).status == "available"


def test_another_failure_keeps_the_clis_own_words() -> None:
    red = "\x1b[31mError: Authentication required.\x1b[0m\n"
    assert CursorProvider.failure(red) == "Error: Authentication required."
    assert CursorProvider.failure("") is None
    assert not cursor.headless_marker().exists()


def test_a_cursor_agent_cannot_compact(orch, project: str, monkeypatch) -> None:
    monkeypatch.setattr(type(orch), "_launch", lambda self, run: None)
    agent, run = orch.spawn(project, "task", provider="cursor", worktree=False)
    orch.store.finish_run(run.id, RunStatus.DONE, result="ok")
    orch.store.set_session(agent.id, "chat-1")

    with pytest.raises(OrchestratorError, match="the cursor provider has no way to compact"):
        orch.compact(agent.id)
