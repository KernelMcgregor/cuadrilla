"""Copying a workflow and its roles between repos and the owner's folder, and importing files:
a workflow of ours, Archon's (archon.py) or a Claude Code subagent. What did not carry over, or
needs a look, comes back as notes. The facade binds these; the command line
and web/workflow_api.py call them.

Nothing there is replaced unasked: a workflow of the same name is refused, and a role that
differs stays and is noted. A copied or imported role never carries what a repository's own file
may not grant (loadout.GRANTS), so a repo's role gains nothing by moving to the owner's folder.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import replace as changed
from pathlib import Path
from typing import Any, Protocol

import yaml

from .. import archon, roles, workflows
from ..errors import OrchestratorError
from ..loadout import grant_of
from ..models import Project
from . import steps, workflow_editor

NAME_LINE = re.compile(r"^name:.*$", re.MULTILINE)
# The frontmatter of a subagent that becomes something else, or that only shows it.
SUBAGENT_KEYS = roles.KEYS | {"name", "program", "disallowedTools", "color"}


class Facade(Protocol):
    def project(self, name: str) -> Project: ...


def workflow_copy(
    orch: Facade,
    name: str,
    project: str | None = None,
    to: str | None = None,
    new_name: str | None = None,
    replace: bool = False,
) -> dict[str, Any]:
    """Copy the workflow `name`, as the lookup finds it for `project`, and the role files it
    names into the project `to`; None is the owner's folder, for either. Returns {name, files:
    the paths written, notes}."""
    source = orch.project(project).path if project else None
    target = orch.project(to).path if to else None
    try:
        found = workflows.find(name, source)
        text = Path(found.source).read_text()
        return _write(found.data, text, source, target, new_name, replace, [])
    except (workflows.WorkflowError, roles.RoleFileError, OSError) as exc:
        raise OrchestratorError(str(exc)) from None


def workflow_import(
    orch: Facade,
    file: str | Path,
    to: str | None = None,
    new_name: str | None = None,
    replace: bool = False,
) -> dict[str, Any]:
    """Import `file` into the project `to`, or the owner's folder: a `.md` file as a role, an
    Archon workflow converted, any other as it is, with the roles of the repo whose
    `.agents/workflows/` it is in. Returns what `workflow_copy` does."""
    path = Path(file).expanduser().absolute()
    target = orch.project(to).path if to else None
    try:
        if path.suffix == ".md":
            return _import_role(path, target, new_name, replace)
        if path.suffix not in workflows.SUFFIXES:
            raise OrchestratorError(
                f"{path}: import a workflow (.yaml or .yml) or a Claude Code subagent (.md)"
            )
        try:
            text = path.read_text(encoding="utf-8")
            data = workflows.parse(text)
            if archon.is_archon(data):
                data, notes = archon.convert(data, _commands(path), new_name)
                return _write(data, None, None, target, new_name, replace, notes)
        except workflows.WorkflowError as exc:
            raise OrchestratorError(f"{path}: {exc}") from None
        in_repo = path.parent.name == "workflows" and path.parent.parent.name == ".agents"
        source = str(path.parents[2]) if in_repo else None
        return _write(data, text, source, target, new_name, replace, [])
    except (workflows.WorkflowError, roles.RoleFileError, OSError, UnicodeDecodeError) as exc:
        raise OrchestratorError(str(exc)) from None


def workflow_convert(orch: Facade, text: str) -> dict[str, Any]:
    """A workflow file's text as the editor opens it, unsaved: what `workflow_check` gives, and
    `notes`. Archon's is converted, without its command files, which only its folder has; any
    other text stays as it is."""
    try:
        data = workflows.parse(text)
        if not archon.is_archon(data):
            checked = workflow_editor.workflow_check(orch, text=text)
            return {**checked, "notes": [] if checked["error"] else _refused(data)}
        converted, notes = archon.convert(data, lambda name: None)
    except workflows.WorkflowError as exc:
        return {
            "text": text,
            "data": None,
            "error": {"field": "", "message": str(exc)},
            "notes": [],
        }
    checked = workflow_editor.workflow_check(orch, data=converted)
    if checked["error"] is None:
        notes += _refused(converted)
    return {**checked, "notes": notes}


def _refused(data: dict[str, Any]) -> list[str]:
    """Why a chat would refuse the checked workflow, as a note."""
    workflow = workflows.from_data(data)
    why = steps.unsupported(workflow) if workflow.stepped else None
    return [f"a chat cannot run it as it is: {why}"] if why else []


def _write(
    data: dict[str, Any],
    text: str | None,
    source: str | None,
    target: str | None,
    new_name: str | None,
    replace: bool,
    notes: list[str],
) -> dict[str, Any]:
    """Save the workflow and the roles it names from `source`. The roles are read, and the
    workflow checked, before anything is written."""
    if new_name and not workflows.NAME.match(new_name):
        raise workflows.WorkflowError(
            f"name: {new_name!r} must be lowercase letters, digits and dashes"
        )
    if new_name and new_name != data.get("name"):
        data = {**data, "name": new_name}
        renamed = NAME_LINE.sub(f"name: {new_name}", text, count=1) if text else None
        # The text keeps its comments, unless its name is written some other way.
        text = renamed if renamed and workflows.parse(renamed) == data else None
    name = data.get("name")
    if mistake := workflows.check(data, name if isinstance(name, str) else ""):
        raise workflows.WorkflowError(": ".join(filter(None, mistake)))
    workflow = workflows.from_data(data)
    writes: dict[Path, str] = {}
    notes = list(notes)
    for role_name, needed in _role_names(workflow).items():
        _plan_role(role_name, needed, source, target, replace, writes, notes)
    folder = workflows.folders(target)[0][1]
    workflows.place(folder, workflow.name, replace=replace)
    # The workflow last: a role that cannot be written leaves none that misses it.
    for path, content in writes.items():
        workflows.write_file(path, content)
    saved = workflows.save(folder, data, text, replace=replace)
    notes += _refused(data)
    return {"name": workflow.name, "files": [str(p) for p in (saved, *writes)], "notes": notes}


def _role_names(workflow: workflows.Workflow) -> dict[str, bool]:
    """The roles the workflow names, each with whether it needs a file: one that `roles` gives
    is a worker without one (task_workflow.generate)."""
    names = dict.fromkeys(workflow.roles, False)
    for top in workflow.steps if workflow.stepped else []:
        for step in top["parallel"]["steps"] if "parallel" in top else [top]:
            agent = step.get("agent") or {}
            for name in (agent.get("role"), *agent.get("sub_agents", {}).get("roles", [])):
                if name:
                    names.setdefault(name, True)
    return names


def _plan_role(
    name: str,
    needed: bool,
    source: str | None,
    target: str | None,
    replace: bool,
    writes: dict[Path, str],
    notes: list[str],
) -> None:
    """Add the role's file, and its output schema, to `writes` when the workflow would miss
    them at the target; a note when it will run with another role there, or none."""
    try:
        role = roles.load(name, source)
    except KeyError:
        if needed and not _known(name, target):
            notes.append(
                f"role '{name}': no file found for it; add {roles.folder(target)}/{name}.md"
            )
        return
    path = Path(role.source)
    if not path.is_file():  # a packaged role, which is everywhere
        if there := roles.own(name, target):
            notes.append(f"role '{name}': the one in {there.source} runs, not the built-in one")
        return
    if roles.is_vendored(role):
        notes.append(f"role '{name}': vendored ({path}), so not copied: vendor its set there too")
        return
    _add_role(role, _text_of(role), source, target, replace, writes, notes)


def _add_role(
    role: roles.Role,
    text: str,
    source: str | None,
    target: str | None,
    replace: bool,
    writes: dict[Path, str],
    notes: list[str],
) -> None:
    if there := roles.own(role.name, target):
        if _same(role, there):
            return
        if not replace:
            notes.append(
                f"role '{role.name}': kept the one in {there.source}, which differs"
                " (--replace replaces it)"
            )
            return
    folder = roles.folder(target)
    writes[folder / f"{role.name}.md"] = text
    for key, value in role.loadout.items():
        if grant := grant_of(key, value):
            notes.append(
                f"role '{role.name}': left out `{key}: {value}`, which gives its agents {grant}"
            )
    schema = roles.schema_file(role, source)
    if schema is None:
        return
    if schema.suffix != ".json":  # another role's file, say, which must not go along unread
        notes.append(f"role '{role.name}': its output schema {schema.name} is no .json file")
        return
    content, goal = schema.read_text(encoding="utf-8"), folder / schema.name
    if goal.is_file() and goal.read_text(encoding="utf-8") != content and not replace:
        notes.append(f"role '{role.name}': kept its output schema in {goal}, which differs")
    else:
        writes[goal] = content


def _known(name: str, target: str | None) -> bool:
    try:
        roles.load(name, target)
    except KeyError:
        return False
    return True


def _same(one: roles.Role, other: roles.Role) -> bool:
    def bare(role: roles.Role) -> roles.Role:
        kept = {key: value for key, value in role.loadout.items() if not grant_of(key, value)}
        return changed(role, source="", from_project=False, loadout=kept)

    return bare(one) == bare(other)


def _text_of(role: roles.Role) -> str:
    """The role's file as it is, comments and all, when it is one of an `.agents/roles/` that
    may go anywhere; else the role written as one."""
    path = Path(role.source)
    grants = any(grant_of(key, value) for key, value in role.loadout.items())
    if path.parent.name == "roles" and path.parent.parent.name == ".agents" and not grants:
        return path.read_text(encoding="utf-8")
    return dump_role(role)


def dump_role(role: roles.Role) -> str:
    """The role as a file of `.agents/roles/`, without what its file may not grant."""
    meta: dict[str, Any] = {
        "name": role.name,
        "description": role.description or None,
        "lead": role.lead or None,
        "worktree": None if role.worktree else False,
        "program": role.provider,
        "model": role.model,
        "effort": role.effort,
        "advisor": role.advisor,
        "output_schema": role.output_schema,
        "owns": role.owns,
        "skills": role.skills or None,
        **{key: value for key, value in role.loadout.items() if not grant_of(key, value)},
    }
    header = yaml.safe_dump(
        {key: value for key, value in meta.items() if value is not None},
        sort_keys=False,
        allow_unicode=True,
        width=100,
    )
    return f"---\n{header}---\n{role.prompt}\n"


def _import_role(
    path: Path, target: str | None, new_name: str | None, replace: bool
) -> dict[str, Any]:
    """A Claude Code subagent as a role in `.agents/roles/`."""
    try:
        role, written = roles.claude_agent(path)
    except ValueError as exc:
        text = str(exc)
        raise OrchestratorError(text if str(path) in text else f"{path}: {text}") from None
    role = changed(role, name=new_name or role.name, lead=False)
    if not workflows.NAME.match(role.name) or role.name in roles.LEADS:
        raise OrchestratorError(
            f"a subagent cannot be the role {role.name!r}: name it with --as, in lowercase"
            " letters, digits and dashes"
        )
    there = roles.own(role.name, target)
    if there and not replace and Path(there.source) != path and not _same(role, there):
        raise OrchestratorError(
            f"a role '{role.name}' is already in {there.source}; choose another name (--as) or"
            " --replace it"
        )
    notes = []
    if written.get("lead"):
        notes.append("left out `lead`: an imported subagent starts no agents")
    left = sorted(str(key) for key in written if key not in SUBAGENT_KEYS)
    if "memory" in written and "memory" not in role.loadout:
        left.append("memory")
    if left:
        notes.append(f"left out {', '.join(f'`{key}`' for key in left)}, which a role has not")
    if dropped := roles.unsaid_tools(written):
        notes.append(
            f"left out the tools {', '.join(dropped)}: a role takes whole built-in tools, and its"
            " loadout decides on MCP servers"
        )
    if role.skills:
        notes.append(f"it needs these skills where it runs: {', '.join(role.skills)}")
    writes: dict[Path, str] = {}
    # A role of another file was refused above.
    _add_role(role, dump_role(role), None, target, True, writes, notes)
    for goal, content in writes.items():
        workflows.write_file(goal, content)
    if not writes:
        notes.append(f"the role '{role.name}' is already there, the same")
    return {"name": role.name, "files": [str(goal) for goal in writes], "notes": notes}


def _commands(path: Path) -> Callable[[str], str | None]:
    """Archon's command files for the workflow at `path`: its pack's `commands/`, the packs'
    `.shared/commands/`, then the `commands/` of the `.archon` folder it is in."""
    folders = [path.parent / "commands", path.parent.parent / ".shared" / "commands"]
    folders += [each / "commands" for each in path.parents if each.name == ".archon"][:1]

    def read(name: str) -> str | None:
        if not workflows.NAME.match(name.lower().replace("_", "-")):
            return None  # not a plain file name
        for folder in folders:
            if (file := folder / f"{name}.md").is_file():
                return file.read_text(encoding="utf-8")
        return None

    return read
