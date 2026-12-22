"""The Grok Build provider (providers/grok.py): its command line, the permission rules, the
agent's own Grok home with the `orch` MCP server, the stream, the model list, the login check
and a gone session; and turns through the runner on the fake CLI (tests/fakecli/grok.py). No
real `grok` runs."""

from __future__ import annotations

import json
import sys
import tomllib
import uuid
from dataclasses import replace
from pathlib import Path

import pytest
from conftest import GROK_MODELS, REAL_PROBE
from fakecli import ENGINE
from fakecli import grok as grok_dialect
from fakeprovider import FakeGrok, grok_runs

from agentd import config, providers
from agentd.errors import OrchestratorError
from agentd.models import Agent, RunStatus
from agentd.providers import McpServer, RunContext, grok, kit
from agentd.providers.base import model_choices
from agentd.providers.grok import GrokProvider

# The real lookup; conftest replaces the module attribute with a recorded answer.
REAL_REQUEST_MODEL_LIST = grok.request_model_list
AGENT_ID = "fix-login-3f2a"
OWN = McpServer(command="python", args=["-m", "agentd.mcp_server"], env={"A": "1"})


@pytest.fixture(autouse=True)
def user_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The user's own Grok home, with a login file in it, and no key in the environment."""
    path = tmp_path / "user-grok"
    path.mkdir()
    (path / "auth.json").write_text("{}")
    monkeypatch.setenv("GROK_HOME", str(path))
    monkeypatch.delenv("XAI_API_KEY", raising=False)
    return path


def context(tmp_path: Path, prompt: str = "do it", **agent_fields) -> RunContext:
    agent = Agent(
        id=AGENT_ID,
        project="my-app",
        name="a",
        role="worker",
        provider="grok",
        cwd="/w",
        **agent_fields,
    )
    return RunContext(agent=agent, prompt=prompt, system_prompt="ROLE", scratch=tmp_path)


def option(argv: list[str], name: str) -> str | None:
    return argv[argv.index(name) + 1] if name in argv else None


def options(argv: list[str], name: str) -> list[str]:
    return [value for flag, value in zip(argv, argv[1:], strict=False) if flag == name]


def home_of(invocation) -> Path:
    return Path(invocation.env["GROK_HOME"])


def config_of(invocation) -> str:
    return invocation.private_files[home_of(invocation) / "config.toml"]


def prompt_of(invocation) -> str:
    return invocation.private_files[Path(option(invocation.argv, "--prompt-file"))]


def feed(stream, *lines: dict) -> list:
    return [event for line in lines for event in stream.feed(json.dumps(line))]


# -- the command line ---------------------------------------------------------------------------


def test_a_first_turn_starts_a_session_of_its_own_with_the_prompt_in_a_file(
    tmp_path: Path, user_home: Path
) -> None:
    built = GrokProvider().invocation(context(tmp_path))

    prompt_file = config.agent_files_dir(AGENT_ID) / "prompt.md"
    session = option(built.argv, "--session-id")
    assert built.argv[:9] == [
        *("grok", "--prompt-file", str(prompt_file), "--verbatim"),
        *("--output-format", "streaming-json", "--trust", "--no-auto-update", "--session-id"),
    ]
    assert str(uuid.UUID(session)) == session and "--resume" not in built.argv
    assert option(built.argv, "--permission-mode") == "dontAsk"
    assert built.stdin == "" and prompt_of(built) == "ROLE\n\n---\n\ndo it"
    assert home_of(built) == config.agent_files_dir(AGENT_ID) / "grok-home"
    assert built.env[grok.USER_HOME_ENV] == str(user_home)
    assert built.env["GROK_DISABLE_AUTOUPDATER"] == "1"
    assert built.notes == []


def test_a_resumed_turn_takes_the_session_model_effort_and_always_approve(tmp_path: Path) -> None:
    ctx = context(tmp_path, session_id="s-1", permission="always-approve")
    ctx.model, ctx.effort = "grok-4.6", "high"

    built = GrokProvider().invocation(ctx)

    assert option(built.argv, "--resume") == "s-1" and "--session-id" not in built.argv
    assert option(built.argv, "--model") == "grok-4.6"
    assert option(built.argv, "--effort") == "high"
    assert "--always-approve" in built.argv
    assert "--permission-mode" not in built.argv and "--allow" not in built.argv
    assert prompt_of(built) == "do it"


