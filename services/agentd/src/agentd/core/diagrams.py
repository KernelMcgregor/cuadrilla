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
from . import access, availability, diagram_views, folders, grants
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


def draw_diagram(orch: Facade, agent_id: str, file: str) -> dict[str, str]:
    """Draw the description at `file`, in the agent's working directory; returns the {page},
    among the agent's own files (config.agent_files_dir), which go with it. The desktop app shows it
    in the chat's Diagram tab (diagram_views.py)."""
    agent = orch.agent(agent_id)
    if not draws_diagrams(orch, agent):
        raise OrchestratorError("only the lead of a chat with Diagrams on draws one")
    path, description = read_description(orch, agent, file)
    config.private_dir()  # made with its mode before anything below it
    page = diagram_views.chat_folder(agent.id) / f"{path.stem}.html"
    try:
        engine.draw(description, page)
        diagram_views.keep(agent, path.stem, str(path), description)
    except engine.DiagramsError as exc:
        raise OrchestratorError(str(exc)) from None
    except OSError as exc:
        raise OrchestratorError(f"the diagram can't be saved: {exc.strerror or exc}") from None
    return {"page": str(page)}


def read_description(orch: Facade, agent: Agent, file: str) -> tuple[Path, dict[str, Any]]:
    """The description at `file`, in the directory the agent works in, and its path from there."""
    project = orch.project(agent.project) if agent.project else None
    in_folder = project is not None and folders.on_checkouts(orch.store, agent, project)
    root = Path(project.path if project and in_folder else agent.cwd).resolve()
    path = (root / file).resolve()
    if not path.is_relative_to(root) or path.suffix != ".json":
        raise OrchestratorError("name a .json file in your working directory")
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
    return path.relative_to(root), description
