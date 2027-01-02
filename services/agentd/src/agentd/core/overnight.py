"""Overnight mode at work (overnight.py): what the service's tick does while it is on, and once
its time is up.

While it is on, `tick` approves the plan reviews that wait, answers the questions with the
agent's own best guess (overnight.guess) and refuses what an agent asks approval for
(approvals.py) and the changes it would make outside the code (outside_changes.py), and gives the OK that finished work waits for (core/done_means.py; no proof for a
merge), each recorded as overnight mode's answer; gates pass in core/steps.py, which
`tick` drives on through steps.resume. Memory cards, the waits of a step's cap, a failed
step or a workflow's end, and work whose checks failed, stay for the owner. Once its time is up,
`tick` ends it and writes the morning summary, once.
"""

from __future__ import annotations

import sys
from typing import Any, Protocol

from .. import approvals, connections, decisions, outside_changes, overnight, plans, step_runs
from ..errors import OrchestratorError
from ..store import Store
from . import done_means, memories, steps
from .compaction import Launch


class Facade(Protocol):
    """What these functions use of the facade."""

    store: Store

    def answer_decision(
        self, decision_id: int, answer: Any, by: str | None = None
    ) -> dict[str, Any]: ...


def tick(orch: Facade, launch: Launch) -> overnight.Window | None:
    """End overnight mode once its time is up (the window, with its summary; None otherwise),
    else, while it is on, answer what waits. Never raises."""
    store = orch.store
    try:
        window = overnight.open_window(store)
        if window is None:
            return None
        if window.until <= overnight.stamp(overnight.clock()):
            return overnight.close(store, window, window.until)
        steps.resume(store, launch)  # the gates that wait
        waiting = decisions.listing(store)
    except Exception as exc:  # a locked database, say: the next tick tries again
        print(f"overnight mode's tick failed: {exc!r}", file=sys.stderr)
        return None
    for decision in waiting:
        try:
            answer(orch, decision)
        except Exception as exc:  # a plan file gone, say: the owner answers it
            print(f"overnight mode left decision #{decision.id}: {exc!r}", file=sys.stderr)
    return None


def answer(orch: Facade, decision: decisions.Decision) -> bool:
    """Answer one open decision as overnight mode, when it is one it answers: a plan review
    (approved), a request for approval or to change something outside the code (refused) or a
    question (overnight.guess). False when it
    leaves it to the owner."""
    left = (memories.KIND, step_runs.KIND, connections.KIND, *decisions.ACTIONS)
    if decision.kind in left:
        # A memory card; a gate passes in core/steps.py, other waits stay; only the owner signs in,
        # or confirms what changes their own checkouts, pull requests and issues (ADR 0035, ADR 0043).
        return False
    if decision.kind == plans.KIND:
        given: Any = plans.APPROVE
    elif decision.kind == outside_changes.KIND:
        given = outside_changes.CANCEL  # nothing outside the code changes while nobody looks
    elif decision.kind == approvals.KIND:
        given = approvals.DENY  # what agents may do stays as the profile says
    elif decision.kind == done_means.KIND and done_means.asks_for_ok(orch.store, decision):
        given = done_means.OK  # as a gate; what failed waits for the owner
    elif decision.kind is None:
        guesses = [overnight.guess(question) for question in decision.questions]
        given = guesses if len(guesses) > 1 else guesses[0]
    else:
        return False
    try:
        orch.answer_decision(decision.id, given, by=overnight.BY)
    except OrchestratorError as exc:  # answered or gone meanwhile
        print(f"overnight mode left decision #{decision.id}: {exc}", file=sys.stderr)
        return False
    return True


def stop(orch: Facade) -> overnight.Window | None:
    """Turn overnight mode off now: the window ended, with its summary; None when it was off."""
    window = overnight.open_window(orch.store)
    if window is None:
        return None
    now = overnight.stamp(overnight.clock())
    return overnight.close(orch.store, window, min(now, window.until))


def view(orch: Facade) -> dict[str, Any]:
    """Whether overnight mode is on and until when, and the morning summary the owner has not
    put away."""
    on = overnight.current(orch.store)
    last = overnight.unseen(orch.store)
    return {
        "on": on is not None,
        "started_at": on.started_at if on else None,
        "until": on.until if on else None,
        "summary": last.to_dict() if last else None,
    }
