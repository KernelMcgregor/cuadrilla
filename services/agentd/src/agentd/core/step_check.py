"""Checks the rules a done workflow step is judged by (rules.py), in a process of its own
(`python -m agentd.core.step_check STEP_RUN`, started by launcher.launch_check): a test suite may
take minutes, and neither the runner of a turn nor a request of the app waits for it. Then it
moves the chat on (steps.drive). One that dies is started again by the next sweep
(steps.resume).

The rules are checked in their order, until one fails. A command (`{command}`, and each of the
project's `checks` for `checks_pass`) passes when it exits with 0 within commands.COMMAND_SECONDS; one
that cannot run has failed. Its output goes to a file of the task folder, which the next round's
brief names. A rule that cannot be checked has failed.

For the workflow's end, the process also carries the end out once its rules pass
(core/step_end.py), and what it did is the row's note.
"""

from __future__ import annotations

import os
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

from .. import automation, devserver, preview, rules, step_runs
from ..models import Agent
from ..step_runs import StepRun, WorkflowRun
from ..store import Store
from . import commands, done_check, env_files, lifecycle, step_end, steps


def failure(
    store: Store, run: WorkflowRun, step: StepRun, at: str | dict[str, str] | None = None
) -> str | None:
    """Check the step's rules until one fails: which one and why, in words; None: all passed.
    `at`: the commit the base branch is at (steps.Changes)."""
    folder = steps.history(store, run, step)
    cwd = steps.checked_in(store, run, step)
    tree = steps.worktree_of(store, run, step)
    changes = steps.Changes(store, run, step, at)
    logs = iter(folder / f"check-{n}.log" for n in range(1, 10_000))
    for condition in rules.all_of(steps.condition_of(run, step)):
        rule = rules.kind(condition)
        try:
            if rule == rules.COMMAND:
                why = _run_all(store, tree, [(condition[rule], cwd)], logs)
            elif rule == rules.CHECKS:
                lead = store.get_agent(run.chat_id)
                why = _run_all(store, tree, commands.commands_of(store, lead, tree, cwd), logs)
            elif rule is not None:
                why = changes.failure(condition)
            else:
                continue
        except rules.RuleError as exc:
            why = f"`{rule}` could not be checked: {exc}"
        if why:
            return why
    return None


def end(store: Store, run: WorkflowRun, step: StepRun) -> tuple[str | None, str | None]:
    """Check the end's rules, then carry it out: why it failed (None: it did not), and the note,
    which says why or what it did."""
    merges = run.end["action"] == step_end.MERGE and not run.trial

    def fails(at: str | dict[str, str] | None = None) -> str | None:
        return failure(store, run, step, at) or (_unproven(store, run) if merges else None)

    try:
        if merges and (why := _without_ok(store, run)):
            return why, why
        return None, step_end.carry_out(store, run, fails)
    except step_end.EndError as exc:
        return str(exc), str(exc)


def _judged(store: Store, run: WorkflowRun) -> tuple[Agent, Agent, dict[str, Any]] | None:
    """The chat's lead, the agent whose worktree has its work, and the profile a merge follows."""
    lead = store.get_agent(run.chat_id)
    owner = steps.worktree_of(store, run, None)
    if lead is None or owner is None:
        return None
    return lead, owner, automation.resolve(store, lead.project, lead.id).kept()


def _without_ok(store: Store, run: WorkflowRun) -> str | None:
    """Why the owner's OK holds the merge; None: it does not. Asked before the base branch is
    merged in, which the OK does not cover."""
    judged = _judged(store, run)
    if judged is None or not done_check.needs_ok(store, *judged):
        return None
    return "done also means your OK, which it does not have"


def _unproven(store: Store, run: WorkflowRun) -> str | None:
    """Why the work, as it would be merged, does not pass what the profile says *done* means."""
    judged = _judged(store, run)
    return done_check.unproven(store, *judged, lambda: False) if judged else None


def _run_all(
    store: Store, tree: Agent | None, wanted: list[tuple[str, str]], logs: Iterator[Path]
) -> str | None:
    """Run the commands, each in its directory, until one fails: which one and why; None: all
    passed. `tree`: the agent whose worktree they check."""
    for command, cwd in wanted:
        log = next(logs)
        why = commands.run_one(command, cwd, log)
        if tree:
            env_files.clean(store, tree, log)
        if why:
            return why
    return None


def main(step_run: int) -> None:
    os.environ.pop(devserver.TURN_ENV, None)
    preview.take_secret()  # the desktop's: no command gets it
    store = Store()
    launch = lifecycle.attach(store)
    step = step_runs.get_step(store, step_run)
    run = step_runs.get_run(store, step.workflow_run) if step else None
    if step is None or run is None or run.status != step_runs.RUNNING:
        return
    if step.status != step_runs.DONE or step.outcome is not None:
        return
    step_runs.set_work(store, step, os.getpid())
    if run.is_end(step):
        why, note = end(store, run, step)
    else:
        why = note = failure(store, run, step)
    store.mark_check_settling(run.chat_id, os.getpid(), True)  # until the chat has moved on
    try:
        step_runs.judge(store, step, step_runs.FAILED if why else step_runs.PASSED, note)
        steps.drive(store, run.chat_id, launch)
    finally:
        store.mark_check_settling(run.chat_id, os.getpid(), False)


if __name__ == "__main__":
    main(int(sys.argv[1]))
