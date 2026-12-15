"""The messaging tools every agent gets (post_message, read_inbox, list_team): who may
message whom (core/access.py), the limits on a message (core/bus.py), and that an agent
that is not a lead sees these tools only."""

from __future__ import annotations

import subprocess
from collections.abc import Callable
from dataclasses import dataclass

import pytest

from agentd import mcp_server, messages
from agentd.models import RunStatus
from agentd.service import ORCHESTRATOR_ID, Orchestrator, OrchestratorError


@dataclass
class Teams:
    lead: str  # the project lead
    a: str  # its workers
    b: str
    sub: str  # a lead under the lead, a sibling of a and b
    grandchild: str  # a worker of sub
    other_lead: str  # a second team in the project
    other_worker: str
    foreign_lead: str  # a team in another project
    foreign_worker: str


def agent(orch: Orchestrator, project: str, name: str, role: str, parent: str | None) -> str:
    return orch.create_agent(project, name=name, role=role, worktree=False, parent_id=parent).id


@pytest.fixture
def teams(orch: Orchestrator, project: str, tmp_path, repo) -> Teams:
    other = tmp_path / "other"
    other.mkdir()
    subprocess.run(["git", "clone", "-q", str(repo), str(other / "repo")], check=True)
    elsewhere = orch.add_project(str(other / "repo"), "elsewhere", "fake").name
    lead = agent(orch, project, "lead", "lead", None)
    sub = agent(orch, project, "sub", "lead", lead)
    other_lead = agent(orch, project, "other", "lead", None)
    foreign_lead = agent(orch, elsewhere, "flead", "lead", None)
    return Teams(
        lead=lead,
        a=agent(orch, project, "a", "worker", lead),
        b=agent(orch, project, "b", "worker", lead),
        sub=sub,
        grandchild=agent(orch, project, "g", "worker", sub),
        other_lead=other_lead,
        other_worker=agent(orch, project, "x", "worker", other_lead),
        foreign_lead=foreign_lead,
        foreign_worker=agent(orch, elsewhere, "y", "worker", foreign_lead),
    )


@pytest.fixture(autouse=True)
def no_runners(monkeypatch: pytest.MonkeyPatch) -> None:
    """A blocking message queues a turn (test_message_delivery.py); none starts here."""
    monkeypatch.setattr(Orchestrator, "_launch", lambda self, run: None)


@pytest.fixture
def as_agent(monkeypatch: pytest.MonkeyPatch) -> Callable[[str | None], None]:
    def act(agent_id: str | None) -> None:
        if agent_id:
            monkeypatch.setenv("ORCH_AGENT_ID", agent_id)
        else:
            monkeypatch.delenv("ORCH_AGENT_ID", raising=False)

    return act


# -- scope ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("sender", "recipient"),
    [
        ("a", "b"),  # a sibling
        ("a", "lead"),  # its parent
        ("a", "sub"),  # a sibling that is a lead
        ("grandchild", "sub"),  # its parent, a lead under a lead
        ("lead", "a"),  # a lead: its children
        ("lead", "grandchild"),  # and every descendant
        ("sub", "grandchild"),
        ("sub", "lead"),  # a lead under a lead: its parent and siblings as well
        ("sub", "a"),
    ],
)
def test_a_message_within_the_team_is_sent(
    orch: Orchestrator, teams: Teams, as_agent, sender: str, recipient: str
) -> None:
    as_agent(getattr(teams, sender))
    reply = mcp_server.post_message(getattr(teams, recipient), "Is the API frozen?")

    message = messages.get(orch.store, reply["id"])
    assert message is not None
    assert (message.sender_id, message.recipient_id) == (
        getattr(teams, sender),
        getattr(teams, recipient),
    )
    assert message.project == "demo" and message.mode == messages.QUEUED


@pytest.mark.parametrize(
    ("sender", "recipient"),
    [
        ("a", "a"),  # itself
        ("a", "grandchild"),  # a sibling's child
        ("a", "other_worker"),  # another team
        ("a", "other_lead"),
        ("a", "foreign_worker"),  # another project
        ("grandchild", "lead"),  # its grandparent: only its parent and siblings
        ("lead", "foreign_lead"),
        ("grandchild", "a"),  # its parent's siblings
        ("lead", "other_worker"),  # a lead: not another lead's agents
        ("lead", "other_lead"),
        ("lead", "foreign_worker"),
        ("foreign_lead", "lead"),  # a lead without a parent has no siblings
    ],
)
def test_a_message_outside_the_team_is_refused(
    orch: Orchestrator, teams: Teams, as_agent, sender: str, recipient: str
) -> None:
    as_agent(getattr(teams, sender))
    with pytest.raises(OrchestratorError, match="not on your team|yourself"):
        mcp_server.post_message(getattr(teams, recipient), "hello")
    assert messages.undelivered(orch.store, getattr(teams, recipient)) == []


