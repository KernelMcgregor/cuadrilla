"""The owner's inbox: what happens while a decision waits for its answer, by its kind.

- A plan review (plans.py): the agent stays in plan mode, changing nothing.
- A memory card (core/memories.py): nothing is written.
- A question: the agent waits for it, unless its task's workflow says `gates.questions:
  assume` (task_workflow.py), when it goes on with its own assumption.
"""

from __future__ import annotations

from .. import plans, task_workflow, workflows
from ..decisions import Decision
from ..store import Store
from . import memories


def without_answer(store: Store, decision: Decision, name: str) -> str:
    """What happens until the owner answers `decision`, asked by the agent called `name`."""
    if decision.kind == plans.KIND:
        return f"{name} stays in plan mode and changes nothing until you answer."
    if decision.kind == memories.KIND:
        return "Nothing is remembered until you answer."
    if _assumes(store, decision.agent_id):
        return f"{name} goes on with its own assumption; your answer reaches it as a message."
    return f"{name} waits for your answer."


def _assumes(store: Store, agent_id: str) -> bool:
    agent = store.get_agent(agent_id)
    if agent is None:
        return False
    try:
        workflow = task_workflow.workflow_of(store, agent)
    except workflows.WorkflowError:
        return False
    gates = task_workflow.Gates.of(workflow.gates) if workflow else task_workflow.Gates()
    return gates.questions == task_workflow.ASSUME
