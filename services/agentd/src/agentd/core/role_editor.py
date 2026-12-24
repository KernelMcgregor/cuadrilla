"""Roles as the IDE's Roles page reads and writes them (roles.py): every role an agent of a
project can start with, and saving one into the repo's or the user's `.agents/roles/`. The
facade binds these; web/workflow_api.py serves them.

A role that is a file of a role folder is saved in place: only the keys that changed are
written, so the file's other keys and its comments stay. A built-in or vendored role, or a
Claude Code subagent, is never written: saving it writes a copy, which the lookup finds first.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import replace as changed
from pathlib import Path
from typing import Any, Protocol

import yaml

from .. import loadout, ownership_guard, providers, roles, settings, workflows
from ..errors import OrchestratorError
from ..models import Project
from ..store import Store
from .dispatch import ORCHESTRATOR_ID
from .workflow_editor import TARGETS
from .workflow_share import dump_role, role_names

# What the page edits: text, then lists of texts. "" or an empty list: not set.
TEXTS = ("description", "instructions", "program", "model", "advisor", "effort")
LISTS = ("owns", "tools", "skills")
FIELDS = (*TEXTS, *LISTS)


class Facade(Protocol):
    store: Store

    def project(self, name: str) -> Project: ...


def role_list(orch: Facade, project: str | None) -> dict[str, Any]:
    """{roles, problems: why each role that cannot be used cannot, targets: the folders a save
    may go to}. A role: its name, `origin` (repo, user or built-in), `file` (from the repo's
    root or with ~; null for a built-in one), FIELDS, and `used_by`, the names of the workflows
    that name it. The orchestrator, which no workflow runs, is left out."""
    path = orch.project(project).path if project else None
    found, problems = roles.scan(path)
    used = _used_by(path)
    return {
        "roles": [_row(role, path, used) for role in found if role.name != ORCHESTRATOR_ID],
        "problems": problems,
        "targets": list(TARGETS) if path else ["user"],
    }


def role_save(
    orch: Facade,
    project: str | None,
    to: str,
    name: str,
    fields: Any,
    base: str | None = None,
) -> dict[str, Any]:
    """Save the role into the project's folder (`to` repo) or the user's (`to` user). `base` is
    the role it was opened as (`name` itself) or duplicated from, whose other keys it keeps;
    None for a new one. Returns it as the listing shows it."""
    if to not in TARGETS:
        raise OrchestratorError(f"save a role to repo or user, not {to!r}")
    if to == "repo" and not project:
        raise OrchestratorError("saving to the repo needs a project")
    if not workflows.NAME.match(name):
        raise OrchestratorError(f"name: {name!r} must be lowercase letters, digits and dashes")
    if name == ORCHESTRATOR_ID:
        raise OrchestratorError(f"name: {name!r} is the service's own")
    values = _values(fields)
    repo = orch.project(project).path if project else None
    target = repo if to == "repo" else None
    try:
        source = roles.load(base, repo) if base else None
        there = roles.own(name, target)
        if there and (source is None or base != name or there.source != source.source):
            raise OrchestratorError(f"name: a role '{name}' is already in {there.source}")
        wanted = _with(source or roles.Role(name, ""), name, values)
        path = Path(there.source) if there else None
        if path and there and roles.in_folder(path, target):
            text = _edited(path, there, wanted)
        else:
            path = roles.folder(target) / f"{name}.md"
            text = dump_role(wanted)
        roles.from_text(name, text, path, from_project=target is not None)
        workflows.write_file(path, text)
        saved = roles.load(name, repo)
    except KeyError as exc:
        raise OrchestratorError(str(exc.args[0])) from None
    except (roles.RoleFileError, OSError, UnicodeDecodeError) as exc:
        raise OrchestratorError(str(exc)) from None
    return _row(saved, repo, _used_by(repo))


def _used_by(path: str | None) -> dict[str, list[str]]:
    used: dict[str, list[str]] = {}
    for workflow in workflows.available(path)[0]:
        for name in role_names(workflow):
            used.setdefault(name, []).append(workflow.name)
    return used


def _row(role: roles.Role, project: str | None, used: dict[str, list[str]]) -> dict[str, Any]:
    file = Path(role.source)
    packaged = not file.is_absolute()  # "packaged role 'x'"
    origin = "built-in" if packaged else "repo" if role.from_project else "user"
    return {
        "name": role.name,
        "origin": origin,
        "file": None if packaged else _shown(file, project if role.from_project else None),
        "description": role.description,
        "instructions": role.prompt,
        "program": role.provider or "",
        "model": role.model or "",
        "advisor": role.advisor or "",
        "effort": role.effort or "",
        "owns": [_folder(path, project) for path in role.owns or []],
        "tools": _items(role.loadout.get("tools", "")),
        "skills": role.skills,
        "used_by": used.get(role.name, []),
    }


def _shown(file: Path, project: str | None) -> str:
    if project and file.is_relative_to(project):
        return file.relative_to(project).as_posix()
    home = Path.home()
    return f"~/{file.relative_to(home).as_posix()}" if file.is_relative_to(home) else str(file)


def _folder(owned: str, project: str | None) -> str:
    """An owned path as the page shows it: a folder as `src/ui/**`. One that is not there (yet)
    is a folder when its name has no dot."""
    path = Path(project or "") / owned
    is_folder = path.is_dir() if project and path.exists() else "." not in path.name
    return f"{owned.rstrip('/')}/**" if owned.endswith("/") or is_folder else owned


def _items(text: str) -> list[str]:
    return [item.strip() for item in text.split(",") if item.strip()]


def _values(fields: Any) -> dict[str, Any]:
    """The page's fields, checked."""
    if not isinstance(fields, dict) or set(fields) != set(FIELDS):
        raise OrchestratorError(f"give the role's fields: {', '.join(FIELDS)}")
    values: dict[str, Any] = {}
    for key in TEXTS:
        if not isinstance(fields[key], str):
            raise OrchestratorError(f"{key}: must be text")
        values[key] = fields[key].strip()
    for key in LISTS:
        if not isinstance(fields[key], list) or not all(isinstance(x, str) for x in fields[key]):
            raise OrchestratorError(f"{key}: must be a list of texts")
        values[key] = [item.strip() for item in fields[key] if item.strip()]
        if any("," in item or "\n" in item for item in values[key]):
            raise OrchestratorError(f"{key}: one item holds a comma or a line break")
    values["description"] = " ".join(values["description"].split())
    for key, said in (("description", "say when to use it"), ("instructions", "write them")):
        if not values[key]:
            raise OrchestratorError(f"{key}: {said}")
    values["owns"] = [path.removesuffix("/**") for path in values["owns"]]
    if pattern := next((path for path in values["owns"] if "*" in path), None):
        raise OrchestratorError(f"owns: takes files and folders, not patterns like {pattern!r}")
    if values["program"] and values["program"] not in providers.PROVIDERS:
        raise OrchestratorError(f"program: unknown program {values['program']!r}")
    for key in ("model", "advisor"):
        if values[key]:
            _checked(key, settings.check_model, values[key], key)
    if values["owns"]:
        _checked("owns", ownership_guard.check_owned, values["owns"])
    if values["tools"]:
        _checked("tools", loadout.check, {"tools": ", ".join(values["tools"])}, "tools")
    program, effort = values["program"], values["effort"]
    if program and effort and effort not in providers.get(program).efforts:
        raise OrchestratorError(f"effort: {providers.no_effort(program, effort)}")
    return values


