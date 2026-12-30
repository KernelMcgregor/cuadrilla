"""Where a chat's work lands, and what of it landed without a pull request (#735; tables
`chat_bases`, `chat_landings`). What lands it is core/land.py. And the agent that resolves the
conflicts of the two (`chat_resolutions`, core/conflicts.py).

A chat's work goes into the branch its own started from, unless the owner chose another: any
branch of the repository, also another chat's, to stack work on it.
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass, fields

from . import git
from .store import Store, now

MERGE, PUSH = "merge", "push"
WAYS = (MERGE, PUSH)


@dataclass(frozen=True)
class Landing:
    """What landed last in a repository (`repo`: "" for a project's only one): the commit `head` of
    the chat's `branch`, into `base`, which went from the commit `since` to `made`."""

    repo: str
    branch: str
    head: str
    base: str
    since: str
    made: str
    way: str
    landed_at: str


@dataclass(frozen=True)
class Resolution:
    """The agent asked to resolve a merge's conflicts, in its run `run_id`; `files` as JSON."""

    agent_id: str
    run_id: int
    files: str
    told: bool


_COLUMNS = ", ".join(each.name for each in fields(Landing))


def base_of(store: Store, chat_id: str) -> str | None:
    """The branch the owner chose for the chat's work; None: the one it started from."""
    with store.connection() as conn:
        row = conn.execute("SELECT branch FROM chat_bases WHERE chat_id = ?", (chat_id,)).fetchone()
    return row["branch"] if row else None


def set_base(store: Store, chat_id: str, branch: str | None) -> None:
    with store.connection() as conn:
        if branch is None:
            conn.execute("DELETE FROM chat_bases WHERE chat_id = ?", (chat_id,))
            return
        conn.execute(
            "INSERT INTO chat_bases (chat_id, branch) VALUES (?, ?)"
            " ON CONFLICT(chat_id) DO UPDATE SET branch = excluded.branch",
            (chat_id, branch),
        )


def rename_base(conn: sqlite3.Connection, project: str, old: str, new: str) -> None:
    """A chat's branch was renamed: what is stacked on it stays so."""
    conn.execute(
        "UPDATE chat_bases SET branch = ? WHERE branch = ?"
        " AND chat_id IN (SELECT id FROM agents WHERE project = ?)",
        (new, old, project),
    )


def ref_in(repo: str, remote: str | None, branch: str) -> str | None:
    """The branch as the repository can compare with it: its own when that has all of the
    remote's as last fetched, else the remote's; None: it has neither. Raises GitError."""
    there = f"refs/remotes/{remote}/{branch}" if remote else ""
    far = git.resolve_commit(repo, there, git.own_env()) if there else None
    if not git.branch_exists(repo, branch, git.CHECK_TIMEOUT):
        return f"{remote}/{branch}" if far else None
    if far is None or git.is_ancestor(repo, far, f"refs/heads/{branch}"):
        return branch
    return f"{remote}/{branch}"


def landed(store: Store, chat_id: str) -> dict[str, Landing]:
    """What landed last of the chat, by repository. It says nothing of commits made since."""
    with store.connection() as conn:
        rows = conn.execute(
            f"SELECT {_COLUMNS} FROM chat_landings WHERE chat_id = ?", (chat_id,)
        ).fetchall()
    return {row["repo"]: Landing(**dict(row)) for row in rows}


def keep(
    store: Store,
    chat_id: str,
    repo: str,
    *,
    branch: str,
    head: str,
    base: str,
    since: str,
    made: str,
    way: str,
) -> None:
    """Record what landed now."""
    values = (repo, branch, head, base, since, made, way, now())
    with store.connection() as conn:
        conn.execute(
            f"INSERT OR REPLACE INTO chat_landings (chat_id, {_COLUMNS})"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (chat_id, *values),
        )


def resolution(store: Store, chat_id: str) -> Resolution | None:
    with store.connection() as conn:
        row = conn.execute(
            "SELECT agent_id, run_id, files, told FROM chat_resolutions WHERE chat_id = ?",
            (chat_id,),
        ).fetchone()
    return (
        Resolution(row["agent_id"], row["run_id"], row["files"], bool(row["told"])) if row else None
    )


def keep_resolution(store: Store, chat_id: str, agent_id: str, run_id: int, files: str) -> None:
    with store.connection() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO chat_resolutions (chat_id, agent_id, run_id, files)"
            " VALUES (?, ?, ?, ?)",
            (chat_id, agent_id, run_id, files),
        )


def told_resolution(store: Store, chat_id: str) -> None:
    with store.connection() as conn:
        conn.execute("UPDATE chat_resolutions SET told = 1 WHERE chat_id = ?", (chat_id,))


def forget_resolution(store: Store, chat_id: str) -> None:
    with store.connection() as conn:
        conn.execute("DELETE FROM chat_resolutions WHERE chat_id = ?", (chat_id,))
