"""A skill as the IDE's skill editor reads and writes it: its SKILL.md's name, description and
text. The facade binds skill_text, skill_save and skill_copy; web/app.py serves them.

Only the project's own skills are written, in place: the keys that changed and the text, so the
file's other keys and its comments stay. A plugin's skill, or one of the user's folders, is
only read, and copied into the project to change it there. A path is always a listed skill's
(core/inventory.py); no other file is read or written.
"""

from __future__ import annotations

import hashlib
import os
import shutil
from pathlib import Path
from typing import Any

import yaml

from .. import harness_files as facts
from .. import skills, workflows
from ..errors import OrchestratorError
from ..redact import redact
from .inventory import Facade, listed
from .role_editor import set_key

NEW = ".claude/skills"  # where a new skill goes: Claude Code reads no shared folder


def skill_text(orch: Facade, project: str, path: str) -> dict[str, Any]:
    """{name, description, text: what it says below its frontmatter, version: of the file, for
    skill_save, locked: whether it holds a token, which is left out here}."""
    row = _row(orch, project, path)
    raw = _read(Path(path))
    try:
        text = skills.split(_plain(raw))[1]
    except ValueError as exc:
        raise OrchestratorError(f"the skill can't be read: {exc}") from None
    return {
        "name": row["name"],
        "description": row["description"],
        "text": redact(text).lstrip("\n"),
        "version": _version(raw),
        "locked": redact(raw) != raw,
    }


def skill_save(
    orch: Facade,
    project: str,
    path: str | None,
    name: Any,
    description: Any,
    text: Any,
    version: str | None = None,
) -> dict[str, str]:
    """Save the skill at `path`, or a new one (None); returns its {path}. `version` is that of the
    text it was edited from: a file changed since is not written over. A new name renames the
    skill's folder too, as harnesses want the two the same."""
    if not all(isinstance(value, str) for value in (name, description, text)):
        raise OrchestratorError("give the skill's name, description and text")
    name, description = name.strip(), " ".join(description.split())
    if not description:
        raise OrchestratorError("description: say when to use it")
    try:
        if path is None:
            file = _made(orch, project, NEW, _new_name(name)) / skills.SKILL_FILE
            front = yaml.safe_dump(
                {"name": name, "description": description},
                **{"sort_keys": False, "allow_unicode": True, "width": 100},
            )
            workflows.write_file(file, f"---\n{front}---\n\n{text.strip()}\n")
            return {"path": str(file)}
        row = _row(orch, project, path)
        if not row["editable"]:
            raise OrchestratorError("this skill is only read here: copy it to this project")
        raw = _read(Path(path))
        if redact(raw) != raw:
            raise OrchestratorError("it holds a token, so change it in a text editor")
        if version != _version(raw):
            raise OrchestratorError("the file changed since you opened it")
        edits = {}
        if name != row["name"]:
            edits["name"] = _new_name(name)
        if description != row["description"]:
            edits["description"] = description
        changed = _edited(_plain(raw), edits, text)
        if "\r\n" in raw:
            changed = changed.replace("\n", "\r\n")
        folder = Path(path).parent
        if "name" not in edits or name == folder.name:
            if changed != raw:
                workflows.write_file(Path(path).resolve(), changed)
            return {"path": path}
        return {"path": str(_renamed(row, folder, name, changed))}
    except OSError as exc:
        raise OrchestratorError(f"the skill can't be saved: {exc.strerror or exc}") from None


def skill_copy(orch: Facade, project: str, path: str) -> dict[str, str]:
    """Copy a plugin's skill, or one of the user's, into the project's folder that the same
    harnesses read; returns the copy's {path}. A link that leads out of the skill stays out."""
    row = _row(orch, project, path)
    if row["source"]["kind"] == "repo":
        raise OrchestratorError("the skill is in this project already")
    if row["source"]["kind"] == "app":
        raise OrchestratorError("this skill comes with a capability and isn't copied")
    folder = Path(path).parent
    target = _made(orch, project, _place(Path(path)), folder.name)
    home = folder.resolve()

    def outside(at: str, names: list[str]) -> list[str]:
        links = [name for name in names if (Path(at) / name).is_symlink()]
        return [name for name in links if not (Path(at) / name).resolve().is_relative_to(home)]

    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(home, target, symlinks=True, ignore=outside)
    except (OSError, shutil.Error) as exc:
        shutil.rmtree(target, ignore_errors=True)
        raise OrchestratorError(f"the skill can't be copied: {exc}") from None
    return {"path": str(target / skills.SKILL_FILE)}


