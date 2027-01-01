"""Diagrams for the interfaces: the capability as Settings shows it and switches it, and the tool
with which a chat's lead has its description drawn (diagrams.py runs the program). The facade binds
diagrams, switch_diagrams, draws_diagrams and draw_diagram.

Turning it on from Settings answers at once and installs in a thread, as the download may take longer
than a call of the app; Settings reads `diagrams` again until it is done. The command line waits
(grants.set_capability).
"""

from __future__ import annotations

import json
import threading
from pathlib import Path
from typing import Any

from .. import capabilities, config
from .. import diagrams as engine
from ..errors import OrchestratorError
from ..models import Agent
from . import access, availability, diagram_delta, diagram_views, folders, grants
from .grants import Facade

DESCRIPTION_LIMIT = 1_000_000

_lock = threading.Lock()
_installing: threading.Thread | None = None
_failed: str | None = None  # why the last install from Settings did not go through


def diagrams(orch: Facade) -> dict[str, Any]:
    """{on: globally, installed, installing, error, works_with: the labels of the harnesses that
    carry it and can run here (none known yet: all that carry it), needs, node: {version,
    problem}}."""
    carried = capabilities.DIAGRAMS.providers
    listing = [each for each in availability.checked() if each["name"] in carried]
    usable = [each["label"] for each in listing if each["usable"]]
    found, installed = engine.node(), engine.installed()
    return {
        "on": grants.set_globally(orch.store, engine.NAME),
        "installed": installed,
        "installing": _busy(),
        "error": None if installed else _failed,
        "works_with": usable or [each["label"] for each in listing],
        "needs": engine.NEEDS_NODE,
        "node": {"version": found.version, "problem": found.problem},
    }


def _busy() -> bool:
    return _installing is not None and _installing.is_alive()


def switch_diagrams(orch: Facade, on: Any) -> dict[str, Any]:
    """Turn it on or off for every project; returns `diagrams`."""
    global _installing, _failed
    if not isinstance(on, bool):
        raise OrchestratorError("'on' must be true or false")
    with _lock:
        if _busy():
            raise OrchestratorError("Diagrams is being installed: wait until it is done")
        _failed = None
        if on and not engine.installed():
            if problem := engine.node().problem:
                raise OrchestratorError(problem)
            _installing = threading.Thread(
                target=_install, args=(orch,), name="diagrams-install", daemon=True
            )
            _installing.start()
        else:
            grants.set_capability(orch, engine.NAME, on)
    return diagrams(orch)


def _install(orch: Facade) -> None:
    global _failed
    try:
        grants.set_capability(orch, engine.NAME, True)
    except Exception as exc:  # whatever it is, Settings says it: nobody waits for the thread
        _failed = str(exc) or type(exc).__name__


def draws_diagrams(orch: Facade, agent: Agent) -> bool:
    """Whether the agent gets the tool: the lead of a project's chat whose turns have it."""
    on = engine.NAME in capabilities.resolve(orch.store, agent).on
    return on and agent.project is not None and access.is_lead(orch, agent)


