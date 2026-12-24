"""The record of a chat's runs of a workflow with steps (tables `workflow_runs`, `step_runs` and
`step_turns`; docs/workflows.md#running). core/steps.py runs them; this module only reads and
writes the record.

A run pins the workflow as its file said when the chat started (`definition`), so an edit to
the file changes the next run, not this one. Each step's row is written before the step
starts and when it ends; a step that cannot go on waits on the owner with a decision of kind
KIND, which Retry or Stop answers.

A gate and a parallel block have a row as a step does, and each step inside a block has one too,
with the block's id in `block` and the agent that runs it in `agent_id`: "the run's step" below
means a row without a `block`. A step that runs again (a loop's next round, a gate's Send back)
gets a new row, whose `back_from` is the place of what sent the run back. The end has a row too,
at the place after the last step, with the id `end` (workflows.END).
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass, fields
from typing import Any

from . import workflows
from .models import COMPACT, MESSAGE, Agent, Run, RunStatus
from .store import Store, now
from .store import chat_of as _chat_of

KIND = "step"  # the decisions a step waits on the owner with (decisions.py)
RUNNING, WAITING, DONE, STOPPED = "running", "waiting", "done", "stopped"
# A row's `outcome`: a condition's, a gate's; AGAIN: the owner gave a loop one more round.
PASSED, FAILED, AGAIN = "passed", "failed", "again"
APPROVED, SENT_BACK = "approved", "sent_back"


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
    trial: bool = False  # started by the workflow editor's Try on an issue (core/step_end.py)

    @property
    def steps(self) -> list[dict[str, Any]]:
        return self.definition["steps"]

    @property
    def end(self) -> dict[str, Any]:
        return self.definition["end"]

    def definition_of(self, row: StepRun) -> dict[str, Any]:
        """The step of the workflow the row is a run of; for the end's row, `{id, end}`."""
        if self.is_end(row):
            return {"id": workflows.END, "end": self.end}
        step = self.steps[row.position]
        if row.block is None:
            return step
        return next(inner for inner in step["parallel"]["steps"] if inner["id"] == row.step)

    def is_end(self, row: StepRun) -> bool:
        return row.position == len(self.steps)

    def place(self, row: StepRun) -> str:
        """Where the row's step is among those that do work: `2 of 3`."""
        work = [n for n, step in enumerate(self.steps) if "agent" in step or "parallel" in step]
        return f"{sum(n <= row.position for n in work)} of {len(work)}"

    def pinned(self) -> workflows.Workflow:
        """The workflow as it was when the run started."""
        return workflows.from_data(self.definition, origin="run")

    @classmethod
    def of(cls, row: sqlite3.Row) -> WorkflowRun:
        known = {field.name for field in fields(cls)}  # a newer version may add columns
        data = {key: value for key, value in dict(row).items() if key in known}
        data["definition"] = json.loads(data["definition"])
        data["trial"] = bool(data.get("trial"))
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
    agent_id: str | None = None
    block: int | None = None
    back_from: int | None = None
    session: str | None = None
    outcome: str | None = None
    note: str | None = None
    check_pid: int | None = None
    tree: str | None = None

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
    trial: bool = False,
) -> WorkflowRun:
    """Record a new run of `workflow` for the chat, pinned, with its first step's row (not
    queued yet). The chat's earlier run, if any, ends as stopped. `trial`: a try of the
    workflow (WorkflowRun.trial)."""
    stamp = now()
    with store.transaction() as conn:
        conn.execute(
            "UPDATE workflow_runs SET status = ?, ended_at = ? WHERE chat_id = ? AND status = ?",
            (STOPPED, stamp, chat_id, RUNNING),
        )
        run_id = conn.execute(
            "INSERT INTO workflow_runs (chat_id, workflow, definition, task, provider, model,"
            " effort, status, created_at, trial) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
                1 if trial else None,
            ),
        ).lastrowid
        _add_step(conn, run_id, workflow.steps[0]["id"], 0)
    found = latest(store, chat_id)
    assert found is not None
    return found


def _add_step(
    conn: sqlite3.Connection,
    run_id: int,
    step: str,
    position: int,
    back_from: int | None = None,
    block: int | None = None,
    agent_id: str | None = None,
) -> None:
    conn.execute(
        "INSERT INTO step_runs (workflow_run, step, position, status, started_at, since_run,"
        " back_from, block, agent_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (run_id, step, position, RUNNING, now(), _last_run(conn), back_from, block, agent_id),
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
    """The run's rows in the order they started, those inside parallel blocks too (a step that
    ran twice has two)."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM step_runs WHERE workflow_run = ? ORDER BY id", (run_id,)
        ).fetchall()
    return [StepRun.of(row) for row in rows]


def current(store: Store, run_id: int) -> StepRun | None:
    """The run's latest step (not one inside a parallel block)."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT * FROM step_runs WHERE workflow_run = ? AND block IS NULL"
            " ORDER BY id DESC LIMIT 1",
            (run_id,),
        ).fetchone()
    return StepRun.of(row) if row else None


