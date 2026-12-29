"""The token ledger (core/ledger.py): spend per task, agent and day, the week's spend against
the weekly limit, the flags, the global `weekly_limit_usd` setting and the IDE's routes. Every
test works in conftest's temporary home, with invented data."""

from __future__ import annotations

import os
import time
from datetime import date, datetime

import pytest
from starlette.testclient import TestClient
from typer.testing import CliRunner

from agentd import cli, config, mcp_server, settings
from agentd.core import ledger
from agentd.errors import OrchestratorError
from agentd.models import Agent, Project, RunStatus, Usage
from agentd.service import Orchestrator
from agentd.web.app import app

ZONE = "Europe/Berlin"  # UTC+1 in December: local midnight is 23:00 UTC the day before


@pytest.fixture
def zone():
    """A fixed local time zone for this process (xdist runs each worker in its own)."""
    before = os.environ.get("TZ")
    os.environ["TZ"] = ZONE
    time.tzset()
    yield
    if before is None:
        os.environ.pop("TZ", None)
    else:
        os.environ["TZ"] = before
    time.tzset()


def add(
    orch: Orchestrator,
    agent_id: str,
    project: str | None,
    parent: str | None = None,
    role: str = "worker",
) -> None:
    orch.store.add_agent(
        Agent(id=agent_id, project=project, name=agent_id, role=role, provider="claude", cwd="/w",
              parent_id=parent)
    )  # fmt: skip


@pytest.fixture
def o() -> Orchestrator:
    """The orchestrator, a lead under it with two workers (one under the other), and a second
    task in another project."""
    orch = Orchestrator()
    orch.store.add_project(Project("my-app", "/src/my-app", "main", "claude"))
    orch.store.add_project(Project("docs-site", "/src/docs-site", "main", "claude"))
    add(orch, "orchestrator", None)
    add(orch, "fix-login-3f2a", "my-app", "orchestrator", role="lead")
    add(orch, "fix-tests-1a2b", "my-app", "fix-login-3f2a")
    add(orch, "fix-css-4c5d", "my-app", "fix-tests-1a2b")
    add(orch, "write-guide-7b2e", "docs-site", "orchestrator", role="lead")
    return orch


def turn(
    orch: Orchestrator,
    agent_id: str,
    cost: float | None,
    n: int = 100,
    when: str | None = None,
    context: int | None = None,
) -> int:
    """A finished run whose usage record was written at `when` (UTC; None: now)."""
    run = orch.store.add_run(agent_id, "x")
    usage = Usage(n, n // 10, 2 * n, n // 2, cost_usd=cost, context_tokens=context,
                  context_window=1_000_000 if context else None)  # fmt: skip
    orch.store.set_usage(run.id, agent_id, usage)
    orch.store.finish_run(run.id, RunStatus.DONE, cost_usd=cost)
    if when:
        with orch.store.connection() as conn:
            conn.execute("UPDATE run_usage SET created_at = ? WHERE run_id = ?", (when, run.id))
    return run.id


def by_key(rows: list[dict]) -> dict:
    return {row["key"]: row for row in rows}


# -- per task, agent and day ------------------------------------------------------------------


def test_tasks_roll_each_agent_up_to_the_root_of_its_project(o):
    turn(o, "orchestrator", 0.5)
    turn(o, "fix-login-3f2a", 1.0)
    turn(o, "fix-tests-1a2b", 2.0)
    turn(o, "fix-css-4c5d", 4.0)
    turn(o, "write-guide-7b2e", 8.0)
    data = ledger.ledger(o)
    tasks = by_key(data["tasks"])
    assert set(tasks) == {"orchestrator", "fix-login-3f2a", "write-guide-7b2e"}
    assert tasks["fix-login-3f2a"]["cost_usd"] == pytest.approx(7.0)
    assert tasks["fix-login-3f2a"]["agents"] == 3
    assert tasks["fix-login-3f2a"]["turns"] == 3
    assert tasks["fix-login-3f2a"]["tokens"] == {
        "in": 300, "out": 30, "cache_read": 600, "cache_write": 150,
    }  # fmt: skip
    assert tasks["fix-login-3f2a"]["project"] == "my-app"
    assert tasks["orchestrator"]["cost_usd"] == pytest.approx(0.5)  # the orchestrator alone
    assert tasks["write-guide-7b2e"]["cost_usd"] == pytest.approx(8.0)
    assert set(by_key(data["agents"])) == {
        "orchestrator", "fix-login-3f2a", "fix-tests-1a2b", "fix-css-4c5d", "write-guide-7b2e",
    }  # fmt: skip
    assert data["total"]["cost_usd"] == pytest.approx(15.5)


