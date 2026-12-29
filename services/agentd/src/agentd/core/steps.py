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
- after the owner answers what a step, a gate or a loop waited for (`answered`), and after a
  process judged a done step by a command (core/step_check.py);
- from the chat list (`resume`), for what a crash or a sleep left between two writes: a step
  written but not started, a step done but the next one not written, a turn queued but never
  launched. These wait GRACE_SECONDS, so that they never race the process that is writing.

A step is done when its team is idle, the owner has nothing open from it, its lead's last turn
succeeded with what the step declares: one of its `results` (given with the step_result
tool, as data) and its `output` file, no plan of it is still to be approved (plan_first.py), and
its work passes what *done* means in the chat's profile (core/done_means.py). Missing any, the
lead is asked once more. A failed turn is retried once. A cap, a second failure or a second miss put the chat in Waiting on you
with a decision of kind step_runs.KIND: Retry starts the step again, Stop ends the run.

A gate (`_open_gate`) waits with a decision of the same kind: Approve goes on, Send back runs the
work before it again with the owner's comment, Stop ends the run; its timeout is noticed by the
next sweep. A step with a loop is judged once it is done (`_judge`): results at once, commands in
a process of their own. The run then goes on, goes back, or, with the rounds used up, waits on
the owner. The steps of a parallel block (`_drive_block`) are driven as any step is, each with an
agent of its own (core/step_parallel.py), which starts agents of its own as its `sub_agents`
say (task_workflow.team_head), and the block is done when their work has joined the chat's.
Nothing moves on while the lead has a turn, since the next step seats it again.

A rule (rules.py) is checked by cuadrilla: in a loop or a parallel block by the same process as
the commands, and the rules on the diff in a branch as the run goes past it (`next_position`).
They read the chat's worktree; before it has one, nothing has changed.

The end (`_drive_end`), when it does more than finish or has conditions, has a row of its own
after the last step's. Its results are judged at once; its rules and its action run in the check
process (core/step_end.py). When either fails, the chat waits on you: Try the end again, or Stop.

A step's owned paths (`owns`, else its role's) are its agent's while it runs, and cleared at a
step without them (`seat`); the agents it starts may only narrow them (core/dispatch.py). A
read-only step's agent has no file-writing tools (`reads_only`), and its team's worktrees are
recorded when it is seated and compared when it is done (core/read_only.py): a change puts the
chat in Waiting on you, as a failed step does.
"""

from __future__ import annotations

import os
import shutil
import sys
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .. import (
    branch_names,
    copies,
    decisions,
    git,
    overnight,
    ownership_guard,
    plan_first,
    plans,
    providers,
    record,
    repo_trees,
    roles,
    rules,
    settings,
    step_runs,
    task_workflow,
    workflow_picks,
    workflows,
)
from ..models import Agent, Project, Run, RunStatus
from ..step_runs import StepRun, WorkflowRun
from ..store import Store, pid_alive
from ..textfmt import fit_line
from . import access, done_means, git_steps, launcher, memories, read_only, step_parallel
from .compaction import Launch

GRACE_SECONDS = 60  # before a sweep takes over what another process may be writing
RETRY, STOP = "Retry the step", "Stop the workflow"
APPROVE, SEND_BACK = "Approve", "Send back"  # a gate's; a comment follows Send back on a new line
MORE, GO_ON = "Run one more round", "Go on anyway"  # a loop's, its rounds used up
JOIN = "Join again"  # a parallel block's, its work not joined
TRY_END = "Try the end again"  # the end's, when its rules or its action failed
QUESTION_CHARS = 480  # of what a step asks the owner (decisions.QUESTION_CHARS is the most)
NOTE_CHARS = 200  # of the owner's comment, in the chat


class StepError(ValueError):
    """A request about a step that cannot be met; the message says why."""


# -- what a chat can run --------------------------------------------------------------------


def compares(project: Project) -> bool:
    """Whether a chat of the project has something to compare its work with (`with_git` below):
    its folder is a repository, or holds some (repo_trees.py)."""
    return project.git or bool(repo_trees.sources(project))


def unsupported(workflow: workflows.Workflow, with_git: bool = True) -> str | None:
    """Why a chat cannot run the workflow (yet), or None; `with_git`: whether its folder is a
    Git repository, or holds some. Checked when the chat starts, so no run stops half-way at a block the runner
    does not have."""
    first = workflow.steps[0]
    if "agent" not in first and "parallel" not in first:
        return (
            f"the workflow '{workflow.name}' starts with '{first['id']}', which is no agent step"
            " and no parallel block: a chat's first message starts its work, so put one first"
        )
    shared = workflow.team.get("worktrees") == task_workflow.SHARED
    for index, step in enumerate(workflow.steps):
        where = f"step '{step['id']}'"
        block = step.get("parallel")
        for inner in block["steps"] if block else [step]:
            agent = inner.get("agent") or {}
            if block and ("read_only" in agent or "owns" in agent):
                what = f"a read-only step or owned paths in a parallel step ('{inner['id']}')"
                return _not_yet(workflow, what)
            if agent.get("read_only") and not with_git:
                return (
                    f"the workflow '{workflow.name}' has a read-only step ('{inner['id']}'), which"
                    " is checked with Git, and this folder has none"
                )
        loop = step.get("loop") or {}
        judged = [c for each in (loop, block or {}) for c in _all(each.get("until", []))]
        cases = step["branch"]["cases"] if "branch" in step else []
        branched = [c for case in cases for c in _all(case["when"])]
        if any(rules.kind(condition) in rules.RUN for condition in branched):
            return _not_yet(workflow, f"a command or checks_pass in a branch ({where})")
        found = [rules.kind(condition) for condition in judged + branched]
        if (block or any(found)) and not shared:
            what = "parallel steps start from" if block else "its rules are checked in"
            return (
                f"the workflow '{workflow.name}' needs `team: {{worktrees: shared}}`: {what} the"
                f" chat's one worktree ({where})"
            )
        if not with_git and any(rule in rules.DIFF for rule in found):
            return (
                f"the workflow '{workflow.name}' has rules on the diff ({where}), which need Git,"
                " and this folder has none"
            )
        if loop.get("fresh_context") is False:
            back = _place_of(workflow.steps, loop.get("back_to", step["id"]))
            if any("parallel" in each for each in workflow.steps[back : index + 1]):
                return (
                    f"the workflow '{workflow.name}' keeps the context in a loop with parallel"
                    f" steps ({where}), whose agents are new in each round: leave fresh_context out"
                )
    end = workflow.end
    found = [rules.kind(condition) for condition in _all(end.get("when", []))]
    delivers = end.get("action") in ("pull_request", "merge")
    if (any(found) or delivers) and not shared:
        what = "it delivers" if not any(found) else "its rules are checked in"
        return (
            f"the workflow '{workflow.name}' needs `team: {{worktrees: shared}}` for its end:"
            f" {what} the chat's one worktree"
        )
    if not with_git and any(rule in rules.DIFF for rule in found):
        return (
            f"the workflow '{workflow.name}' has rules on the diff on its end, which need Git,"
            " and this folder has none"
        )
    return None


def _not_yet(workflow: workflows.Workflow, what: str) -> str:
    return f"the workflow '{workflow.name}' has {what}, which a chat cannot run yet"


def _all(conditions: Any) -> list[Any]:
    return conditions if isinstance(conditions, list) else [conditions]


def _place_of(steps: list[dict[str, Any]], step_id: str) -> int:
    return next(n for n, step in enumerate(steps) if step["id"] == step_id)


# -- starting -------------------------------------------------------------------------------


def begin(
    store: Store, lead: Agent, workflow: workflows.Workflow, task: str, trial: bool = False
) -> StepRun:
    """Record the chat's run of `workflow`, pinned, and seat its lead for the first step; the
    owner's first message, sent next, starts it (`started`). A first step that is a parallel
    block has no lead to seat: the message starts no turn (`first_message`), and `drive` starts
    the block. `trial`: a try of the workflow, whose end delivers nothing (core/step_end.py).
    Raises StepError."""
    run = step_runs.start(
        store, lead.id, workflow, task, lead.provider, lead.model, lead.effort, trial
    )
    step = step_runs.current(store, run.id)
    assert step is not None
    if "agent" in run.definition_of(step):
        seat(store, run, step, lead)
        _plan_first(store, lead)
    return step


def _plan_first(store: Store, seated: Agent) -> None:
    """The step's agent plans first when the chat's profile says so (plan_first.py)."""
    if (agent := store.get_agent(seated.id)) is not None:  # with the step's program
        task_workflow.start_planning(store, agent)


def first_message(store: Store, lead: Agent, task: str, launch: Launch) -> Run:
    """The owner's first message to a chat whose first step is a parallel block (`begin`): kept
    as the chat's first message, on a run that ends at once without a turn, and the block
    starts."""
    run = step_runs.without_turn(store, lead.id, task)
    record.run_ended(store, run.id)
    drive(store, lead.id, launch)
    return run


def started(store: Store, step: StepRun, run_id: int) -> None:
    """The owner's first message, run `run_id`, started the step."""
    step_runs.started(store, step, run_id)


