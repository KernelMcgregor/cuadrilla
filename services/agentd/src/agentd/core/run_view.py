"""The run view (docs/workflows.md#watching-a-run): a chat's workflow run and a workflow's past
runs, as the IDE shows them, read from the step record (step_runs.py) and never written.

A run's `steps` are the workflow's, as the run pinned it, each with its `state`: what its latest
row says, or `pending` when the run has not reached it or went back to before it, with what its
card says of it: its role, model, file, and the agents started during it. Its `rows` are
every step row, the end's and those inside parallel blocks too, in the order they started, each
with the agent that ran it, its time, what its turns cost and its result.

A step's cost is what its team's turns cost from its start up to the next step's: the chat's lead
and every agent below it (a parallel step's agents among them), or for a step inside a parallel
block its own agent and those below it. So a run's cost is its steps', those inside blocks not
counted twice.
"""

from __future__ import annotations

from typing import Any, Protocol

from .. import step_runs, task_workflow, workflows
from ..errors import OrchestratorError
from ..models import Agent, Project
from ..step_runs import StepRun, WorkflowRun
from ..store import Store
from . import access, chats, done_means

PENDING = "pending"
RUNS_PAGE = 20  # a workflow's runs, newest first
RUNS_PAGE_MAX = 100
SHOWN_MAX = 200_000  # characters of a gate's file


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def project(self, name: str) -> Project: ...

    def chat_lead(self, project_name: str, chat_id: str) -> Agent: ...


def chat_run(orch: Facade, project_name: str, chat_id: str) -> dict[str, Any] | None:
    """The chat's latest workflow run with steps, as `view` gives it; None: it never ran one."""
    lead = chats.chat_lead(orch, project_name, chat_id)
    run = step_runs.latest(orch.store, lead.id)
    return view(orch.store, run, lead) if run else None


def chat_checks(orch: Facade, project_name: str, chat_id: str) -> dict[str, Any] | None:
    """The chat's latest checks of what *done* means, as done_means.view gives them; None: none
    ran."""
    lead = chats.chat_lead(orch, project_name, chat_id)
    return done_means.view(orch.store, lead.id)


def workflow_runs(
    orch: Facade, project_name: str, workflow: str, limit: int = RUNS_PAGE
) -> list[dict[str, Any]]:
    """The project's chats' runs of the workflow, newest first, at most `limit` (up to
    RUNS_PAGE_MAX), each as `view` gives it."""
    project = orch.project(project_name)
    with orch.store.connection() as conn:
        rows = conn.execute(
            "SELECT w.* FROM workflow_runs w JOIN agents a ON a.id = w.chat_id"
            " WHERE a.project = ? AND w.workflow = ? ORDER BY w.id DESC LIMIT ?",
            (project.name, workflow, max(1, min(limit, RUNS_PAGE_MAX))),
        ).fetchall()
    found = []
    for row in rows:
        run = WorkflowRun.of(row)
        lead = orch.store.get_agent(run.chat_id)
        if lead is not None:
            found.append(view(orch.store, run, lead))
    return found


def gate_file(orch: Facade, project_name: str, chat_id: str, step_id: str) -> dict[str, Any]:
    """What the gate `step_id` of the chat's latest run shows for its approval: {name, text},
    at most SHOWN_MAX characters."""
    lead = chats.chat_lead(orch, project_name, chat_id)
    run = step_runs.latest(orch.store, lead.id)
    steps = run.steps if run else []
    gate = next((step["gate"] for step in steps if step["id"] == step_id and "gate" in step), {})
    if not (name := gate.get("show")):
        raise OrchestratorError(f"'{step_id}' is no gate of this chat that shows a file")
    folder = task_workflow.task_dir(lead)
    path = folder / name
    try:
        if not path.resolve().is_relative_to(folder.resolve()) or not path.is_file():
            raise FileNotFoundError(name)
        with path.open(errors="replace") as file:
            text = file.read(SHOWN_MAX)
    except OSError:
        raise OrchestratorError(f"{name} is not in the chat's folder any more") from None
    return {"name": name, "text": text}


def view(store: Store, run: WorkflowRun, lead: Agent) -> dict[str, Any]:
    """{id, workflow, status, trial, task, chat: {id, title}, created_at, ended_at, cost_usd,
    steps: [{id, kind, state, current, role, model, output, shows, read_only, splits, sub_roles, agents}], end,
    otherwise, rounds, rows: [{id, step, position, block, status, outcome,
    result, note, why, started_at, ended_at, cost_usd, agent}]}. `trial`: a try of the workflow
    on an issue, whose end delivers nothing (core/step_end.py); `kind`: agent, gate, parallel or
    branch; `role`, `model` (null: the program's own), `output` and `read_only`: an agent step's;
    `shows`: the file a gate shows (`gate_file` reads it);
    `splits`: it starts sub-agents, and `sub_roles`, the saved roles it may start; `agents`: the ids of the chat's agents started
    during its latest round, oldest first;
    `end`: what the workflow's end does (pull_request, merge, report, none); `otherwise`: `ask`
    when it waits on you if a rule fails; `rounds`: the most rounds a loop of it runs, or null;
    `current`: the run's step now (the end's row is none of `steps`); a row's `agent`: {role,
    program, model}, null for a gate, a block or the end."""
    rows = step_runs.steps_of(store, run.id)
    top = [row for row in rows if row.block is None]
    agents = store.list_agents(lead.project)
    costs = {row.id: _cost(store, agents, lead, row, top) for row in rows}
    now = top[-1] if top else None
    below = access.descendants(agents, lead.id)
    team = sorted(
        (agent for agent in agents if agent.id in below),
        key=lambda agent: (agent.created_at, agent.id),
    )
    loops = [step["loop"]["max_rounds"] for step in run.steps if "loop" in step]
    end = run.definition.get("end", {})
    return {
        "id": run.id,
        "workflow": run.workflow,
        "status": run.status,
        "trial": run.trial,
        "task": run.task,
        "chat": {"id": lead.id, "title": lead.title or lead.name},
        "created_at": run.created_at,
        "ended_at": run.ended_at,
        "cost_usd": round(sum(costs[row.id] for row in top), 6),
        "steps": [
            {
                "id": step["id"],
                "kind": next((kind for kind in workflows.KINDS if kind in step), "agent"),
                "state": _state(top, now, position),
                "current": now is not None and now.position == position,
                **_about(run, step),
                "agents": _started(team, top, now, position),
            }
            for position, step in enumerate(run.steps)
        ],
        "end": end.get("action"),
        "otherwise": end.get("otherwise"),
        "rounds": max(loops, default=None),
        "rows": [_row(store, run, row, lead, costs[row.id]) for row in rows],
    }


