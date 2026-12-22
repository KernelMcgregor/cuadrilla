"""The step runner: a chat's workflow with steps, run one step at a time (docs/workflows.md
#running, ADR 0016). The record is step_runs.py's.

The chat's lead is the chat's one agent from start to end. Each agent step seats it again
(`seat`): the step's role, written as the task's `lead` role with the lead's tools, on the
step's program with its model and effort, in a new session. So the owner's messages always
reach the current step's lead, and steps hand over through files in the task folder, never
through a transcript. The step's job, the chat's task and what earlier steps handed over are
in the lead's brief (task_workflow.brief), so any turn of the step, a retry included, has them.

`drive` moves a chat's run on, and does nothing twice: every write is a compare-and-set, so a
runner ending a turn and a sweep (`resume`) may drive the same chat at once. It runs:
- after every run of the chat ends (`run_ended`, from core/lifecycle.run_ended, after the
  notifications, so a sub-agent's result has reached the lead first);
- from the chat list (`resume`), for what a crash or a sleep left between two writes: a step
  written but not started, a step done but the next one not written, a turn queued but never
  launched. These wait GRACE_SECONDS, so that they never race the process that is writing.

A step is done when its team is idle, the owner has nothing open from it, and its lead's last
turn succeeded with what the step declares: one of its `results` (given with the step_result
tool, as data) and its `output` file. Missing either, the lead is asked once more. A failed
turn is retried once. A cap, a second failure or a second miss put the chat in Waiting on you
with a decision of kind step_runs.KIND: Retry starts the step again, Stop ends the run.

What #413 (gates, loops, parallel steps), #414 (sub-agents) and #415 (rules, endings) bring
is refused when a chat starts (`unsupported`), never met half-way through a run.
"""

from __future__ import annotations

import os
import sys
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .. import decisions, roles, step_runs, task_workflow, workflows
from ..models import Agent, RunStatus
from ..step_runs import StepRun, WorkflowRun
from ..store import Store
from ..textfmt import fit_line
from . import access, memories
from .compaction import Launch

GRACE_SECONDS = 60  # before a sweep takes over what another process may be writing
RETRY, STOP = "Retry the step", "Stop the workflow"
RULES = ("checks_pass", "no_new_dependencies", "command", "max_changed_lines", "allowed_paths")


class StepError(ValueError):
    """A request about a step that cannot be met; the message says why."""


# -- what a chat can run --------------------------------------------------------------------


def unsupported(workflow: workflows.Workflow) -> str | None:
    """Why a chat cannot run the workflow yet, or None. Checked when the chat starts, so no
    run stops half-way at a block the runner does not have."""
    what = None
    for step in workflow.steps:
        where = f"step '{step['id']}'"
        agent = step.get("agent") or {}
        if "gate" in step:
            what = f"a gate ({where})"
        elif "parallel" in step:
            what = f"parallel steps ({where})"
        elif "loop" in step:
            what = f"a loop ({where})"
        elif "sub_agents" in agent:
            what = f"sub-agents ({where})"
        elif "read_only" in agent or "owns" in agent:
            what = f"a read-only step or owned paths ({where})"
        elif "branch" in step and any(
            _rule(condition) for case in step["branch"]["cases"] for condition in _all(case["when"])
        ):
            what = f"a rule in a branch ({where})"
        if what:
            break
    else:
        end = workflow.end
        if end.get("action") != "none":
            what = f"an end that does more than finish (action: {end.get('action')})"
        elif "when" in end:
            what = "conditions on its end"
    if what is None:
        return None
    return f"the workflow '{workflow.name}' has {what}, which a chat cannot run yet"


def _all(conditions: Any) -> list[Any]:
    return conditions if isinstance(conditions, list) else [conditions]


def _rule(condition: Any) -> bool:
    return condition in RULES or (isinstance(condition, dict) and "step" not in condition)


# -- starting -------------------------------------------------------------------------------


def begin(store: Store, lead: Agent, workflow: workflows.Workflow, task: str) -> StepRun:
    """Record the chat's run of `workflow`, pinned, and seat its lead for the first step; the
    owner's first message, sent next, starts it (`started`). Raises StepError."""
    run = step_runs.start(store, lead.id, workflow, task, lead.provider, lead.model, lead.effort)
    step = step_runs.current(store, run.id)
    assert step is not None
    seat(store, run, step, lead)
    return step


