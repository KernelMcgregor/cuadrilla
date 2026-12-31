"""A new chat's title, summed up by a cheap model (core/chat_titles.py)."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

import pytest

from agentd import providers
from agentd.core import chat_titles, chats, launcher, quick_ask
from agentd.models import Agent
from agentd.providers.claude import ClaudeProvider
from agentd.providers.codex import CodexProvider
from agentd.service import Orchestrator

MESSAGE = (
    "So i have like multiple odds sources and I want to look at all of them at once\n\nPlease."
)
CUT = "So i have like multiple odds sources and I want to look at…"
TITLE = "Show odds from every source"


class Claude(ClaudeProvider):
    name = "fake"


class Codex(CodexProvider):
    name = "fake"


class Cli:
    """In place of the program: what it was started with, and what it answers."""

    def __init__(self) -> None:
        self.answer, self.code, self.error = TITLE, 0, False
        self.calls: list[dict[str, Any]] = []
        self.meanwhile = lambda: None

    def __call__(self, argv, timeout, stdin=None, env=None, cwd=None) -> tuple[int, str, str]:
        self.calls.append({"argv": argv, "stdin": stdin, "env": env, "cwd": cwd})
        self.meanwhile()
        if argv[0] == "codex":
            item = {"type": "agent_message", "text": self.answer}
            lines = [{"type": "item.completed", "item": item}, {"type": "turn.completed"}]
        else:
            subtype = "error_during_execution" if self.error else "success"
            lines = [
                {
                    "type": "result",
                    "subtype": subtype,
                    "is_error": self.error,
                    "result": self.answer,
                }
            ]
        return self.code, "\n".join(map(json.dumps, lines)), "no network"


@pytest.fixture
def cli(monkeypatch: pytest.MonkeyPatch) -> Cli:
    fake = Cli()
    monkeypatch.setattr(quick_ask, "run_cli", fake)
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)
    return fake


@pytest.fixture
def asked(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The chats whose title was asked for."""
    chats_asked: list[str] = []
    monkeypatch.setattr(launcher, "launch_title", lambda chat: chats_asked.append(chat) or 1)
    return chats_asked


def use(monkeypatch: pytest.MonkeyPatch, provider: Any) -> None:
    real = providers.get
    monkeypatch.setattr(providers, "get", lambda name: provider if name == "fake" else real(name))


@pytest.fixture
def chat(orch: Orchestrator, project: str, cli: Cli, monkeypatch: pytest.MonkeyPatch) -> str:
    use(monkeypatch, Claude())
    return orch.start_chat(project, MESSAGE)["chat"]["id"]


def title(orch: Orchestrator, project: str) -> str:
    return orch.chat_list(project)[0]["title"]


def test_the_title_replaces_the_first_line(
    orch: Orchestrator, project: str, chat: str, cli: Cli
) -> None:
    assert title(orch, project) == CUT

    assert chat_titles.write(orch.store, chat)

    assert title(orch, project) == TITLE
    assert MESSAGE in cli.calls[0]["stdin"]


