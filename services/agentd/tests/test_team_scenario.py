"""A lead and two workers sharing its worktree, end to end on the fake Claude CLI
(fakeprovider.FakeClaude): real runners, the real `orch` MCP server, the ownership guard.
The agents act through the fake CLI's action lines (tests/fakecli: `CALL`, `EDIT`).

The scenario: worker a edits inside and outside its owned paths and asks the lead a
blocking contract question, which wakes the lead, who answers with a queued message; worker
b sends queued status updates, which start no turn; the lead's notification digests both
workers' messages. Then a's runner dies in the middle of a turn: no message is lost or
delivered twice."""

from __future__ import annotations

import json
import os
import signal
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fakeprovider import FakeClaude, claude_runs

from agentd import config, messages, notify, providers
from agentd.models import MESSAGE, NOTIFICATION, RunStatus
from agentd.service import Orchestrator

TIMEOUT = 120  # seconds for a phase: every fake turn starts Python processes

QUESTION = "Is parse() sync or async?"
ANSWER = "async: await it"
STATUS_TO_A = "status: the web view calls parse()"
STATUS_TO_LEAD = "status: the web view is done"
BEFORE_CRASH = "parse() is async now, the web view must await it"
DURING_CRASH = "the web view awaits parse() now"


def call(tool: str, **arguments: Any) -> str:
    return f"CALL {tool} {json.dumps(arguments)}"


def until(predicate: Callable[[], Any], what: str) -> Any:
    deadline = time.monotonic() + TIMEOUT
    while time.monotonic() < deadline:
        if value := predicate():
            return value
        time.sleep(0.1)
    raise AssertionError(f"timed out waiting for {what}")


