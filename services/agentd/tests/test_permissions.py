"""What agents may do without asking (permissions.py, approvals.py, ADR 0028): each program's own
options at each level, the deny list in all of them, and a turn that stops to ask the owner in
the Inbox and goes on with their answer. The fake CLIs play the programs."""

from __future__ import annotations

import json
import os
import re
import socket
import subprocess
import sys
import time
import tomllib
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fakeprovider import (
    FakeClaude,
    FakeDroid,
    FakeGemini,
    FakeOpencode,
    claude_runs,
)
from starlette.testclient import TestClient
from typer.testing import CliRunner

from agentd import (
    approvals,
    automation,
    cli,
    config,
    decisions,
    overnight,
    owner,
    permissions,
    providers,
    runner,
    step_runs,
)
from agentd.core import overnight as overnight_ops
from agentd.errors import OrchestratorError
from agentd.gui import locate
from agentd.models import Agent, Ask, RunStatus
from agentd.permissions import ALL_BUT_DENIED, EDIT, SAFE_COMMANDS
from agentd.providers.base import Planning, RunContext
from agentd.service import Orchestrator
from agentd.web import serve
from agentd.web.app import app

LEVELS = (EDIT, SAFE_COMMANDS, ALL_BUT_DENIED)
DENIED = [
    "sudo rm x",
    "git push --force",
    "git push origin next --force",
    "git push -f origin next",
    "git -C ../app push origin +next",
    "git push origin --delete old",
    "rm -rf /",
    "rm -rf ~",
    "npm publish",
    "npm publish --tag beta",
    "gh repo delete my-app --yes",
]
LEFT = [
    "git push -u origin fix-login",
    "git push --force-with-lease origin fix-login",
    'git commit -m "push --force is refused"',
    "rm -rf /tmp/build",
    "rm -rf build",
    "sudoku",
    "npm run publish-docs",
]


def built(provider: str, tmp_path: Path, may: str | None, **fields) -> providers.base.Invocation:
    commands = fields.pop("allowed_commands", ())
    agent = Agent(
        id="fix-login-3f2a", project="my-app", name="a", role="worker", provider=provider,
        cwd="/w", **fields,
    )  # fmt: skip
    ctx = RunContext(agent=agent, prompt="do it", system_prompt="ROLE", scratch=tmp_path)
    ctx.may, ctx.allowed_commands = may, commands
    ctx.mcp_config = tmp_path / "mcp.json"
    return providers.get(provider).invocation(ctx)


def option(argv: list[str], name: str) -> str | None:
    return argv[argv.index(name) + 1] if name in argv else None


def options(argv: list[str], name: str) -> list[str]:
    return [value for flag, value in zip(argv, argv[1:], strict=False) if flag == name]


@pytest.fixture(autouse=True)
def user_homes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    home = tmp_path / "user-home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("GEMINI_CLI_HOME", str(home))
    monkeypatch.setenv("CURSOR_CONFIG_DIR", str(home / ".cursor"))
    return home


# -- the deny list ------------------------------------------------------------------------------


def test_the_levels_are_the_profiles_values() -> None:
    assert tuple(automation.CHOICES[automation.PERMISSIONS]) == LEVELS


@pytest.mark.parametrize("command", DENIED)
def test_the_deny_list_has(command: str) -> None:
    assert any(re.fullmatch(permissions.expression(each), command) for each in permissions.DENIED)
    text = json.dumps(command)[1:]
    assert any(re.match(permissions.json_expression(each), text) for each in permissions.DENIED)


@pytest.mark.parametrize("command", LEFT)
def test_the_deny_list_leaves(command: str) -> None:
    text = json.dumps(command)[1:] + ',"description":"git push --force"}'
    for each in permissions.DENIED:
        assert not re.fullmatch(permissions.expression(each), command), each
        assert not re.match(permissions.json_expression(each), text), each


