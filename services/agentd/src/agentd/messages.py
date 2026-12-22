"""Messages between agents: an inbox that waits for the recipient's next turn instead of
starting one (table `messages`).

A message is added for one recipient and stays undelivered until a run takes it
(Store.claim_inbox then `mark_handed`, or `mark_delivered`, with that run's id), or its
sender withdraws it first, or its sender or recipient is removed (`withdraw_all`). Delivered
and withdrawn messages stay in the table, `team_listing` shows a lead the whole team's
traffic, until their project is removed (`delete_project`).
This module only stores them; who may message whom and the limits on a message are the
callers' rules.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterable
from dataclasses import asdict, dataclass
from typing import Any

from . import record
from .models import ACTIVE
from .store import Store, now

QUEUED, BLOCKING = "queued", "blocking"
USER = "user"  # the sender of a message the owner queues for an agent (the Session panel)
MODES = (QUEUED, BLOCKING)
# The bus's defaults and safe bounds; a task's workflow sets its own within them
# (task_workflow.Messaging). The cap is a body's characters, the budget the blocking messages
# an agent that is not a lead may send (core/bus.py).
MAX_BODY, MIN_BODY = 2000, 200
BLOCKING_BUDGET, MAX_BLOCKING_BUDGET = 5, 100


@dataclass
class Message:
    id: int
    sender_id: str
    recipient_id: str
    body: str
    project: str | None = None
    team_lead_id: str | None = None
    attachment_path: str | None = None
    mode: str = QUEUED
    contract: bool = False
    created_at: str = ""
    delivered_run_id: int | None = None
    delivered_at: str | None = None
    withdrawn_at: str | None = None

    @classmethod
    def from_row(cls, row: sqlite3.Row) -> Message:
        data = dict(row)
        data["contract"] = bool(data.pop("contract_flag", 0))
        names = cls.__dataclass_fields__
        return cls(**{key: value for key, value in data.items() if key in names})

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _required(value: Any, what: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{what} must not be empty")
    return value.strip()


def add(
    store: Store,
    *,
    sender_id: str,
    recipient_id: str,
    body: Any,
    project: str | None = None,
    team_lead_id: str | None = None,
    attachment_path: str | None = None,
    mode: str = QUEUED,
    contract: bool = False,
) -> Message:
    """Put a message in the recipient's inbox. Raises ValueError."""
    sender_id = _required(sender_id, "sender")
    recipient_id = _required(recipient_id, "recipient")
    body = _required(body, "body")
    if mode not in MODES:
        raise ValueError(f"mode must be one of {', '.join(MODES)}, not {mode!r}")
    with store.connection() as conn:
        cursor = conn.execute(
            "INSERT INTO messages (project, team_lead_id, sender_id, recipient_id, body,"
            " attachment_path, mode, contract_flag, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                project, team_lead_id, sender_id, recipient_id, body,
                attachment_path, mode, int(contract), now(),
            ),
        )  # fmt: skip
        message_id = cursor.lastrowid
        record.team_message(conn, message_id, sender_id, recipient_id, body)
        if sender_id == USER:
            store.wake_chat(conn, recipient_id, None)
    message = get(store, message_id)
    assert message is not None
    return message


def get(store: Store, message_id: int | None) -> Message | None:
    with store.connection() as conn:
        row = conn.execute("SELECT * FROM messages WHERE id = ?", (message_id,)).fetchone()
    return Message.from_row(row) if row else None


def undelivered(store: Store, recipient_id: str) -> list[Message]:
    """The recipient's waiting messages, oldest first: neither delivered nor withdrawn."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM messages WHERE recipient_id = ? AND delivered_at IS NULL"
            " AND withdrawn_at IS NULL ORDER BY id",
            (recipient_id,),
        ).fetchall()
    return [Message.from_row(row) for row in rows]


def delivered_by(store: Store, run_id: int) -> list[Message]:
    """The messages run `run_id` took (Store.claim_inbox, read_inbox), oldest first;
    withdrawn ones left out."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM messages WHERE delivered_run_id = ? AND withdrawn_at IS NULL"
            " ORDER BY id",
            (run_id,),
        ).fetchall()
    return [Message.from_row(row) for row in rows]


def mark_handed(store: Store, run_id: int) -> None:
    """Record that the messages run `run_id` took have gone to the CLI with its prompt:
    from now on they are delivered, whatever happens to the turn."""
    with store.connection() as conn:
        conn.execute(
            "UPDATE messages SET delivered_at = ?"
            " WHERE delivered_run_id = ? AND delivered_at IS NULL AND withdrawn_at IS NULL",
            (now(), run_id),
        )


def with_messages(inbox: list[Message], prompt: str) -> str:
    """The prompt with the messages ahead of it, one `[from <sender>]: <body>` each."""
    lines = [
        f"[from {m.sender_id}]: {m.body}"
        + (f" (attachment: {m.attachment_path})" if m.attachment_path else "")
        for m in inbox
    ]
    return "\n\n".join([*lines, prompt])


