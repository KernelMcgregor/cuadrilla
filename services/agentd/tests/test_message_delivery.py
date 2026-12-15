"""Delivery of team messages: queued messages reach the recipient once, at the start of its
next turn (claimed in the transaction that takes the turn); a blocking message starts a
turn; a blocking message to a finished worker goes to its lead."""

from __future__ import annotations

import pytest

from agentd import mcp_server, messages, notify, runner
from agentd.models import COMPACT, MESSAGE, RunStatus
from agentd.service import Orchestrator, OrchestratorError


@pytest.fixture
def team(orch: Orchestrator, project: str) -> tuple[str, str, str]:
    """A lead and two workers below it."""
    lead = orch.create_agent(project, name="lead", role="lead", worktree=False).id
    a = orch.create_agent(project, name="a", role="worker", worktree=False, parent_id=lead).id
    b = orch.create_agent(project, name="b", role="worker", worktree=False, parent_id=lead).id
    return lead, a, b


@pytest.fixture
def launched(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """The runs the facade launches; none starts a runner."""
    started: list[int] = []
    monkeypatch.setattr(Orchestrator, "_launch", lambda self, run: started.append(run.id))
    return started


def post(monkeypatch: pytest.MonkeyPatch, sender: str, to: str, body: str, **kw) -> dict:
    monkeypatch.setenv("ORCH_AGENT_ID", sender)
    return mcp_server.post_message(to, body, **kw)


# -- queued messages: once, at the next turn -------------------------------------------


def test_queued_messages_are_prepended_to_the_next_turn_once(
    orch: Orchestrator, team, launched, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, a, b = team
    first = post(monkeypatch, a, b, "the API is frozen")["id"]
    second = post(monkeypatch, lead, b, "use v2", attachment=".agents/notes/v2.md")["id"]
    assert launched == []  # queued: no turn of its own

    run = orch.store.add_run(b, "carry on")
    runner.main(run.id)

    done = orch.store.get_run(run.id)
    assert done.status is RunStatus.DONE
    assert done.result == (
        f"echo[new]: [from {a}]: the API is frozen\n\n"
        f"[from {lead}]: use v2 (attachment: .agents/notes/v2.md)\n\ncarry on"
    )
    assert {messages.get(orch.store, i).delivered_run_id for i in (first, second)} == {run.id}

    later = orch.store.add_run(b, "next")
    runner.main(later.id)
    assert orch.store.get_run(later.id).result == "echo[resumed]: next"


def test_a_turn_without_messages_keeps_its_prompt(orch: Orchestrator, team) -> None:
    _, _, b = team
    run = orch.store.add_run(b, "hello")
    runner.main(run.id)
    assert orch.store.get_run(run.id).result == "echo[new]: hello"


def test_a_message_body_is_data_not_a_result_reference(
    orch: Orchestrator, team, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, a, b = team
    done = orch.store.add_run(a, "x")
    orch.store.finish_run(done.id, RunStatus.DONE, result="SECRET")
    post(monkeypatch, lead, b, "see {{result:" + a + "}}")

    run = orch.store.add_run(b, "go")
    runner.main(run.id)
    assert orch.store.get_run(run.id).result == (
        f"echo[new]: [from {lead}]: see {{{{result:{a}}}}}\n\ngo"
    )


def test_the_claim_is_part_of_taking_the_turn(
    orch: Orchestrator, team, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, a, b = team
    early = post(monkeypatch, a, b, "early")["id"]
    run = orch.store.add_run(b, "work")
    assert orch.store.take_turn(run, MESSAGE) is True
    late = post(monkeypatch, a, b, "late")["id"]

    assert messages.get(orch.store, early).delivered_run_id == run.id
    assert messages.get(orch.store, late).delivered_at is None
    assert [m.id for m in messages.delivered_by(orch.store, run.id)] == [early]


def test_a_crash_after_claiming_neither_delivers_twice_nor_loses_one(
    orch: Orchestrator, team, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, a, b = team
    claimed = post(monkeypatch, a, b, "claimed")["id"]
    crashed = orch.store.add_run(b, "work")
    assert orch.store.take_turn(crashed, MESSAGE) is True
    # While the turn holds it, no one else takes it: not its sender, not another turn.
    assert not orch.withdraw_message(claimed, a)
    # The runner dies before the CLI starts; a message arrives meanwhile.
    later = post(monkeypatch, lead, b, "after the claim")["id"]
    orch.store.finish_run(crashed.id, RunStatus.FAILED, error="runner process died")

    run = orch.store.add_run(b, "again")
    runner.main(run.id)

    assert orch.store.get_run(run.id).result == (
        f"echo[new]: [from {a}]: claimed\n\n[from {lead}]: after the claim\n\nagain"
    )
    assert {messages.get(orch.store, i).delivered_run_id for i in (claimed, later)} == {run.id}


def test_a_crash_after_the_cli_had_the_prompt_does_not_deliver_again(
    orch: Orchestrator, team, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, a, b = team
    seen = post(monkeypatch, a, b, "seen")["id"]
    first = orch.store.add_run(b, "work")
    assert orch.store.take_turn(first, MESSAGE) is True
    messages.mark_handed(orch.store, first.id)  # as execute does right before the CLI
    orch.store.finish_run(first.id, RunStatus.FAILED, error="runner process died")

    run = orch.store.add_run(b, "again")
    runner.main(run.id)

    assert orch.store.get_run(run.id).result == "echo[new]: again"
    assert messages.get(orch.store, seen).delivered_run_id == first.id


def test_a_turn_refused_by_the_budget_gives_its_messages_back(
    orch: Orchestrator, team, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, a, b = team
    waiting = post(monkeypatch, a, b, "read me")["id"]
    refused = orch.store.add_run(b, "work")
    refusal = ["over the budget"]
    monkeypatch.setattr(runner, "budget_refusal", lambda store, agent: refusal and refusal[0])
    runner.main(refused.id)
    assert orch.store.get_run(refused.id).status is RunStatus.FAILED
    assert messages.get(orch.store, waiting).delivered_at is None
    assert [m.id for m in messages.undelivered(orch.store, b)] == [waiting]

    refusal.clear()
    run = orch.store.add_run(b, "later")
    runner.main(run.id)
    assert orch.store.get_run(run.id).result == f"echo[new]: [from {a}]: read me\n\nlater"


def test_a_compaction_claims_no_messages(
    orch: Orchestrator, team, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, a, b = team
    waiting = post(monkeypatch, a, b, "hold on")["id"]
    compaction = orch.store.add_run(b, "/compact", kind=COMPACT)
    assert orch.store.take_turn(compaction, MESSAGE) is True
    assert messages.get(orch.store, waiting).delivered_run_id is None


def test_a_notification_turn_delivers_the_messages_too(
    orch: Orchestrator, project: str, team, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(notify.SETTLE_ENV, "0")
    lead, a, _ = team
    waiting = post(monkeypatch, a, lead, "done with the parser")["id"]
    child = orch.store.add_run(a, "task", sender=lead)
    orch.store.finish_run(child.id, RunStatus.DONE, result="parsed")
    orch.store.mark_checked(child.id)

    started = notify.start(orch.store, notify.queue_if_due(orch.store, lead))

    assert started is not None
    assert messages.get(orch.store, waiting).delivered_run_id == started.id


# -- blocking messages: a turn of their own -----------------------------------------------


def test_a_blocking_message_starts_a_turn_and_a_queued_one_does_not(
    orch: Orchestrator, team, launched, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, a, b = team
    post(monkeypatch, a, b, "fyi")
    assert launched == [] and orch.store.runs_of(b) == []

    sent = post(monkeypatch, a, b, "which schema?", blocking=True)

    (wake,) = orch.store.runs_of(b)
    assert launched == [wake.id]
    assert sent["id"] in {int(word) for word in wake.prompt.split() if word.isdigit()}
    assert orch.store.meta(wake.id).sender == a
    runner.main(wake.id)
    result = orch.store.get_run(wake.id).result
    assert f"[from {a}]: fyi\n\n[from {a}]: which schema?\n\n" in result


def test_a_blocking_message_to_a_busy_agent_waits_for_its_turn(
    orch: Orchestrator, team, launched, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, a, b = team
    busy = orch.store.add_run(b, "long task")
    assert orch.store.take_turn(busy, MESSAGE) is True

    post(monkeypatch, a, b, "need this", blocking=True)

    wake = orch.store.runs_of(b)[-1]
    assert wake.status is RunStatus.WAITING
    assert orch.store.take_turn(wake, MESSAGE) is False
    orch.store.finish_run(busy.id, RunStatus.DONE, result="ok")
    assert orch.store.take_turn(wake, MESSAGE) is True


def finish(orch: Orchestrator, agent_id: str, status: RunStatus = RunStatus.DONE) -> None:
    run = orch.store.add_run(agent_id, "task")
    orch.store.finish_run(run.id, status, result="ok")


def test_a_blocking_message_to_a_finished_worker_goes_to_its_lead(
    orch: Orchestrator, team, launched, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, a, b = team
    finish(orch, b)

    reply = post(monkeypatch, a, b, "why did the build break?", blocking=True)

    message = messages.get(orch.store, reply["id"])
    assert message.recipient_id == lead
    assert b in message.body and "finished" in message.body
    assert message.body.endswith("why did the build break?")
    assert reply["to"] == lead and b in reply["note"]
    assert [r.agent_id for r in orch.store.runs_of(lead)] == [lead]
    assert len(orch.store.runs_of(b)) == 1  # the finished task only: b is not woken


def test_a_queued_message_to_a_finished_worker_stays_with_it(
    orch: Orchestrator, team, launched, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, a, b = team
    finish(orch, b)
    reply = post(monkeypatch, a, b, "fyi")
    assert reply["to"] == b and "note" not in reply


@pytest.mark.parametrize("status", [RunStatus.FAILED, RunStatus.STOPPED])
def test_a_worker_whose_turn_did_not_finish_well_is_woken(
    orch: Orchestrator, team, launched, monkeypatch: pytest.MonkeyPatch, status: RunStatus
) -> None:
    _, a, b = team
    finish(orch, b, status)
    reply = post(monkeypatch, a, b, "retry?", blocking=True)
    assert reply["to"] == b and len(launched) == 1


def test_a_new_worker_is_woken(
    orch: Orchestrator, team, launched, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, a, b = team
    assert post(monkeypatch, a, b, "start with this", blocking=True)["to"] == b


def test_the_lead_wakes_its_own_finished_worker(
    orch: Orchestrator, team, launched, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, _, b = team
    finish(orch, b)
    reply = post(monkeypatch, lead, b, "one more thing", blocking=True)
    assert reply["to"] == b and "note" not in reply
    assert orch.store.runs_of(b)[-1].status is RunStatus.WAITING


def test_an_archived_worker_counts_as_finished(
    orch: Orchestrator, team, launched, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, a, b = team
    finish(orch, b)
    orch.archive(b, confirm=True)
    reply = post(monkeypatch, a, b, "still there?", blocking=True)
    assert reply["to"] == lead


def test_a_done_worker_with_a_queued_turn_is_woken_not_redirected(
    orch: Orchestrator, team, launched, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, a, b = team
    finish(orch, b)
    orch.store.add_run(b, "one more task")  # queued: b is not finished any more

    reply = post(monkeypatch, a, b, "and this", blocking=True)

    assert reply["to"] == b and "note" not in reply and len(launched) == 1


def test_a_blocking_message_whose_turn_cannot_be_queued_is_not_kept(
    orch: Orchestrator, team, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, a, b = team

    def refuse(self, *args, **kwargs):
        raise OrchestratorError("no turn")

    monkeypatch.setattr(Orchestrator, "send", refuse)
    with pytest.raises(OrchestratorError, match="no turn"):
        post(monkeypatch, a, b, "urgent", blocking=True)
    assert messages.undelivered(orch.store, b) == []
    assert messages.sent_count(orch.store, a, messages.BLOCKING) == 0