def _role(store: Store, run: WorkflowRun, step: StepRun, lead: Agent) -> tuple[roles.Role, dict]:
    """The step's role and what the workflow and the step change in it (its `roles` entry, the
    step's tools). Without one, a parallel step is a worker's and any other the lead's. Raises
    StepError."""
    agent = run.definition_of(step)["agent"]
    project = store.get_project(lead.project) if lead.project else None
    project_path = project.path if project else None
    name = agent.get("role") or (task_workflow.BASE_ROLE if step.block else workflows.LEAD)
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


def seat(
    store: Store, run: WorkflowRun, step: StepRun, lead: Agent, session: str | None = None
) -> None:
    """Make the agent (the chat's lead, or a parallel step's own) the step's: on the step's
    program, with its model and effort, in a new session, or in `session` (StepRun.session) when
    that is the program's (its role file is written when its turn starts: `write_role`). A step
    that names no program takes its role's, else the chat's; on the chat's program it keeps the
    model and effort the chat started with, unless the step sets them, or the workflow does on
    Claude, whose models a workflow's roles name. Its owned paths are the step's (`_owns`), and
    a read-only step records the team's worktrees as they are now (`_record`). Raises
    StepError."""
    agent = run.definition_of(step)["agent"]
    base, spec = _role(store, run, step, lead)
    provider = agent.get("program") or base.provider or run.provider
    owned = _owns(step.step, agent.get("owns"), base, provider)
    same = provider == run.provider
    named = spec if provider == settings.WORKFLOW_PROVIDER else {}
    model = agent.get("model") or (run.model if same and "model" not in named else None)
    effort = agent.get("effort") or (run.effort if same and "effort" not in named else None)
    store.reseat(lead.id, provider, model, effort, owned)
    kept, _, session_id = (session or "").partition(":")
    if session_id and kept == provider:
        store.set_session(lead.id, session_id)
    if agent.get("read_only"):
        _record(store, step, lead)


def reads_only(store: Store, agent: Agent) -> bool:
    """Whether the agent leads a read-only step now (runner: its tools, read_only.tools)."""
    led = step_runs.led_by(store, agent.id)
    return bool(led and (led[0].definition_of(led[1]).get("agent") or {}).get("read_only"))


def _team(store: Store, lead: Agent) -> list[Agent]:
    return [agent for i in team_ids(store, lead) if (agent := store.get_agent(i))]


def _record(store: Store, step: StepRun, lead: Agent) -> None:
    """Keep the worktrees of the read-only step's team on its row. Raises StepError."""
    project = store.get_project(lead.project) if lead.project else None
    if project is None:
        raise StepError(f"step '{step.step}' is read-only, and the chat has no project")
    try:
        tree = read_only.record(
            read_only.places(store, _team(store, lead)),
            project.path if project.git else None,
            lead.base_ref or project.base_branch,
        )
    except (copies.CopyError, git.GitError, OSError) as exc:
        raise StepError(
            f"step '{step.step}' is read-only, and the worktrees could not be read: {exc}"
        ) from None
    step_runs.set_tree(store, step, tree)


def _changed(store: Store, step: StepRun, lead: Agent) -> str | None:
    """What a read-only step changed in its team's worktrees, in words; None: nothing, or the
    step is not read-only."""
    if step.tree is None:
        return None
    try:
        found = read_only.changed(read_only.places(store, _team(store, lead)), step.tree)
    except (copies.CopyError, git.GitError, OSError, ValueError) as exc:
        return f"Step `{step.step}` is read-only, and the worktrees could not be read: {exc}"
    if not found:
        return None
    return f"Step `{step.step}` is read-only, and it changed the work: {'; '.join(found)}"


def _owns(
    step_id: str, paths: list[str] | None, role: roles.Role | None, provider: str | None
) -> list[str] | None:
    """The only paths the step's agent may change: the step's `paths`, which lie inside its
    `role`'s, else the role's; None: any. On a `provider` that cannot enforce them (None: not
    known yet), refused. Raises StepError."""
    try:
        within = ownership_guard.check_owned(role.owns) if role and role.owns is not None else None
        owned = ownership_guard.check_owned(paths) if paths is not None else within
    except ValueError as exc:
        raise StepError(f"step '{step_id}': {exc}") from None
    if owned is None:
        return None
    if role and within is not None and (wider := ownership_guard.outside(owned, within)):
        raise StepError(
            f"step '{step_id}': owned paths {', '.join(wider)}: the {role.name} role owns only"
            f" {', '.join(within)}"
        )
    if provider and not getattr(providers.get(provider), "enforces_ownership", False):
        raise StepError(
            f"step '{step_id}' owns paths, and {provider} cannot enforce them: run it on a"
            " program that can (claude)"
        )
    return owned