def started(store: Store, step: StepRun, run_id: int) -> None:
    """The owner's first message, run `run_id`, started the step."""
    step_runs.started(store, step, run_id)


def _role(store: Store, run: WorkflowRun, step: StepRun, lead: Agent) -> tuple[roles.Role, dict]:
    """The step's role and what the workflow and the step change in it (its `roles` entry, the
    step's tools). Raises StepError."""
    agent = run.steps[step.position]["agent"]
    project = store.get_project(lead.project) if lead.project else None
    project_path = project.path if project else None
    name = agent.get("role") or workflows.LEAD
    overrides = run.pinned().roles
    try:
        try:
            base = roles.load(name, project_path)
        except KeyError:
            if name not in overrides:  # a role only the workflow names is a worker
                raise
            base = roles.load(task_workflow.BASE_ROLE, project_path)
    except (KeyError, roles.RoleFileError) as exc:
        raise StepError(f"step '{step.step}': {exc.args[0]}") from None
    spec = {**overrides.get(name, {}), **{k: agent[k] for k in ("tools",) if k in agent}}
    return base, spec


def seat(store: Store, run: WorkflowRun, step: StepRun, lead: Agent) -> None:
    """Make the chat's lead the step's: on the step's program, with its model and effort, in a
    new session (its role file is written when its turn starts: `write_role`). A step that
    names no program takes its role's, else the chat's; on the chat's program it keeps the
    model and effort the chat started with, unless the workflow or the step set them. Raises
    StepError."""
    agent = run.steps[step.position]["agent"]
    base, spec = _role(store, run, step, lead)
    provider = agent.get("program") or base.provider or run.provider
    same = provider == run.provider
    model = agent.get("model") or (run.model if same and "model" not in spec else None)
    effort = agent.get("effort") or (run.effort if same and "effort" not in spec else None)
    store.reseat(lead.id, provider, model, effort)


def write_role(store: Store, lead: Agent) -> bool:
    """On a turn of a chat's lead in a running step (runner.task_roles, once its worktree
    exists): write the step's role as the task's `lead` role (task_workflow.render), a lead's
    whatever the role is, so that it keeps the chat. Whether the file changed. Raises
    StepError."""
    run = step_runs.latest(store, lead.id)
    step = step_runs.current(store, run.id) if run and run.status == step_runs.RUNNING else None
    if run is None or step is None or "agent" not in run.steps[step.position]:
        return False
    base, spec = _role(store, run, step, lead)
    text = task_workflow.render(replace(base, lead=True), spec, run.workflow)
    folder = task_workflow.task_dir(lead) / "roles"
    path = folder / f"{workflows.LEAD}.md"
    try:
        if path.read_text(encoding="utf-8") == text:
            return False
    except OSError:
        pass
    folder.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return True


def check(workflow: workflows.Workflow, project_path: str | None) -> None:
    """Refuse, before a chat starts, a workflow it cannot run: a block the runner does not have
    yet (`unsupported`), or a step whose role does not load. Raises StepError."""
    if why := unsupported(workflow):
        raise StepError(why)
    for step in workflow.steps:
        name = (step.get("agent") or {}).get("role")
        if name is None or name in workflow.roles:
            continue
        try:
            roles.load(name, project_path)
        except (KeyError, roles.RoleFileError) as exc:
            raise StepError(
                f"the workflow '{workflow.name}', step '{step['id']}': {exc.args[0]}"
            ) from None


# -- moving on ------------------------------------------------------------------------------


def run_ended(store: Store, agent_id: str, launch: Launch) -> None:
    """After a run of the agent's chat ended (core/lifecycle.run_ended): move the chat on."""
    with store.connection() as conn:
        found = step_runs.chat_of(conn, agent_id)
    if found:
        drive(store, found, launch)


def resume(store: Store, launch: Launch) -> None:
    """Move on every run that has not ended: what a crash or a sleep left between two writes
    (the chat list calls it). A failure is printed; it never raises."""
    for run in step_runs.running(store):
        try:
            drive(store, run.chat_id, launch, sweep=True)
        except Exception as exc:
            print(f"resuming the workflow of {run.chat_id} failed: {exc!r}", file=sys.stderr)


