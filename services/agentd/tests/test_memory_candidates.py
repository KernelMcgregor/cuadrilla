"""Writing memory (build plan, Part 3.3): a lead proposes a candidate with `propose_memory`,
the owner picks its location on a decision card of kind `memory`, and the answer writes it
(core/memories.py, memory.promote). Workers never write memory: they list candidates in
their report."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import pytest
from test_decisions import worker
from test_notifications import lead, settle
from typer.testing import CliRunner

from agentd import cli, decisions, mcp_server, memory, roles
from agentd.core import memories
from agentd.memory import Candidate, MemoryRefused, Scope
from agentd.service import ORCHESTRATOR_ID, Orchestrator, OrchestratorError

CANDIDATE = {
    "title": "Fonts are Inter",
    "body": "Use Inter for every font.",
    "type": "preference",
    "source": "make all the fonts like this",
    "topic": "typography",
}


@pytest.fixture
def as_agent(monkeypatch: pytest.MonkeyPatch) -> Callable[[str | None], None]:
    """Make the MCP tools act for an agent (None: the interactive session)."""

    def act(agent_id: str | None) -> None:
        if agent_id:
            monkeypatch.setenv("ORCH_AGENT_ID", agent_id)
        else:
            monkeypatch.delenv("ORCH_AGENT_ID", raising=False)

    return act


def propose(as_agent: Callable, agent_id: str | None, **fields: object) -> dict:
    as_agent(agent_id)
    try:
        return mcp_server.propose_memory(**{**CANDIDATE, **fields})  # type: ignore[arg-type]
    finally:
        as_agent(None)


def repo_of(orch: Orchestrator, project: str) -> Path:
    return Path(orch.project(project).path)


# -- memory.promote: supersede on conflict ---------------------------------------


def candidate(**fields: str) -> Candidate:
    values = {**CANDIDATE, "origin": "owner, decision #1"}
    values.update(fields)
    return Candidate(**values)


def test_promote_writes_a_new_entry(repo: Path) -> None:
    stored, gone = memory.promote(Scope.PROJECT, repo, candidate())

    assert gone is None
    assert stored.file == "typography.md" and stored.id == "fonts-are-inter"
    assert stored.source == "make all the fonts like this" and stored.origin == "owner, decision #1"
    assert [e.id for e in memory.active(Scope.PROJECT, repo)] == ["fonts-are-inter"]


def test_promote_supersedes_an_entry_of_the_same_title_with_another_body(repo: Path) -> None:
    memory.promote(Scope.PROJECT, repo, candidate(body="Use Geist for every font."))

    stored, gone = memory.promote(Scope.PROJECT, repo, candidate())

    assert gone is not None and gone.id == "fonts-are-inter"
    assert stored.id == "fonts-are-inter-2"
    (old,) = [e for e in memory.read(Scope.PROJECT, repo) if e.id == gone.id]
    assert (
        old.status == memory.SUPERSEDED and old.superseded_by == "typography.md#fonts-are-inter-2"
    )
    assert [e.body for e in memory.active(Scope.PROJECT, repo)] == ["Use Inter for every font."]


def test_promote_of_the_same_body_refreshes_and_supersedes_nothing(repo: Path) -> None:
    first, _ = memory.promote(Scope.PROJECT, repo, candidate())

    again, gone = memory.promote(Scope.PROJECT, repo, candidate(title="Fonts"))

    assert gone is None and again.id == first.id
    assert len(memory.read(Scope.PROJECT, repo)) == 1


def test_promote_leaves_other_locations_alone(repo: Path) -> None:
    memory.promote(Scope.USER, None, candidate(body="Use Geist for every font."))

    _, gone = memory.promote(Scope.PROJECT, repo, candidate())

    assert gone is None
    assert [e.body for e in memory.active(Scope.USER, None)] == ["Use Geist for every font."]


def test_check_refuses_a_bad_candidate_before_anything_is_written() -> None:
    with pytest.raises(MemoryRefused, match="topic"):
        memory.check(candidate(topic="Type Faces"))
    with pytest.raises(MemoryRefused, match="secret"):
        memory.check(candidate(body="token = abcdefgh12345678"))
    with pytest.raises(MemoryRefused, match="type"):
        memory.check(candidate(type="mood"))
    with pytest.raises(MemoryRefused, match="source and origin"):
        memory.check(candidate(source=" "))


# -- propose_memory: the card -----------------------------------------------------


def test_a_proposal_is_an_open_card_and_writes_nothing(
    orch: Orchestrator, project: str, as_agent: Callable
) -> None:
    lead_id = lead(orch, project)

    reply = propose(as_agent, lead_id, recommendation="This project: it is about this app")

    decision = decisions.get(orch.store, reply["decision_id"])
    assert decision is not None and decision.state == decisions.OPEN
    assert decision.kind == memories.KIND and decision.agent_id == lead_id
    assert decision.options == list(memories.CHOICES)
    assert "Fonts are Inter" in decision.question and "Use Inter" in decision.question
    assert '"make all the fonts like this"' in decision.question
    assert decision.recommendation == "This project: it is about this app"
    assert decision.candidate == {**CANDIDATE, "paths": None}
    assert reply["next"] == mcp_server.MEMORY_NEXT
    assert memory.read(Scope.PROJECT, repo_of(orch, project)) == []
    assert memory.read(Scope.USER, None) == []


def test_a_card_without_a_project_offers_all_projects_or_nothing(
    orch: Orchestrator, as_agent: Callable
) -> None:
    orch.orchestrator()

    reply = propose(as_agent, ORCHESTRATOR_ID)

    decision = decisions.get(orch.store, reply["decision_id"])
    assert decision is not None
    assert decision.options == [memories.ALL_PROJECTS, memories.DONT_REMEMBER]


def test_a_bad_candidate_is_refused_and_no_card_is_recorded(
    orch: Orchestrator, project: str, as_agent: Callable
) -> None:
    lead_id = lead(orch, project)

    with pytest.raises(OrchestratorError, match="secret"):
        propose(as_agent, lead_id, body="password: hunter2hunter2")
    with pytest.raises(OrchestratorError, match="topic"):
        propose(as_agent, lead_id, topic="log")

    assert orch.list_decisions() == []


def test_workers_never_write_memory(orch: Orchestrator, project: str, as_agent: Callable) -> None:
    worker_id = worker(orch, project)

    assert "propose_memory" in mcp_server.removed_tools(worker_id)
    with pytest.raises(OrchestratorError, match="list memory candidates in your report"):
        orch.propose_memory(worker_id, CANDIDATE)
    assert orch.list_decisions() == []


def test_the_interactive_session_is_refused(as_agent: Callable) -> None:
    with pytest.raises(OrchestratorError, match="ask them here"):
        propose(as_agent, None)


# -- the answer -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("answer", "scope"),
    [("1", Scope.PROJECT), ("all projects", Scope.USER), ("Private", Scope.PRIVATE)],
)
def test_the_answer_writes_the_entry_where_the_owner_chose(
    orch: Orchestrator, project: str, as_agent: Callable, answer: str, scope: Scope
) -> None:
    lead_id = lead(orch, project)
    decision_id = propose(as_agent, lead_id)["decision_id"]
    repo = repo_of(orch, project)

    result = orch.answer_decision(decision_id, answer)

    (entry,) = memory.active(scope, None if scope is Scope.USER else repo)
    assert entry.title == "Fonts are Inter" and entry.body == "Use Inter for every font."
    assert entry.source == "make all the fonts like this" and entry.file == "typography.md"
    assert entry.origin == f"owner, decision #{decision_id}, proposed by {lead_id}"
    others = [s for s in Scope if s is not scope]
    assert all(memory.read(s, repo) == [] for s in others)
    labels = {v: k for k, v in memories.CHOICES.items()}
    assert result["decision"]["answer"] == labels[scope]
    prompt = orch.store.get_run(result["run_id"]).prompt
    assert prompt.startswith(f"Decision #{decision_id} — Remember")
    assert f"saved as {scope} memory typography.md#fonts-are-inter" in prompt
    settle(orch, lead_id)


def test_dont_remember_writes_nothing(orch: Orchestrator, project: str, as_agent: Callable) -> None:
    lead_id = lead(orch, project)
    decision_id = propose(as_agent, lead_id)["decision_id"]

    result = orch.answer_decision(decision_id, "4")

    assert result["decision"]["answer"] == memories.DONT_REMEMBER
    repo = repo_of(orch, project)
    assert all(memory.read(scope, repo) == [] for scope in Scope)
    assert "nothing was saved" in orch.store.get_run(result["run_id"]).prompt
    settle(orch, lead_id)


def test_the_answer_supersedes_a_conflicting_entry_and_says_so(
    orch: Orchestrator, project: str, as_agent: Callable
) -> None:
    lead_id = lead(orch, project)
    repo = repo_of(orch, project)
    memory.promote(Scope.PROJECT, repo, candidate(body="Use Geist for every font."))
    decision_id = propose(as_agent, lead_id)["decision_id"]

    result = orch.answer_decision(decision_id, "1")

    assert [e.body for e in memory.active(Scope.PROJECT, repo)] == ["Use Inter for every font."]
    prompt = orch.store.get_run(result["run_id"]).prompt
    assert "supersedes typography.md#fonts-are-inter" in prompt
    settle(orch, lead_id)


def test_an_answer_that_is_not_a_choice_is_refused_and_the_card_stays_open(
    orch: Orchestrator, project: str, as_agent: Callable
) -> None:
    lead_id = lead(orch, project)
    decision_id = propose(as_agent, lead_id)["decision_id"]

    for wrong in ("maybe later", "5", ["1", "2"]):
        with pytest.raises(OrchestratorError, match="choose one of"):
            orch.answer_decision(decision_id, wrong)

    decision = decisions.get(orch.store, decision_id)
    assert decision is not None and decision.state == decisions.OPEN
    assert orch.store.runs_of(lead_id) == []


def test_a_project_choice_without_a_project_is_refused(
    orch: Orchestrator, as_agent: Callable
) -> None:
    orch.orchestrator()
    decision_id = propose(as_agent, ORCHESTRATOR_ID)["decision_id"]

    with pytest.raises(OrchestratorError, match="choose one of"):
        orch.answer_decision(decision_id, "This project")


def test_a_refused_write_leaves_the_card_open(
    orch: Orchestrator, project: str, as_agent: Callable
) -> None:
    lead_id = lead(orch, project)
    decision_id = propose(as_agent, lead_id)["decision_id"]
    folder = repo_of(orch, project) / ".agents" / "memory"
    folder.parent.mkdir(parents=True)
    folder.write_text("not a directory")

    with pytest.raises(OrchestratorError, match="not a plain directory"):
        orch.answer_decision(decision_id, "1")

    decision = decisions.get(orch.store, decision_id)
    assert decision is not None and decision.state == decisions.OPEN


def test_the_command_line_answers_a_memory_card(
    orch: Orchestrator, project: str, as_agent: Callable
) -> None:
    lead_id = lead(orch, project)
    decision_id = propose(as_agent, lead_id)["decision_id"]

    answered = CliRunner().invoke(cli.app, ["decide", str(decision_id), "2"])

    assert answered.exit_code == 0, answered.output
    assert f"#{decision_id} answered: All projects -> {lead_id}" in answered.output
    assert [e.id for e in memory.active(Scope.USER, None)] == ["fonts-are-inter"]
    settle(orch, lead_id)


# -- the worker's report ----------------------------------------------------------


def test_the_worker_report_lists_memory_candidates() -> None:
    schema = roles.output_schema(roles.load("worker")) or {}

    listed = schema["properties"]["memory"]
    assert "memory" in schema["required"]
    item = listed["items"]
    assert set(item["properties"]) == {"title", "body", "type", "source"}
    assert item["properties"]["type"]["enum"] == list(memory.TYPES)
    assert item["additionalProperties"] is False
