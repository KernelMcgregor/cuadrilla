"""Plan first, the dial of the automation profile (automation.PLAN_FIRST; docs/automation.md
#plan-first), read as a chat's work starts: on its first step, or outside a workflow with steps
until its lead has submitted a plan. A workflow that has you approve a plan of its own
(workflows.plans_itself) wins: the chat never plans twice.

- `always`: the agent starts in plan review (plan_files.PLANNING). A program that holds a plan for
  review (Claude Code) runs its turns in plan mode; on any other the brief has it change nothing,
  it gets no file-writing tools, and its answer is the plan.
- `large`: the agent judges the request before it changes a file, says what it chose, and when it
  plans, its answer is the plan.

An answer is a plan once it has every section of plan_guard.SECTIONS (`plan_files.from_answer`, after
the turn). It stays in the chat as the message it is, and waits for the owner in the Inbox as any
plan does. task_workflow.py says which agent is asked, and puts `line` in its brief."""

from __future__ import annotations

from . import automation, plan_files, plan_guard, step_runs, workflows
from .models import Agent
from .store import Store

ALWAYS, LARGE, NO = "always", "large", "no"

SECTIONS = "; ".join(plan_guard.SECTIONS)
ANSWER = (
    "end your turn with the whole plan as your answer, in Markdown with these `##` sections:"
    f" {SECTIONS}. It waits for the user's approval, and their answer starts your next turn"
)
PLAN_MODE = (
    "your plan waits for the user's approval (plan mode). Give it these `##` sections:"
    f" {SECTIONS}. Call ExitPlanMode, then end your turn"
)
BY_ANSWER = (
    f"plan first, and change nothing: no file, and no agent that changes one. To plan, {ANSWER}"
)
LARGE_TASK = "more than one repository, more than about five files, or a schema or an API"
JUDGE = (
    "before you change any file, judge from the request how large the task is, unless you have,"
    " and say in one line whether you plan first and why. Plan first when you expect to change"
    f" {LARGE_TASK}. To plan, change"
    f" nothing and {ANSWER}. For a smaller task, go ahead"
)


def value(store: Store, agent: Agent, chat: Agent, team: workflows.Workflow | None) -> str:
    """The dial for the agent now: ALWAYS or LARGE while its chat's work starts and it has
    submitted no plan, else NO. `agent`: the chat's lead, or a parallel step's agent. `team`: the
    chat's workflow when it runs none with steps."""
    led = step_runs.led_by(store, agent.id)
    if led is not None:
        run, step = led
        if "agent" not in run.definition_of(step) or step.position != 0:
            return NO
        if step_runs.sent_back(step_runs.steps_of(store, run.id), step) is not None:
            return NO
        workflow = run.pinned()
    elif team is not None and agent.id == chat.id:
        workflow = team
    else:
        return NO
    # The plan gate of a team is plan mode: on a program without it, that gate does not hold.
    if workflows.plans_itself(workflow) and (workflow.stepped or plan_files.holds(agent.provider)):
        return NO
    if plan_files.last(store, agent) is not None:
        return NO
    # No skill sets this dial, so none is read.
    return automation.resolve(store, chat.project, chat.id, skills=()).value(automation.PLAN_FIRST)


def line(store: Store, agent: Agent, dial: str) -> str | None:
    """What the agent's brief says of its plan, without the full stop; None: nothing."""
    if agent.plan_state is not None:
        return PLAN_MODE if plan_files.holds(agent.provider) else BY_ANSWER
    if (path := plan_files.last(store, agent)) is not None:
        return f"the user approved your plan, `{path}`: carry it out"
    return JUDGE if dial == LARGE else None
