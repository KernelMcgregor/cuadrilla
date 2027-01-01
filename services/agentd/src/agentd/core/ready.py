"""Ready to test (#678; ADR 0026#ready-to-test-678): the chats whose change waits for the owner to
try it. The desktop app starts the Preview for those whose profile says so (`preview_autostart`),
shows Ready to test, and passes on what the owner says.

A chat is ready when nobody of it is at work and either its work only waits for the owner's OK
(*done means* has `owner`: core/done_means.py asks), or its Preview starts by itself and its work
passed the rest of *done means*. It stops being so with the next turn of any of its agents, with
**Looks good** (`looks_good`), once it is marked done, and when the owner opens its pull request.
"""

from __future__ import annotations

import contextlib
import os
from typing import Any, Protocol

from .. import automation, chat_state, devserver, done_rounds
from ..errors import OrchestratorError
from ..models import Agent, RunStatus
from ..store import Store
from . import access, done_means, git_steps, steps

WENT_ON = "The chat went on: try its work again once it is ready."


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def answer_decision(
        self, decision_id: int, answer: Any, by: str | None = None
    ) -> dict[str, Any]: ...


def ready_to_test(orch: Facade) -> list[dict[str, Any]]:
    """[{chat, project, agent, round, since, preview, commits}]. `agent`: the one the app's
    terminals of the chat's worktree belong to; `round`: the checks that made it ready and `since`
    when they ended, both together a change to try; `preview`: it starts by itself; `commits`:
    `you` or `step`, the profile's."""
    store = orch.store
    found = done_rounds.to_try(store)
    if not found:
        return []
    archived, marks = store.archived(), chat_state.read(store)
    active, settling = store.at_work()
    busy = active | settling
    views = []
    for each in found:
        lead = None if each.chat_id in archived else store.get_agent(each.chat_id)
        if lead is None:
            continue
        mark = marks.get(lead.id)
        asked = each.status == done_rounds.ASKED
        if mark is not None and mark.mark == chat_state.DONE:
            continue
        profile = automation.resolve(store, lead.project, lead.id)
        preview = profile.value(automation.PREVIEW) is True
        if not asked and not (preview and _rests(store, lead)):
            continue
        agents = store.list_agents(lead.project)
        below = access.descendants(agents, lead.id)
        team = [lead, *(agent for agent in agents if agent.id in below)]
        owner = git_steps.tree_of(store, lead)
        if owner is None or any(agent.id in busy for agent in team):
            continue
        views.append(
            {
                "chat": lead.id,
                "project": lead.project,
                "agent": next((a.id for a in team if a.cwd == owner.cwd), owner.id),
                "round": each.id,
                "since": each.ended_at,
                "preview": preview,
                "commits": profile.value(automation.COMMIT),
            }
        )
    return views


def _rests(store: Store, lead: Agent) -> bool:
    """Whether the chat is at rest, outside a workflow, after a turn of its lead that succeeded."""
    if steps.at_rest(store, lead.id) is None:
        return False
    turns = [run for run in store.runs_of(lead.id) if store.meta(run.id).kind != "compact"]
    return bool(turns) and turns[-1].status is RunStatus.DONE


def looks_good(orch: Facade, project_name: str, chat_id: str, round_id: int) -> dict[str, Any]:
    """The owner tried the change of `round_id` and it is right: the OK it was asked for, else
    only the end of Ready to test."""
    if os.environ.get(devserver.TURN_ENV):  # an agent's turn
        raise OrchestratorError("only the owner says whether the work is done")
    entry = next((each for each in ready_to_test(orch) if each["chat"] == chat_id), None)
    found = done_rounds.get(orch.store, round_id)
    if (
        entry is None
        or entry["project"] != project_name
        or entry["round"] != round_id
        or found is None
    ):
        raise OrchestratorError(WENT_ON)
    if found.status == done_rounds.ASKED and found.decision is not None:
        orch.answer_decision(found.decision, done_means.OK)
    elif not done_rounds.tried(orch.store, found):
        raise OrchestratorError(WENT_ON)
    return {"chat_id": chat_id}


def delivered(orch: Facade, lead: Agent) -> None:
    """The owner opened a pull request of the chat's work, which ends the trying. Not in a running
    workflow, whose step the OK would end."""
    entry = next((each for each in ready_to_test(orch) if each["chat"] == lead.id), None)
    found = done_rounds.get(orch.store, entry["round"]) if entry else None
    if entry is None or found is None or found.step_run is not None:
        return
    with contextlib.suppress(OrchestratorError):  # it went on meanwhile: nothing is ready now
        looks_good(orch, entry["project"], lead.id, found.id)
