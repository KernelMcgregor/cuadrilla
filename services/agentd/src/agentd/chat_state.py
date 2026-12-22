"""What is set on a chat beyond what its agents do (table `chat_states`): marked done, by the
owner or by the idle rule, moved back to working, snoozed until a time.

The rest of a chat's state is not stored: core/chats.py reads it from the chat's turns and open
decisions, so every event (a turn ends, a question opens) changes it by itself. A message from
outside the chat ends what is set here, in the transaction that queues it (Store.wake_chat).
"""

from __future__ import annotations

import sqlite3
from collections.abc import Collection
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from . import record
from .models import ACTIVE
from .store import Store

DONE, WORKING = "done", "working"
MANUAL, AUTO = "manual", "auto"
SNOOZE_DAYS = 7  # without a date


def clock() -> datetime:
    """The time now (a function of its own for the tests)."""
    return datetime.now(UTC)


def stamp(moment: datetime) -> str:
    """As the store writes its times, so that they compare as texts."""
    return moment.astimezone(UTC).isoformat(timespec="seconds")


@dataclass(frozen=True)
class Set:
    """What is set on a chat."""

    mark: str | None = None
    marked_at: str | None = None
    how: str | None = None
    snoozed_until: str | None = None

    @property
    def snoozed(self) -> bool:
        return self.snoozed_until is not None and self.snoozed_until > stamp(clock())


def read(store: Store) -> dict[str, Set]:
    """What is set, by chat; a chat with nothing set is missing."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT chat_id, mark, marked_at, how, snoozed_until FROM chat_states"
        ).fetchall()
    return {row["chat_id"]: Set(*tuple(row)[1:]) for row in rows}


def _mark(conn: sqlite3.Connection, chat_id: str, mark: str | None, how: str | None) -> None:
    conn.execute(
        "INSERT INTO chat_states (chat_id, mark, marked_at, how) VALUES (?, ?, ?, ?)"
        " ON CONFLICT(chat_id) DO UPDATE SET mark = excluded.mark,"
        " marked_at = excluded.marked_at, how = excluded.how",
        (chat_id, mark, stamp(clock()) if mark else None, how),
    )


def _busy(conn: sqlite3.Connection, agent_ids: Collection[str]) -> bool:
    """Whether one of the agents has a queued or running turn."""
    marks = ", ".join("?" * len(agent_ids))
    query = (
        f"SELECT 1 FROM runs WHERE agent_id IN ({marks})"
        f" AND status IN ('{ACTIVE[0]}', '{ACTIVE[1]}') LIMIT 1"
    )
    return conn.execute(query, tuple(agent_ids)).fetchone() is not None


def mark(store: Store, chat_id: str, value: str | None, idle: Collection[str] = ()) -> bool:
    """Mark the chat DONE or WORKING by hand; None: take its mark off. False, with nothing
    changed: one of the agents `idle` has a turn (atomic against a message arriving)."""
    with store.transaction() as conn:
        if idle and _busy(conn, idle):
            return False
        _mark(conn, chat_id, value, MANUAL if value else None)
    return True


def snooze(store: Store, chat_id: str, until: str | None) -> None:
    """Hide the chat until `until` (wake_time); None: show it again."""
    with store.connection() as conn:
        conn.execute(
            "INSERT INTO chat_states (chat_id, snoozed_until) VALUES (?, ?)"
            " ON CONFLICT(chat_id) DO UPDATE SET snoozed_until = excluded.snoozed_until",
            (chat_id, until),
        )


def week() -> str:
    return stamp(clock() + timedelta(days=SNOOZE_DAYS))


def wake_time(value: Any) -> str:
    """When a snooze ends, from a date (its first moment) or a date and time, both in this
    machine's time zone unless the text names one. Raises ValueError, also for the past."""
    wrong = "a snooze ends at a date such as 2030-01-31, or a date and time"
    if not isinstance(value, str):
        raise ValueError(wrong)
    text = value.strip()
    try:
        moment = datetime.combine(date.fromisoformat(text), time())
    except ValueError:
        try:
            moment = datetime.fromisoformat(text)
        except ValueError:
            raise ValueError(f"{wrong}, not {text[:40]!r}") from None
    try:
        until = stamp(moment)
    except OverflowError, OSError, ValueError:
        raise ValueError(f"{wrong}, not {text[:40]!r}") from None
    if until <= stamp(clock()):
        raise ValueError("a snooze ends in the future")
    return until


def last_message(conn: sqlite3.Connection, agent_ids: Collection[str]) -> str:
    """When the latest message was put in or sent from an inbox of these agents; "": never."""
    marks = ", ".join("?" * len(agent_ids))
    row = conn.execute(
        "SELECT MAX(created_at) AS latest FROM messages"
        f" WHERE recipient_id IN ({marks}) OR sender_id IN ({marks})",
        (*agent_ids, *agent_ids),
    ).fetchone()
    return row["latest"] or ""


def settle(store: Store, chat_id: str, agent_ids: Collection[str], cutoff: str, note: str) -> bool:
    """Mark the chat done by the idle rule, with `note` as a line in it, unless something of it
    (its agents: `agent_ids`) works, or it was active after `cutoff`, or it has a mark; atomic
    against a message arriving meanwhile. Whether it was marked."""
    with store.transaction() as conn:
        marked = conn.execute(
            "SELECT 1 FROM chat_states WHERE chat_id = ? AND mark IS NOT NULL", (chat_id,)
        ).fetchone()
        latest = [store.activity_of(conn, agent_id) or "" for agent_id in agent_ids]
        if _busy(conn, agent_ids) or marked or max(*latest, last_message(conn, agent_ids)) > cutoff:
            return False
        _mark(conn, chat_id, DONE, AUTO)
        record.chat_note(conn, chat_id, note)
    return True
