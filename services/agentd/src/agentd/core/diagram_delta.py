"""What a chat changed, as a diagram (docs/capabilities.md#the-plan-and-what-changed): the lead describes the
project as it was and as it is, and cuadrilla compares the two. The program's comparison
(diagrams.compare) says what differs; `marked` copies that onto the description of the project as it
is, with what was removed added back, so that it is drawn as a plan is.

The comparison is between two descriptions, not two versions of the code, and has left out a part
that the work had changed (docs/research/archify.md). So the Git diff has a say too (`checked`): a
part whose `files` changed is marked, and the lead is told of the changed files that no part names.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .. import copies, git
from .. import diagrams as engine
from ..models import Agent
from . import git_steps, step_end
from .grants import Facade

ADDED, MODIFIED, REMOVED, UNCHANGED = "added", "modified", "removed", "unchanged"
# The program's words for what the reader sees as a change; what only moved in the drawing is none.
STATUSES = {"added": ADDED, "removed": REMOVED, "changed": MODIFIED}
LINK_FIELDS = ("id", "from", "to", "label", "detail", "variant")  # not where the line ran
UNNAMED = 20  # changed files told of
LINES_READ = 2_000_000  # bytes of a new file whose lines are counted


# -- the comparison -----------------------------------------------------------------------------


def as_it_was(description: dict[str, Any]) -> dict[str, Any]:
    """The project before the changes that `description` marks, a plan's for example."""
    return _without(description, ADDED)


def as_it_is(description: dict[str, Any]) -> dict[str, Any]:
    """The project after them: also of what `marked` returned, so that it can be corrected and
    compared again."""
    return _without(description, REMOVED)


def _without(description: dict[str, Any], gone: str) -> dict[str, Any]:
    """The description with no change marked, and without what is marked `gone`."""
    found = dict(description)
    for name in ("components", "connections", "boundaries"):
        if name in found:
            found[name] = [
                {key: value for key, value in each.items() if key != "change"}
                for each in _dicts(found[name])
                if each.get("change") != gone
            ]
    ids = {part.get("id") for part in _dicts(found.get("components"))}
    if "connections" in found:
        found["connections"] = [
            each for each in found["connections"] if {each.get("from"), each.get("to")} <= ids
        ]
    if "boundaries" in found:
        found["boundaries"] = _frames(found["boundaries"], ids)
    return found


def marked(before: dict[str, Any], after: dict[str, Any]) -> dict[str, Any]:
    """`after` with each part, link and new frame marked by how it differs from `before`, and what
    was removed added back. Raises DiagramsError."""
    if _dicts(before.get("components")):
        changes = engine.compare(before, after)
    else:  # nothing was there, which the program takes for another system
        changes = {
            "components": [_new(each) for each in _dicts(after.get("components"))],
            "connections": [_new(each) for each in _dicts(after.get("connections"))],
            "boundaries": [],
        }
    parts = _marked(after, changes, "components")
    taken = {_place(part) for part in parts}
    for part in _removed(before, changes, "components"):
        parts.append(_placed(part, taken))
    links = _marked(after, changes, "connections")
    for link in _removed(before, changes, "connections"):
        links.append({key: link[key] for key in (*LINK_FIELDS, "change") if key in link})
    gone = {part["id"] for part in parts if part["change"] == REMOVED}
    new = {each.get("key") for each in changes["boundaries"] if each.get("status") == ADDED}
    frames = {
        _key(each): {**each, **({"change": ADDED} if _key(each) in new else {})}
        for each in _dicts(after.get("boundaries"))
    }
    for each in _dicts(before.get("boundaries")):
        if back := [id_ for id_ in _wraps(each) if id_ in gone]:
            frame = frames.setdefault(_key(each), {**each, "wraps": [], "change": REMOVED})
            frames[_key(each)] = {**frame, "wraps": [*_wraps(frame), *back]}
    found = {**after, "components": parts, "connections": links}
    return {**found, "boundaries": list(frames.values())} if frames else found


def _new(each: dict[str, Any]) -> dict[str, Any]:
    return {"id": each.get("id"), "status": ADDED}


def _marked(
    after: dict[str, Any], changes: dict[str, list[dict[str, Any]]], name: str
) -> list[dict[str, Any]]:
    statuses = {each.get("id"): STATUSES.get(str(each.get("status"))) for each in changes[name]}
    return [
        {**each, "change": statuses.get(each.get("id")) or UNCHANGED}
        for each in _dicts(after.get(name))
    ]


def _removed(
    before: dict[str, Any], changes: dict[str, list[dict[str, Any]]], name: str
) -> list[dict[str, Any]]:
    gone = {each.get("id") for each in changes[name] if each.get("status") == REMOVED}
    return [
        {**each, "change": REMOVED} for each in _dicts(before.get(name)) if each.get("id") in gone
    ]


def _place(part: dict[str, Any]) -> tuple[int, int] | None:
    row, col = part.get("row"), part.get("col")
    return (row, col) if isinstance(row, int) and isinstance(col, int) else None


