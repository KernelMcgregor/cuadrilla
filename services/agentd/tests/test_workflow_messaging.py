"""Message bus settings from a task's workflow (task_workflow.Messaging): the cap, the blocking
budget, the scope and the lead's digest, each within the bus's safe bounds."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import yaml

from agentd import messages, notify
from agentd.errors import OrchestratorError
from agentd.models import RunStatus
from agentd.service import Orchestrator
from agentd.task_workflow import SIBLINGS, TASK, Messaging


def chatty(orch: Orchestrator, project: str, **messaging: object) -> str:
    """The workflow `chatty` in the repo, with this `messaging`; returns its lead's id."""
    folder = Path(orch.project(project).path) / ".agents" / "workflows"
    folder.mkdir(parents=True, exist_ok=True)
    data = {
        "name": "chatty",
        "description": "Tuned messaging.",
        "roles": {"lead": {"model": "opus"}, "worker": {"model": "sonnet"}},
        "messaging": messaging,
    }
    (folder / "chatty.yaml").write_text(yaml.safe_dump(data))
    return orch.create_agent(project, role="lead", worktree=False, workflow="chatty").id


def worker(orch: Orchestrator, project: str, parent: str, name: str = "w") -> str:
    return orch.create_agent(project, name=name, parent_id=parent, worktree=False).id


def post(orch: Orchestrator, sender: str, recipient: str, body: str, **options: object):
    return orch.post_to_team(sender, recipient, body, **options)


# -- the bounds ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ({}, Messaging(2000, 5, SIBLINGS, True)),
        ({"cap_chars": 50, "blocking_budget": -3}, Messaging(200, 0, SIBLINGS, True)),
        ({"cap_chars": 9000, "blocking_budget": 500}, Messaging(2000, 100, SIBLINGS, True)),
        ({"cap_chars": "big", "blocking_budget": True}, Messaging(2000, 5, SIBLINGS, True)),
        ({"scope": "task", "digest": False}, Messaging(2000, 5, TASK, False)),
        ({"scope": "everyone", "digest": "no"}, Messaging(2000, 5, SIBLINGS, True)),
    ],
)
def test_each_setting_is_held_within_its_bounds(given: dict, expected: Messaging) -> None:
    assert Messaging.of(given) == expected


# -- cap and budget ------------------------------------------------------------------------


def test_the_workflows_cap_limits_a_body(orch: Orchestrator, project: str) -> None:
    lead = chatty(orch, project, cap_chars=300)
    a, b = worker(orch, project, lead, "a"), worker(orch, project, lead, "b")

    post(orch, a, b, "x" * 300)
    with pytest.raises(OrchestratorError, match="the body is 301 characters, at most 300"):
        post(orch, a, b, "x" * 301)


def test_outside_a_task_the_bus_keeps_its_defaults(orch: Orchestrator, project: str) -> None:
    parent = orch.create_agent(project, worktree=False).id
    a, b = worker(orch, project, parent, "a"), worker(orch, project, parent, "b")

    post(orch, a, b, "x" * messages.MAX_BODY)
    with pytest.raises(OrchestratorError, match=f"at most {messages.MAX_BODY} characters"):
        post(orch, a, b, "x" * (messages.MAX_BODY + 1))


def test_the_workflows_budget_limits_blocking_messages(orch: Orchestrator, project: str) -> None:
    lead = chatty(orch, project, blocking_budget=1)
    a = worker(orch, project, lead, "a")

    post(orch, a, lead, "one question", blocking=True)
    with pytest.raises(OrchestratorError, match="sent your 1 blocking messages for this task"):
        post(orch, a, lead, "another", blocking=True)
    post(orch, a, lead, "queued is fine")


def test_a_budget_of_zero_allows_queued_messages_only(orch: Orchestrator, project: str) -> None:
    lead = chatty(orch, project, blocking_budget=0)
    a = worker(orch, project, lead, "a")

    with pytest.raises(OrchestratorError, match="sent your 0 blocking messages"):
        post(orch, a, lead, "question", blocking=True)
    for _ in range(3):
        post(orch, lead, a, "leads have no budget", blocking=True)


# -- scope ---------------------------------------------------------------------------------


@pytest.fixture
def nested(orch: Orchestrator, project: str):
    """lead -> a, b; a -> c (a worker's own helper), in a task of the given scope."""

    def make(scope: str) -> dict[str, str]:
        lead = chatty(orch, project, scope=scope)
        a, b = worker(orch, project, lead, "a"), worker(orch, project, lead, "b")
        return {"lead": lead, "a": a, "b": b, "c": worker(orch, project, a, "c")}

    return make


def team_of(orch: Orchestrator, agent_id: str) -> set[str]:
    return {member["id"] for member in orch.team_of(agent_id)}


def test_sibling_scope_keeps_an_agent_to_its_parent_and_siblings(
    orch: Orchestrator, nested
) -> None:
    ids = nested("siblings")

    assert team_of(orch, ids["c"]) == {ids["a"]}
    with pytest.raises(OrchestratorError, match="is not on your team"):
        post(orch, ids["c"], ids["b"], "hello")


def test_task_scope_lets_any_agent_of_the_task_message_any_other(
    orch: Orchestrator, project: str, nested
) -> None:
    ids = nested("task")
    other = worker(orch, project, orch.create_agent(project, worktree=False).id, "x")

    assert team_of(orch, ids["c"]) == {ids["lead"], ids["a"], ids["b"]}
    post(orch, ids["c"], ids["b"], "hello from the helper")
    post(orch, ids["b"], ids["c"], "hello back")
    assert other not in team_of(orch, ids["c"])  # not in the task


# -- digest --------------------------------------------------------------------------------


def notified(orch: Orchestrator, lead: str, kids: list[str]) -> dict:
    store = orch.store
    runs = [store.add_run(kid, "task", sender=lead) for kid in kids]
    # Stored directly, as a blocking message through the bus would start a turn of the lead.
    orch.post_message(kids[0], lead, "I take the parser", mode=messages.BLOCKING)
    for run in runs:
        store.finish_run(run.id, RunStatus.DONE, result="done")
    started = notify.start(store, notify.queue_if_due(store, lead))
    return json.loads(started.prompt[len(notify.HEADER) :])


def test_with_the_digest_the_lead_gets_each_workers_summary(
    orch: Orchestrator, project: str
) -> None:
    lead = chatty(orch, project, digest=True, blocking_budget=1)
    a = worker(orch, project, lead, "a")

    data = notified(orch, lead, [a])

    (agent,) = data["agents"]
    assert agent["messages"] == {
        "sent": 1, "received": 0, "blocking": 1, "blocking_budget_spent": True,
    }  # fmt: skip
    assert "it has sent the blocking messages its task allows" in data["note"]


def test_without_the_digest_the_lead_gets_every_message_in_the_log(
    orch: Orchestrator, project: str
) -> None:
    lead = chatty(orch, project, digest=False)
    a = worker(orch, project, lead, "a")

    data = notified(orch, lead, [a])

    (agent,) = data["agents"]
    assert "messages" not in agent
    assert "I take the parser" in Path(data["messages_log"]).read_text(encoding="utf-8")
