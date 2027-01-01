"""The Factory Droid provider (providers/droid.py): its command line, the autonomy levels and
rules, the agent's own Factory home with the `orch` MCP server, the stream, a turn that stops for
want of autonomy, and the login check; and turns through the runner on the fake CLI
(tests/fakecli/droid.py). No real `droid` runs."""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path

import pytest
from conftest import REAL_PROBE
from fakecli import ENGINE
from fakecli import droid as droid_dialect
from fakeprovider import FakeDroid, droid_runs

from agentd import config, permissions, providers
from agentd.errors import OrchestratorError
from agentd.models import ASK, Agent, Ask, RunStatus
from agentd.providers import McpServer, RunContext, droid
from agentd.providers.droid import DroidProvider

AGENT_ID = "fix-login-3f2a"
OWN = McpServer(command="python", args=["-m", "agentd.mcp_server"], env={"A": "1"})


@pytest.fixture(autouse=True)
def user_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The user's own Factory home, with a settings file in it."""
    path = tmp_path / "user-factory"
    path.mkdir()
    (path / "settings.json").write_text("{}")
    monkeypatch.setenv("FACTORY_HOME_OVERRIDE", str(path))
    return path


def context(tmp_path: Path, prompt: str = "do it", **agent_fields) -> RunContext:
    agent = Agent(
        id=AGENT_ID,
        project="my-app",
        name="a",
        role="worker",
        provider="droid",
        cwd="/w",
        **agent_fields,
    )
    return RunContext(agent=agent, prompt=prompt, system_prompt="ROLE", scratch=tmp_path)


def option(argv: list[str], name: str) -> str | None:
    return argv[argv.index(name) + 1] if name in argv else None


def home_of(invocation) -> Path:
    return Path(invocation.env["FACTORY_HOME_OVERRIDE"])


def mcp_of(invocation) -> dict:
    return json.loads(invocation.private_files[home_of(invocation) / "mcp.json"])


def file_of(invocation, name: str) -> str:
    return invocation.private_files[Path(option(invocation.argv, name))]


def rules_of(invocation) -> list[dict]:
    return json.loads(file_of(invocation, "--settings"))["permissionRules"]["rules"]


def feed(stream, *lines: dict) -> list:
    return [event for line in lines for event in stream.feed(json.dumps(line))]


# -- the command line ---------------------------------------------------------------------------


def test_a_first_turn_has_the_prompt_and_the_role_in_files(tmp_path: Path) -> None:
    built = DroidProvider().invocation(context(tmp_path))

    assert built.argv[:6] == ["droid", "exec", "-f", built.argv[3], "-o", "stream-json"]
    assert option(built.argv, "--cwd") == "/w" and option(built.argv, "--auto") == "medium"
    assert "-s" not in built.argv and "--settings" not in built.argv  # no agent's level
    assert file_of(built, "-f") == "do it" and built.stdin == ""
    assert file_of(built, "--append-system-prompt-file") == "ROLE"
    assert built.env["FACTORY_DROID_AUTO_UPDATE_ENABLED"] == "false"
    assert home_of(built) == config.agent_files_dir(AGENT_ID) / "factory-home"


def test_a_resumed_turn_takes_the_session_model_and_effort(tmp_path: Path) -> None:
    ctx = replace(context(tmp_path, session_id="s-1"), model="gpt-5.5", effort="high")

    argv = DroidProvider().invocation(ctx).argv

    assert (option(argv, "-s"), option(argv, "-m"), option(argv, "-r")) == (
        "s-1",
        "gpt-5.5",
        "high",
    )


def test_a_prompt_is_never_read_as_a_command_of_the_cli(tmp_path: Path) -> None:
    built = DroidProvider().invocation(context(tmp_path, prompt="/review it"))
    assert file_of(built, "-f") == "\n/review it"


def test_the_answer_schema_is_asked_for_in_the_prompt(tmp_path: Path) -> None:
    schema = {"type": "object", "title": "Answer"}
    built = DroidProvider().invocation(replace(context(tmp_path), output_schema=schema))
    assert '"title": "Answer"' in file_of(built, "-f")


def test_the_attach_command_opens_the_session(tmp_path: Path) -> None:
    agent = context(tmp_path, session_id="s-1").agent
    assert DroidProvider().attach_command(agent) == ["droid", "--resume", "s-1"]


def test_an_effort_the_cli_does_not_know_is_refused(orch, project: str) -> None:
    with pytest.raises(OrchestratorError, match="droid has no effort 'huge'"):
        orch.spawn(project, "task", provider="droid", effort="huge", worktree=False)


