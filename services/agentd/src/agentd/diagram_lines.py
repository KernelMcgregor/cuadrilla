"""When a chat's lead draws by itself, with Diagrams on: the lines its brief says it in
(task_workflow.brief). Its plan, as it is about to hand one over, by the profile's
`plan_diagrams` (automation.py); and what the chat changed, once its work is done.

The lead draws both, with `draw_diagram` (core/diagrams.py): nothing checks that it did, and without
a drawing the app only says that there is none. A chat whose last work is a parallel block has no
turn of its lead's after it, so what it changed is drawn only when asked for."""

from __future__ import annotations

from . import automation, capabilities, diagrams, plan_files, plan_first, step_runs, workflows
from .models import Agent
from .store import Store

PLAN, DELTA = "plan", "delta"  # the names of the two, which the app knows them by
NO_WORK = ("report", "none")  # a workflow with such an end hands over no change


def lines(store: Store, lead: Agent, workflow: workflows.Workflow, dial: str) -> list[str]:
    """`lead`: a chat's, whose turn starts; `workflow`: what the chat runs; `dial`: plan_first's,
    for it now."""
    if diagrams.NAME not in capabilities.resolve(store, lead).on:
        return []
    run = step_runs.latest(store, lead.id)
    folder = f"./.agents/tasks/{lead.id}"
    found = []
    if _plans(store, lead, workflow, run, dial):
        found += _plan_lines(store, lead, folder)
    if _finishes(store, lead, run):
        found.append(
            "- Diagram of what changed: once the work is done and good, if the chat changed a"
            f" file, call `draw_diagram` before your last answer with `file` `{folder}/{DELTA}.json`,"
            " the project as it is now, and `before`, the project as it was. Again when files"
            " changed since."
        )
    return found


def _plan_lines(store: Store, lead: Agent, folder: str) -> list[str]:
    when = automation.resolve(store, lead.project, lead.id, skills=()).plan_diagrams["value"]
    if when == automation.NEVER:
        return ["- Diagram of the plan: none, unless the user asks for one."]
    only = f", if it is large ({plan_first.LARGE_TASK})," if when == automation.LARGE_TASKS else ""
    return [
        f"- Diagram of the plan: before you hand your plan over{only} draw what it changes with"
        f" `draw_diagram`: `file` `{folder}/{PLAN}.json` and the description itself as"
        " `description`, which is allowed while you may change no file. Again when the plan"
        " changes."
    ]


def _plans(
    store: Store,
    lead: Agent,
    workflow: workflows.Workflow,
    run: step_runs.WorkflowRun | None,
    dial: str,
) -> bool:
    """Whether the lead is about to hand a plan over: for its review, or for a gate after it."""
    if lead.plan_state is not None or dial != plan_first.NO:
        return True
    if run is None:  # it writes one without a review
        return plan_files.last(store, lead) is None
    step = step_runs.current(store, run.id) if run.status == step_runs.RUNNING else None
    if step is None or "agent" not in run.definition_of(step) or step.position != 0:
        return False
    after = run.steps[1] if len(run.steps) > 1 else {}
    return "gate" in after and workflows.plans_itself(workflow)


def _finishes(store: Store, lead: Agent, run: step_runs.WorkflowRun | None) -> bool:
    """Whether the chat's work may be done with this turn."""
    if lead.plan_state is not None:
        return False
    if run is None or run.status != step_runs.RUNNING:
        return True
    step = step_runs.current(store, run.id)
    if step is None or "agent" not in run.definition_of(step) or run.end["action"] in NO_WORK:
        return False
    return not any("agent" in each or "parallel" in each for each in run.steps[step.position + 1 :])