def test_the_parts_of_a_command_are_found_outside_quotes() -> None:
    assert permissions.parts("npm test") == ["npm test"]
    command = "cd app && echo 'a; b' 2>&1 | tee \"x|y\"; ls"
    assert permissions.parts(command) == [
        command, "cd app", "echo 'a; b' 2>&1", 'tee "x|y"', "ls",
    ]  # fmt: skip


# -- each program's own options -----------------------------------------------------------------


@pytest.mark.parametrize("may", LEVELS)
def test_claude_gets_a_mode_and_the_deny_list(tmp_path: Path, may: str) -> None:
    invocation = built("claude", tmp_path, may)
    argv = invocation.argv

    mode = {EDIT: "acceptEdits", SAFE_COMMANDS: "auto", ALL_BUT_DENIED: None}[may]
    assert option(argv, "--permission-mode") == mode
    assert ("--dangerously-skip-permissions" in argv) == (may == ALL_BUT_DENIED)
    deny = json.loads(option(argv, "--settings"))["permissions"]["deny"]
    assert {"Bash(sudo *)", "Bash(git push * --force)"} <= set(deny)
    assert {"AskUserQuestion", "EnterPlanMode", "ExitPlanMode"} <= set(deny)
    assert invocation.asks and option(argv, "--permission-prompt-tool") == "stdio"
    assert option(argv, "--input-format") == "stream-json"


def test_an_agents_own_mode_wins_and_the_deny_list_stays(tmp_path: Path) -> None:
    argv = built("claude", tmp_path, ALL_BUT_DENIED, permission="acceptEdits").argv
    assert option(argv, "--permission-mode") == "acceptEdits"
    assert "--dangerously-skip-permissions" not in argv
    assert "Bash(sudo *)" in option(argv, "--settings")
    assert 'sandbox_mode="read-only"' in built("codex", tmp_path, EDIT, permission="read-only").argv


@pytest.mark.parametrize("may", LEVELS)
def test_codex_and_cursor_never_leave_their_sandbox(tmp_path: Path, may: str) -> None:
    argv = built("codex", tmp_path, may).argv
    assert 'sandbox_mode="workspace-write"' in argv and 'approval_policy="never"' in argv

    invocation = built("cursor", tmp_path, may)
    assert option(invocation.argv, "--sandbox") == "enabled" and "--force" not in invocation.argv
    (settings,) = (
        json.loads(text) for path, text in invocation.private_files.items()
        if path.name == "cli-config.json"
    )  # fmt: skip
    assert settings["permissions"]["deny"] == ["Shell(sudo)", "Shell(doas)", "Shell(su)"]


def test_opencode_asks_for_commands_or_approves_all(tmp_path: Path) -> None:
    def rules(may: str, **fields) -> tuple[list[str], list[dict]]:
        invocation = built("opencode", tmp_path, may, **fields)
        content = json.loads(invocation.env["OPENCODE_CONFIG_CONTENT"])
        return invocation.argv, [r for r in content["permissions"] if r["action"] == "shell"]

    argv, shell = rules(EDIT, allowed_commands=("cat *.md | wc",))
    assert "--auto" not in argv
    assert [(r["resource"], r["effect"]) for r in shell[:4]] == [
        ("*", "ask"), ("cat ?.md | wc", "allow"), ("cat ?.md", "allow"), ("wc", "allow"),
    ]  # fmt: skip
    assert {r["effect"] for r in shell[4:]} == {"deny"}  # after them: the last match holds
    argv, shell = rules(SAFE_COMMANDS)
    assert "--auto" not in argv and {r["effect"] for r in shell} == {"deny"}
    argv, shell = rules(ALL_BUT_DENIED)
    assert "--auto" in argv and {r["effect"] for r in shell} == {"deny"}


