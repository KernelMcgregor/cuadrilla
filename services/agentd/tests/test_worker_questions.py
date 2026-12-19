"""Worker questions go through the lead (docs/agents.md#questions-from-a-team): a task's agent
asks its lead with a blocking message; the lead answers it, or forwards it to the owner with
`request_decision(for_message=…)`, and the owner's answer reaches the agent that asked as a
blocking message from the lead."""

from __future__ import annotations

from collections.abc import Callable

import pytest
from fakeprovider import claude_runs
from test_decisions import as_agent  # noqa: F401 (a fixture)
from test_notifications import settle
from test_team_scenario import TIMEOUT, call, until
from test_workflow_gates import claude, gated  # noqa: F401 (claude: a fixture)

from agentd import config, decisions, mcp_server, messages, task_workflow
from agentd.core import bus
from agentd.service import Orchestrator, OrchestratorError

QUESTION = "Should the login page remember the user?"


def team(orch: Orchestrator, project: str, **gates: object) -> tuple[str, str]:
    """A lead of the workflow `gated` (with these gates) and a worker below it."""
    lead_id = gated(orch, project, provider="fake", **gates)
    worker = orch.create_agent(project, parent_id=lead_id, worktree=False)
    return lead_id, worker.id


def asked(orch: Orchestrator, worker: str, lead_id: str) -> messages.Message:
    """The worker's blocking question to its lead (it queues a turn on the lead)."""
    return bus.post(orch, worker, lead_id, QUESTION, blocking=True)


def forward(as_agent: Callable, lead_id: str, message_id: int, **kw: object) -> dict:  # noqa: F811
    as_agent(lead_id)
    try:
        return mcp_server.request_decision(QUESTION, for_message=message_id, **kw)
    finally:
        as_agent(None)


# -- the brief -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("gate", "then"),
    [
        ("wait", "then end your turn: the answer starts your next one"),
        ("assume", "do not wait for the answer: go on with the assumption you would make"),
    ],
)
def test_a_task_agent_is_told_to_check_first_and_ask_its_lead(
    orch: Orchestrator, project: str, gate: str, then: str
) -> None:
    lead_id, worker = team(orch, project, questions=gate)

    brief = task_workflow.brief(orch.store, orch.agent(worker))

    assert brief.startswith("## Workflow `gated`\n- Questions: ")
    assert "first check your memory and `.knowledge/`" in brief
    assert f"ask your lead `{lead_id}` with a blocking post_message" in brief
    assert then in brief
    assert "Pull request" not in brief  # the gates are the lead's


def test_an_agent_below_another_member_asks_its_parent(orch: Orchestrator, project: str) -> None:
    _, worker = team(orch, project)
    helper = orch.create_agent(project, parent_id=worker, worktree=False).id

    brief = task_workflow.brief(orch.store, orch.agent(helper))

    assert f"ask your parent `{worker}` with a blocking post_message" in brief


def test_an_agent_outside_a_task_gets_no_questions_line(orch: Orchestrator, project: str) -> None:
    alone = orch.create_agent(project, worktree=False).id

    assert task_workflow.brief(orch.store, orch.agent(alone)) == ""


# -- forwarding ------------------------------------------------------------------------------


def test_the_lead_forwards_a_question_and_the_answer_goes_back(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
) -> None:
    lead_id, worker = team(orch, project)
    question = asked(orch, worker, lead_id)
    settle(orch, lead_id)

    reply = forward(as_agent, lead_id, question.id, options=["yes", "no"])
    decision = decisions.get(orch.store, reply["decision_id"])
    assert decision is not None and decision.for_message == question.id

    result = orch.answer_decision(decision.id, "1")

    lead_turn = orch.store.get_run(result["run_id"])
    assert f"Answer: yes\nPassed on to {worker} (its message {question.id})." in lead_turn.prompt
    (back,) = [m for m in messages.of_agent(orch.store, worker, 10) if m.recipient_id == worker]
    assert (back.sender_id, back.mode) == (lead_id, messages.BLOCKING)
    assert back.body == (
        f"The owner's answer to your message {question.id}:\n"
        f"Decision #{decision.id} — {QUESTION}\nAnswer: yes"
    )
    (turn,) = orch.store.runs_of(worker)  # the blocking message woke it (it had none before)
    assert turn.prompt == f"Answer the blocking message {back.id} from {lead_id} (post_message)."
    settle(orch, worker)
    settle(orch, lead_id)


@pytest.mark.parametrize("whose", ["another agent's", "unknown", "the lead's own"])
def test_only_a_message_the_lead_received_can_be_forwarded(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
    whose: str,
) -> None:
    lead_id, worker = team(orch, project)
    other = orch.create_agent(project, parent_id=lead_id, worktree=False).id
    if whose == "another agent's":
        message_id = bus.post(orch, worker, other, "a status").id
    elif whose == "unknown":
        message_id = 999
    else:
        message_id = bus.post(orch, lead_id, worker, "do it").id

    with pytest.raises(OrchestratorError, match=f"message {message_id} was not sent to you"):
        forward(as_agent, lead_id, message_id)
    assert orch.list_decisions() == []


