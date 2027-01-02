"""Tokens of well-known formats are left out of a chat's record and the agent's log. Every
token below is made up."""

from __future__ import annotations

import json
from typing import Any

import pytest

from agentd import record
from agentd.models import ToolCall
from agentd.providers.base import brief, turn_stream
from agentd.providers.codex import CodexProvider
from agentd.redact import REDACTED, redact
from agentd.service import Orchestrator

GITHUB = "ghp_" + "a" * 36
KEY_LINES = "\n".join(["A1b2" * 16] * 3)
PRIVATE_KEY = (
    f"-----BEGIN RSA PRIVATE KEY-----\n{KEY_LINES}\nabc=\n" + "-----END RSA PRIVATE KEY-----"
)
TOKENS = [
    "sk-ant-api03-" + "a" * 40,
    "sk-" + "A1b2" * 10,
    GITHUB,
    "github_pat_" + "A" * 30,
    "glpat-" + "A1b2" * 5,
    "glptt-" + "a" * 40,
    "glcbt-64_" + "A1b2" * 5,
    "AKIA" + "ABCDEFGHIJKLMNOP",
    "xoxb-1234567890-abcdefghij",
    "AIza" + "B" * 35,
    "eyJ" + "a" * 20 + ".eyJ" + "b" * 20 + "." + "c" * 20,
    PRIVATE_KEY,
]


@pytest.fixture
def no_runners(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("agentd.core.launcher.launch", lambda store, run: None)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)


@pytest.mark.parametrize("token", TOKENS)
def test_a_known_token_is_replaced_and_the_text_around_it_stays(token: str) -> None:
    assert redact(f"use '{token}' here") == f"use '{REDACTED}' here"
    assert redact(f"KEY={token}\nnext") == f"KEY={REDACTED}\nnext"
    escaped = json.dumps(f"first\n{token}\nlast")  # as a tool prints JSON
    assert redact(escaped) == json.dumps(f"first\n{REDACTED}\nlast")


def test_a_private_key_without_its_end_loses_its_lines() -> None:
    begun = PRIVATE_KEY.split("\nabc=")[0]
    assert redact(f"{begun}\ndone here") == f"{REDACTED}\ndone here"


@pytest.mark.parametrize(
    "text",
    [
        "password = read_password(prompt)",
        "token: str | None = None",
        "git show 8ab75fd0c1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6",
        "task-with-a-very-long-name-in-kebab-case",
        "grep -rn 'BEGIN PRIVATE KEY' src",
        "",
    ],
)
def test_other_text_stays_as_it_is(text: str) -> None:
    assert redact(text) == text


def test_data_is_redacted_inside() -> None:
    given = {"env": [{"value": GITHUB}], "count": 2, "on": None}
    assert redact(given) == {"env": [{"value": REDACTED}], "count": 2, "on": None}


@pytest.mark.parametrize(
    ("given", "kept"),
    [
        ({"command": f"curl -H 'Authorization: Bearer {GITHUB}' x"},
         f"curl -H 'Authorization: Bearer {REDACTED}' x"),
        ({"command": ["echo", GITHUB]}, f"echo {REDACTED}"),
        (f"echo {GITHUB}", f"echo {REDACTED}"),
        ({"path": ".env", "text": f"A=1\n{GITHUB}\n"},
         json.dumps({"path": ".env", "text": f"A=1\n{REDACTED}\n"})),
    ],
)  # fmt: skip
def test_the_record_keeps_no_known_token(
    orch: Orchestrator, project: str, no_runners: None, given: Any, kept: str
) -> None:
    lead, run = orch.spawn("demo", "Fix it", worktree=False)
    record.tool(orch.store, run, ToolCall("shell", given, "t1", True, f"is {GITHUB}"))
    record.tool(orch.store, run, ToolCall("shell", given, "t2"))
    record.tool(orch.store, run, ToolCall(id="t2", ok=False, output=f"was {GITHUB}"))

    entries = record.entries(orch.store, lead.id)[0]
    first, second = entries[0].commands or entries

    assert (first.text, first.output) == (kept, f"is {REDACTED}")
    assert (second.text, second.output) == (kept, f"was {REDACTED}")
    assert record.search(orch.store, "demo", GITHUB) == {}


def test_a_token_is_replaced_before_a_text_is_cut(
    orch: Orchestrator, project: str, no_runners: None
) -> None:
    lead, run = orch.spawn("demo", "Fix it", worktree=False)
    # The cut keeps the first third: it would go through the token.
    output = "x " * (record.OUTPUT_LIMIT // 6 - 5) + GITHUB + " y" * record.OUTPUT_LIMIT
    record.tool(orch.store, run, ToolCall("shell", {"command": "env"}, "t1", True, output))

    (batch,) = record.entries(orch.store, lead.id)[0]
    (entry,) = batch.commands

    assert "ghp_" not in entry.output and "left out" in entry.output
    assert "ghp_" not in brief({"command": "x" * 270 + " " + GITHUB})


@pytest.mark.parametrize(
    "item",
    [
        {"type": "command_execution", "command": f"echo {GITHUB}", "exit_code": 0},
        {"type": "file_change", "changes": [{"kind": "add", "path": f"{GITHUB}.txt"}]},
        {"type": "mcp_tool_call", "server": "a", "tool": "b", "arguments": {"key": GITHUB}},
    ],
    ids=lambda item: item["type"],
)
def test_the_agents_log_shows_no_known_token(item: dict) -> None:
    line = json.dumps({"type": "item.completed", "item": {"id": "t1", **item}})

    (event,) = turn_stream(CodexProvider()).feed(line)

    assert event.kind == "tool" and REDACTED in event.text and GITHUB not in event.text