def inside(store: Store, block: StepRun) -> list[StepRun]:
    """The rows of the steps the parallel block runs, in the workflow's order."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM step_runs WHERE block = ? ORDER BY id", (block.id,)
        ).fetchall()
    return [StepRun.of(row) for row in rows]


def parallel_step(store: Store, agent_id: str) -> StepRun | None:
    """The step inside a parallel block that the agent was started for, whatever its status;
    None for any other agent."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT * FROM step_runs WHERE agent_id = ? AND block IS NOT NULL"
            " ORDER BY id DESC LIMIT 1",
            (agent_id,),
        ).fetchone()
    return StepRun.of(row) if row else None


def in_open_block(conn: sqlite3.Connection, agent_id: str) -> bool:
    """On `conn`: whether the agent runs a step of a parallel block that has not ended (it runs
    or waits on the owner), or owns the worktree the block's steps join in."""
    row = conn.execute(
        "SELECT 1 FROM step_runs s JOIN step_runs b ON b.id = s.block"
        " WHERE (s.agent_id = ? OR b.agent_id = ?) AND b.status IN (?, ?) LIMIT 1",
        (agent_id, agent_id, RUNNING, WAITING),
    ).fetchone()
    return row is not None


def led_by(store: Store, agent_id: str) -> tuple[WorkflowRun, StepRun] | None:
    """The step the agent leads in a run that goes on: the current one for a chat's lead (a gate
    or a parallel block included), its own for the agent of a parallel step. None: it leads
    none."""
    run = latest(store, agent_id)
    step = current(store, run.id) if run else parallel_step(store, agent_id)
    if run is None and step is not None:
        run = get_run(store, step.workflow_run)
    if run is None or step is None or run.status != RUNNING:
        return None
    return run, step


def rounds(rows: list[StepRun], position: int) -> int:
    """Which round the loop of the step at `position` is in, the first being 1. What comes later
    (another loop, a gate) and sends the run back to before it starts its rounds again."""
    count = 1
    for row in rows:
        if row.block is not None or row.back_from is None or row.position > position:
            continue
        if row.back_from == position:
            count += 1
        elif row.back_from > position:
            count = 1
    return count


def sent_back(rows: list[StepRun], row: StepRun) -> StepRun | None:
    """The row that what sent the run back started, when `row` runs in the round that followed;
    None: nothing sent it back, or the run has passed that place again."""
    before = [each for each in rows if each.block is None and each.id <= (row.block or row.id)]
    found = next((each for each in reversed(before) if each.back_from is not None), None)
    if found is None or row.position > found.back_from:
        return None
    return found


def sender(rows: list[StepRun], back: StepRun) -> StepRun | None:
    """The row of the loop's step or the gate that sent the run back to `back`."""
    return next(
        (
            each
            for each in reversed(rows)
            if each.id < back.id and each.block is None and each.position == back.back_from
        ),
        None,
    )


