"""The live state: `GET /api/live` pushes changes as server-sent events instead of being polled.

Every `LIVE_EVERY` seconds the stream builds what `/api/state` returns and sends it as an
`event: state` when it differs from the last one sent. Its `id` is a digest of the body, so a
client that reconnects with that `Last-Event-ID` (EventSource does) gets no snapshot until
something changes, and one with an older id gets the current state at once.

With `?agent=<id>` it also sends `event: events`: that agent's new events (prompts, replies,
tool calls), in the row shape of `/api/agents/<id>/events`, after the event id `?after=`
(default: the agent's latest when the stream opens). Those frames carry no `id`, so the
client's `Last-Event-ID` stays the state digest; a client resumes the events with `?after=`.

With `?chat=<id>` it also sends `event: checklists`: `{"chat_id", "checklists", "checks"}`, how
far each agent of the chat is, as `/api/projects/<name>/chats/<id>/checklists` tells it, and the
latest checks of its work (`checks` of its `/steps`); at once when the stream opens, then on each
change. And `event: record`: `{"chat_id", "entries", "more"}`, the
latest page of its record as `/api/projects/<name>/chats/<id>/record` tells it, when the stream
opens; then `{"chat_id", "entries"}`, only the entries that are new or changed (a tool use that
ended, a batch of commands that grew). There is no cursor, since an entry changes in place: a
client that reconnects gets the page again. Those frames carry no `id` either.

Actions stay on the REST routes; this route only reads.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import AsyncIterator, Callable
from typing import Any

import anyio
from starlette.requests import Request
from starlette.responses import JSONResponse, Response, StreamingResponse

LIVE_EVERY = 1.0  # seconds between two looks at the state
KEEPALIVE_EVERY = 15.0  # seconds of quiet before a comment keeps proxies and sockets open
RETRY_MS = 2000  # how long EventSource waits before it reconnects
MAX_TICKS: int | None = None  # tests end the stream after so many looks; None: never

Snapshot = Callable[[], dict[str, Any]]
NewEvents = Callable[[int], list[dict[str, Any]]]
Checklists = Callable[[], dict[str, Any]]
Record = Callable[[], dict[str, Any]]


def encode(value: Any) -> str:
    """Compact JSON, as JSONResponse writes it."""
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def digest(body: str) -> str:
    return hashlib.sha256(body.encode()).hexdigest()[:16]


def frame(event: str, data: str, event_id: str | None = None) -> str:
    head = f"id: {event_id}\n" if event_id else ""
    return f"{head}event: {event}\ndata: {data}\n\n"


async def frames(
    snapshot: Snapshot,
    last_id: str | None = None,
    agent_id: str | None = None,
    new_events: NewEvents | None = None,
    after: int = 0,
    checklists: Checklists | None = None,
    record: Record | None = None,
) -> AsyncIterator[str]:
    """The stream's text: `retry`, then a state frame on each change, the agent's new
    events, the chat's checklists on each change, its record's new and changed entries, and a
    keepalive comment after a quiet spell. `snapshot`, `new_events`, `checklists` and `record`
    block, so they run in a thread."""
    yield f"retry: {RETRY_MS}\n\n"
    listed: str | None = None
    known: dict[int, dict[str, Any]] | None = None  # the record's last page, by entry id
    ticks, quiet = 0, 0.0
    while True:
        body = encode(await anyio.to_thread.run_sync(snapshot))
        sent = False
        if (state_id := digest(body)) != last_id:
            yield frame("state", body, state_id)
            last_id, sent = state_id, True
        if new_events is not None:
            rows = await anyio.to_thread.run_sync(new_events, after)
            if rows:
                yield frame("events", encode({"agent_id": agent_id, "events": rows}))
                after, sent = rows[-1]["id"], True
        if checklists is not None:
            body = encode(await anyio.to_thread.run_sync(checklists))
            if body != listed:
                yield frame("checklists", body)
                listed, sent = body, True
        if record is not None:
            page = await anyio.to_thread.run_sync(record)
            entries = page["entries"]
            if known is None:
                yield frame("record", encode(page))
                sent = True
            elif fresh := [entry for entry in entries if known.get(entry["id"]) != entry]:
                yield frame("record", encode({"chat_id": page["chat_id"], "entries": fresh}))
                sent = True
            known = {entry["id"]: entry for entry in entries}
        ticks += 1
        if MAX_TICKS is not None and ticks >= MAX_TICKS:
            return
        quiet = 0.0 if sent else quiet + LIVE_EVERY
        if quiet >= KEEPALIVE_EVERY:
            yield ": keepalive\n\n"
            quiet = 0.0
        await anyio.sleep(LIVE_EVERY)


def response(
    request: Request,
    snapshot: Snapshot,
    agent_id: str | None = None,
    new_events: NewEvents | None = None,
    after: int = 0,
    checklists: Checklists | None = None,
    record: Record | None = None,
) -> Response:
    last_id = request.headers.get("last-event-id")
    return StreamingResponse(
        frames(snapshot, last_id, agent_id, new_events, after, checklists, record),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def refused(message: str) -> Response:
    return JSONResponse({"error": message}, status_code=400)
