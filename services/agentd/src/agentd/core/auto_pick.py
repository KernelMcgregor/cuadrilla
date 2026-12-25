"""Auto: a new chat that names no workflow, in a project whose `.agents/config.yaml` names none,
runs the one its lead picks (docs/workflows.md#auto). The record is workflow_picks.py's.

The chat is created without a workflow and without plan mode (core/dispatch.py), and the
owner's first message starts a pick turn: the lead's brief lists the workflows the chat can run
(`choices`) and asks it to pick one with the pick_workflow tool (`pick`), say which and why, and
do nothing else. No role of a workflow is written and no agent started before the pick.

Once that turn has ended and the lead is idle (`run_ended`), the chat records the workflow, notes
the pick and why, and begins its run (steps.begin): the first step starts in a new session with
the owner's first message, as it would in a chat that named the workflow. A turn that picked
nothing, or a pick that no longer runs, runs `default`, and the note says why. A run that cannot
begin at all leaves the chat as one of `default`'s team, with a note asking for the message
again. A turn the owner stopped leaves the chat picking: their next message is a pick turn too.
What a crash leaves between the turn's end and the run's start, a start claimed included, is
picked up by the chat list (`resume`).
"""

from __future__ import annotations

import sys

from .. import record, settings, step_runs, task_workflow, workflow_picks, workflows
from ..errors import OrchestratorError
from ..models import Agent, RunStatus
from ..store import Store
from ..textfmt import fit_line
from . import dispatch, steps
from .compaction import Launch

TOOL = "pick_workflow"
WHY_CHARS = 300  # of the lead's reason, in the chat's note


def _project_of(store: Store, lead: Agent) -> tuple[str | None, bool]:
    project = store.get_project(lead.project) if lead.project else None
    return (project.path, steps.compares(project)) if project else (None, True)


def runnable(store: Store, lead: Agent, name: str) -> workflows.Workflow:
    """The workflow `name`, if the chat can run it: it loads, has steps the step runner can
    run here, and runs no Fable that the owner has not agreed to (dispatch.fable_refusal).
    Raises WorkflowError."""
    path, with_git = _project_of(store, lead)
    found = workflows.find(name, path)
    if not found.stepped:
        raise workflows.WorkflowError(f"the workflow '{name}' has no steps for a chat to run")
    try:
        steps.check(found, path, with_git)
    except steps.StepError as exc:
        raise workflows.WorkflowError(str(exc)) from None
    if lead.provider == settings.WORKFLOW_PROVIDER and (
        refused := dispatch.fable_refusal(store, found)
    ):
        raise workflows.WorkflowError(refused)
    return found


def choices(store: Store, lead: Agent) -> list[workflows.Workflow]:
    """The workflows the chat can run, by name: the repo's, the owner's and the built-ins."""
    path, _ = _project_of(store, lead)
    found, _problems = workflows.available(path)
    usable = []
    for workflow in found:
        try:
            usable.append(runnable(store, lead, workflow.name))
        except workflows.WorkflowError:
            continue
    return usable


def brief(store: Store, lead: Agent) -> str:
    """The `## Workflow` section of the pick turn."""
    listed = "\n".join(
        f"- `{workflow.name}`: {' '.join(workflow.description.split())}"
        for workflow in choices(store, lead)
    )
    return (
        "## Workflow: Auto\n"
        "This chat names no workflow, so you pick the one it runs, from these, by what the"
        " user's message asks for:\n"
        f"{listed}\n"
        f"- This turn: call {TOOL} with the workflow's name and why, in a sentence, then end"
        " your turn with a short reply that tells the user which workflow you picked and why."
        " Do nothing else in this turn: no plan, no questions, no agents, no changes. Once it"
        " ends, the workflow's first step starts in a new session, with the user's message."
        f" If none fits well, pick `{task_workflow.DEFAULT}`."
    )