def _row(orch: Facade, project: str, path: str) -> dict[str, Any]:
    for row in listed(orch.project(project), orch.store)["skills"]:
        if row["path"] == path:
            return row
    raise OrchestratorError(f"no skill of {project} at {path}")


def _read(path: Path) -> str:
    """The file as it is, its line ends too."""
    try:
        return path.read_bytes().decode("utf-8")
    except (OSError, ValueError) as exc:
        raise OrchestratorError(f"the skill can't be read: {exc}") from None


def _plain(raw: str) -> str:
    return raw.replace("\r\n", "\n")


def _version(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def _new_name(name: str) -> str:
    if not workflows.NAME.match(name):
        raise OrchestratorError(f"name: {name!r} must be lowercase letters, digits and dashes")
    return name


def _made(orch: Facade, project: str, place: str, name: str) -> Path:
    """Where a skill made in the project goes: a folder that is not there yet."""
    root = Path(orch.project(project).path)
    if not (root / place).resolve().is_relative_to(root.resolve()):
        raise OrchestratorError(f"{place} is a link that leads out of the project")
    _free(root / place / name)
    return root / place / name


def _free(folder: Path) -> None:
    if os.path.lexists(folder):
        where = f"{folder.parent.parent.name}/{folder.parent.name}"
        raise OrchestratorError(f"name: '{folder.name}' is already in {where}")


def _edited(whole: str, edits: dict[str, str], text: str) -> str:
    """The file with its keys and its text changed; as it was where they are the same."""
    meta, body = skills.split(whole)
    front = whole[: len(whole) - len(body)]
    if edits:
        opening, *lines, closing = front.splitlines(keepends=True)
        header = "".join(lines)
        for key, value in edits.items():
            header = set_key(header, key, value, lines=False)
        front = f"{opening}{header}{closing}"
        if not _says(front, meta | edits):
            # Written in some way a key's lines cannot be told from: written anew.
            kept = {key: value for key, value in meta.items() if key not in edits}
            header = yaml.safe_dump(kept | edits, sort_keys=False, allow_unicode=True, width=100)
            front = f"{opening}{header}{closing}"
    if text.strip("\n") != body.strip("\n"):
        gap = body[: len(body) - len(body.lstrip("\n"))]
        body = f"{gap}{text.strip('\n')}\n"
        front = front if front.endswith("\n") else f"{front}\n"
    return front + body


def _says(front: str, meta: dict[Any, Any]) -> bool:
    try:
        return skills.split(front)[0] == meta
    except ValueError:
        return False


def _renamed(row: dict[str, Any], folder: Path, name: str, text: str) -> Path:
    """The skill in a folder of its new name, with its new text; as it was if that fails."""
    if len(row["files"]) > 1 or folder.is_symlink():
        raise OrchestratorError("name: another folder links to this skill, so its name stays")
    target = folder.with_name(name)
    _free(target)
    folder.rename(target)
    file = target / skills.SKILL_FILE
    try:
        workflows.write_file(file.resolve(), text)
    except OSError:
        target.rename(folder)
        raise
    return file


def _place(path: Path) -> str:
    """The project's skills folder that stands for the user's one `path` is in."""
    homes = facts.homes()
    owner: str | None = facts.CLAUDE  # a plugin's: Claude Code's
    for source in facts.USER_SKILLS:
        if path.is_relative_to(source.path.format_map(homes)):
            owner = source.owner
            break
    shared = next(source.path for source in facts.SKILLS if source.owner is None)
    return next((source.path for source in facts.SKILLS if source.owner == owner), shared)