def test_gemini_runs_commands_from_the_second_level_on(tmp_path: Path) -> None:
    def policy(may: str, **fields) -> tuple[str | None, list[dict]]:
        invocation = built("gemini", tmp_path, may, **fields)
        (text,) = (t for p, t in invocation.private_files.items() if p.name == "policy.toml")
        return option(invocation.argv, "--approval-mode"), tomllib.loads(text)["rule"]

    mode, rules = policy(EDIT, allowed_commands=("npm test",))
    assert mode == "auto_edit"
    allows = [r for r in rules if r["decision"] == "allow"]
    assert [r["commandRegex"] for r in allows] == ['npm test"']
    mode, rules = policy(SAFE_COMMANDS)
    assert mode == "auto_edit" and "run_shell_command" in rules[0]["toolName"]
    mode, rules = policy(ALL_BUT_DENIED)
    assert mode == "yolo" and {r["decision"] for r in rules} == {"deny"}
    assert len(rules) == len(permissions.DENIED)


def test_antigravity_keeps_the_users_own_rules(tmp_path: Path, user_homes: Path) -> None:
    folder = user_homes / ".gemini" / "antigravity-cli"
    folder.mkdir(parents=True)
    own = {"permissions": {"ask": ["command(make)"], "deny": ["command(curl)"]}}
    (folder / "settings.json").write_text(json.dumps(own))

    for may in LEVELS:
        invocation = built("agy", tmp_path, may)
        settings = json.loads(option(invocation.argv, "--settings"))
        wanted = "request-review" if may == EDIT else "always-proceed"
        assert settings["toolPermission"] == wanted
        assert settings["permissions"]["ask"] == ["command(make)"]
        deny = settings["permissions"]["deny"]
        assert deny[:2] == ["command(curl)", "command(regex:^sudo( .*)?$)"]
        assert "--dangerously-skip-permissions" not in invocation.argv

    (folder / "settings.json").write_text("{")
    assert "could not be read" in built("agy", tmp_path, EDIT).notes[0]


def test_grok_allows_commands_or_approves_all_but_the_deny_list(tmp_path: Path) -> None:
    for may in LEVELS:
        argv = built("grok", tmp_path, may).argv
        assert ("Bash" in options(argv, "--allow")) == (may == SAFE_COMMANDS)
        assert ("--always-approve" in argv) == (may == ALL_BUT_DENIED)
        assert "Bash(sudo *)" in options(argv, "--deny")


def test_droid_edits_or_runs_commands_and_blocks_the_deny_list(tmp_path: Path) -> None:
    for may in LEVELS:
        invocation = built("droid", tmp_path, may)
        assert option(invocation.argv, "--auto") == ("low" if may == EDIT else "medium")
        settings = Path(option(invocation.argv, "--settings"))
        rules = json.loads(invocation.private_files[settings])
        assert {"block"} == {r["decision"] for r in rules["permissionRules"]["rules"]}


# -- a turn that would ask ----------------------------------------------------------------------


