"""Overnight mode: until a time the owner chose, agents act without asking (docs/overnight.md,
ADR 0018).

While it is on, a workflow's gates pass as approved (core/steps.py), plan reviews are approved
and questions get the agent's own best guess (core/overnight.py), and the prompts tell leads
and their teams to assume rather than wait (task_workflow.in_effect). Every answer it gives is
recorded as its own (`decisions.answered_by`), never as the owner's. What it leaves alone: each
agent's worktree, the project's merge permission and protected branches, the caps of a step
and the budgets, and the redaction of secrets.

It is a row of the `overnight` table: on from `started_at` until `until`, read as on only while
`until` is still to come, so it is off at that time whether or not anything ran. The tick that
finds it past `until` ends it once (`close`) and writes the morning summary.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from .redact import redact
from .store import Store

BY = "overnight"  # decisions.answered_by
GATE_NOTE = "approved by overnight mode"  # a gate's decision and step row (core/steps.py)
MAX_HOURS = 24  # it never stays on longer: a time of day is the next one
SUMMARY_ITEMS = 50  # of each list in the summary
TIME_OF_DAY = re.compile(r"^(\d{1,2}):(\d{2})$")


def clock() -> datetime:
    """The time now (a function of its own for the tests)."""
    return datetime.now(UTC)


def stamp(moment: datetime) -> str:
    """As the store writes its times, so that they compare as texts."""
    return moment.astimezone(UTC).isoformat(timespec="seconds")


@dataclass(frozen=True)
class Window:
    """One time overnight mode was on."""

    id: int
    started_at: str
    until: str
    ended_at: str | None = None
    summary: dict[str, Any] | None = None
    seen_at: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "started_at": self.started_at,
            "until": self.until,
            "ended_at": self.ended_at,
            "summary": self.summary,
            "seen_at": self.seen_at,
        }


def _window(row: Any) -> Window:
    data = dict(row)
    data["summary"] = json.loads(data["summary"]) if data.get("summary") else None
    return Window(**data)


def until_of(value: str, now: datetime | None = None) -> datetime:
    """When overnight mode set to `value` turns itself off: a time of day (`07:00`, local
    time; the next one to come) or a date and time with its offset. Raises ValueError for a
    time gone by or more than MAX_HOURS away."""
    now = now or clock()
    text = value.strip()
    if match := TIME_OF_DAY.match(text):
        hour, minute = int(match[1]), int(match[2])
        if hour > 23 or minute > 59:
            raise ValueError(f"'{value}' is no time of day (use HH:MM, such as 07:00)")
        local = now.astimezone()
        until = local.replace(hour=hour, minute=minute, second=0, microsecond=0)
        if until <= local:
            until += timedelta(days=1)
        return until.astimezone(UTC)
    try:
        until = datetime.fromisoformat(text)
    except ValueError:
        raise ValueError(
            f"'{value}' is no time (use HH:MM, such as 07:00, or a date and time)"
        ) from None
    if until.tzinfo is None:
        until = until.astimezone()  # local time
    if until <= now:
        raise ValueError(f"{value} has gone by: overnight mode needs a time to come")
    if until - now > timedelta(hours=MAX_HOURS):
        raise ValueError(f"overnight mode stays on {MAX_HOURS} hours at most")
    return until.astimezone(UTC)


def open_window(store: Store) -> Window | None:
    """The row not ended yet, past its `until` or not (at most one)."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT * FROM overnight WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1"
        ).fetchone()
    return _window(row) if row else None


def current(store: Store) -> Window | None:
    """The window overnight mode is on in now; None when it is off."""
    window = open_window(store)
    if window is None or window.until <= stamp(clock()):
        return None
    return window


def active(store: Store) -> bool:
    """Whether overnight mode is on now."""
    return current(store) is not None


def start(store: Store, until: datetime) -> Window:
    """Turn overnight mode on until `until` (checked by until_of); when it is on already, it
    stays on until the new time. A window past its time that no tick ended yet is ended first,
    with its summary."""
    old = open_window(store)
    if old is not None and old.until <= stamp(clock()):
        close(store, old, old.until)
    with store.transaction() as conn:
        row = conn.execute(
            "SELECT id FROM overnight WHERE ended_at IS NULL AND until > ?", (stamp(clock()),)
        ).fetchone()
        if row:
            conn.execute("UPDATE overnight SET until = ? WHERE id = ?", (stamp(until), row["id"]))
            window_id = row["id"]
        else:
            window_id = conn.execute(
                "INSERT INTO overnight (started_at, until) VALUES (?, ?)",
                (stamp(clock()), stamp(until)),
            ).lastrowid
    found = get(store, window_id)
    assert found is not None
    return found


