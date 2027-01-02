"""The record of every chat (record.py): one shape for every provider, search over a folder's
chats, and going on in a chat whose session is gone. No real CLI runs."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest
from fakeprovider import FakeClaude, FakeCodex, FakeCursor, claude_runs, codex_runs
from starlette.testclient import TestClient

from agentd import config, messages, providers, record
from agentd.core import chats
from agentd.models import Agent, Run, RunStatus
from agentd.providers.base import turn_stream
from agentd.providers.claude import ClaudeProvider
from agentd.providers.codex import CodexProvider
from agentd.providers.cursor import CursorProvider
from agentd.providers.gemini import GeminiProvider
from agentd.providers.grok import GrokProvider
from agentd.providers.opencode import OpencodeProvider
from agentd.runner import SESSION_LOST
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

# Chats on Auto run as one team, without a pick (conftest.team_chats).
pytestmark = pytest.mark.usefixtures("team_chats")

URL = "/api/projects/demo/chats"
SUITE = "uv run pytest -q"


@pytest.fixture
def client() -> TestClient:
    return TestClient(app, base_url="http://localhost")


def chat(orch: Orchestrator, message: str, provider: str = "fake") -> tuple[str, Run]:
    started = orch.start_chat("demo", message, provider=provider)
    lead = started["chat"]["id"]
    settle(orch, lead)
    return lead, orch.store.get_run(started["run_id"])


def settle(orch: Orchestrator, agent_id: str) -> None:
    idle, _ = orch.wait([agent_id], timeout=60)
    assert idle


def follow_up(orch: Orchestrator, agent_id: str, message: str) -> Run:
    run = orch.send(agent_id, message)
    settle(orch, agent_id)
    return orch.store.get_run(run.id)


def kept(orch: Orchestrator, chat_id: str) -> list[record.Entry]:
    return record.entries(orch.store, chat_id)[0]


def said(orch: Orchestrator, chat_id: str) -> list[tuple[str, str, str]]:
    return [(entry.kind, entry.author, entry.text) for entry in kept(orch, chat_id)]


def queued(orch: Orchestrator, message: str, **options: Any) -> tuple[Agent, Run]:
    """An agent and its run, none of it launched (no_runners)."""
    return orch.spawn("demo", message, worktree=False, **options)


@pytest.fixture
def no_runners(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("agentd.core.launcher.launch", lambda store, run: None)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)


def use(monkeypatch: pytest.MonkeyPatch, name: str, cls: type) -> None:
    fakes = f"fake=fakeprovider:FakeProvider,{name}=fakeprovider:{cls.__name__}"
    monkeypatch.setenv("ORCH_PROVIDERS", fakes)
    monkeypatch.setitem(providers.PROVIDERS, name, cls())


# -- a structured answer ----------------------------------------------------------------------

SCHEMA = {"type": "object"}
ANSWER = {"status": "done", "summary": "Fixed.", "commits": []}
FENCED = f"All done.\n\n```json\n{json.dumps(ANSWER)}\n```\n"


def answers(orch: Orchestrator, chat_id: str) -> list[dict[str, Any] | None]:
    return [entry.answer for entry in kept(orch, chat_id) if entry.kind == "reply"]


@pytest.mark.parametrize(
    ("replies", "structured", "found"),
    [
        ([json.dumps(ANSWER)], ANSWER, [{"data": ANSWER, "said": ""}]),
        ([FENCED], ANSWER, [{"data": ANSWER, "said": "All done."}]),
        # A program that gives the answer beside its text.
        (["Looking.", "All done."], ANSWER, [None, {"data": ANSWER, "said": "All done."}]),
        ([json.dumps(ANSWER), "Bye."], ANSWER, [{"data": ANSWER, "said": ""}, None]),
        # Before its turn has ended, or when that failed.
        ([json.dumps(ANSWER)], None, [{"data": ANSWER, "said": ""}]),
        (["I could not."], None, [None]),
        (["42"], 42, [None]),
    ],
)
def test_the_reply_that_is_a_structured_answer_says_so(
    orch: Orchestrator,
    project: str,
    no_runners: None,
    replies: list[str],
    structured: Any,
    found: list[dict[str, Any] | None],
) -> None:
    agent, run = queued(orch, "fix it", output_schema=SCHEMA)
    for text in replies:
        record.reply(orch.store, run, text)
    if structured is not None:
        orch.store.finish_run(run.id, RunStatus.DONE, result=replies[-1], structured=structured)

    assert answers(orch, agent.id) == found
    shown = [entry.text for entry in kept(orch, agent.id) if entry.kind == "reply"]
    assert shown == replies  # the text stays as it was written


def test_json_in_a_reply_nobody_asked_a_schema_of_is_text(
    orch: Orchestrator, project: str, no_runners: None
) -> None:
    agent, run = queued(orch, "show me the config")
    record.reply(orch.store, run, json.dumps(ANSWER))
    orch.store.finish_run(run.id, RunStatus.DONE, result=json.dumps(ANSWER))

    assert answers(orch, agent.id) == [None]


# -- one shape for every provider ------------------------------------------------------------


def claude_lines() -> list[dict]:
    def use(call_id: str, name: str, given: dict) -> dict:
        block = {"type": "tool_use", "id": call_id, "name": name, "input": given}
        return {"type": "assistant", "message": {"content": [block]}}

    def result(call_id: str, content: Any, failed: bool = False) -> dict:
        block = {"type": "tool_result", "tool_use_id": call_id, "content": content}
        return {"type": "user", "message": {"content": [{**block, "is_error": failed}]}}

    return [
        use("t1", "shell", {"command": SUITE}),
        use("t2", "read", {"path": "a.py"}),
        result("t2", [{"type": "text", "text": "contents"}]),
        result("t1", "1 failed", failed=True),
        {"type": "assistant", "message": {"content": [{"type": "text", "text": "Done."}]}},
    ]


def codex_lines() -> list[dict]:
    shell = {"type": "command_execution", "id": "t1", "command": f"/bin/zsh -lc '{SUITE}'"}
    read = {"type": "mcp_tool_call", "id": "t2", "server": "files", "tool": "read"}
    items = [
        {**shell, "aggregated_output": "1 failed", "exit_code": 1, "status": "failed"},
        {
            **read,
            "arguments": {"path": "a.py"},
            "result": {"content": [{"type": "text", "text": "contents"}]},
            "status": "completed",
        },
        {"type": "agent_message", "text": "Done."},
    ]
    return [{"type": "item.completed", "item": item} for item in items]


def cursor_lines() -> list[dict]:
    def call(call_id: str, name: str, args: dict, result: dict) -> list[dict]:
        line = {"type": "tool_call", "call_id": call_id}
        return [
            {**line, "subtype": "started", "tool_call": {name: {"args": args}}},
            {**line, "subtype": "completed", "tool_call": {name: {"args": args, "result": result}}},
        ]

    text = {"content": [{"type": "text", "text": "Done."}]}
    return [
        *call("t1", "shellToolCall", {"command": SUITE}, {"failure": "1 failed"}),
        *call("t2", "readToolCall", {"path": "a.py"}, {"success": "contents"}),
        {"type": "assistant", "message": text},
    ]


def gemini_lines() -> list[dict]:
    def call(call_id: str, name: str, args: dict, **result: Any) -> list[dict]:
        return [
            {"type": "tool_use", "tool_name": name, "tool_id": call_id, "parameters": args},
            {"type": "tool_result", "tool_id": call_id, **result},
        ]

    failed = {"status": "error", "error": {"type": "e", "message": "1 failed"}}
    return [
        *call("t1", "shell", {"command": SUITE}, **failed),
        *call("t2", "read", {"path": "a.py"}, status="success", output="contents"),
        {"type": "message", "role": "assistant", "content": "Done.", "delta": True},
        {"type": "result", "status": "success"},
    ]


def grok_lines() -> list[dict]:
    def call(call_id: str, name: str, args: dict, status: str, output: str) -> list[dict]:
        line = {"toolCallId": call_id}
        return [
            {**line, "type": "tool_call", "toolName": name, "rawInput": args, "status": "pending"},
            {**line, "type": "tool_call_update", "status": status, "rawOutput": output},
        ]

    return [
        *call("t1", "shell", {"command": SUITE}, "failed", "1 failed"),
        *call("t2", "read", {"path": "a.py"}, "completed", "contents"),
        {"type": "text", "data": "Done."},
        {"type": "end", "stopReason": "end_turn"},
    ]


def opencode_lines() -> list[dict]:
    def call(call_id: str, tool: str, given: dict, output: str, **state: Any) -> dict:
        state = {"status": "completed", "input": given, "output": output, **state}
        return {"type": "tool_use", "part": {"callID": call_id, "tool": tool, "state": state}}

    return [
        call("t1", "shell", {"command": SUITE}, "1 failed", metadata={"exit": 1}),
        call("t2", "read", {"path": "a.py"}, "contents"),
        {"type": "text", "part": {"id": "p", "text": "Done."}},
        {"type": "step_finish", "part": {}},
    ]


@pytest.mark.parametrize(
    ("provider", "lines"),
    [
        (ClaudeProvider(), claude_lines()),
        (CodexProvider(), codex_lines()),
        (CursorProvider(), cursor_lines()),
        (GeminiProvider(), gemini_lines()),
        (GrokProvider(), grok_lines()),
        (OpencodeProvider(), opencode_lines()),
    ],
    ids=lambda value: getattr(value, "name", ""),
)
def test_every_providers_events_are_kept_in_one_shape(
    orch: Orchestrator, project: str, no_runners: None, provider: Any, lines: list[dict]
) -> None:
    lead, run = queued(orch, "Fix it")
    record.message(orch.store, run)
    stream = turn_stream(provider)
    for event in [event for line in lines for event in stream.feed(json.dumps(line))]:
        if event.call:
            record.tool(orch.store, run, event.call)
        elif event.kind == "text":
            record.reply(orch.store, run, event.text)

    first, commands, tool, reply = kept(orch, lead.id)

    assert (commands.kind, commands.ok) == ("commands", False)
    (test,) = commands.commands
    assert (first.kind, first.author, first.text) == ("message", "user", "Fix it")
    assert (test.kind, test.tool, test.ok, test.output) == ("test", "shell", False, "1 failed")
    assert SUITE in test.text and test.call_id == "t1"
    assert (tool.kind, tool.ok, tool.output) == ("tool", True, "contents")
    assert tool.tool in ("read", "files.read") and json.loads(tool.text) == {"path": "a.py"}
    assert (reply.kind, reply.author, reply.text) == ("reply", lead.id, "Done.")
    for entry in (first, test, tool, reply):
        assert (entry.chat_id, entry.agent_id, entry.run_id) == (lead.id, lead.id, run.id)
        assert entry.project == "demo" and entry.provider == "fake" and entry.ts


@pytest.mark.parametrize(
    ("command", "expected"),
    [
        ("pytest", True),
        ("cd services && CI=1 uv run pytest -n 2 tests", True),
        ("bash -lc 'npx vitest run'", True),
        ("pnpm --filter @my/app test -- tests/a.ts", True),
        ("npm run test:unit | tail -5", True),
        (".venv/bin/python -m unittest", False),  # a path to Python is not looked through
        ("python3 -m pytest", True),
        ("go test ./...", True),
        ("make test-fast", True),
        ("pip install pytest", False),
        ("grep -rn pytest docs", False),
        ("npm install", False),
        ("ls tests", False),
    ],
)
def test_a_test_run_is_told_by_its_command(command: str, expected: bool) -> None:
    assert record.is_test_run(command) is expected


def test_a_turn_is_recorded_as_it_runs(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("CURSOR_CONFIG_DIR", str(tmp_path / "cursor"))
    use(monkeypatch, "cursor", FakeCursor)

    lead, run = chat(orch, "hello TOOL", provider="cursor")

    entries = kept(orch, lead)
    assert [entry.kind for entry in entries if entry.kind != "reply"] == ["message", "tool"]
    assert (entries[0].text, entries[0].provider) == ("hello TOOL", "cursor")
    (tool,) = [entry for entry in entries if entry.kind == "tool"]
    assert (tool.tool, json.loads(tool.text)) == ("read", {"path": "README.md"})
    assert entries[-1].text == run.result


def test_a_failed_turn_and_one_that_never_began_are_recorded(
    orch: Orchestrator, project: str, no_runners: None
) -> None:
    lead, run = queued(orch, "Fix it")
    orch.store.finish_run(run.id, RunStatus.STOPPED, error="stopped")
    record.run_ended(orch.store, run.id)
    record.run_ended(orch.store, run.id)  # a second time changes nothing

    assert said(orch, lead.id) == [("message", "user", "Fix it"), ("error", "system", "stopped")]


def test_a_compaction_is_no_part_of_the_chat(orch: Orchestrator, project: str) -> None:
    lead, _ = chat(orch, "hello")
    before = said(orch, lead)

    orch.compact(lead)
    settle(orch, lead)

    assert said(orch, lead) == before


def test_long_tool_output_keeps_its_end() -> None:
    text = record.clip("a" * 5000 + "3 passed", 100)

    assert len(text) < 200 and text.startswith("aaa") and text.endswith("3 passed")


# -- the team --------------------------------------------------------------------------------


def test_the_teams_messages_and_turns_are_in_its_chat(
    orch: Orchestrator, project: str, no_runners: None
) -> None:
    lead, _ = queued(orch, "Fix it", role="lead")
    worker, task = queued(orch, "Do the API", parent_id=lead.id, sender=lead.id)
    record.message(orch.store, task)
    orch.post_to_team(worker.id, lead.id, "Which port?")
    taken_back = orch.post_message(lead.id, worker.id, "Never mind", project="demo")
    orch.withdraw_message(taken_back.id)
    orch.queue_message(lead.id, "Also the docs")

    entries = kept(orch, lead.id)
    assert [(e.kind, e.author, e.recipient, e.text) for e in entries] == [
        ("team", lead.id, worker.id, "Do the API"),
        ("team", worker.id, lead.id, "Which port?"),
        ("message", "user", lead.id, "Also the docs"),
    ]
    assert kept(orch, worker.id) == []


def test_a_blocking_message_is_recorded_once(
    orch: Orchestrator, project: str, no_runners: None
) -> None:
    lead, first = queued(orch, "Fix it", role="lead")
    worker, _ = queued(orch, "Do the API", parent_id=lead.id, sender=lead.id)
    orch.store.finish_run(first.id, RunStatus.DONE)
    orch.post_to_team(worker.id, lead.id, "Which port?", blocking=True)
    (wake,) = orch.store.active_runs(lead.id)
    assert wake.prompt.startswith("Answer the blocking message")

    record.message(orch.store, wake)

    assert said(orch, lead.id) == [("team", worker.id, "Which port?")]


def test_the_record_stays_until_the_chat_is_deleted(
    orch: Orchestrator, project: str, no_runners: None
) -> None:
    lead, run = queued(orch, "Fix it", role="lead")
    worker, task = queued(orch, "Do the API", parent_id=lead.id, sender=lead.id)
    for one in (run, task):
        record.message(orch.store, one)
        orch.store.finish_run(one.id, RunStatus.DONE)

    orch.archive(worker.id)
    orch.remove(worker.id)
    assert [entry.text for entry in kept(orch, lead.id)] == ["Fix it", "Do the API"]

    messages.add(orch.store, sender_id="user", recipient_id=lead.id, body="wait")
    orch.archive(lead.id, confirm=True)
    orch.remove(lead.id)
    with orch.store.connection() as conn:
        assert conn.execute("SELECT COUNT(*) FROM chat_record").fetchone()[0] == 0


# -- search and reading ------------------------------------------------------------------------


def test_a_folders_chats_are_searched_by_text(
    orch: Orchestrator, project: str, no_runners: None, client: TestClient
) -> None:
    ids = []
    for text in ("Fix the login", "Übersicht der Kosten: 100% fertig", "Rename the module"):
        started = orch.start_chat("demo", text)
        run = orch.store.get_run(started["run_id"])
        record.message(orch.store, run)
        orch.store.finish_run(run.id, RunStatus.DONE, result=f"About it: {'x ' * 200}LOGIN page")
        ids.append(started["chat"]["id"])
        if text != "Fix the login":
            record.reply(orch.store, run, "Nothing to add")
        record.run_ended(orch.store, run.id)
    orch.archive_chat("demo", ids[0], confirm=True)

    def found(query: str) -> list[str]:
        reply = client.get(f"{URL}/search", params={"q": query})
        assert reply.status_code == 200, reply.text
        return [result["chat"]["id"] for result in reply.json()["results"]]

    assert found("login") == [ids[0]]  # an archived chat too
    assert found("übersicht KOSTEN") == [ids[1]]  # every word, in any case
    assert found("100%") == [ids[1]] and found("1__%") == []  # no wildcards
    assert found("login module") == []
    (result,) = client.get(f"{URL}/search", params={"q": "login"}).json()["results"]
    assert result["chat"]["archived"] and result["count"] == 2
    newest = result["matches"][0]
    assert (newest["kind"], newest["author"]) == ("reply", ids[0])
    assert newest["snippet"].startswith("…") and "LOGIN page" in newest["snippet"]

    orch.rename_chat("demo", ids[2], "Tidy up")
    (renamed,) = client.get(f"{URL}/search", params={"q": "tidy"}).json()["results"]
    assert (renamed["chat"]["id"], renamed["count"], renamed["matches"]) == (ids[2], 0, [])
    assert client.get(f"{URL}/search", params={"q": " "}).status_code == 400
    crossed = client.get(f"{URL}/search?q=login", headers={"origin": "https://example.com"})
    assert crossed.status_code == 403


def test_a_chats_record_is_read_in_pages(
    orch: Orchestrator, project: str, no_runners: None, client: TestClient
) -> None:
    started = orch.start_chat("demo", "one")
    lead, run = started["chat"]["id"], orch.store.get_run(started["run_id"])
    record.message(orch.store, run)
    for text in ("two", "three"):
        record.reply(orch.store, run, text)

    page = client.get(f"{URL}/{lead}/record", params={"limit": 2}).json()
    assert [entry["text"] for entry in page["entries"]] == ["two", "three"] and page["more"]
    before = page["entries"][0]["id"]
    rest = client.get(f"{URL}/{lead}/record", params={"before": before}).json()
    assert [entry["text"] for entry in rest["entries"]] == ["one"] and not rest["more"]
    assert client.get(f"{URL}/{lead}/record", params={"limit": "x"}).status_code == 400
    with pytest.raises(OrchestratorError, match="unknown chat"):
        chats.chat_record(orch, "demo", "nobody")


# -- reopening a chat ----------------------------------------------------------------------------


def notes(orch: Orchestrator, chat_id: str) -> list[str]:
    return [entry.text for entry in kept(orch, chat_id) if entry.kind == "note"]


def test_a_chat_resumes_its_session_while_it_exists(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    use(monkeypatch, "claude", FakeClaude)
    lead, _ = chat(orch, "The login fails", provider="claude")

    run = follow_up(orch, lead, "Go on")

    (seen,) = claude_runs(config.run_dir(run.id))
    assert "--resume" in seen["argv"] and seen["prompt"] == "Go on"
    assert notes(orch, lead) == []


def test_a_chat_whose_session_the_cli_lost_goes_on_from_a_summary(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Claude Code says that the session is gone: the same turn runs again in a new one."""
    use(monkeypatch, "claude", FakeClaude)
    lead, first = chat(orch, "The login fails", provider="claude")
    orch.archive_chat("demo", lead, confirm=True)
    monkeypatch.setenv("FAKE_LOST_SESSION", "1")

    run = follow_up(orch, lead, "Go on")

    assert run.status is RunStatus.DONE, run.error
    (seen,) = claude_runs(config.run_dir(run.id))
    assert "--resume" not in seen["argv"]
    told, _, asked = seen["prompt"].rpartition("\n\n---\n\n")
    assert asked == "Go on"
    assert "User: The login fails" in told and f"You: {first.result}" in told
    text = SESSION_LOST.format(provider="Claude Code")
    assert notes(orch, lead) == [text]
    assert text in [event.text for event in orch.store.events(lead) if event.kind == "info"]
    # The record has the message as it was sent, once, and no failure.
    assert [e.text for e in kept(orch, lead) if e.kind == "message"] == ["The login fails", "Go on"]
    assert "error" not in [entry.kind for entry in kept(orch, lead)]
    assert orch.agent(lead).session_id  # the new one, for the next turn