def drive(store: Store, chat_id: str, launch: Launch, sweep: bool = False) -> None:
    """Move the chat's run on as far as it can go now (module doc). `sweep`: from `resume`,
    which leaves alone what may still be in another process's hands."""
    run = step_runs.latest(store, chat_id)
    lead = store.get_agent(chat_id)
    if run is None or run.status != step_runs.RUNNING or lead is None:
        return
    step = step_runs.current(store, run.id)
    if step is None:
        return
    if step.status == step_runs.DONE:
        if not sweep or _older(step.ended_at, GRACE_SECONDS):
            _advance(store, run, step, lead, launch)
        return
    if step.status != step_runs.RUNNING:
        return  # it waits on the owner, or was stopped
    turns = step_runs.turns(store, lead.id, step)
    if not turns:
        if not sweep or _older(step.started_at, GRACE_SECONDS):
            _queue(store, run, step, lead, launch, _start_prompt(run, step))
        return
    last = turns[-1]
    if last.status is RunStatus.WAITING and last.pid is None:
        # Queued, never launched: one sweep claims it and launches it.
        if (
            sweep
            and _older(last.created_at, GRACE_SECONDS)
            and step_runs.claim_launch(store, last.id, os.getpid())
            and (fresh := store.get_run(last.id)) is not None
        ):
            launch(fresh)
        return
    capped = cap_reached(store, run, step, lead, _ended(turns))
    if _busy(store, lead):
        if capped:  # its agents finish the turns they are in; no next step starts
            _wait(store, run, step, lead, capped)
        return
    if last.status is RunStatus.FAILED:
        if capped:
            _wait(store, run, step, lead, capped)
        elif _claim(store, step, "retried"):
            _queue_own(store, step, lead, launch, last.prompt)
        else:
            _wait(store, run, step, lead, f"Step `{step.step}` failed twice: {last.error}")
        return
    if last.status is not RunStatus.DONE:  # stopped by the owner: their next message goes on
        if capped:
            _wait(store, run, step, lead, capped)
        return
    missing = _missing(store, run, step, lead)
    if not missing:
        if step_runs.finish(store, step):
            done = step_runs.get_step(store, step.id)
            assert done is not None
            _advance(store, run, done, lead, launch)
    elif capped:
        _wait(store, run, step, lead, f"{capped}, without {missing}")
    elif _claim(store, step, "nudged"):
        _queue_own(store, step, lead, launch, _nudge_prompt(run, step, missing))
    else:
        _wait(store, run, step, lead, f"Step `{step.step}` ended without {missing}")


def _advance(store: Store, run: WorkflowRun, step: StepRun, lead: Agent, launch: Launch) -> None:
    """After `step` is done: write the next agent step's row and start it, or end the run."""
    position = next_position(run, step.position, step_runs.steps_of(store, run.id))
    if position is None:
        step_runs.end_run(store, run, step_runs.DONE)
        return
    if not step_runs.add_step(store, run, step, position):
        return  # another process wrote it
    following = step_runs.current(store, run.id)
    assert following is not None
    try:
        seat(store, run, following, lead)
    except StepError as exc:
        _wait(store, run, following, lead, str(exc))
        return
    _queue(store, run, following, lead, launch, _start_prompt(run, following))


def next_position(run: WorkflowRun, after: int, done: list[StepRun]) -> int | None:
    """The agent step that follows position `after`, through the branches on the way; None:
    the end."""
    steps = run.steps
    position = after + 1
    while position < len(steps):
        branch = steps[position].get("branch")
        if branch is None:
            return position
        target = next(
            (case["go_to"] for case in branch["cases"] if _holds(case["when"], done)),
            branch.get("otherwise"),
        )
        if target is None:
            position += 1
        elif target == workflows.END:
            return None
        else:
            position = next(n for n, other in enumerate(steps) if other["id"] == target)
    return None


def _holds(conditions: Any, done: list[StepRun]) -> bool:
    """Whether every condition holds: each a step's latest result (unsupported refuses
    rules)."""
    latest = {row.step: row.result for row in done if row.status == step_runs.DONE}
    return all(
        isinstance(c, dict) and latest.get(c.get("step")) == c.get("result")
        for c in _all(conditions)
    )


# -- the state of a step --------------------------------------------------------------------


def _busy(store: Store, lead: Agent) -> bool:
    """Whether a turn of the chat's team is queued or running, or one of its agents waits on
    the owner (memory cards aside: those wait on nothing)."""
    team = team_ids(store, lead)
    if any(run.agent_id in team for run in store.active_runs()):
        return True
    return any(
        decision.agent_id in team and decision.kind != memories.KIND
        for decision in decisions.listing(store)
    )


