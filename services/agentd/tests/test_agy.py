"""The Antigravity CLI provider (providers/agy.py): its command line, the stream, the model list
and the login check; and turns through the runner on the fake CLI (tests/fakecli/agy.py). No
real `agy` runs."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from conftest import AGY_MODELS, REAL_PROBE
from fakecli import ENGINE
from fakecli import agy as agy_dialect
from fakeprovider import FakeAgy, agy_runs

from agentd import config, providers
from agentd.errors import OrchestratorError
from agentd.models import Agent, RunStatus
from agentd.providers import McpServer, RunContext, agy
from agentd.providers.agy import AgyProvider
from agentd.providers.base import model_choices

# The real lookup; conftest replaces the module attribute with a recorded answer.
REAL_REQUEST_MODEL_LIST = agy.request_model_list
AGENT_ID = "fix-login-3f2a"
STREAMED = ("agy", "--input-format", "stream-json", "--output-format", "stream-json")


def context(tmp_path: Path, prompt: str = "do it", **agent_fields) -> RunContext:
    agent = Agent(
        id=AGENT_ID,
        project="my-app",
        name="a",
        role="worker",
        provider="agy",
        cwd="/w",
        **agent_fields,
    )
    return RunContext(agent=agent, prompt=prompt, system_prompt="ROLE", scratch=tmp_path)


def option(argv: list[str], name: str) -> str | None:
    return argv[argv.index(name) + 1] if name in argv else None


def sent(stdin: str) -> str:
    """The prompt of a turn's stdin, which is one `user` event."""
    (event,) = [json.loads(text) for text in stdin.splitlines()]
    assert event["event"] == "user"
    return event["message"]["content"]


def step(**fields) -> str:
    return json.dumps({"event": "step_update", "step_update": {"state": "DONE", **fields}})


def result(**fields) -> str:
    return json.dumps({"event": "result", "result": {"status": "SUCCESS", **fields}})


# -- the command line ---------------------------------------------------------------------------


def test_a_first_turn_streams_the_role_and_prompt_on_stdin(tmp_path: Path) -> None:
    built = AgyProvider().invocation(context(tmp_path))

    assert built.argv == [
        *STREAMED,
        *("--disable-slash-commands", "--mode", "accept-edits"),
        *("--settings", '{"toolPermission": "always-proceed"}'),
    ]
    assert sent(built.stdin) == "ROLE\n\n---\n\ndo it"
    assert built.stdin.endswith("\n")
    assert built.env == {"AGY_CLI_DISABLE_AUTO_UPDATE": "true"}
    assert built.private_files == {}


def test_a_resumed_turn_takes_the_conversation_model_and_effort(tmp_path: Path) -> None:
    ctx = context(tmp_path, session_id="c-1", permission="yolo")
    ctx.model, ctx.effort = "gemini-3.1-pro-high", "xhigh"

    built = AgyProvider().invocation(ctx)

    assert option(built.argv, "--conversation") == "c-1"
    assert option(built.argv, "--model") == "gemini-3.1-pro-high"
    assert option(built.argv, "--effort") == "xhigh"
    assert "--dangerously-skip-permissions" in built.argv and "--settings" not in built.argv
    assert sent(built.stdin) == "do it" and built.notes == []


def test_a_prompt_is_never_read_as_a_command_of_the_cli(tmp_path: Path) -> None:
    built = AgyProvider().invocation(context(tmp_path, "/model x", session_id="c-1"))

    assert sent(built.stdin) == "\n/model x"


def test_another_permission_mode_is_refused(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="default or yolo, not 'plan'"):
        AgyProvider().invocation(context(tmp_path, permission="plan"))


def test_the_answer_schema_goes_to_the_cli_which_enforces_it(tmp_path: Path) -> None:
    ctx = context(tmp_path)
    ctx.output_schema = {"type": "object"}
    provider = AgyProvider()

    built = provider.invocation(ctx)
    *_, event = provider.stream().feed(
        result(response='{"ok": true}', structured_output={"ok": True})
    )

    assert json.loads(option(built.argv, "--json-schema")) == {"type": "object"}
    assert sent(built.stdin) == "ROLE\n\n---\n\ndo it"  # not asked for in the prompt
    assert event.structured == {"ok": True}


def test_the_orch_server_is_not_carried(tmp_path: Path) -> None:
    ctx = context(tmp_path)
    ctx.mcp, ctx.lead = McpServer(command="python", args=["-m", "agentd.mcp_server"], env={}), True

    built = AgyProvider().invocation(ctx)

    assert "agentd.mcp_server" not in " ".join(built.argv) and built.private_files == {}
    assert "orch" in AgyProvider.limits[0]


def test_the_attach_command_opens_the_conversation(tmp_path: Path) -> None:
    agent = context(tmp_path, session_id="c-1").agent
    assert AgyProvider().attach_command(agent) == ["agy", "--conversation", "c-1"]


