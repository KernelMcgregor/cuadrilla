"""The token ledger the IDE shows: the recorded spend per task, agent and day, the week's
spend against the weekly limit, and flags for expensive patterns. Built on the cost report
(core/costs.py), so its figures are the report's: recorded usage, cost as the CLIs report it.

A task is an agent at the root of its project's tree (a lead, or an agent started on its own)
with every agent under it, archived ones too; the orchestrator, in no project, is a task of
its own. Deleted agents' spend keeps no parent: it has one row per project.

The week begins on Monday at local midnight. Its limit (`weekly_limit_usd`, a global
setting) is entered by hand, as no provider reports its plan's limit; it counts reported
cost only, so Codex turns, which report none, are left out of it. Deleted agents' spend is
left out of the week too, since it has no dates, while the total and the task rows hold it:
the week can be below them.

A task's estimate (`estimate_usd`, on its root agent) is set by its lead after sizing it
(the `set_task_estimate` MCP tool) or by the owner (`cuadrilla estimate`).

Flags: `lead_context`, a lead whose context grew in each of its last GROWING_TURNS turns
and stands at half the point where it is compacted (half its context window when it never
is); `task_estimate`, a task, not archived, whose reported cost passed its estimate. More
kinds follow when what they read exists: message budgets (#134).
"""

from __future__ import annotations

import math
from datetime import date, datetime, timedelta
from itertools import pairwise
from typing import Any

from .. import settings
from ..errors import OrchestratorError
from ..models import Agent
from . import costs
from .costs import Facade

DAYS_SHOWN = 14  # the days the ledger lists, today included
GROWING_TURNS = 3  # a lead's context must have grown in each of its last this many turns
CONTEXT_SHARE = 0.5  # ... and stand at this share of its compaction point (or its window)
LEAD_ROLE = "lead"


def week_start(today: date) -> date:
    """The Monday of `today`'s week."""
    return today - timedelta(days=today.weekday())


def _today() -> date:
    return datetime.now().astimezone().date()


def ledger(orch: Facade, today: date | None = None) -> dict[str, Any]:
    """The ledger: {week, tasks, agents, days, total, flags}. `agents` and `days` are rows of
    the cost report (costs.report) grouped by agent and by local day, the days limited to the
    last DAYS_SHOWN; `tasks` sums the agent rows per task (each row also has `agents`, how
    many agents it holds, and `estimate_usd`, its estimate or None); `total` is the report's;
    `week` is {start, spent_usd, limit_usd, percent} (limit and percent None without a limit);
    `flags` is a list of {kind, agent_id, project, text, ...}."""
    today = today or _today()
    by_agent = costs.report(orch, by="agent")
    since = today - timedelta(days=DAYS_SHOWN - 1)
    by_day = costs.report(orch, by="day", since=since.isoformat())
    tasks = _tasks(orch, by_agent["rows"])
    return {
        "week": _week(orch, today),
        "tasks": tasks,
        "agents": by_agent["rows"],
        "days": by_day["rows"],
        "total": by_agent["total"],
        "flags": _lead_context_flags(orch) + _estimate_flags(orch, tasks),
    }


# -- tasks ------------------------------------------------------------------------------------


def root_of(agent: Agent, agents: dict[str, Agent]) -> Agent:
    """The agent at the top of `agent`'s tree within its project (itself for the
    orchestrator); a parent cycle stops where it closes."""
    seen = {agent.id}
    while agent.project is not None and agent.parent_id is not None:
        parent = agents.get(agent.parent_id)
        if parent is None or parent.project != agent.project or parent.id in seen:
            break
        seen.add(parent.id)
        agent = parent
    return agent


def _task_row(
    key: str | None, label: str, project: str | None, removed: bool, estimate: float | None
) -> dict[str, Any]:
    return {
        "key": key,
        "label": label,
        "project": project,
        "removed": removed,
        "agents": 0,
        "turns": 0,
        "unpriced": 0,
        "tokens": dict.fromkeys(("in", "out", "cache_read", "cache_write"), 0),
        "cost_usd": None,
        "estimate_usd": estimate,
    }


def _merge(task: dict[str, Any], row: dict[str, Any]) -> None:
    task["agents"] += 1
    if task["turns"] is not None:
        task["turns"] = None if row["turns"] is None else task["turns"] + row["turns"]
    task["unpriced"] += row["unpriced"]
    for short in task["tokens"]:
        task["tokens"][short] += row["tokens"][short]
    if row["cost_usd"] is not None:
        task["cost_usd"] = (task["cost_usd"] or 0) + row["cost_usd"]