def test_a_chat_whose_session_file_is_gone_goes_on_from_a_summary(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Codex may start a new thread without a word: its files are looked at before the turn."""
    monkeypatch.setenv("CODEX_HOME", str(tmp_path / "codex"))
    use(monkeypatch, "codex", FakeCodex)
    lead, _ = chat(orch, "The login fails", provider="codex")
    folder = tmp_path / "codex" / "sessions" / "2026" / "12" / "21"
    folder.mkdir(parents=True)
    (folder / "rollout-1-another.jsonl").touch()

    run = follow_up(orch, lead, "Go on")

    (seen,) = codex_runs(config.run_dir(run.id))
    assert "resume" not in seen["argv"]
    assert "User: The login fails" in seen["prompt"] and seen["prompt"].endswith("Go on")
    assert notes(orch, lead) == [SESSION_LOST.format(provider="Codex")]


def test_a_provider_that_cannot_resume_starts_every_later_turn_from_the_summary(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FAKE_NO_RESUME", "1")
    lead, first = chat(orch, "The login fails")

    run = follow_up(orch, lead, "Go on")

    prompt = json.loads((config.run_dir(run.id) / "ctx.json").read_text())["prompt"]
    assert "User: The login fails" in prompt and prompt.endswith("\n\n---\n\nGo on")
    given = json.loads((config.run_dir(first.id) / "ctx.json").read_text())["prompt"]
    assert given == "The login fails"  # nothing to tell yet
    assert notes(orch, lead) == []


def agent_on(session: str | None) -> Agent:
    return Agent("a-1", "demo", "a", "lead", "x", "/tmp", session_id=session)


def test_codex_tells_a_missing_thread_only_where_its_files_are(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    gone = CodexProvider.session_gone
    assert not gone(agent_on("t-1"))  # no files at all: it cannot tell
    folder = tmp_path / "sessions" / "2026" / "12" / "21"
    folder.mkdir(parents=True)
    (folder / "rollout-1-t-2.jsonl").touch()
    assert gone(agent_on("t-1")) and not gone(agent_on("t-2")) and not gone(agent_on(None))
    (tmp_path / "archived_sessions").mkdir()
    (tmp_path / "archived_sessions" / "rollout-1-t-1.jsonl").touch()
    assert not gone(agent_on("t-1"))


def test_cursor_tells_a_missing_chat_only_where_its_files_are(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("CURSOR_CONFIG_DIR", str(tmp_path))
    gone = CursorProvider.session_gone
    assert not gone(agent_on("c-1"))
    (tmp_path / "chats" / "w" / "c-2").mkdir(parents=True)
    assert not gone(agent_on("c-1"))  # not laid out as expected
    (tmp_path / "chats" / "w" / "c-2" / "store.db").touch()
    assert gone(agent_on("c-1")) and not gone(agent_on("c-2")) and not gone(agent_on("*"))


def test_opencode_tells_a_missing_session_from_its_database(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path))
    monkeypatch.delenv("OPENCODE_DB", raising=False)
    gone = OpencodeProvider.session_gone
    assert not gone(agent_on("ses_1"))
    (tmp_path / "opencode").mkdir()
    with sqlite3.connect(tmp_path / "opencode" / "opencode.db") as conn:
        conn.execute("CREATE TABLE other (id TEXT)")
    assert not gone(agent_on("ses_1"))  # no such table: it cannot tell
    with sqlite3.connect(tmp_path / "opencode" / "opencode.db") as conn:
        conn.execute("CREATE TABLE session (id TEXT)")
        conn.execute("INSERT INTO session VALUES ('ses_2')")
    assert gone(agent_on("ses_1")) and not gone(agent_on("ses_2"))
    with sqlite3.connect(tmp_path / "opencode" / "opencode-dev.db") as conn:  # another channel
        conn.execute("CREATE TABLE session (id TEXT)")
        conn.execute("INSERT INTO session VALUES ('ses_1')")
    assert not gone(agent_on("ses_1"))


# -- the summary -----------------------------------------------------------------------------------


def test_the_summary_keeps_the_first_message_and_the_latest_turns(
    orch: Orchestrator, project: str, no_runners: None
) -> None:
    lead, run = queued(orch, "The goal")
    for number in range(40):
        if number:
            run = orch.send(lead.id, f"message {number}")
        record.message(orch.store, run)
        record.reply(orch.store, run, f"answer {number} " + "x" * 2000)
        orch.store.finish_run(run.id, RunStatus.DONE, result="done")
    last = orch.send(lead.id, "the new one")
    record.message(orch.store, last)

    text = record.summary(orch.store, orch.agent(lead.id), last.id)

    assert len(text) < record.SUMMARY_LIMIT + record.FIRST_LIMIT
    assert "User: The goal" in text and "answer 39" in text and "answer 38" in text
    assert "answer 1 " not in text and "earlier turns left out]" in text
    assert "the new one" not in text  # the turn's own message comes after it
    assert text.index("answer 38") < text.index("answer 39")


def test_the_summary_has_only_the_messages_earlier_turns_got(
    orch: Orchestrator, project: str, no_runners: None
) -> None:
    lead, first = queued(orch, "The goal")
    ids = [orch.queue_message(lead.id, text).id for text in ("early", "in this turn", "waiting")]
    new = orch.send(lead.id, "Go on")
    orch.mark_messages_delivered(ids[:1], first.id)
    orch.mark_messages_delivered(ids[1:2], new.id)

    text = record.summary(orch.store, orch.agent(lead.id), new.id)

    assert "User: early" in text and "in this turn" not in text and "waiting" not in text


def test_turns_from_before_the_record_are_in_the_summary(
    orch: Orchestrator, project: str, no_runners: None
) -> None:
    lead, run = queued(orch, "An old message")
    orch.store.finish_run(run.id, RunStatus.DONE, result="An old answer")
    new = orch.send(lead.id, "Go on")

    text = record.summary(orch.store, orch.agent(lead.id), new.id)

    assert "User: An old message\nYou: An old answer" in text
    assert record.summary(orch.store, orch.agent(lead.id), run.id) == ""


@pytest.mark.parametrize("body", ['{"agents":[{"name":"x"}]}', '{"agents":7}', '{"agents":[{"id"'])
def test_a_notification_of_another_shape_stays_as_it_is(
    orch: Orchestrator, project: str, body: str
) -> None:
    orch.create_agent("demo", name="lead", worktree=False)
    [agent] = orch.store.list_agents("demo")
    text = f"[orch notification] Agents finished.\n{body}"
    with orch.store.connection() as conn:
        record._add(conn, agent.id, record.NOTICE, record.SYSTEM, text)
    assert [entry.text for entry in kept(orch, agent.id)] == [text]
