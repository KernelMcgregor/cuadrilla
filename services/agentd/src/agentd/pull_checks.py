"""The pull request of each chat and how its checks stand, as the service last saw them (#870;
tables `chat_pulls`, `pull_commits`). What looks is core/pull_watch.py.

A commit's checks together are one of STATES. NOT_STARTED and NONE differ: a host lists a commit's
checks only some time after the push, so a commit without any is NOT_STARTED until the watch has
known it for NONE_AFTER, and only then has NONE.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from datetime import timedelta
from typing import Any

from . import chat_state, hosts
from .hosts import Check, PullRequest
from .redact import redact
from .store import Store

NOT_STARTED, NONE = "not_started", "none"
STATES = (NOT_STARTED, NONE, hosts.RUNNING, hosts.PASSED, hosts.FAILED)
NONE_AFTER = timedelta(minutes=3)
# What wasn't read for this long is no longer said to be so: a worktree that is gone, or a service
# that was off. Longer than the watch's slowest pace.
STALE_AFTER = timedelta(minutes=11)
STALE = "its checks have not been read for a while"


@dataclass(frozen=True)
class Pull:
    """A chat's pull request in a repository (`repo`: "" for a project's only one). `state`: as
    hosts.PullRequest's."""

    chat_id: str
    repo: str
    branch: str
    url: str
    number: int
    state: str
    draft: bool
    head: str | None
    error: str | None = None  # why it could not be read last; the rest is from before


@dataclass(frozen=True)
class Commit:
    """The checks of a head commit, known since `since`; `state`: one of STATES."""

    head: str
    since: str
    state: str
    checks: list[Check]


@dataclass(frozen=True)
class Change:
    """What a look found changed of a chat's pull request: its checks' state at `head`, from
    `before` (None: the first look at that commit), or which checks they are."""

    chat_id: str
    repo: str
    number: int
    head: str
    before: str | None
    state: str


def state_of(checks: list[Check], since: str) -> str:
    """What the checks of a commit known since `since` come to: one failed is enough, and one
    that hasn't ended keeps it from having passed."""
    if not checks:
        waited = chat_state.stamp(chat_state.clock() - NONE_AFTER)
        return NONE if since <= waited else NOT_STARTED
    states = {check.state for check in checks}
    if hosts.FAILED in states:
        return hosts.FAILED
    if hosts.RUNNING in states:
        return hosts.RUNNING
    if hosts.QUEUED in states:
        return hosts.RUNNING if hosts.PASSED in states else NOT_STARTED
    return hosts.PASSED


_PULL = "chat_id, repo, branch, url, number, state, draft, head, error"


def _pull(row: Any) -> Pull:
    kept = {name: row[name] for name in _PULL.split(", ")}
    return Pull(**{**kept, "draft": bool(kept["draft"])})


def pull(store: Store, chat_id: str, repo: str) -> Pull | None:
    with store.connection() as conn:
        row = conn.execute(
            f"SELECT {_PULL} FROM chat_pulls WHERE chat_id = ? AND repo = ?", (chat_id, repo)
        ).fetchone()
    return _pull(row) if row else None


def commit(store: Store, chat_id: str, repo: str, head: str | None) -> Commit | None:
    """The checks as last seen at the commit; None: it never was the head while looked at."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT head, since, state, checks FROM pull_commits"
            " WHERE chat_id = ? AND repo = ? AND head = ?",
            (chat_id, repo, head),
        ).fetchone()
    return _commit(row) if row else None


def _commit(row: Any) -> Commit:
    checks = [Check(**each) for each in json.loads(row["checks"])]
    return Commit(row["head"], row["since"], row["state"], checks)


def found(store: Store, chat_id: str, repo: str, branch: str, there: PullRequest) -> None:
    """Record the branch's pull request, in place of the one there was."""
    values = (chat_id, repo, branch, there.url, there.number, there.state, there.draft, there.head)
    with store.connection() as conn:
        conn.execute(
            f"INSERT OR REPLACE INTO chat_pulls ({_PULL}, read_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)",
            (*values, chat_state.stamp(chat_state.clock())),
        )


