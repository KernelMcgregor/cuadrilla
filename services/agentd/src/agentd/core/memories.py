"""Memory as the owner sees it: list, search, edit, validate and delete entries (memory.py) of
the user location and, given a project, of its project and private locations. The facade binds
these; the dashboard (web/memory_api.py) and the `memory` command call them. And memory as an
agent reads it: memory_read, the MCP tool's, gives the entries of its Memory section in full
(memory_prompt.py).

An entry is named by its scope and id: ids are unique within one location only. A refusal or an
unknown entry is an OrchestratorError.
"""

from __future__ import annotations

import datetime as dt
import json
from typing import Any, Protocol

from .. import memory, memory_prompt
from ..errors import OrchestratorError
from ..memory import Entry, MemoryRefused, Scope
from ..models import Agent, Project


class Facade(Protocol):
    def project(self, name: str) -> Project: ...

    def agent(self, agent_id: str) -> Agent: ...


def memory_list(
    orch: Facade,
    project: str | None = None,
    scope: str | None = None,
    type: str | None = None,
    query: str | None = None,
    all: bool = False,
) -> list[dict[str, Any]]:
    """The entries, user first then project and private, each with its `flags` (memory.flags,
    found across every location, whatever the filters). `query`: a case-insensitive part of
    the title, body or source. Only active entries unless `all`."""
    repo = _repo(orch, project)
    scopes = [Scope.USER] if repo is None else list(Scope)
    if scope is not None:
        wanted = _scope(scope)
        if wanted not in scopes:
            raise OrchestratorError(f"{wanted} memory needs a project (--project)")
    if type is not None and type not in memory.TYPES:
        raise OrchestratorError(f"type {type!r}: use one of {', '.join(memory.TYPES)}")
    today = dt.date.today()
    entries = [entry for each in scopes for entry in memory.read(each, repo)]
    flags = memory.flags(entries, today)
    needle = (query or "").casefold()
    return [
        _row(entry, flags.get((entry.scope, entry.id), []), today)
        for entry in entries
        if (scope is None or entry.scope == scope)
        and (type is None or entry.type == type)
        and (all or entry.active_on(today))
        and needle in f"{entry.title}\n{entry.body}\n{entry.source}".casefold()
    ]


def memory_entry(orch: Facade, project: str | None, scope: str, entry_id: str) -> dict[str, Any]:
    """One entry, with its flags."""
    rows = memory_list(orch, project, scope, all=True)
    row = next((row for row in rows if row["id"] == entry_id), None)
    if row is None:
        raise OrchestratorError(f"no {scope} memory entry {entry_id!r}")
    return row


def memory_edit(
    orch: Facade, project: str | None, scope: str, entry_id: str, changes: dict[str, Any]
) -> dict[str, Any]:
    """Changes title, body, type, paths or expires (an ISO date, or "" or None to clear)."""
    if "expires" in changes and isinstance(changes["expires"], str):
        changes = {**changes, "expires": _date(changes["expires"])}
    return _apply(orch, project, scope, entry_id, memory.edit, changes)


def memory_validate(orch: Facade, project: str | None, scope: str, entry_id: str) -> dict[str, Any]:
    """Marks the entry as still holding: its last_validated becomes today."""
    return _apply(orch, project, scope, entry_id, memory.validate)


def memory_remove(orch: Facade, project: str | None, scope: str, entry_id: str) -> dict[str, Any]:
    """Deletes the entry for good; returns it as it was."""
    return _apply(orch, project, scope, entry_id, memory.remove)


def memory_read(orch: Facade, agent_id: str | None, scope: str, topic: str = "") -> dict[str, Any]:
    """For the agent `agent_id` (None: the interactive session, user memory only): the entries
    of one topic of one scope that its Memory section shows, in full; without `topic`, the
    topics of that scope it has entries in."""
    where = _scope(scope)
    agent = orch.agent(agent_id) if agent_id else None
    repo = orch.project(agent.project).path if agent and agent.project else None
    if repo is None and where is not Scope.USER:
        raise OrchestratorError(f"{where} memory needs a project: you have user memory only")
    if topic and (not memory.TOPIC.match(topic) or topic in memory.RESERVED_TOPICS):
        raise OrchestratorError(f"topic {topic!r}: use {memory.TOPIC_RULE}")
    owned = json.loads(agent.owned_paths) if agent and agent.owned_paths else None
    today = dt.date.today()
    entries = [e for e in memory_prompt.visible(repo, owned, today) if e.scope == where]
    if not topic:
        topics = sorted({e.file.removesuffix(".md") for e in entries})
        return {"scope": where.value, "topics": topics}
    rows = [_row(e, [], today) for e in entries if e.file == f"{topic}.md"]
    return {"scope": where.value, "topic": topic, "entries": rows}


def _apply(
    orch: Facade, project: str | None, scope: str, entry_id: str, action: Any, *args: Any
) -> dict[str, Any]:
    where = _scope(scope)
    try:
        entry = action(where, _repo(orch, project), entry_id, *args)
    except MemoryRefused as exc:
        raise OrchestratorError(str(exc)) from None
    if action is memory.remove:
        return _row(entry, [], dt.date.today())
    return memory_entry(orch, project, where, entry.id)


def _repo(orch: Facade, project: str | None) -> str | None:
    return orch.project(project).path if project else None


def _scope(value: str) -> Scope:
    try:
        return Scope(value)
    except ValueError:
        raise OrchestratorError(
            f"scope {value!r}: use one of {', '.join(s.value for s in Scope)}"
        ) from None


def _date(value: str) -> dt.date | None:
    if not value.strip():
        return None
    try:
        return dt.date.fromisoformat(value.strip())
    except ValueError:
        raise OrchestratorError(f"expires {value!r}: use a date such as 2027-03-01") from None


def _row(entry: Entry, flags: list[str], today: dt.date) -> dict[str, Any]:
    return {
        "scope": entry.scope.value,
        "id": entry.id,
        "file": entry.file,
        "title": entry.title,
        "type": entry.type,
        "body": entry.body,
        "source": entry.source,
        "origin": entry.origin,
        "created": entry.created.isoformat(),
        "last_validated": entry.last_validated.isoformat(),
        "expires": entry.expires.isoformat() if entry.expires else None,
        "paths": entry.paths,
        "global": entry.is_global,
        "status": entry.status,
        "superseded_by": entry.superseded_by,
        "active": entry.active_on(today),
        "flags": flags,
    }