def pick(store: Store, lead: Agent, name: str, why: str) -> dict[str, str]:
    """The pick_workflow tool: record the lead's pick. Raises OrchestratorError for a chat that
    picks nothing, or a workflow it cannot run (with the ones it can)."""
    if not workflow_picks.picking(store, lead.id):
        raise OrchestratorError("this chat picks no workflow: it has one")
    why = " ".join(str(why or "").split())
    if not why:
        raise OrchestratorError("say why you picked it, in a sentence")
    try:
        runnable(store, lead, name)
    except workflows.WorkflowError as exc:
        names = ", ".join(w.name for w in choices(store, lead)) or "none"
        raise OrchestratorError(f"{exc} (the chat can run: {names})") from None
    if not workflow_picks.choose(store, lead.id, name, why):
        raise OrchestratorError("this chat picks no workflow: it has one")
    return {
        "workflow": name,
        "next": "tell the user which workflow you picked and why, then end your turn: its"
        " first step starts once this turn ends",
    }


def run_ended(store: Store, agent_id: str, launch: Launch, sweep: bool = False) -> None:
    """After a run of the agent ended (core/lifecycle.run_ended): begin the run of a chat on Auto
    whose pick turn is over. `sweep`: from `resume`, which also takes over a start that a
    process left half done (workflow_picks.stale)."""
    found = workflow_picks.get(store, agent_id)
    if found is None or found.status == workflow_picks.STARTED:
        return
    if found.status == workflow_picks.STARTING and not (
        sweep and workflow_picks.stale(found, steps.GRACE_SECONDS)
    ):
        return  # another process is starting it
    lead = store.get_agent(agent_id)
    if lead is None or store.active_runs(agent_id):
        return  # a message that came meanwhile is a pick turn too
    last = store.last_run(agent_id)
    if last is None or last.status is RunStatus.STOPPED:
        return  # not started yet, or stopped by the owner: their next message picks
    start(store, lead, found, launch)


def start(store: Store, lead: Agent, found: workflow_picks.Pick, launch: Launch) -> None:
    """Begin the run of the picked workflow (else `default`), record it on the chat and note it.
    A run that cannot begin leaves the chat without a workflow, its next message a turn of
    `default`'s team, and the note says so. A run a dead process began is taken up."""
    if not workflow_picks.claim(store, found):
        return
    run = step_runs.latest(store, lead.id)
    if run is None:
        note, workflow = _workflow(store, lead, found)
        if workflow is None:
            _give_up(store, lead, note)
            return
        task = next((r.prompt for r in store.runs_of(lead.id)), "")  # the owner's first message
        try:
            steps.begin(store, lead, workflow, task)
        except steps.StepError as exc:
            _give_up(store, lead, f"{note} Its run could not start: {exc}")
            return
        name = workflow.name
    else:  # begun by a process that died before it was recorded
        name, note = run.workflow, f"Auto picked `{run.workflow}`."
    store.set_workflow(lead.id, name)
    workflow_picks.done(store, lead.id)
    _note(store, lead, note)
    steps.drive(store, lead.id, launch)


def _workflow(
    store: Store, lead: Agent, found: workflow_picks.Pick
) -> tuple[str, workflows.Workflow | None]:
    """The note of the pick and the workflow to run: the picked one, else `default`."""
    if found.workflow:
        try:
            workflow = runnable(store, lead, found.workflow)
            return (
                f"Auto picked `{found.workflow}`: {fit_line(found.why or '', WHY_CHARS)}",
                workflow,
            )
        except workflows.WorkflowError as exc:
            note = (
                f"Auto picked `{found.workflow}`, which cannot run now ({exc}): running `default`."
            )
    else:
        note = f"Auto: the lead picked no workflow, so this chat runs `{task_workflow.DEFAULT}`."
    try:
        return note, runnable(store, lead, task_workflow.DEFAULT)
    except workflows.WorkflowError as exc:
        return f"{note} It cannot run either: {exc}", None


def _give_up(store: Store, lead: Agent, note: str) -> None:
    workflow_picks.done(store, lead.id)
    _note(store, lead, f"{note} Send your message again: the chat runs it as `default`'s team.")


def resume(store: Store, launch: Launch) -> None:
    """Begin the run of every chat whose pick turn ended but whose run a crash kept from
    beginning (the chat list calls it). A failure is printed; it never raises."""
    for found in workflow_picks.unstarted(store):
        try:
            run_ended(store, found.chat_id, launch, sweep=True)
        except Exception as exc:
            print(f"starting the workflow {found.chat_id} picked failed: {exc!r}", file=sys.stderr)


def _note(store: Store, lead: Agent, text: str) -> None:
    with store.connection() as conn:
        record.chat_note(conn, lead.id, text)