def draw_diagram(
    orch: Facade,
    agent_id: str,
    file: str,
    description: dict[str, Any] | None = None,
    before: str | dict[str, Any] | None = None,
) -> dict[str, str]:
    """Draw the description at `file`, in the agent's working directory; returns the {page},
    among the agent's own files (config.agent_files_dir), which go with it. The desktop app shows it
    in the chat's Diagram tab (diagram_views.py).

    `description`: written to `file` first, in the agent's task folder: a lead whose turn may change
    no file, in plan mode for example, draws too. `before`: the project as it was, a description or
    the file of one: what differs is marked in `file` and drawn (diagram_delta.py), and a `note` says
    what the Git diff has that the drawing lacks."""
    agent = orch.agent(agent_id)
    if not draws_diagrams(orch, agent):
        raise OrchestratorError("only the lead of a chat with Diagrams on draws one")
    root = _root(orch, agent)
    path = _path(root, file)
    if description is not None:
        _write(root, agent, path, description)
    else:
        description = _described(path, file)
    facts: dict[str, Any] = {}
    note = None
    try:
        if before is not None:
            _own(root, agent, path)
            if isinstance(before, str):
                was = _described(_path(root, before), before)
            else:
                was = before
                _write(root, agent, path.with_name(f"{path.stem}.before.json"), was)
            description = diagram_delta.marked(
                diagram_delta.as_it_was(was), diagram_delta.as_it_is(description)
            )
            description, facts, note = _held_against_git(orch, agent, description)
        config.private_dir()  # made with its mode before anything below it
        page = diagram_views.chat_folder(agent.id) / f"{path.stem}.html"
        engine.draw(description, page)
        if before is not None:
            _write(root, agent, path, description)
        diagram_views.keep(agent, path.stem, str(path.relative_to(root)), description, facts)
    except engine.DiagramsError as exc:
        raise OrchestratorError(str(exc)) from None
    except OSError as exc:
        raise OrchestratorError(f"the diagram can't be saved: {exc.strerror or exc}") from None
    return {"page": str(page), **({"note": note} if note else {})}


def _held_against_git(
    orch: Facade, agent: Agent, description: dict[str, Any]
) -> tuple[dict[str, Any], dict[str, Any], str | None]:
    """(the description with what the Git diff adds, what the app says of it, a note for the lead)."""
    try:
        work = diagram_delta.changed(orch, agent)
    except diagram_delta.Errors as exc:
        return description, {}, diagram_delta.CANT_CHECK.format(exc)
    description, lines, unnamed = diagram_delta.checked(description, work.files)
    note = diagram_delta.told(unnamed) if unnamed else None
    return description, {"lines": lines, "bases": work.bases}, note


def read_description(orch: Facade, agent: Agent, file: str) -> tuple[Path, dict[str, Any]]:
    """The description at `file`, in the directory the agent works in, and its path from there."""
    root = _root(orch, agent)
    path = _path(root, file)
    return path.relative_to(root), _described(path, file)


def _root(orch: Facade, agent: Agent) -> Path:
    """Where the agent's turn works (runner.execute): the folder itself until its workspace is made."""
    project = orch.project(agent.project or "")
    here = project.path if folders.on_checkouts(orch.store, agent, project) else agent.cwd
    return Path(here).resolve()


def _path(root: Path, file: str) -> Path:
    path = (root / file).resolve()
    if not path.is_relative_to(root) or path.suffix != ".json":
        raise OrchestratorError("name a .json file in your working directory")
    return path


def _described(path: Path, file: str) -> dict[str, Any]:
    """The description in the agent's file."""
    try:
        if path.stat().st_size > DESCRIPTION_LIMIT:
            raise OrchestratorError(f"{file} is larger than {DESCRIPTION_LIMIT} bytes")
        description = json.loads(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise OrchestratorError(f"{file} can't be read: {exc.strerror or exc}") from None
    except ValueError as exc:
        raise OrchestratorError(f"{file} is not JSON: {exc}") from None
    if not isinstance(description, dict):
        raise OrchestratorError(f"{file} must hold one JSON object")
    return description


def _own(root: Path, agent: Agent, path: Path) -> None:
    """Only its task folder is written to: it may have no right to change another file."""
    folder = root / ".agents" / "tasks" / agent.id
    if not path.is_relative_to(folder):
        raise OrchestratorError(f"name a file in ./.agents/tasks/{agent.id}/ to have it written")


def _write(root: Path, agent: Agent, path: Path, description: dict[str, Any]) -> None:
    _own(root, agent, path)
    text = json.dumps(description, indent=2, ensure_ascii=False) + "\n"
    if len(text.encode()) > DESCRIPTION_LIMIT:
        raise OrchestratorError(f"the description is larger than {DESCRIPTION_LIMIT} bytes")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    except OSError as exc:
        raise OrchestratorError(f"{path.name} can't be written: {exc.strerror or exc}") from None
