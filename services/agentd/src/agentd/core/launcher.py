"""Starting and stopping runner processes: one detached runner per queued run."""

from __future__ import annotations

import contextlib
import os
import signal
import subprocess
import sys
import threading
import time
from typing import Protocol

from .. import config, devserver, preview
from ..models import NOTIFICATION, Agent, Run, RunStatus
from ..store import Store, pid_alive


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def agent(self, agent_id: str) -> Agent: ...

    def run_ended(self, run_id: int, agent_id: str, recheck: bool = False) -> None: ...

    def stop_runs(self, agent_id: str) -> list[int]: ...

    @staticmethod
    def _kill(run: Run, sig: int) -> None: ...


STOP_GRACE_SECONDS = 8
# How long a stop waits for a runner that has a lead's answer and is ending the turn (see
# Store.mark_ending): its process scans and SIGTERM grace may outlast STOP_GRACE_SECONDS on a
# loaded machine, and a SIGKILL then would lose the answer.
ENDING_GRACE_SECONDS = 60


def launch(store: Store, run: Run) -> None:
    """Start the run's runner process (Orchestrator._launch; core/lifecycle passes it on as
    the `launch` of processes without the facade)."""
    log = open(config.logs_dir() / f"run-{run.id}.runner.log", "w")  # noqa: SIM115
    env = {**os.environ, "ORCH_HOME": str(config.home())}
    proc = subprocess.Popen(
        [sys.executable, "-m", "agentd.runner", str(run.id)],
        stdin=subprocess.DEVNULL,
        stdout=log,
        stderr=log,
        env=env,
        start_new_session=True,  # survives the caller; also makes a killable group
    )
    log.close()
    store.update_run(run.id, pid=proc.pid)
    # Reap the runner if this process outlives it, so a dead runner is not a zombie
    # that still looks alive to Store.reconcile().
    threading.Thread(target=proc.wait, daemon=True).start()


def launch_check(step_run: int) -> int:
    """Start the process that runs the commands a done workflow step is judged by
    (core/step_check.py), which outlives this one; its pid."""
    return _detached(["agentd.core.step_check", str(step_run)], f"step-{step_run}.check.log")


def launch_done(round_id: int) -> int:
    """Start the process that checks whether a chat's work is done (core/done_check.py), which
    outlives this one; its pid."""
    module = ["agentd.core.done_check", str(round_id)]
    return _detached(module, f"done-{round_id}.log", preview.own_env())


def launch_deliver(chat_id: str, mode: str, profile: str) -> int:
    """Start the process that pushes, opens and merges what a chat did, as its automation profile
    says (core/git_deliver.py), which outlives this one; its pid."""
    module = ["agentd.core.git_deliver", chat_id, mode, profile]
    return _detached(module, f"deliver-{chat_id}.log", preview.own_env())


def launch_sweep() -> int:
    """Start the process that removes finished chats' worktrees (core/worktree_sweep.py), which
    outlives this one; its pid."""
    return _detached(["agentd.core.worktree_sweep"], "worktree-sweep.log")


def launch_title(chat_id: str) -> int:
    """Start the process that has a model write a new chat's title (core/chat_titles.py), which
    outlives this one; its pid."""
    return _detached(["agentd.core.chat_titles", chat_id], "chat-titles.log")


def _detached(module: list[str], log_name: str, more: dict[str, str] | None = None) -> int:
    """Run a module of ours in a process that is no part of the turn this one may belong to.
    `more`: variables for it alone; it takes them out of its environment first."""
    env = {key: value for key, value in os.environ.items() if key != devserver.TURN_ENV}
    env.update(more or {})
    with open(config.logs_dir() / log_name, "w") as log:
        proc = subprocess.Popen(
            [sys.executable, "-m", *module],
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=log,
            env={**env, "ORCH_HOME": str(config.home())},
            start_new_session=True,
        )
    threading.Thread(target=proc.wait, daemon=True).start()
    return proc.pid


def stop_soon(store: Store, agent_id: str) -> None:
    """Tell every queued and running turn of the agent to stop, without waiting: each runner ends
    its own turn as stopped (as after `stop_runs`), and reconcile those that die first."""
    active = sorted(store.active_runs(agent_id), key=lambda run: -run.id)
    store.mark_stopping([run.id for run in active])
    for run in active:
        if run.pid is None:  # no runner yet: one that starts now finds it ended
            store.finish_run(run.id, RunStatus.STOPPED, error="stopped")
        else:
            _kill(run, signal.SIGTERM)


def stop(orch: Facade, agent_id: str) -> int:
    """Stop every queued and running turn of an agent. Returns how many were stopped."""
    return len(orch.stop_runs(agent_id))


def stop_runs(orch: Facade, agent_id: str) -> list[int]:
    """Stop every queued and running turn of an agent; returns their ids."""
    agent = orch.agent(agent_id)
    # Newest first, so a queued turn cannot start while the running one is going down.
    active = sorted(orch.store.active_runs(agent.id), key=lambda run: -run.id)
    # Before any signal: a runner may die of SIGTERM before its handler exists, and
    # whoever reconciles first must then take it for this stop, not for a crash.
    orch.store.mark_stopping([run.id for run in active])
    for run in active:
        orch._kill(run, signal.SIGTERM)
    began = time.monotonic()
    while running := orch.store.active_runs(agent.id):
        # A runner that died after its mark is not ending anything: the usual grace.
        ending = any(orch.store.meta(run.id).ending and pid_alive(run.pid) for run in running)
        if time.monotonic() - began >= (ENDING_GRACE_SECONDS if ending else STOP_GRACE_SECONDS):
            break
        time.sleep(0.2)
    for run in orch.store.active_runs(agent.id):
        orch._kill(run, signal.SIGKILL)
        if run.started_at is None and orch.store.meta(run.id).kind == NOTIFICATION:
            orch.store.delete_run(run.id)  # never had a turn: leave no trace
        else:
            orch.store.finish_run(run.id, RunStatus.STOPPED, error="stopped")
        orch.run_ended(run.id, agent.id)  # a deliberate stop: no recheck of the agent
    return [run.id for run in active]


def _kill(run: Run, sig: int) -> None:
    if run.pid:
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(run.pid, sig)
