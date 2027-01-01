"""The record of the checks that say whether a chat's work is done (table `done_rounds`; ADR
0026#done-means-675). core/done_means.py decides what to check and what follows, core/done_check.py
runs the checks; this module only reads and writes the record.

A round is the checks after one turn of the chat's lead. `work` says which files they ran on
(core/done_means.work_of): a result holds for those files only, so for the commit that has them.
Each check of a round is {name, text, state, note, log}: `name` is COMMAND, or `review`, `preview`
or `owner` (automation.CHECKS); `text` the command; `cwd`, a command's, where it ran.
"""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from typing import Any

from .models import MESSAGE
from .store import Store, now

TURN, HOOK, DELIVERY = "turn", "hook", "delivery"  # `by`
# `status`: its checks run; ended, with nothing done about it yet; the failure went back to the
# lead; the owner is asked; they answered; the question was taken back.
RUNNING, ENDED, SENT, ASKED = "running", "ended", "sent", "asked"
ANSWERED, WITHDRAWN = "answered", "withdrawn"
# `outcome`: done; a check failed; one could not be finished; only the owner's OK is left; the
# owner lets the work go on as it is; the chat went on meanwhile.
PASSED, FAILED, ERROR, NEEDS_OK, LET, MOVED = "passed", "failed", "error", "ok", "let", "moved"
COMMAND = "command"  # a check's name: one of the project's `checks`
# A check's `state` beside PASSED, FAILED and ERROR. UNCHECKED: nothing here can check it.
PENDING, UNCHECKED, WAITING = "pending", "unchecked", "waiting"


@dataclass(frozen=True)
class Round:
    id: int
    chat_id: str
    run_id: int
    step_run: int | None
    by: str
    attempt: int
    tries: int
    work: str
    wants: list[str]
    checks: list[dict[str, Any]]
    status: str
    outcome: str | None
    note: str | None
    pid: int | None
    starts: int
    fix_run: int | None
    review_run: int | None
    decision: int | None
    started_at: str
    ended_at: str | None
    tried_at: str | None = None

    @classmethod
    def of(cls, row: sqlite3.Row) -> Round:
        known = cls.__dataclass_fields__  # a newer version may add columns
        data = {key: value for key, value in dict(row).items() if key in known}
        data["wants"], data["checks"] = json.loads(data["wants"]), json.loads(data["checks"])
        return cls(**data)

    @property
    def done(self) -> bool:
        """Whether the chat goes on: all passed, or the owner lets it."""
        return self.outcome in (PASSED, LET)


def key(check: dict[str, Any]) -> tuple[str, str, str]:
    """What makes two checks the same one."""
    return check["name"], check.get("text") or "", check.get("cwd") or ""


def _find(store: Store, where: str, *args: Any) -> list[Round]:
    with store.connection() as conn:
        rows = conn.execute(f"SELECT * FROM done_rounds WHERE {where} ORDER BY id", args).fetchall()
    return [Round.of(row) for row in rows]


def get(store: Store, round_id: int) -> Round | None:
    return next(iter(_find(store, "id = ?", round_id)), None)


def of_turn(store: Store, chat_id: str, run_id: int) -> Round | None:
    """The round that judges the lead's turn, the Stop hook's aside; None: there is none yet."""
    found = _find(store, "chat_id = ? AND run_id = ? AND by = ?", chat_id, run_id, TURN)
    return found[-1] if found else None


def of_chat(store: Store, chat_id: str) -> list[Round]:
    """Every round of the chat, oldest first."""
    return _find(store, "chat_id = ?", chat_id)


def by_decision(store: Store, decision_id: int) -> Round | None:
    return next(iter(_find(store, "decision = ?", decision_id)), None)


def unsettled(store: Store) -> list[Round]:
    """The rounds after a turn whose checks run, or that ended with nothing done about it."""
    return _find(
        store,
        "by = ? AND (status = ? OR (status = ? AND outcome IN (?, ?, ?)))",
        TURN, RUNNING, ENDED, FAILED, ERROR, NEEDS_OK,
    )  # fmt: skip


def checking(store: Store) -> set[str]:
    """The chats whose work is checked now, after a turn."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT DISTINCT chat_id FROM done_rounds WHERE status = ? AND by = ?", (RUNNING, TURN)
        ).fetchall()
    return {row["chat_id"] for row in rows}


def is_checked(conn: sqlite3.Connection, chat_id: str) -> bool:
    """Whether the chat's work is checked now, after a turn."""
    query = "SELECT 1 FROM done_rounds WHERE chat_id = ? AND status = ? AND by = ? LIMIT 1"
    return conn.execute(query, (chat_id, RUNNING, TURN)).fetchone() is not None


def to_try(store: Store) -> list[Round]:
    """The latest round after a turn of each chat, where the work only waits for the owner's OK, or
    passed and they have not said yet that it looks good."""
    return _find(
        store,
        "id IN (SELECT MAX(id) FROM done_rounds WHERE by = ? GROUP BY chat_id)"
        " AND ((status = ? AND outcome = ?) OR (status = ? AND outcome = ? AND tried_at IS NULL))",
        TURN, ASKED, NEEDS_OK, ENDED, PASSED,
    )  # fmt: skip


