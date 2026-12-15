"""The message bus as agents use it (the MCP tools post_message, read_inbox, list_team):
who may message whom (access.team) and the limits on a message. messages.py stores them.

A body is at most MAX_BODY characters: anything longer goes in a file under `.agents/notes/`
whose path the message carries. An agent that is not a lead may send BLOCKING_BUDGET
blocking messages (withdrawn ones not counted); a worker is spawned for one task, so the
budget is the worker's. Leads have none.
"""

from __future__ import annotations

from typing import Any, Protocol

from .. import messages
from ..errors import OrchestratorError
from ..models import Agent
from ..store import Store
from ..timeline import AgentRuns
from . import access

MAX_BODY = 2000
BLOCKING_BUDGET = messages.BLOCKING_BUDGET
NOTES_DIR = ".agents/notes/"


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def agent(self, agent_id: str) -> Agent: ...


def _sender(orch: Facade, sender_id: str | None) -> Agent:
    if not sender_id:
        raise OrchestratorError("only agents post and read messages; this session has no inbox")
    return orch.agent(sender_id)


def post(
    orch: Facade,
    sender_id: str | None,
    recipient_id: str,
    body: Any,
    *,
    blocking: bool = False,
    attachment: str | None = None,
    contract: bool = False,
) -> messages.Message:
    """Put a message in a team member's inbox. Raises OrchestratorError."""
    sender = _sender(orch, sender_id)
    recipient = orch.agent(recipient_id)
    if recipient.id == sender.id:
        raise OrchestratorError("you cannot message yourself")
    if recipient.id not in {member.id for member in access.team(orch, sender)}:
        raise OrchestratorError(
            f"agent '{recipient.id}' is not on your team: you may message your parent, the"
            " agents with the same parent and, as a lead, the agents below you (list_team)"
        )
    if isinstance(body, str) and len(body) > MAX_BODY:
        raise OrchestratorError(
            f"the body is {len(body)} characters, at most {MAX_BODY} characters are allowed:"
            f" write it to a file under {NOTES_DIR} and send its path as `attachment`"
        )
    mode = messages.BLOCKING if blocking else messages.QUEUED
    # Counted, then added, in two steps: two turns of one agent at once could send one more
    # each. An agent runs one turn at a time, so the budget is a guide rail, not a lock.
    if (
        blocking
        and not access.is_lead(orch, sender)
        and messages.sent_count(orch.store, sender.id, messages.BLOCKING) >= BLOCKING_BUDGET
    ):
        raise OrchestratorError(
            f"you have sent your {BLOCKING_BUDGET} blocking messages for this task: send it"
            " queued (blocking=false), or ask your lead instead"
        )
    try:
        return messages.add(
            orch.store,
            sender_id=sender.id,
            recipient_id=recipient.id,
            body=body,
            project=sender.project,
            team_lead_id=access.team_lead(orch, sender),
            attachment_path=attachment or None,
            mode=mode,
            contract=contract,
        )
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None


def read_inbox(orch: Facade, agent_id: str | None) -> list[messages.Message]:
    """The agent's waiting messages, oldest first. Read during one of its turns, they count
    as delivered by that turn and are not returned again."""
    agent = _sender(orch, agent_id)
    waiting = messages.undelivered(orch.store, agent.id)
    run = orch.store.running_run(agent.id)
    if waiting and run is not None:
        messages.mark_delivered(orch.store, [message.id for message in waiting], run.id)
    return waiting


def team_view(orch: Facade, agent_id: str | None) -> list[dict[str, Any]]:
    """Whom the agent may message, with each one's role and status."""
    agent = _sender(orch, agent_id)
    return [
        {
            "id": member.id,
            "role": member.role,
            "status": AgentRuns.read(orch.store, member.id).state()[0],
            "parent_id": member.parent_id,
        }
        for member in access.team(orch, agent)
    ]