def _placed(part: dict[str, Any], taken: set[tuple[int, int] | None]) -> dict[str, Any]:
    """The part where it was, or, where another is now, at the end of that row."""
    place = _place(part)
    if place is not None and place in taken:
        row = place[0]
        place = (row, max(each[1] for each in taken if each is not None and each[0] == row) + 1)
        part = {**part, "col": place[1]}
    taken.add(place)
    return part


def _key(frame: dict[str, Any]) -> Any:
    """How the program names a frame."""
    return frame.get("id") or f"{frame.get('kind')}:{frame.get('label')}"


def _frames(frames: list[dict[str, Any]], ids: set[Any]) -> list[dict[str, Any]]:
    """The frames around parts that are there."""
    kept = [{**each, "wraps": [id_ for id_ in _wraps(each) if id_ in ids]} for each in frames]
    return [each for each in kept if each["wraps"]]


def _wraps(frame: dict[str, Any]) -> list[Any]:
    wraps = frame.get("wraps")
    return [each for each in wraps if isinstance(each, str)] if isinstance(wraps, list) else []


def _dicts(value: Any) -> list[dict[str, Any]]:
    return [each for each in value if isinstance(each, dict)] if isinstance(value, list) else []


# -- the Git diff -------------------------------------------------------------------------------


@dataclass(frozen=True)
class Changed:
    """What the chat changed in Git. `files`: {path: lines added and removed}, in a folder of
    several repositories below the repository's name; `bases`: what each changed repository is
    compared with, [{name, branch, commit}]."""

    files: dict[str, int] = field(default_factory=dict)
    bases: list[dict[str, Any]] = field(default_factory=list)


def changed(orch: Facade, lead: Agent) -> Changed:
    """What the chat changed, committed or not, since its branch left its base; nothing without Git
    or a worktree of the chat's. Raises GitError, OSError or EndError."""
    files: dict[str, int] = {}
    bases = []
    project = orch.project(lead.project or "")
    tree = git_steps.tree_of(orch.store, lead)
    for each in step_end.deliveries_of(orch.store, lead, project, tree):
        env = git.view_env(each.tree)
        tip = git.resolve_commit(each.tree, each.base, env)
        start = git.merge_base(each.tree, tip, env) if tip else None
        if start is None:
            continue
        found = {
            change.path: (change.added or 0) + (change.removed or 0)
            for change in git.diff_stat(each.tree, start, env)[0]
        }
        for path in git.status_paths(each.tree, env):
            if path not in found and (Path(each.tree) / path).is_file():
                found[path] = _lines(Path(each.tree) / path)
        work = {
            path: lines
            for path, lines in found.items()
            if not f"/{path}".startswith(copies.WORKING)
        }
        if work:
            within = f"{each.name}/" if each.name else ""
            files |= {within + path: lines for path, lines in work.items()}
            branch = each.base.removeprefix("origin/")
            bases.append({"name": each.name, "branch": branch, "commit": start[:7]})
    return Changed(files, bases)


def _lines(path: Path) -> int:
    """The lines of a file that Git doesn't know yet; 0 for a link, a large or a binary one."""
    if path.is_symlink() or path.stat().st_size > LINES_READ:
        return 0
    data = path.read_bytes()
    return 0 if b"\0" in data else len(data.splitlines())


def checked(
    description: dict[str, Any], files: dict[str, int]
) -> tuple[dict[str, Any], dict[str, int], list[str]]:
    """The marked description held against the changed files: (it, with a part marked as modified
    when a file of its changed and nothing else says so; the changed lines of each part, by id; the
    changed files that no part names)."""
    lines: dict[str, int] = {}
    named: set[str] = set()
    parts = []
    for part in _dicts(description.get("components")):
        own = {path for path in files if _is_of(path, part.get(engine.FILES))}
        named |= own
        if own and part.get("change") == UNCHANGED:
            part = {**part, "change": MODIFIED}
        if own and isinstance(part.get("id"), str):
            lines[part["id"]] = sum(files[path] for path in own)
        parts.append(part)
    return {**description, "components": parts}, lines, sorted(files.keys() - named)


def _is_of(path: str, given: Any) -> bool:
    """Whether the path is one of a part's `files`, or in a folder of them."""
    names = [str(name).strip().removeprefix("./").rstrip("/") for name in _listed(given)]
    return any(name and (path == name or path.startswith(f"{name}/")) for name in names)


def _listed(given: Any) -> list[Any]:
    return given if isinstance(given, list) else [] if given is None else [given]


def told(unnamed: list[str]) -> str:
    """What the lead is told of the changed files that no part names."""
    more = len(unnamed) - UNNAMED
    listed = ", ".join(unnamed[:UNNAMED]) + (f" and {more} more" if more > 0 else "")
    return (
        f"drawn, but these changed files are in the `files` of no part: {listed}. Where one belongs"
        " to a part, or is a part you left out, correct the description and draw it again."
    )


CANT_CHECK = "drawn, but not checked against the Git diff: {}"
Errors = (git.GitError, OSError, step_end.EndError)