def test_a_prompt_is_never_read_as_a_command_of_the_cli(tmp_path: Path) -> None:
    built = GrokProvider().invocation(context(tmp_path, "/quit now", session_id="s-1"))

    assert prompt_of(built) == "\n/quit now"


def test_another_permission_mode_is_refused(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="default or always-approve, not 'plan'"):
        GrokProvider().invocation(context(tmp_path, permission="plan"))


def test_the_answer_schema_is_asked_for_in_the_prompt(tmp_path: Path) -> None:
    ctx = context(tmp_path)
    ctx.output_schema = {"type": "object"}
    provider = GrokProvider()

    built = provider.invocation(ctx)
    *_, event = feed(
        provider.stream(),
        {"type": "text", "data": '{"ok": true}'},
        {"type": "end", "stopReason": "end_turn"},
    )

    assert kit.SCHEMA_ASK in prompt_of(built)
    assert event.structured == {"ok": True}


def test_the_attach_command_opens_the_session(tmp_path: Path) -> None:
    agent = context(tmp_path, session_id="s-1").agent
    assert GrokProvider().attach_command(agent) == ["grok", "--resume", "s-1"]


def test_an_effort_the_cli_does_not_know_is_refused(orch, project: str) -> None:
    with pytest.raises(OrchestratorError, match="grok has no effort 'turbo'"):
        orch.spawn(project, "task", provider="grok", effort="turbo")


# -- the permission rules -----------------------------------------------------------------------


@pytest.mark.parametrize("lead", [True, False])
def test_the_default_mode_allows_reads_shell_edits_where_it_works_and_its_tools(
    tmp_path: Path, lead: bool
) -> None:
    ctx = replace(context(tmp_path), mcp=OWN, lead=lead, writable_dirs=["/repo/.git/"])

    rules = options(GrokProvider().invocation(ctx).argv, "--allow")

    tools = ["orch__*"] if lead else [f"orch__{name}" for name in kit.MESSAGING_TOOLS]
    assert rules == [
        *("Read", "Grep", "Bash", "Edit(/w/**)", "Write(/w/**)"),
        *("Edit(/repo/.git/**)", "Write(/repo/.git/**)"),
        *(f"MCPTool({tool})" for tool in tools),
    ]


def test_a_bracket_in_a_path_cannot_end_its_rule(tmp_path: Path) -> None:
    ctx = context(tmp_path)
    ctx.agent.cwd = "/src/app (copy)"

    rules = options(GrokProvider().invocation(ctx).argv, "--allow")

    assert r"Edit(/src/app (copy\)/**)" in rules


# -- the agent's Grok home and the orch server --------------------------------------------------


def test_the_home_links_to_the_users_but_its_config(tmp_path: Path, user_home: Path) -> None:
    (user_home / "config.toml").write_text('[ui]\ntheme = "dark"\n')
    (user_home / "trusted_folders.toml").write_text("")
    home = config.agent_files_dir(AGENT_ID) / "grok-home"
    home.mkdir(parents=True)
    (home / "trusted_folders.toml").write_text("the agent's own")

    GrokProvider().invocation(context(tmp_path))

    links = {path.name: path.readlink() for path in home.iterdir() if path.is_symlink()}
    assert links == {
        "auth.json": (user_home / "auth.json").resolve(),
        "sessions": (user_home / "sessions").resolve(),  # made for the agent's sessions
    }
    assert (home / "trusted_folders.toml").read_text() == "the agent's own"  # it stays


@pytest.mark.parametrize("lead", [True, False])
def test_the_orch_server_is_added_to_the_users_config(
    tmp_path: Path, user_home: Path, lead: bool
) -> None:
    (user_home / "config.toml").write_text('[mcp_servers.docs]\ncommand = "d"\n')

    built = GrokProvider().invocation(replace(context(tmp_path), mcp=OWN, lead=lead))

    written = tomllib.loads(config_of(built))
    assert list(written["mcp_servers"]) == ["docs", "orch"]
    server = written["mcp_servers"]["orch"]
    assert (server["command"], server["args"]) == (OWN.command, OWN.args)
    assert server["env"] == {"A": "1", grok.USER_HOME_ENV: str(user_home)}
    assert server["tool_timeout_sec"] == 3600


