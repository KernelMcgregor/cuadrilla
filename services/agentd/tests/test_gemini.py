"""The Gemini CLI provider (providers/gemini.py): its command line, the turn's settings file
with the `orch` MCP server and the shell policy, the stream, the model list and the login
check; and turns through the runner on the fake CLI (tests/fakecli/gemini.py). No real
`gemini` runs."""

from __future__ import annotations

import json
import sys
import tomllib
from dataclasses import replace
from pathlib import Path

import pytest
from conftest import GEMINI_MODELS, REAL_PROBE
from fakecli import ENGINE
from fakecli import gemini as gemini_dialect
from fakeprovider import FakeGemini, gemini_runs

from agentd import config, providers
from agentd.errors import OrchestratorError
from agentd.models import Agent, RunStatus
from agentd.providers import McpServer, RunContext, gemini, kit
from agentd.providers.base import model_choices
from agentd.providers.gemini import GeminiProvider

# The real lookup; conftest replaces the module attribute with a recorded answer.
REAL_REQUEST_MODEL_LIST = gemini.request_model_list
AGENT_ID = "fix-login-3f2a"
OWN = McpServer(command="python", args=["-m", "agentd.mcp_server"], env={"A": "1"})
line = gemini_dialect.Dialect.line


@pytest.fixture(autouse=True)
def user_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The user's own `.gemini` folder, empty, and no login or defaults in the environment."""
    path = tmp_path / "user-home" / ".gemini"
    path.mkdir(parents=True)
    monkeypatch.setenv("GEMINI_CLI_HOME", str(path.parent))
    monkeypatch.setenv("HOME", str(path.parent))
    monkeypatch.setenv("GEMINI_CLI_SYSTEM_SETTINGS_PATH", str(tmp_path / "machine/settings.json"))
    for name in (
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "GOOGLE_CLOUD_LOCATION",
        "GOOGLE_CLOUD_PROJECT",
        "GOOGLE_CLOUD_PROJECT_ID",
        "GOOGLE_GEMINI_BASE_URL",
        "GOOGLE_GENAI_USE_GCA",
        "GOOGLE_GENAI_USE_VERTEXAI",
        gemini.DEFAULTS_ENV,
        gemini.MACHINE_DEFAULTS_ENV,
    ):
        monkeypatch.delenv(name, raising=False)
    return path


def context(tmp_path: Path, prompt: str = "do it", **agent_fields) -> RunContext:
    agent = Agent(
        id=AGENT_ID,
        project="my-app",
        name="a",
        role="worker",
        provider="gemini",
        cwd="/w",
        **agent_fields,
    )
    return RunContext(agent=agent, prompt=prompt, system_prompt="ROLE", scratch=tmp_path)


def option(argv: list[str], name: str) -> str | None:
    return argv[argv.index(name) + 1] if name in argv else None


def settings_of(invocation) -> dict:
    return json.loads(invocation.private_files[Path(invocation.env[gemini.DEFAULTS_ENV])])


# -- the command line ---------------------------------------------------------------------------


def test_a_first_turn_is_headless_with_the_role_and_prompt_on_stdin(tmp_path: Path) -> None:
    built = GeminiProvider().invocation(context(tmp_path))

    assert built.argv == [
        *("gemini", "--output-format", "stream-json", "--skip-trust"),
        *("--approval-mode", "auto_edit"),
    ]
    assert built.stdin == "ROLE\n\n---\n\ndo it"
    assert built.env["NO_BROWSER"] == "true"
    # A lead's shell sets these; with one of them the CLI takes no prompt from stdin.
    assert built.unset_env == ["GEMINI_CLI_IN_SHELL", "GEMINI_CLI_NESTED_SESSION"]


def test_a_resumed_turn_takes_the_session_and_model_and_notes_an_effort(tmp_path: Path) -> None:
    ctx = context(tmp_path, session_id="s-1", permission="yolo")
    ctx.model, ctx.effort = "gemini-2.5-pro", "high"

    built = GeminiProvider().invocation(ctx)

    assert option(built.argv, "--resume") == "s-1"
    assert option(built.argv, "--model") == "gemini-2.5-pro"
    assert option(built.argv, "--approval-mode") == "yolo"
    assert built.stdin == "do it"
    assert built.notes == ["effort high is ignored: Gemini CLI has no option for it"]


def test_a_prompt_is_never_read_as_a_command_of_the_cli(tmp_path: Path) -> None:
    built = GeminiProvider().invocation(context(tmp_path, "/quit now", session_id="s-1"))

    assert built.stdin == "\n/quit now"


def test_another_permission_mode_is_refused(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="default or yolo, not 'plan'"):
        GeminiProvider().invocation(context(tmp_path, permission="plan"))