def mark_delivered(store: Store, message_ids: Iterable[int], run_id: int) -> int:
    """Record that run `run_id` delivered these messages; those delivered or withdrawn
    already stay as they are. Returns how many were marked."""
    ids = list(message_ids)
    if not ids:
        return 0
    marks = ", ".join("?" * len(ids))
    with store.connection() as conn:
        return conn.execute(
            "UPDATE messages SET delivered_run_id = ?, delivered_at = ?"
            f" WHERE id IN ({marks}) AND delivered_at IS NULL AND withdrawn_at IS NULL",
            (run_id, now(), *ids),
        ).rowcount


# Waiting: neither delivered nor withdrawn, and not taken by a turn that is starting.
_WAITING = (
    "delivered_at IS NULL AND withdrawn_at IS NULL"
    " AND (delivered_run_id IS NULL OR delivered_run_id NOT IN"
    f" (SELECT id FROM runs WHERE status IN ('{ACTIVE[0]}', '{ACTIVE[1]}')))"
)


def withdraw(store: Store, message_id: int, sender_id: str | None = None) -> bool:
    """Take back a waiting message (of `sender_id` only, when given); False if it was
    delivered or withdrawn already, a starting turn has taken it, or it is not there."""
    query = f"UPDATE messages SET withdrawn_at = ? WHERE id = ? AND {_WAITING}"
    args: tuple[Any, ...] = (now(), message_id)
    if sender_id is not None:
        query, args = query + " AND sender_id = ?", (*args, sender_id)
    with store.connection() as conn:
        taken_back = conn.execute(query, args).rowcount == 1
        if taken_back:  # never sent: the chat's record has it no longer either
            conn.execute("DELETE FROM chat_record WHERE message_id = ?", (message_id,))
        return taken_back


def withdraw_all(store: Store, agent_id: str) -> int:
    """Take back every waiting message to or from the agent (it is being removed), as
    `withdraw` takes back one; how many."""
    with store.connection() as conn:
        count = conn.execute(
            "UPDATE messages SET withdrawn_at = ?"
            f" WHERE (sender_id = ? OR recipient_id = ?) AND {_WAITING}",
            (now(), agent_id, agent_id),
        ).rowcount
        conn.execute(
            "DELETE FROM chat_record WHERE message_id IN (SELECT id FROM messages"
            " WHERE withdrawn_at IS NOT NULL AND (sender_id = ? OR recipient_id = ?))",
            (agent_id, agent_id),
        )
        return count


def delete_project(store: Store, project: str) -> list[int]:
    """Delete every message of the project, delivered and withdrawn ones too (the project is
    being removed); their ids. Matched by project only, as decisions.delete_project."""
    with store.transaction() as conn:
        rows = conn.execute("SELECT id FROM messages WHERE project = ?", (project,)).fetchall()
        conn.execute("DELETE FROM messages WHERE project = ?", (project,))
    return sorted(row["id"] for row in rows)


def sent_count(store: Store, sender_id: str, mode: str) -> int:
    """How many messages of this mode the sender has sent, withdrawn ones not counted."""
    with store.connection() as conn:
        return count_sent(conn, sender_id, mode)


def count_sent(conn: sqlite3.Connection, sender_id: str, mode: str) -> int:
    """sent_count on an open connection."""
    row = conn.execute(
        "SELECT COUNT(*) FROM messages WHERE sender_id = ? AND mode = ? AND withdrawn_at IS NULL",
        (sender_id, mode),
    ).fetchone()
    return int(row[0])


def involving(conn: sqlite3.Connection, agent_id: str, since: str) -> list[Message]:
    """The messages the agent sent or received from `since` (a created_at) on, oldest
    first; withdrawn ones were never sent and are left out."""
    rows = conn.execute(
        "SELECT * FROM messages WHERE (sender_id = ? OR recipient_id = ?) AND created_at >= ?"
        " AND withdrawn_at IS NULL ORDER BY id",
        (agent_id, agent_id, since),
    ).fetchall()
    return [Message.from_row(row) for row in rows]


def of_agent(store: Store, agent_id: str, limit: int) -> list[Message]:
    """The latest `limit` messages the agent sent or received, oldest first, delivered and
    withdrawn ones too."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM (SELECT * FROM messages WHERE sender_id = ? OR recipient_id = ?"
            " ORDER BY id DESC LIMIT ?) ORDER BY id",
            (agent_id, agent_id, limit),
        ).fetchall()
    return [Message.from_row(row) for row in rows]


def team_listing(store: Store, team_lead_id: str) -> list[Message]:
    """Every message of the lead's team, oldest first, delivered and withdrawn ones too."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM messages WHERE team_lead_id = ? ORDER BY id", (team_lead_id,)
        ).fetchall()
    return [Message.from_row(row) for row in rows]