# -- autonomy and rules -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("may", "level"),
    [
        (permissions.EDIT, "low"),
        (permissions.SAFE_COMMANDS, "medium"),
        (permissions.ALL_BUT_DENIED, "medium"),  # not every pattern can be blocked
    ],
)
def test_each_level_is_an_autonomy_level_with_the_deny_list(
    tmp_path: Path, may: str, level: str
) -> None:
    built = DroidProvider().invocation(replace(context(tmp_path), may=may))

    assert option(built.argv, "--auto") == level and "--skip-permissions-unsafe" not in built.argv
    blocked = [r["match"]["prefix"] for r in rules_of(built) if r["decision"] == "block"]
    assert ["sudo"] in blocked and ["git", "push", "--force"] in blocked
    assert ["npm", "publish"] in blocked and ["gh", "repo", "delete"] in blocked
    assert not any("*" in word for words in blocked for word in words)
    assert all(r["tests"]["match"] for r in rules_of(built))


def test_an_agents_own_level_wins_and_keeps_the_deny_list(tmp_path: Path) -> None:
    ctx = replace(context(tmp_path, permission="high"), may=permissions.EDIT)

    built = DroidProvider().invocation(ctx)

    assert option(built.argv, "--auto") == "high"
    assert {"block"} == {r["decision"] for r in rules_of(built)}


def test_another_level_is_refused(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="low, medium, high, not 'yolo'"):
        DroidProvider().invocation(context(tmp_path, permission="yolo"))


def test_only_patterns_that_end_in_their_star_become_rules() -> None:
    assert droid.prefix("sudo *") == ["sudo"]
    assert droid.prefix("git push --force *") == ["git", "push", "--force"]
    for pattern in ("git push * --force *", "git -* push --force *", "rm * /", "mkfs*"):
        assert droid.prefix(pattern) is None


def test_commands_the_owner_allowed_are_allow_rules(tmp_path: Path) -> None:
    allowed = ("npm test", "git commit -m 'a b'", "echo 'open")
    ctx = replace(context(tmp_path), may=permissions.EDIT, allowed_commands=allowed)

    rules = rules_of(DroidProvider().invocation(ctx))

    allows = [r["match"]["prefix"] for r in rules if r["decision"] == "allow"]
    assert allows == [["npm", "test"], ["git", "commit", "-m", "a b"]]  # an open quote: none
    assert len({r["id"] for r in rules}) == len(rules)


# -- the agent's Factory home -------------------------------------------------------------------


def test_the_home_links_to_the_users_but_its_mcp_file(tmp_path: Path, user_home: Path) -> None:
    (user_home / "mcp.json").write_text("{}")
    home = config.agent_files_dir(AGENT_ID) / "factory-home"
    home.mkdir(parents=True)
    (home / "droids").mkdir()

    DroidProvider().invocation(context(tmp_path))

    links = {path.name: path.readlink() for path in home.iterdir() if path.is_symlink()}
    assert links == {
        "settings.json": (user_home / "settings.json").resolve(),
        "sessions": (user_home / "sessions").resolve(),  # made for the agent's sessions
    }
    assert (home / "droids").is_dir() and not (home / "droids").is_symlink()  # it stays


@pytest.mark.parametrize("lead", [True, False])
def test_the_orch_server_is_added_to_the_users_servers(
    tmp_path: Path, user_home: Path, lead: bool
) -> None:
    (user_home / "mcp.json").write_text(json.dumps({"mcpServers": {"docs": {"command": "d"}}}))

    built = DroidProvider().invocation(replace(context(tmp_path), mcp=OWN, lead=lead))

    servers = mcp_of(built)["mcpServers"]
    assert list(servers) == ["docs", "orch"]
    server = servers["orch"]
    assert (server["type"], server["command"], server["args"]) == ("stdio", "python", OWN.args)
    assert server["env"] == {"A": "1", droid.USER_HOME_ENV: str(user_home)}
    assert server["timeout"] == 3_600_000


@pytest.mark.parametrize(
    ("text", "why"),
    [
        ("{", "it is not a JSON object"),
        ('{"mcpServers": []}', "it is not a JSON object"),
        ('{"mcpServers": {"orch": {"command": "x"}}}', "an MCP server named `orch`"),
    ],
)
def test_a_users_file_that_cannot_take_the_server_is_left_out_with_a_note(
    tmp_path: Path, user_home: Path, text: str, why: str
) -> None:
    (user_home / "mcp.json").write_text(text)

    built = DroidProvider().invocation(replace(context(tmp_path), mcp=OWN))

    assert list(mcp_of(built)["mcpServers"]) == ["orch"]
    assert why in built.notes[0]