def test_an_unknown_effort_is_refused(orch, project: str) -> None:
    with pytest.raises(OrchestratorError, match=r"agy has no effort 'huge' \(use: low, medium"):
        orch.spawn(project, "task", provider="agy", effort="huge")


@pytest.mark.parametrize(
    ("error", "lost"),
    [
        ("Error: conversation c-1 not found", True),
        ("unknown conversation id: c-1", True),
        ("Error: authentication required", False),
        ("model not found", False),
    ],
)
def test_a_lost_conversation_is_told_apart(error: str, lost: bool) -> None:
    assert AgyProvider.lost_session(error) is lost


# -- the stream ---------------------------------------------------------------------------------


def test_the_stream_becomes_events() -> None:
    stream = agy.Stream()
    call = {"name": "run_command", "parameters": {"CommandLine": "echo hi"}}
    failed = {"name": "write_to_file", "parameters": {}, "error": {"message": "denied"}}
    fed = [
        json.dumps({"event": "init", "conversation_id": "c-1", "init": {"cwd": "/w"}}),
        step(step_index=0, step_type="user_input"),
        step(step_index=1, step_type="agent_response", state="ACTIVE", text_delta="Look"),
        step(step_index=1, step_type="agent_response", text_delta="ing."),
        step(
            step_index=2, step_type="tool", state="ACTIVE", tool_name="run_command", tool_info=call
        ),
        step(step_index=2, step_type="tool", tool_info={**call, "output": "hi\r\n"}),
        step(step_index=3, step_type="tool", tool_name="write_to_file", tool_info=failed),
        step(step_index=4, step_type="checkpoint"),
        json.dumps({"event": "future_thing"}),
    ]

    events = [event for data in fed for event in stream.feed(data)]

    assert [(e.kind, e.text) for e in events] == [
        ("session", ""),
        ("text", "Looking."),
        ("tool", 'run_command {"CommandLine": "echo hi"}'),
        ("tool_done", ""),
        ("tool", "write_to_file {}"),
        ("tool_result", "error: denied"),
    ]
    assert events[0].session_id == "c-1"
    shell, write = events[3].call, events[5].call
    # A command's exit code is not reported.
    assert (shell.id, shell.ok, shell.output) == ("step-2", None, "hi\r\n")
    assert (write.id, write.ok, write.output) == ("step-3", False, "denied")


def test_the_result_is_the_response_with_its_tokens() -> None:
    stream = agy.Stream()
    stream.feed(step(step_index=1, step_type="agent_response", text_delta="Done."))
    used = {
        **{"input_tokens": 10415, "output_tokens": 657, "thinking_tokens": 616},
        **{"cache_read_tokens": 8113, "total_tokens": 11072},
    }

    text, end = stream.feed(
        result(conversation_id="c-1", response="Done.\n", num_turns=1, usage=used)
    )

    assert (text.kind, end.kind, end.text, end.is_error) == ("text", "result", "Done.\n", False)
    usage = end.usage
    assert (usage.input_tokens, usage.cache_read_tokens, usage.output_tokens) == (2302, 8113, 657)
    assert usage.cumulative is False and end.cost_usd is None


def test_figures_of_more_than_one_turn_are_the_conversations() -> None:
    used = {"input_tokens": 10, "output_tokens": 1, "total_tokens": 11}

    (end,) = agy.Stream().feed(result(conversation_id="c-1", num_turns=3, usage=used))

    assert end.usage.cumulative is True and end.usage.session_id == "c-1"


@pytest.mark.parametrize(
    ("fields", "said"),
    [
        ({"status": "ERROR", "error": "invalid model selection"}, "invalid model selection"),
        ({"status": "WAITING"}, "Antigravity CLI ended WAITING"),
    ],
)
def test_a_result_that_is_no_success_is_an_error(fields: dict, said: str) -> None:
    (end,) = agy.Stream().feed(result(**fields))

    assert end.is_error and end.text == said and end.structured is None


def test_a_stream_cut_off_keeps_the_text() -> None:
    stream = agy.Stream()
    stream.feed(step(step_index=1, step_type="agent_response", state="ACTIVE", text_delta="Half"))

    assert [(e.kind, e.text) for e in stream.finish(143)] == [("text", "Half")]


# -- models, version and login ------------------------------------------------------------------


