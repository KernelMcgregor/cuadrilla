"""Messages between agents, waiting in the recipient's inbox for its next turn (messages.py)."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from test_store import OLD_SCHEMA, columns
from typer.testing import CliRunner

from agentd import cli, messages
from agentd.models import MESSAGE
from agentd.service import Orchestrator, OrchestratorError
from agentd.store import Store


@pytest.fixture
def store(tmp_path: Path) -> Store:
    return Store(tmp_path / "orch.db")


def post(store: Store, recipient: str = "w-2", **fields: object) -> messages.Message:
    values: dict[str, object] = {
        "sender_id": "w-1",
        "recipient_id": recipient,
        "body": "Is the API frozen?",
        "project": "p",
        "team_lead_id": "lead-1",
    }
    values.update(fields)
    return messages.add(store, **values)  # type: ignore[arg-type]


def test_add_stores_every_field(store: Store) -> None:
    message = post(
        store, body="  See the note.  ", attachment_path=".agents/notes/api.md",
        mode=messages.BLOCKING, contract=True,
    )  # fmt: skip

    assert messages.get(store, message.id) == message
    assert (message.sender_id, message.recipient_id) == ("w-1", "w-2")
    assert (message.project, message.team_lead_id) == ("p", "lead-1")
    assert message.body == "See the note."
    assert message.attachment_path == ".agents/notes/api.md"
    assert message.mode == messages.BLOCKING and message.contract is True
    assert message.created_at and message.delivered_at is None
    assert message.delivered_run_id is None and message.withdrawn_at is None
    assert post(store).mode == messages.QUEUED and post(store).contract is False
    assert message.to_dict()["contract"] is True
    assert messages.get(store, 999) is None


@pytest.mark.parametrize(
    ("fields", "error"),
    [
        ({"mode": "urgent"}, "mode must be"),
        ({"body": "   "}, "body must not be empty"),
        ({"body": None}, "body must not be empty"),
        ({"sender_id": ""}, "sender must not be empty"),
        ({"recipient_id": ""}, "recipient must not be empty"),
    ],
)
def test_add_refuses_a_bad_message(store: Store, fields: dict[str, object], error: str) -> None:
    with pytest.raises(ValueError, match=error):
        post(store, **fields)
    assert messages.team_listing(store, "lead-1") == []


def test_undelivered_lists_the_recipients_waiting_messages_oldest_first(store: Store) -> None:
    first = post(store, body="one")
    post(store, recipient="w-3", body="for someone else")
    delivered = post(store, body="read already")
    withdrawn = post(store, body="taken back")
    last = post(store, body="two")
    messages.mark_delivered(store, [delivered.id], run_id=7)
    messages.withdraw(store, withdrawn.id)

    assert messages.undelivered(store, "w-2") == [first, last]
    assert messages.undelivered(store, "nobody") == []


def test_mark_delivered_stamps_only_waiting_messages(store: Store) -> None:
    waiting, other, withdrawn = post(store), post(store), post(store)
    messages.withdraw(store, withdrawn.id)

    assert messages.mark_delivered(store, [waiting.id, withdrawn.id, 999], run_id=7) == 1
    assert messages.mark_delivered(store, [waiting.id], run_id=8) == 0  # delivered once only
    assert messages.mark_delivered(store, [], run_id=8) == 0

    delivered = messages.get(store, waiting.id)
    assert delivered is not None and delivered.delivered_run_id == 7 and delivered.delivered_at
    assert messages.get(store, withdrawn.id).delivered_at is None  # type: ignore[union-attr]
    assert messages.undelivered(store, "w-2") == [other]


def test_withdraw_only_a_waiting_message_of_its_sender(store: Store) -> None:
    message, delivered = post(store), post(store)
    messages.mark_delivered(store, [delivered.id], run_id=7)

    assert messages.withdraw(store, message.id, sender_id="w-9") is False
    assert messages.withdraw(store, message.id, sender_id="w-1") is True
    assert messages.withdraw(store, message.id) is False  # once only
    assert messages.withdraw(store, delivered.id) is False  # read already
    assert messages.withdraw(store, 999) is False
    assert messages.get(store, message.id).withdrawn_at  # type: ignore[union-attr]
    assert messages.get(store, delivered.id).withdrawn_at is None  # type: ignore[union-attr]


def test_team_listing_has_every_message_of_one_team(store: Store) -> None:
    waiting, delivered, withdrawn = post(store), post(store), post(store)
    post(store, team_lead_id="lead-2")
    messages.mark_delivered(store, [delivered.id], run_id=7)
    messages.withdraw(store, withdrawn.id)

    listed = messages.team_listing(store, "lead-1")

    assert [message.id for message in listed] == [waiting.id, delivered.id, withdrawn.id]
    assert messages.team_listing(store, "lead-3") == []


def test_withdraw_all_takes_back_the_waiting_messages_to_and_from_an_agent(store: Store) -> None:
    to_it, from_it = post(store, recipient="w-1", sender_id="w-2"), post(store)
    read, others = post(store), post(store, recipient="w-3", sender_id="w-2")
    messages.mark_delivered(store, [read.id], run_id=7)

    assert messages.withdraw_all(store, "w-1") == 2

    assert messages.get(store, to_it.id).withdrawn_at  # type: ignore[union-attr]
    assert messages.get(store, from_it.id).withdrawn_at  # type: ignore[union-attr]
    for kept in (read, others):
        assert messages.get(store, kept.id).withdrawn_at is None  # type: ignore[union-attr]
    assert messages.withdraw_all(store, "w-1") == 0  # once only


def test_delete_project_deletes_every_message_of_one_project(store: Store) -> None:
    waiting, read, withdrawn = post(store), post(store), post(store)
    messages.mark_delivered(store, [read.id], run_id=7)
    messages.withdraw(store, withdrawn.id)
    elsewhere = post(store, project="q")

    assert messages.delete_project(store, "p") == [waiting.id, read.id, withdrawn.id]

    assert messages.team_listing(store, "lead-1") == [messages.get(store, elsewhere.id)]
    assert messages.delete_project(store, "p") == []


def test_removing_an_agent_withdraws_its_waiting_messages(orch: Orchestrator, project: str) -> None:
    gone = orch.create_agent(project, name="gone", worktree=False)
    stays = orch.create_agent(project, name="stays", worktree=False)
    to_gone = orch.post_message(stays.id, gone.id, "Still there?", project=project)
    read = orch.post_message(gone.id, stays.id, "Read this", project=project)
    orch.mark_messages_delivered([read.id], run_id=3)
    taken = orch.post_message(gone.id, stays.id, "Taken", project=project)
    run = orch.store.add_run(stays.id, "work")
    assert orch.store.take_turn(run, MESSAGE) is True  # a starting turn of `stays` holds it
    from_gone = orch.post_message(gone.id, stays.id, "Over to you", project=project)
    orch.archive(gone.id)

    orch.remove(gone.id)

    assert orch.inbox(gone.id) == [] and [m.id for m in orch.inbox(stays.id)] == [taken.id]
    assert [m.id for m in messages.delivered_by(orch.store, run.id)] == [taken.id]
    assert messages.get(orch.store, to_gone.id).withdrawn_at  # type: ignore[union-attr]
    assert messages.get(orch.store, from_gone.id).withdrawn_at  # type: ignore[union-attr]
    assert messages.get(orch.store, read.id).withdrawn_at is None  # type: ignore[union-attr]


def test_removing_a_project_deletes_its_messages(orch: Orchestrator, project: str) -> None:
    lead = orch.create_agent(project, name="lead", worktree=False)
    worker = orch.create_agent(project, name="worker", worktree=False)
    sent = [
        orch.post_message(lead.id, worker.id, "Start", project=project, team_lead_id=lead.id),
        orch.post_message(worker.id, lead.id, "Done", project=project, team_lead_id=lead.id),
    ]
    elsewhere = orch.post_message("w-1", "w-2", "Not this one", project="other")
    for agent in (lead, worker):
        orch.archive(agent.id)

    result = orch.remove_project(project, [lead.id, worker.id])

    assert result["messages"] == [message.id for message in sent]
    assert all(messages.get(orch.store, message.id) is None for message in sent)
    assert messages.get(orch.store, elsewhere.id) == elsewhere


def test_project_rm_names_the_deleted_messages(orch: Orchestrator, project: str) -> None:
    gone = orch.create_agent(project, name="gone", worktree=False)
    orch.post_message("w-1", gone.id, "Hello", project=project)
    orch.archive(gone.id)

    result = CliRunner().invoke(cli.app, ["project", "rm", project, "--yes"])

    assert result.exit_code == 0, result.output
    assert f"removed {project} (1 message deleted)" in result.output


def test_the_facade_reaches_the_messages(store: Store) -> None:
    orch = Orchestrator(store)
    message = orch.post_message(
        "w-1", "w-2", "Ready for review", project="p", team_lead_id="lead-1", contract=True
    )

    assert orch.inbox("w-2") == [message] and orch.team_messages("lead-1") == [message]
    assert orch.withdraw_message(message.id, sender_id="w-1") is True
    second = orch.post_message("w-1", "w-2", "Again", team_lead_id="lead-1")
    assert orch.mark_messages_delivered([second.id], run_id=3) == 1
    assert orch.inbox("w-2") == []
    with pytest.raises(OrchestratorError, match="mode must be"):
        orch.post_message("w-1", "w-2", "Hi", mode="later")


def test_an_old_database_gets_the_messages_table(tmp_path: Path) -> None:
    path = tmp_path / "old.db"
    with sqlite3.connect(path) as conn:
        conn.executescript(OLD_SCHEMA)
    conn.close()

    store = Store(path)
    message = post(store)

    assert messages.undelivered(store, "w-2") == [message]
    assert columns(path, "messages") == [
        "id", "project", "team_lead_id", "sender_id", "recipient_id", "body",
        "attachment_path", "mode", "contract_flag", "created_at", "delivered_run_id",
        "delivered_at", "withdrawn_at",
    ]  # fmt: skip
    with sqlite3.connect(path) as conn:
        index = conn.execute("PRAGMA index_info(messages_inbox)").fetchall()
    conn.close()
    assert [row[2] for row in index] == ["recipient_id", "delivered_at"]
    Store(path)  # opening it again keeps the row
    assert messages.team_listing(Store(path), "lead-1") == [message]


def test_a_row_with_columns_from_a_newer_version_still_loads(store: Store) -> None:
    with store.connection() as conn:
        conn.execute("ALTER TABLE messages ADD COLUMN priority INTEGER")
    message = post(store)

    assert messages.get(store, message.id) == message