def checking(store: Store) -> set[str]:
    """The chats whose run is being judged or joined by a process now."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT DISTINCT w.chat_id FROM workflow_runs w JOIN step_runs s"
            " ON s.workflow_run = w.id"
            " LEFT JOIN step_runs b ON b.id = s.block"
            " WHERE w.status = ? AND s.check_pid IS NOT NULL AND s.outcome IS NULL"
            " AND (b.id IS NULL OR b.status = ?)",  # not a step whose block went on without it
            (RUNNING, RUNNING),
        ).fetchall()
    return {row["chat_id"] for row in rows}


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


def finish(store: Store, step: StepRun, session: str | None = None) -> bool:
    """End the running step as done, with its lead's session; False when it is not running any
    more (someone else ended it first)."""
    with store.connection() as conn:
        cursor = conn.execute(
            "UPDATE step_runs SET status = ?, ended_at = ?, session = ?, check_pid = NULL"
            " WHERE id = ? AND status = ?",
            (DONE, now(), session, step.id, RUNNING),
        )
    return cursor.rowcount == 1


def add_step(
    store: Store, run: WorkflowRun, after: StepRun, position: int, back_from: int | None = None
) -> bool:
    """Write the row of the step at `position`, which follows the ended step `after`;
    `back_from`: the place of what sent the run back to it. False when another process wrote
    the next row first, or the run has ended."""
    with store.transaction() as conn:
        latest_id = conn.execute(
            "SELECT MAX(s.id) FROM step_runs s JOIN workflow_runs w ON w.id = s.workflow_run"
            " WHERE w.id = ? AND w.status = ? AND s.block IS NULL",
            (run.id, RUNNING),
        ).fetchone()[0]
        if latest_id != after.id:
            return False
        step_id = workflows.END if position == len(run.steps) else run.steps[position]["id"]
        _add_step(conn, run.id, step_id, position, back_from)
    return True


def without_turn(store: Store, chat_id: str, prompt: str) -> Run:
    """The owner's message to the chat, as a run that ended at once and started no turn: it never
    started, so it was never launched; its parents have nothing to hear (core/steps.py)."""
    with store.transaction() as conn:
        run_id = store.insert_run(conn, chat_id, prompt)
        conn.execute(
            "UPDATE runs SET status = ?, ended_at = ? WHERE id = ?",
            (RunStatus.DONE.value, now(), run_id),
        )
        conn.execute("UPDATE run_meta SET checked = 1 WHERE run_id = ?", (run_id,))
    run = store.get_run(run_id)
    assert run is not None
    return run


def fan_out(
    store: Store, block: StepRun, agents: list[tuple[str, Agent]], into: str | None
) -> bool:
    """Add the agents of the running block's steps, each (step id, agent), with their rows;
    `into`: the agent whose worktree they will join in, when the chat has one. False, with
    nothing written, when the block has them already or no longer runs."""
    with store.transaction() as conn:
        row = conn.execute("SELECT status FROM step_runs WHERE id = ?", (block.id,)).fetchone()
        taken = conn.execute("SELECT 1 FROM step_runs WHERE block = ? LIMIT 1", (block.id,))
        if row is None or row["status"] != RUNNING or taken.fetchone():
            return False
        for step, agent in agents:
            store.insert_agent(conn, agent)
            _add_step(
                conn, block.workflow_run, step, block.position, block=block.id, agent_id=agent.id
            )
        conn.execute("UPDATE step_runs SET agent_id = ? WHERE id = ?", (into, block.id))
    return True


def judge(store: Store, step: StepRun, outcome: str, note: str | None = None) -> bool:
    """Record what the done step's condition came to, once; False when it was judged already."""
    with store.connection() as conn:
        cursor = conn.execute(
            "UPDATE step_runs SET outcome = ?, note = ?, check_pid = NULL"
            " WHERE id = ? AND status = ? AND outcome IS NULL",
            (outcome, note, step.id, DONE),
        )
    return cursor.rowcount == 1


def answered(conn: sqlite3.Connection, step: StepRun, outcome: str, note: str | None) -> bool:
    """On `conn`: end the waiting step as done with the owner's answer (a gate's, or a loop's
    whose rounds were used up); False when it does not wait any more."""
    cursor = conn.execute(
        "UPDATE step_runs SET status = ?, ended_at = ?, outcome = ?, note = COALESCE(?, note),"
        " decision = NULL, why = NULL WHERE id = ? AND status = ?",
        (DONE, now(), outcome, note, step.id, WAITING),
    )
    return cursor.rowcount == 1


def claim_work(store: Store, step: StepRun, pid: int, dead: int | None = None) -> bool:
    """Claim judging or joining the step for the process `pid`; `dead`: the process that had
    claimed it and is gone. False when another one has it, or the step has moved on since `step`
    was read: a late claim on a joined block would pass for its loop's check."""
    with store.connection() as conn:
        cursor = conn.execute(
            "UPDATE step_runs SET check_pid = ?"
            " WHERE id = ? AND check_pid IS ? AND status = ? AND outcome IS ?",
            (pid, step.id, dead, step.status, step.outcome),
        )
    return cursor.rowcount == 1


def set_work(store: Store, step: StepRun, pid: int | None) -> None:
    """The process that judges the step now; None: none does."""
    with store.connection() as conn:
        conn.execute(
            "UPDATE step_runs SET check_pid = ? WHERE id = ? AND outcome IS NULL", (pid, step.id)
        )


def choose(store: Store, block: StepRun, step: StepRun) -> str:
    """Record `step` as the one whose work the block takes, unless one was chosen; the id of
    the chosen step."""
    with store.transaction() as conn:
        conn.execute(
            "UPDATE step_runs SET result = ? WHERE id = ? AND result IS NULL", (step.step, block.id)
        )
        row = conn.execute("SELECT result FROM step_runs WHERE id = ?", (block.id,)).fetchone()
    return row["result"]