def test_a_new_chat_asks_for_its_title_and_another_agent_does_not(
    orch: Orchestrator, project: str, cli: Cli, asked: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    orch.start_chat(project, MESSAGE)
    assert asked == []  # a program without a cheap model that it names

    use(monkeypatch, Claude())
    chat = orch.start_chat(project, MESSAGE)["chat"]["id"]
    orch.spawn(project, "fix the css", worktree=False)
    assert asked == [chat]


def test_a_chat_starts_even_when_the_title_process_does_not(
    orch: Orchestrator, project: str, cli: Cli, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fails(chat: str) -> int:
        raise OSError("no more processes")

    use(monkeypatch, Claude())
    monkeypatch.setattr(launcher, "launch_title", fails)
    assert orch.start_chat(project, MESSAGE)["chat"]["title"] == CUT


@pytest.mark.parametrize("given", ["Mine", CUT])
def test_a_rename_wins(orch: Orchestrator, project: str, chat: str, cli: Cli, given: str) -> None:
    """Also one made while the model writes, and one to the very words of the first line."""
    cli.meanwhile = lambda: orch.rename_chat(project, chat, given)

    assert not chat_titles.write(orch.store, chat)
    assert title(orch, project) == given

    assert not chat_titles.write(orch.store, chat)
    assert title(orch, project) == given


@pytest.mark.parametrize(
    "failure",
    [
        {"code": 1},
        {"error": True},
        {"answer": ""},
        {"answer": "I can't open that page.\nWhich sources do you use?"},
        {"answer": "Sure, I can help you with looking at all of your odds sources at once"},
    ],
)
def test_a_failure_keeps_the_first_line(
    orch: Orchestrator, project: str, chat: str, cli: Cli, failure: dict[str, Any]
) -> None:
    vars(cli).update(failure)

    assert not chat_titles.write(orch.store, chat)

    assert title(orch, project) == CUT
    assert all(entry["kind"] != "error" for entry in orch.chat_record(project, chat)["entries"])


@pytest.mark.parametrize("error", [subprocess.TimeoutExpired("claude", 1), FileNotFoundError()])
def test_a_program_that_is_slow_or_missing_keeps_the_first_line(
    orch: Orchestrator, project: str, chat: str, cli: Cli, error: Exception
) -> None:
    def fails() -> None:
        raise error

    cli.meanwhile = fails
    assert not chat_titles.write(orch.store, chat)
    assert title(orch, project) == CUT


def test_claude_is_asked_on_its_cheap_model_without_tools(
    orch: Orchestrator, project: str, chat: str, cli: Cli, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OPENFLEET_OWNER_SECRET", "s")
    chat_titles.write(orch.store, chat)

    (call,) = cli.calls
    argv = call["argv"]
    assert argv[argv.index("--model") + 1] == "haiku"
    assert argv[argv.index("--tools") + 1] == ""
    assert "--strict-mcp-config" in argv and "--disable-slash-commands" in argv
    assert "OPENFLEET_OWNER_SECRET" not in call["env"]
    assert list(Path(call["cwd"]).iterdir()) == []  # not the project


def test_codex_is_asked_on_its_cheap_model_read_only(
    orch: Orchestrator, project: str, cli: Cli, monkeypatch: pytest.MonkeyPatch
) -> None:
    use(monkeypatch, Codex())
    chat = orch.start_chat(project, MESSAGE)["chat"]["id"]

    assert chat_titles.write(orch.store, chat)

    argv = cli.calls[0]["argv"]
    assert argv[argv.index("-m") + 1] == "gpt-6-luna"
    assert 'sandbox_mode="read-only"' in argv
    assert title(orch, project) == TITLE


@pytest.mark.parametrize(
    ("answer", "expected"),
    [
        ("Show odds from every source", "Show odds from every source"),
        ('"Fix the login."\n', "Fix the login"),
        ("**Title: Corregir el inicio de sesión**", "Corregir el inicio de sesión"),
        ("# How does the login work?", "How does the login work?"),
        ("ログイン画面を修正。", "ログイン画面を修正"),
        ("...", None),
        ("x" * 81, None),
    ],
)
def test_an_answer_is_cleaned(answer: str, expected: str | None) -> None:
    assert chat_titles.clean(answer) == expected


def test_a_trial_keeps_its_mark(
    orch: Orchestrator, project: str, cli: Cli, monkeypatch: pytest.MonkeyPatch
) -> None:
    use(monkeypatch, Claude())
    chat = orch.start_chat(project, MESSAGE, workflow="default", trial=True)["chat"]["id"]

    assert chat_titles.write(orch.store, chat)
    assert title(orch, project) == f"{chats.TRIAL_TITLE}{TITLE}"


def test_no_chat_no_title(orch: Orchestrator, project: str, cli: Cli) -> None:
    agent: Agent = orch.create_agent(project, name="h", worktree=False)
    assert not chat_titles.write(orch.store, agent.id)
    assert not chat_titles.write(orch.store, "gone")
    assert cli.calls == []