def test_a_nested_turn_starts_from_the_users_home(
    tmp_path: Path, user_home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # In a turn a lead started, the CLI's own variable names the lead's home.
    monkeypatch.setenv("FACTORY_HOME_OVERRIDE", str(tmp_path / "a-leads-own"))
    monkeypatch.setenv(droid.USER_HOME_ENV, str(user_home))

    built = DroidProvider().invocation(context(tmp_path))

    assert built.env[droid.USER_HOME_ENV] == str(user_home)
    assert (home_of(built) / "settings.json").readlink() == (user_home / "settings.json").resolve()


# -- the stream ---------------------------------------------------------------------------------


def test_the_stream_becomes_events() -> None:
    stream = droid.Stream()
    line = {"session_id": "s-1"}

    events = feed(
        stream,
        {**line, "type": "system", "subtype": "init", "model": "gpt-5.5", "tools": []},
        {**line, "type": "message", "role": "user", "text": "do it"},
        {**line, "type": "message", "role": "assistant", "text": "Looking."},
        {
            **line,
            "type": "tool_call",
            "id": "c1",
            "toolName": "Edit",
            "parameters": {"file_path": "/w/a"},
        },
        {**line, "type": "tool_result", "id": "c1", "isError": False, "value": "edited"},
        {
            **line,
            "type": "tool_call",
            "id": "c2",
            "toolName": "Execute",
            "parameters": {"command": "ls"},
        },
        {**line, "type": "tool_result", "id": "c2", "isError": False, "value": "a"},
        {**line, "type": "tool_call", "id": "c3", "toolName": "Read", "parameters": {}},
        {**line, "type": "tool_result", "id": "c3", "isError": True, "value": "no such file"},
        {**line, "type": "error", "message": "rate limited"},
    )

    assert [(e.kind, e.text) for e in events] == [
        ("session", ""),
        ("text", "Looking."),
        ("tool", 'Edit {"file_path": "/w/a"}'),
        ("tool_done", ""),
        ("tool", 'Execute {"command": "ls"}'),
        ("tool_done", ""),
        ("tool", "Read {}"),
        ("tool_result", "error: no such file"),
        ("error", "rate limited"),
    ]
    assert (events[0].session_id, events[0].model) == ("s-1", "gpt-5.5")
    edited, ran, failed = events[3].call, events[5].call, events[7].call
    assert (edited.ok, [e.path for e in edited.edits]) == (True, ["/w/a"])
    assert (ran.ok, ran.output, ran.edits) == (None, "a", [])  # its exit code is not told
    assert (failed.id, failed.ok) == ("c3", False)


def test_the_result_has_the_answer_and_the_tokens_but_no_cost() -> None:
    used = {
        **{"input_tokens": 600, "output_tokens": 120, "factory_credits": 3},
        **{"cache_read_input_tokens": 400, "cache_creation_input_tokens": 50},
    }
    stream = droid.Stream(structured=True)

    (result,) = feed(
        stream, {"type": "completion", "finalText": '```json\n{"a": 1}\n```', "usage": used}
    )

    assert (result.kind, result.is_error, result.cost_usd) == ("result", False, None)
    assert result.structured == {"a": 1}
    tokens = (result.usage.input_tokens, result.usage.output_tokens)
    assert tokens == (600, 120) and result.usage.cache_read_tokens == 400


@pytest.mark.parametrize(
    ("line", "text"),
    [
        ({"type": "completion", "finalText": "boom", "is_error": True}, "boom"),
        ({"type": "result", "subtype": "failure", "is_error": True}, "the turn ended: failure"),
    ],
)
def test_a_turn_that_failed_is_an_error(line: dict, text: str) -> None:
    (result,) = feed(droid.Stream(), line)
    assert (result.is_error, result.text) == (True, text)


def test_a_turn_stopped_for_want_of_autonomy_asks_about_its_last_call(tmp_path: Path) -> None:
    stderr = tmp_path / "stderr.log"
    stderr.write_text(droid_dialect.REFUSED)
    stream = droid.Stream(stderr=stderr)
    feed(
        stream,
        {"type": "tool_call", "id": "c1", "toolName": "Execute", "parameters": {"command": "ls"}},
        {"type": "tool_result", "id": "c1", "value": ""},
        {"type": "tool_call", "id": "c2", "toolName": "Execute", "parameters": {"command": "make"}},
    )

    assert stream.finish(0) == []  # it ended by itself
    (asked,) = stream.finish(1)

    assert asked.kind == ASK and asked.ask == Ask("Execute", "make", True)
    assert stream.finish(1) == []  # once


def test_another_failure_asks_nothing(tmp_path: Path) -> None:
    stderr = tmp_path / "stderr.log"
    stderr.write_text("Connection error.")
    stream = droid.Stream(stderr=stderr)
    call = {"type": "tool_call", "id": "c1", "toolName": "Execute", "parameters": {"command": "x"}}
    feed(stream, call)
    assert stream.finish(1) == []
    assert droid.Stream(stderr=tmp_path / "none").finish(1) == []  # no stderr at all
    events = feed(droid.Stream(), call, {"type": "error", "message": droid_dialect.REFUSED})
    assert [e.kind for e in events] == ["tool", ASK]  # the words in the stream are read too


# -- the check ----------------------------------------------------------------------------------


@pytest.fixture
def fake_on_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The fake CLI as `droid` on PATH, for the real availability check."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    script = bin_dir / "droid"
    script.write_text(f'#!/bin/sh\nexec "{__import__("sys").executable}" "{ENGINE}" droid "$@"\n')
    script.chmod(0o755)
    monkeypatch.setenv("PATH", str(bin_dir))
    return bin_dir


@pytest.mark.parametrize(
    ("env", "status", "reason"),
    [
        ({"FACTORY_API_KEY": "placeholder"}, "available", "; logged in"),
        ({}, "unknown", "a `droid` sign-in is not checked"),
    ],
)
def test_the_check_reads_the_version_and_whether_a_key_is_set(
    fake_on_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    env: dict[str, str],
    status: str,
    reason: str,
) -> None:
    for name, value in env.items():
        monkeypatch.setenv(name, value)

    found = REAL_PROBE(DroidProvider())

    assert found.status == status and reason in found.reason
    assert found.version == droid_dialect.VERSION


def test_the_picker_offers_models_of_several_vendors() -> None:
    vendors = {vendor for _, _, vendor in DroidProvider().models()}
    assert {"anthropic", "openai", "google"} <= vendors


# -- turns through the runner on the fake CLI ---------------------------------------------------


@pytest.fixture
def droid_turns(orch, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeDroid as `droid`, here and in runners. Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,droid=fakeprovider:FakeDroid"
    )
    monkeypatch.setitem(providers.PROVIDERS, "droid", FakeDroid())
    return project


def finished(orch, agent_id: str) -> None:
    idle, _ = orch.wait([agent_id], timeout=60)
    assert idle


def test_a_turn_and_its_resumed_turn(orch, droid_turns: str, user_home: Path) -> None:
    agent, first = orch.spawn(droid_turns, 'hello\nWRITE a.txt "x"\nTOKENS 1000', provider="droid")
    finished(orch, agent.id)

    run = orch.store.get_run(first.id)
    assert run.status is RunStatus.DONE, run.error
    assert run.result.startswith("done: hello") and "WRITE a.txt -> written" in run.result
    (seen,) = droid_runs(config.run_dir(first.id))
    session = orch.store.get_agent(agent.id).session_id
    assert session and "-s" not in seen["argv"]
    assert seen["role"] and "hello" not in seen["role"]  # the role is its own file
    assert seen["mode"] == "0o600" and seen["prompt_mode"] == "0o600"
    assert seen["mcp"]["mcpServers"]["orch"]["env"]["ORCH_AGENT_ID"] == agent.id
    assert seen["links"]["sessions"] == str((user_home / "sessions").resolve())
    home = config.agent_files_dir(agent.id)
    assert not (home / "prompt.md").exists() and not (home / "factory-home" / "mcp.json").exists()
    usage = orch.store.usage_of(agent.id)[first.id]
    assert (usage.input_tokens, usage.output_tokens) == (1000, 100) and run.cost_usd is None
    tools = [e.text for e in orch.store.events(agent.id) if e.kind == "tool"]
    assert tools and tools[0].startswith("Create ")

    second = orch.send(agent.id, "FAIL")
    finished(orch, agent.id)

    run = orch.store.get_run(second.id)
    assert run.status is RunStatus.FAILED and run.error == "boom"
    (seen,) = droid_runs(config.run_dir(second.id))
    assert option(seen["argv"], "-s") == session


def test_a_droid_agent_cannot_compact(orch, project: str, monkeypatch) -> None:
    monkeypatch.setattr(type(orch), "_launch", lambda self, run: None)
    agent, run = orch.spawn(project, "task", provider="droid", worktree=False)
    orch.store.finish_run(run.id, RunStatus.DONE, result="ok")
    orch.store.set_session(agent.id, "s-1")

    with pytest.raises(OrchestratorError, match="the droid provider has no way to compact"):
        orch.compact(agent.id)
