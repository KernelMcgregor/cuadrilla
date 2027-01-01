"""A period's usage (core/usage.py), the merges it counts, and the budget routes the desktop app
uses. Every test works in conftest's temporary home, with invented data."""

from __future__ import annotations

import subprocess
from datetime import UTC, date, datetime, timedelta

import pytest
from starlette.testclient import TestClient

from agentd.core import usage
from agentd.errors import OrchestratorError
from agentd.models import Agent, Project, RunStatus, Usage
from agentd.service import Orchestrator
from agentd.web.app import app

NOW = datetime(2026, 3, 18, 12, tzinfo=UTC)
TODAY: date = NOW.astimezone().date()  # the local day, as core/usage.py counts days
ORIGIN = {"origin": "http://localhost"}


class Clock(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW.astimezone(tz)


@pytest.fixture(autouse=True)
def stopped_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every test runs at NOW, so that none depends on the hour or crosses a midnight."""
    monkeypatch.setattr(usage, "datetime", Clock)
    monkeypatch.setattr("agentd.store.now", lambda: NOW.isoformat(timespec="seconds"))


@pytest.fixture
def o() -> Orchestrator:
    orch = Orchestrator()
    orch.store.add_project(Project("my-app", "/src/my-app", "main", "claude"))
    add(orch, "fix-login-3f2a", title="Fix the login", workflow="solo")
    add(orch, "fix-tests-1a2b", parent="fix-login-3f2a", role="worker", provider="codex")
    add(orch, "add-dark-5e6f", title="Dark mode")
    return orch


def add(orch, agent_id, parent=None, role="lead", provider="claude", title=None, workflow=None):
    orch.store.add_agent(
        Agent(id=agent_id, project="my-app", name=agent_id, role=role, provider=provider,
              cwd="/w", parent_id=parent, title=title, workflow=workflow)
    )  # fmt: skip


def turn(orch, agent_id, cost, minutes=10, ago=timedelta(minutes=30), running=False) -> None:
    """A turn that began `ago` and took `minutes`, with 100 tokens."""
    begun = NOW - ago
    ended = begun + timedelta(minutes=minutes)
    run = orch.store.add_run(agent_id, "x")
    with orch.store.connection() as conn:
        conn.execute(
            "UPDATE runs SET status = ?, started_at = ?, ended_at = ? WHERE id = ?",
            ("running" if running else RunStatus.DONE.value, begun.isoformat(timespec="seconds"),
             None if running else ended.isoformat(timespec="seconds"), run.id),
        )  # fmt: skip
    if not running:
        orch.store.set_usage(run.id, agent_id, Usage(50, 20, 20, 10, cost_usd=cost, model="m"))
        with orch.store.connection() as conn:
            conn.execute(
                "UPDATE run_usage SET created_at = ? WHERE run_id = ?",
                (ended.isoformat(timespec="seconds"), run.id),
            )


def week(orch: Orchestrator) -> dict:
    return orch.usage((TODAY - timedelta(days=6)).isoformat())


def test_the_chats_their_agents_and_the_spend_of_each_program(o) -> None:
    turn(o, "fix-login-3f2a", 1.0)
    turn(o, "fix-tests-1a2b", None)
    turn(o, "add-dark-5e6f", 3.0)
    turn(o, "add-dark-5e6f", 9.0, ago=timedelta(days=20))  # before the period
    data = week(o)
    assert data["total"] == {"turns": 3, "unpriced": 1, "tokens": 300, "cost_usd": 4.0}
    assert [(c["title"], c["workflow"], c["agents"], c["cost_usd"]) for c in data["chats"]] == [
        ("Dark mode", "default", 1, 3.0),
        ("Fix the login", "solo", 2, 1.0),
    ]
    assert data["programs"] == ["claude", "codex"]
    cells = [cell for day in data["series"].values() for cell in day.items()]
    assert sum(cell["cost_usd"] or 0 for _, cell in cells) == 4.0
    assert {name: cell["cost_usd"] for name, cell in cells if name == "codex"} == {"codex": None}
    assert data["days"][-1] == TODAY.isoformat() and len(data["days"]) == 7


def test_agent_time_counts_each_agent_and_only_the_period(o) -> None:
    turn(o, "fix-login-3f2a", 1.0, minutes=10)
    turn(o, "fix-tests-1a2b", None, minutes=20)  # side by side: both count
    turn(o, "add-dark-5e6f", None, ago=timedelta(minutes=5), running=True)
    turn(o, "add-dark-5e6f", 1.0, minutes=60, ago=timedelta(days=20))
    data = week(o)
    # The turn still running counts once it has ended, as its cost does.
    assert data["agents"] == 2
    assert data["seconds"] == 30 * 60


def test_a_merged_chat_keeps_what_it_cost_when_its_workers_go(o) -> None:
    turn(o, "fix-login-3f2a", 1.0)
    turn(o, "fix-tests-1a2b", 0.5)
    turn(o, "add-dark-5e6f", 3.0)
    for lead in ("fix-login-3f2a", "add-dark-5e6f", "add-dark-5e6f"):  # twice is once
        usage.note_merged(o.store, o.agent(lead))
    o.store.delete_agent("fix-tests-1a2b")
    data = week(o)
    assert data["merged"] == 2
    assert {row["name"]: (row["merged"], row["per_merge_usd"]) for row in data["workflows"]} == {
        "default": (1, 3.0),
        "solo": (1, 1.5),
    }
    assert data["cheapest"]["name"] == "solo"


def test_a_merge_told_again_keeps_its_day_and_its_cost(o) -> None:
    turn(o, "fix-login-3f2a", 1.0)
    turn(o, "fix-tests-1a2b", 0.5)
    usage.note_merged(o.store, o.agent("fix-login-3f2a"))
    with o.store.connection() as conn:
        conn.execute("UPDATE chat_merges SET merged_at = '2020-01-01T00:00:00+00:00'")
    # A cleanup that stopped half-way is run again: one worker is gone already.
    o.store.delete_agent("fix-tests-1a2b")
    usage.note_merged(o.store, o.agent("fix-login-3f2a"))
    assert week(o)["merged"] == 0
    [merge] = o.store.merges("2019-01-01")
    assert merge["cost_usd"] == 1.5


def test_a_cost_known_later_is_kept(o) -> None:
    lead = o.agent("add-dark-5e6f")
    usage.note_merged(o.store, lead)
    turn(o, lead.id, 2.0)
    usage.note_merged(o.store, lead)
    assert [merge["cost_usd"] for merge in o.store.merges("2019-01-01")] == [2.0]


def test_a_damaged_time_leaves_its_row_out_and_shows_the_rest(o) -> None:
    turn(o, "fix-login-3f2a", 1.0, minutes=10)
    turn(o, "add-dark-5e6f", 2.0, minutes=10)
    turn(o, "add-dark-5e6f", 4.0, minutes=10)
    with o.store.connection() as conn:
        conn.execute("UPDATE run_usage SET created_at = 'zzz' WHERE run_id = 3")
        conn.execute("UPDATE runs SET started_at = 'x' WHERE id = 2")
        conn.execute("UPDATE runs SET ended_at = 'zzz' WHERE id = 3")
    data = week(o)
    assert data["total"]["cost_usd"] == 3.0
    assert data["seconds"] == 10 * 60


def test_nothing_is_cheapest_without_a_cost(o) -> None:
    turn(o, "fix-login-3f2a", None)
    usage.note_merged(o.store, o.agent("fix-login-3f2a"))
    data = week(o)
    assert (data["merged"], data["cheapest"]) == (1, None)
    assert data["total"]["cost_usd"] is None


def test_the_routes(o) -> None:
    client = TestClient(app, base_url="http://localhost")
    assert client.get(f"/api/usage?since={TODAY.isoformat()}").json()["chats"] == []
    for since in ("", "?since=soon", "?since=1900-01-01", "?since=9999-01-01"):
        assert client.get(f"/api/usage{since}").status_code == 400

    def post(path: str, **body: object):
        return client.post(path, json=body, headers=ORIGIN)

    made = post("/api/budgets", project="my-app", amount_usd=20, period="month", warn_at=70)
    assert made.json()["amount_usd"] == 20 and made.json()["warn_at"] == 70
    kept = post("/api/budgets", project="my-app", hard_stop=True).json()
    assert (kept["amount_usd"], kept["hard_stop"]) == (20, True)
    for bad in ({"amount_usd": "20"}, {"amount_usd": True}, {"warn_at": 7.5}, {"hard_stop": 1},
                {"amount_usd": -1}, {"period": "year"}):  # fmt: skip
        assert post("/api/budgets", project="my-app", **bad).status_code == 400
    assert post("/api/budgets/remove", project="my-app").json() == {"removed": True}
    assert post("/api/budgets/remove", project="my-app").status_code == 400


@pytest.mark.parametrize("repos", [(), ("api", "web")])
def test_a_folder_without_git_has_its_usage(tmp_path, repos) -> None:
    folder = tmp_path / "my-app"
    folder.mkdir()
    for name in repos:
        subprocess.run(["git", "init", "-q", str(folder / name)], check=True)
    client = TestClient(app, base_url="http://localhost")
    made = client.post("/api/projects", json={"path": str(folder)}, headers=ORIGIN)
    assert made.json()["git"] is False
    reply = client.get(f"/api/usage?since={TODAY.isoformat()}")
    assert reply.status_code == 200
    assert (reply.json()["chats"], reply.json()["total"]["turns"]) == ([], 0)


def test_a_day_out_of_reach_is_refused(o) -> None:
    with pytest.raises(OrchestratorError, match="last ten years"):
        o.usage((TODAY + timedelta(days=2)).isoformat())