def test_an_unknown_recipient_is_refused(teams: Teams, as_agent) -> None:
    as_agent(teams.a)
    with pytest.raises(OrchestratorError, match="unknown agent"):
        mcp_server.post_message("nobody-1234", "hello")


def test_the_session_without_an_agent_id_posts_and_reads_nothing(teams: Teams, as_agent) -> None:
    as_agent(None)
    with pytest.raises(OrchestratorError, match="only agents"):
        mcp_server.post_message(teams.a, "hello")
    with pytest.raises(OrchestratorError, match="only agents"):
        mcp_server.read_inbox()


def test_a_message_names_the_senders_team_lead(orch: Orchestrator, teams: Teams, as_agent) -> None:
    as_agent(teams.a)
    from_worker = mcp_server.post_message(teams.b, "hi")["id"]
    as_agent(teams.grandchild)
    from_grandchild = mcp_server.post_message(teams.sub, "hi")["id"]
    as_agent(teams.lead)
    from_lead = mcp_server.post_message(teams.a, "hi")["id"]

    leads = [
        messages.get(orch.store, i).team_lead_id for i in (from_worker, from_grandchild, from_lead)
    ]  # type: ignore[union-attr]
    assert leads == [teams.lead, teams.sub, teams.lead]


def test_list_team_lists_whom_the_caller_may_message(teams: Teams, as_agent) -> None:
    def ids() -> set[str]:
        return {member["id"] for member in mcp_server.list_team()["team"]}

    as_agent(teams.a)
    assert ids() == {teams.lead, teams.b, teams.sub}
    as_agent(teams.lead)
    assert ids() == {teams.a, teams.b, teams.sub, teams.grandchild}
    as_agent(teams.grandchild)
    assert ids() == {teams.sub}
    as_agent(teams.a)
    member = next(m for m in mcp_server.list_team()["team"] if m["id"] == teams.lead)
    assert member == {"id": teams.lead, "role": "lead", "status": "new", "parent_id": None}


# -- limits --------------------------------------------------------------------------


def test_a_body_of_2000_characters_is_sent_and_a_longer_one_refused(
    orch: Orchestrator, teams: Teams, as_agent
) -> None:
    as_agent(teams.a)
    assert mcp_server.post_message(teams.b, "x" * messages.MAX_BODY)["id"]
    with pytest.raises(OrchestratorError, match=r"2000 characters.*\.agents/notes/"):
        mcp_server.post_message(teams.b, "x" * (messages.MAX_BODY + 1))
    assert len(messages.undelivered(orch.store, teams.b)) == 1


def test_an_attachment_and_a_contract_are_kept(orch: Orchestrator, teams: Teams, as_agent) -> None:
    as_agent(teams.a)
    reply = mcp_server.post_message(
        teams.b, "The API, as agreed", attachment=".agents/notes/api.md", contract=True
    )
    message = messages.get(orch.store, reply["id"])
    assert message is not None
    assert message.attachment_path == ".agents/notes/api.md" and message.contract is True


def test_a_worker_has_five_blocking_messages_then_is_told_to_ask_its_lead(
    orch: Orchestrator, teams: Teams, as_agent
) -> None:
    as_agent(teams.a)
    for _ in range(messages.BLOCKING_BUDGET):
        mcp_server.post_message(teams.b, "blocked on you", blocking=True)
    mcp_server.post_message(teams.b, "queued ones do not count")
    with pytest.raises(OrchestratorError, match="ask your lead"):
        mcp_server.post_message(teams.b, "one more", blocking=True)

    sent = messages.undelivered(orch.store, teams.b)
    assert [m.mode for m in sent].count(messages.BLOCKING) == messages.BLOCKING_BUDGET
    as_agent(teams.b)  # the budget is the sender's own
    assert mcp_server.post_message(teams.a, "mine", blocking=True)["id"]


