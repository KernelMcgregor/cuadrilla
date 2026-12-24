"""The curator's memory part (ADR 0010): its system prompt gives it the day's log and its
task's report candidates to consolidate (memories.curator_section), and the candidates of
its report become memory cards for the agent that started it (memories.propose_curated, a
step of core/lifecycle.run_ended). The curator itself proposes nothing."""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path
from typing import Any

import pytest
from fakeprovider import FakeProvider
from test_notifications import settle

from agentd import config, decisions, desktop, memory, notify
from agentd.core import lifecycle, memories
from agentd.memory import Scope
from agentd.models import Run, RunStatus
from agentd.service import Orchestrator

PNPM = {
    "title": "Use pnpm",
    "body": "Install and run scripts with pnpm, never npm.",
    "type": "feedback",
    "source": "no, use pnpm, I told you",
}
CURATED = {**PNPM, "topic": "tooling", "provenance": "agent", "recommendation": ""}


@pytest.fixture(autouse=True)
def quiet(monkeypatch: pytest.MonkeyPatch) -> None:
    """run_ended's other steps (notifications, the desktop) are not under test here."""
    monkeypatch.setattr(notify, "run_ended", lambda *args, **kw: None)
    monkeypatch.setattr(desktop, "turn_ended", lambda *args, **kw: None)


def no_launch(run: Run) -> None:
    raise AssertionError("nothing is launched here")


def agent(orch: Orchestrator, project: str, role: str, parent: str | None, name: str) -> str:
    """An agent on the fake provider. The curator's role owns `.knowledge/`, which the fake
    cannot enforce, so its owned paths are taken off: they are not under test here."""
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(FakeProvider, "enforces_ownership", True, raising=False)
        agent_id = orch.create_agent(
            project, name=name, role=role, provider="fake", worktree=False, parent_id=parent
        ).id
    with orch.store.connection() as conn:
        conn.execute("UPDATE agents SET owned_paths = NULL WHERE id = ?", (agent_id,))
    return agent_id


def finish(orch: Orchestrator, agent_id: str, structured: Any = None, result: str = "") -> int:
    run = orch.store.add_run(agent_id, "the task")
    orch.store.finish_run(run.id, RunStatus.DONE, result=result, structured=structured)
    lifecycle.run_ended(orch.store, run.id, agent_id, no_launch)
    return run.id


def report(summary: str, *candidates: dict) -> dict:
    return {
        "status": "done", "summary": summary, "branch": None, "commits": [], "tests": "",
        "open": [], "memory": list(candidates),
    }  # fmt: skip


def cards(orch: Orchestrator) -> list[decisions.Decision]:
    return [d for d in decisions.listing(orch.store, closed=True) if d.kind == memories.KIND]


def task(orch: Orchestrator, project: str) -> tuple[str, str]:
    """A lead with a curator under it."""
    lead_id = agent(orch, project, "lead", None, "lead")
    return lead_id, agent(orch, project, "curator", lead_id, "curator")


def test_a_log_with_a_repeated_correction_yields_one_card(orch: Orchestrator, project: str) -> None:
    lead_id, curator = task(orch, project)
    for name in ("one", "two"):
        worker = agent(orch, project, "worker", lead_id, name)
        finish(orch, worker, report("Switched to pnpm: the owner said use pnpm.", PNPM))

    # The curator's turn, on the fake provider: its prompt holds the log and the candidates.
    orch.send(curator, "Record what the task learned.")
    settle(orch, curator)
    (run,) = orch.store.runs_of(curator)
    prompt = json.loads((config.run_dir(run.id) / "ctx.json").read_text())["system_prompt"]
    section = prompt[prompt.index("## Memory to consolidate") :]
    assert section.count("Switched to pnpm: the owner said use pnpm.") == 2
    assert section.count('"Use pnpm"') == 1 and "(2 reports:" in section

    # Its report names the correction twice (once per log line): one card, for its lead.
    finish(orch, curator, {"summary": "Noted pnpm.", "memory": [CURATED, CURATED]})

    (card,) = cards(orch)
    assert card.agent_id == lead_id and card.state == decisions.OPEN
    assert card.question.startswith(f'Remember "Use pnpm"? {curator} quotes "no, use pnpm')
    assert card.candidate is not None and card.candidate["topic"] == "tooling"


