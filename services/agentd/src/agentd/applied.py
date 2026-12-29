"""Which files of the owner's folder came from a chat: those an apply wrote there
(core/folders.py, table `applied_files`), each until it changes again. A file is of the chat that
applied it last."""

from __future__ import annotations

import sqlite3
from pathlib import Path

from . import copies
from .store import Store, now

LISTED = 1000  # files at most, the last applied first: each one is read to be compared


def _text(content: tuple[str, str] | None) -> str | None:
    return " ".join(content) if content else None


def _still(folder: Path, path: str, content: str | None) -> bool:
    """Whether the folder's file holds that; one that cannot be read does not."""
    try:
        return _text(copies.held(folder / path)) == content
    except OSError:
        return False


def note(conn: sqlite3.Connection, project: str, chat_id: str, written: copies.Written) -> None:
    """The chat's apply wrote these files to the project's folder."""
    at = now()
    conn.executemany(
        "INSERT OR REPLACE INTO applied_files (project, path, chat_id, content, applied_at)"
        " VALUES (?, ?, ?, ?, ?)",
        [(project, path, chat_id, _text(content), at) for path, content in written.items()],
    )


def listing(store: Store, project: str, folder: Path) -> list[dict[str, str]]:
    """[{path, chat_id}] by path: the files that are still as their chat left them."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT path, chat_id, content FROM applied_files WHERE project = ?"
            " ORDER BY applied_at DESC, path LIMIT ?",
            (project, LISTED),
        ).fetchall()
    return [
        {"path": row["path"], "chat_id": row["chat_id"]}
        for row in sorted(rows, key=lambda row: row["path"])
        if _still(folder, row["path"], row["content"])
    ]
