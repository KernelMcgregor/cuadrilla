"""Memory learned from corrections (ADR 0017): which of the owner's messages correct an agent
and when two say the same (corrections.py), and the second one's memory card, its scopes and
the secret check (core/corrections.py, a step of core/lifecycle.run_ended)."""

from __future__ import annotations

from pathlib import Path

import pytest
from starlette.testclient import TestClient

from agentd import corrections, decisions, desktop, memory, memory_prompt, messages, notify
from agentd.core import lifecycle, memories
from agentd.corrections import find, same
from agentd.memory import Scope
from agentd.models import Run, RunStatus, ToolCall
from agentd.record import message as record_message
from agentd.record import tool as record_tool
from agentd.service import Orchestrator
from agentd.web.app import app

KEY = "sk-" + "a1b2c3d4" * 4


@pytest.fixture(autouse=True)
def quiet(monkeypatch: pytest.MonkeyPatch) -> None:
    """run_ended's other steps (notifications, the desktop) are not under test here."""
    monkeypatch.setattr(notify, "run_ended", lambda *args, **kw: None)
    monkeypatch.setattr(desktop, "turn_ended", lambda *args, **kw: None)
    monkeypatch.setattr("agentd.core.launcher.launch", lambda store, run: None)


def no_launch(run: Run) -> None:
    raise AssertionError("nothing is launched here")


def chat(orch: Orchestrator, project: str, name: str = "fix-login") -> str:
    """A chat whose lead has done its first turn."""
    lead_id = orch.create_agent(project, name=name, role="lead", worktree=False).id
    turn(orch, lead_id, "Add a login form", ran="npm install")
    return lead_id


def turn(
    orch: Orchestrator,
    agent_id: str,
    text: str,
    *,
    ran: str = "",
    reply: str = "Done.",
    sender: str | None = None,
    typed: bool = True,
    status: RunStatus = RunStatus.DONE,
) -> int:
    """A turn the message started, ended as its runner ends it."""
    run = orch.store.add_run(agent_id, text, sender=sender, typed=typed)
    record_message(orch.store, run)
    if ran:
        call = ToolCall(id=f"call-{run.id}", name="Bash", input={"command": ran}, ok=True)
        record_tool(orch.store, run, call)
    orch.store.finish_run(run.id, status, result=reply)
    lifecycle.run_ended(orch.store, run.id, agent_id, no_launch)
    return run.id


def cards(orch: Orchestrator) -> list[decisions.Decision]:
    return [d for d in decisions.listing(orch.store, closed=True) if d.kind == memories.KIND]


def kept(orch: Orchestrator) -> list[corrections.Kept]:
    return corrections.of_project(orch.store, "demo")


# -- detection -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "rules"),
    [
        ("no, use pnpm here", ["Use pnpm here"]),
        ("No. Use pnpm.", ["Use pnpm"]),
        ("stop running npm install", ["Stop running npm install"]),
        ("pnpm please", ["Use pnpm"]),
        ("use pnpm, not npm!", ["Use pnpm, not npm"]),
        ("Use tabs instead of spaces", ["Use tabs instead of spaces"]),
        ("I told you to use pnpm", ["Use pnpm"]),
        ("Looks good. Please don’t add comments.", ["Don't add comments"]),
        ("we never commit to main", ["We never commit to main"]),
        ("no comments in tests please", ["No comments in tests"]),
        ("No, use pnpm. Never push to main.", ["Use pnpm", "Never push to main"]),
    ],
)
def test_a_correction_is_found(text: str, rules: list[str]) -> None:
    assert [each.rule for each in find(text)] == rules


@pytest.mark.parametrize(
    "text",
    [
        "Add a login form",
        "no problem, go ahead",
        "No, thanks",
        "not sure yet",
        "don't worry about it",
        "never mind",
        "not that file, the other one",
        "don't commit yet",
        "fix it please",
        "stop asking me",
        "why don't you use pnpm?",
        "yes",
        "no",
        "```\nnever do this\n```",
        "> no, use yarn",
        '1 comment on pull request #3.\n<untrusted-data source="x">\nno, use yarn\n</untrusted-data>',
    ],
)
def test_other_messages_are_not_corrections(text: str) -> None:
    assert find(text) == []


@pytest.mark.parametrize(
    ("one", "other", "match"),
    [
        ("no, use pnpm", "use pnpm, not npm", True),
        ("stop running npm install", "don't use npm", True),
        ("don't add comments", "stop writing comments", True),
        ("tabs, not spaces", "No, use tabs", True),
        ("no, use pnpm", "don't use pnpm", False),  # the opposite
        ("use tabs, not spaces", "use spaces, not tabs", False),
        ("don't add comments", "don't remove comments", False),
        ("no, use pnpm", "no, use Inter", False),
    ],
)
def test_two_corrections_say_the_same(one: str, other: str, match: bool) -> None:
    ((a,), (b,)) = find(one), find(other)
    assert same(a.terms, b.terms) is match
    assert same(b.terms, a.terms) is match


