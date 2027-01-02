"""The record of a new chat on Auto, whose lead picks the workflow it runs (table
`workflow_picks`; docs/workflows.md#auto). core/auto_pick.py runs the pick; this module only
reads and writes the record.

A chat on Auto has a row from its creation: `picking` until its pick turn is over, then
`starting` while one process begins its run (`claim`), then `started` once the run has begun,
or could not (`done`). A process that dies while starting leaves the row `starting`, which a
later one takes over once it is older than a grace period (`stale`).

A lead that answers, or acts by a quick action, needs no workflow: it picks NONE, and the chat stays
`picking`, so that a later message that asks for a change can still have one.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime

from .models import Agent
from .store import Store, now

PICKING, STARTING, STARTED = "picking", "starting", "started"
NONE = "none"  # in place of a workflow's name


@dataclass(frozen=True)
class Pick:
    chat_id: str
    workflow: str | None
    why: str | None
    status: str
    claimed_at: str | None
    after_run: int | None = None  # with NONE before: the workflow's task came after this run


COLUMNS = "chat_id, workflow, why, status, claimed_at, after_run"


def on_auto(agent: Agent) -> bool:
    """Whether the agent, a lead, leads a new chat that names no workflow: one started from New
    chat (a title, no parent) whose workflow, chosen or the repo's, was not recorded."""
    return agent.title is not None and agent.parent_id is None and agent.workflow is None


def open_pick(store: Store, chat_id: str) -> None:
    with store.connection() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO workflow_picks (chat_id, status, created_at) VALUES (?, ?, ?)",
            (chat_id, PICKING, now()),
        )


def get(store: Store, chat_id: str) -> Pick | None:
    with store.connection() as conn:
        row = conn.execute(
            f"SELECT {COLUMNS} FROM workflow_picks WHERE chat_id = ?", (chat_id,)
        ).fetchone()
    return Pick(**dict(row)) if row else None


def picking(store: Store, chat_id: str) -> bool:
    """Whether the chat's lead has yet to pick its workflow."""
    found = get(store, chat_id)
    return found is not None and found.status == PICKING


def choose(store: Store, chat_id: str, workflow: str, why: str) -> bool:
    """Record the lead's pick; a later one replaces it. False: the chat picks no more."""
    with store.connection() as conn:
        cursor = conn.execute(
            "UPDATE workflow_picks SET workflow = ?, why = ?, picked_at = ?"
            " WHERE chat_id = ? AND status = ?",
            (workflow, why, now(), chat_id, PICKING),
        )
    return cursor.rowcount == 1


def went_without(store: Store, chat_id: str, run_id: int) -> None:
    """A turn of a chat that picked NONE has ended, the run `run_id`."""
    with store.connection() as conn:
        conn.execute(
            "UPDATE workflow_picks SET after_run = ? WHERE chat_id = ? AND workflow = ?"
            " AND after_run IS NOT ?",
            (run_id, chat_id, NONE, run_id),
        )


def claim(store: Store, found: Pick) -> bool:
    """Mark the pick `starting`, from the state it was read in; True for the one caller that
    did (a runner ending the pick turn and a sweep may both try)."""
    with store.connection() as conn:
        cursor = conn.execute(
            "UPDATE workflow_picks SET status = ?, claimed_at = ?"
            " WHERE chat_id = ? AND status = ? AND claimed_at IS ?",
            (STARTING, now(), found.chat_id, found.status, found.claimed_at),
        )
    return cursor.rowcount == 1


def done(store: Store, chat_id: str) -> None:
    """The pick's run has begun, or could not: nothing more to do."""
    with store.connection() as conn:
        conn.execute("UPDATE workflow_picks SET status = ? WHERE chat_id = ?", (STARTED, chat_id))


def stale(found: Pick, seconds: float) -> bool:
    """Whether a `starting` pick was claimed more than `seconds` ago: its process died."""
    if found.status != STARTING or found.claimed_at is None:
        return False
    return (datetime.now(UTC) - datetime.fromisoformat(found.claimed_at)).total_seconds() >= seconds


def unstarted(store: Store) -> list[Pick]:
    """The picks whose run has not begun yet."""
    with store.connection() as conn:
        rows = conn.execute(
            f"SELECT {COLUMNS} FROM workflow_picks WHERE status IN (?, ?)", (PICKING, STARTING)
        ).fetchall()
    return [Pick(**dict(row)) for row in rows]