def write_role(store: Store, agent: Agent) -> bool:
    """On a turn of an agent that leads a running step (runner.task_roles, once its worktree
    exists): write the step's role as the task's `lead` role (task_workflow.render), a lead's
    whatever the role is, so that it keeps the chat; for a parallel step's agent, as the role
    made for it, never a lead's. Whether the file changed. Raises StepError."""
    led = step_runs.led_by(store, agent.id)
    if led is None or "agent" not in led[0].definition_of(led[1]):
        return False
    run, step = led
    lead = agent if step.block is None else store.get_agent(run.chat_id)
    if lead is None:
        return False
    base, spec = _role(store, run, step, lead)
    text = task_workflow.render(replace(base, lead=step.block is None), spec, run.workflow)
    folder = task_workflow.task_dir(lead) / "roles"
    path = folder / f"{task_workflow.step_role(step.step) if step.block else workflows.LEAD}.md"
    try:
        if path.read_text(encoding="utf-8") == text:
            return False
    except OSError:
        pass
    folder.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return True


def check(workflow: workflows.Workflow, project_path: str | None, with_git: bool = True) -> None:
    """Refuse, before a chat starts, a workflow it cannot run: a block the runner does not have
    yet (`unsupported`), a step with a role that does not load, its own or one its agent may
    start (the latter may not lead, or it would start agents the step does not name), or a
    step whose owned paths are not paths, or are on the program it names, which cannot enforce
    them. Raises StepError."""
    if why := unsupported(workflow, with_git):
        raise StepError(why)
    for top in workflow.steps:
        for step in top["parallel"]["steps"] if "parallel" in top else [top]:
            agent = step.get("agent") or {}
            where = f"the workflow '{workflow.name}', step '{step['id']}'"
            _loads(agent.get("role"), workflow, project_path, where)
            if "owns" in agent:
                try:
                    _owns(step["id"], agent["owns"], None, agent.get("program"))
                except StepError as exc:
                    raise StepError(f"the workflow '{workflow.name}', {exc}") from None
            for name in agent.get("sub_agents", {}).get("roles", []):
                if _loads(name, workflow, project_path, where):
                    raise StepError(
                        f"{where}: its agent may not start '{name}', a lead, which would start"
                        " agents of its own"
                    )


def _loads(
    name: str | None, workflow: workflows.Workflow, project_path: str | None, where: str
) -> bool:
    """Whether the role `name` is a lead's. Raises StepError for one that does not load, unless
    the workflow gives it (a worker then)."""
    if name is None:
        return False
    try:
        return roles.load(name, project_path).lead
    except (KeyError, roles.RoleFileError) as exc:
        if isinstance(exc, KeyError) and name in workflow.roles:
            return False
        raise StepError(f"{where}: {exc.args[0]}") from None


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
    if run.is_end(step):
        if step.status == step_runs.WAITING and sweep:
            _take_up(store, run, step, lead, launch)
            step = _again(store, step)
        _drive_end(store, run, step, lead, sweep)
        return
    if step.status == step_runs.DONE:
        if not sweep or _older(step.ended_at, GRACE_SECONDS):
            _advance(store, run, step, lead, launch)
        return
    if step.status == step_runs.WAITING and sweep:
        _take_up(store, run, step, lead, launch)
        step = _again(store, step)
    definition = run.definition_of(step)
    if "gate" in definition:
        if step.status == step_runs.WAITING:
            if overnight.active(store):
                _pass_overnight(store, run, step, lead, launch)
            else:
                _time_out(store, run, step, lead, launch)
        elif step.status == step_runs.RUNNING and (
            not sweep or _older(step.started_at, GRACE_SECONDS)
        ):
            _open_gate(store, run, step, lead)
            if overnight.active(store):
                _pass_overnight(store, run, _again(store, step), lead, launch)
    elif "parallel" in definition:
        _drive_block(store, run, step, lead, launch, sweep)
    elif _drive_step(store, run, step, lead, launch, sweep):
        _advance(store, run, _again(store, step), lead, launch)


def _again(store: Store, step: StepRun) -> StepRun:
    """The row as it is now."""
    found = step_runs.get_step(store, step.id)
    assert found is not None
    return found


def _drive_step(
    store: Store, run: WorkflowRun, step: StepRun, lead: Agent, launch: Launch, sweep: bool
) -> bool:
    """Move an agent step on, `lead` its agent: start it, retry it, ask again for what it did not
    hand over, or put it in Waiting on you. True once it is done, for the one who ended it."""
    if step.status != step_runs.RUNNING:
        return False  # it waits on the owner, or has ended
    turns = step_runs.turns(store, lead.id, step)
    if not turns:
        if not sweep or _older(step.started_at, GRACE_SECONDS):
            _start(store, run, step, lead, launch)
        return False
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
        return False
    capped = cap_reached(store, run, step, lead, _ended(turns))
    if _busy(store, lead):
        if capped:  # its agents finish the turns they are in; no next step starts
            _wait(store, step, lead, capped)
        return False
    if last.status is RunStatus.FAILED:
        if capped:
            _wait(store, step, lead, capped)
        elif _claim(store, step, "retried"):
            _queue_own(store, step, lead, launch, last.prompt)
        else:
            _wait(store, step, lead, f"Step `{step.step}` failed twice: {last.error}")
        return False
    if last.status is not RunStatus.DONE:  # stopped by the owner: their next message goes on
        if capped:
            _wait(store, step, lead, capped)
        return False
    if plans.record_of(last.id).exists():
        return False  # it submitted a plan, and the answer to that starts its next turn
    missing = _missing(store, run, step, lead)
    if not missing:
        if why := _changed(store, step, lead):
            _wait(store, step, lead, why)
            return False
        if step.block is None and not done_means.settled(store, lead, last.id, launch):
            return False
        if not step_runs.finish(store, step, _session(store, lead)):
            return False
        if step.block is None:  # a parallel step's agent commits its own work, to be joined
            git_steps.step_done(store, run, step, lead)
        return True
    if capped:
        _wait(store, step, lead, f"{capped}, without {missing}")
    elif _claim(store, step, "nudged"):
        _queue_own(store, step, lead, launch, _nudge_prompt(run, step, missing))
    else:
        _wait(store, step, lead, f"Step `{step.step}` ended without {missing}")
    return False


def _start(store: Store, run: WorkflowRun, step: StepRun, lead: Agent, launch: Launch) -> None:
    """Seat the step's agent and queue its first turn: together, so that a step that a crash left
    between its row and its turn is seated too."""
    try:
        seat(store, run, step, lead, _kept_session(store, run, step))
        if step.block is not None:  # its role is read before its first turn writes it
            write_role(store, lead)
    except (StepError, OSError) as exc:
        _wait(store, step, lead, str(exc))
        return
    _plan_first(store, lead)
    _queue(store, run, step, lead, launch, _start_prompt(run, step))