def test_an_answer_for_an_asker_that_is_gone_still_reaches_the_lead(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
) -> None:
    lead_id, worker = team(orch, project)
    question = asked(orch, worker, lead_id)
    settle(orch, lead_id)
    decision_id = forward(as_agent, lead_id, question.id)["decision_id"]
    orch.archive(worker)
    orch.remove(worker)

    result = orch.answer_decision(decision_id, "no")

    lead_turn = orch.store.get_run(result["run_id"])
    assert "Answer: no" in lead_turn.prompt and "Passed on" not in lead_turn.prompt
    settle(orch, lead_id)


# -- withdrawn -------------------------------------------------------------------------------


def withdrawn_text(question_id: int, decision_id: int) -> str:
    return (
        f"Your message {question_id} went to the owner as decision #{decision_id}, which was"
        " withdrawn: no answer will come from the owner. Ask again, or go on with a stated"
        " assumption."
    )


@pytest.mark.parametrize("by", ["the lead", "the owner"])
def test_a_withdrawn_forwarded_question_tells_the_asker(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
    by: str,
) -> None:
    lead_id, worker = team(orch, project)
    question = asked(orch, worker, lead_id)
    settle(orch, lead_id)
    decision_id = forward(as_agent, lead_id, question.id)["decision_id"]

    orch.withdraw_decision(decision_id, lead_id if by == "the lead" else "")

    (back,) = [m for m in messages.of_agent(orch.store, worker, 10) if m.recipient_id == worker]
    assert (back.sender_id, back.mode) == (lead_id, messages.BLOCKING)
    assert back.body == withdrawn_text(question.id, decision_id)
    (turn,) = orch.store.runs_of(worker)
    assert turn.prompt == f"Answer the blocking message {back.id} from {lead_id} (post_message)."
    settle(orch, worker)
    settle(orch, lead_id)


def test_a_withdrawn_forwarded_question_does_not_wake_an_archived_asker(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
) -> None:
    lead_id, worker = team(orch, project)
    question = asked(orch, worker, lead_id)
    settle(orch, lead_id)
    decision_id = forward(as_agent, lead_id, question.id)["decision_id"]
    orch.archive(worker)

    orch.withdraw_decision(decision_id, lead_id)

    assert worker in orch.store.archived()
    assert [m for m in messages.of_agent(orch.store, worker, 10) if m.recipient_id == worker] == []
    assert orch.store.runs_of(worker) == []


def test_removing_the_lead_tells_the_asker_its_question_is_withdrawn(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
) -> None:
    lead_id, worker = team(orch, project)
    question = asked(orch, worker, lead_id)
    settle(orch, lead_id)
    decision_id = forward(as_agent, lead_id, question.id)["decision_id"]
    orch.archive(lead_id, confirm=True)

    orch.remove(lead_id)

    decision = decisions.get(orch.store, decision_id)
    assert decision is not None and decision.state == decisions.WITHDRAWN
    (turn,) = orch.store.runs_of(worker)  # the lead is gone: a message of its own
    assert turn.prompt == withdrawn_text(question.id, decision_id)
    settle(orch, worker)


# -- end to end on the fake CLI ----------------------------------------------------------------


def test_a_workers_question_reaches_the_owner_through_the_lead_and_comes_back(
    orch: Orchestrator,
    claude: str,  # noqa: F811
) -> None:
    lead_id = gated(orch, claude)
    worker = orch.create_agent(claude, provider="claude", parent_id=lead_id, worktree=False).id
    # The lead acts on what it reads: the second line of the question is its forward. The
    # message is the first of a fresh database, so its id is 1.
    forward_it = call("request_decision", question=QUESTION, options=["yes", "no"], for_message=1)
    orch.send(
        worker, call("post_message", to=lead_id, body=f"{QUESTION}\n{forward_it}", blocking=True)
    )

    decision = until(lambda: next(iter(decisions.listing(orch.store)), None), "the decision")
    assert decision.agent_id == lead_id and decision.for_message == 1
    assert messages.get(orch.store, 1).sender_id == worker
    assert orch.wait_idle([lead_id, worker], TIMEOUT)
    turns = len(orch.store.runs_of(worker))

    orch.answer_decision(decision.id, "2")
    assert orch.wait_idle([lead_id, worker], TIMEOUT)

    runs = orch.store.runs_of(worker)
    assert len(runs) == turns + 1
    (seen,) = claude_runs(config.run_dir(runs[-1].id))  # the inbox goes ahead of the prompt
    assert f"[from {lead_id}]: The owner's answer to your message 1:" in seen["prompt"]
    assert "Answer: no" in seen["prompt"]
