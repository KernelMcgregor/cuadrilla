"""Workflow files as the IDE's editor reads and writes them (workflows.py): every workflow the
lookup finds with its text and fields, and for a project how many of its chats used each, which
of them run one now and its default, the JSON Schema, checking a workflow given as YAML or as
fields, and saving one into the repo's or the user's folder. A built-in workflow is never
written: saving it writes a copy there. The facade binds these; web/workflow_api.py serves them.
"""

from __future__ import annotations

import contextlib
import json
from collections import Counter
from pathlib import Path
from typing import Any, Protocol

from .. import step_runs, task_workflow, workflows
from ..errors import OrchestratorError
from ..models import Agent, Project
from ..store import Store
from . import steps
from .chats import leads

TARGETS = ("repo", "user")  # the folders a workflow may be saved into


class Facade(Protocol):
    store: Store

    def project(self, name: str) -> Project: ...


def workflow_list(orch: Facade, project: str | None) -> dict[str, Any]:
    """{workflows: [name, description, origin, file, text, data], problems: [file, reason],
    targets: the folders a save may go to, uses, running, default}. With a project, `uses`
    counts its chats by workflow name, archived ones included; `running` is its chats whose
    workflow run has not ended, oldest first: {chat, title, workflow, step, place, waiting},
    `step` the id of the step it is on (`end` at the end), `place` as `2 of 3`, `waiting` while
    that step waits on the owner; `default` is the repo's default workflow (null: none, or a
    broken `.agents/config.yaml`). Without a project they are empty and null."""
    path = orch.project(project).path if project else None
    found, problems = workflows.available(path)
    listing: dict[str, Any] = {
        "workflows": [_row(workflow) for workflow in found],
        "problems": [{"file": problem.file, "reason": problem.reason} for problem in problems],
        "targets": list(TARGETS) if path else ["user"],
        "uses": {},
        "running": [],
        "default": None,
    }
    if project and path:
        chats = leads(orch.store, orch.store.list_agents(project))
        listing["uses"] = dict(Counter(lead.workflow or task_workflow.DEFAULT for lead in chats))
        listing["running"] = _running(orch.store, {lead.id: lead for lead in chats})
        with contextlib.suppress(workflows.WorkflowError):
            listing["default"] = workflows.repo_default(path)
    return listing


def _running(store: Store, chats: dict[str, Agent]) -> list[dict[str, Any]]:
    running = []
    for run in step_runs.running(store):
        lead = chats.get(run.chat_id)
        if lead is None:
            continue
        row = step_runs.current(store, run.id)
        running.append(
            {
                "chat": lead.id,
                "title": lead.title or lead.name,
                "workflow": run.workflow,
                "step": row.step if row else None,
                "place": run.place(row) if row else None,
                "waiting": row is not None and row.status == step_runs.WAITING,
            }
        )
    return running


def workflow_schema(orch: Facade) -> dict[str, Any]:
    return json.loads(workflows.schema_path().read_text())


def workflow_check(
    orch: Facade, text: str | None = None, data: dict[str, Any] | None = None
) -> dict[str, Any]:
    """The workflow given as `text` (YAML) or `data` (its fields), in both forms, its first
    mistake as {field, message}, or None, and `refused`: why a chat would not start on it, which
    does not stop a save (steps.unsupported, as in a Git repository: the editor knows no
    folder), or None. Text that is no YAML mapping has no data."""
    text, data = _forms(text, data)
    if data is None:
        error = {"field": "", "message": _parse_error(text)}
        return {"text": text, "data": None, "error": error, "refused": None}
    mistake = workflows.check(data, _stem(data))
    error = None if mistake is None else {"field": mistake[0], "message": mistake[1]}
    refused = None if error else refusal(data)
    return {"text": text, "data": data, "error": error, "refused": refused}


def refusal(data: dict[str, Any]) -> str | None:
    """Why a chat would not start on the valid workflow, or None."""
    workflow = workflows.from_data(data)
    return steps.unsupported(workflow) if workflow.stepped else None


def workflow_save(
    orch: Facade,
    project: str | None,
    to: str,
    text: str | None = None,
    data: dict[str, Any] | None = None,
    replace: bool = False,
) -> dict[str, Any]:
    """Save the workflow into the project's `.agents/workflows/` (`to` repo) or the user's
    (`to` user); `replace` lets it overwrite the file of the same name there. Returns it as
    the listing shows it."""
    if to not in TARGETS:
        raise OrchestratorError(f"save a workflow to repo or user, not {to!r}")
    if to == "repo" and not project:
        raise OrchestratorError("saving to the repo needs a project")
    repo = orch.project(project).path if project else None
    folder = dict(workflows.folders(repo))[to]
    text, data = _forms(text, data)
    if data is None:
        raise OrchestratorError(_parse_error(text))
    try:
        path = workflows.save(folder, data, text, replace=replace)
        return _row(workflows.load(path, to))
    except workflows.WorkflowError as exc:
        raise OrchestratorError(str(exc)) from None


def _row(workflow: workflows.Workflow) -> dict[str, Any]:
    return {
        "name": workflow.name,
        "description": workflow.description,
        "origin": workflow.origin,
        "file": workflow.source,
        "text": Path(workflow.source).read_text(),
        "data": workflow.data,
    }


def _forms(text: Any, data: Any) -> tuple[str, dict[str, Any] | None]:
    """(text, data) from whichever is given; data is None for text that does not parse."""
    if isinstance(text, str):
        try:
            return text, workflows.parse(text)
        except workflows.WorkflowError:
            return text, None
    if isinstance(data, dict):
        return workflows.dump(data), data
    raise OrchestratorError("give the workflow as 'text' (YAML) or as 'data' (an object)")


def _parse_error(text: str) -> str:
    try:
        workflows.parse(text)
    except workflows.WorkflowError as exc:
        return str(exc)
    return "not a workflow"


def _stem(data: dict[str, Any]) -> str:
    """The file name a check assumes: the workflow's own name, so only a save's name counts."""
    name = data.get("name")
    return name if isinstance(name, str) else ""