def test_an_archived_agent_still_counts_for_its_task(o):
    turn(o, "fix-tests-1a2b", 2.0)
    o.store.archive("fix-tests-1a2b")
    assert by_key(ledger.ledger(o)["tasks"])["fix-login-3f2a"]["cost_usd"] == pytest.approx(2.0)


def test_removed_agents_have_one_task_row_per_project(o):
    turn(o, "fix-css-4c5d", 4.0)
    turn(o, "fix-login-3f2a", 1.0)
    o.store.delete_agent("fix-css-4c5d")
    tasks = ledger.ledger(o)["tasks"]
    removed = [row for row in tasks if row["removed"]]
    assert len(removed) == 1
    assert removed[0]["project"] == "my-app"
    assert removed[0]["cost_usd"] == pytest.approx(4.0)
    assert by_key(tasks)["fix-login-3f2a"]["cost_usd"] == pytest.approx(1.0)


def test_a_turn_without_a_cost_keeps_the_task_unpriced(o):
    turn(o, "fix-tests-1a2b", None)
    task = by_key(ledger.ledger(o)["tasks"])["fix-login-3f2a"]
    assert task["cost_usd"] is None
    assert task["unpriced"] == 1


def test_a_parent_cycle_does_not_hang(o):
    with o.store.connection() as conn:
        conn.execute("UPDATE agents SET parent_id = 'fix-css-4c5d' WHERE id = 'fix-login-3f2a'")
    turn(o, "fix-css-4c5d", 1.0)
    tasks = ledger.ledger(o)["tasks"]
    assert sum(row["cost_usd"] or 0 for row in tasks) == pytest.approx(1.0)


def test_days_cover_the_last_two_weeks(o, zone):
    today = date(2026, 12, 16)
    turn(o, "fix-login-3f2a", 1.0, when="2026-12-02T22:59:59+00:00")  # the 2nd, local: left out
    turn(o, "fix-login-3f2a", 2.0, when="2026-12-02T23:00:00+00:00")  # the 3rd, local
    turn(o, "fix-login-3f2a", 4.0, when="2026-12-16T08:00:00+00:00")
    days = by_key(ledger.ledger(o, today=today)["days"])
    assert set(days) == {"2026-12-03", "2026-12-16"}
    assert days["2026-12-03"]["cost_usd"] == pytest.approx(2.0)


# -- the week ---------------------------------------------------------------------------------


def test_the_week_starts_on_monday_in_local_time(zone):
    assert ledger.week_start(date(2026, 12, 16)) == date(2026, 12, 14)  # a Wednesday
    assert ledger.week_start(date(2026, 12, 14)) == date(2026, 12, 14)
    assert ledger.week_start(date(2026, 12, 20)) == date(2026, 12, 14)  # a Sunday


def test_the_week_counts_reported_cost_from_local_monday(o, zone):
    today = date(2026, 12, 16)
    turn(o, "fix-login-3f2a", 1.0, when="2026-12-13T22:59:59+00:00")  # Sunday 23:59:59 local
    turn(o, "fix-login-3f2a", 2.0, when="2026-12-13T23:00:00+00:00")  # Monday 00:00 local
    turn(o, "write-guide-7b2e", 3.0, when="2026-12-15T10:00:00+00:00")
    week = ledger.ledger(o, today=today)["week"]
    assert week["start"] == "2026-12-14"
    assert week["spent_usd"] == pytest.approx(5.0)
    assert week["limit_usd"] is None
    assert week["percent"] is None


def test_the_week_against_the_limit(o, zone):
    turn(o, "fix-login-3f2a", 30.0, when="2026-12-15T10:00:00+00:00")
    ledger.set_weekly_limit(o, 40)
    week = ledger.ledger(o, today=date(2026, 12, 16))["week"]
    assert week["limit_usd"] == 40
    assert week["percent"] == 75


def test_the_limit_is_set_cleared_and_checked(o):
    assert ledger.set_weekly_limit(o, 120.5) == 120.5
    assert o.store.get_settings(settings.GLOBAL)[settings.WEEKLY_LIMIT] == 120.5
    assert ledger.set_weekly_limit(o, None) is None
    assert settings.WEEKLY_LIMIT not in o.store.get_settings(settings.GLOBAL)
    for bad in (0, -1, float("inf"), float("nan"), "ten", True):
        with pytest.raises(OrchestratorError):
            ledger.set_weekly_limit(o, bad)


def test_setting_the_limit_keeps_the_other_settings(o):
    o.update_settings({"worker": {"claude": {"model": "sonnet"}}})
    ledger.set_weekly_limit(o, 50)
    stored = o.store.get_settings(settings.GLOBAL)
    assert stored["worker"] == {"claude": {"model": "sonnet"}}
    assert stored[settings.WEEKLY_LIMIT] == 50