def _session(store: Store, lead: Agent) -> str | None:
    """The agent's session, as StepRun.session keeps it."""
    agent = store.get_agent(lead.id)
    return f"{agent.provider}:{agent.session_id}" if agent and agent.session_id else None


def _advance(store: Store, run: WorkflowRun, step: StepRun, lead: Agent, launch: Launch) -> None:
    """After `step` is done: go back when its loop or its gate says so, else start what follows,
    or end the run. Nothing while the chat's team has a turn: its end calls this again."""
    if _busy(store, lead):
        return
    definition = run.definition_of(step)
    back = None
    if step.outcome == step_runs.SENT_BACK:
        back = _work_before(store, run, step)
    elif loop := definition.get("loop"):
        outcome = _judge(store, run, step)
        if outcome is None:
            return  # a process runs its commands
        step = _again(store, step)
        if outcome == step_runs.FAILED:
            done = step_runs.rounds(step_runs.steps_of(store, run.id), step.position)
            if done >= loop["max_rounds"]:
                rounds = "its 1 round" if done == 1 else f"its {done} rounds"
                why = f"The loop at step `{step.step}` used {rounds}: {step.note}"
                _wait(store, step, lead, why, [MORE, GO_ON, STOP], "What now?")
                return
        if outcome in (step_runs.FAILED, step_runs.AGAIN):
            back = _place_of(run.steps, loop.get("back_to", step.step))
    if back is not None:
        _keep_history(store, run, step, lead, back)
        _enter(store, run, step, back, lead, launch, back_from=step.position)
        return
    rows = step_runs.steps_of(store, run.id)
    position = next_position(run, step.position, rows, Changes(store, run))
    if position is not None:
        _enter(store, run, step, position, lead, launch)
    elif run.end["action"] == "none" and "when" not in run.end:
        if step_runs.end_run(store, run, step_runs.DONE):
            _release(store, run)
    elif step_runs.add_step(store, run, step, len(run.steps)):
        following = step_runs.current(store, run.id)
        assert following is not None
        _drive_end(store, run, following, lead, False)


def _drive_end(store: Store, run: WorkflowRun, row: StepRun, lead: Agent, sweep: bool) -> None:
    """Move the end on: judge its results, start the process that checks its rules and carries
    it out, put the chat in Waiting on you when that failed, or end the run with what it did."""
    if row.status == step_runs.RUNNING:
        if sweep and not _older(row.started_at, GRACE_SECONDS):
            return
        if not step_runs.finish(store, row):
            return
        row = _again(store, row)
    if row.status != step_runs.DONE:
        return  # it waits on the owner
    if row.outcome is None:
        when = run.end.get("when", [])
        if why := _unmet(when, step_runs.steps_of(store, run.id)):
            step_runs.judge(store, row, step_runs.FAILED, why)
        else:
            if sweep and not _older(row.ended_at, GRACE_SECONDS):
                return
            _start_check(store, row)
            return
        row = _again(store, row)
    if row.outcome == step_runs.FAILED:
        why = f"The end of the workflow `{run.workflow}` did not happen: {row.note}"
        _wait(store, row, lead, why, [TRY_END, STOP], "Try the end again, or stop the workflow?")
        return
    if step_runs.end_run(store, run, step_runs.DONE):
        _release(store, run)
        if row.note:
            _note(store, run, row.note)
        git_steps.run_done(store, run, lead)


def _release(store: Store, run: WorkflowRun) -> None:
    """After the run ended: the chat's lead goes on without the owned paths of its last step, and
    out of the plan review a stopped run left it in."""
    store.set_plan_state(run.chat_id, None)
    decisions.withdraw_kind(store, run.chat_id, plans.KIND, "the workflow has ended")
    store.set_owned_paths(run.chat_id, None)


def stop_run(store: Store, chat_id: str) -> None:
    """End the chat's run, when it has not ended, as stopped: nothing of it goes on."""
    run = step_runs.latest(store, chat_id)
    if run is None or run.status != step_runs.RUNNING:
        return
    if step := step_runs.current(store, run.id):
        with store.transaction() as conn:
            step_runs.stop(conn, step)
    else:
        step_runs.end_run(store, run, step_runs.STOPPED)
    _release(store, run)


def _enter(
    store: Store,
    run: WorkflowRun,
    after: StepRun,
    position: int,
    lead: Agent,
    launch: Launch,
    back_from: int | None = None,
) -> None:
    """Write the row of the step at `position`, unless another process did, and start it."""
    if not step_runs.add_step(store, run, after, position, back_from):
        return
    following = step_runs.current(store, run.id)
    assert following is not None
    definition = run.definition_of(following)
    if "gate" in definition:
        _open_gate(store, run, following, lead)
        if overnight.active(store):
            _pass_overnight(store, run, _again(store, following), lead, launch)
        return
    if "parallel" in definition:
        _drive_block(store, run, following, lead, launch, False)
        return
    _start(store, run, following, lead, launch)


def _kept_session(store: Store, run: WorkflowRun, step: StepRun) -> str | None:
    """In a loop's next round with `fresh_context: false`: the session the step ended its last
    round in."""
    rows = step_runs.steps_of(store, run.id)
    back = step_runs.sent_back(rows, step)
    if back is None or back.back_from is None:
        return None
    if (run.steps[back.back_from].get("loop") or {}).get("fresh_context") is not False:
        return None
    before = [row for row in rows if row.id < step.id and row.position == step.position]
    return before[-1].session if before else None


def _work_before(store: Store, run: WorkflowRun, gate: StepRun) -> int:
    """The place of the work the gate judged: the last agent step or parallel block that ran
    before it."""
    return next(
        row.position
        for row in reversed(step_runs.steps_of(store, run.id))
        if row.block is None and row.id < gate.id and "gate" not in run.definition_of(row)
    )


def history(store: Store, run: WorkflowRun, step: StepRun) -> Path:
    """The folder that keeps what the row's step left behind before it runs again."""
    lead = store.get_agent(run.chat_id)
    assert lead is not None
    return task_folder(store, lead) / "history" / str(step.id)


def _keep_history(store: Store, run: WorkflowRun, step: StepRun, lead: Agent, back: int) -> None:
    """Before the run goes back from `step` to the place `back`: copy the outputs of the steps
    that run again, which the next ones replace, and write down the last answer of the step that
    sent it back, which says what it found."""
    latest = {row.step: row for row in step_runs.steps_of(store, run.id)}
    folder = task_folder(store, lead)
    try:
        for row in latest.values():
            output = run.definition_of(row).get("output")
            kept = history(store, run, row) / (output or "")
            if (
                output
                and back <= row.position <= step.position
                and (folder / output).is_file()
                and not kept.exists()  # another process kept it, and may have gone on
            ):
                kept.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(folder / output, kept)
        if "agent" in run.definition_of(step) and (text := _last_answer(store, step, lead)):
            path = history(store, run, step) / task_workflow.ANSWER_FILE
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
    except OSError as exc:  # the round goes on without it
        print(f"keeping the last round of {run.chat_id} failed: {exc!r}", file=sys.stderr)


