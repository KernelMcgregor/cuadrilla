"""The record of a chat's runs of a workflow with steps (tables `workflow_runs`, `step_runs` and
`step_turns`; docs/workflows.md#running). core/steps.py runs them; this module only reads and
writes the record.

A run pins the workflow as its file said when the chat started (`definition`), so an edit to
the file changes the next run, not this one. Each step's row is written before the step
starts and when it ends; a step that cannot go on waits on the owner with a decision of kind
KIND, which Retry or Stop answers.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from . import workflows
from .models import COMPACT, MESSAGE, RunStatus
from .store import Store, now
from .store import chat_of as _chat_of

KIND = "step"  # the decisions a step waits on the owner with (decisions.py)
RUNNING, WAITING, DONE, STOPPED = "running", "waiting", "done", "stopped"


@dataclass(frozen=True)
class WorkflowRun:
    id: int
    chat_id: str
    workflow: str
    definition: dict[str, Any]
    task: str
    provider: str
    model: str | None
    effort: str | None
    status: str
    created_at: str
    ended_at: str | None

    @property
    def steps(self) -> list[dict[str, Any]]:
        return self.definition["steps"]

    @property
    def end(self) -> dict[str, Any]:
        return self.definition["end"]

    def pinned(self) -> workflows.Workflow:
        """The workflow as it was when the run started."""
        return workflows.from_data(self.definition, origin="run")

    @classmethod
    def of(cls, row: sqlite3.Row) -> WorkflowRun:
        data = dict(row)
        data["definition"] = json.loads(data["definition"])
        return cls(**data)


@dataclass(frozen=True)
class StepRun:
    id: int
    workflow_run: int
    step: str
    position: int
    status: str
    started_at: str
    ended_at: str | None
    since_run: int
    start_run: int | None
    result: str | None
    retried: bool
    nudged: bool
    decision: int | None
    why: str | None

    @classmethod
    def of(cls, row: sqlite3.Row) -> StepRun:
        data = dict(row)
        data["retried"], data["nudged"] = bool(data["retried"]), bool(data["nudged"])
        return cls(**data)


def start(
    store: Store,
    chat_id: str,
    workflow: workflows.Workflow,
    task: str,
    provider: str,
    model: str | None,
    effort: str | None,
) -> WorkflowRun:
    """Record a new run of `workflow` for the chat, pinned, with its first step's row (not
    queued yet). The chat's earlier run, if any, ends as stopped."""
    stamp = now()
    with store.transaction() as conn:
        conn.execute(
            "UPDATE workflow_runs SET status = ?, ended_at = ? WHERE chat_id = ? AND status = ?",
            (STOPPED, stamp, chat_id, RUNNING),
        )
        run_id = conn.execute(
            "INSERT INTO workflow_runs (chat_id, workflow, definition, task, provider, model,"
            " effort, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                chat_id,
                workflow.name,
                json.dumps(workflow.data),
                task,
                provider,
                model,
                effort,
                RUNNING,
                stamp,
            ),
        ).lastrowid
        _add_step(conn, run_id, workflow.steps[0]["id"], 0)
    found = latest(store, chat_id)
    assert found is not None
    return found


def _add_step(conn: sqlite3.Connection, run_id: int, step: str, position: int) -> None:
    conn.execute(
        "INSERT INTO step_runs (workflow_run, step, position, status, started_at, since_run)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        (run_id, step, position, RUNNING, now(), _last_run(conn)),
    )


def _last_run(conn: sqlite3.Connection) -> int:
    return conn.execute("SELECT COALESCE(MAX(id), 0) FROM runs").fetchone()[0]


def chat_of(conn: sqlite3.Connection, agent_id: str) -> str | None:
    """The chat the agent is in (its tree's top agent, store.chat_of), when that chat has a
    workflow run; None otherwise."""
    found = _chat_of(conn, agent_id)
    if found is None:
        return None
    row = conn.execute(
        "SELECT 1 FROM workflow_runs WHERE chat_id = ? LIMIT 1", (found["chat"],)
    ).fetchone()
    return found["chat"] if row else None


def latest(store: Store, chat_id: str) -> WorkflowRun | None:
    """The chat's latest workflow run, whatever its status; None: it never ran one."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT * FROM workflow_runs WHERE chat_id = ? ORDER BY id DESC LIMIT 1", (chat_id,)
        ).fetchone()
    return WorkflowRun.of(row) if row else None


def running(store: Store) -> list[WorkflowRun]:
    """Every workflow run that has not ended, oldest first."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM workflow_runs WHERE status = ? ORDER BY id", (RUNNING,)
        ).fetchall()
    return [WorkflowRun.of(row) for row in rows]


