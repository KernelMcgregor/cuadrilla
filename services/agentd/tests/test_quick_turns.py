"""How each agent program answers a small question of cuadrilla's own (`quick_turn`), seen on a new
chat's title: its command line, its private files and its answer. Claude Code and Codex, which
need no file, are in test_chat_titles.py. No real program runs."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from test_chat_titles import CUT, MESSAGE, TITLE, title, use

from agentd import config
from agentd.core import chat_titles, launcher, quick_ask
from agentd.providers import grok, opencode
from agentd.providers.agy import AgyProvider
from agentd.providers.cursor import CursorProvider
from agentd.providers.droid import DroidProvider
from agentd.providers.gemini import GeminiProvider
from agentd.providers.grok import GrokProvider
from agentd.providers.opencode import OpencodeProvider
from agentd.service import Orchestrator

HALF = len(TITLE) // 2
# What each program prints when it answers TITLE.
ANSWERS: dict[str, list[dict[str, Any]]] = {
    "opencode": [
        {"type": "text", "sessionID": "ses_1", "part": {"id": "p", "text": TITLE}},
        {"type": "step_finish", "sessionID": "ses_1", "part": {}},
    ],
    "cursor-agent": [{"type": "result", "subtype": "success", "is_error": False, "result": TITLE}],
    "gemini": [
        {"type": "message", "role": "assistant", "content": TITLE[:HALF], "delta": True},
        {"type": "message", "role": "assistant", "content": TITLE[HALF:], "delta": True},
        {"type": "result", "status": "success", "stats": {}},
    ],
    "agy": [{"event": "result", "result": {"status": "SUCCESS", "response": TITLE}}],
    "grok": [
        {"type": "text", "data": TITLE},
        {"type": "end", "stopReason": "end_turn", "sessionId": "s"},
    ],
    "droid": [{"type": "completion", "finalText": TITLE, "numTurns": 1, "durationMs": 10}],
}


class Program:
    """In place of the programs: what the last one was started with, and the private files that
    were there, by name."""

    def __init__(self) -> None:
        self.argv: list[str] = []
        self.stdin = ""
        self.env: dict[str, str] = {}
        self.files: dict[str, str] = {}
        self.modes: set[int] = set()
        self.seconds = 0.0

    def __call__(self, argv, timeout, stdin=None, env=None, cwd=None) -> tuple[int, str, str]:
        self.argv, self.stdin, self.env, self.seconds = argv, stdin, env, timeout
        found = [path for path in agent_files() if path.is_file() and not path.is_symlink()]
        self.files = {path.name: path.read_text() for path in found}
        self.modes = {path.stat().st_mode & 0o777 for path in found}
        return 0, "\n".join(map(json.dumps, ANSWERS[argv[0]])), ""

    def option(self, name: str) -> str | None:
        return self.argv[self.argv.index(name) + 1] if name in self.argv else None

    def options(self, name: str) -> list[str]:
        return [
            value for flag, value in zip(self.argv, self.argv[1:], strict=False) if flag == name
        ]


def agent_files() -> list[Path]:
    return sorted(config.agent_files_dir("any").parent.rglob("*"))


@pytest.fixture
def program(monkeypatch: pytest.MonkeyPatch) -> Program:
    fake = Program()
    monkeypatch.setattr(quick_ask, "run_cli", fake)
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)
    return fake


@pytest.fixture
def titled(
    orch: Orchestrator, project: str, program: Program, monkeypatch: pytest.MonkeyPatch
) -> Any:
    """Starts a chat on a program and has its title written: the title it then has."""

    def run(provider: type) -> str:
        use(monkeypatch, type(provider.__name__, (provider,), {"name": "fake"})())
        chat = orch.start_chat(project, MESSAGE)["chat"]["id"]
        before = agent_files()
        chat_titles.write(orch.store, chat)
        assert agent_files() == before  # nothing of the question stays
        assert program.modes <= {0o600}
        return title(orch, project)

    return run


def test_cursor_is_asked_in_ask_mode(
    titled: Any, program: Program, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    user = tmp_path / "cursor"
    user.mkdir()
    allowed = {"permissions": {"allow": ["Shell(ls)"], "deny": ["Shell(rm)"]}}
    (user / "cli-config.json").write_text(json.dumps(allowed))
    monkeypatch.setenv("CURSOR_CONFIG_DIR", str(user))

    assert titled(CursorProvider) == TITLE

    assert program.option("--model") == "composer-2.5"
    assert program.option("--mode") == "ask" and program.option("--sandbox") == "enabled"
    assert "--force" not in program.argv
    assert MESSAGE in program.argv[-1]
    settings = json.loads(program.files["cli-config.json"])
    assert settings["permissions"] == {"allow": [], "deny": ["Shell(rm)"]}
    assert settings["approvalMode"] == "allowlist"


def test_gemini_is_asked_without_any_tool(titled: Any, program: Program) -> None:
    assert titled(GeminiProvider) == TITLE

    assert program.option("--model") == "flash-lite"
    assert program.option("--approval-mode") == "default"
    assert program.stdin is not None and MESSAGE in program.stdin
    policy = program.files["policy.toml"]
    assert 'toolName = "*"' in policy and 'decision = "deny"' in policy and "allow" not in policy
    (named,) = json.loads(program.files["system-defaults.json"])["policyPaths"]
    assert named.endswith("policy.toml")


def test_antigravity_is_asked_with_every_action_denied(titled: Any, program: Program) -> None:
    assert titled(AgyProvider) == TITLE

    assert program.option("--model") == "gemini-helium-low" and "--effort" not in program.argv
    assert "--dangerously-skip-permissions" not in program.argv and "--mode" not in program.argv
    settings = json.loads(program.option("--settings") or "")
    assert settings["toolPermission"] == "strict"
    assert {"command(*)", "write_file(*)", "mcp(*)"} <= set(settings["permissions"]["deny"])
    assert program.files == {}


def test_grok_is_asked_with_nothing_allowed(
    titled: Any, program: Program, monkeypatch: pytest.MonkeyPatch
) -> None:
    listed = "Available models:\n  grok-build - Grok Build\n  grok-4.3\n  composer-2.5\n"
    monkeypatch.setattr(grok, "request_model_list", lambda: listed)

    assert titled(GrokProvider) == TITLE

    assert program.option("--model") == "composer-2.5" and "--effort" not in program.argv
    assert program.option("--permission-mode") == "dontAsk"
    assert "--allow" not in program.argv and "--always-approve" not in program.argv
    assert "--no-subagents" in program.argv
    assert program.options("--deny") == ["Bash", "Edit", "Write", "MCPTool"]
    assert MESSAGE in program.files["prompt.md"] and "config.toml" in program.files


def test_droid_is_asked_without_a_level(titled: Any, program: Program) -> None:
    assert titled(DroidProvider) == TITLE

    assert program.option("-m") == "claude-haiku-5-5" and program.option("-r") == "low"
    assert "--auto" not in program.argv  # it then only reads
    assert MESSAGE in program.files["prompt.md"] and "mcp.json" in program.files


def test_opencode_is_asked_on_a_small_model_without_any_tool(
    titled: Any, program: Program, monkeypatch: pytest.MonkeyPatch
) -> None:
    listed = "anthropic/claude-opus-5-5\nanthropic/claude-haiku-5-5\n"
    monkeypatch.setattr(opencode, "request_model_list", lambda: listed)

    assert titled(OpencodeProvider) == TITLE

    assert program.option("--model") == "anthropic/claude-haiku-5-5"
    assert "--auto" not in program.argv
    rules = json.loads(program.env["OPENCODE_CONFIG_CONTENT"])["permissions"]
    denied = {each["action"] for each in rules if each["effect"] == "deny"}
    assert set(opencode.BUILTIN_ACTIONS) <= denied
    assert Path(program.env["OPENCODE_CONFIG"]).name in program.files


@pytest.mark.parametrize("provider", [GrokProvider, OpencodeProvider])
def test_an_account_without_a_cheap_model_keeps_the_first_line(
    titled: Any, program: Program, provider: type, capsys: pytest.CaptureFixture[str]
) -> None:
    assert titled(provider) == CUT  # the models conftest lists have none
    assert program.argv == []
    assert "lists no cheap model" in capsys.readouterr().err


def test_opencode_asks_the_provider_of_the_chats_model(
    orch: Orchestrator, project: str, program: Program, monkeypatch: pytest.MonkeyPatch
) -> None:
    listed = "openai/gpt-6-luna\nanthropic/claude-haiku-5-5\n"
    monkeypatch.setattr(opencode, "request_model_list", lambda: listed)
    use(monkeypatch, type("Own", (OpencodeProvider,), {"name": "fake"})())
    chat = orch.start_chat(project, MESSAGE, model="anthropic/claude-opus-5-5")["chat"]["id"]

    assert chat_titles.write(orch.store, chat)
    assert program.option("--model") == "anthropic/claude-haiku-5-5"


@pytest.mark.parametrize(
    ("listed", "chat_model", "expected"),
    [
        # Opencode's order of families, and the newest of one.
        (["a/claude-haiku-5-5", "a/gpt-5.6-luna", "a/gpt-6-luna"], None, "a/gpt-6-luna"),
        (["g/gemini-3.8-flash", "g/gemini-3.5-flash-lite"], None, "g/gemini-3.5-flash-lite"),
        (["g/gemini-3-flash-preview", "g/gemini-3.10-flash"], None, "g/gemini-3.10-flash"),
        # Never another provider's than the chat's.
        (["a/claude-opus-5-5", "b/gpt-6-luna"], "a/claude-opus-5-5", None),
        (["a/claude-opus-5-5", "b/gpt-6-luna"], None, "b/gpt-6-luna"),
        # Names of gateways and clouds.
        (
            ["r/openai/gpt-6", "r/anthropic/claude-haiku-5.5"],
            "r/openai/gpt-6#high",
            "r/anthropic/claude-haiku-5.5",
        ),
        (
            ["c/us.anthropic.claude-haiku-4-5-20251001-v1:0"],
            None,
            "c/us.anthropic.claude-haiku-4-5-20251001-v1:0",
        ),
        # Variants that are another model, or another price.
        (["a/gpt-6-luna-fast", "g/gemini-3.8-flash-lite-tts", "r/x/gpt-6-luna:free"], None, None),
        ([], None, None),
    ],
)
def test_the_small_model_of_an_opencode_account(
    listed: list[str], chat_model: str | None, expected: str | None
) -> None:
    assert opencode.small_model(listed, chat_model) == expected


def test_finding_the_model_takes_from_the_time_to_answer(
    titled: Any, program: Program, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = [100.0]
    monkeypatch.setattr(quick_ask.time, "monotonic", lambda: now[0])

    def slow() -> str:
        now[0] += 15
        return "openai/gpt-6-luna\n"

    monkeypatch.setattr(opencode, "request_model_list", slow)
    assert titled(OpencodeProvider) == TITLE
    assert program.seconds == chat_titles.SECONDS - 15