def _last_answer(store: Store, step: StepRun, lead: Agent) -> str | None:
    done = [t for t in step_runs.turns(store, lead.id, step) if t.status is RunStatus.DONE]
    run = store.get_run(done[-1].id) if done else None
    return run.result if run else None


# -- conditions -----------------------------------------------------------------------------


def condition_of(run: WorkflowRun, step: StepRun) -> Any:
    """What the done step is judged by: its loop's `until`, or, inside a block that takes the
    first to pass, the block's."""
    if run.is_end(step):
        return run.end.get("when", [])
    if step.block is not None:
        return run.steps[step.position]["parallel"]["until"]
    return run.definition_of(step)["loop"]["until"]


def has_rules(conditions: Any) -> bool:
    return any(rules.kind(condition) for condition in _all(conditions))


def checked_in(store: Store, run: WorkflowRun, step: StepRun) -> str:
    """Where the step's commands run: its worktree (`worktree_of`), else the lead's directory."""
    lead = store.get_agent(run.chat_id)
    assert lead is not None
    return (worktree_of(store, run, step) or lead).cwd


def worktree_of(store: Store, run: WorkflowRun, step: StepRun | None) -> Agent | None:
    """The agent whose worktree the step's rules read: a parallel step's own, else the chat's
    (`step` None: the chat's); None before the chat has one."""
    own = store.get_agent(step.agent_id) if step and step.block and step.agent_id else None
    if own:
        return own
    lead = store.get_agent(run.chat_id)
    assert lead is not None
    return step_parallel.chat_tree(store, lead)


def changed_trees(store: Store, lead: Agent, owner: Agent) -> list[repo_trees.Tree]:
    """The repositories changed in the workspace of `owner`, each with what the chat's own branch
    there started from as its base: a parallel step's branch started from the chat's. Raises
    GitError."""
    bases = {tree.name: tree.base_ref for tree in repo_trees.read(store, lead)}
    return [
        replace(tree, base_ref=bases.get(tree.name, tree.base_ref))
        for tree in repo_trees.read(store, owner)
        if repo_trees.touched(tree)
    ]


def workspace_diff(
    store: Store, lead: Agent, owner: Agent, project: Project, at: dict[str, str] | None = None
) -> rules.Joined:
    """The changes in the workspace of `owner`; `at`: by repository, the commit its base is at.
    Raises RuleError."""
    copy = copies.of(project.name, owner.id, owner.cwd)
    try:
        trees = changed_trees(store, lead, owner)
    except (git.GitError, OSError) as exc:
        raise rules.RuleError(f"the changes cannot be read: {exc}") from None
    parts = {"": rules.diff_copy(copy, project.name)}
    for tree in trees:
        parts[tree.name] = rules.diff(str(tree.path), tree.base_ref, (at or {}).get(tree.name))
    return rules.Joined(parts)


class Changes:
    """The chat's changes, which the rules on the diff read, read once: in the step's worktree
    (`worktree_of`), against the chat's base branch (`at`: the commit it is at, when that is
    newer than the repository's branch). Before it has one, nothing changed. In a folder of
    several repositories, the changes in each and to the other files (rules.Joined), against what
    the chat's branch in each started from; `at` is by repository."""

    def __init__(
        self,
        store: Store,
        run: WorkflowRun,
        step: StepRun | None = None,
        at: str | dict[str, str] | None = None,
    ) -> None:
        self.store, self.run, self.step, self.at = store, run, step, at
        self._diff: rules.Diff | rules.Joined | None = None

    def failure(self, condition: Any) -> str | None:
        """Why the rule on the diff does not hold; None: it holds. Raises RuleError."""
        if self._diff is None:
            tree = worktree_of(self.store, self.run, self.step)
            if tree is None or not Path(tree.cwd).is_dir():
                return None  # no work yet
            lead = self.store.get_agent(self.run.chat_id)
            project = self.store.get_project(lead.project) if lead and lead.project else None
            if lead and project and tree.owns_copy:
                at = self.at if isinstance(self.at, dict) else {}
                self._diff = workspace_diff(self.store, lead, tree, project, at)
                return rules.failure(condition, self._diff)
            branch = (lead.base_ref if lead else None) or (project.base_branch if project else "")
            if not branch:
                raise rules.RuleError("the chat has no base branch")
            at = self.at if isinstance(self.at, str) else None
            self._diff = rules.diff(tree.cwd, branch, at)
        return rules.failure(condition, self._diff)


def _judge(store: Store, run: WorkflowRun, step: StepRun) -> str | None:
    """What the done step's condition came to; None while a process runs its commands (started
    here when none does)."""
    if step.outcome is not None:
        return step.outcome
    conditions = condition_of(run, step)
    if why := _unmet(conditions, step_runs.steps_of(store, run.id)):
        step_runs.judge(store, step, step_runs.FAILED, why)
    elif not has_rules(conditions):
        step_runs.judge(store, step, step_runs.PASSED)
    else:
        _start_check(store, step)
        return None
    return _again(store, step).outcome


def _start_check(store: Store, step: StepRun) -> None:
    """Start the process that runs the step's commands, unless one does."""
    if pid_alive(step.check_pid):
        return
    if not step_runs.claim_work(store, step, os.getpid(), step.check_pid):
        return
    try:
        step_runs.set_work(store, step, launcher.launch_check(step.id))
    except Exception as exc:  # the next sweep tries again
        step_runs.set_work(store, step, None)
        print(f"checking step {step.step} failed to start: {exc!r}", file=sys.stderr)


def _unmet(conditions: Any, rows: list[StepRun]) -> str | None:
    """The first result condition that does not hold, in words; None: all do."""
    latest = _results(rows)
    for condition in _all(conditions):
        if not (isinstance(condition, dict) and "step" in condition):
            continue
        step, wanted = condition["step"], condition["result"]
        if (given := latest.get(step)) != wanted:
            gave = f"gave `{given}`" if given else "gave no result"
            return f"step `{step}` {gave}, not `{wanted}`"
    return None


def _results(rows: list[StepRun]) -> dict[str, str | None]:
    """Each step's latest result."""
    return {row.step: row.result for row in rows if row.status == step_runs.DONE}


# -- gates ----------------------------------------------------------------------------------


def _open_gate(store: Store, run: WorkflowRun, step: StepRun, lead: Agent) -> None:
    """Put the chat in Waiting on you at the gate."""
    gate = run.definition_of(step)["gate"]
    show = gate.get("show")
    shown = ""
    if show == "diff":
        shown = " (look at the chat's changes)"
    elif show:
        shown = f" (read {task_folder(store, lead) / show})"
    ask = gate.get("ask") or ("Approve the changes?" if show == "diff" else f"Approve `{show}`?")
    line = " ".join(ask.split())
    question = fit_line(line, max(80, QUESTION_CHARS - len(shown))) + shown
    if len(question) > decisions.QUESTION_CHARS:  # a very long path
        question = fit_line(question, decisions.QUESTION_CHARS)
    asked = _ask(store, step, lead, question, [APPROVE, SEND_BACK, STOP], f"gate `{step.step}`")
    if asked and line not in question:
        _note(store, run, f"Gate `{step.step}` asks: {ask}")


