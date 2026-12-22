"""Each agent's checklist (table `checklists`): the steps of its work and how far they are.

An agent's steps come from its CLI's own todo or plan events, which each provider reads into a
models.Checklist; the runner stores them here as they arrive (`update`). An agent whose CLI
reported none is shown its lead's plan instead (`from_plan`): the entries of the plan's Team
section, one slice of work per agent, each as far as the agent that has it.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from . import plan_guard, plans
from .models import DONE, IN_PROGRESS, PENDING, REMOVED, Agent, Checklist, Run
from .redact import redact
from .store import Store, now
from .textfmt import fit_line

STEPS_LIMIT, TEXT_LIMIT = 100, 300  # a list is shown, not archived


@dataclass(frozen=True)
class Stored:
    """An agent's own checklist, as it was last reported: `steps` as {key, text, state}."""

    run_id: int | None = None
    session_id: str | None = None
    updated_at: str | None = None
    steps: list[dict[str, Any]] = field(default_factory=list)


def _stored(row: Any) -> Stored:
    return Stored(row["run_id"], row["session_id"], row["updated_at"], json.loads(row["steps"]))


def merged(old: Sequence[Mapping[str, Any]], change: Checklist) -> list[dict[str, Any]]:
    """The steps after `change`: its own when it is the whole list, else `old` with the steps
    it names by key added, changed or removed."""
    steps = [dict(step) for step in old] if change.merge else []
    by_key = {step["key"]: step for step in steps if step["key"] is not None}
    for step in change.steps:
        known = by_key.get(step.key) if step.key is not None else None
        if step.state == REMOVED:
            if known:
                steps.remove(known)
                del by_key[step.key]
            continue
        text = fit_line(redact(step.text), TEXT_LIMIT) if step.text else None
        if known:
            known["text"] = text or known["text"]
            known["state"] = step.state or known["state"]
        elif text:
            added = {"key": step.key, "text": text, "state": step.state or PENDING}
            steps.append(added)
            if step.key is not None:
                by_key[step.key] = added
    return steps[:STEPS_LIMIT]


def update(store: Store, run: Run, change: Checklist, session_id: str | None) -> None:
    """Store what the agent's CLI reported in `run`. A change to single steps starts a new list
    in another session, whose keys mean other steps, and, for a new step, once an earlier turn
    has done every step."""
    with store.transaction() as conn:
        # Its agent may have been deleted while the turn was ending.
        if not conn.execute("SELECT 1 FROM agents WHERE id = ?", (run.agent_id,)).fetchone():
            return
        row = conn.execute(
            "SELECT * FROM checklists WHERE agent_id = ?", (run.agent_id,)
        ).fetchone()
        before = _stored(row) if row else Stored()
        old = before.steps if before.session_id == session_id else []
        keys = {step["key"] for step in old}
        adds = any(step.text and step.key not in keys for step in change.steps)
        if adds and before.run_id != run.id and all(step["state"] == DONE for step in old):
            old = []
        steps = json.dumps(merged(old, change), ensure_ascii=False)
        conn.execute(
            "INSERT INTO checklists (agent_id, run_id, session_id, updated_at, steps)"
            " VALUES (?, ?, ?, ?, ?) ON CONFLICT(agent_id) DO UPDATE SET run_id = excluded.run_id,"
            " session_id = excluded.session_id, updated_at = excluded.updated_at,"
            " steps = excluded.steps",
            (run.agent_id, run.id, session_id, now(), steps),
        )


def read(store: Store, agent_ids: Iterable[str]) -> dict[str, Stored]:
    """The agents' own checklists; one that never had any is missing."""
    ids = tuple(agent_ids)
    marks = ", ".join("?" * len(ids))
    with store.connection() as conn:
        rows = conn.execute(f"SELECT * FROM checklists WHERE agent_id IN ({marks})", ids).fetchall()
    return {row["agent_id"]: _stored(row) for row in rows}


# -- the lead's plan ------------------------------------------------------------------------

_TEAM = re.compile(
    r"^##\s+Team\s*#*\s*$(.*?)(?=^##\s|\Z)", re.MULTILINE | re.DOTALL | re.IGNORECASE
)
_HEADING = re.compile(r"^###\s+(.+?)\s*#*\s*$", re.MULTILINE)
_ITEM = re.compile(r"^(?:[-*+]|\d+[.)])\s+(.+)$", re.MULTILINE)
_MARKS = re.compile(r"\*\*|__|`")


def plan_steps(plan: str) -> list[str]:
    """The entries of the plan's Team section, one line each: its `###` headings, else the items
    of its list (not the nested ones)."""
    team = _TEAM.search(plan)
    if not team:
        return []
    found = _HEADING.findall(team.group(1)) or _ITEM.findall(team.group(1))
    return [fit_line(redact(_MARKS.sub("", text)), TEXT_LIMIT) for text in found][:STEPS_LIMIT]


def lead_plan(store: Store, lead: Agent) -> list[str]:
    """The steps of the plan the lead works from: its last submitted one once approved, else
    the one it wrote without a review (task_workflow.workflow_brief). None yet: []."""
    if lead.plan_state is not None:
        return []
    folder = plans.plans_dir(store, lead)
    try:
        numbered = plan_guard.numbered(str(folder), lead.id)
        path = numbered[max(numbered)] if numbered else folder / f"{lead.id}-plan.md"
        with open(path, encoding="utf-8") as file:
            return plan_steps(file.read(plans.PLAN_CHARS))
    except OSError, UnicodeDecodeError:
        return []


def _names(text: str, name: str | None) -> bool:
    return bool(name) and bool(re.search(rf"(?<!\w){re.escape(name)}(?!\w)", text, re.IGNORECASE))


def owners(steps: Sequence[str], lead: Agent, team: Sequence[Agent]) -> list[Agent | None]:
    """Who has each step: the lead, when the entry begins with it; else the agent the entry
    names, by its name or title, else by its role. An agent has one step at most; None: nobody
    started on it has been found."""
    found: list[Agent | None] = [
        lead if re.match(r"(the\s+)?lead\b", step, re.IGNORECASE) else None for step in steps
    ]
    left = list(team)
    for named in (lambda agent: (agent.name, agent.title), lambda agent: (agent.role,)):
        for index, step in enumerate(steps):
            if found[index] is not None:
                continue
            for agent in left:
                if any(_names(step, name) for name in named(agent)):
                    found[index] = agent
                    left.remove(agent)
                    break
    return found


def step_state(status: str | None) -> str:
    """A step's state from the status of the agent that has it (timeline.agent_state)."""
    if status in ("running", "waiting"):
        return IN_PROGRESS
    return DONE if status == "done" else PENDING


def from_plan(
    store: Store, lead: Agent, team: Sequence[Agent], statuses: Mapping[str, str]
) -> dict[str, list[dict[str, Any]]]:
    """The steps the lead's plan gives each agent, as {text, state}: all of them to the lead,
    and to a worker the one it has. An agent without any is missing."""
    steps = lead_plan(store, lead)
    if not steps:
        return {}
    has = owners(steps, lead, team)
    shown = [
        {"text": text, "state": step_state(statuses.get(agent.id) if agent else None)}
        for text, agent in zip(steps, has, strict=True)
    ]
    given = {
        agent.id: [step]
        for step, agent in zip(shown, has, strict=True)
        if agent is not None and agent.id != lead.id
    }
    return {lead.id: shown, **given}