def steps_of(store: Store, run_id: int) -> list[StepRun]:
    """The run's step rows in the order they started (a step that ran twice has two)."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM step_runs WHERE workflow_run = ? ORDER BY id", (run_id,)
        ).fetchall()
    return [StepRun.of(row) for row in rows]


def current(store: Store, run_id: int) -> StepRun | None:
    """The run's latest step row."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT * FROM step_runs WHERE workflow_run = ? ORDER BY id DESC LIMIT 1", (run_id,)
        ).fetchone()
    return StepRun.of(row) if row else None


def get_step(store: Store, step_run: int) -> StepRun | None:
    with store.connection() as conn:
        row = conn.execute("SELECT * FROM step_runs WHERE id = ?", (step_run,)).fetchone()
    return StepRun.of(row) if row else None


def by_decision(store: Store, decision_id: int) -> StepRun | None:
    """The step that waits on the owner with this decision."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT * FROM step_runs WHERE decision = ? ORDER BY id DESC LIMIT 1", (decision_id,)
        ).fetchone()
    return StepRun.of(row) if row else None


def get_run(store: Store, run_id: int) -> WorkflowRun | None:
    with store.connection() as conn:
        row = conn.execute("SELECT * FROM workflow_runs WHERE id = ?", (run_id,)).fetchone()
    return WorkflowRun.of(row) if row else None


def queue(
    conn: sqlite3.Connection, step: StepRun, lead_id: str, insert: Callable[[], int]
) -> int | None:
    """On `conn`, a transaction: queue the step's start with `insert` (it inserts the run on
    `conn` and returns its id) and record it as one the step runner queued. None, with nothing
    written, when the step is no longer running or already has a turn of its lead (someone
    else was quicker)."""
    row = conn.execute(
        "SELECT status, since_run FROM step_runs WHERE id = ?", (step.id,)
    ).fetchone()
    if row is None or row["status"] != RUNNING:
        return None
    taken = conn.execute(
        "SELECT 1 FROM runs WHERE agent_id = ? AND id > ? LIMIT 1", (lead_id, row["since_run"])
    ).fetchone()
    if taken:
        return None
    run_id = insert()
    conn.execute("UPDATE step_runs SET start_run = ? WHERE id = ?", (run_id, step.id))
    mark_own(conn, step, run_id)
    return run_id


def claim_launch(store: Store, run_id: int, pid: int) -> bool:
    """Claim a queued run that was never launched, for the process `pid` that launches it
    now; False when another process claimed or launched it first. A claimer that dies before
    the runner starts leaves a dead pid, which Store.reconcile ends as failed."""
    with store.transaction() as conn:
        cursor = conn.execute(
            "UPDATE runs SET pid = ? WHERE id = ? AND pid IS NULL AND status = ?",
            (pid, run_id, RunStatus.WAITING.value),
        )
    return cursor.rowcount == 1


def started(store: Store, step: StepRun, run_id: int) -> None:
    """Record run `run_id`, the owner's message, as the step's start."""
    with store.connection() as conn:
        conn.execute(
            "UPDATE step_runs SET start_run = ? WHERE id = ? AND start_run IS NULL",
            (run_id, step.id),
        )


def mark_own(conn: sqlite3.Connection, step: StepRun, run_id: int) -> None:
    """Record run `run_id` as one the step runner queued (record.py shows it as cuadrilla's)."""
    conn.execute(
        "INSERT OR IGNORE INTO step_turns (run_id, step_run) VALUES (?, ?)", (run_id, step.id)
    )


def is_own(conn: sqlite3.Connection, run_id: int) -> bool:
    """Whether the step runner queued run `run_id` itself."""
    return (
        conn.execute("SELECT 1 FROM step_turns WHERE run_id = ?", (run_id,)).fetchone() is not None
    )


def claim(conn: sqlite3.Connection, step: StepRun, column: str) -> bool:
    """Set the step's `retried` or `nudged` once, on `conn`; False when it was set already."""
    assert column in ("retried", "nudged")
    cursor = conn.execute(
        f"UPDATE step_runs SET {column} = 1 WHERE id = ? AND {column} = 0 AND status = ?",
        (step.id, RUNNING),
    )
    return cursor.rowcount == 1


def finish(store: Store, step: StepRun) -> bool:
    """End the running step as done; False when it is not running any more (someone else ended
    it first)."""
    with store.connection() as conn:
        cursor = conn.execute(
            "UPDATE step_runs SET status = ?, ended_at = ? WHERE id = ? AND status = ?",
            (DONE, now(), step.id, RUNNING),
        )
    return cursor.rowcount == 1


def add_step(store: Store, run: WorkflowRun, after: StepRun, position: int) -> bool:
    """Write the row of the step at `position`, which follows the ended step `after`; False
    when another process wrote the next row first."""
    with store.transaction() as conn:
        latest_id = conn.execute(
            "SELECT MAX(id) FROM step_runs WHERE workflow_run = ?", (run.id,)
        ).fetchone()[0]
        if latest_id != after.id:
            return False
        _add_step(conn, run.id, run.steps[position]["id"], position)
    return True


def end_run(store: Store, run: WorkflowRun, status: str) -> bool:
    """End the workflow run as done or stopped; False when it had ended already."""
    with store.connection() as conn:
        cursor = conn.execute(
            "UPDATE workflow_runs SET status = ?, ended_at = ? WHERE id = ? AND status = ?",
            (status, now(), run.id, RUNNING),
        )
    return cursor.rowcount == 1


def set_result(store: Store, step: StepRun, result: str) -> None:
    with store.connection() as conn:
        conn.execute("UPDATE step_runs SET result = ? WHERE id = ?", (result, step.id))


def wait(store: Store, step: StepRun, decision_id: int, why: str) -> None:
    """The step waits on the owner's answer to decision `decision_id`."""
    with store.connection() as conn:
        conn.execute(
            "UPDATE step_runs SET status = ?, decision = ?, why = ? WHERE id = ?",
            (WAITING, decision_id, why, step.id),
        )


def hold(store: Store, step: StepRun) -> bool:
    """Mark the running step as about to wait on the owner, so that no other process asks too;
    False when it is not running any more."""
    with store.connection() as conn:
        cursor = conn.execute(
            "UPDATE step_runs SET status = ? WHERE id = ? AND status = ?",
            (WAITING, step.id, RUNNING),
        )
    return cursor.rowcount == 1


def release(store: Store, step: StepRun) -> None:
    """Undo `hold` when the decision could not be recorded."""
    with store.connection() as conn:
        conn.execute(
            "UPDATE step_runs SET status = ? WHERE id = ? AND decision IS NULL",
            (RUNNING, step.id),
        )


def again(conn: sqlite3.Connection, step: StepRun) -> None:
    """On `conn`: the waiting step runs again from now, as if it had just started (the owner
    answered Retry)."""
    conn.execute(
        "UPDATE step_runs SET status = ?, started_at = ?, since_run = ?, start_run = NULL,"
        " retried = 0, nudged = 0, decision = NULL, why = NULL, result = NULL WHERE id = ?",
        (RUNNING, now(), _last_run(conn), step.id),
    )


def stop(conn: sqlite3.Connection, step: StepRun) -> None:
    """On `conn`: the step and its workflow run end as stopped (the owner answered Stop)."""
    stamp = now()
    conn.execute(
        "UPDATE step_runs SET status = ?, ended_at = ? WHERE id = ?", (STOPPED, stamp, step.id)
    )
    conn.execute(
        "UPDATE workflow_runs SET status = ?, ended_at = ? WHERE id = ? AND status = ?",
        (STOPPED, stamp, step.workflow_run, RUNNING),
    )


@dataclass(frozen=True)
class Turn:
    """One of a lead's turns in a step: not a compaction, which is no part of the work."""

    id: int
    status: RunStatus
    error: str | None
    prompt: str
    pid: int | None
    created_at: str


def turns(store: Store, agent_id: str, step: StepRun) -> list[Turn]:
    """The agent's turns since the step started, oldest first."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT r.id, r.status, r.error, r.prompt, r.pid, r.created_at FROM runs r"
            " LEFT JOIN run_meta m ON m.run_id = r.id"
            " WHERE r.agent_id = ? AND r.id > ? AND COALESCE(m.kind, ?) != ? ORDER BY r.id",
            (agent_id, step.since_run, MESSAGE, COMPACT),
        ).fetchall()
    return [Turn(**{**dict(row), "status": RunStatus(row["status"])}) for row in rows]


def spent(store: Store, agent_ids: list[str], step: StepRun) -> float:
    """What the agents' turns since the step started cost, in USD, as their programs reported."""
    marks = ", ".join("?" * len(agent_ids))
    with store.connection() as conn:
        row = conn.execute(
            f"SELECT COALESCE(SUM(cost_usd), 0) FROM runs WHERE agent_id IN ({marks}) AND id > ?",
            (*agent_ids, step.since_run),
        ).fetchone()
    return float(row[0])
