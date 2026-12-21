"""The question gate (docs/workflows.md#gates): an agent checks what is already known before it
asks, and a question the owner has answered in the project is not asked again
(decisions.earlier_answer)."""

from __future__ import annotations

import json
import subprocess
from collections.abc import Callable
from typing import Any

import pytest
from fakeprovider import claude_runs
from test_decisions import as_agent, ask  # noqa: F401 (as_agent: a fixture)
from test_notifications import lead
from test_team_scenario import TIMEOUT, call
from test_workflow_gates import claude, gated  # noqa: F401 (claude: a fixture)

from agentd import config, decisions, mcp_server, roles, runner
from agentd.service import ORCHESTRATOR_ID, Orchestrator


def answered(orch: Orchestrator, agent_id: str, question: str, answer: str) -> int:
    decision = orch.request_decision(agent_id, question)
    with orch.store.connection() as conn:  # answered without a turn to deliver it
        conn.execute(
            "UPDATE decisions SET state = ?, answer = ?, closed_at = created_at WHERE id = ?",
            (decisions.ANSWERED, answer, decision.id),
        )
    return decision.id


@pytest.mark.parametrize(
    "asked",
    [
        "Which database?",
        "  which   DATABASE  ",
        "Which database",
        "Which database?!",
        "which database.",
    ],
)
def test_the_same_question_matches_whatever_its_case_spacing_and_end(
    orch: Orchestrator, project: str, asked: str
) -> None:
    first = answered(orch, lead(orch, project), "Which database?", "sqlite")

    earlier = decisions.earlier_answer(orch.store, project, asked)

    assert earlier == decisions.Earlier(first, "Which database?", "sqlite")


def test_another_question_or_another_project_does_not_match(
    orch: Orchestrator, project: str, tmp_path: Any
) -> None:
    answered(orch, lead(orch, project), "Which database?", "sqlite")
    other = orch.add_project(str(_repo(tmp_path / "other")), "other", "fake").name

    assert decisions.earlier_answer(orch.store, project, "Which database engine?") is None
    assert decisions.earlier_answer(orch.store, other, "Which database?") is None


def test_an_open_or_withdrawn_question_is_no_answer(orch: Orchestrator, project: str) -> None:
    lead_id = lead(orch, project)
    still_open = orch.request_decision(lead_id, "Which database?")
    assert decisions.earlier_answer(orch.store, project, "Which database?") is None

    orch.withdraw_decision(still_open.id, lead_id)

    assert decisions.earlier_answer(orch.store, project, "Which database?") is None


def test_the_latest_answer_wins(orch: Orchestrator, project: str) -> None:
    lead_id = lead(orch, project)
    answered(orch, lead_id, "Which database?", "sqlite")
    latest = answered(orch, lead_id, "Which database? ", "postgres")

    earlier = decisions.earlier_answer(orch.store, project, "which database")

    assert earlier is not None and (earlier.decision, earlier.answer) == (latest, "postgres")


def test_request_decision_answers_a_question_asked_before_and_records_nothing(
    orch: Orchestrator,
    project: str,
    as_agent: Callable,  # noqa: F811
) -> None:
    lead_id = lead(orch, project)
    first = answered(orch, lead_id, "Which database?", "sqlite")

    reply = ask(as_agent, lead_id, "which database", options=["sqlite", "postgres"])

    assert reply == {
        "already_answered": [
            {"decision": first, "question": "Which database?", "answer": "sqlite"}
        ],
        "next": mcp_server.ANSWERED_NEXT,
    }
    assert orch.list_decisions() == []
    assert len(decisions.asked_by(orch.store, lead_id)) == 1


def test_the_orchestrator_asks_again_outside_projects(
    orch: Orchestrator,
    as_agent: Callable,  # noqa: F811
) -> None:
    orch.orchestrator()
    answered(orch, ORCHESTRATOR_ID, "Go ahead?", "yes")

    reply = ask(as_agent, ORCHESTRATOR_ID, "Go ahead?")

    assert "decision_id" in reply  # no project: nothing to say the answer still holds


# -- the lead's brief ----------------------------------------------------------------------


