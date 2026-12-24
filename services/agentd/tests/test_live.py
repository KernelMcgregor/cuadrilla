"""The live state (`/api/live`, web/live.py): server-sent events that push the state when it
changes and an agent's new events, and that resume after a reconnect."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import anyio
import pytest
from starlette.testclient import TestClient

from agentd import record
from agentd.models import ToolCall
from agentd.service import Orchestrator
from agentd.web import live
from agentd.web.app import app, state


@pytest.fixture
def client(orch: Orchestrator) -> TestClient:
    return TestClient(app, base_url="http://localhost")


@pytest.fixture(autouse=True)
def quick(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(live, "LIVE_EVERY", 0.01)


def parse(text: str) -> list[dict[str, Any]]:
    """The frames of an event stream: `retry`, `comment` or an event with its `id` and data."""
    out = []
    for block in text.split("\n\n"):
        if not block:
            continue
        fields: dict[str, Any] = {}
        for line in block.split("\n"):
            if line.startswith(":"):
                fields["comment"] = line[1:].strip()
            else:
                key, _, value = line.partition(": ")
                fields[key] = value
        if "data" in fields:
            fields["data"] = json.loads(fields["data"])
        out.append(fields)
    return out


def stream(client: TestClient, url: str, ticks: int, **headers: str) -> list[dict[str, Any]]:
    live.MAX_TICKS = ticks
    try:
        response = client.get(url, headers=headers)
    finally:
        live.MAX_TICKS = None
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-cache"
    return parse(response.text)


def test_the_first_frame_is_the_state_that_api_state_returns(client: TestClient) -> None:
    frames = stream(client, "/api/live", ticks=3)

    retry, state = frames
    assert retry == {"retry": str(live.RETRY_MS)}
    assert state["event"] == "state"
    assert state["data"] == client.get("/api/state").json()
    assert state["id"] == live.digest(live.encode(state["data"]))


def test_a_change_pushes_a_new_state_and_no_change_pushes_nothing(
    orch: Orchestrator, repo: Path
) -> None:
    facade = Orchestrator()  # one for the whole stream, as /api/live does
    gen = live.frames(lambda: state(facade, None, {}))  # type: ignore[arg-type]

    async def run() -> tuple[str, str, list[str]]:
        await anext(gen)  # retry
        first = await anext(gen)
        await anyio.to_thread.run_sync(orch.add_project, str(repo), "demo")
        second = await anext(gen)
        quiet = []
        with anyio.move_on_after(0.2):
            async for item in gen:
                quiet.append(item)
        return first, second, quiet

    first_text, second_text, quiet = anyio.run(run)
    (first,), (second,) = parse(first_text), parse(second_text)

    assert first["data"]["projects"] == []
    assert [p["name"] for p in second["data"]["projects"]] == ["demo"]
    assert second["id"] != first["id"]
    assert quiet == []  # nothing changed, and the quiet spell is shorter than a keepalive


def test_a_quiet_stream_sends_keepalive_comments(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(live, "KEEPALIVE_EVERY", 0.02)
    gen = live.frames(lambda: {"same": True})

    async def take() -> list[str]:
        return [await anext(gen) for _ in range(4)]

    retry, state, *rest = anyio.run(take)
    assert state.startswith("id: ")
    assert rest == [": keepalive\n\n", ": keepalive\n\n"]


def test_a_reconnect_with_the_current_id_skips_the_snapshot_and_an_old_id_gets_it(
    client: TestClient, orch: Orchestrator, repo: Path
) -> None:
    (_, first) = stream(client, "/api/live", ticks=1)

    resumed = stream(client, "/api/live", ticks=2, **{"Last-Event-ID": first["id"]})
    orch.add_project(str(repo), "demo")
    stale = stream(client, "/api/live", ticks=1, **{"Last-Event-ID": first["id"]})

    assert resumed == [{"retry": str(live.RETRY_MS)}]
    assert stale[1]["event"] == "state" and stale[1]["id"] != first["id"]
    assert [p["name"] for p in stale[1]["data"]["projects"]] == ["demo"]


def test_an_agent_stream_pushes_only_its_new_events(
    client: TestClient, orch: Orchestrator, repo: Path
) -> None:
    orch.add_project(str(repo), "demo", "fake")
    agent, _ = orch.spawn("demo", "first task", name="one")
    orch.wait([agent.id], timeout=30)

    before = stream(client, f"/api/live?agent={agent.id}", ticks=1)
    orch.send(agent.id, "second task")
    orch.wait([agent.id], timeout=30)
    after = stream(client, f"/api/live?agent={agent.id}&after=0", ticks=1)

    # Opened after the first turn: the cursor starts at its latest event, so nothing old.
    assert [f["event"] for f in before[1:]] == ["state"]
    events = after[2]
    assert events["event"] == "events" and "id" not in events
    assert events["data"]["agent_id"] == agent.id
    prompts = [e["text"] for e in events["data"]["events"] if e["kind"] == "prompt"]
    assert prompts == ["first task", "second task"]

    last = events["data"]["events"][-1]["id"]
    caught_up = stream(client, f"/api/live?agent={agent.id}&after={last}", ticks=1)
    assert [f["event"] for f in caught_up[1:]] == ["state"]


@pytest.fixture
def quiet_chat(
    orch: Orchestrator, repo: Path, monkeypatch: pytest.MonkeyPatch, team_chats: None
) -> tuple[str, Any]:
    """A chat and its run, which no runner starts: the tests write its record themselves."""
    monkeypatch.setattr("agentd.core.launcher.launch", lambda store, run: None)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)
    orch.add_project(str(repo), "demo", "fake")
    started = orch.start_chat("demo", "fix the login")
    run = orch.store.get_run(started["run_id"])
    record.message(orch.store, run)
    return started["chat"]["id"], run


def test_a_chat_stream_pushes_its_record_then_only_new_and_changed_entries(
    orch: Orchestrator, quiet_chat: tuple[str, Any]
) -> None:
    lead, run = quiet_chat
    store = orch.store
    gen = live.frames(
        lambda: {}, record=lambda: {"chat_id": lead, **orch.chat_record("demo", lead)}
    )
    steps = [
        lambda: record.tool(store, run, ToolCall("Bash", {"command": "ls"}, "c1")),
        lambda: record.tool(store, run, ToolCall(id="c1", ok=True, output="a.py", duration_ms=5)),
        lambda: record.tool(store, run, ToolCall("Bash", {"command": "pwd"}, "c2")),
        lambda: record.reply(store, run, "Fixed."),
    ]

    async def follow() -> tuple[list[str], list[str]]:
        with anyio.fail_after(30):
            seen = [await anext(gen) for _ in range(3)][2:]  # after retry and the state
            for step in steps:
                await anyio.to_thread.run_sync(step)
                seen.append(await anext(gen))
        quiet = []
        with anyio.move_on_after(0.2):
            async for item in gen:
                quiet.append(item)
        return seen, quiet

    seen, quiet = anyio.run(follow)
    pushed = [parse(text)[0] for text in seen]
    assert all(each["event"] == "record" and "id" not in each for each in pushed)
    first, *later = [each["data"] for each in pushed]
    assert first["chat_id"] == lead and first["more"] is False
    assert [entry["text"] for entry in first["entries"]] == ["fix the login"]
    assert all(set(each) == {"chat_id", "entries"} for each in later)

    # One entry each time, never the message again: the batch grows under its first id.
    (began,), (ended,), (grown,), (reply,) = [each["entries"] for each in later]
    assert began["kind"] == "commands" and began["ok"] is None
    assert ended["id"] == grown["id"] == began["id"]
    assert ended["ok"] is True and ended["commands"][0]["output"] == "a.py"
    assert [each["text"] for each in grown["commands"]] == ["ls", "pwd"]
    assert reply["text"] == "Fixed."
    assert quiet == []


def test_the_live_route_sends_the_record_that_the_chat_route_returns(
    client: TestClient, orch: Orchestrator, quiet_chat: tuple[str, Any]
) -> None:
    lead, _ = quiet_chat
    page = client.get(f"/api/projects/demo/chats/{lead}/record").json()

    for url in (f"/api/live?chat={lead}", f"/api/live?chat={lead}&agent={lead}&after=0"):
        sent = [f["data"] for f in stream(client, url, ticks=3) if f.get("event") == "record"]
        assert sent == [{"chat_id": lead, **page}]  # once, as nothing changed
    assert not [f for f in stream(client, "/api/live", ticks=1) if f.get("event") == "record"]


def test_an_unknown_agent_or_a_bad_cursor_is_refused_before_the_stream(
    client: TestClient,
) -> None:
    unknown = client.get("/api/live?agent=nobody")
    bad = client.get("/api/live?agent=nobody&after=x")
    negative = client.get("/api/live?agent=nobody&after=-1")

    assert unknown.status_code == 400 and "unknown agent" in unknown.json()["error"]
    assert bad.status_code == 400 and "event id" in bad.json()["error"]
    assert negative.status_code == 400 and "event id" in negative.json()["error"]


def test_a_foreign_host_is_refused(client: TestClient) -> None:
    assert client.get("/api/live", headers={"host": "evil.example"}).status_code == 403
