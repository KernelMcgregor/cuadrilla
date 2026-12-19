"""Question cards (docs/agents.md#decisions): one decision that asks up to MAX_QUESTIONS
questions, each with options and free text, answered together and delivered as one message."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable

import pytest
from starlette.testclient import TestClient
from test_decisions import ORIGIN, as_agent  # noqa: F401 (as_agent: a fixture)
from test_notifications import lead, settle
from test_questions import answered
from test_team_scenario import TIMEOUT, call
from test_workflow_gates import claude, gated  # noqa: F401 (claude: a fixture)
from typer.testing import CliRunner

from agentd import cli, decisions, mcp_server
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

DB = {"question": "Which database?", "options": ["sqlite", "postgres"], "recommendation": "sqlite"}
PORT = {"question": "Which port?"}
CI = {"question": "Run CI on macOS too?", "options": ["yes", "no"]}


def card(as_agent: Callable, agent_id: str, *more: dict, first: dict = DB) -> dict:  # noqa: F811
    as_agent(agent_id)
    try:
        return mcp_server.request_decision(**first, more=list(more))
    finally:
        as_agent(None)


def test_a_card_keeps_its_first_question_where_older_code_reads_it(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
) -> None:
    lead_id = lead(orch, project)

    reply = card(as_agent, lead_id, PORT, CI)

    decision = decisions.get(orch.store, reply["decision_id"])
    assert decision is not None and reply["next"] == mcp_server.DECISION_NEXT
    assert decision.questions == [
        {
            "question": "Which database?",
            "options": ["sqlite", "postgres"],
            "recommendation": "sqlite",
        },
        {"question": "Which port?", "options": [], "recommendation": None},
        {"question": "Run CI on macOS too?", "options": ["yes", "no"], "recommendation": None},
    ]
    assert (decision.question, decision.options) == ("Which database?", ["sqlite", "postgres"])
    assert decision.recommendation == "sqlite" and decision.answers == []
    (item,) = orch.list_decisions()
    assert item["questions"] == decision.questions


def test_a_single_question_is_stored_as_before_and_reads_as_a_card_of_one(
    orch: Orchestrator, project: str
) -> None:
    decision = orch.request_decision(lead(orch, project), "Which port?", ["80", "8080"])

    with orch.store.connection() as conn:
        row = conn.execute("SELECT questions, answers FROM decisions").fetchone()
    assert tuple(row) == (None, None)
    assert decision.questions == [
        {"question": "Which port?", "options": ["80", "8080"], "recommendation": None}
    ]


@pytest.mark.parametrize(
    ("more", "error"),
    [
        ([{"question": f"Q{n}?"} for n in range(decisions.MAX_QUESTIONS)],
         f"at most {decisions.MAX_QUESTIONS} questions"),
        ([{"question": "which DATABASE"}], "question 2 asks question 1 again"),
        ([{"options": ["a"]}], "question 2: question must not be empty"),
        ([{"question": "Q?", "colour": "red"}], "question 2: unknown field 'colour'"),
        (["Which port?"], "question 2 must be an object"),
        ([{"question": "Q?", "options": ["a", "a"]}], "question 2: options must differ"),
    ],
)  # fmt: skip
def test_a_card_that_cannot_be_asked_is_refused(
    orch: Orchestrator, project: str, more: list, error: str
) -> None:
    with pytest.raises(OrchestratorError, match=error):
        orch.ask_owner(lead(orch, project), [DB, *more])
    assert orch.list_decisions() == []


# -- answering -------------------------------------------------------------------------------


def test_a_card_is_answered_at_once_and_delivered_as_one_message(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
) -> None:
    lead_id = lead(orch, project)
    decision_id = card(as_agent, lead_id, PORT, CI)["decision_id"]

    result = orch.answer_decision(decision_id, ["2", "8080", "1"])

    decision = decisions.get(orch.store, decision_id)
    assert decision is not None and decision.state == decisions.ANSWERED
    assert decision.answers == ["postgres", "8080", "yes"]
    assert decision.answer == "1. postgres\n2. 8080\n3. yes"
    run = orch.store.get_run(result["run_id"])
    assert run.prompt == (
        f"Decision #{decision_id}\n"
        "1. Which database?\nAnswer: postgres\n"
        "2. Which port?\nAnswer: 8080\n"
        "3. Run CI on macOS too?\nAnswer: yes"
    )
    settle(orch, lead_id)


@pytest.mark.parametrize(
    ("given", "error"),
    [
        (["1", "8080"], "3 answers, one per question"),
        ("postgres", "3 answers, one per question"),
        (["1", "", "yes"], "answer 2 must not be empty"),
        (["1", 8080, "yes"], "answer 2 must be a string"),
    ],
)
def test_a_card_takes_one_answer_per_question(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
    given: object,
    error: str,
) -> None:
    decision_id = card(as_agent, lead(orch, project), PORT, CI)["decision_id"]

    with pytest.raises(OrchestratorError, match=error):
        orch.answer_decision(decision_id, given)

    assert decisions.get(orch.store, decision_id).state == decisions.OPEN


def test_one_question_takes_its_answer_alone_or_in_a_list(orch: Orchestrator, project: str) -> None:
    lead_id = lead(orch, project)
    first = orch.request_decision(lead_id, "Which port?", ["80", "8080"])
    second = orch.request_decision(lead_id, "Which host?")

    orch.answer_decision(first.id, ["2"])
    orch.answer_decision(second.id, "localhost")

    assert decisions.get(orch.store, first.id).answer == "8080"
    assert decisions.get(orch.store, second.id).answers == ["localhost"]
    with orch.store.connection() as conn:
        query = "SELECT answers FROM decisions WHERE kind IS NULL ORDER BY id"
        rows = conn.execute(query).fetchall()
    assert [row[0] for row in rows] == [None, None]  # stored as before
    settle(orch, lead_id)


# -- no re-asking (#221) ---------------------------------------------------------------------


def test_questions_answered_before_are_left_off_the_card(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
) -> None:
    lead_id = lead(orch, project)
    before = answered(orch, lead_id, "Which port?", "8080")

    reply = card(as_agent, lead_id, {"question": "which port"}, CI)

    decision = decisions.get(orch.store, reply["decision_id"])
    assert [q["question"] for q in decision.questions] == [
        "Which database?",
        "Run CI on macOS too?",
    ]
    assert reply["already_answered"] == [
        {"decision": before, "question": "Which port?", "answer": "8080"}
    ]


def test_a_card_whose_every_question_was_answered_records_nothing(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
) -> None:
    lead_id = lead(orch, project)
    db = answered(orch, lead_id, "Which database?", "sqlite")
    port = answered(orch, lead_id, "Which port?", "8080")

    reply = card(as_agent, lead_id, PORT)

    assert reply == {
        "already_answered": [
            {"decision": db, "question": "Which database?", "answer": "sqlite"},
            {"decision": port, "question": "Which port?", "answer": "8080"},
        ],
        "next": mcp_server.ANSWERED_NEXT,
    }
    assert orch.list_decisions() == []


def test_an_answered_cards_questions_are_each_an_earlier_answer(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
) -> None:
    lead_id = lead(orch, project)
    decision_id = card(as_agent, lead_id, PORT)["decision_id"]
    orch.answer_decision(decision_id, ["sqlite", "8080"])
    settle(orch, lead_id)

    earlier = decisions.earlier_answer(orch.store, project, "which port")

    assert earlier == decisions.Earlier(decision_id, "Which port?", "8080")
    section = decisions.earlier_answers(orch.store, project)
    assert "- Which database? — sqlite\n- Which port? — 8080" in section


# -- CLI and API -------------------------------------------------------------------------------


def test_the_cli_lists_a_card_and_answers_each_question(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
) -> None:
    lead_id = lead(orch, project)
    decision_id = card(as_agent, lead_id, PORT, CI)["decision_id"]
    runner = CliRunner()

    listed = runner.invoke(cli.app, ["decisions"]).output
    assert (
        "  1. Which database?\n    1) sqlite\n    2) postgres\n    recommends: sqlite\n" in listed
    )
    assert "  2. Which port?\n  3. Run CI on macOS too?\n    1) yes\n" in listed

    short = runner.invoke(cli.app, ["decide", str(decision_id), "1"])
    assert short.exit_code == 1 and "3 answers, one per question" in short.output
    done = runner.invoke(cli.app, ["decide", str(decision_id), "1", "8080", "no"])
    assert done.exit_code == 0, done.output
    assert f"#{decision_id} answered: sqlite; 8080; no -> {lead_id}" in done.output
    settle(orch, lead_id)


def test_the_api_answers_a_card(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
) -> None:
    client = TestClient(app, base_url="http://localhost")
    lead_id = lead(orch, project)
    decision_id = card(as_agent, lead_id, PORT)["decision_id"]
    path = f"/api/decisions/{decision_id}/answer"

    (item,) = client.get("/api/state").json()["decisions"]
    assert [q["question"] for q in item["questions"]] == ["Which database?", "Which port?"]
    wrong = client.post(path, json={"answer": "sqlite"}, headers=ORIGIN)
    assert wrong.status_code == 400 and "2 answers" in wrong.json()["error"]
    done = client.post(path, json={"answers": ["postgres", "8080"]}, headers=ORIGIN)
    assert done.status_code == 200, done.json()
    assert done.json()["decision"]["answers"] == ["postgres", "8080"]
    settle(orch, lead_id)


# -- old databases -----------------------------------------------------------------------------


def test_an_old_decision_row_reads_as_a_card_of_one(orch: Orchestrator, project: str) -> None:
    lead_id = lead(orch, project)
    with orch.store.connection() as conn:  # as older code writes it: no questions, no answers
        conn.execute(
            "INSERT INTO decisions (agent_id, project, question, options, state, answer,"
            " created_at) VALUES (?, ?, 'Keep it?', ?, 'answered', 'yes', 't')",
            (lead_id, project, json.dumps(["yes", "no"])),
        )

    (old,) = decisions.asked_by(orch.store, lead_id)

    assert old.questions == [
        {"question": "Keep it?", "options": ["yes", "no"], "recommendation": None}
    ]
    assert old.answers == ["yes"]


def test_older_code_reads_a_card_as_its_first_question(orch: Orchestrator, project: str) -> None:
    decision = orch.ask_owner(lead(orch, project), [DB, PORT]).decision
    assert decision is not None

    with sqlite3.connect(orch.store.path) as conn:  # the columns older code selects
        row = conn.execute(
            "SELECT question, options, recommendation FROM decisions WHERE id = ?", (decision.id,)
        ).fetchone()

    assert row == ("Which database?", json.dumps(["sqlite", "postgres"]), "sqlite")


# -- end to end on the fake CLI ------------------------------------------------------------------


def test_a_lead_asks_a_card_and_gets_every_answer_in_one_turn(
    orch: Orchestrator,
    claude: str,  # noqa: F811
) -> None:
    lead_id = gated(orch, claude)
    orch.send(lead_id, call("request_decision", **DB, more=[PORT, CI]))
    assert orch.wait_idle([lead_id], TIMEOUT)
    (decision,) = decisions.listing(orch.store)
    turns = len(orch.store.runs_of(lead_id))

    orch.answer_decision(decision.id, ["1", "8080", "2"])
    assert orch.wait_idle([lead_id], TIMEOUT)

    runs = orch.store.runs_of(lead_id)
    assert len(runs) == turns + 1
    assert "3. Run CI on macOS too?\nAnswer: no" in runs[-1].prompt
