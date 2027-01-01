"""What the desktop app shows of the drawn diagrams (docs/capabilities.md#diagrams-diagrams): a
chat's, which its lead had drawn (core/diagrams.py), and the project's map, described by the files
in `.knowledge/map/` of its folder. Each is listed with its parts and links, for the text beside the
drawing, and has a page: the chat's was made when it was drawn, the map's is made here when it is
first asked for and again once its description changes. The facade binds these functions.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import shutil
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .. import config, diagram_lines, maps
from .. import diagrams as engine
from ..errors import OrchestratorError
from ..models import Agent, Project
from .grants import Facade

MAPS = "maps"  # in config.private_dir(): each project's map pages
SIZE_LIMIT = 1_000_000
CHANGES = ("added", "modified", "removed", "unchanged")
OFF = "Turn on Diagrams in Settings › Capabilities to draw the map."


# -- a chat's -----------------------------------------------------------------------------------


def chat_folder(agent_id: str) -> Path:
    """The chat's pages, `<name>.html`, each beside its description, `<name>.json`. The path only."""
    return config.agent_files_dir(agent_id) / engine.NAME


def keep(
    agent: Agent,
    name: str,
    file: str,
    description: dict[str, Any],
    facts: dict[str, Any] | None = None,
) -> None:
    """Remember what the page `name` was drawn from: the description, and its file in the agent's
    working directory. `facts`, of a comparison: the changed `lines` of each part, by id, and the
    `bases` it was compared with (diagram_delta.Changed)."""
    target = chat_folder(agent.id) / f"{name}.json"
    new = target.with_name(f".{target.name}.new")
    new.write_text(
        json.dumps({"file": file, "description": description, **(facts or {})}), encoding="utf-8"
    )
    new.replace(target)


def chat_drawn_at(agent_id: str) -> str | None:
    """When the chat's last diagram was drawn; None: it has none."""
    return _latest(path for path in _files(chat_folder(agent_id)) if _page_of(path).is_file())


def chat_diagrams(orch: Facade, agent_id: str) -> list[dict[str, Any]]:
    """The chat's diagrams by name (see `_view`)."""
    folder = chat_folder(orch.agent(agent_id).id)
    found = []
    for path in _files(folder):
        kept = _read(path)
        if kept is None or not isinstance(kept.get("description"), dict):
            continue
        if _page_of(path).is_file():
            file = str(kept.get("file") or path.name)
            found.append(_view(path, file, kept["description"], kept))
    return found


def chat_delta(agent_id: str) -> dict[str, int] | None:
    """How many parts are {added, modified, removed} in the drawing of what the chat changed; None:
    there is none."""
    view = _drawn(agent_id, diagram_lines.DELTA)
    if view is None:
        return None
    changes = [part["change"] for part in view["parts"]]
    return {change: changes.count(change) for change in CHANGES if change != "unchanged"}


def planned_groups(agent_id: str) -> list[str]:
    """The frames, a repository's name each, in which the chat's drawn plan changes something."""
    view = _drawn(agent_id, diagram_lines.PLAN)
    if view is None:
        return []
    touched = [part for part in view["parts"] if part["change"] not in (None, "unchanged")]
    return sorted({part["group"] for part in touched if part["group"]})


def _drawn(agent_id: str, name: str) -> dict[str, Any] | None:
    path = chat_folder(agent_id) / f"{name}.json"
    kept = _read(path) if _page_of(path).is_file() else None
    if kept is None or not isinstance(kept.get("description"), dict):
        return None
    return _view(path, path.name, kept["description"], kept)


def chat_diagram_page(orch: Facade, agent_id: str, name: str) -> dict[str, str]:
    """{page}: the file of the chat's diagram `name`."""
    path = _named(_files(chat_folder(orch.agent(agent_id).id)), name)
    if path is None or not _page_of(path).is_file():
        raise OrchestratorError(f"this chat has no diagram '{name}'")
    return {"page": str(_page_of(path))}


# -- the project's map --------------------------------------------------------------------------


def map_drawn_at(project: Project) -> str | None:
    """When a description of the project's map last changed; None: it has no map."""
    return _latest(_map_files(project))


def project_map(orch: Facade, name: str) -> list[dict[str, Any]]:
    """The views of the project's map by name (see `map_views`)."""
    return map_views(orch.project(name))


def map_views(project: Project) -> list[dict[str, Any]]:
    """The views of the map by name (see `_view`); a file that describes none is left out."""
    found = []
    for path in _map_files(project):
        description = _read(path)
        if description is not None and description.get("diagram_type") in engine.TYPES:
            found.append(_view(path, str(maps.DIR / path.name), description))
    return found


def project_map_page(orch: Facade, name: str, view: str) -> dict[str, str]:
    """{page}: the file of the map's `view`, drawn first unless it was since its description last
    changed. It installs nothing: Diagrams is turned on in Settings."""
    project = orch.project(name)
    path = _named(_map_files(project), view)
    description = None if path is None else _read(path)
    if path is None or description is None:
        raise OrchestratorError(f"the map of '{project.name}' has no '{view}'")
    page = _map_page(project, view, description)
    if page.is_file():
        return {"page": str(page)}
    if not engine.installed():
        raise OrchestratorError(OFF)
    return {"page": str(draw_map_page(project, view, description))}