def failed(store: Store, chat_id: str, repo: str, error: str) -> None:
    """Record why the pull request could not be read: what is known of it stays."""
    with store.connection() as conn:
        conn.execute(
            "UPDATE chat_pulls SET error = ? WHERE chat_id = ? AND repo = ?",
            (redact(error), chat_id, repo),
        )


def forget(store: Store, chat_id: str, repo: str) -> None:
    """The chat has another pull request there, or none: look for it anew."""
    with store.connection() as conn:
        conn.execute("DELETE FROM chat_pulls WHERE chat_id = ? AND repo = ?", (chat_id, repo))


def opened(store: Store, branch: str) -> None:
    """cuadrilla opened a pull request from the branch: one that ended before no longer counts."""
    with store.connection() as conn:
        conn.execute("DELETE FROM chat_pulls WHERE branch = ?", (branch,))


def saw(store: Store, kept: Pull, now: hosts.PullChecks) -> Change | None:
    """Record the pull request and the checks of its head as they are `now`; what changed."""
    moment = chat_state.stamp(chat_state.clock())
    with store.transaction() as conn:
        where = (kept.chat_id, kept.repo)
        changed = conn.execute(
            "UPDATE chat_pulls SET state = ?, draft = ?, head = ?, error = NULL, read_at = ?"
            " WHERE chat_id = ? AND repo = ? AND url = ?",
            (now.state, now.draft, now.head, moment, *where, kept.url),
        )
        if not changed.rowcount:
            return None  # the chat was deleted, or has another one since
        row = conn.execute(
            "SELECT head, since, state, checks FROM pull_commits"
            " WHERE chat_id = ? AND repo = ? AND head = ?",
            (*where, now.head),
        ).fetchone()
        last = _commit(row) if row else None
        since = last.since if last else moment
        checks = sorted(now.checks, key=lambda check: (check.name, check.id))
        state = state_of(checks, since)
        if last and kept.head == now.head and (last.state, last.checks) == (state, checks):
            return None
        conn.execute(
            "INSERT OR REPLACE INTO pull_commits (chat_id, repo, head, since, state, checks)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (*where, now.head, since, state, json.dumps([asdict(check) for check in checks])),
        )
    before = last.state if last else None
    return Change(kept.chat_id, kept.repo, kept.number, now.head, before, state)


def current(store: Store) -> list[dict[str, Any]]:
    """The open pull requests of the chats that aren't done or archived, each with the checks of
    its head commit: {chat, repo, number, url, draft, head, state, checks: [{id, name, state,
    link, required}], error}. `repo`: null for a project's only one; `state`: one of STATES; `error`: why what is here may be old, or null."""
    fresh = chat_state.stamp(chat_state.clock() - STALE_AFTER)
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT p.chat_id, p.repo, p.number, p.url, p.draft, p.head, p.error, p.read_at, c.state,"
            " c.checks FROM chat_pulls p"
            " JOIN pull_commits c ON c.chat_id = p.chat_id AND c.repo = p.repo AND c.head = p.head"
            " LEFT JOIN chat_states s ON s.chat_id = p.chat_id"
            " LEFT JOIN archived_agents a ON a.agent_id = p.chat_id AND a.restored_at IS NULL"
            " WHERE p.state = 'OPEN' AND a.agent_id IS NULL AND COALESCE(s.mark, '') != ?"
            " ORDER BY p.chat_id, p.repo",
            (chat_state.DONE,),
        ).fetchall()
    return [
        {
            "chat": row["chat_id"],
            "repo": row["repo"] or None,
            "number": row["number"],
            "url": row["url"],
            "draft": bool(row["draft"]),
            "head": row["head"],
            "state": row["state"],
            "checks": json.loads(row["checks"]),
            "error": row["error"] or (STALE if row["read_at"] < fresh else None),
        }
        for row in rows
    ]