def _time_out(store: Store, run: WorkflowRun, step: StepRun, lead: Agent, launch: Launch) -> None:
    """A gate whose time is up: go on as approved or stop the run, as its `timeout` says."""
    timeout = run.definition_of(step)["gate"].get("timeout")
    if not timeout or not _older(step.started_at, timeout["minutes"] * 60):
        return
    approves = timeout["then"] == "approve"
    what = "approved" if approves else "the workflow stopped"
    note = f"No answer in {timeout['minutes']} minutes: {what}"
    # Closed first, so that the owner cannot answer it any more; it may be closed already, by a
    # process that died before it moved the gate.
    decisions.withdraw_kind(store, lead.id, step_runs.KIND, note)
    asked = decisions.get(store, step.decision) if step.decision else None
    if asked is None or asked.state != decisions.WITHDRAWN:
        return  # the owner was quicker
    with store.transaction() as conn:
        if not step_runs.answered(conn, step, step_runs.APPROVED, None):
            return
        if not approves:
            step_runs.stop(conn, step)
    if not approves:
        _release(store, run)
    _note(store, run, f"Gate `{step.step}`: {note[0].lower()}{note[1:]}.")
    if approves:
        _advance(store, run, _again(store, step), lead, launch)


def _pass_overnight(
    store: Store, run: WorkflowRun, step: StepRun, lead: Agent, launch: Launch
) -> None:
    """A gate while overnight mode is on (overnight.py): go on as approved, recorded as
    overnight mode's answer. Only a gate: the waits of a cap, a failure or the end stay."""
    note = overnight.GATE_NOTE
    decisions.withdraw_kind(store, lead.id, step_runs.KIND, note, overnight.BY)
    asked = decisions.get(store, step.decision) if step.decision else None
    if asked is None or asked.state != decisions.WITHDRAWN:
        return  # the owner was quicker
    with store.transaction() as conn:
        if not step_runs.answered(conn, step, step_runs.APPROVED, note):
            return
    _note(store, run, f"Gate `{step.step}`: overnight mode approved it without you.")
    _advance(store, run, _again(store, step), lead, launch)


def _note(store: Store, run: WorkflowRun, text: str) -> None:
    """A line of cuadrilla's own in the chat."""
    with store.connection() as conn:
        record.chat_note(conn, run.chat_id, text)


# -- parallel steps -------------------------------------------------------------------------


def _drive_block(
    store: Store, run: WorkflowRun, block: StepRun, lead: Agent, launch: Launch, sweep: bool
) -> None:
    """Move a parallel block on: start its agents, drive each of its steps, and once all are
    done (or one passes, with `wait: first`) join their work and go on."""
    if block.status != step_runs.RUNNING:
        return  # it waits on the owner
    rows = step_runs.inside(store, block)
    if not rows:
        if (sweep and not _older(block.started_at, GRACE_SECONDS)) or _busy(store, lead):
            return
        if not _fan_out(store, run, block, lead):
            return
        rows, sweep = step_runs.inside(store, block), False
    for row in rows:
        agent = store.get_agent(row.agent_id or "")
        if agent is None:
            _wait(store, block, lead, f"The agent of parallel step `{row.step}` is gone")
            return
        if row.status == step_runs.WAITING and sweep:
            _take_up(store, run, row, agent, launch)
        else:
            _drive_step(store, run, row, agent, launch, sweep)
    if _again(store, block).status != step_runs.RUNNING:
        return  # one of its steps was stopped
    rows = step_runs.inside(store, block)
    if run.definition_of(block)["parallel"].get("wait") == "first":
        chosen = _first(store, run, block, lead, rows)
        if chosen is None:
            return
        rows = [chosen]
    elif any(row.status != step_runs.DONE for row in rows):
        return
    if not _busy(store, lead):
        _join(store, run, _again(store, block), rows, lead, launch)


def _fan_out(store: Store, run: WorkflowRun, block: StepRun, lead: Agent) -> bool:
    """Add the agents of the block's steps; False when that failed, or another process did it."""
    step_parallel.retire(store, run)  # an earlier try's, so that these do not start from it
    try:
        step_parallel.prepare(store, lead)
        with branch_names.lock():
            agents, host = step_parallel.agents(store, run, block, lead)
            return step_runs.fan_out(store, block, agents, host.id if host else None)
    except step_parallel.JoinError as exc:
        _wait(store, block, lead, str(exc))
        return False


def _first(
    store: Store, run: WorkflowRun, block: StepRun, lead: Agent, rows: list[StepRun]
) -> StepRun | None:
    """The step whose work the block takes, the others stopped; None while none has passed. With
    none left that could, the chat waits on the owner."""
    outcomes = [_judge(store, run, row) for row in rows if row.status == step_runs.DONE]
    rows = step_runs.inside(store, block)
    passed = next((row for row in rows if row.outcome == step_runs.PASSED), None)
    if block.result is None and passed is None:
        if len(outcomes) == len(rows) and all(o == step_runs.FAILED for o in outcomes):
            why = "; ".join(f"`{row.step}`: {row.note}" for row in rows)
            _wait(store, block, lead, f"None of the parallel steps of `{block.step}` passed: {why}")
        return None
    chosen = block.result or (step_runs.choose(store, block, passed) if passed else None)
    for row in rows:
        if row.step != chosen:
            _drop(store, row)
    return next(row for row in rows if row.step == chosen)


def _drop(store: Store, row: StepRun) -> None:
    """End a parallel step whose work is not taken, with its turns and what it asks."""
    if row.agent_id is None or not step_runs.drop(store, row):
        return
    agents = store.list_agents()
    for agent_id in [row.agent_id, *sorted(access.descendants(agents, row.agent_id))]:
        decisions.withdraw_all(store, agent_id, "another step passed first, or the block ended")
        launcher.stop_soon(store, agent_id)


def _join(
    store: Store,
    run: WorkflowRun,
    block: StepRun,
    rows: list[StepRun],
    lead: Agent,
    launch: Launch,
) -> None:
    """Join the steps' work in the chat's worktree, one process at a time, and go on; work that
    does not join puts the chat in Waiting on you."""
    if block.status != step_runs.RUNNING or pid_alive(block.check_pid):
        return
    if not step_runs.claim_work(store, block, os.getpid(), block.check_pid):
        return
    try:
        step_parallel.join(store, run, block, rows)
        step_parallel.retire(store, run)  # before it is done: the next step finds one worktree
    except step_parallel.JoinError as exc:
        step_runs.set_work(store, block, None)
        text = f"The work of `{block.step}` did not join: {exc}"
        _wait(store, block, lead, text, [JOIN, STOP], "Join again once that is solved, or stop?")
        return
    except BaseException:
        step_runs.set_work(store, block, None)
        raise
    if step_runs.finish(store, block):  # which gives the claim back, so nobody joins it again
        git_steps.step_done(store, run, block, lead)
        _advance(store, run, _again(store, block), lead, launch)