def begin(
    store: Store,
    chat_id: str,
    run_id: int,
    by: str,
    wants: list[str],
    work: str,
    *,
    attempt: int = 1,
    tries: int = 1,
    step_run: int | None = None,
    pid: int | None = None,
) -> Round | None:
    """Record a round whose checks the process `pid` starts now. None, with nothing written, for
    a turn that has one: another process was quicker."""
    with store.transaction() as conn:
        taken = conn.execute(
            "SELECT 1 FROM done_rounds WHERE chat_id = ? AND run_id = ? AND by = ?",
            (chat_id, run_id, TURN),
        ).fetchone()
        if by == TURN and taken:
            return None
        round_id = conn.execute(
            "INSERT INTO done_rounds (chat_id, run_id, step_run, by, attempt, tries, work, wants,"
            " checks, status, pid, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)",
            (
                chat_id, run_id, step_run, by, attempt, tries, work, json.dumps(wants), RUNNING,
                pid, now(),
            ),
        ).lastrowid  # fmt: skip
    assert round_id is not None
    return get(store, round_id)


def update(store: Store, round_id: int, **values: Any) -> None:
    """Set columns of the round; `checks` as a list."""
    with store.connection() as conn:
        _set(conn, round_id, values)


def _set(conn: sqlite3.Connection, round_id: int, values: dict[str, Any], *status: str) -> bool:
    if "checks" in values:
        values = {**values, "checks": json.dumps(values["checks"], ensure_ascii=False)}
    columns = ", ".join(f"{name} = ?" for name in values)
    only = f" AND status IN ({', '.join('?' * len(status))})" if status else ""
    query = f"UPDATE done_rounds SET {columns} WHERE id = ?{only}"
    return conn.execute(query, (*values.values(), round_id, *status)).rowcount == 1


def end(
    store: Store, round_id: int, outcome: str, note: str | None, checks: list[dict[str, Any]]
) -> bool:
    """End the running round; False when it does not run any more."""
    values = {
        "status": ENDED, "outcome": outcome, "note": note, "checks": checks, "pid": None,
        "ended_at": now(),
    }  # fmt: skip
    with store.connection() as conn:
        return _set(conn, round_id, values, RUNNING)


def move(conn: sqlite3.Connection, found: Round, status: str, **values: Any) -> bool:
    """On `conn`: the round, if it is still as `found` has it, goes on to `status`."""
    return _set(conn, found.id, {"status": status, **values}, found.status)


def tried(store: Store, found: Round) -> bool:
    """The owner tried the work of the round that passed and it looks good; False when the round
    was started again meanwhile, for other work."""
    with store.connection() as conn:
        cursor = conn.execute(
            "UPDATE done_rounds SET tried_at = ? WHERE id = ? AND status = ? AND work = ?",
            (now(), found.id, ENDED, found.work),
        )
    return cursor.rowcount == 1


def take_over(store: Store, found: Round, pid: int) -> bool:
    """Claim the checks of a process that is gone for the process `pid`."""
    with store.connection() as conn:
        cursor = conn.execute(
            "UPDATE done_rounds SET pid = ?, starts = starts + 1 WHERE id = ? AND status = ? AND pid IS ?",
            (pid, found.id, RUNNING, found.pid),
        )
    return cursor.rowcount == 1


def passed(store: Store, chat_id: str, work: str) -> set[tuple[str, str, str]]:
    """The checks (`key`) that passed in the chat on just these files. Overnight mode's OK is
    not the owner's."""
    return {
        key(check)
        for found in _find(store, "chat_id = ? AND work = ?", chat_id, work)
        for check in found.checks
        if check["state"] == PASSED and not check.get("by")
    }


def is_own(conn: sqlite3.Connection, run_id: int) -> bool:
    """Whether cuadrilla queued the run itself: a failure given back, or the review."""
    query = "SELECT 1 FROM done_rounds WHERE fix_run = ? OR review_run = ? LIMIT 1"
    return conn.execute(query, (run_id, run_id)).fetchone() is not None


def reviewers(store: Store) -> set[str]:
    """The agents that reviewed a chat's work for cuadrilla (core/done_review.py)."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT DISTINCT r.agent_id FROM done_rounds d JOIN runs r ON r.id = d.review_run"
        ).fetchall()
    return {row["agent_id"] for row in rows}


def owner_wrote(store: Store, chat_id: str, since: int) -> bool:
    """Whether the lead got a message of the owner's, not one of cuadrilla's own, in a turn after
    the run `since`."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT m.run_id FROM run_meta m LEFT JOIN step_turns t ON t.run_id = m.run_id"
            " WHERE m.agent_id = ? AND m.run_id > ? AND m.kind = ? AND m.sender IS NULL"
            " AND t.run_id IS NULL",
            (chat_id, since, MESSAGE),
        ).fetchall()
        return any(not is_own(conn, row["run_id"]) for row in rows)
