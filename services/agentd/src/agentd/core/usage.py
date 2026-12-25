"""What a period was spent on, as the desktop app's Usage view shows it (docs/design/20): its
chats, the time their agents worked, the spend of each day by program, each workflow, and what a
merged chat cost on average. Built on the recorded usage, like the cost report (core/costs.py):
cost as the CLIs report it, so a Codex turn has its tokens and no cost, never $0.00.

A chat is a task of the ledger (core/ledger.py): the agent at the root of its project's tree with
every agent under it. Agent time is the time of its turns; agents that work side by side each count.

A chat counts as merged once the service did it or was told: its workflow's end merged it, or it
was cleaned up after its pull request (`note_merged`). Cleaning up deletes the chat's workers, and
what they spent then has no dates, so what the whole chat had cost is written down with the merge."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from .. import task_workflow
from ..errors import OrchestratorError
from ..models import TOKEN_FIELDS, Agent
from ..store import Store
from . import costs, ledger
from .costs import Facade


def _workflow(lead: Agent) -> str | None:
    """The workflow of the chat it leads; None for what is no chat (the orchestrator, an agent
    started on its own, the project's long-lived lead)."""
    if lead.project is None or lead.role != ledger.LEAD_ROLE or not task_workflow.leads_task(lead):
        return None
    return lead.workflow or task_workflow.DEFAULT


def note_merged(store: Store, lead: Agent) -> None:
    """Write down that the chat `lead` leads was merged, with what it cost until now. Merged
    again, after more work, it is one merge: the last."""
    if lead.project is None:
        return
    agents = {agent.id: agent for agent in store.list_agents()}
    costs_of = [
        record["cost_usd"]
        for record in store.usage_records(project=lead.project)
        if (agent := agents.get(record["agent_id"])) and ledger.root_of(agent, agents).id == lead.id
    ]
    known = [cost for cost in costs_of if cost is not None]
    store.add_merge(lead.id, lead.project, _workflow(lead), sum(known) if known else None)


def _seconds(turn: dict[str, Any], since: datetime, until: datetime) -> float:
    """How long the turn ran within the period; one that still runs, until now."""
    begun = max(_moment(turn["started_at"]), since)
    ended = min(_moment(turn["ended_at"]) if turn["ended_at"] else until, until)
    return max(0.0, (ended - begun).total_seconds())


def _moment(stored: str) -> datetime:
    moment = datetime.fromisoformat(stored)
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def _spend(**fields: Any) -> dict[str, Any]:
    return {**fields, "turns": 0, "unpriced": 0, "tokens": 0, "cost_usd": None}


def _add(row: dict[str, Any], record: dict[str, Any]) -> None:
    row["turns"] += 1
    row["tokens"] += sum(record[key] or 0 for key in TOKEN_FIELDS)
    if record["cost_usd"] is None:
        row["unpriced"] += 1
    else:
        row["cost_usd"] = (row["cost_usd"] or 0) + record["cost_usd"]


def usage(orch: Facade, since: str) -> dict[str, Any]:
    """The period from the local day `since` (YYYY-MM-DD) to now: {since, until (today), total,
    agents, seconds, days, series, programs, chats, merged, workflows, cheapest, budgets}.

    `total` and every row have turns, unpriced (those without a reported cost), tokens and
    cost_usd (None: none reported). `series`: {day: {program: row}}, only days and programs with
    turns; `programs`: their providers' names, the most tokens first. `chats`: the tasks with
    turns, the costliest first, each {id, title, project, workflow, agents, merged}. `merged`:
    how many chats were merged in the period. `workflows`: per workflow {name, chats, merged,
    per_merge_usd (the average cost of a chat merged with it; None: none merged, or none with a
    cost)}; `cheapest`: the one with the lowest average, or None."""
    day, now = costs.parse_day(since), datetime.now(UTC)
    today = now.astimezone().date()
    if not 0 <= (today - day).days <= costs.MAX_RANGE_DAYS:
        raise OrchestratorError(f"since {since}: use a day of the last ten years")
    start = costs.utc_start(day)
    agents = {agent.id: agent for agent in orch.store.list_agents()}
    total = _spend()
    chats: dict[str, dict[str, Any]] = {}
    working: dict[str, set[str]] = {}
    series: dict[str, dict[str, dict[str, Any]]] = {}
    merges = orch.store.merges(start)
    merged_ids = {merge["chat_id"] for merge in merges}

    for record in orch.store.usage_records(start):
        _add(total, record)
        agent = agents.get(record["agent_id"])
        program = agent.provider if agent else "unknown"
        cells = series.setdefault(costs.local_day(record["created_at"]), {})
        _add(cells.setdefault(program, _spend()), record)
        if agent is None:
            continue
        root = ledger.root_of(agent, agents)
        row = chats.get(root.id)
        if row is None:
            row = chats[root.id] = _spend(
                id=root.id,
                title=root.title or root.name,
                project=root.project,
                workflow=_workflow(root),
                merged=root.id in merged_ids,
            )
        _add(row, record)
        working.setdefault(root.id, set()).add(agent.id)
    for chat_id, row in chats.items():
        row["agents"] = len(working[chat_id])

    period = _moment(start)
    turns = orch.store.turn_times(start)
    programs: dict[str, int] = {}
    for cells in series.values():
        for program, cell in cells.items():
            programs[program] = programs.get(program, 0) + cell["tokens"]
    workflows = _workflows(list(chats.values()), merges)
    priced = [each for each in workflows if each["per_merge_usd"] is not None]
    return {
        "since": day.isoformat(),
        "until": today.isoformat(),
        "total": total,
        "agents": len({turn["agent_id"] for turn in turns}),
        "seconds": round(sum(_seconds(turn, period, now) for turn in turns)),
        "days": [(day + timedelta(days=n)).isoformat() for n in range((today - day).days + 1)],
        "series": series,
        "programs": sorted(programs, key=lambda name: (-programs[name], name)),
        "chats": sorted(chats.values(), key=lambda row: (-(row["cost_usd"] or 0), row["title"])),
        "merged": len(merges),
        "workflows": workflows,
        "cheapest": min(priced, key=lambda each: each["per_merge_usd"], default=None),
        "budgets": costs.budget_list(orch),
    }


def _workflows(chats: list[dict[str, Any]], merges: list[dict[str, Any]]) -> list[dict[str, Any]]:
    rows: dict[str, dict[str, Any]] = {}

    def row(name: str) -> dict[str, Any]:
        return rows.setdefault(name, _spend(name=name, chats=0, merged=0, per_merge_usd=None))

    for chat in chats:
        if chat["workflow"] is None:
            continue
        into = row(chat["workflow"])
        into["chats"] += 1
        for key in ("turns", "unpriced", "tokens"):
            into[key] += chat[key]
        if chat["cost_usd"] is not None:
            into["cost_usd"] = (into["cost_usd"] or 0) + chat["cost_usd"]
    spent: dict[str, list[float]] = {}
    for merge in merges:
        if merge["workflow"] is None:
            continue
        row(merge["workflow"])["merged"] += 1
        if merge["cost_usd"] is not None:
            spent.setdefault(merge["workflow"], []).append(merge["cost_usd"])
    for name, each in spent.items():
        rows[name]["per_merge_usd"] = sum(each) / len(each)
    return sorted(rows.values(), key=lambda each: (-(each["cost_usd"] or 0), each["name"]))
