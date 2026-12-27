"""Checks the rules a done workflow step is judged by (rules.py), in a process of its own
(`python -m agentd.core.step_check STEP_RUN`, started by launcher.launch_check): a test suite may
take minutes, and neither the runner of a turn nor a request of the app waits for it. Then it
moves the chat on (steps.drive). One that dies is started again by the next sweep
(steps.resume).

The rules are checked in their order, until one fails. A command (`{command}`, and each of the
project's `checks` for `checks_pass`) passes when it exits with 0 within COMMAND_SECONDS; one
that cannot run has failed. Its output goes to a file of the task folder, which the next round's
brief names. A rule that cannot be checked has failed.

For the workflow's end, the process also carries the end out once its rules pass
(core/step_end.py), and what it did is the row's note.
"""

from __future__ import annotations

import contextlib
import os
import signal
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

from .. import devserver, git, preview, repo_trees, rules, step_runs
from ..models import Agent
from ..step_runs import StepRun, WorkflowRun
from ..store import Store
from . import lifecycle, step_end, steps

COMMAND_SECONDS = 1800.0


def run_command(command: str, cwd: str, log: Path, seconds: float) -> int | None:
    """Run `command` with the shell in `cwd`, its output in `log`: its exit code, None when it
    took longer than `seconds` and was ended. What it leaves running is ended too."""
    log.parent.mkdir(parents=True, exist_ok=True)
    with open(log, "w", encoding="utf-8") as out:
        proc = subprocess.Popen(
            ["/bin/sh", "-c", command],
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            stdout=out,
            stderr=out,
            start_new_session=True,
        )
        try:
            return proc.wait(timeout=seconds)
        except subprocess.TimeoutExpired:
            return None
        finally:
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


def failure(
    store: Store, run: WorkflowRun, step: StepRun, at: str | dict[str, str] | None = None
) -> str | None:
    """Check the step's rules until one fails: which one and why, in words; None: all passed.
    `at`: the commit the base branch is at (steps.Changes)."""
    folder = steps.history(store, run, step)
    cwd = steps.checked_in(store, run, step)
    changes = steps.Changes(store, run, step, at)
    logs = iter(folder / f"check-{n}.log" for n in range(1, 10_000))
    for condition in rules.all_of(steps.condition_of(run, step)):
        rule = rules.kind(condition)
        try:
            if rule == rules.COMMAND:
                why = _run_all([(condition[rule], cwd)], logs)
            elif rule == rules.CHECKS:
                lead = store.get_agent(run.chat_id)
                why = _run_all(_checks(store, lead, steps.worktree_of(store, run, step), cwd), logs)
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
    try:
        return None, step_end.carry_out(store, run, lambda at=None: failure(store, run, step, at))
    except step_end.EndError as exc:
        return str(exc), str(exc)


def project_checks(store: Store, lead: Agent, owner: Agent, folder: Path) -> str | None:
    """Run the project's checks on the chat's work, in the worktree of `owner`, their output in
    `folder`: which one failed and why; None: all passed. Raises RuleError when it names none."""
    logs = iter(folder / f"check-{n}.log" for n in range(1, 10_000))
    return _run_all(_checks(store, lead, owner, owner.cwd), logs)


def _checks(
    store: Store, lead: Agent | None, tree: Agent | None, cwd: str
) -> list[tuple[str, str]]:
    """The project's checks, as its default branch has them, each with where it runs (`tree`: the
    agent whose worktree has the work). In a folder
    of several repositories: those of each repository the work changed in
    its worktree, and for one that names none the folder's own, in the workspace; while it changed
    none, those of every repository that names some. Raises RuleError."""
    project = store.get_project(lead.project) if lead and lead.project else None
    if project is None:
        raise rules.RuleError("the chat has no project")
    owner = None if project.git else tree
    trees = repo_trees.read(store, owner) if owner else []
    if not owner or not trees:
        return [(command, cwd) for command in rules.checks(project.path, project.git)]
    try:
        changed = [tree for tree in trees if repo_trees.touched(tree)]
    except git.GitError as exc:
        raise rules.RuleError(f"the changes cannot be read: {exc}") from None
    found = []
    for tree in changed or trees:
        own, where = rules.settings(str(tree.repo))
        shared = [] if own.checks else rules.settings(project.path, with_git=False)[0].checks
        if changed and not own.checks and not shared:
            raise rules.RuleError(
                f"{tree.name} names no checks (`checks` in {where}), nor does the folder"
            )
        found += [(command, str(tree.path)) for command in own.checks]
        found += [(command, cwd) for command in shared]
    if not found:
        raise rules.RuleError("no repository of the folder names checks, nor does the folder")
    return list(dict.fromkeys(found))


def _run_all(commands: list[tuple[str, str]], logs: Iterator[Path]) -> str | None:
    """Run the commands, each in its directory, until one fails: which one and why; None: all
    passed."""
    for command, cwd in commands:
        log = next(logs)
        try:
            code = run_command(command, cwd, log, COMMAND_SECONDS)
        except OSError as exc:
            return f"`{command}` could not run: {exc}"
        if code != 0:
            how = f"took over {COMMAND_SECONDS / 60:g} minutes" if code is None else f"exit {code}"
            return f"`{command}` failed ({how}), its output is in `{log}`"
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
    step_runs.judge(store, step, step_runs.FAILED if why else step_runs.PASSED, note)
    steps.drive(store, run.chat_id, launch)


if __name__ == "__main__":
    main(int(sys.argv[1]))
