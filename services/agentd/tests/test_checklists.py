"""Each agent's checklist (checklists.py): what a CLI's todo or plan events become, how they are
stored and streamed, and the lead's plan for an agent without a list. No real CLI runs."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import anyio
import pytest
from starlette.testclient import TestClient

from agentd import checklists, providers
from agentd.models import CHECKLIST, COMPACT, Agent, Checklist, Step
from agentd.providers.base import turn_stream
from agentd.service import Orchestrator
from agentd.store import Store
from agentd.web import live
from agentd.web.app import app

# Chats on Auto run as one team, without a pick (conftest.team_chats).
pytestmark = pytest.mark.usefixtures("team_chats")

URL = "/api/projects/demo/chats"
PLAN = """# Plan: scores

## Goal and issue
- Roll the numbers (#12).

## Team
- **core** (worker): `src/core/`, adds the event
  - nested detail
- renderer (worker): `src/ui/`, animates it
- reviewer: reads the whole diff

## Tests
- cargo test
"""


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(live, "LIVE_EVERY", 0.01)
    return TestClient(app, base_url="http://localhost")


def settle(orch: Orchestrator, agent_id: str) -> None:
    idle, _ = orch.wait([agent_id], timeout=60)
    assert idle


def chat(orch: Orchestrator, message: str) -> str:
    lead = orch.start_chat("demo", message, provider="fake")["chat"]["id"]
    settle(orch, lead)
    return lead


def worker(orch: Orchestrator, lead: str, name: str, message: str = "go", **options: Any) -> str:
    agent, _ = orch.spawn(
        "demo", message, name=name, parent_id=lead, provider="fake", worktree=False, **options
    )
    settle(orch, agent.id)
    return agent.id


def shown(orch: Orchestrator, chat_id: str) -> dict[str, list[tuple[str, str]]]:
    return {
        view["agent_id"]: [(step["text"], step["state"]) for step in view["steps"]]
        for view in orch.chat_checklists("demo", chat_id)
    }


# -- stored and streamed ----------------------------------------------------------------------


def test_items_appear_and_change_state(
    orch: Orchestrator, project: Any, client: TestClient
) -> None:
    lead = chat(orch, "TODO Read_it:in_progress,Fix_it:pending")
    (first,) = client.get(f"{URL}/{lead}/checklists").json()["checklists"]
    orch.send(lead, "TODO Read_it:done,Fix_it:in_progress")
    settle(orch, lead)
    (second,) = client.get(f"{URL}/{lead}/checklists").json()["checklists"]

    assert first.pop("updated_at") and second.pop("updated_at")
    same = {"agent_id": lead, "name": first["name"], "status": "done", "source": "agent"}
    same |= {"role": "lead", "purpose": None}
    assert first == {
        **same,
        "steps": [
            {"text": "Read it", "state": "in_progress"},
            {"text": "Fix it", "state": "pending"},
        ],
        "done": 0,
        "total": 2,
    }
    assert second == {
        **same,
        "steps": [
            {"text": "Read it", "state": "done"},
            {"text": "Fix it", "state": "in_progress"},
        ],
        "done": 1,
        "total": 2,
    }
    assert not any(event.kind == CHECKLIST for event in orch.events(lead))


def frames(text: str, event: str) -> list[dict[str, Any]]:
    found = []
    for block in text.split("\n\n"):
        lines = dict(line.partition(": ")[::2] for line in block.split("\n") if line)
        if lines.get("event") == event:
            assert "id" not in lines  # Last-Event-ID stays the state's
            found.append(json.loads(lines["data"]))
    return found


def test_the_stream_pushes_each_change_while_the_turn_runs(
    orch: Orchestrator, project: Any
) -> None:
    lead = orch.start_chat(
        "demo", "TODO Read_it:in_progress SLEEP 1 TODO Read_it:done", provider="fake"
    )["chat"]["id"]

    def lists() -> dict[str, Any]:
        return {"chat_id": lead, "checklists": orch.chat_checklists("demo", lead)}

    async def run() -> list[tuple[str, str]]:
        seen: list[tuple[str, str]] = []
        with anyio.fail_after(60):
            async for text in live.frames(lambda: {}, checklists=lists):
                for data in frames(text, "checklists"):
                    (view,) = data["checklists"]
                    seen += [(view["status"], step["state"]) for step in view["steps"]]
                if ("done", "done") in seen:
                    return seen
        return seen

    seen = anyio.run(run)
    assert ("running", "in_progress") in seen
    assert [state for _, state in seen] == sorted((s for _, s in seen), reverse=True)


def test_the_live_route_sends_a_chats_checklists_once_while_they_stay(
    orch: Orchestrator, project: Any, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = chat(orch, "TODO Read_it:done")
    monkeypatch.setattr(live, "MAX_TICKS", 3)

    (data,) = frames(client.get("/api/live", params={"chat": lead}).text, "checklists")
    both = client.get("/api/live", params={"chat": lead, "agent": lead, "after": 0}).text
    assert data == {
        "chat_id": lead,
        "checklists": client.get(f"{URL}/{lead}/checklists").json()["checklists"],
        "checks": None,
    }
    assert len(frames(both, "checklists")) == len(frames(both, "events")) == 1
    assert not frames(client.get("/api/live").text, "checklists")
    assert client.get("/api/live", params={"chat": "nobody"}).status_code == 400
    member = worker(orch, lead, "core")
    assert client.get("/api/live", params={"chat": member}).status_code == 400  # no chat's lead


def test_single_steps_change_the_list_across_turns(orch: Orchestrator, project: Any) -> None:
    lead = chat(orch, "STEP 1=Read_it:pending STEP 2=Fix_it:pending STEP 1=:done")
    assert shown(orch, lead)[lead] == [("Read it", "done"), ("Fix it", "pending")]

    orch.send(lead, "STEP 2=Fix_it_well:done STEP 9=:done")  # no step has the key 9
    settle(orch, lead)
    assert shown(orch, lead)[lead] == [("Read it", "done"), ("Fix it well", "done")]

    orch.send(lead, "STEP 3=Next:pending STEP 4=Not_this:pending STEP 4=:removed")
    settle(orch, lead)
    assert shown(orch, lead)[lead] == [("Next", "pending")]  # the finished list made room


def test_a_new_session_starts_a_new_list(orch: Orchestrator, project: Any) -> None:
    lead = chat(orch, "hello")
    (run,) = orch.store.runs_of(lead)
    one = Checklist([Step("Old", key="1")], merge=True)
    checklists.update(orch.store, run, one, "session-1")
    checklists.update(orch.store, run, Checklist([Step("New", key="1")], merge=True), "session-2")
    assert shown(orch, lead)[lead] == [("New", "pending")]


def test_texts_are_cut_and_tokens_left_out(orch: Orchestrator, project: Any) -> None:
    lead = chat(orch, "hello")
    (run,) = orch.store.runs_of(lead)
    steps = [Step("use sk-" + "a" * 30), *(Step("x" * 1000) for _ in range(200))]
    checklists.update(orch.store, run, Checklist(steps), None)
    found = [text for text, _ in shown(orch, lead)[lead]]
    assert found[0] == "use [redacted]"
    assert len(found) == checklists.STEPS_LIMIT and len(found[1]) == checklists.TEXT_LIMIT


def test_a_compaction_changes_no_list(orch: Orchestrator, project: Any) -> None:
    lead = chat(orch, "TODO Read_it:done CONTEXT 500")
    run = orch.compact(lead, "TODO Other:pending")
    settle(orch, lead)
    assert orch.store.meta(run.id).kind == COMPACT
    assert shown(orch, lead)[lead] == [("Read it", "done")]


def test_deleting_the_chat_deletes_its_lists(orch: Orchestrator, project: Any) -> None:
    lead = chat(orch, "TODO Read_it:done")
    (run,) = orch.store.runs_of(lead)
    orch.delete_chat("demo", lead, confirm=True)
    checklists.update(orch.store, run, Checklist([Step("Late")]), None)  # a turn that was ending
    assert checklists.read(orch.store, [lead]) == {}


def test_an_older_database_gets_the_table(tmp_path: Path) -> None:
    path = tmp_path / "orch.db"
    Store(path)
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE checklists")
    assert checklists.read(Store(path), ["nobody"]) == {}


# -- the lead's plan --------------------------------------------------------------------------


def write_plan(orch: Orchestrator, lead: str, text: str, name: str = "plan.md") -> None:
    agent = orch.agent(lead)
    folder = Path(agent.cwd) / ".agents" / "tasks" / lead / "plans"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{lead}-{name}").write_text(text)


def test_agents_without_a_list_get_the_leads_plan_steps(orch: Orchestrator, project: Any) -> None:
    lead = chat(orch, "hello")
    write_plan(orch, lead, PLAN)
    core = "core (worker): src/core/, adds the event"
    renderer = "renderer (worker): src/ui/, animates it"
    review = "reviewer: reads the whole diff"
    assert shown(orch, lead) == {
        lead: [(core, "pending"), (renderer, "pending"), (review, "pending")]
    }

    done = worker(orch, lead, "core")
    failed = worker(orch, lead, "renderer", "FAIL")
    extra = worker(orch, lead, "helper", "TODO Look:done", role="explorer")
    views = {view["agent_id"]: view for view in orch.chat_checklists("demo", lead)}
    assert shown(orch, lead) == {
        lead: [(core, "done"), (renderer, "pending"), (review, "pending")],
        done: [(core, "done")],
        failed: [(renderer, "pending")],
        extra: [("Look", "done")],
    }
    assert [views[each]["source"] for each in (lead, done, extra)] == ["plan", "plan", "agent"]
    assert views[lead]["updated_at"] is None and views[lead]["done"] == 1


def test_a_plan_counts_once_approved_and_the_last_one_wins(
    orch: Orchestrator, project: Any
) -> None:
    lead = chat(orch, "hello")
    write_plan(orch, lead, "## Team\n- first\n", "plan-1.md")
    write_plan(orch, lead, "## Team\n- second\n", "plan-2.md")
    orch.store.set_plan_state(lead, "review")
    (view,) = orch.chat_checklists("demo", lead)
    assert view["steps"] == [] and view["source"] is None
    orch.store.set_plan_state(lead, None)
    assert shown(orch, lead)[lead] == [("second", "pending")]


def test_plan_steps_reads_headings_numbers_and_nothing() -> None:
    assert checklists.plan_steps("## Team ##\n### `api`\n- a detail\n### ui\n## Tests\n- x") == [
        "api",
        "ui",
    ]
    assert checklists.plan_steps("## Team\n1. api\n2) ui") == ["api", "ui"]
    assert checklists.plan_steps("## Team\nJust me.\n") == []
    assert checklists.plan_steps("# No team") == []


def test_owners_are_found_by_name_then_by_role() -> None:
    def agent(name: str, role: str) -> Agent:
        return Agent(f"{name}-1", "demo", name, role, "fake", "/")

    lead, api, two = agent("Fix it", "lead"), agent("api", "worker"), agent("api-v2", "tester")
    steps = ["Lead: plans", "tester checks it", "API worker: src/api", "worker for docs", "rapid"]
    assert checklists.owners(steps, lead, [api, two]) == [lead, two, api, None, None]


# -- each CLI's own events --------------------------------------------------------------------


def reported(provider: str, lines: list[dict]) -> list[tuple[bool, list[tuple]]]:
    stream = turn_stream(providers.get(provider))
    events = [event for line in lines for event in stream.feed(json.dumps(line))]
    return [
        (event.checklist.merge, [(s.key, s.text, s.state) for s in event.checklist.steps])
        for event in events
        if event.kind == CHECKLIST and event.checklist
    ]


def claude_call(name: str, given: dict, call: str = "t1", parent: str | None = None) -> dict:
    use = {"type": "tool_use", "id": call, "name": name, "input": given}
    return {"type": "assistant", "parent_tool_use_id": parent, "message": {"content": [use]}}


def claude_result(call: str, content: Any) -> dict:
    block = {"type": "tool_result", "tool_use_id": call, "content": content}
    return {"type": "user", "message": {"content": [block]}}


def test_claude_tasks() -> None:
    made = "Task #1 created successfully: Read it"
    assert reported(
        "claude",
        [
            claude_call("TaskCreate", {"subject": "Read it", "description": "…"}),
            claude_call("TaskCreate", {"subject": "Refused"}, "t2"),
            claude_result("t1", [{"type": "text", "text": made}]),
            claude_result("t2", "<error>no</error>"),
            claude_call("TaskUpdate", {"taskId": "1", "status": "in_progress"}),
            claude_call("TaskUpdate", {"taskId": "1", "subject": "Read all"}),
            claude_call("TaskUpdate", {"taskId": "1", "status": "deleted"}),
            claude_call("TaskUpdate", {"taskId": "1", "status": "completed"}, parent="t9"),
        ],
    ) == [
        (True, [("1", "Read it", "pending")]),
        (True, [("1", None, "in_progress")]),
        (True, [("1", "Read all", None)]),
        (True, [("1", None, "removed")]),
    ]
    todos = [{"content": "Fix", "status": "completed", "activeForm": "Fixing"}]
    assert reported("claude", [claude_call("TodoWrite", {"todos": todos})]) == [
        (False, [(None, "Fix", "done")])
    ]


def test_codex_plan() -> None:
    items = [{"text": "Read", "completed": True}, {"text": "Fix", "completed": False}]
    item = {"id": "item_1", "type": "todo_list", "items": items}
    running = (False, [(None, "Read", "done"), (None, "Fix", "in_progress")])
    assert reported(
        "codex",
        [{"type": f"item.{kind}", "item": item} for kind in ("started", "updated", "completed")],
    ) == [running, running, (False, [(None, "Read", "done"), (None, "Fix", "pending")])]


def test_opencode_todowrite() -> None:
    todos = [
        {"content": "Read", "status": "completed"},
        {"content": "Fix", "status": "in_progress"},
        {"content": "Skip", "status": "cancelled"},
    ]
    state = {"status": "completed", "input": {"todos": todos}, "output": "Todos updated"}
    line = {"type": "tool_use", "part": {"tool": "todowrite", "callID": "c", "state": state}}
    assert reported("opencode", [line]) == [
        (False, [(None, "Read", "done"), (None, "Fix", "in_progress"), (None, "Skip", "removed")])
    ]


def test_cursor_update_todos() -> None:
    todos = [{"id": "a", "content": "Read", "status": "TODO_STATUS_IN_PROGRESS"}]
    call = {"updateTodosToolCall": {"args": {"todos": todos, "merge": True}}}
    line = {"type": "tool_call", "subtype": "started", "call_id": "c", "tool_call": call}
    assert reported("cursor", [line]) == [(True, [("a", "Read", "in_progress")])]


def test_gemini_write_todos() -> None:
    todos = [
        {"description": "Read", "status": "in_progress"},
        {"description": "Fix", "status": "blocked"},
    ]
    line = {"type": "tool_use", "tool_name": "write_todos", "parameters": {"todos": todos}}
    assert reported("gemini", [line]) == [
        (False, [(None, "Read", "in_progress"), (None, "Fix", "pending")])
    ]


def test_grok_plan() -> None:
    entries = [{"content": "Read", "priority": "medium", "status": "in_progress"}]
    assert reported("grok", [{"type": "plan", "entries": entries}]) == [
        (False, [(None, "Read", "in_progress")])
    ]


@pytest.mark.parametrize("junk", [None, {}, "x", [None, 3, {"status": 4}]])
def test_a_list_that_is_none_does_no_harm(junk: Any) -> None:
    line = {"type": "plan", "entries": junk}
    assert all(not any(text for _, text, _ in steps) for _, steps in reported("grok", [line]))
