"""The message bus as agents use it (the MCP tools post_message, read_inbox, list_team):
who may message whom (access.team) and the limits on a message. messages.py stores them.

A body is at most the task's cap of characters (messages.MAX_BODY by default): anything
longer goes in a file under `.agents/notes/` whose path the message carries. An agent that is
not a lead may send the task's budget of blocking messages (messages.BLOCKING_BUDGET by
default; withdrawn ones not counted); a worker is spawned for one task, so the budget is the
worker's. Leads have none. The task's workflow sets both, and the scope, within safe bounds
(task_workflow.Messaging).

A queued message waits for the recipient's next turn (Store.claim_inbox, runner.execute); a
blocking one also queues a turn for it (dispatch.send), after any turn it is running. A
blocking message to a worker that has finished its task goes to the worker's lead instead.
"""

from __future__ import annotations

import json
from typing import Any, Protocol

from .. import messages, task_workflow
from ..errors import OrchestratorError
from ..models import Agent, Run, RunStatus
from ..store import Store
from ..timeline import AgentRuns
from . import access

TEAM_LINES = 20  # members listed in the system prompt; list_team has the rest
OWNED_SHOWN = 5  # owned paths shown per member
NOTES_DIR = ".agents/notes/"


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def agent(self, agent_id: str) -> Agent: ...

    def send(self, agent_id: str, message: str, *, sender: str | None = None) -> Run: ...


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
            " agents with the same parent and, as a lead, the agents below you (list_team);"
            " a task's workflow can widen this to the whole task (messaging.scope: task)"
        )
    policy = task_workflow.messaging(orch.store, sender)
    if isinstance(body, str) and len(body) > policy.cap_chars:
        raise OrchestratorError(
            f"the body is {len(body)} characters, at most {policy.cap_chars} characters are"
            " allowed:"
            f" write it to a file under {NOTES_DIR} and send its path as `attachment`"
        )
    mode = messages.BLOCKING if blocking else messages.QUEUED
    # Counted, then added, in two steps: two turns of one agent at once could send one more
    # each. An agent runs one turn at a time, so the budget is a guide rail, not a lock.
    if (
        blocking
        and not access.is_lead(orch, sender)
        and messages.sent_count(orch.store, sender.id, messages.BLOCKING) >= policy.blocking_budget
    ):
        raise OrchestratorError(
            f"you have sent your {policy.blocking_budget} blocking messages for this task:"
            " send it queued (blocking=false), or ask your lead instead"
        )
    lead = _lead_instead(orch, sender, recipient) if blocking else None
    if lead is not None and isinstance(body, str):
        body = f"[for {recipient.id}, which has finished its task] {body}"
        recipient = lead
    try:
        message = messages.add(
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
    if blocking:
        _wake(orch, message)
    return message


def _wake(orch: Facade, message: messages.Message) -> None:
    """Queue a turn on a blocking message's recipient; the turn takes the message from the
    inbox like any other (runner.execute). If it cannot be queued, the message is withdrawn:
    not sent after all, nor counted in a budget."""
    try:
        orch.send(
            message.recipient_id,
            f"Answer the blocking message {message.id} from {message.sender_id} (post_message).",
            sender=message.sender_id,
        )
    except Exception:
        messages.withdraw(orch.store, message.id)
        raise


def forwardable(orch: Facade, agent: Agent, message_id: int) -> messages.Message:
    """The team message `agent` received that it forwards to the owner
    (request_decision's for_message). Raises OrchestratorError."""
    message = messages.get(orch.store, message_id)
    if message is None or message.recipient_id != agent.id or message.withdrawn_at:
        raise OrchestratorError(
            f"message {message_id} was not sent to you: forward a question a team member"
            " asked you (read_inbox shows their ids)"
        )
    return message


def pass_on(orch: Facade, forwarded: messages.Message, text: str) -> messages.Message | None:
    """Send the owner's answer to a forwarded message's sender, as a blocking message from
    the agent that forwarded it, which starts the sender's turn. The owner's words, so the
    team's cap does not apply. None: the sender no longer exists."""
    return _tell_asker(
        orch, forwarded, f"The owner's answer to your message {forwarded.id}:\n{text}"
    )


def withdrawn(orch: Facade, forwarded: messages.Message, decision_id: int) -> None:
    """Tell a forwarded message's sender that the owner's decision on it was withdrawn, so it
    asks again or goes on instead of waiting: as a blocking message from the agent that
    forwarded it, or, that agent removed, as a message of its own. An archived or removed
    sender is left alone."""
    asker = forwarded.sender_id
    if orch.store.get_agent(asker) is None or asker in orch.store.archived():
        return
    text = (
        f"Your message {forwarded.id} went to the owner as decision #{decision_id}, which was"
        " withdrawn: no answer will come from the owner. Ask again, or go on with a stated"
        " assumption."
    )
    if orch.store.get_agent(forwarded.recipient_id) is None:
        orch.send(asker, text)
    else:
        _tell_asker(orch, forwarded, text)


def _tell_asker(orch: Facade, forwarded: messages.Message, body: str) -> messages.Message | None:
    if orch.store.get_agent(forwarded.sender_id) is None:
        return None
    message = messages.add(
        orch.store,
        sender_id=forwarded.recipient_id,
        recipient_id=forwarded.sender_id,
        body=body,
        project=forwarded.project,
        team_lead_id=forwarded.team_lead_id,
        mode=messages.BLOCKING,
    )
    _wake(orch, message)
    return message


def _lead_instead(orch: Facade, sender: Agent, recipient: Agent) -> Agent | None:
    """The lead a blocking message to `recipient` goes to instead: when the recipient is a
    worker that has finished its task (its last turn done, nothing queued; or archived), and
    has a lead other than the sender (a lead wakes its own worker on purpose)."""
    if access.is_lead(orch, recipient):
        return None
    status = AgentRuns.read(orch.store, recipient.id).state()[0]
    if status != RunStatus.DONE.value and recipient.id not in orch.store.archived():
        return None
    lead_id = access.team_lead(orch, recipient)
    if lead_id is None or lead_id == sender.id:
        return None
    return orch.agent(lead_id)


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


def team_prompt(store: Store, agent: Agent) -> str:
    """The Team section of the agent's system prompt (runner.system_prompt): whom it may
    message (access.members), with each one's role and owned paths, and the bus rules.
    Empty for an agent without a team."""
    team = access.members(store, agent)
    if not team:
        return ""
    lines = ["## Team", "You may message (list_team: their status):"]
    for member in team[:TEAM_LINES]:
        what = "your lead" if member.id == agent.parent_id else _owns(member)
        lines.append(f"- `{member.id}` ({member.role})" + (f": {what}" if what else ""))
    if len(team) > TEAM_LINES:
        lines.append(f"- and {len(team) - TEAM_LINES} more (list_team)")
    if agent.owned_paths:
        lines.append(f"You own {', '.join(json.loads(agent.owned_paths))}: edit nothing else.")
    bus = task_workflow.messaging(store, agent)
    lines += [
        "post_message sends; a message reaches its recipient at the start of its next turn,"
        " read_inbox reads what waits for you.",
        f"A body is at most {bus.cap_chars} characters: longer goes in a file under {NOTES_DIR},"
        " its path as `attachment`.",
        f"`blocking` only when you cannot go on without the answer (workers: {bus.blocking_budget}"
        " per task); `contract` when it fixes an interface others rely on.",
    ]
    return "\n".join(lines)


def _owns(agent: Agent) -> str:
    """A member's owned paths, at most OWNED_SHOWN of them."""
    if not agent.owned_paths:
        return ""
    paths = json.loads(agent.owned_paths)
    more = f" and {len(paths) - OWNED_SHOWN} more" if len(paths) > OWNED_SHOWN else ""
    return f"owns {', '.join(paths[:OWNED_SHOWN])}{more}"
