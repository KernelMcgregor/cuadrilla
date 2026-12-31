"""The project's map on disk, and the chat that draws it (table `project_map_asks`).

Each view of the map is a description in `.knowledge/map/<view>.json` of the project's folder, in
the drawing program's form. That program can check the sources of one repository per diagram, so
cuadrilla keeps them itself, in `sources.json` beside the views: for each view the commit that each
repository was read at, and the file behind each part, from the project's folder. Both are written
by core/project_map.py only, and read as text that anyone could have changed.

A map whose views are in no `sources.json` was written by hand: how old it is isn't known, and it is
never redrawn without being asked.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .store import Store

DIR = Path(".knowledge") / "map"
SOURCES = "sources"  # the name of no view
SIZE_LIMIT = 1_000_000


@dataclass(frozen=True)
class Drawn:
    """What is kept of a view: `commits`, {repository ('' for a project's only one): (its work
    branch then, the commit)}, and `parts`, {a part's id: its file}."""

    at: str
    commits: dict[str, tuple[str, str]]
    parts: dict[str, str]


@dataclass(frozen=True)
class Ask:
    """The last time the map was asked for: of which chat, with each repository at which commit.
    `landing`: the newest landing of a chat by then."""

    chat_id: str | None
    commits: dict[str, str]
    landing: str | None


# -- on disk -----------------------------------------------------------------------------------


def folder(project_path: str) -> Path | None:
    """Where the views are; None: a link leads out of the project."""
    root = Path(project_path).resolve()
    found = root / DIR
    return found if found.resolve().is_relative_to(root) else None


def read(project_path: str) -> dict[str, Drawn]:
    """What is kept of each view. What can't be read, or isn't in this form, is left out."""
    there = folder(project_path)
    if there is None:
        return {}
    path = there / f"{SOURCES}.json"
    try:
        if not path.resolve().is_relative_to(there.resolve()) or path.stat().st_size > SIZE_LIMIT:
            return {}
        views = _dict(json.loads(path.read_text(encoding="utf-8"))).get("views")
    except OSError, ValueError:
        return {}
    return {name: _drawn(_dict(each)) for name, each in _dict(views).items()}


def _drawn(kept: dict[str, Any]) -> Drawn:
    commits = {}
    for name, each in _dict(kept.get("repos")).items():
        branch, commit = _dict(each).get("branch"), _dict(each).get("commit")
        if isinstance(branch, str) and isinstance(commit, str):
            commits[name] = (branch, commit)
    parts = {id_: file for id_, file in _dict(kept.get("parts")).items() if isinstance(file, str)}
    at = kept.get("drawn_at")
    return Drawn(at if isinstance(at, str) else "", commits, parts)


def _dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def write(project_path: str, view: str, description: dict[str, Any], drawn: Drawn) -> Path:
    """Keep the view and what it was drawn from. Raises OSError."""
    there = folder(project_path)
    if there is None:
        raise OSError(f"{DIR} leads out of the project")
    there.mkdir(parents=True, exist_ok=True)
    views = {name: each for name, each in read(project_path).items() if (there / f"{name}.json").is_file()}  # fmt: skip
    views[view] = drawn
    kept = {
        name: {
            "drawn_at": each.at,
            "repos": {
                repo: {"branch": branch, "commit": commit}
                for repo, (branch, commit) in sorted(each.commits.items())
            },
            "parts": each.parts,
        }
        for name, each in sorted(views.items())
    }
    path = there / f"{view}.json"
    # The view first: without what it was drawn from it only counts as written by hand.
    for target, data in ((path, description), (there / f"{SOURCES}.json", {"views": kept})):
        new = target.with_name(f".{target.name}.new")
        new.unlink(missing_ok=True)
        with new.open("x", encoding="utf-8") as file:  # never through a link that was put there
            file.write(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
        new.replace(target)
    return path


# -- who draws it ------------------------------------------------------------------------------


def last_ask(store: Store, project: str) -> Ask | None:
    with store.connection() as conn:
        row = conn.execute(
            "SELECT chat_id, commits, landing FROM project_map_asks WHERE project = ?", (project,)
        ).fetchone()
    return Ask(row["chat_id"], json.loads(row["commits"]), row["landing"]) if row else None


def keep_ask(store: Store, project: str, chat_id: str, commits: dict[str, str]) -> None:
    landing = last_landing(store, project)
    with store.connection() as conn:
        conn.execute(
            "INSERT INTO project_map_asks (project, chat_id, commits, landing) VALUES (?, ?, ?, ?)"
            " ON CONFLICT(project) DO UPDATE SET chat_id = excluded.chat_id,"
            " commits = excluded.commits, landing = excluded.landing",
            (project, chat_id, json.dumps(commits), landing),
        )


def last_landing(store: Store, project: str) -> str | None:
    """When a chat of the project last landed, in whichever way; None: none has."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT MAX(at) AS last FROM ("
            "SELECT merged_at AS at FROM chat_merges WHERE project = ?"
            " UNION ALL SELECT l.landed_at FROM chat_landings l JOIN agents a ON a.id = l.chat_id"
            " WHERE a.project = ?)",
            (project, project),
        ).fetchone()
    return row["last"]


def take_landing(store: Store, project: str, landing: str) -> bool:
    """Take up that landing, for the one caller that is first: True."""
    with store.transaction() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO project_map_asks (project, commits) VALUES (?, '{}')", (project,)
        )
        cursor = conn.execute(
            "UPDATE project_map_asks SET landing = ?"
            " WHERE project = ? AND (landing IS NULL OR landing < ?)",
            (landing, project, landing),
        )
    return cursor.rowcount == 1