def brief_of(orch: Orchestrator, agent_id: str) -> str:
    """The agent's `## Workflow` section as its turn gets it."""
    agent = orch.agent(agent_id)
    return runner.workflow_brief(orch.store, agent, roles.load(agent.role))


def test_the_brief_sends_the_lead_to_memory_and_earlier_answers_first(
    orch: Orchestrator, project: str
) -> None:
    lead_id = gated(orch, project, provider="fake", questions="wait")

    brief = brief_of(orch, lead_id)

    assert "check your memory, `.knowledge/` and the earlier answers" in brief
    assert "ask only what they leave open" in brief
    assert "Earlier answers" not in brief  # none yet


def test_the_brief_lists_the_projects_earlier_answers_newest_first(
    orch: Orchestrator, project: str
) -> None:
    lead_id = gated(orch, project, provider="fake", questions="assume")
    for n in range(decisions.EARLIER_ANSWERS + 2):
        answered(orch, lead_id, f"Question {n}?", f"answer {n}")
    orch.request_decision(lead_id, "Still open?")

    brief = brief_of(orch, lead_id)

    head, _, listed = brief.partition("### Earlier answers\n")
    assert "check your memory, `.knowledge/` and the earlier answers" in head
    lines = listed.splitlines()
    newest = decisions.EARLIER_ANSWERS + 1
    assert lines[0] == f"- Question {newest}? — answer {newest}"
    assert len(lines) == decisions.EARLIER_ANSWERS
    assert "Still open" not in listed and "Question 0?" not in listed


def test_a_long_earlier_answer_is_clipped_in_the_brief(orch: Orchestrator, project: str) -> None:
    lead_id = gated(orch, project, provider="fake")
    answered(orch, lead_id, "Which plan?", "x" * 1000)

    brief = brief_of(orch, lead_id)

    (line,) = brief.partition("### Earlier answers\n")[2].splitlines()
    assert len(line) <= decisions.EARLIER_LINE and line.endswith("…")


def test_only_a_lead_gets_the_earlier_answers(orch: Orchestrator, project: str) -> None:
    lead_id = gated(orch, project, provider="fake")
    answered(orch, lead_id, "Which database?", "sqlite")
    worker = orch.create_agent(project, parent_id=lead_id, share_with=lead_id).id

    assert "Earlier answers" in brief_of(orch, lead_id)
    assert "Earlier answers" not in brief_of(orch, worker)


# -- end to end on the fake CLI ------------------------------------------------------------


def test_a_lead_asking_again_gets_the_earlier_answer(orch: Orchestrator, claude: str) -> None:  # noqa: F811
    lead_id = gated(orch, claude)
    ask_it = call("request_decision", question="Which database?", options=["sqlite", "postgres"])

    orch.send(lead_id, ask_it)
    assert orch.wait_idle([lead_id], TIMEOUT)
    (decision,) = decisions.listing(orch.store)
    orch.answer_decision(decision.id, "1")
    assert orch.wait_idle([lead_id], TIMEOUT)
    orch.send(lead_id, ask_it.replace("Which database?", "which database"))
    assert orch.wait_idle([lead_id], TIMEOUT)

    questions = [d for d in decisions.asked_by(orch.store, lead_id) if d.kind is None]
    assert len(questions) == 1  # besides the memory card of its answer
    last = orch.store.runs_of(lead_id)[-1]
    outcome = next(
        line for line in last.result.splitlines() if line.startswith("CALL request_decision -> ")
    )
    reply = json.loads(outcome.removeprefix("CALL request_decision -> "))
    assert reply["already_answered"] == [
        {"decision": decision.id, "question": "Which database?", "answer": "sqlite"}
    ]
    (seen,) = claude_runs(config.run_dir(last.id))
    assert any("### Earlier answers\n- Which database? — sqlite" in arg for arg in seen["argv"])


def _repo(path: Any) -> Any:
    path.mkdir(parents=True)
    subprocess.run(["git", "init", "-q", "-b", "main"], cwd=path, check=True)
    subprocess.run(
        ["git", "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q",
         "--allow-empty", "-m", "init"],
        cwd=path,
        check=True,
    )  # fmt: skip
    return path