@pytest.fixture
def fake_on_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The fake CLI as `agy`, alone on PATH."""
    folder = tmp_path / "bin"
    folder.mkdir()
    script = folder / "agy"
    script.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{ENGINE}" agy "$@"\n')
    script.chmod(0o755)
    monkeypatch.setenv("PATH", str(folder))
    return script


def test_the_model_list_is_slugs_with_their_names(fake_on_path: Path) -> None:
    listed = agy.parse_model_list(REAL_REQUEST_MODEL_LIST())

    assert listed == [
        ("gemini-3.1-pro-high", "Gemini 3.1 Pro (High)"),
        ("gemini-3.8-flash-high", "gemini-3.8-flash-high"),
    ]
    assert agy.parse_model_list(AGY_MODELS) == listed
    assert agy.parse_model_list("- gemini-4-hydrogen-medium - Hydrogen") == [
        ("gemini-4-hydrogen-medium", "Hydrogen")
    ]
    assert agy.parse_model_list("Error: not signed in\nTip: run agy login") == []


def test_the_picker_names_google_as_the_vendor() -> None:
    models = model_choices(AgyProvider())["models"]

    assert models[0]["vendor"] == "google" and models[0]["value"] == "gemini-3.1-pro-high"


@pytest.mark.parametrize(
    ("env", "status", "reason"),
    [
        ({}, "available", "; logged in"),
        ({"FAKE_AGY_NO_LOGIN": "1"}, "not_logged_in", "not logged in: Not signed in."),
        ({"FAKE_AGY_VERSION": "1.5.20"}, "not_installed", "1.5.20 is older than 1.6"),
    ],
)
def test_the_check_reads_the_version_and_the_login(
    fake_on_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    env: dict[str, str],
    status: str,
    reason: str,
) -> None:
    for name, value in env.items():
        monkeypatch.setenv(name, value)

    found = REAL_PROBE(AgyProvider())

    assert found.status == status and reason in found.reason


# -- turns through the runner on the fake CLI ---------------------------------------------------


@pytest.fixture
def agy_turns(orch, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeAgy as `agy`, here and in runners. Returns the project."""
    monkeypatch.setenv("ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,agy=fakeprovider:FakeAgy")
    monkeypatch.setitem(providers.PROVIDERS, "agy", FakeAgy())
    return project


def finished(orch, agent_id: str) -> None:
    idle, _ = orch.wait([agent_id], timeout=60)
    assert idle


def test_a_turn_and_its_resumed_turn(orch, agy_turns: str) -> None:
    agent, first = orch.spawn(agy_turns, "hello TOOL TOKENS 1000", provider="agy")
    finished(orch, agent.id)

    run = orch.store.get_run(first.id)
    assert run.status is RunStatus.DONE, run.error
    assert run.result.startswith("done: ") and "Looking." not in run.result
    assert orch.store.get_agent(agent.id).session_id == agy_dialect.SESSION
    (seen,) = agy_runs(config.run_dir(first.id))
    assert "--conversation" not in seen["argv"]
    assert seen["prompt"].endswith("\n\n---\n\nhello TOOL TOKENS 1000")  # the role opens it
    usage = orch.store.usage_of(agent.id)[first.id]
    tokens = (usage.input_tokens, usage.output_tokens, usage.cache_read_tokens)
    assert tokens == (1500, 100, 2000)
    assert run.cost_usd is None and usage.cumulative is False
    tools = [e.text for e in orch.store.events(agent.id) if e.kind == "tool"]
    assert tools == ['view_file {"AbsolutePath": "README.md"}']

    second = orch.send(agent.id, "FAIL")
    finished(orch, agent.id)

    run = orch.store.get_run(second.id)
    assert run.status is RunStatus.FAILED and run.error == "boom"
    (seen,) = agy_runs(config.run_dir(second.id))
    assert option(seen["argv"], "--conversation") == agy_dialect.SESSION
    assert seen["prompt"].startswith("## Identity\n") and "## Context" not in seen["prompt"]


def test_a_lost_conversation_goes_on_from_a_summary(
    orch, agy_turns: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent, _ = orch.spawn(agy_turns, "The login fails", provider="agy", worktree=False)
    finished(orch, agent.id)
    monkeypatch.setenv("FAKE_AGY_LOST", "1")

    run = orch.send(agent.id, "Go on")
    finished(orch, agent.id)

    run = orch.store.get_run(run.id)
    assert run.status is RunStatus.DONE, run.error
    (seen,) = agy_runs(config.run_dir(run.id))
    assert "--conversation" not in seen["argv"]
    assert "The login fails" in seen["prompt"] and seen["prompt"].endswith("Go on")


def test_a_turn_without_a_login_fails_with_the_clis_words(
    orch, agy_turns: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FAKE_AGY_NO_LOGIN", "1")
    agent, run = orch.spawn(agy_turns, "hello", provider="agy", worktree=False)
    finished(orch, agent.id)

    failed = orch.store.get_run(run.id)
    assert failed.status is RunStatus.FAILED and failed.error == agy_dialect.NO_LOGIN


def test_an_agy_agent_cannot_compact(orch, project: str, monkeypatch) -> None:
    monkeypatch.setattr(type(orch), "_launch", lambda self, run: None)
    agent, run = orch.spawn(project, "task", provider="agy", worktree=False)
    orch.store.finish_run(run.id, RunStatus.DONE, result="ok")
    orch.store.set_session(agent.id, "c-1")

    with pytest.raises(OrchestratorError, match="the agy provider has no way to compact"):
        orch.compact(agent.id)