def _state(top: list[StepRun], now: StepRun | None, position: int) -> str:
    """A step's state: its latest row's status, or pending when the run is before it."""
    if now is None or position > now.position:
        return PENDING
    # A branch jumps over the steps before the one it goes to: they have no row.
    return next((row.status for row in reversed(top) if row.position == position), PENDING)


def _about(run: WorkflowRun, step: dict[str, Any]) -> dict[str, Any]:
    """What a step's card says of it, from the run's own copy of the workflow."""
    agent = step.get("agent") or {}
    role = (agent.get("role") or workflows.LEAD) if "agent" in step else None
    named = (run.definition.get("roles") or {}).get(role) or {}
    same = agent.get("program") in (None, run.provider)
    model = agent.get("model") or (named.get("model") or run.model if same else None)
    return {
        "role": role,
        "model": model if role else None,
        "output": step.get("output"),
        "shows": shows if (shows := (step.get("gate") or {}).get("show")) != "diff" else None,
        "read_only": bool(agent.get("read_only")),
        "splits": "sub_agents" in agent,
        "sub_roles": (agent.get("sub_agents") or {}).get("roles", []),
    }


def _started(
    team: list[Agent], top: list[StepRun], now: StepRun | None, position: int
) -> list[str]:
    """The agents started from the step's latest row up to the row after it."""
    if now is None or position > now.position:
        return []
    at = max((i for i, row in enumerate(top) if row.position == position), default=None)
    if at is None:  # a branch jumped over it
        return []
    until = top[at + 1].started_at if at + 1 < len(top) else None
    return [
        agent.id
        for agent in team
        if agent.created_at >= top[at].started_at and (until is None or agent.created_at < until)
    ]


def _cost(
    store: Store, agents: list[Agent], lead: Agent, row: StepRun, top: list[StepRun]
) -> float:
    """What the row's team spent from its start to the next step's start (or now)."""
    if row.block is None:
        team = [lead.id, *access.descendants(agents, lead.id)]
        later = [each.since_run for each in top if each.id > row.id]
        until = later[0] if later else None
    else:
        if row.agent_id is None:
            return 0.0
        team = [row.agent_id, *access.descendants(agents, row.agent_id)]
        until = None
    marks = ", ".join("?" * len(team))
    bound = "" if until is None else " AND id <= ?"
    with store.connection() as conn:
        found = conn.execute(
            f"SELECT COALESCE(SUM(cost_usd), 0) FROM runs WHERE agent_id IN ({marks})"
            f" AND id > ?{bound}",
            (*team, row.since_run, *(() if until is None else (until,))),
        ).fetchone()
    return round(float(found[0]), 6)


def _row(store: Store, run: WorkflowRun, row: StepRun, lead: Agent, cost: float) -> dict[str, Any]:
    return {
        "id": row.id,
        "step": row.step,
        "position": row.position,
        "block": row.block,
        "status": row.status,
        "outcome": row.outcome,
        "result": row.result,
        "note": row.note,
        "why": row.why,
        "started_at": row.started_at,
        "ended_at": row.ended_at,
        "cost_usd": cost,
        "agent": _agent(store, run, row, lead),
    }


def _agent(store: Store, run: WorkflowRun, row: StepRun, lead: Agent) -> dict[str, Any] | None:
    """Who ran the row: the step's role, and the program and model it ran on. A step that runs
    now is on its agent's; one that ended, on the program its session was of, and the model the
    workflow set (null: the program's or the role's)."""
    definition = run.definition_of(row).get("agent")
    if not isinstance(definition, dict):
        return None
    role = definition.get("role") or (task_workflow.BASE_ROLE if row.block else workflows.LEAD)
    who = store.get_agent(row.agent_id) if row.block is not None and row.agent_id else lead
    if row.status in (step_runs.RUNNING, step_runs.WAITING) and who is not None:
        return {"role": role, "program": who.provider, "model": who.model}
    program = (row.session or "").partition(":")[0] or definition.get("program") or run.provider
    model = definition.get("model") or (run.model if program == run.provider else None)
    return {"role": role, "program": program, "model": model}