def _tasks(orch: Facade, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The agent rows of the cost report summed per task, in the report's order of their
    first agent."""
    agents = {agent.id: agent for agent in orch.store.list_agents()}
    tasks: dict[tuple[bool, str | None, str | None], dict[str, Any]] = {}
    for row in rows:
        agent = agents.get(row["key"]) if not row["removed"] else None
        if agent is None:
            key = (True, row["project"], None)
            task = tasks.setdefault(
                key, _task_row(None, costs.REMOVED_LABEL, row["project"], True, None)
            )
        else:
            root = root_of(agent, agents)
            key = (False, root.project, root.id)
            task = tasks.setdefault(
                key,
                _task_row(root.id, root.title or root.name, root.project, False, root.estimate_usd),
            )
        _merge(task, row)
    return list(tasks.values())


def set_task_estimate(orch: Facade, agent_id: str, amount: Any) -> dict[str, Any]:
    """Set the estimate in USD of the task `agent_id` belongs to (None or "": remove it). It
    is kept on the task's root. Returns {task (the root's id), estimate_usd}."""
    try:
        estimate = settings.usd_amount(amount, "the estimate")
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None
    agents = {agent.id: agent for agent in orch.store.list_agents()}
    root = root_of(orch.agent(agent_id), agents)
    orch.store.set_estimate(root.id, estimate)
    return {"task": root.id, "estimate_usd": estimate}


def task_estimate(orch: Facade, agent_id: str) -> dict[str, Any]:
    """The estimate of the task `agent_id` belongs to and what it spent: {task (the root's
    id), estimate_usd, cost_usd} (cost None while no turn of it reported one)."""
    agents = {agent.id: agent for agent in orch.store.list_agents()}
    root = root_of(orch.agent(agent_id), agents)
    rows = _tasks(orch, costs.report(orch, by="agent")["rows"])
    cost = next((row["cost_usd"] for row in rows if row["key"] == root.id), None)
    return {"task": root.id, "estimate_usd": root.estimate_usd, "cost_usd": cost}


# -- the week ---------------------------------------------------------------------------------


def _stored_limit(orch: Facade) -> float | None:
    try:
        return settings.weekly_limit(
            orch.store.get_settings(settings.GLOBAL).get(settings.WEEKLY_LIMIT)
        )
    except ValueError:
        return None  # unreadable: no limit


def _week(orch: Facade, today: date) -> dict[str, Any]:
    start = week_start(today)
    spent = orch.store.spent_since(costs.utc_start(start), None, removed=False)
    limit = _stored_limit(orch)
    return {
        "start": start.isoformat(),
        "spent_usd": spent,
        "limit_usd": limit,
        "percent": math.floor(spent / limit * 100) if limit else None,
    }


def set_weekly_limit(orch: Facade, amount: Any) -> float | None:
    """Set the weekly limit in USD (None or "": remove it), keeping the other global
    settings. Returns the limit stored."""
    try:
        limit = settings.weekly_limit(amount)
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None
    stored = orch.store.get_settings(settings.GLOBAL)
    stored.pop(settings.WEEKLY_LIMIT, None)
    if limit is not None:
        stored[settings.WEEKLY_LIMIT] = limit
    orch.store.set_settings(settings.GLOBAL, stored)
    return limit


# -- flags ------------------------------------------------------------------------------------


def _lead_context_flags(orch: Facade) -> list[dict[str, Any]]:
    archived = orch.store.archived()
    flags = []
    for agent in orch.store.list_agents():
        if agent.role != LEAD_ROLE or agent.id in archived:
            continue
        sized = [u for u in orch.store.usage_of(agent.id).values() if u.context_tokens]
        last = sized[-(GROWING_TURNS + 1) :]
        if len(last) <= GROWING_TURNS:
            continue
        sizes = [usage.context_tokens or 0 for usage in last]
        if any(later <= earlier for earlier, later in pairwise(sizes)):
            continue
        tokens = sizes[-1]
        compact_at = settings.compact_at(orch.store, agent.project)
        point = compact_at or last[-1].context_window
        if not point or tokens < point * CONTEXT_SHARE:
            continue
        # A chat's lead has a title; its name is made from the task's text.
        whose = f"{agent.title}: the lead's" if agent.title else f"{agent.name}'s"
        flags.append(
            {
                "kind": "lead_context",
                "agent_id": agent.id,
                "project": agent.project,
                "context_tokens": tokens,
                "text": (
                    f"{whose} context grew in each of its last {GROWING_TURNS} turns,"
                    f" to {tokens:,} tokens"
                ),
            }
        )
    return flags


def _estimate_flags(orch: Facade, tasks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    archived = orch.store.archived()
    flags = []
    for task in tasks:
        estimate, cost = task["estimate_usd"], task["cost_usd"]
        if estimate is None or cost is None or cost <= estimate or task["key"] in archived:
            continue
        flags.append(
            {
                "kind": "task_estimate",
                "agent_id": task["key"],
                "project": task["project"],
                "cost_usd": cost,
                "estimate_usd": estimate,
                "text": f"{task['label']}'s task spent ${cost:.2f} of its ${estimate:.2f} estimate",
            }
        )
    return flags