def test_without_the_orch_server_the_users_config_is_used_as_it_is(
    tmp_path: Path, user_home: Path
) -> None:
    (user_home / "config.toml").write_text("not = [toml")

    assert config_of(GrokProvider().invocation(context(tmp_path))) == "not = [toml"


@pytest.mark.parametrize(
    ("text", "why"),
    [
        ("not = [toml", "it is not TOML"),
        ("[mcp_servers.orch]\ncommand = 'mine'\n", "it has an MCP server named `orch`"),
    ],
)
def test_a_users_config_that_cannot_take_the_server_is_left_out_with_a_note(
    tmp_path: Path, user_home: Path, text: str, why: str
) -> None:
    (user_home / "config.toml").write_text(text)

    built = GrokProvider().invocation(replace(context(tmp_path), mcp=OWN))

    assert list(tomllib.loads(config_of(built))) == ["mcp_servers"]
    (note,) = built.notes
    assert note.startswith(f"{user_home / 'config.toml'} is left out of this turn: {why}")


def test_values_are_written_as_toml() -> None:
    value = {'a "b"': ["x\\y", "é\n"], "on": True, "off": False, "n": 3}

    assert tomllib.loads(f"v = {grok.toml_value(value)}")["v"] == value


def test_a_nested_turn_starts_from_the_users_home(
    tmp_path: Path, user_home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # In a turn a lead started, the CLI's own variable names the lead's home.
    monkeypatch.setenv("GROK_HOME", str(tmp_path / "a-leads-own"))
    monkeypatch.setenv(grok.USER_HOME_ENV, str(user_home))

    built = GrokProvider().invocation(context(tmp_path))

    assert built.env[grok.USER_HOME_ENV] == str(user_home)
    assert (home_of(built) / "auth.json").readlink() == (user_home / "auth.json").resolve()


# -- the stream ---------------------------------------------------------------------------------


def test_the_stream_becomes_events() -> None:
    stream = grok.Stream(session_id="s-1")
    call = {"toolCallId": "c1", "title": "Read", "kind": "read", "toolName": "read_file"}

    events = feed(
        stream,
        {"type": "available_commands", "tools": [], "commands": []},
        {"type": "thought", "data": "Thinking."},
        {"type": "text", "data": "Look"},
        {"type": "text", "data": "ing."},
        {**call, "type": "tool_call", "status": "in_progress", "rawInput": {"path": "a"}},
        {"type": "tool_call_update", "toolCallId": "c1", "status": "in_progress"},
        {"type": "tool_call_update", "toolCallId": "c1", "status": "completed", "rawOutput": 42},
        {"type": "tool_call", "toolCallId": "c2", "toolName": "web_fetch", "rawInput": {}},
        {
            "type": "tool_call_update",
            "toolCallId": "c2",
            "status": "failed",
            "content": [{"type": "content", "content": {"type": "text", "text": "refused"}}],
        },
        {"type": "auto_compact_started"},
        {"type": "error", "message": "Couldn't start session: boom"},
    )

    assert [(e.kind, e.text) for e in events] == [
        ("session", ""),
        ("text", "Looking."),
        ("tool", 'read_file {"path": "a"}'),
        ("tool_done", ""),
        ("tool", "web_fetch {}"),
        ("tool_result", "error: refused"),
        ("info", "auto compact started"),
        ("error", "Couldn't start session: boom"),
    ]
    assert events[0].session_id == "s-1"
    assert (events[3].call.id, events[3].call.ok, events[3].call.output) == ("c1", True, "42")
    assert (events[5].call.id, events[5].call.ok) == ("c2", False)


def test_a_turn_that_fails_at_once_names_no_session() -> None:
    stream = grok.Stream(session_id="s-1")

    (event,) = feed(stream, {"type": "error", "message": "no login"})

    assert (event.kind, event.text, event.session_id) == ("error", "no login", None)


def test_the_result_is_the_last_text_with_the_turns_tokens_and_cost() -> None:
    stream = grok.Stream()
    used = {
        **{"input_tokens": 600, "output_tokens": 120},
        **{"cache_read_input_tokens": 400, "cache_creation_input_tokens": 50},
    }
    end = {
        "type": "end",
        "stopReason": "end_turn",
        "sessionId": "s-1",
        "usage": used,
        "modelUsage": {"small": {"outputTokens": 20}, "grok-4.6": {"outputTokens": 100}},
        "total_cost_usd": 0.0127,
    }

    *_, text, result = feed(
        stream,
        {"type": "text", "data": "Before."},
        {"type": "tool_call"},
        {"type": "text", "data": "Done."},
        end,
    )

    assert (text.kind, result.kind, result.text) == ("text", "result", "Done.")
    usage = result.usage
    assert not result.is_error and result.cost_usd == 0.0127 == usage.cost_usd
    tokens = (usage.input_tokens, usage.output_tokens, usage.cache_read_tokens)
    assert tokens == (600, 120, 400) and usage.cache_creation_tokens == 50
    assert usage.model == "grok-4.6" and usage.cumulative is False


def test_an_incomplete_cost_is_none() -> None:
    end = {"type": "end", "stopReason": "end_turn", "usage": {"input_tokens": 1}}

    (result,) = feed(grok.Stream(), {**end, "cost_is_partial": True})

    assert result.cost_usd is None and result.usage.input_tokens == 1


@pytest.mark.parametrize(
    ("end", "text"),
    [
        ({"stopReason": "max_tokens"}, "the turn ended: max_tokens"),
        ({"stopReason": "cancelled"}, "the turn ended: cancelled"),
        ({"stopReason": "hook_stopped", "error": "build is frozen"}, "build is frozen"),
    ],
)
def test_a_turn_that_ended_otherwise_is_an_error(end: dict, text: str) -> None:
    stream = grok.Stream(structured=True)

    *_, result = feed(stream, {"type": "text", "data": "{}"}, {"type": "end", **end})

    assert (result.is_error, result.text, result.structured) == (True, text, None)


def test_a_stream_cut_off_keeps_the_text() -> None:
    stream = grok.Stream()
    feed(stream, {"type": "text", "data": "Half"})

    assert [(e.kind, e.text) for e in stream.finish(143)] == [("text", "Half")]


# -- models, version, login and sessions --------------------------------------------------------


@pytest.fixture
def fake_on_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The fake CLI as `grok`, alone on PATH."""
    folder = tmp_path / "bin"
    folder.mkdir()
    script = folder / "grok"
    script.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{ENGINE}" grok "$@"\n')
    script.chmod(0o755)
    monkeypatch.setenv("PATH", str(folder))
    return script


def test_the_model_list_is_ids_with_their_names(fake_on_path: Path) -> None:
    listed = grok.parse_model_list(REAL_REQUEST_MODEL_LIST())

    assert listed == [("grok-build", "Grok Build"), ("grok-4.6", "grok-4.6")]
    assert grok.parse_model_list(GROK_MODELS) == listed
    bracketed = "Available models:\n- grok-4.6 (Grok 4.6) (current)\n* grok-code\n"
    assert grok.parse_model_list(bracketed) == [
        ("grok-4.6", "Grok 4.6"),
        ("grok-code", "grok-code"),
    ]
    assert grok.parse_model_list("Error: not signed in") == []


def test_the_picker_names_xai_as_the_vendor() -> None:
    models = model_choices(GrokProvider())["models"]

    assert models[0] == {"value": "grok-build", "label": "Grok Build", "vendor": "xai"}


@pytest.mark.parametrize(
    ("auth", "env", "status", "reason"),
    [
        (True, {}, "available", "; logged in"),
        (False, {"XAI_API_KEY": "placeholder"}, "available", "; logged in"),
        (False, {}, "not_logged_in", "not logged in"),
        (True, {"FAKE_GROK_VERSION": "grok 1.0.116 (abc)"}, "not_installed", "1.0.116"),
    ],
)
def test_the_check_reads_the_version_and_whether_a_login_is_there(
    fake_on_path: Path,
    user_home: Path,
    monkeypatch: pytest.MonkeyPatch,
    auth: bool,
    env: dict[str, str],
    status: str,
    reason: str,
) -> None:
    if not auth:
        (user_home / "auth.json").unlink()
    for name, value in env.items():
        monkeypatch.setenv(name, value)

    found = REAL_PROBE(GrokProvider())

    assert found.status == status and reason in found.reason
    if status == "available":
        assert found.version == "2.0.25"


def test_a_session_is_gone_only_where_others_are_kept(tmp_path: Path, user_home: Path) -> None:
    agent = context(tmp_path, session_id="s-1").agent
    sessions = user_home / "sessions" / "%2Fw"

    assert GrokProvider.session_gone(agent) is False  # no sessions at all: cannot tell
    (sessions / "s-2").mkdir(parents=True)
    (sessions / "s-2" / "summary.json").write_text("{}")
    assert GrokProvider.session_gone(agent) is True
    (sessions / "s-1").mkdir()
    assert GrokProvider.session_gone(agent) is False
    assert GrokProvider.session_gone(replace(agent, session_id="../x")) is False


# -- turns through the runner on the fake CLI ---------------------------------------------------


@pytest.fixture
def grok_turns(orch, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeGrok as `grok`, here and in runners. Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,grok=fakeprovider:FakeGrok"
    )
    monkeypatch.setitem(providers.PROVIDERS, "grok", FakeGrok())
    return project


def finished(orch, agent_id: str) -> None:
    idle, _ = orch.wait([agent_id], timeout=60)
    assert idle


def test_a_turn_and_its_resumed_turn(orch, grok_turns: str, user_home: Path) -> None:
    agent, first = orch.spawn(grok_turns, "hello TOOL TOKENS 1000", provider="grok")
    finished(orch, agent.id)

    run = orch.store.get_run(first.id)
    assert run.status is RunStatus.DONE, run.error
    assert run.result.startswith("done: ") and "Looking." not in run.result
    (seen,) = grok_runs(config.run_dir(first.id))
    session = option(seen["argv"], "--session-id")
    assert orch.store.get_agent(agent.id).session_id == session
    assert seen["prompt"].endswith("\n\n---\n\nhello TOOL TOKENS 1000")  # the role opens it
    assert seen["mode"] == "0o600" and seen["prompt_mode"] == "0o600"
    assert seen["config"]["mcp_servers"]["orch"]["env"]["ORCH_AGENT_ID"] == agent.id
    assert seen["links"]["sessions"] == str((user_home / "sessions").resolve())
    home = config.agent_files_dir(agent.id)
    assert not (home / "prompt.md").exists() and not (home / "grok-home" / "config.toml").exists()
    usage = orch.store.usage_of(agent.id)[first.id]
    tokens = (usage.input_tokens, usage.output_tokens, usage.cache_read_tokens)
    assert tokens == (1000, 100, 2000) and usage.model == grok_dialect.MODEL
    assert run.cost_usd == 0.01 and usage.cumulative is False
    tools = [e.text for e in orch.store.events(agent.id) if e.kind == "tool"]
    assert tools == ['read_file {"path": "README.md"}']

    second = orch.send(agent.id, "FAIL")
    finished(orch, agent.id)

    run = orch.store.get_run(second.id)
    assert run.status is RunStatus.FAILED and run.error == "boom"
    (seen,) = grok_runs(config.run_dir(second.id))
    assert option(seen["argv"], "--resume") == session
    assert seen["prompt"].startswith("## Identity\n") and "## Context" not in seen["prompt"]


def test_headless_mode_turned_off_fails_the_turn_with_the_clis_words(
    orch, grok_turns: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FAKE_GROK_HEADLESS_OFF", "1")
    agent, run = orch.spawn(grok_turns, "hello", provider="grok", worktree=False)
    finished(orch, agent.id)

    failed = orch.store.get_run(run.id)
    assert failed.status is RunStatus.FAILED and failed.error == grok_dialect.HEADLESS_OFF
    assert orch.store.get_agent(agent.id).session_id is None  # no session was made


def test_a_grok_agent_cannot_compact(orch, project: str, monkeypatch) -> None:
    monkeypatch.setattr(type(orch), "_launch", lambda self, run: None)
    agent, run = orch.spawn(project, "task", provider="grok", worktree=False)
    orch.store.finish_run(run.id, RunStatus.DONE, result="ok")
    orch.store.set_session(agent.id, "s-1")

    with pytest.raises(OrchestratorError, match="the grok provider has no way to compact"):
        orch.compact(agent.id)
