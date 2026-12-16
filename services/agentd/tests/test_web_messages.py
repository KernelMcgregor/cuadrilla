"""The message bus in the dashboard: an agent's waiting inbox, a team's whole thread, and
the team lead the agent's view names (web/app.py)."""

from __future__ import annotations

import json
import shutil
import subprocess

import pytest
from starlette.testclient import TestClient
from test_dashboard_providers import HARNESS, page_functions

from agentd.service import Orchestrator
from agentd.web.app import app


@pytest.fixture
def client(orch: Orchestrator) -> TestClient:
    return TestClient(app, base_url="http://localhost")


@pytest.fixture(autouse=True)
def no_runners(monkeypatch: pytest.MonkeyPatch) -> None:
    """A blocking message queues a turn; none starts here."""
    monkeypatch.setattr(Orchestrator, "_launch", lambda self, run: None)


def agent(orch: Orchestrator, project: str, name: str, role: str, parent: str | None) -> str:
    return orch.create_agent(project, name=name, role=role, worktree=False, parent_id=parent).id


def test_the_inbox_lists_the_agents_waiting_messages_only(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    lead = agent(orch, project, "lead", "lead", None)
    worker = agent(orch, project, "a", "worker", lead)
    first = orch.post_to_team(lead, worker, "Start with the schema.")
    delivered = orch.post_to_team(lead, worker, "Already read.")
    withdrawn = orch.post_to_team(lead, worker, "Never mind.")
    orch.mark_messages_delivered([delivered.id], run_id=1)
    orch.withdraw_message(withdrawn.id)

    reply = client.get(f"/api/agents/{worker}/inbox")

    assert reply.status_code == 200
    data = reply.json()
    assert data["agent_id"] == worker
    assert [m["id"] for m in data["messages"]] == [first.id]
    assert data["messages"][0] == first.to_dict()
    assert (first.sender_id, first.recipient_id) == (lead, worker)


def test_the_team_thread_has_every_message_of_the_team_oldest_first(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    lead = agent(orch, project, "lead", "lead", None)
    a = agent(orch, project, "a", "worker", lead)
    b = agent(orch, project, "b", "worker", lead)
    other = agent(orch, project, "other", "lead", None)
    other_worker = agent(orch, project, "x", "worker", other)
    ask = orch.post_to_team(a, b, "Is the API frozen?", contract=True)
    answer = orch.post_to_team(b, a, "Yes.")
    withdrawn = orch.post_to_team(lead, a, "Wait for b.", blocking=True)
    orch.mark_messages_delivered([ask.id], run_id=1)
    orch.withdraw_message(withdrawn.id)
    orch.post_to_team(other_worker, other, "another team")

    reply = client.get(f"/api/teams/{lead}/messages")

    assert reply.status_code == 200
    data = reply.json()
    assert data["lead_id"] == lead
    assert [m["id"] for m in data["messages"]] == [ask.id, answer.id, withdrawn.id]
    first, second, third = data["messages"]
    assert first["contract"] is True and first["delivered_at"]
    assert second["delivered_at"] is None and second["withdrawn_at"] is None
    assert third["mode"] == "blocking" and third["withdrawn_at"]


def test_an_unknown_agent_or_lead_is_a_400(client: TestClient, orch: Orchestrator) -> None:
    for path in ("/api/agents/nobody-1234/inbox", "/api/teams/nobody-1234/messages"):
        reply = client.get(path)
        assert reply.status_code == 400
        assert "error" in reply.json()


def test_the_agents_view_names_its_team_lead(
    orch: Orchestrator, project: str, client: TestClient
) -> None:
    lead = agent(orch, project, "lead", "lead", None)
    worker = agent(orch, project, "a", "worker", lead)
    sub = agent(orch, project, "sub", "lead", lead)
    grandchild = agent(orch, project, "g", "worker", sub)
    alone = agent(orch, project, "alone", "worker", None)

    def team_lead(agent_id: str) -> str | None:
        return client.get(f"/api/agents/{agent_id}/events").json()["agent"]["team_lead"]

    assert team_lead(lead) == lead
    assert team_lead(worker) == lead
    assert team_lead(sub) == sub  # a lead under a lead has a team of its own
    assert team_lead(grandchild) == sub
    assert team_lead(alone) is None


# -- the page's part (app.js), under node with the fake DOM of the provider tests ---------

PAGE = (
    "el", "button", "plural", "clock", "codeMessage", "busName", "busState",
    "toggleBus", "loadBus", "renderBus",
)  # fmt: skip

PRELUDE = r"""
function icon() { return new Node('svg'); }
let codeShown = null, busShown = null, busTicket = 0, shownAgent = null;
function toggleCode() {}
node('div', { id: 'view' }, node('div', { id: 'bus', hidden: true }), node('div', { id: 'log' }),
  node('button', { id: 'busButton' }));
const message = (fields = {}) => ({ id: 1, sender_id: 'a-1', recipient_id: 'b-2', body: 'Is the API frozen?',
  project: 'my-app', team_lead_id: 'lead-0', attachment_path: null, mode: 'queued', contract: false,
  created_at: '2026-11-19T08:41:00+00:00', delivered_run_id: null, delivered_at: null, withdrawn_at: null, ...fields });
const shownText = n => (n.hidden ? '' : n.text + n.children.map(shownText).join(''));
const items = () => $('bus').querySelectorAll('.bus-msg').map(n => ({ cls: n.className, text: shownText(n) }));
"""


def run_bus(code: str) -> object:
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed")
    script = (
        f"{HARNESS}\n{PRELUDE}\n{page_functions(*PAGE)}\n"
        f"(async () => {{\n{code}\n}})().catch(e => {{ console.error(e); process.exit(1); }});"
    )
    done = subprocess.run([node, "-e", script], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


def test_the_messages_view_shows_the_teams_thread_in_place_of_the_log() -> None:
    result = run_bus(
        r"""
        selected = 'b-2'; shownAgent = { id: 'b-2', team_lead: 'lead-0' };
        const thread = [
          message({ id: 1, contract: true, delivered_at: '2026-11-19T08:42:00+00:00' }),
          message({ id: 2, sender_id: 'lead-0', recipient_id: 'b-2', mode: 'blocking', body: 'Wait.',
            attachment_path: '.agents/notes/plan.md' }),
          message({ id: 3, sender_id: 'b-2', recipient_id: 'a-1', body: 'Never mind', withdrawn_at: '2026-11-19T08:43:00+00:00' }),
        ];
        replies.push({ lead_id: 'lead-0', messages: thread }, { agent_id: 'b-2', messages: [thread[1]] });
        toggleBus(true);
        await new Promise(r => setTimeout(r));
        const opened = { paths: posted.map(p => p.path), log: $('log').hidden, bus: $('bus').hidden,
          active: $('busButton').className, head: shownText($('bus').querySelector('.bus-head')), items: items() };
        const body = $('bus').querySelector('.code-body');
        replies.push({ messages: thread }, { messages: [thread[1]] });
        await loadBus();
        const same = $('bus').querySelector('.code-body') === body;  // unchanged: not drawn again
        toggleBus(false);
        console.log(JSON.stringify({ opened, same, closed: { log: $('log').hidden, bus: $('bus').hidden,
          shown: busShown, active: $('busButton').className } }));
        """
    )

    opened = result["opened"]
    assert opened["paths"] == ["/api/teams/lead-0/messages", "/api/agents/b-2/inbox"]
    assert (opened["log"], opened["bus"], opened["active"]) == (True, False, "active")
    assert opened["head"] == "3 messages in the team of lead-0 · 1 waiting for b-2"
    first, second, third = opened["items"]
    assert first["cls"] == "bus-msg s-delivered"
    assert "a-1→b-2" in first["text"] and "contract" in first["text"]
    assert first["text"].endswith("deliveredIs the API frozen?")
    assert second["cls"] == "bus-msg s-waiting mine"  # in the shown agent's inbox
    assert "blocking" in second["text"] and "attachment: .agents/notes/plan.md" in second["text"]
    assert third["cls"] == "bus-msg s-withdrawn" and "withdrawn" in third["text"]
    assert result["same"] is True
    assert result["closed"] == {"log": False, "bus": True, "shown": None, "active": ""}


def test_a_lead_sees_its_own_team_and_an_empty_one_says_so() -> None:
    result = run_bus(
        r"""
        selected = 'lead-0'; shownAgent = { id: 'lead-0', team_lead: 'lead-0' };
        replies.push({ messages: [] }, { messages: [] });
        toggleBus(true);
        await new Promise(r => setTimeout(r));
        console.log(JSON.stringify(shownText($('bus'))));
        """
    )

    assert result.startswith("0 messages in its own team · 0 waiting for lead-0")
    assert "No messages in this team yet." in result


def test_a_failed_load_is_shown_in_the_view() -> None:
    result = run_bus(
        r"""
        selected = 'b-2'; shownAgent = { id: 'b-2', team_lead: 'lead-0' };
        replies.push(new Error('no agent lead-0'), {});
        toggleBus(true);
        await new Promise(r => setTimeout(r));
        console.log(JSON.stringify($('bus').querySelector('.code-note.error').textContent));
        """
    )

    assert result == "no agent lead-0"
