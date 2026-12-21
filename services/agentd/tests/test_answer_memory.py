"""Answers become memory candidates (build plan, Part 3.4, item 5): each question the owner
answers is proposed for memory on a card of kind `memory` (core/memories.propose_answers),
and an entry the owner confirmed keeps the question from being asked again, even without the
decision it was answered in (decisions.earlier_answer)."""

from __future__ import annotations

from pathlib import Path

from test_notifications import lead, settle

from agentd import decisions, memory
from agentd.core import memories
from agentd.memory import Candidate, Scope
from agentd.service import Orchestrator


def memory_cards(orch: Orchestrator) -> list[decisions.Decision]:
    return [d for d in decisions.listing(orch.store) if d.kind == memories.KIND]


def repo_of(orch: Orchestrator, project: str) -> Path:
    return Path(orch.project(project).path)


def test_an_answer_proposes_a_memory_candidate(orch: Orchestrator, project: str) -> None:
    lead_id = lead(orch, project)
    asked = orch.request_decision(lead_id, "Which database?", ["sqlite", "postgres"])

    orch.answer_decision(asked.id, "2")
    settle(orch, lead_id)

    (card,) = memory_cards(orch)
    assert card.agent_id == lead_id and card.project == project
    assert card.candidate == {
        "title": "Which database?",
        "body": "postgres",
        "type": "decision",
        "source": "Which database?",
        "topic": memories.ANSWERS_TOPIC,
        "paths": None,
        "provenance": "owner",
        "origin": f"owner, decision #{asked.id}",
    }
    assert card.options == list(memories.CHOICES)
    assert card.recommendation and card.recommendation.startswith(memories.THIS_PROJECT)
    assert memory.active(Scope.PROJECT, repo_of(orch, project)) == []  # nothing written yet


def test_each_question_of_a_card_gets_a_candidate(orch: Orchestrator, project: str) -> None:
    lead_id = lead(orch, project)
    asked = orch.ask_owner(lead_id, [decisions.item(q, [], None) for q in ("Which db?", "Port?")])
    assert asked.decision is not None

    orch.answer_decision(asked.decision.id, ["sqlite", "8080"])
    settle(orch, lead_id)

    bodies = {c.candidate["title"]: c.candidate["body"] for c in memory_cards(orch) if c.candidate}
    assert bodies == {"Which db?": "sqlite", "Port?": "8080"}


def test_confirming_writes_the_answer_with_the_owner_as_its_origin(
    orch: Orchestrator, project: str
) -> None:
    lead_id = lead(orch, project)
    asked = orch.request_decision(lead_id, "Which database?")
    orch.answer_decision(asked.id, "sqlite")
    (card,) = memory_cards(orch)

    orch.answer_decision(card.id, memories.THIS_PROJECT)
    settle(orch, lead_id)

    (entry,) = memory.active(Scope.PROJECT, repo_of(orch, project))
    assert (entry.file, entry.type, entry.body) == ("answers.md", "decision", "sqlite")
    assert entry.source == "Which database?"
    assert entry.origin == f"owner, decision #{asked.id}"


def test_plan_reviews_and_memory_cards_propose_nothing(orch: Orchestrator, project: str) -> None:
    lead_id = lead(orch, project)
    asked = orch.request_decision(lead_id, "Which database?")
    orch.answer_decision(asked.id, "sqlite")
    (card,) = memory_cards(orch)

    orch.answer_decision(card.id, memories.DONT_REMEMBER)  # a memory card: no card about it
    settle(orch, lead_id)

    assert memory_cards(orch) == []


def test_an_answer_memory_would_refuse_proposes_nothing(orch: Orchestrator, project: str) -> None:
    lead_id = lead(orch, project)
    asked = orch.request_decision(lead_id, "Which key?")

    result = orch.answer_decision(asked.id, "api_key = sk-" + "a" * 30)  # looks like a secret
    settle(orch, lead_id)

    assert result["decision"]["state"] == decisions.ANSWERED  # the answer still goes through
    assert memory_cards(orch) == []


def test_an_answer_memory_holds_already_proposes_nothing(orch: Orchestrator, project: str) -> None:
    lead_id = lead(orch, project)
    memory.promote(
        Scope.PROJECT,
        repo_of(orch, project),
        Candidate(
            "Database",
            "sqlite",
            "decision",
            "which database",
            "owner",
            "answers",
            provenance="owner",
        ),
    )
    asked = orch.ask_owner(lead_id, [decisions.item("Which port?", [], None)])
    assert asked.decision is not None
    with orch.store.connection() as conn:  # the same question as memory's, asked anyway
        conn.execute(
            "UPDATE decisions SET question = 'Which database?' WHERE id = ?", (asked.decision.id,)
        )

    orch.answer_decision(asked.decision.id, "sqlite")
    settle(orch, lead_id)

    assert memory_cards(orch) == []


def test_a_confirmed_answer_is_not_asked_again_without_its_decision(
    orch: Orchestrator, project: str
) -> None:
    lead_id = lead(orch, project)
    asked = orch.request_decision(lead_id, "Which database?")
    orch.answer_decision(asked.id, "sqlite")
    (card,) = memory_cards(orch)
    orch.answer_decision(card.id, memories.PRIVATE)
    settle(orch, lead_id)
    with orch.store.connection() as conn:  # only memory knows the answer now
        conn.execute("DELETE FROM decisions")

    again = orch.ask_owner(lead_id, [decisions.item("which database", [], None)])

    assert again.decision is None
    (earlier,) = again.earlier
    assert (earlier.decision, earlier.question, earlier.answer) == (
        asked.id,
        "Which database?",
        "sqlite",
    )
    assert earlier.memory is not None and earlier.memory.startswith("private memory answers.md#")


def test_a_hand_written_entry_with_the_question_as_source_answers_it(
    orch: Orchestrator, project: str
) -> None:
    memory.promote(
        Scope.PROJECT,
        repo_of(orch, project),
        Candidate(
            "Port", "8080", "decision", "Which port?", "owner", "answers", provenance="owner"
        ),
    )

    earlier = decisions.earlier_answer(orch.store, project, "which port")

    assert earlier is not None
    assert (earlier.decision, earlier.answer) == (None, "8080")
    assert earlier.memory == "project memory answers.md#port"


def test_a_decision_answer_comes_before_memory(orch: Orchestrator, project: str) -> None:
    lead_id = lead(orch, project)
    asked = orch.request_decision(lead_id, "Which port?")
    orch.answer_decision(asked.id, "8080")
    settle(orch, lead_id)
    memory.promote(
        Scope.USER,
        None,
        Candidate("Port", "80", "decision", "Which port?", "owner", "answers", provenance="owner"),
    )

    earlier = decisions.earlier_answer(orch.store, project, "Which port?")

    assert earlier == decisions.Earlier(asked.id, "Which port?", "8080")


def test_request_decision_gives_none_when_only_memory_answers(
    orch: Orchestrator, project: str
) -> None:
    lead_id = lead(orch, project)
    memory.promote(
        Scope.PROJECT,
        repo_of(orch, project),
        Candidate(
            "Port", "8080", "decision", "Which port?", "owner", "answers", provenance="owner"
        ),
    )

    assert orch.request_decision(lead_id, "Which port?") is None
    assert decisions.listing(orch.store) == []  # nothing asked