def test_the_answer_schema_is_asked_for_in_the_prompt(tmp_path: Path) -> None:
    ctx = context(tmp_path)
    ctx.output_schema = {"type": "object"}
    provider = GeminiProvider()

    built = provider.invocation(ctx)
    stream = provider.stream()
    stream.feed(json.dumps(line("message", role="assistant", content='{"ok": true}')))
    *_, event = stream.feed(json.dumps(line("result", status="success")))

    assert kit.SCHEMA_ASK in built.stdin
    assert event.structured == {"ok": True}


def test_the_attach_command_opens_the_session(tmp_path: Path) -> None:
    agent = context(tmp_path, session_id="s-1").agent
    assert GeminiProvider().attach_command(agent) == ["gemini", "--resume", "s-1"]


def test_an_effort_is_refused_as_there_is_none(orch, project: str) -> None:
    with pytest.raises(OrchestratorError, match=r"gemini has no effort 'high' \(it takes none\)"):
        orch.spawn(project, "task", provider="gemini", effort="high")


# -- the turn's settings: the orch server and the shell policy ----------------------------------


@pytest.mark.parametrize("lead", [True, False])
def test_the_orch_server_is_trusted_with_the_agents_own_tools(tmp_path: Path, lead: bool) -> None:
    built = GeminiProvider().invocation(replace(context(tmp_path), mcp=OWN, lead=lead))

    server = settings_of(built)["mcpServers"]["orch"]
    assert (server["command"], server["args"]) == (OWN.command, OWN.args)
    assert server["trust"] is True and server["timeout"] == 3_600_000
    assert server.get("includeTools") == (None if lead else list(kit.MESSAGING_TOOLS))
    machine = str(tmp_path / "machine" / "system-defaults.json")
    assert server["env"] == {"A": "1", gemini.MACHINE_DEFAULTS_ENV: machine}
    assert Path(built.env[gemini.DEFAULTS_ENV]).is_relative_to(config.agent_files_dir(AGENT_ID))


def test_the_default_mode_allows_shell_commands_below_the_users_own_rules(
    tmp_path: Path, user_home: Path
) -> None:
    (user_home / "policies").mkdir()

    built = GeminiProvider().invocation(context(tmp_path))

    # The user's folder is named too: a path here would otherwise take its place.
    own, policy = settings_of(built)["policyPaths"]
    assert own == str(user_home / "policies")
    (rule,) = tomllib.loads(built.private_files[Path(policy)])["rule"]
    assert "run_shell_command" in rule["toolName"] and rule["decision"] == "allow"
    assert rule["priority"] == 0 and rule["modes"] == ["autoEdit"]


def test_policies_the_user_put_elsewhere_do_not_bring_the_folder_back(
    tmp_path: Path, user_home: Path
) -> None:
    (user_home / "policies").mkdir()
    (user_home / "settings.json").write_text('{"policyPaths": ["~/rules"]}')

    built = GeminiProvider().invocation(context(tmp_path))

    assert len(settings_of(built)["policyPaths"]) == 1


def test_yolo_needs_no_policy(tmp_path: Path) -> None:
    built = GeminiProvider().invocation(context(tmp_path, permission="yolo"))

    assert "policyPaths" not in settings_of(built) and len(built.private_files) == 1


def test_the_machines_defaults_stay_also_in_a_nested_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    machine = tmp_path / "defaults.json"
    machine.write_text('{"mcpServers": {"docs": {"command": "d"}}, "ui": {"theme": "x"}}')
    # In a turn a lead started, the CLI's own variable names the lead's file.
    monkeypatch.setenv(gemini.DEFAULTS_ENV, str(tmp_path / "a-leads-own.json"))
    monkeypatch.setenv(gemini.MACHINE_DEFAULTS_ENV, str(machine))

    settings = settings_of(GeminiProvider().invocation(replace(context(tmp_path), mcp=OWN)))

    assert list(settings["mcpServers"]) == ["docs", "orch"] and settings["ui"] == {"theme": "x"}


