"""Read and change the automation profiles (automation.py): the owner's defaults, a project's,
a chat's. The facade binds automation_profile and set_automation_profile."""

from __future__ import annotations

from typing import Any, Protocol

from .. import automation
from ..errors import OrchestratorError
from ..models import Project
from ..store import Store
from . import chats


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def project(self, name: str) -> Project: ...


def _check(orch: Facade, project: str | None, chat_id: str | None) -> tuple[str | None, str | None]:
    """The level named, once it exists: (project, chat id)."""
    if chat_id and not project:
        raise OrchestratorError("name the chat's project")
    name = orch.project(project).name if project else None
    if name and chat_id:
        chats.chat_lead(orch, name, chat_id)
    return name, chat_id or None


def automation_profile(
    orch: Facade,
    project: str | None = None,
    chat_id: str | None = None,
    preset: str | None = None,
) -> dict[str, Any]:
    """The effective profile (automation.Profile) of the chat, of the project, or, with
    neither, of the owner's defaults: {level, preset, based_on, dials: {dial: {value, source,
    skill?}}, merge_branches: {value, source},
    plan_diagrams: {value, source}, conflicts: [automation.Conflict], own: {preset,
    dials, merge_branches, plan_diagrams}, presets}.
    `level`: `defaults`, `project` or `chat`; `own`: what was chosen at that level alone;
    `presets`: each preset's dials. `preset`: the profile of a chat not started yet, as if it
    started on this one in the project."""
    project, chat_id = _check(orch, project, chat_id)
    if preset is not None and (project is None or chat_id):
        raise OrchestratorError("'preset' is for a new chat: name its project, and no chat")
    try:
        profile = automation.resolve(orch.store, project, chat_id, preset=preset)
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None
    chat = chat_id or preset is not None
    level = automation.CHAT if chat else automation.PROJECT if project else automation.DEFAULTS
    own = (
        automation.own(orch.store, project, chat_id) if preset is None else automation.Level(preset)
    )
    return {
        "level": level,
        **profile.to_dict(),
        "own": own.to_dict(),
        "presets": automation.PRESETS,
    }


def set_automation_profile(
    orch: Facade,
    project: str | None = None,
    chat_id: str | None = None,
    *,
    profile_wins: dict[str, Any] | None = None,
    **changes: Any,
) -> dict[str, Any]:
    """Change the profile at one level (automation.change: `preset`, `dials`,
    `merge_branches`, `plan_diagrams`), or whether a project's wins over a skill (`profile_wins`: {dial, file,
    on}); returns the effective one, as automation_profile does."""
    project, chat_id = _check(orch, project, chat_id)
    try:
        if profile_wins is not None:
            if project is None or chat_id:
                raise ValueError("a skill is overruled for a project")
            dial, file, on = (profile_wins.get(key) for key in ("dial", "file", "on"))
            if not (isinstance(dial, str) and isinstance(file, str) and isinstance(on, bool)):
                raise ValueError("profile_wins needs a dial, a file, and on: true or false")
            automation.overrule(orch.store, project, dial, file, on)
        if changes:
            automation.change(orch.store, project, chat_id, **changes)
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None
    return automation_profile(orch, project, chat_id)