def joined(store: Store, block: StepRun, agent_id: str) -> None:
    """The block's steps joined in the worktree of `agent_id`."""
    with store.connection() as conn:
        conn.execute("UPDATE step_runs SET agent_id = ? WHERE id = ?", (agent_id, block.id))


def drop(store: Store, step: StepRun) -> bool:
    """End a step whose work is not taken as stopped; False when it had ended."""
    with store.connection() as conn:
        cursor = conn.execute(
            "UPDATE step_runs SET status = ?, ended_at = ? WHERE id = ? AND status IN (?, ?)",
            (STOPPED, now(), step.id, RUNNING, WAITING),
        )
    return cursor.rowcount == 1


def end_run(store: Store, run: WorkflowRun, status: str) -> bool:
    """End the workflow run as done or stopped; False when it had ended already."""
    with store.connection() as conn:
        cursor = conn.execute(
            "UPDATE workflow_runs SET status = ?, ended_at = ? WHERE id = ? AND status = ?",
            (status, now(), run.id, RUNNING),
        )
    return cursor.rowcount == 1


def set_tree(store: Store, step: StepRun, tree: str) -> None:
    """Record a read-only step's worktrees as they are when it starts (core/read_only.py)."""
    with store.connection() as conn:
        conn.execute("UPDATE step_runs SET tree = ? WHERE id = ?", (tree, step.id))


def set_result(store: Store, step: StepRun, result: str) -> None:
    with store.connection() as conn:
        conn.execute("UPDATE step_runs SET result = ? WHERE id = ?", (result, step.id))


def wait(
    store: Store, step: StepRun, why: str, ask: Callable[[sqlite3.Connection], int]
) -> int | None:
    """Have the step (running, or done with its loop's rounds used up) wait on the owner's answer
    to the decision that `ask` inserts on the same transaction; its id. None, with nothing asked,
    when the step is no longer as `step` has it: another process was quicker."""
    with store.transaction() as conn:
        cursor = conn.execute(
            "UPDATE step_runs SET status = ?, why = ? WHERE id = ? AND status = ? AND outcome IS ?",
            (WAITING, why, step.id, step.status, step.outcome),
        )
        if cursor.rowcount != 1:
            return None
        decision_id = ask(conn)
        conn.execute("UPDATE step_runs SET decision = ? WHERE id = ?", (decision_id, step.id))
    return decision_id


def again(conn: sqlite3.Connection, step: StepRun) -> None:
    """On `conn`: the waiting step runs again from now, as if it had just started (the owner
    answered Retry)."""
    conn.execute(
        "UPDATE step_runs SET status = ?, started_at = ?, since_run = ?, start_run = NULL,"
        " retried = 0, nudged = 0, decision = NULL, why = NULL, result = NULL, outcome = NULL,"
        " note = NULL WHERE id = ?",
        (RUNNING, now(), _last_run(conn), step.id),
    )


def anew(conn: sqlite3.Connection, block: StepRun) -> None:
    """On `conn`: the waiting block ends as stopped, and a new row starts it again with new
    agents (the owner answered Retry)."""
    cursor = conn.execute(
        "UPDATE step_runs SET status = ?, ended_at = ? WHERE id = ? AND status = ?",
        (STOPPED, now(), block.id, WAITING),
    )
    if cursor.rowcount == 1:
        _add_step(conn, block.workflow_run, block.step, block.position)


def recheck(conn: sqlite3.Connection, step: StepRun) -> None:
    """On `conn`: the waiting end is judged again from its start (the owner answered that it may
    be tried again)."""
    conn.execute(
        "UPDATE step_runs SET status = ?, outcome = NULL, note = NULL, decision = NULL,"
        " why = NULL, check_pid = NULL WHERE id = ? AND status = ?",
        (DONE, step.id, WAITING),
    )


def go_on(conn: sqlite3.Connection, step: StepRun) -> None:
    """On `conn`: the waiting block runs on with the steps it has (the owner answered that it may
    join them now)."""
    conn.execute(
        "UPDATE step_runs SET status = ?, decision = NULL, why = NULL WHERE id = ?",
        (RUNNING, step.id),
    )


def stop(conn: sqlite3.Connection, step: StepRun) -> None:
    """On `conn`: the step, whatever runs or waits beside it, and the workflow run end as
    stopped (the owner answered Stop, or a gate's time ran out)."""
    stamp = now()
    conn.execute(
        "UPDATE step_runs SET status = ?, ended_at = ? WHERE id = ?"
        " OR (workflow_run = ? AND status IN (?, ?))",
        (STOPPED, stamp, step.id, step.workflow_run, RUNNING, WAITING),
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