def test_unreadable_machine_defaults_are_left_out_with_a_note(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    machine = tmp_path / "defaults.json"
    machine.write_text("// a comment\n{}")
    monkeypatch.setenv(gemini.DEFAULTS_ENV, str(machine))

    built = GeminiProvider().invocation(context(tmp_path))

    assert built.notes == [f"{machine} is left out of this turn: it is not plain JSON"]


# -- the stream ---------------------------------------------------------------------------------


def test_the_stream_becomes_events() -> None:
    stream = gemini.Stream()
    denied = {"type": "policy_violation", "message": "denied by policy"}
    fed = [
        line("init", session_id="s-1", model="auto"),
        line("message", role="user", content="the prompt"),
        line("message", role="assistant", content="Look", delta=True),
        line("message", role="assistant", content="ing.", delta=True),
        line("tool_use", tool_name="web_fetch", tool_id="t", parameters={"url": "u"}),
        line("tool_result", tool_id="t", status="error", error=denied),
        line("tool_result", tool_id="t", status="success", output="fine"),
        line("error", severity="warning", message="Loop detected"),
        line("error", severity="error", message="empty response"),
    ]

    events = [event for data in fed for event in stream.feed(json.dumps(data))]

    assert [(e.kind, e.text) for e in events] == [
        ("session", ""),
        ("text", "Looking."),
        ("tool", 'web_fetch {"url": "u"}'),
        ("tool_result", "error: denied by policy"),
        ("tool_done", ""),
        ("info", "Loop detected"),
        ("error", "empty response"),
    ]
    assert (events[0].session_id, events[0].model) == ("s-1", None)  # `auto` is an alias


@pytest.mark.parametrize(
    ("tool", "output", "ok"),
    [
        ("read_file", "text", True),
        ("run_shell_command", "1 failed", None),  # the CLI says `success` all the same
        ("run_shell_command", "Command exited with code: 1", False),
    ],
)
def test_a_shell_commands_outcome_is_only_known_when_the_cli_says_so(
    tool: str, output: str, ok: bool | None
) -> None:
    stream = gemini.Stream()
    stream.feed(json.dumps(line("tool_use", tool_name=tool, tool_id="t", parameters={})))

    (event,) = stream.feed(
        json.dumps(line("tool_result", tool_id="t", status="success", output=output))
    )

    assert (event.call.id, event.call.ok, event.call.output) == ("t", ok, output)


def test_the_result_is_the_last_text_with_the_turns_tokens() -> None:
    stream = gemini.Stream()
    stream.feed(json.dumps(line("message", role="assistant", content="Done.")))
    small = {"total_tokens": 5}
    stats = {
        **{"total_tokens": 1125, "input_tokens": 1000, "output_tokens": 100},
        **{"cached": 400, "input": 600, "models": {"small": small, "big": {"total_tokens": 1120}}},
    }

    text, result = stream.feed(json.dumps(line("result", status="success", stats=stats)))

    assert (text.kind, result.kind, result.text) == ("text", "result", "Done.")
    usage = result.usage
    assert not result.is_error and usage.model == "big" and result.cost_usd is None
    # The thinking is in the total only; it counts as output.
    tokens = (usage.input_tokens, usage.cache_read_tokens, usage.output_tokens)
    assert tokens == (600, 400, 125)


def test_a_stream_cut_off_keeps_the_text() -> None:
    stream = gemini.Stream()
    stream.feed(json.dumps(line("message", role="assistant", content="Half")))

    assert [(e.kind, e.text) for e in stream.finish(143)] == [("text", "Half")]


# -- models, version and login ------------------------------------------------------------------


@pytest.fixture
def fake_on_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The fake CLI as `gemini`, alone on PATH."""
    folder = tmp_path / "bin"
    folder.mkdir()
    script = folder / "gemini"
    script.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{ENGINE}" gemini "$@"\n')
    script.chmod(0o755)
    monkeypatch.setenv("PATH", str(folder))
    return script


def test_the_model_list_is_ids_with_their_names(fake_on_path: Path) -> None:
    listed = gemini.parse_model_list(REAL_REQUEST_MODEL_LIST())

    assert listed == [("auto", "Auto"), ("gemini-2.5-pro", "gemini-2.5-pro")]
    assert gemini.parse_model_list(GEMINI_MODELS) == listed
    assert gemini.parse_model_list("Error: no") == [] == gemini.parse_model_list("null")


def test_the_picker_names_google_as_the_vendor() -> None:
    models = model_choices(GeminiProvider())["models"]

    assert models[0] == {"value": "auto", "label": "Auto", "vendor": "google"}


def selected(kind: str) -> str:
    return json.dumps({"security": {"auth": {"selectedType": kind}}})


@pytest.mark.parametrize(
    ("settings", "env", "status", "reason"),
    [
        (None, {}, "not_logged_in", "not logged in"),
        (None, {"GEMINI_API_KEY": "placeholder"}, "available", "; logged in"),
        (selected("gemini-api-key"), {}, "available", "login not checked"),  # the keychain
        (selected("vertex-ai"), {"GOOGLE_API_KEY": "placeholder"}, "available", "; logged in"),
        (selected("vertex-ai"), {}, "available", "login not checked"),
        (selected("oauth-personal"), {}, "unknown", "Gemini Code Assist licence"),
        (None, {"GOOGLE_GENAI_USE_GCA": "true"}, "unknown", "Gemini Code Assist licence"),
        ("// a comment\n{}", {}, "available", "login not checked"),
        (None, {"FAKE_GEMINI_VERSION": "0.40.0"}, "not_installed", "0.40.0 is older than 0.74"),
    ],
)
def test_the_check_reads_the_version_and_which_login_is_set(
    fake_on_path: Path,
    user_home: Path,
    monkeypatch: pytest.MonkeyPatch,
    settings: str | None,
    env: dict[str, str],
    status: str,
    reason: str,
) -> None:
    if settings:
        (user_home / "settings.json").write_text(settings)
    for name, value in env.items():
        monkeypatch.setenv(name, value)

    found = REAL_PROBE(GeminiProvider())

    assert found.status == status and reason in found.reason


def test_a_dotenv_file_may_hold_the_key(fake_on_path: Path, user_home: Path) -> None:
    (user_home / ".env").write_text("")

    found = REAL_PROBE(GeminiProvider())

    assert found.status == "available" and "login not checked" in found.reason


# -- turns through the runner on the fake CLI ---------------------------------------------------


@pytest.fixture
def gemini_turns(orch, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeGemini as `gemini`, here and in runners. Returns the project."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,gemini=fakeprovider:FakeGemini"
    )
    monkeypatch.setitem(providers.PROVIDERS, "gemini", FakeGemini())
    return project


def finished(orch, agent_id: str) -> None:
    idle, _ = orch.wait([agent_id], timeout=60)
    assert idle


def test_a_turn_and_its_resumed_turn(orch, gemini_turns: str) -> None:
    agent, first = orch.spawn(gemini_turns, "hello TOOL TOKENS 1000", provider="gemini")
    finished(orch, agent.id)

    run = orch.store.get_run(first.id)
    assert run.status is RunStatus.DONE, run.error
    assert run.result.startswith("done: ") and "Looking." not in run.result
    assert orch.store.get_agent(agent.id).session_id == gemini_dialect.SESSION
    (seen,) = gemini_runs(config.run_dir(first.id))
    assert "--resume" not in seen["argv"]
    assert seen["prompt"].endswith("\n\n---\n\nhello TOOL TOKENS 1000")  # the role opens it
    assert seen["mode"] == "0o600"
    assert seen["policies"]["policy.toml"].startswith(gemini.SHELL_POLICY)
    assert seen["settings"]["mcpServers"]["orch"]["env"]["ORCH_AGENT_ID"] == agent.id
    folder = config.agent_files_dir(agent.id) / gemini.FILES_DIR
    assert list(folder.iterdir()) == []  # the files go with the turn
    usage = orch.store.usage_of(agent.id)[first.id]
    tokens = (usage.input_tokens, usage.output_tokens, usage.cache_read_tokens)
    assert tokens == (1500, 110, 2000) and usage.model == gemini_dialect.MODEL
    assert run.cost_usd is None and usage.cumulative is False
    tools = [e.text for e in orch.store.events(agent.id) if e.kind == "tool"]
    assert tools == ['read_file {"file_path": "README.md"}']

    second = orch.send(agent.id, "FAIL")
    finished(orch, agent.id)

    run = orch.store.get_run(second.id)
    assert run.status is RunStatus.FAILED and run.error == "boom"
    (seen,) = gemini_runs(config.run_dir(second.id))
    assert option(seen["argv"], "--resume") == gemini_dialect.SESSION
    assert seen["prompt"].startswith("## Identity\n") and "## Context" not in seen["prompt"]


def test_a_session_gemini_cleaned_up_goes_on_from_a_summary(
    orch, gemini_turns: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent, _ = orch.spawn(gemini_turns, "The login fails", provider="gemini", worktree=False)
    finished(orch, agent.id)
    monkeypatch.setenv("FAKE_GEMINI_LOST", "1")

    run = orch.send(agent.id, "Go on")
    finished(orch, agent.id)

    run = orch.store.get_run(run.id)
    assert run.status is RunStatus.DONE, run.error
    (seen,) = gemini_runs(config.run_dir(run.id))
    assert "--resume" not in seen["argv"]
    assert "The login fails" in seen["prompt"] and seen["prompt"].endswith("Go on")


def test_a_turn_without_a_login_fails_with_the_clis_words(
    orch, gemini_turns: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FAKE_GEMINI_NO_LOGIN", "1")
    agent, run = orch.spawn(gemini_turns, "hello", provider="gemini", worktree=False)
    finished(orch, agent.id)

    failed = orch.store.get_run(run.id)
    assert failed.status is RunStatus.FAILED and failed.error == gemini_dialect.NO_LOGIN


def test_a_gemini_agent_cannot_compact(orch, project: str, monkeypatch) -> None:
    monkeypatch.setattr(type(orch), "_launch", lambda self, run: None)
    agent, run = orch.spawn(project, "task", provider="gemini", worktree=False)
    orch.store.finish_run(run.id, RunStatus.DONE, result="ok")
    orch.store.set_session(agent.id, "s-1")

    with pytest.raises(OrchestratorError, match="the gemini provider has no way to compact"):
        orch.compact(agent.id)