def test_the_owners_answer_writes_the_entry_naming_the_curator(
    orch: Orchestrator, project: str
) -> None:
    _, curator = task(orch, project)
    finish(orch, curator, {"summary": "", "memory": [CURATED]})
    (card,) = cards(orch)

    orch.answer_decision(card.id, memories.THIS_PROJECT)

    (entry,) = memory.active(Scope.PROJECT, orch.project(project).path)
    assert entry.title == "Use pnpm" and entry.file == "tooling.md"
    assert entry.origin == f"owner, decision #{card.id}, proposed by {curator}"


def test_candidates_already_held_or_asked_add_no_card(orch: Orchestrator, project: str) -> None:
    _, curator = task(orch, project)
    repo = orch.project(project).path
    held = {**CURATED, "title": "Tabs", "body": "Indent with tabs.", "topic": "style"}
    memory.promote(Scope.PROJECT, repo, memories.candidate_of(held, "owner, decision #1"))
    finish(orch, curator, {"summary": "", "memory": [CURATED]})

    # A later curator run: pnpm is on an open card, tabs are an entry already.
    finish(orch, curator, {"summary": "", "memory": [CURATED, {**held, "title": "Indent"}]})

    assert [card.candidate["title"] for card in cards(orch)] == ["Use pnpm"]


def test_a_run_ended_again_proposes_nothing_new(orch: Orchestrator, project: str) -> None:
    _, curator = task(orch, project)
    run_id = finish(orch, curator, {"summary": "", "memory": [CURATED]})
    (card,) = cards(orch)
    orch.answer_decision(card.id, memories.DONT_REMEMBER)

    lifecycle.run_ended(orch.store, run_id, curator, no_launch, recheck=True)  # reconcile

    assert len(cards(orch)) == 1


def test_only_a_curator_with_a_parent_proposes(orch: Orchestrator, project: str) -> None:
    lone = agent(orch, project, "curator", None, "lone")
    worker = agent(orch, project, "worker", agent(orch, project, "lead", None, "lead"), "worker")

    finish(orch, lone, {"summary": "", "memory": [CURATED]})
    finish(orch, worker, report("Done.", PNPM))

    assert cards(orch) == []


def test_untrusted_text_has_no_recommendation_and_a_secret_is_left_out(
    orch: Orchestrator, project: str
) -> None:
    _, curator = task(orch, project)
    untrusted = {**CURATED, "provenance": "untrusted", "recommendation": "This project: sure"}
    secret = {**CURATED, "title": "Key", "body": "api_key = abcdefgh12345678", "topic": "keys"}
    unknown = {**CURATED, "title": "Odd", "provenance": "owner"}
    bad = {**CURATED, "title": "Bad", "recommendation": ["not", "text"]}

    run_id = finish(orch, curator, {"summary": "", "memory": [bad, untrusted, secret, unknown, 3]})

    by_title = {card.candidate["title"]: card for card in cards(orch)}
    assert sorted(by_title) == ["Odd", "Use pnpm"]
    assert by_title["Use pnpm"].recommendation is None
    assert by_title["Odd"].candidate["provenance"] == memory.UNTRUSTED  # only the service vouches
    notes = [event.text for event in orch.store.events(curator) if event.run_id == run_id]
    assert any("Key" in note and "left out" in note for note in notes)


def test_the_section_drops_held_candidates_and_reads_only_the_tasks_log(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    lead_id, curator = task(orch, project)
    worker = agent(orch, project, "worker", lead_id, "worker")
    stranger = agent(orch, project, "worker", None, "stranger")
    held = {**PNPM, "title": "Tabs", "body": "Indent with tabs."}
    memory.promote(
        Scope.PROJECT, repo, memories.candidate_of({**CURATED, **held}, "owner, decision #1")
    )
    finish(orch, worker, report("Fixed the form.", held, PNPM))
    finish(orch, stranger, report("Another task's note."))

    section = memories.curator_section(orch.store, orch.agent(curator))

    assert section.startswith("## Memory to consolidate")
    assert "Fixed the form." in section and "Another task's note." not in section
    assert '"Use pnpm"' in section and '"Tabs"' not in section
    log = repo / ".agents" / "memory" / "log" / f"{dt.date.today().isoformat()}.md"
    assert str(log) in section


def test_no_section_for_other_roles_or_nothing_to_consolidate(
    orch: Orchestrator, project: str
) -> None:
    lead_id, curator = task(orch, project)

    assert memories.curator_section(orch.store, orch.agent(curator)) == ""
    assert memories.curator_section(orch.store, orch.agent(lead_id)) == ""
