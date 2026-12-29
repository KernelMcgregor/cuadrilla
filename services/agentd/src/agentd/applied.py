"""Which files of the owner's folder came from a chat: those an apply wrote there
(core/folders.py, table `applied_files`), each until it changes again. A file is of the chat that
applied it last."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterable
from pathlib import Path

from . import copies
from .store import Store, now

LISTED = 1000  # files at most, the last applied first: each one is read to be compared


def _content(folder: Path, path: str) -> str | None:
    """The file's mode and content's id; None: it is not there. One that cannot be read is like
    no file that was applied."""
    try:
        held = copies.held(folder / path)
    except OSError:
        return "unreadable"
    return " ".join(held) if held else None


def note(
    conn: sqlite3.Connection, project: str, folder: Path, chat_id: str, paths: Iterable[str]
) -> None:
    """The chat just applied these files, deleted ones too, to the project's folder."""
    at = now()
    conn.executemany(
        "INSERT OR REPLACE INTO applied_files (project, path, chat_id, content, applied_at)"
        " VALUES (?, ?, ?, ?, ?)",
        [(project, path, chat_id, _content(folder, path), at) for path in paths],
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
        if _content(folder, row["path"]) == row["content"]
    ]