@pytest.fixture
def claude(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """FakeClaude as `claude`, here and in runners; notifications start at once."""
    monkeypatch.setenv(
        "ORCH_PROVIDERS", "fake=fakeprovider:FakeProvider,claude=fakeprovider:FakeClaude"
    )
    monkeypatch.setitem(providers.PROVIDERS, "claude", FakeClaude())
    monkeypatch.setenv(notify.SETTLE_ENV, "0")
    return project


def kinds(orch: Orchestrator, agent_id: str) -> list[str]:
    meta = orch.store.meta_of(agent_id)
    return [meta[run.id].kind for run in orch.store.runs_of(agent_id)]


def prompts(orch: Orchestrator, *agent_ids: str) -> dict[int, list[str]]:
    """What the fake CLI was given, by run (a run whose CLI never started has none)."""
    return {
        run.id: [seen["prompt"] for seen in claude_runs(config.run_dir(run.id))]
        for agent_id in agent_ids
        for run in orch.store.runs_of(agent_id)
    }


def handed(prompt: str, message: messages.Message) -> bool:
    """Whether the prompt carries the message ahead of it (messages.with_messages)."""
    head = f"[from {message.sender_id}]: {message.body.splitlines()[0]}"
    return any(part.startswith(head) for part in prompt.split("\n\n"))


def all_messages(orch: Orchestrator) -> list[messages.Message]:
    with orch.store.connection() as conn:
        rows = conn.execute("SELECT * FROM messages ORDER BY id").fetchall()
    return [messages.Message.from_row(row) for row in rows]


def test_a_three_agent_team_on_the_bus(
    orch: Orchestrator, claude: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = orch.create_agent(claude, name="lead", role="lead", provider="claude", worktree=False)
    a, b = (
        orch.create_agent(
            claude,
            name=name,
            provider="claude",
            parent_id=lead.id,
            share_with=lead.id,
            owned_paths=[owned],
        ).id
        for name, owned in (("a", "src/api/"), ("b", "src/web/"))
    )
    root = Path(lead.cwd)
    task_a = "\n".join(
        [
            "EDIT src/web/view.ts",  # b's: refused
            "EDIT src/api/parse.py",
            # The lead acts on what it reads: the second line of the question is its answer.
            call(
                "post_message",
                to=lead.id,
                body=f"{QUESTION}\n{call('post_message', to=a, body=ANSWER)}",
                blocking=True,
                contract=True,
            ),
        ]
    )
    task_b = "\n".join(
        [
            "EDIT src/web/app.ts",
            call("post_message", to=a, body=STATUS_TO_A),
            call("post_message", to=lead.id, body=STATUS_TO_LEAD),
        ]
    )

    # The lead's dispatch of both tasks, started together: a worker that finished before
    # the other had work would be reported on its own.
    queued: list = []
    launch = Orchestrator._launch
    monkeypatch.setattr(Orchestrator, "_launch", lambda self, run: queued.append(run))
    tasks = {
        worker: orch.send(worker, task, sender=lead.id, notify="all")
        for worker, task in ((a, task_a), (b, task_b))
    }
    monkeypatch.setattr(Orchestrator, "_launch", launch)
    for run in queued:
        orch._launch(run)

    assert orch.wait_idle([lead.id], TIMEOUT), "the team did not settle in time"

    # -- ownership: each worker edits only its own paths in the shared worktree --------------
    done_a = orch.store.get_run(tasks[a].id)
    assert done_a.status is RunStatus.DONE, done_a.error
    assert "EDIT src/web/view.ts -> refused: Refused (file ownership)" in done_a.result
    assert "EDIT src/api/parse.py -> edited" in done_a.result
    assert not (root / "src/web/view.ts").exists()
    assert (root / "src/api/parse.py").exists() and (root / "src/web/app.ts").exists()

    # -- the blocking question woke the lead; the queued messages started no turn ------------
    question = next(m for m in all_messages(orch) if m.body.startswith(QUESTION))
    assert question.mode == messages.BLOCKING and question.contract
    assert question.recipient_id == lead.id
    wake = orch.store.get_run(question.delivered_run_id)
    assert wake.agent_id == lead.id and orch.store.meta(wake.id).sender == a
    assert wake.status is RunStatus.DONE, wake.error
    assert kinds(orch, lead.id) == [MESSAGE, NOTIFICATION]
    assert len(orch.store.runs_of(a)) == len(orch.store.runs_of(b)) == 1

    # -- the lead's notification digests the workers' messages -------------------------------
    (note,) = [run for run in orch.store.runs_of(lead.id) if run.id != wake.id]
    data = json.loads(note.prompt[len(notify.HEADER) :])
    digests = {agent["id"]: agent["messages"] for agent in data["agents"]}
    assert digests == {
        a: {"sent": 1, "received": 2, "blocking": 1, "contract_ids": [question.id]},
        b: {"sent": 2, "received": 0, "blocking": 0},
    }
    log = Path(data["messages_log"]).read_text(encoding="utf-8")
    for body in (QUESTION, ANSWER, STATUS_TO_A, STATUS_TO_LEAD):
        assert body in log

    # -- a crash in the middle of a turn -------------------------------------------------------
    crashed = orch.send(
        a, f"{call('post_message', to=b, body=BEFORE_CRASH)}\nSLEEP 600", sender=lead.id
    )
    until(lambda: any(m.body == BEFORE_CRASH for m in all_messages(orch)), "a's message to b")
    orch.post_to_team(b, a, DURING_CRASH)  # a is busy: it waits for a's next turn
    os.killpg(orch.store.get_run(crashed.id).pid, signal.SIGKILL)  # the runner and its CLI

    assert orch.wait_idle([lead.id], TIMEOUT), "the team did not settle after the crash"
    assert orch.store.get_run(crashed.id).error == "runner process died"
    again = {worker: orch.send(worker, "carry on") for worker in (a, b)}
    assert orch.wait_idle([lead.id], TIMEOUT), "the team did not settle after the restart"

    sent = all_messages(orch)
    by_body = {m.body.splitlines()[0]: m for m in sent}
    by_run = prompts(orch, lead.id, a, b)
    (after_a,) = by_run[again[a].id]
    assert handed(after_a, by_body[DURING_CRASH])
    assert ANSWER not in after_a and STATUS_TO_A not in after_a  # had by the crashed turn
    (after_b,) = by_run[again[b].id]
    assert handed(after_b, by_body[BEFORE_CRASH])

    # -- no message lost or doubled: each reached exactly one CLI, its delivering turn's ------
    assert by_body.keys() == {
        QUESTION,
        ANSWER,
        STATUS_TO_A,
        STATUS_TO_LEAD,
        BEFORE_CRASH,
        DURING_CRASH,
    }
    for message in sent:
        carried = [run_id for run_id, seen in by_run.items() for p in seen if handed(p, message)]
        assert message.delivered_at is not None, message
        assert carried == [message.delivered_run_id], message
        delivered = orch.store.get_run(message.delivered_run_id)
        assert delivered.agent_id == message.recipient_id
