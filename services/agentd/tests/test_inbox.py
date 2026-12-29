"""What the owner's inbox says about each open decision (core/inbox.py): what happens until it
is answered, by its kind and, for a question, by its task's `gates.questions`."""

from __future__ import annotations

from starlette.testclient import TestClient
from test_workflow_gates import gated

from agentd import decisions, plans
from agentd.core import memories
from agentd.service import Orchestrator
from agentd.web.app import app


def listed(orch: Orchestrator) -> dict[int, str]:
    return {d["id"]: d["without_answer"] for d in orch.list_decisions(closed=True)}


def test_each_kind_says_what_happens_without_an_answer(orch: Orchestrator, project: str) -> None:
    lead = orch.create_agent(project, name="boss", role="lead", worktree=False)
    question = orch.request_decision(lead.id, "Which port?")
    choices = list(plans.CHOICES)
    plan = decisions.record(orch.store, lead, "Review the plan", choices, None, kind=plans.KIND)
    memory = decisions.record(orch.store, lead, "Remember?", ["Private"], None, kind=memories.KIND)

    found = listed(orch)

    assert found[question.id] == f"{lead.id} waits for your answer."
    assert found[plan.id] == f"{lead.id} stays in plan mode and changes nothing until you answer."
    assert found[memory.id] == "Nothing is remembered until you answer."


def test_a_question_under_gates_assume_does_not_wait(orch: Orchestrator, project: str) -> None:
    lead_id = gated(orch, project, provider="fake", questions="assume")
    asked = orch.request_decision(lead_id, "Which port?")

    (shown,) = orch.list_decisions()

    assert shown["id"] == asked.id
    assert shown["without_answer"].endswith(
        "goes on with its own assumption; your answer reaches it as a message."
    )


def test_the_live_state_carries_it(orch: Orchestrator, project: str) -> None:
    lead = orch.create_agent(project, name="boss", role="lead", worktree=False)
    orch.request_decision(lead.id, "Which port?")

    (shown,) = TestClient(app, base_url="http://localhost").get("/api/state").json()["decisions"]

    assert shown["without_answer"] == f"{lead.id} waits for your answer."


def test_a_chats_lead_is_called_the_lead(orch: Orchestrator, project: str) -> None:
    lead = orch.create_agent(project, name="so-i-have-like", role="lead", title="Odds sources")
    asked = orch.request_decision(lead.id, "Which port?")

    assert listed(orch)[asked.id] == "The lead waits for your answer."