def test_the_settings_dialog_keeps_the_limit(o):
    """The dashboard's settings dialog sends only its own fields: the limit stays."""
    ledger.set_weekly_limit(o, 50)
    o.update_settings({"worker": {"claude": {"model": "sonnet"}}})
    assert o.store.get_settings(settings.GLOBAL)[settings.WEEKLY_LIMIT] == 50


def test_the_limit_is_global_only(o):
    with pytest.raises(OrchestratorError, match="globally"):
        o.update_settings({settings.WEEKLY_LIMIT: 10}, "my-app")


def test_an_unreadable_stored_limit_counts_as_none(o):
    o.store.set_settings(settings.GLOBAL, {settings.WEEKLY_LIMIT: "lots"})
    assert ledger.ledger(o)["week"]["limit_usd"] is None


# -- flags ------------------------------------------------------------------------------------


def lead_flags(orch: Orchestrator) -> list[dict]:
    return [flag for flag in ledger.ledger(orch)["flags"] if flag["kind"] == "lead_context"]


def test_a_lead_whose_context_keeps_growing_is_flagged(o):
    for tokens in (100_000, 130_000, 150_000, 170_000):  # past half of the 256k compaction
        turn(o, "fix-login-3f2a", 0.1, context=tokens)
    (flag,) = lead_flags(o)
    assert flag["agent_id"] == "fix-login-3f2a"
    assert flag["project"] == "my-app"
    assert flag["context_tokens"] == 170_000
    assert "170,000" in flag["text"]


def test_the_flag_of_a_chat_names_it_by_its_title(o):
    o.store.set_title("fix-login-3f2a", "Fix the login")
    for tokens in (100_000, 130_000, 150_000, 170_000):
        turn(o, "fix-login-3f2a", 0.1, context=tokens)
    (flag,) = lead_flags(o)
    assert flag["text"].startswith("Fix the login: the lead's context grew")


@pytest.mark.parametrize(
    "contexts",
    [
        (100_000, 130_000, 150_000),  # too few turns
        (100_000, 130_000, 120_000, 170_000),  # shrank once
        (10_000, 20_000, 30_000, 40_000),  # growing, but small
    ],
)
def test_a_lead_is_not_flagged(o, contexts):
    for tokens in contexts:
        turn(o, "fix-login-3f2a", 0.1, context=tokens)
    assert lead_flags(o) == []


def test_turns_without_a_context_size_are_skipped(o):
    for tokens in (100_000, 130_000, None, 150_000, 170_000):
        turn(o, "fix-login-3f2a", 0.1, context=tokens)
    assert [flag["agent_id"] for flag in lead_flags(o)] == ["fix-login-3f2a"]


def test_workers_and_archived_leads_are_not_flagged(o):
    for tokens in (100_000, 130_000, 150_000, 170_000):
        turn(o, "fix-tests-1a2b", 0.1, context=tokens)
        turn(o, "write-guide-7b2e", 0.1, context=tokens)
    o.store.archive("write-guide-7b2e")
    assert lead_flags(o) == []


def test_the_threshold_follows_the_compaction_setting(o):
    o.update_settings({settings.COMPACT_AT: 60_000}, "my-app")
    for tokens in (10_000, 20_000, 30_000, 40_000):  # past half of 60k
        turn(o, "fix-login-3f2a", 0.1, context=tokens)
    assert len(lead_flags(o)) == 1


def test_without_compaction_the_threshold_is_half_the_window(o):
    o.update_settings({settings.COMPACT_AT: "off"}, "my-app")
    for tokens in (300_000, 400_000, 450_000, 499_999):  # under half of 1M
        turn(o, "fix-login-3f2a", 0.1, context=tokens)
    assert lead_flags(o) == []
    turn(o, "fix-login-3f2a", 0.1, context=500_000)
    assert len(lead_flags(o)) == 1


def estimate_flags(orch: Orchestrator) -> list[dict]:
    return [flag for flag in ledger.ledger(orch)["flags"] if flag["kind"] == "task_estimate"]


def test_an_estimate_is_kept_on_the_root_of_the_task(o):
    assert ledger.set_task_estimate(o, "fix-css-4c5d", 3) == {
        "task": "fix-login-3f2a",
        "estimate_usd": 3,
    }
    assert o.store.get_agent("fix-login-3f2a").estimate_usd == 3
    assert o.store.get_agent("fix-css-4c5d").estimate_usd is None
    turn(o, "fix-css-4c5d", 1.0)
    turn(o, "write-guide-7b2e", 1.0)
    tasks = by_key(ledger.ledger(o)["tasks"])
    assert tasks["fix-login-3f2a"]["estimate_usd"] == 3
    assert tasks["write-guide-7b2e"]["estimate_usd"] is None
    assert ledger.set_task_estimate(o, "fix-login-3f2a", "") == {
        "task": "fix-login-3f2a",
        "estimate_usd": None,
    }
    assert o.store.get_agent("fix-login-3f2a").estimate_usd is None