def get(store: Store, window_id: int) -> Window | None:
    with store.connection() as conn:
        row = conn.execute("SELECT * FROM overnight WHERE id = ?", (window_id,)).fetchone()
    return _window(row) if row else None


def close(store: Store, window: Window, ended_at: str) -> Window | None:
    """End the window at `ended_at` with its morning summary; None if another process ended it
    first (each window is summed up once)."""
    summary = summarize(store, window, ended_at)
    with store.connection() as conn:
        done = conn.execute(
            "UPDATE overnight SET ended_at = ?, summary = ? WHERE id = ? AND ended_at IS NULL",
            (ended_at, json.dumps(summary), window.id),
        ).rowcount
    return get(store, window.id) if done else None


def unseen(store: Store) -> Window | None:
    """The latest ended window whose summary the owner has not put away."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT * FROM overnight WHERE ended_at IS NOT NULL AND seen_at IS NULL"
            " ORDER BY id DESC LIMIT 1"
        ).fetchone()
    return _window(row) if row else None


def seen(store: Store, window_id: int) -> bool:
    """Put the window's summary away; False if there is no such ended window."""
    with store.connection() as conn:
        return (
            conn.execute(
                "UPDATE overnight SET seen_at = ? WHERE id = ? AND ended_at IS NOT NULL",
                (stamp(clock()), window_id),
            ).rowcount
            == 1
        )


NO_GUESS = "Go on with your own best guess."
ANSWER_NOTE = (
    "Overnight mode gave this answer for the owner: your own recommendation, or the first"
    " option. The owner reads it in the morning."
)


def guess(question: dict[str, Any]) -> str:
    """Overnight mode's answer to one question of a decision: the agent's own recommendation,
    else its first option."""
    if recommendation := (question.get("recommendation") or "").strip():
        return recommendation
    options = question.get("options") or []
    return options[0] if options else NO_GUESS


def summarize(store: Store, window: Window, ended_at: str) -> dict[str, Any]:
    """The morning summary: the chats whose turns ended in the window and that have none to
    come (`finished`), what overnight mode decided for them (`decided`), and what still waits
    for the owner (`waiting`). Texts are redacted."""
    since, until = window.started_at, ended_at
    with store.connection() as conn:
        finished = conn.execute(
            "SELECT a.id, a.project, COALESCE(a.title, a.name) AS title FROM agents a"
            " WHERE a.parent_id IS NULL AND a.project IS NOT NULL"
            " AND EXISTS (SELECT 1 FROM runs r JOIN agents t ON t.id = r.agent_id"
            "   WHERE (t.id = a.id OR t.parent_id = a.id) AND r.ended_at >= ? AND r.ended_at <= ?)"
            " AND NOT EXISTS (SELECT 1 FROM runs r JOIN agents t ON t.id = r.agent_id"
            "   WHERE (t.id = a.id OR t.parent_id = a.id) AND r.status IN ('waiting', 'running'))"
            " ORDER BY a.id LIMIT ?",
            (since, until, SUMMARY_ITEMS),
        ).fetchall()
        decided = conn.execute(
            "SELECT id, agent_id, project, kind, question, answer, note FROM decisions"
            " WHERE answered_by = ? AND closed_at >= ? AND closed_at <= ? ORDER BY id LIMIT ?",
            (BY, since, until, SUMMARY_ITEMS),
        ).fetchall()
        waiting = conn.execute(
            "SELECT id, agent_id, project, kind, question FROM decisions WHERE state = 'open'"
            " ORDER BY id LIMIT ?",
            (SUMMARY_ITEMS,),
        ).fetchall()
    return redact(
        {
            "finished": [
                {"chat": row["id"], "project": row["project"], "title": row["title"]}
                for row in finished
            ],
            "decided": [
                {
                    "decision": row["id"],
                    "agent": row["agent_id"],
                    "project": row["project"],
                    "kind": row["kind"] or "question",
                    "question": row["question"],
                    "answer": row["answer"] or row["note"],
                }
                for row in decided
            ],
            "waiting": [
                {
                    "decision": row["id"],
                    "agent": row["agent_id"],
                    "project": row["project"],
                    "kind": row["kind"] or "question",
                    "question": row["question"],
                }
                for row in waiting
            ],
        }
    )