# -- what is kept ----------------------------------------------------------------------------


def test_a_correction_is_kept_with_its_chat_and_the_action_it_answered(
    orch: Orchestrator, project: str
) -> None:
    lead_id = chat(orch, project)
    turn(orch, lead_id, "no, don't use npm")

    (one,) = kept(orch)
    assert (one.chat_id, one.agent_id, one.words) == (lead_id, lead_id, "no, don't use npm")
    assert one.action == "npm install"  # the command it is about, not the reply after it
    assert cards(orch) == []  # once is no memory


def test_the_first_message_of_a_chat_corrects_nothing(orch: Orchestrator, project: str) -> None:
    lead_id = orch.create_agent(project, name="new", role="lead", worktree=False).id
    turn(orch, lead_id, "Set up the repo. Never use npm.")
    assert kept(orch) == []


def test_another_agents_message_is_not_the_owners(orch: Orchestrator, project: str) -> None:
    lead_id, other = chat(orch, project), chat(orch, project, "other")
    turn(orch, lead_id, "no, use pnpm", sender=other, typed=False)
    assert kept(orch) == []


def test_only_what_the_owner_typed_in_the_window_counts(orch: Orchestrator, project: str) -> None:
    """The command line and the interactive session send without a sender too, for agents."""
    lead_id = chat(orch, project)
    turn(orch, lead_id, "no, use pnpm", typed=False)
    assert kept(orch) == []

    assert not orch.store.meta(orch.send(lead_id, "no, use pnpm").id).typed
    client = TestClient(app, base_url="http://localhost")
    sent = client.post(
        f"/api/agents/{lead_id}/messages",
        json={"message": "no, use pnpm"},
        headers={"origin": "http://localhost"},
    )
    assert sent.status_code == 200
    run_id = sent.json()["run_id"]
    assert orch.store.meta(run_id).typed
    orch.store.replace_queued(run_id, "no, use yarn")  # by whoever may, an agent too
    assert not orch.store.meta(run_id).typed


def test_a_message_left_in_the_inbox_counts_when_a_turn_takes_it(
    orch: Orchestrator, project: str
) -> None:
    lead_id = chat(orch, project)
    left = messages.add(
        orch.store, sender_id=messages.USER, recipient_id=lead_id, body="no, use pnpm"
    )
    assert kept(orch) == []
    run = orch.store.add_run(lead_id, "go on")
    messages.mark_delivered(orch.store, [left.id], run.id)
    record_message(orch.store, run)
    orch.store.finish_run(run.id, RunStatus.DONE, result="ok")
    lifecycle.run_ended(orch.store, run.id, lead_id, no_launch)
    assert [each.words for each in kept(orch)] == ["no, use pnpm"]


def test_deleting_the_chat_or_the_project_deletes_its_corrections(
    orch: Orchestrator, project: str
) -> None:
    one, two = chat(orch, project), chat(orch, project, "two")
    turn(orch, one, "no, use pnpm")
    turn(orch, two, "no, use Inter")
    orch.store.delete_agent(one)
    assert [each.chat_id for each in kept(orch)] == [two]
    with orch.store.connection() as conn:  # one whose chat went without it
        conn.execute("UPDATE corrections SET chat_id = 'gone'")
    orch.store.delete_agent(two)
    assert len(kept(orch)) == 1
    orch.store.delete_project(project)
    assert kept(orch) == []


# -- the suggestion --------------------------------------------------------------------------