def _checked(key: str, check: Callable[..., object], *values: Any) -> None:
    try:
        check(*values)
    except (ValueError, loadout.LoadoutError) as exc:
        raise OrchestratorError(f"{key}: {str(exc).removeprefix(f'{key}: ')}") from None


def _with(role: roles.Role, name: str, values: dict[str, Any]) -> roles.Role:
    kept = {key: value for key, value in role.loadout.items() if key != "tools"}
    tools = role.loadout.get("tools", "")
    if values["tools"] != _items(tools):
        tools = ", ".join(values["tools"])
    owns = [path.rstrip("/") for path in role.owns or []]
    return changed(
        role,
        name=name,
        description=values["description"],
        prompt=values["instructions"],
        provider=values["program"] or None,
        model=values["model"] or None,
        advisor=values["advisor"] or None,
        effort=values["effort"] or None,
        # As it was when only a folder's ending differs.
        owns=role.owns
        if owns == [each.rstrip("/") for each in values["owns"]]
        else values["owns"] or None,
        skills=values["skills"],
        loadout={"tools": tools, **kept} if tools else kept,
    )


def _edited(path: Path, now: roles.Role, wanted: roles.Role) -> str:
    """The role file's text with what `wanted` changes: its other keys, and its comments, stay."""
    text = path.read_text(encoding="utf-8")
    lines = roles.in_lines(path)
    match = roles.FRONTMATTER.match(text)
    header, body = (match[1], text[match.end() :]) if match else ("", text)
    meta = {} if lines else yaml.safe_load(header) or {}
    program = "provider" if lines or ("provider" in meta and "program" not in meta) else "program"
    edits: dict[str, Any] = {}
    for key, old, new in (
        ("description", now.description, wanted.description),
        (program, now.provider, wanted.provider),
        ("model", now.model, wanted.model),
        ("effort", now.effort, wanted.effort),
        ("advisor", now.advisor, wanted.advisor),
        ("owns", now.owns, wanted.owns),
        ("skills", now.skills, wanted.skills),
        ("tools", now.loadout.get("tools"), wanted.loadout.get("tools")),
    ):
        if old != new:
            edits[key] = new or None
    if "tools" in edits and "disallowedTools" in meta:
        edits["disallowedTools"] = None  # taken from the tools already
    for key, value in edits.items():
        header = _set_key(header, key, value, lines)
    if now.prompt != wanted.prompt:
        body = f"{wanted.prompt}\n"
    text = f"---\n{header}---\n{body}"
    if lines or _reads_as(text, path, wanted):
        return text
    # Written in some way a key's lines cannot be told from (an anchor, say): written anew.
    for key, value in edits.items():
        meta.pop(key, None)
        if value is not None:
            meta[key] = value
    header = yaml.safe_dump(meta, sort_keys=False, allow_unicode=True, width=100)
    return f"---\n{header}---\n{body}"


def _set_key(header: str, key: str, value: Any, lines: bool) -> str:
    """The frontmatter with the key's own lines replaced, added at the end, or taken out."""
    if value is None:
        written = ""
    elif lines:
        written = f"{key}: {', '.join(value) if isinstance(value, list) else value}\n"
    else:
        written = yaml.safe_dump({key: value}, allow_unicode=True, width=100)
    more = "" if lines else r"(?:(?:[ \t]+\S|-[ \t]).*\n)*"
    found = re.compile(rf"^{re.escape(key)}[ \t]*:.*\n{more}", re.MULTILINE)
    if found.search(header):
        return found.sub(lambda _: written, header, count=1)
    return header + written


def _reads_as(text: str, path: Path, wanted: roles.Role) -> bool:
    try:
        read = roles.from_text(wanted.name, text, path, from_project=wanted.from_project)
    except roles.RoleFileError:
        return False
    return read == wanted
