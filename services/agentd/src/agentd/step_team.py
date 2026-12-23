"""The agents a workflow's step may start: an agent step's `sub_agents` (docs/workflows.md
#sub-agents). While the step runs, they replace what the workflow's `team` says for its lead;
task_workflow.py applies them, and core/made_agents.py makes the agents of the lead's own.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from . import step_runs
from .store import Store

ROLES, OWN = "roles", "own"  # `from`; the third, roles_and_own, is both


@dataclass(frozen=True)
class SubAgents:
    step: str
    roles: tuple[str, ...]  # the saved roles it may start
    own: bool  # whether it may make agents, with instructions it writes
    max_at_once: int | None  # None: as `team` says
    worktrees: str | None  # None: as `team` says

    @classmethod
    def of(cls, step: str, data: dict[str, Any]) -> SubAgents:
        return cls(
            step=step,
            roles=() if data["from"] == OWN else tuple(data.get("roles", ())),
            own=data["from"] != ROLES,
            max_at_once=data.get("max_at_once"),
            worktrees=data.get("worktrees"),
        )

    def refusal(self, role: str, made: bool) -> str | None:
        """Why the step's lead may not start or use an agent of this role, or one it makes
        itself (`made`); None: it may."""
        if self.own if made else role in self.roles:
            return None
        names = ", ".join(self.roles)
        write = "make one yourself with make_agent"
        if made:
            return f"the step '{self.step}' starts saved roles only: {names}"
        if not self.roles:
            return f"the step '{self.step}' starts no saved role: {write}"
        other = f"; or {write}" if self.own else ""
        return f"the step '{self.step}' starts these saved roles only, not '{role}': {names}{other}"


def current(store: Store, lead_id: str) -> SubAgents | None:
    """What the step the chat's lead is in says of its agents; None: it says nothing, or the lead
    is in no agent step."""
    led = step_runs.led_by(store, lead_id)
    if led is None:
        return None
    run, step = led
    data = (run.definition_of(step).get("agent") or {}).get("sub_agents")
    return SubAgents.of(step.step, data) if data else None