def test_the_second_matching_correction_suggests_a_memory(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    first, second = chat(orch, project), chat(orch, project, "team-logos")
    turn(orch, first, "no, use pnpm")
    turn(orch, second, "Use pnpm, not npm!")

    (card,) = cards(orch)
    assert card.agent_id == second and card.project == project
    assert card.options == ["This project", "All projects", "Don't remember"]
    assert '"no, use pnpm"' in card.question and '"Use pnpm, not npm!"' in card.question
    assert card.candidate is not None
    assert card.candidate["title"] == "Use pnpm, not npm"
    assert card.candidate["provenance"] == memory.OWNER
    assert card.candidate["source"] == "no, use pnpm\nUse pnpm, not npm!"
    assert [(e["chat_id"], e["words"]) for e in card.candidate["evidence"]] == [
        (first, "no, use pnpm"),
        (second, "Use pnpm, not npm!"),
    ]
    assert all(memory.read(scope, repo) == [] for scope in Scope)  # nothing without an OK


def test_ending_a_run_twice_suggests_once(orch: Orchestrator, project: str) -> None:
    lead_id = chat(orch, project)
    turn(orch, lead_id, "no, use pnpm")
    run_id = turn(orch, lead_id, "I said use pnpm")
    lifecycle.run_ended(orch.store, run_id, lead_id, no_launch)
    assert len(cards(orch)) == 1 and len(kept(orch)) == 2


def test_a_message_sent_again_is_not_a_second_correction(orch: Orchestrator, project: str) -> None:
    """The turn failed before the agent did anything, so the owner sent the message again."""
    lead_id = chat(orch, project)
    turn(orch, lead_id, "no, use pnpm", reply="", status=RunStatus.FAILED)
    turn(orch, lead_id, "no, use pnpm")
    assert len(kept(orch)) == 1 and cards(orch) == []


@pytest.mark.parametrize("answer", [None, "Don't remember", "This project"])
def test_a_correction_suggested_before_is_not_suggested_again(
    orch: Orchestrator, project: str, answer: str | None
) -> None:
    lead_id = chat(orch, project)
    turn(orch, lead_id, "no, use pnpm")
    turn(orch, lead_id, "I said use pnpm")
    (card,) = cards(orch)
    if answer:
        orch.answer_decision(card.id, answer)
    turn(orch, lead_id, "use pnpm please")
    assert len(cards(orch)) == 1


def test_what_memory_says_already_is_not_suggested(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    memory.write(
        Scope.PROJECT, repo, topic="tooling", title="Use pnpm, not npm", body="Always pnpm.",
        type="preference", source="x", origin="owner",
    )  # fmt: skip
    lead_id = chat(orch, project)
    turn(orch, lead_id, "no, use pnpm")
    turn(orch, lead_id, "I said use pnpm")
    assert cards(orch) == []


def test_what_an_agent_proposed_already_is_not_suggested(orch: Orchestrator, project: str) -> None:
    lead_id = chat(orch, project)
    turn(orch, lead_id, "no, use pnpm")
    fields = {
        "title": "Package manager", "body": "Install with pnpm.", "type": "preference",
        "source": "no, use pnpm", "topic": "tooling", "provenance": "agent",
    }  # fmt: skip
    orch.propose_memory(lead_id, fields)
    turn(orch, lead_id, "I said use pnpm")
    assert len(cards(orch)) == 1


# -- its scope -------------------------------------------------------------------------------


def suggested(orch: Orchestrator, project: str) -> decisions.Decision:
    lead_id = chat(orch, project)
    turn(orch, lead_id, "no, use pnpm")
    turn(orch, lead_id, "use pnpm, not npm")
    (card,) = cards(orch)
    return card


def test_this_project_saves_it_in_the_knowledge_folder(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    orch.answer_decision(suggested(orch, project).id, "This project")

    (entry,) = memory.active(Scope.LEARNED, repo)
    assert (repo / ".knowledge" / "learned" / entry.file).is_file()
    assert (entry.title, entry.body) == ("Use pnpm, not npm", "Use pnpm, not npm.")
    assert entry.source == "no, use pnpm\nuse pnpm, not npm"
    assert entry.origin == "owner, corrected 2 times"
    assert memory.read(Scope.PROJECT, repo) == [] == memory.read(Scope.USER, None)
    assert entry in memory_prompt.visible(repo, None)
    (row,) = orch.memory_list(project)
    assert (row["scope"], row["learned"]) == ("learned", True)
    assert "@../../.knowledge/learned/MEMORY.md" in (repo / memory.RULES).read_text()


def test_all_projects_saves_it_in_user_memory(orch: Orchestrator, project: str, repo: Path) -> None:
    orch.answer_decision(suggested(orch, project).id, "All projects")

    (entry,) = memory.active(Scope.USER, None)
    assert entry.title == "Use pnpm, not npm"
    assert not (repo / ".knowledge").exists()
    assert orch.memory_list(None)[0]["learned"] is True


def test_dont_remember_saves_nothing(orch: Orchestrator, project: str, repo: Path) -> None:
    orch.answer_decision(suggested(orch, project).id, "Don't remember")
    assert all(memory.read(scope, repo) == [] for scope in Scope)


# -- secrets ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        f"no, use {KEY}",
        f"no, use the staging key. {KEY}",  # beside the correction, not in it
        "no, the password is hunter2",
        "no, use token=abcdefgh12345",
        "stop using the api key: abc123",
        "no, use password hunter2 not admin",
        "no, use postgres://admin:letmein@db/app, not sqlite",
        "stop using Bearer abcDEF123 for auth",
        "no, use 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b",
    ],
)
def test_text_with_a_secret_is_never_kept_or_suggested(
    orch: Orchestrator, project: str, text: str
) -> None:
    lead_id = chat(orch, project)
    turn(orch, lead_id, text)
    turn(orch, lead_id, text)
    assert kept(orch) == [] and cards(orch) == []


def test_an_action_with_a_secret_is_left_out(orch: Orchestrator, project: str) -> None:
    lead_id = chat(orch, project)
    turn(orch, lead_id, "go on", ran="npm publish --otp password=hunter2hunter2")
    turn(orch, lead_id, "don't use npm")
    (one,) = kept(orch)
    assert one.action == ""