def next_position(
    run: WorkflowRun, after: int, done: list[StepRun], changes: Changes | None = None
) -> int | None:
    """The step that follows position `after`, through the branches on the way; None: the end.
    `changes`: what the rules on the diff of a branch's cases read (unsupported refuses the
    others there); without, such a case does not hold."""
    steps = run.steps
    position = after + 1
    while position < len(steps):
        branch = steps[position].get("branch")
        if branch is None:
            return position
        target = next(
            (case["go_to"] for case in branch["cases"] if _holds(case["when"], done, changes)),
            branch.get("otherwise"),
        )
        if target is None:
            position += 1
        elif target == workflows.END:
            return None
        else:
            position = _place_of(steps, target)
    return None


def _holds(conditions: Any, done: list[StepRun], changes: Changes | None) -> bool:
    """Whether a branch's case holds: its results, then its rules on the diff. A rule that
    cannot be checked does not hold."""
    if _unmet(conditions, done) is not None:
        return False
    for condition in _all(conditions):
        if rules.kind(condition) is None:
            continue
        try:
            if changes is None or changes.failure(condition) is not None:
                return False
        except rules.RuleError:
            return False
    return True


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


def at_rest(store: Store, agent_id: str) -> Agent | None:
    """The lead of the agent's chat while no workflow with steps runs in it, its lead is not
    picking one, and nobody of its team works or waits on the owner; None otherwise, and for an
    agent of no chat."""
    lead = task_workflow.chat_lead(store, agent_id)
    if lead is None or workflow_picks.picking(store, lead.id):
        return None
    run = step_runs.latest(store, lead.id)
    if (run and run.status == step_runs.RUNNING) or _busy(store, lead):
        return None
    return lead


def team_ids(store: Store, lead: Agent) -> list[str]:
    """The chat's lead and every agent below it."""
    agents = store.list_agents(lead.project)
    return [lead.id, *sorted(access.descendants(agents, lead.id))]


def _missing(store: Store, run: WorkflowRun, step: StepRun, lead: Agent) -> str | None:
    """What the step declares and has not handed over, in words, and for a parallel step what it
    has not committed (in a copy, without Git, there is nothing to commit); None: nothing.
    `lead`: its agent."""
    definition = run.definition_of(step)
    chat = lead if step.block is None else store.get_agent(run.chat_id)
    if lead.plan_state is not None:  # what it hands over comes after its approval
        return f"a plan for the owner's approval, with its `##` sections ({plan_first.SECTIONS})"
    missing = []
    if definition.get("results") and step.result is None:
        missing.append(f"a result ({', '.join(definition['results'])}) given with step_result")
    output = definition.get("output")
    if output and chat and not (task_folder(store, chat) / output).is_file():
        missing.append(f"its output `{output}`")
    if step.block is not None:
        try:
            files = step_parallel.uncommitted(store, lead)
        except (git.GitError, OSError) as exc:
            missing.append(f"a worktree that can be read ({exc})")
        else:
            if files:
                left = f"{files} file is" if files == 1 else f"{files} files are"
                missing.append(f"its work committed or discarded ({left} not)")
    return " and ".join(missing) or None


def task_folder(store: Store, lead: Agent) -> Path:
    """The chat's task folder, where steps hand over their files."""
    return task_workflow.task_dir(lead)


def handover_dir(store: Store, agent: Agent) -> str | None:
    """The chat's task folder, for the agent of a parallel step: it hands its output over there,
    outside its own worktree. None for any other agent."""
    led = step_runs.led_by(store, agent.id)
    if led is None or led[1].block is None:
        return None
    lead = store.get_agent(led[0].chat_id)
    return str(task_folder(store, lead)) if lead else None


def cap_reached(
    store: Store, run: WorkflowRun, step: StepRun, lead: Agent, turns: int | None = None
) -> str | None:
    """Which of the step's caps it has reached, in words; None: none (or it has none).
    `turns`: how many turns of its lead have ended, when the caller has counted them."""
    caps = run.definition_of(step).get("caps") or {}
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
    """How many of the turns have ended (a turn cap counts those), but for one that submitted a
    plan: the owner's approval has the work itself still to come."""
    return sum(
        1 for turn in turns if not turn.status.active and not plans.record_of(turn.id).exists()
    )


def minutes_left(step: StepRun, minutes: int) -> float:
    started = datetime.fromisoformat(step.started_at)
    return minutes - (datetime.now(UTC) - started).total_seconds() / 60


def deadline(store: Store, agent: Agent) -> tuple[float, str] | None:
    """For a turn of a chat's team in a step with a time cap: the seconds the step has left,
    and the cap in words (the runner stops the turn then). None: no time cap holds it."""
    with store.connection() as conn:
        chat = step_runs.chat_of(conn, agent.id)
    led = step_runs.led_by(store, agent.id) or (step_runs.led_by(store, chat) if chat else None)
    if led is None or led[1].status != step_runs.RUNNING:
        return None
    run, step = led
    minutes = (run.definition_of(step).get("caps") or {}).get("minutes")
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
    if step.position == 0 and step.back_from is None and step.block is None:
        return run.task  # the owner's first message, which a crash kept from being queued
    place = run.place(step) if step.block is None else f"in parallel, {run.place(step)}"
    how = "starts" if step.back_from is None else "starts again"
    why = "" if step.back_from is None else ", which also says why it runs again"
    return (
        f"Step `{step.step}` ({place}) of the workflow `{run.workflow}` {how}:"
        f" do it as your brief says{why}."
    )


def _nudge_prompt(run: WorkflowRun, step: StepRun, missing: str) -> str:
    return (
        f"Step `{step.step}` of the workflow `{run.workflow}` is not done: it still needs"
        f" {missing}. Hand it over, then end your turn."
    )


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


def _wait(
    store: Store,
    step: StepRun,
    lead: Agent,
    why: str,
    options: list[str] | None = None,
    ask: str = "Retry the step from its start, or stop the workflow?",
) -> None:
    """Put the chat in Waiting on you: a decision of the step's agent, once, with Retry and Stop
    unless `options` says otherwise."""
    cut = fit_line(why.rstrip(". "), QUESTION_CHARS - len(ask) - 2)
    _ask(store, step, lead, f"{cut}. {ask}", options or [RETRY, STOP], why)


def _ask(
    store: Store, step: StepRun, lead: Agent, question: str, options: list[str], why: str
) -> bool:
    """Ask the owner, once, and have the step wait for the answer; False when another process
    did."""
    card = [decisions.item(*decisions.check(question, options, None))]
    asked = step_runs.wait(
        store, step, why, lambda conn: decisions.insert(conn, lead, card, step_runs.KIND)
    )
    if asked is None:
        return False
    decisions.announce(store, asked)
    return True


