"""The owner's inbox: what happens while a decision waits for its answer, by its kind.

- A plan review (plans.py): the agent stays in plan mode, changing nothing.
- A memory card (core/memories.py): nothing is written.
- A request for approval (approvals.py): the agent's turn has ended.
- A quick action, an issue's card (core/quick_actions.py, core/issue_actions.py), or a change
  outside the code (outside_changes.py): nothing is changed.
- A step of a workflow (core/steps.py): the workflow waits, at a gate with a timeout until then.
- The checks of a chat's work (core/done_means.py): the chat, or its workflow, waits.
- A sign-in to a service that ran out (core/connections.py): the agent goes on with
  what doesn't need it; the chat's next step and its checks wait.
- A question: the agent waits for it, unless its task's workflow says `gates.questions:
  assume` (task_workflow.py), when it goes on with its own assumption.
"""

from __future__ import annotations

from .. import approvals, connections, plans, step_runs, task_workflow, workflows
from ..decisions import CARDS, Decision
from ..store import Store
from . import chats, done_means, memories


def without_answer(store: Store, decision: Decision, name: str) -> str:
    """What happens until the owner answers `decision`, asked by the agent called `name`.
    A chat's lead is "The lead": its own name is made from the task's text."""
    agent = store.get_agent(decision.agent_id)
    if agent and agent.project and agent in chats.leads(store, store.list_agents(agent.project)):
        name = "The lead"
    if decision.kind == plans.KIND:
        return f"{name} stays in plan mode and changes nothing until you answer."
    if decision.kind == memories.KIND:
        return "Nothing is remembered until you answer."
    if decision.kind == approvals.KIND:
        return f"{name} has stopped, and does nothing until you answer."
    if decision.kind == connections.KIND:
        return (
            f"{name} goes on with what doesn't need it. Until you answer, the chat's next step and"
            " its checks wait."
        )
    if decision.kind in CARDS:
        return "Nothing is changed until you answer."
    if decision.kind == done_means.KIND:
        return "The work stays as it is until you answer."
    if decision.kind == step_runs.KIND:
        return _step(store, decision)
    if _assumes(store, decision.agent_id):
        return f"{name} goes on with its own assumption; your answer reaches it as a message."
    return f"{name} waits for your answer."


def _step(store: Store, decision: Decision) -> str:
    step = step_runs.by_decision(store, decision.id)
    run = step_runs.get_run(store, step.workflow_run) if step else None
    gate = run.definition_of(step).get("gate") if run and step else None
    if gate and (timeout := gate.get("timeout")):
        then = "goes on as approved" if timeout["then"] == "approve" else "stops"
        return f"Without an answer in {timeout['minutes']} minutes the workflow {then}."
    return "The workflow waits for your answer."


def _assumes(store: Store, agent_id: str) -> bool:
    agent = store.get_agent(agent_id)
    if agent is None:
        return False
    try:
        workflow = task_workflow.workflow_of(store, agent)
    except workflows.WorkflowError:
        return False
    gates = task_workflow.Gates.of(workflow.gates) if workflow else task_workflow.Gates()
    return task_workflow.in_effect(store, gates).questions == task_workflow.ASSUME