def test_a_withdrawn_blocking_message_gives_its_place_back(
    orch: Orchestrator, teams: Teams, as_agent
) -> None:
    as_agent(teams.a)
    ids = [
        mcp_server.post_message(teams.b, "blocked", blocking=True)["id"]
        for _ in range(messages.BLOCKING_BUDGET)
    ]
    assert orch.withdraw_message(ids[0], teams.a)
    assert mcp_server.post_message(teams.b, "again", blocking=True)["id"]


def test_a_lead_has_no_blocking_budget(teams: Teams, as_agent) -> None:
    as_agent(teams.lead)
    for _ in range(messages.BLOCKING_BUDGET + 2):
        mcp_server.post_message(teams.a, "do this first", blocking=True)


# -- the inbox -----------------------------------------------------------------------


def test_read_inbox_returns_the_waiting_messages_once(
    orch: Orchestrator, teams: Teams, as_agent
) -> None:
    as_agent(teams.a)
    first = mcp_server.post_message(teams.b, "first")["id"]
    as_agent(teams.lead)
    second = mcp_server.post_message(
        teams.b, "second", blocking=True, attachment=".agents/notes/x.md"
    )["id"]
    run = orch.store.add_run(teams.b, "work")
    orch.store.update_run(run.id, status=RunStatus.RUNNING)

    as_agent(teams.b)
    inbox = mcp_server.read_inbox()["messages"]
    assert [m["id"] for m in inbox] == [first, second]
    assert inbox[0] == {
        "id": first,
        "from": teams.a,
        "body": "first",
        "blocking": False,
        "at": inbox[0]["at"],
    }
    assert inbox[1]["blocking"] is True and inbox[1]["attachment"] == ".agents/notes/x.md"
    assert mcp_server.read_inbox()["messages"] == []
    assert messages.get(orch.store, first).delivered_run_id == run.id  # type: ignore[union-attr]


def test_read_inbox_outside_a_turn_leaves_the_messages_waiting(
    orch: Orchestrator, teams: Teams, as_agent
) -> None:
    as_agent(teams.a)
    mcp_server.post_message(teams.b, "first")
    as_agent(teams.b)
    assert len(mcp_server.read_inbox()["messages"]) == 1
    assert len(mcp_server.read_inbox()["messages"]) == 1


# -- the tools an agent sees ---------------------------------------------------------


def kept_for(agent_id: str | None, monkeypatch: pytest.MonkeyPatch) -> set[str]:
    """The tools `main` leaves for a caller (the server is not run)."""
    removed: list[str] = []
    monkeypatch.setattr(mcp_server.server, "run", lambda *args, **kwargs: None)
    monkeypatch.setattr(mcp_server.server, "remove_tool", removed.append)
    lowlevel = mcp_server.server._lowlevel_server
    monkeypatch.setattr(lowlevel, "instructions", DEFAULT_INSTRUCTIONS)  # main may set them
    if agent_id:
        monkeypatch.setenv("ORCH_AGENT_ID", agent_id)
    else:
        monkeypatch.delenv("ORCH_AGENT_ID", raising=False)
    mcp_server.main()
    every = {tool.name for tool in mcp_server.server._tool_manager.list_tools()}
    return every - set(removed)


DEFAULT_INSTRUCTIONS = mcp_server.server.instructions


def test_a_worker_sees_only_the_messaging_tools(
    teams: Teams, monkeypatch: pytest.MonkeyPatch
) -> None:
    kept = kept_for(teams.a, monkeypatch)
    assert kept == set(mcp_server.MESSAGING_TOOLS)
    assert not kept & {"spawn_agent", "stop_agent", "send_message", "add_board_item"}
    assert mcp_server.server.instructions == mcp_server.TEAM_INSTRUCTIONS


def test_an_unknown_caller_sees_only_the_messaging_tools(
    orch: Orchestrator, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert kept_for("ghost-1234", monkeypatch) == set(mcp_server.MESSAGING_TOOLS)


def test_a_lead_keeps_its_tools_and_gets_the_messaging_tools(
    teams: Teams, monkeypatch: pytest.MonkeyPatch
) -> None:
    kept = kept_for(teams.lead, monkeypatch)
    assert mcp_server.server.instructions == DEFAULT_INSTRUCTIONS
    assert {"spawn_agent", "stop_agent", "list_board", *mcp_server.MESSAGING_TOOLS} <= kept
    assert not kept & set(mcp_server.ORCHESTRATOR_TOOLS)
    assert kept_for(ORCHESTRATOR_ID, monkeypatch) >= set(mcp_server.ORCHESTRATOR_TOOLS)