@pytest.fixture
def fakes(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """The fake Claude Code, OpenCode, Gemini CLI and Factory Droid, here and in runners. Returns
    the project, whose agents may only edit."""
    found = {
        "claude": FakeClaude,
        "opencode": FakeOpencode,
        "gemini": FakeGemini,
        "droid": FakeDroid,
    }
    names = [f"{name}=fakeprovider:{each.__name__}" for name, each in found.items()]
    monkeypatch.setenv("ORCH_PROVIDERS", ",".join(["fake=fakeprovider:FakeProvider", *names]))
    for name, each in found.items():
        monkeypatch.setitem(providers.PROVIDERS, name, each())
    orch.set_automation_profile(project, preset="hands-on")
    return project


def turn(orch: Orchestrator, agent_id: str, prompt: str | None = None):
    if prompt is not None:
        orch.send(agent_id, prompt)
    done, _ = orch.wait([agent_id], timeout=60)
    assert done, "agent did not finish in time"
    return orch.store.runs_of(agent_id)[-1]


def waiting(orch: Orchestrator) -> list[dict]:
    return [each for each in orch.list_decisions() if each["kind"] == approvals.KIND]


@pytest.mark.parametrize("role", ["worker", "lead"])
@pytest.mark.parametrize("provider", ["claude", "opencode", "gemini", "droid"])
def test_it_stops_asks_in_the_inbox_and_goes_on_once_allowed(
    orch: Orchestrator, fakes: str, provider: str, role: str
) -> None:
    agent = orch.create_agent(fakes, role=role, provider=provider)
    orch.store.set_plan_state(agent.id, None)  # a lead's plan is approved
    cwd = Path(orch.agent(agent.id).cwd)
    prompt = "RUN echo one >> ran.txt && echo two\nRUN echo later >> later.txt"

    run = turn(orch, agent.id, prompt)

    assert run.status is RunStatus.DONE, run.error
    (asked,) = waiting(orch)
    assert run.result == approvals.stopped(decisions.get(orch.store, asked["id"]))
    assert asked["question"] == (
        "May it run this command?\n```\necho one >> ran.txt && echo two\n```"
    )
    assert asked["options"] == [approvals.ALLOW, approvals.DENY]
    assert asked["candidate"] is None and "until you answer" in asked["without_answer"]
    assert not (cwd / "ran.txt").exists() and not (cwd / "later.txt").exists()

    orch.answer_decision(asked["id"], "1")
    message = turn(orch, agent.id).prompt
    assert "The owner allows it in this chat" in message
    run = turn(orch, agent.id, "RUN echo one >> ran.txt && echo two")
    assert run.status is RunStatus.DONE and "-> exit 0" in run.result, run.result
    assert (cwd / "ran.txt").read_text() == "one\n" and waiting(orch) == []


def test_a_planning_turn_asks_nobody(tmp_path: Path) -> None:
    agent = Agent(id="a-1", project="my-app", name="a", role="lead", provider="claude", cwd="/w")
    ctx = RunContext(agent=agent, prompt="plan it", system_prompt="ROLE", scratch=tmp_path)
    ctx.may = EDIT
    ctx.planning = Planning("a-1", tmp_path / "plans", "./plans", tmp_path / "record")
    invocation = providers.get("claude").invocation(ctx)
    assert option(invocation.argv, "--permission-mode") == "plan" and not invocation.asks
    deny = json.loads(option(invocation.argv, "--settings"))["permissions"]["deny"]
    assert "AskUserQuestion" in deny and "ExitPlanMode" not in deny


def test_what_is_refused_stays_refused_and_is_asked_again(orch: Orchestrator, fakes: str) -> None:
    agent = orch.create_agent(fakes, role="worker", provider="claude")
    turn(orch, agent.id, "RUN touch made.txt")
    (asked,) = waiting(orch)
    assert orch.answer_decision(asked["id"], "Use the Write tool.")["decision"]["answer"]
    message = turn(orch, agent.id).prompt
    assert "does not allow it" in message and "The owner says: Use the Write tool." in message
    turn(orch, agent.id, "RUN touch made.txt")
    assert len(waiting(orch)) == 1
    assert not (Path(orch.agent(agent.id).cwd) / "made.txt").exists()


def test_a_program_that_does_not_stop_is_ended(
    orch: Orchestrator, fakes: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FAKE_CLAUDE_DEAF", "1")
    agent = orch.create_agent(fakes, role="worker", provider="claude")
    run = turn(orch, agent.id, "RUN touch made.txt")
    assert run.status is RunStatus.DONE and len(waiting(orch)) == 1


def test_a_program_that_still_refuses_what_was_allowed_is_not_asked_about_again(
    orch: Orchestrator, fakes: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = orch.create_agent(fakes, role="worker", provider="opencode")
    turn(orch, agent.id, "RUN echo a # b*")
    (asked,) = waiting(orch)
    orch.answer_decision(asked["id"], "1")
    turn(orch, agent.id)
    with orch.store.connection() as conn:  # as if it had allowed another spelling
        conn.execute(
            "UPDATE decisions SET candidate = json_set(candidate, '$.command', json('false'))"
        )
    run = turn(orch, agent.id, "RUN echo a # b*")
    assert "-> ask" in run.result and waiting(orch) == []
    logged = [event.text for event in orch.store.events(agent.id)]
    assert runner.STILL_REFUSED in logged


def test_the_deny_list_is_refused_without_asking_on_autopilot(
    orch: Orchestrator, fakes: str
) -> None:
    orch.set_automation_profile(fakes, preset="autopilot")
    for provider in ("claude", "opencode", "gemini", "droid"):
        agent = orch.create_agent(fakes, role="worker", provider=provider)
        run = turn(orch, agent.id, "RUN sudo -n true\nRUN touch made.txt")
        assert "RUN sudo -n true -> den" in run.result, run.result
        assert "RUN touch made.txt -> exit 0" in run.result
    assert waiting(orch) == []


def test_only_the_same_request_in_the_same_chat_is_allowed(orch: Orchestrator, fakes: str) -> None:
    lead = orch.create_agent(fakes, role="lead", provider="claude")
    worker = orch.create_agent(fakes, role="worker", provider="claude", parent_id=lead.id)
    other = orch.create_agent(fakes, role="lead", provider="claude")
    request = Ask.of("Bash", {"command": "npm test", "description": "Test"}, "r1")
    asked = approvals.ask(orch.store, orch.agent(worker.id), request)
    assert approvals.ask(orch.store, orch.agent(worker.id), request).id == asked.id  # once
    decisions.answer(
        orch.store, asked.id, "1", lambda *_: 0, lambda d, _, g: approvals.prepare(d, g)
    )

    for agent_id, known in ((worker.id, True), (lead.id, True), (other.id, False)):
        allowed = approvals.allowed(orch.store, orch.agent(agent_id))
        assert (Ask.of("Bash", {"command": "npm test"}) in allowed) is known
        assert Ask.of("Bash", {"command": "npm test -- --all"}) not in allowed


def test_a_card_hides_secrets_and_shows_the_whole_request() -> None:
    secret = "ghp_" + "a" * 36
    shown = approvals.words(Ask.of("Bash", {"command": f"GH_TOKEN={secret} gh pr list"}))
    assert secret not in shown and "gh pr list" in shown
    long = "x" * 9000 + " && make deploy"  # what is allowed is shown to its end
    assert approvals.words(Ask.of("Bash", {"command": long})).endswith(" && make deploy\n```")
    assert approvals.words(Ask.of("Edit", {"file_path": "/etc/hosts"})).startswith(
        "May it change this file?"
    )
    assert approvals.words(Ask.of("mcp__db__query", {"sql": "x"})) == (
        'May it use mcp__db__query?\n```\n{"sql": "x"}\n```'
    )


def test_a_command_with_backticks_stays_code() -> None:
    command = "echo ```; rm *_old_*"
    shown = approvals.words(Ask.of("Bash", {"command": command}))
    assert shown == f"May it run this command?\n````\n{command}\n````"


def test_an_agent_cannot_answer_for_the_owner(
    orch: Orchestrator, fakes: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    agent = orch.create_agent(fakes, role="worker", provider="claude")
    asked = approvals.ask(orch.store, agent, Ask.of("Bash", {"command": "npm test"}))
    monkeypatch.setenv(runner.TURN_ENV, "1-x")
    with pytest.raises(OrchestratorError, match="only the owner"):
        orch.answer_decision(asked.id, "1")


def test_overnight_mode_refuses_and_the_agent_goes_on(orch: Orchestrator, fakes: str) -> None:
    agent = orch.create_agent(fakes, role="worker", provider="claude")
    turn(orch, agent.id, "RUN touch made.txt")
    (asked,) = waiting(orch)
    orch.start_overnight((datetime.now(UTC) + timedelta(hours=8)).isoformat())

    overnight_ops.tick(orch, lambda store, run: None)

    closed = decisions.get(orch.store, asked["id"])
    assert (closed.answer, closed.answered_by) == (approvals.DENY, "overnight")
    assert "Overnight mode answered for the owner." in turn(orch, agent.id).prompt
    assert approvals.allowed(orch.store, orch.agent(agent.id)) == set()


def test_the_owner_answers_over_http(orch: Orchestrator, fakes: str) -> None:
    agent = orch.create_agent(fakes, role="worker", provider="claude")
    asked = approvals.ask(orch.store, agent, Ask.of("Bash", {"command": "npm test"}))
    client = TestClient(app, base_url="http://localhost")
    reply = client.post(
        f"/api/decisions/{asked.id}/answer", json={"answer": approvals.ALLOW},
        headers={"origin": "http://localhost"},
    )  # fmt: skip
    assert reply.status_code == 200, reply.text
    assert approvals.allowed(orch.store, agent)
    turn(orch, agent.id)


def test_the_apps_service_takes_an_answer_only_with_the_owners_secret(
    orch: Orchestrator, fakes: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An agent can unset ORCH_TURN and call the service; it never holds the app's secret."""
    monkeypatch.setattr(owner, "_taken", None)
    monkeypatch.setenv(owner.ENV, "s3cret")
    serve.make("127.0.0.1", 0)  # the service takes the secret out of its environment
    assert owner.ENV not in os.environ and owner.held() == "s3cret"
    agent = orch.create_agent(fakes, role="worker", provider="claude")
    asked = approvals.ask(orch.store, agent, Ask.of("Bash", {"command": "npm test"}))
    client = TestClient(app, base_url="http://localhost")
    path, origin = f"/api/decisions/{asked.id}/answer", {"origin": "http://localhost"}

    for headers in (origin, {**origin, owner.HEADER: "guess"}):
        reply = client.post(path, json={"answer": approvals.ALLOW}, headers=headers)
        assert reply.status_code == 400
        assert reply.json()["error"].endswith("answer it in the app")
    assert decisions.get(orch.store, asked.id).answer is None

    reply = client.post(
        path, json={"answer": approvals.ALLOW}, headers={**origin, owner.HEADER: "s3cret"}
    )
    assert reply.status_code == 200, reply.text
    assert approvals.allowed(orch.store, agent)


def test_overnight_mode_still_answers_in_the_apps_service(
    orch: Orchestrator, fakes: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(owner.ENV, "s3cret")
    agent = orch.create_agent(fakes, role="worker", provider="claude")
    asked = approvals.ask(orch.store, agent, Ask.of("Bash", {"command": "npm test"}))
    orch.answer_decision(asked.id, approvals.DENY, by=overnight.BY)
    assert decisions.get(orch.store, asked.id).answered_by == overnight.BY


@pytest.fixture
def serving(orch: Orchestrator) -> Iterator[Callable[[str | None], None]]:
    """Starts this home's service in a process of its own, as the desktop app does (with the
    owner's secret) or as a terminal does (without), and waits until it listens."""
    started: list[subprocess.Popen] = []

    def start(secret: str | None) -> None:
        env = {name: value for name, value in os.environ.items() if name != owner.ENV}
        if secret:
            env[owner.ENV] = secret
        command = [sys.executable, "-m", "agentd", "web", "--port", "0"]
        started.append(subprocess.Popen(command, env=env))
        record = serve.owner_record_path() if secret else serve.record_path()
        deadline = time.monotonic() + 60  # a loaded machine can take a while
        while not record.exists():
            assert started[-1].poll() is None and time.monotonic() < deadline, "it didn't start"
            time.sleep(0.05)

    yield start
    for process in started:
        process.terminate()
        process.wait(timeout=30)


def asked_of_each_kind(orch: Orchestrator, project: str) -> tuple[int, int, int]:
    """An open request for approval, a step's question and a plain question."""
    agent = orch.create_agent(project, role="worker", provider="claude")
    return (
        approvals.ask(orch.store, agent, Ask.of("Bash", {"command": "npm test"})).id,
        decisions.record(
            orch.store, agent, "Is it good?", ["Approve", "Send back"], None, kind=step_runs.KIND
        ).id,
        decisions.record(orch.store, agent, "Which port?", ["8080", "9090"], None).id,
    )


def test_decide_leaves_the_owners_answers_to_the_app_while_it_serves(
    orch: Orchestrator, fakes: str, serving: Callable[[str | None], None]
) -> None:
    """`decide` writes the state itself, so an agent that unset ORCH_TURN would get through."""
    approval, step, question = asked_of_each_kind(orch, fakes)
    serving("s3cret")

    for number in (approval, step):
        refused = CliRunner().invoke(cli.app, ["decide", str(number), "1"])
        assert refused.exit_code == 1
        assert "only the owner" in refused.output and "answer it in the app" in refused.output
        assert decisions.get(orch.store, number).state == decisions.OPEN

    answered = CliRunner().invoke(cli.app, ["decide", str(question), "1"])
    assert answered.exit_code == 0, answered.output
    gone = CliRunner().invoke(cli.app, ["decide", "999", "1"])
    assert gone.exit_code == 1 and "in the app" not in gone.output


def test_decide_still_asks_the_apps_service_when_another_one_serves_the_home(
    orch: Orchestrator, fakes: str, serving: Callable[[str | None], None]
) -> None:
    """A later server without the secret replaces run/web.json, not the app's own record."""
    approval, _, _ = asked_of_each_kind(orch, fakes)
    serving("s3cret")
    serve.record_path().unlink()  # so that `serving` waits for the second one's
    serving(None)
    refused = CliRunner().invoke(cli.app, ["decide", str(approval), "1"])
    assert refused.exit_code == 1 and "answer it in the app" in refused.output
    assert decisions.get(orch.store, approval).state == decisions.OPEN


def test_an_app_service_too_busy_to_answer_still_counts(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(locate, "OWNER_PING_TIMEOUT", 0.2)
    with socket.create_server(("127.0.0.1", 0)) as busy:  # accepts, and never answers
        record = {"host": "127.0.0.1", "port": busy.getsockname()[1]}
        serve.owner_record_path().write_text(json.dumps(record))
        assert locate.app_answers()
    assert not locate.app_answers()  # a record left by a service that is gone


@pytest.mark.parametrize("serves", [True, False])
def test_decide_answers_an_approval_without_the_apps_service(
    orch: Orchestrator, fakes: str, serving: Callable[[str | None], None], serves: bool
) -> None:
    approval, _, _ = asked_of_each_kind(orch, fakes)
    if serves:
        serving(None)
    answered = CliRunner().invoke(cli.app, ["decide", str(approval), "1"])
    assert answered.exit_code == 0, answered.output
    assert decisions.get(orch.store, approval).answer == approvals.ALLOW


def test_a_turn_never_gets_the_owners_secret(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(owner.ENV, "s3cret")
    invocation = built("claude", tmp_path, None)
    agent = Agent(
        id="fix-login-3f2a", project="my-app", name="a", role="worker", provider="claude", cwd="/w"
    )
    assert owner.ENV not in runner._child_env(invocation, agent, "token")


# -- when a change applies ----------------------------------------------------------------------


def test_a_turn_outside_a_workflow_takes_the_profile_as_it_is(
    orch: Orchestrator, fakes: str
) -> None:
    lead = orch.create_agent(fakes, role="lead", provider="claude")
    orch.store.set_plan_state(lead.id, None)
    turn(orch, lead.id, "hello")
    orch.set_automation_profile(fakes, preset="review")
    turn(orch, lead.id, "hello")
    modes = [
        option(claude_runs(config.run_dir(run.id))[0]["argv"], "--permission-mode")
        for run in orch.store.runs_of(lead.id)
    ]
    assert modes == ["acceptEdits", "auto"]