def _map_page(project: Project, view: str, description: dict[str, Any]) -> Path:
    source = json.dumps(description, sort_keys=True)
    digest = hashlib.sha256(f"{engine.VERSION}\n{source}".encode()).hexdigest()[:16]
    return _map_pages(project) / f"{view}.{digest}.html"


def draw_map_page(project: Project, view: str, description: dict[str, Any]) -> Path:
    """The page of the map's `view`, drawn as `description` says; older ones of it go."""
    page = _map_page(project, view, description)
    config.private_dir()  # made with its mode before anything below it
    try:
        engine.draw(description, page)
    except engine.DiagramsError as exc:
        raise OrchestratorError(str(exc)) from None
    except OSError as exc:
        raise OrchestratorError(f"the map can't be saved: {exc.strerror or exc}") from None
    for old in page.parent.glob("*.html"):
        if old != page and old.name.rsplit(".", 2)[0] == view:
            old.unlink(missing_ok=True)
    return page


def forget_map(project: Project) -> None:
    """Remove the pages of a removed project's map; its descriptions are the project's own."""
    shutil.rmtree(_map_pages(project), ignore_errors=True)


def _map_pages(project: Project) -> Path:
    place = hashlib.sha256(project.path.encode()).hexdigest()[:16]
    return config.runtime_dir() / config.PRIVATE_DIR / MAPS / place


def _map_files(project: Project) -> list[Path]:
    """Its descriptions, none of which leads out of the project."""
    root = Path(project.path).resolve()
    return [
        path
        for path in _files(root / maps.DIR)
        if path.stem != maps.SOURCES and path.resolve().is_relative_to(root)
    ]


# -- both --------------------------------------------------------------------------------------


def _files(folder: Path) -> list[Path]:
    try:
        return sorted(path for path in folder.glob("*.json") if not path.name.startswith("."))
    except OSError:
        return []


def _named(files: list[Path], name: str) -> Path | None:
    """The one of `files` called `name`: a name is looked up, never made into a path."""
    return next((path for path in files if path.stem == name), None)


def _page_of(path: Path) -> Path:
    return path.with_suffix(".html")


def _latest(files: Any) -> str | None:
    times = []
    for path in files:
        with contextlib.suppress(OSError):
            times.append(path.stat().st_mtime)
    return _stamp(max(times)) if times else None


def _stamp(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, UTC).isoformat()


def _read(path: Path) -> dict[str, Any] | None:
    try:
        if path.stat().st_size > SIZE_LIMIT:
            return None
        read = json.loads(path.read_text(encoding="utf-8"))
    except OSError, ValueError:
        return None
    return read if isinstance(read, dict) else None


def _view(
    path: Path, file: str, description: dict[str, Any], facts: dict[str, Any] | None = None
) -> dict[str, Any]:
    """{name, title, file: its description, relative to the working directory or the project,
    drawn_at, parts: [{id, kind: what it is, label, sublabel, detail, change, group: the frame it is in,
    lines: how many the chat changed in its files, null when not known}], links:
    [{from, to: labels of parts, from_id, to_id, from_group, to_group, label, detail, change}],
    bases: [{name, branch, commit}] it was compared with, by repository (`keep`)}. What an agent
    wrote is taken only as text, and only a change that is one."""
    lines, bases = ((facts or {}).get(key) for key in ("lines", "bases"))
    lines = lines if isinstance(lines, dict) else {}
    groups: dict[str, str] = {}
    for each in dicts(description.get("boundaries")):
        for member in each.get("wraps") if isinstance(each.get("wraps"), list) else []:
            if isinstance(member, str) and (label := _text(each, "label")):
                groups.setdefault(member, label)
    parts = [
        {
            "id": _text(each, "id") or "",
            "kind": _text(each, "type"),
            "label": _text(each, "label") or _text(each, "id") or "",
            "sublabel": _text(each, "sublabel"),
            "detail": _text(each, "detail"),
            "change": _change(each),
            "group": groups.get(_text(each, "id") or ""),
            "lines": lines.get(_text(each, "id") or ""),
        }
        for each in dicts(description.get("components"))
    ]
    labels = {part["id"]: part["label"] for part in parts}
    links = []
    for each in dicts(description.get("connections")):
        source, target = _text(each, "from") or "", _text(each, "to") or ""
        links.append(
            {
                "from": labels.get(source, source),
                "to": labels.get(target, target),
                "from_id": source,
                "to_id": target,
                "from_group": groups.get(source),
                "to_group": groups.get(target),
                "label": _text(each, "label"),
                "detail": _text(each, "detail"),
                "change": _change(each),
            }
        )
    meta = description.get("meta")
    return {
        "name": path.stem,
        "title": (_text(meta, "title") if isinstance(meta, dict) else None) or path.stem,
        "file": file,
        "drawn_at": _latest([path]),
        "parts": parts,
        "links": links,
        "bases": bases if isinstance(bases, list) else [],
    }


def dicts(value: Any) -> list[dict[str, Any]]:
    return [each for each in value if isinstance(each, dict)] if isinstance(value, list) else []


def _text(each: dict[str, Any], key: str) -> str | None:
    value = each.get(key)
    return value.strip() or None if isinstance(value, str) else None


def _change(each: dict[str, Any]) -> str | None:
    change = each.get("change")
    return change if change in CHANGES else None