def team_ids(store: Store, lead: Agent) -> list[str]:
    """The chat's lead and every agent below it."""
    agents = store.list_agents(lead.project)
    return [lead.id, *sorted(access.descendants(agents, lead.id))]


def _missing(store: Store, run: WorkflowRun, step: StepRun, lead: Agent) -> str | None:
    """What the step declares and has not handed over, in words; None: nothing."""
    definition = run.steps[step.position]
    missing = []
    if definition.get("results") and step.result is None:
        missing.append(f"a result ({', '.join(definition['results'])}) given with step_result")
    output = definition.get("output")
    if output and not (task_folder(store, lead) / output).is_file():
        missing.append(f"its output `{output}`")
    return " and ".join(missing) or None


def task_folder(store: Store, lead: Agent) -> Path:
    """The chat's task folder, where steps hand over their files."""
    return task_workflow.task_dir(lead)


def cap_reached(
    store: Store, run: WorkflowRun, step: StepRun, lead: Agent, turns: int | None = None
) -> str | None:
    """Which of the step's caps it has reached, in words; None: none (or it has none).
    `turns`: how many turns of its lead have ended, when the caller has counted them."""
    caps = run.steps[step.position].get("caps") or {}
    if "turns" in caps:
        taken = turns if turns is not None else _ended(step_runs.turns(store, lead.id, step))
        if taken >= caps["turns"]:
            return f"Step `{step.step}` reached its cap of {caps['turns']} turns"
    if "minutes" in caps and minutes_left(step, caps["minutes"]) <= 0:
        return f"Step `{step.step}` reached its cap of {caps['minutes']} minutes"
    if "cost_usd" in caps:
        spent = step_runs.spent(store, team_ids(store, lead), step)
        if spent >= caps["cost_usd"]:
            return (
                f"Step `{step.step}` reached its cap of ${caps['cost_usd']:g} (spent ${spent:.2f})"
            )
    return None


def _ended(turns: list[step_runs.Turn]) -> int:
    """How many of the turns have ended (a turn cap counts those)."""
    return sum(1 for turn in turns if not turn.status.active)


def minutes_left(step: StepRun, minutes: int) -> float:
    started = datetime.fromisoformat(step.started_at)
    return minutes - (datetime.now(UTC) - started).total_seconds() / 60


def deadline(store: Store, agent: Agent) -> tuple[float, str] | None:
    """For a turn of a chat's team in a step with a time cap: the seconds the step has left,
    and the cap in words (the runner stops the turn then). None: no time cap holds it."""
    with store.connection() as conn:
        chat = step_runs.chat_of(conn, agent.id)
    run = step_runs.latest(store, chat) if chat else None
    if run is None or run.status != step_runs.RUNNING:
        return None
    step = step_runs.current(store, run.id)
    if step is None or step.status != step_runs.RUNNING:
        return None
    minutes = (run.steps[step.position].get("caps") or {}).get("minutes")
    if minutes is None:
        return None
    return minutes_left(
        step, minutes
    ) * 60, f"step `{step.step}` reached its cap of {minutes} minutes"


def _older(stamp: str | None, seconds: float) -> bool:
    if stamp is None:
        return True
    return (datetime.now(UTC) - datetime.fromisoformat(stamp)).total_seconds() >= seconds


def _claim(store: Store, step: StepRun, column: str) -> bool:
    with store.transaction() as conn:
        return step_runs.claim(conn, step, column)


# -- queueing turns -------------------------------------------------------------------------


def _start_prompt(run: WorkflowRun, step: StepRun) -> str:
    if step.position == 0:
        return run.task  # the owner's first message, which a crash kept from being queued
    return (
        f"Step `{step.step}` ({_place(run, step)}) of the workflow `{run.workflow}` starts:"
        " do it as your brief says."
    )


def _nudge_prompt(run: WorkflowRun, step: StepRun, missing: str) -> str:
    return (
        f"Step `{step.step}` of the workflow `{run.workflow}` is not done: it still needs"
        f" {missing}. Hand it over, then end your turn."
    )


def _place(run: WorkflowRun, step: StepRun) -> str:
    agents = [s for s in run.steps if "agent" in s]
    number = next(n for n, s in enumerate(agents, 1) if s["id"] == step.step)
    return f"{number} of {len(agents)}"


