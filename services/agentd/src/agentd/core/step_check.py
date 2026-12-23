"""Runs the commands a done workflow step is judged by, in a process of its own
(`python -m agentd.core.step_check STEP_RUN`, started by launcher.launch_check): a test suite may
take minutes, and neither the runner of a turn nor a request of the app waits for it. Then it
moves the chat on (steps.drive). One that dies is started again by the next sweep
(steps.resume).

A command passes when it exits with 0 within COMMAND_SECONDS; one that cannot run has failed. Its
output goes to a file of the task folder, which the next round's brief names.
"""

from __future__ import annotations

import contextlib
import os
import signal
import subprocess
import sys
from pathlib import Path

from .. import devserver, preview, step_runs
from ..step_runs import StepRun, WorkflowRun
from ..store import Store
from . import lifecycle, steps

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


def failure(store: Store, run: WorkflowRun, step: StepRun) -> str | None:
    """Run the step's commands until one fails: which one and why, in words; None: all passed."""
    folder = steps.history(store, run, step)
    cwd = steps.checked_in(store, run, step)
    for n, command in enumerate(steps.commands(steps.condition_of(run, step)), 1):
        log = folder / f"check-{n}.log"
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
    why = failure(store, run, step)
    step_runs.judge(store, step, step_runs.FAILED if why else step_runs.PASSED, why)
    steps.drive(store, run.chat_id, launch)


if __name__ == "__main__":
    main(int(sys.argv[1]))