def test_a_bad_estimate_is_refused(o):
    for bad in (0, -1, float("inf"), float("nan"), "ten", True):
        with pytest.raises(OrchestratorError, match="estimate"):
            ledger.set_task_estimate(o, "fix-login-3f2a", bad)
    with pytest.raises(OrchestratorError):
        ledger.set_task_estimate(o, "no-such-agent", 3)


def test_a_task_over_its_estimate_is_flagged(o):
    ledger.set_task_estimate(o, "fix-login-3f2a", 3)
    turn(o, "fix-login-3f2a", 1.0)
    turn(o, "fix-css-4c5d", 2.5)
    (flag,) = estimate_flags(o)
    assert flag == {
        "kind": "task_estimate",
        "agent_id": "fix-login-3f2a",
        "project": "my-app",
        "cost_usd": pytest.approx(3.5),
        "estimate_usd": 3,
        "text": "fix-login-3f2a's task spent $3.50 of its $3.00 estimate",
    }


def test_a_task_is_not_flagged_at_or_under_its_estimate_or_without_one(o):
    ledger.set_task_estimate(o, "fix-login-3f2a", 3)
    turn(o, "fix-login-3f2a", 1.0)
    turn(o, "fix-tests-1a2b", 2.0)  # exactly the estimate
    turn(o, "write-guide-7b2e", 50.0)  # no estimate
    assert estimate_flags(o) == []


def test_an_archived_task_is_not_flagged(o):
    ledger.set_task_estimate(o, "write-guide-7b2e", 1)
    turn(o, "write-guide-7b2e", 2.0)
    assert len(estimate_flags(o)) == 1
    o.store.archive("write-guide-7b2e")
    assert estimate_flags(o) == []


def test_a_lead_sets_its_task_estimate_and_workers_do_not_get_the_tool(o, monkeypatch):
    monkeypatch.setenv("ORCH_AGENT_ID", "fix-login-3f2a")
    assert mcp_server.set_task_estimate(4.5) == {"task": "fix-login-3f2a", "estimate_usd": 4.5}
    assert o.store.get_agent("fix-login-3f2a").estimate_usd == 4.5
    assert "set_task_estimate" not in mcp_server.removed_tools("fix-login-3f2a")
    assert "set_task_estimate" in mcp_server.removed_tools("fix-tests-1a2b")
    monkeypatch.delenv("ORCH_AGENT_ID")
    with pytest.raises(OrchestratorError, match="estimate AGENT"):
        mcp_server.set_task_estimate(4.5)


def invoke(*args: str):
    return CliRunner().invoke(cli.app, list(args), prog_name=config.CLI_NAME)


def test_the_estimate_command_sets_shows_and_clears(o):
    assert "no estimate" in invoke("estimate", "fix-css-4c5d").stdout
    result = invoke("estimate", "fix-css-4c5d", "12.5")
    assert result.exit_code == 0, result.output
    assert "fix-login-3f2a's task: estimate $12.50" in result.stdout
    turn(o, "fix-tests-1a2b", 2.0)
    assert "estimate $12.50, spent $2.00" in invoke("estimate", "fix-login-3f2a").stdout
    assert "removed" in invoke("estimate", "fix-login-3f2a", "--clear").stdout
    assert o.store.get_agent("fix-login-3f2a").estimate_usd is None
    bad = invoke("estimate", "fix-login-3f2a", "0")
    assert bad.exit_code != 0
    assert invoke("estimate", "fix-login-3f2a", "3", "--clear").exit_code != 0


# -- routes -----------------------------------------------------------------------------------


def test_the_ledger_routes(o, zone):
    turn(o, "fix-tests-1a2b", 2.0)
    client = TestClient(app, base_url="http://localhost")
    data = client.get("/api/ledger").json()
    assert set(data) == {"week", "tasks", "agents", "days", "total", "flags"}
    assert (
        data["week"]["start"] == ledger.week_start(datetime.now().astimezone().date()).isoformat()
    )
    assert by_key(data["tasks"])["fix-login-3f2a"]["cost_usd"] == pytest.approx(2.0)
    headers = {"origin": "http://localhost"}
    reply = client.post("/api/ledger/limit", json={"limit_usd": 25}, headers=headers)
    assert reply.json() == {"limit_usd": 25}
    assert client.get("/api/ledger").json()["week"]["limit_usd"] == 25
    reply = client.post("/api/ledger/limit", json={"limit_usd": None}, headers=headers)
    assert reply.json() == {"limit_usd": None}
    reply = client.post("/api/ledger/limit", json={"limit_usd": -3}, headers=headers)
    assert reply.status_code == 400