def _queue(
    store: Store, run: WorkflowRun, step: StepRun, lead: Agent, launch: Launch, prompt: str
) -> None:
    """Queue the step's start, unless it has one, and launch it."""
    with store.transaction() as conn:
        queued = step_runs.queue(
            conn, step, lead.id, lambda: store.insert_run(conn, lead.id, prompt)
        )
    if queued is not None:
        _launch(store, queued, launch)


def _queue_own(store: Store, step: StepRun, lead: Agent, launch: Launch, prompt: str) -> None:
    """Queue a turn of the step's lead (a retry, a nudge), shown as cuadrilla's, and launch it."""
    with store.transaction() as conn:
        run_id = store.insert_run(conn, lead.id, prompt)
        step_runs.mark_own(conn, step, run_id)
    _launch(store, run_id, launch)


def _launch(store: Store, run_id: int, launch: Launch) -> None:
    """Launch the queued run; one that fails to launch stays queued for `resume`."""
    run = store.get_run(run_id)
    if run is None:
        return
    try:
        launch(run)
    except Exception as exc:
        print(f"launching run {run_id} failed: {exc!r}", file=sys.stderr)


# -- waiting on the owner -------------------------------------------------------------------


def _wait(store: Store, run: WorkflowRun, step: StepRun, lead: Agent, why: str) -> None:
    """Put the chat in Waiting on you: a decision with Retry and Stop, once."""
    if not step_runs.hold(store, step):
        return
    question = fit_line(
        f"{why.rstrip('. ')}. Retry the step from its start, or stop the workflow?", 480
    )
    try:
        asked = decisions.record(store, lead, question, [RETRY, STOP], None, kind=step_runs.KIND)
    except Exception:
        step_runs.release(store, step)
        raise
    step_runs.wait(store, step, asked.id, why)


def prepare(
    store: Store, decision: decisions.Decision, agent: Agent, given: Any
) -> tuple[str, decisions.Delivery]:
    """The owner's answer to a step that waits on them (decisions.answer's `prepare`): Retry
    seats the step's lead again and starts the step from its start; Stop ends the run, and the
    chat goes on as an ordinary conversation. Raises ValueError."""
    chosen = decisions.choose(decision.options, given)
    if chosen not in (RETRY, STOP):
        raise ValueError(f"decision #{decision.id} takes '{RETRY}' or '{STOP}'")
    step = step_runs.by_decision(store, decision.id)
    run = step_runs.get_run(store, step.workflow_run) if step else None
    if step is None or run is None or step.status != step_runs.WAITING:
        raise ValueError(f"decision #{decision.id}: the step no longer waits")
    if chosen == RETRY:

        def retry() -> None:
            with store.transaction() as conn:
                step_runs.again(conn, step)
            seat(store, run, step, agent)

        message = (
            f"Decision #{decision.id} — the owner chose: {RETRY}.\n"
            f"Start step `{step.step}` again, as your brief says."
        )
        return chosen, decisions.Delivery(message, retry)

    def stop() -> None:
        with store.transaction() as conn:
            step_runs.stop(conn, step)

    message = (
        f"Decision #{decision.id} — the owner chose: {STOP}.\n"
        f"The workflow `{run.workflow}` stopped at step `{step.step}`. Tell the owner where the"
        " work stands, then go on as they ask."
    )
    return chosen, decisions.Delivery(message, stop)


# -- results --------------------------------------------------------------------------------


def give_result(store: Store, agent: Agent, result: str) -> dict[str, Any]:
    """Record the result the current step's lead gives (the step_result tool). Raises
    StepError for an agent that leads no step, a step that declares no results, or a result
    it does not declare."""
    run = step_runs.latest(store, agent.id)
    step = step_runs.current(store, run.id) if run and run.status == step_runs.RUNNING else None
    if run is None or step is None or step.status != step_runs.RUNNING:
        raise StepError("you lead no step of a workflow: there is no result to give")
    declared = run.steps[step.position].get("results") or []
    if not declared:
        raise StepError(f"step '{step.step}' declares no results: just end your turn")
    if result not in declared:
        raise StepError(f"step '{step.step}' takes one of: {', '.join(declared)}")
    step_runs.set_result(store, step, result)
    return {"step": step.step, "result": result}


def results_of(store: Store, agent: Agent) -> list[str]:
    """The results the agent's current step declares; [] when it leads none or none are."""
    run = step_runs.latest(store, agent.id)
    step = step_runs.current(store, run.id) if run and run.status == step_runs.RUNNING else None
    if run is None or step is None:
        return []
    return list(run.steps[step.position].get("results") or [])
