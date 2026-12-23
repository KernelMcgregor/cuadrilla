"""The record of a new chat on Auto, whose lead picks the workflow it runs (table
`workflow_picks`; docs/workflows.md#auto). core/auto_pick.py runs the pick; this module only
reads and writes the record.

A chat on Auto has a row from its creation, `picking` until its run of the picked workflow has
begun, then `started`. The row keeps the owner's first message, the run's task, since the pick
turn is not the run's.
"""

from __future__ import annotations

from dataclasses import dataclass

from .models import Agent
from .store import Store, now

PICKING, STARTED = "picking", "started"


@dataclass(frozen=True)
class Pick:
    chat_id: str
    task: str
    workflow: str | None
    why: str | None
    status: str


def on_auto(agent: Agent) -> bool:
    """Whether the agent, a lead, leads a new chat that names no workflow: one started from New
    chat (a title, no parent) whose workflow, chosen or the repo's, was not recorded."""
    return agent.title is not None and agent.parent_id is None and agent.workflow is None


def open_pick(store: Store, chat_id: str, task: str) -> None:
    with store.connection() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO workflow_picks (chat_id, task, status, created_at)"
            " VALUES (?, ?, ?, ?)",
            (chat_id, task, PICKING, now()),
        )


def get(store: Store, chat_id: str) -> Pick | None:
    with store.connection() as conn:
        row = conn.execute(
            "SELECT chat_id, task, workflow, why, status FROM workflow_picks WHERE chat_id = ?",
            (chat_id,),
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


def claim(store: Store, chat_id: str) -> bool:
    """Mark the pick started; True for the one caller that did (a runner ending the pick turn
    and a sweep may both try)."""
    with store.connection() as conn:
        cursor = conn.execute(
            "UPDATE workflow_picks SET status = ? WHERE chat_id = ? AND status = ?",
            (STARTED, chat_id, PICKING),
        )
    return cursor.rowcount == 1


def open_picks(store: Store) -> list[Pick]:
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT chat_id, task, workflow, why, status FROM workflow_picks WHERE status = ?",
            (PICKING,),
        ).fetchall()
    return [Pick(**dict(row)) for row in rows]