def _take_up(store: Store, run: WorkflowRun, step: StepRun, agent: Agent, launch: Launch) -> None:
    """From a sweep: carry out an answer that a process recorded and died before it applied."""
    asked = decisions.get(store, step.decision) if step.decision else None
    if (
        asked is None
        or asked.state != decisions.ANSWERED
        or not _older(asked.closed_at, GRACE_SECONDS)
    ):
        return
    if pid_alive(step.check_pid) or not step_runs.claim_work(
        store, step, os.getpid(), step.check_pid
    ):
        return  # another sweep does
    try:
        _, delivery = prepare(store, asked, agent, asked.answer)
        delivery.apply()
    finally:
        step_runs.set_work(store, step, None)
    if delivery.message is not None:
        _queue_own(store, step, agent, launch, delivery.message)
    else:
        drive(store, run.chat_id, launch)


def prepare(
    store: Store, decision: decisions.Decision, agent: Agent, given: Any
) -> tuple[str, decisions.Delivery]:
    """The owner's answer to a step that waits on them (decisions.answer's `prepare`): Retry
    seats the step's lead again and starts the step from its start; Stop ends the run, and the
    chat goes on as an ordinary conversation. The other answers, and Retry of a parallel block,
    start no turn of their own: `answered` moves the run on. At a gate, words that are none of
    the options send the work back with them as the comment. Raises ValueError."""
    chosen = decisions.choose(decision.options, given)
    step = step_runs.by_decision(store, decision.id)
    run = step_runs.get_run(store, step.workflow_run) if step else None
    if step is None or run is None or step.status != step_runs.WAITING:
        raise ValueError(f"decision #{decision.id}: the step no longer waits")
    definition = run.definition_of(step)
    comment = ""
    if "gate" in definition and chosen not in decision.options:
        first, _, rest = chosen.partition("\n")
        first = decisions.choose(decision.options, first)
        if first in (APPROVE, STOP):
            raise ValueError(f"'{first}' takes no comment: send comments with '{SEND_BACK}'")
        comment = rest.strip() if first == SEND_BACK else chosen
        chosen = SEND_BACK
    if chosen not in decision.options:
        listed = " or ".join(f"'{option}'" for option in decision.options)
        raise ValueError(f"decision #{decision.id} takes {listed}")
    if chosen == STOP:
        return chosen, _stopping(store, run, step, agent, decision.id)
    if chosen == RETRY and "agent" in definition:

        def retry() -> None:
            seat(store, run, step, agent)  # first: it may refuse, and the step waits on
            with store.transaction() as conn:
                step_runs.again(conn, step)

        message = (
            f"Decision #{decision.id} — the owner chose: {RETRY}.\n"
            f"Start step `{step.step}` again, as your brief says."
        )
        return chosen, decisions.Delivery(message, retry)
    recorded = f"{chosen}\n{comment}" if comment else chosen

    def move() -> None:
        where = f"Gate `{step.step}`" if "gate" in definition else f"Step `{step.step}`"
        where = "The end" if run.is_end(step) else where
        said = f": {fit_line(comment, NOTE_CHARS)}" if comment else ""
        if chosen == RETRY:
            for row in step_runs.inside(store, step):
                _drop(store, row)
        with store.transaction() as conn:
            record.chat_note(conn, run.chat_id, f"{where}, you chose: {chosen}{said}")
            if chosen == RETRY:  # a block's: new agents, from the chat's worktree
                step_runs.anew(conn, step)
            elif chosen == JOIN:
                step_runs.go_on(conn, step)
            elif chosen == TRY_END:
                step_runs.recheck(conn, step)
            else:
                outcome = {
                    APPROVE: step_runs.APPROVED,
                    SEND_BACK: step_runs.SENT_BACK,
                    MORE: step_runs.AGAIN,
                    GO_ON: step_runs.PASSED,
                }[chosen]
                step_runs.answered(conn, step, outcome, comment or None)

    return recorded, decisions.Delivery(None, move)


def prepare_stop(
    store: Store, decision: decisions.Decision, agent: Agent
) -> tuple[str, decisions.Delivery]:
    """The owner stops the workflow where its step's work was not done (done_means.STOP). Raises
    ValueError."""
    led = step_runs.led_by(store, agent.id)
    if led is None:
        raise ValueError(f"decision #{decision.id}: the workflow has ended")
    return STOP, _stopping(store, *led, agent, decision.id)


def unfinished(store: Store, lead: Agent) -> bool:
    """Whether the lead's step still has to hand over what it declares (core/done_stop.py)."""
    led = step_runs.led_by(store, lead.id)
    return led is not None and bool(_missing(store, *led, lead))


def _stopping(
    store: Store, run: WorkflowRun, step: StepRun, agent: Agent, decision_id: int
) -> decisions.Delivery:
    """The owner stops the workflow at `step`: the lead hears of it, a parallel step's agent does
    not, and the steps beside it stop too."""

    def stop() -> None:
        current = step_runs.current(store, run.id)
        for row in step_runs.inside(store, current) if current else []:
            _drop(store, row)
        with store.transaction() as conn:
            step_runs.stop(conn, step)
        _release(store, run)
        if step.block is not None:
            _note(store, run, f"You stopped the workflow at step `{step.step}`.")

    message = (
        f"Decision #{decision_id} — the owner chose: {STOP}.\n"
        f"The workflow `{run.workflow}` stopped at step `{step.step}`. Tell the owner where the"
        " work stands, then go on as they ask."
    )
    return decisions.Delivery(message if step.block is None else None, stop)


def answered(store: Store, agent_id: str, launch: Launch) -> None:
    """After an answer that started no turn (`prepare`): move the chat of `agent_id` on. A
    failure is printed: the next sweep goes on from here."""
    try:
        run_ended(store, agent_id, launch)
    except Exception as exc:
        print(f"moving the workflow of {agent_id} on failed: {exc!r}", file=sys.stderr)


# -- results --------------------------------------------------------------------------------


def give_result(store: Store, agent: Agent, result: str) -> dict[str, Any]:
    """Record the result the current step's lead, or a parallel step's agent, gives (the
    step_result tool). Raises StepError for an agent that leads no step, a step that declares no
    results, or a result it does not declare."""
    led = step_runs.led_by(store, agent.id)
    if led is None or led[1].status != step_runs.RUNNING:
        raise StepError("you lead no step of a workflow: there is no result to give")
    run, step = led
    declared = run.definition_of(step).get("results") or []
    if not declared:
        raise StepError(f"step '{step.step}' declares no results: just end your turn")
    if result not in declared:
        raise StepError(f"step '{step.step}' takes one of: {', '.join(declared)}")
    step_runs.set_result(store, step, result)
    return {"step": step.step, "result": result}


def results_of(store: Store, agent: Agent) -> list[str]:
    """The results the agent's current step declares; [] when it leads none or none are."""
    led = step_runs.led_by(store, agent.id)
    return list(led[0].definition_of(led[1]).get("results") or []) if led else []
