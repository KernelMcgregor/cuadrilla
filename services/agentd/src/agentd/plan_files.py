"""Where an agent is in plan review and where its plans are (plans.py runs the review): apart from
it, for task_workflow.py and plan_first.py, which decisions.py needs and plans.py is built on."""

from __future__ import annotations

import re
from pathlib import Path

from . import config, plan_guard, providers, step_runs
from .models import Agent
from .store import Store

PLANNING, REVIEW = "planning", "review"  # agents.plan_state
FENCED = re.compile(r"^(```+|~~~+).*?^\1[`~]*\s*$", re.MULTILINE | re.DOTALL)  # a code block
RECORD = "plan-submitted"  # in a run's folder: the path of the plan its turn submitted


def holds(provider: str) -> bool:
    """Whether the provider's program holds a plan for review: it runs planning turns in plan
    mode."""
    return getattr(providers.get(provider), "reviews_plans", False)


def record_of(run_id: int) -> Path:
    """Where a submitted plan's path is written, for the turn `run_id`."""
    return config.run_dir(run_id) / RECORD


def from_answer(store: Store, agent: Agent, run_id: int, text: str) -> str | None:
    """Take the turn's answer as the agent's plan: write it as plan_guard does, and return its
    path. None: it lacks a section, so it is no plan; one in a code block, as in a template it
    quotes, does not count."""
    if plan_guard.missing_sections(FENCED.sub("", text)):
        return None
    folder = plans_dir(store, agent)
    return plan_guard.write(text, str(folder), agent.id, str(record_of(run_id)))


def task_id(store: Store, agent: Agent) -> str:
    """Whose task folder the agent's plans go to: its lead's (reviewer's) or its own."""
    lead = reviewer(store, agent)
    return lead.id if lead else agent.id


def plans_dir(store: Store, agent: Agent) -> Path:
    """The task folder's plans directory, in the agent's working directory."""
    return Path(agent.cwd) / ".agents" / "tasks" / task_id(store, agent) / "plans"


def relative_plans_dir(store: Store, agent: Agent) -> str:
    """The same, as Claude Code's `plansDirectory` setting takes it."""
    return f"./.agents/tasks/{task_id(store, agent)}/plans"


def reviewer(store: Store, agent: Agent) -> Agent | None:
    """The lead that reviews the agent's plans; None: the owner. An agent's parent in a
    project is a lead (only leads spawn there); the top-level orchestrator has none. The agent
    of a parallel step plans for the owner: its lead has no turn while the block runs."""
    if step_runs.parallel_step(store, agent.id) is not None:
        return None
    parent = store.get_agent(agent.parent_id) if agent.parent_id else None
    return parent if parent is not None and parent.project is not None else None


def last(store: Store, agent: Agent) -> Path | None:
    """The agent's last submitted plan; None: it has none."""
    found = plan_guard.numbered(str(plans_dir(store, agent)), agent.id)
    return Path(found[max(found)]) if found else None


def latest(store: Store, agent: Agent) -> Path:
    """The agent's last submitted plan. Raises ValueError when it has none."""
    path = last(store, agent)
    if path is None:
        raise ValueError(f"{agent.id} has no plan in {plans_dir(store, agent)}")
    return path
