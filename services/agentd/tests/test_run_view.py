"""The run view (core/run_view.py): a chat's workflow run and a workflow's past runs, with each
step's state, agent, time, cost and result, and their routes (docs/workflows.md#watching-a-run)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
import yaml
from starlette.testclient import TestClient

from agentd import step_runs, task_workflow
from agentd.core import launcher
from agentd.errors import OrchestratorError
from agentd.models import Run, RunStatus
from agentd.service import Orchestrator
from agentd.web.app import app

THREE: dict[str, Any] = {
    "name": "three",
    "description": "A spec, a build and a review, one after the other.",
    "steps": [
        {"id": "spec", "agent": {"instructions": "Write the spec."}, "output": "spec.md"},
        {"id": "build", "agent": {"instructions": "Build it.", "model": "haiku"}},
        {"id": "review", "agent": {"instructions": "Review it.", "role": "reviewer"}},
    ],
    "end": {"action": "none"},
}


@pytest.fixture(autouse=True)
def launched(monkeypatch: pytest.MonkeyPatch) -> list[Run]:
    """Turns are queued and never run: a test ends them itself (`end_turn`)."""
    runs: list[Run] = []
    monkeypatch.setattr(launcher, "launch", lambda store, run: runs.append(run))
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)
    return runs


def start(orch: Orchestrator, project: str, data: dict[str, Any] = THREE) -> str:
    folder = Path(orch.project(project).path) / ".agents" / "workflows"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{data['name']}.yaml").write_text(yaml.safe_dump(data, sort_keys=False))
    return orch.start_chat(project, "Build the login page", workflow=data["name"])["chat"]["id"]


def end_turn(orch: Orchestrator, cost: float) -> None:
    for run in orch.store.active_runs():
        orch.store.finish_run(run.id, RunStatus.DONE, cost_usd=cost)
        orch.run_ended(run.id, run.agent_id)


def hand_over(orch: Orchestrator, lead: str) -> None:
    path = task_workflow.task_dir(orch.agent(lead)) / "spec.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("# The spec\n")


def states(run: dict[str, Any]) -> list[tuple[str, str, bool]]:
    return [(step["id"], step["state"], step["current"]) for step in run["steps"]]


def test_a_chats_run_shows_each_step_with_its_agent_time_cost_and_state(
    orch: Orchestrator, project: str
) -> None:
    lead = start(orch, project)
    run = orch.chat_run(project, lead)
    assert run is not None
    assert (run["workflow"], run["status"], run["task"]) == (
        "three",
        "running",
        "Build the login page",
    )
    assert run["chat"] == {"id": lead, "title": "Build the login page"}
    assert run["trial"] is False
    assert run["end"] == "none"
    assert states(run) == [
        ("spec", "running", True),
        ("build", "pending", False),
        ("review", "pending", False),
    ]
    assert [step["kind"] for step in run["steps"]] == ["agent", "agent", "agent"]
    [row] = run["rows"]
    assert row["agent"] == {"role": "lead", "program": "fake", "model": None}
    assert row["started_at"] and row["ended_at"] is None

    hand_over(orch, lead)
    end_turn(orch, 0.5)
    end_turn(orch, 0.25)  # the build's turn

    run = orch.chat_run(project, lead)
    assert run is not None
    assert states(run) == [
        ("spec", "done", False),
        ("build", "done", False),
        ("review", "running", True),
    ]
    spec, build, review = run["rows"]
    # Each step's cost runs up to the next step's start: the spec's turn is not the build's.
    assert (spec["cost_usd"], build["cost_usd"], review["cost_usd"]) == (0.5, 0.25, 0.0)
    assert run["cost_usd"] == 0.75
    assert spec["ended_at"] is not None and spec["status"] == "done"
    assert build["agent"] == {"role": "lead", "program": "fake", "model": "haiku"}
    assert review["agent"]["role"] == "reviewer"


def test_a_step_says_what_its_card_shows(orch: Orchestrator, project: str) -> None:
    data: dict[str, Any] = {
        "name": "cards",
        "description": "A spec, a build with workers, a read-only check.",
        "roles": {"lead": {"model": "opus"}, "checker": {"model": "haiku"}},
        "team": {"worktrees": "shared"},
        "steps": [
            {"id": "spec", "agent": {"instructions": "Write."}, "output": "spec.md"},
            {"id": "ok", "gate": {"show": "spec.md"}},
            {
                "id": "build",
                "agent": {
                    "instructions": "Build.",
                    "model": "sonnet",
                    "sub_agents": {"from": "roles_and_own", "roles": ["worker"]},
                },
            },
            {
                "id": "check",
                "agent": {"role": "checker", "read_only": True},
                "loop": {"back_to": "build", "until": "checks_pass", "max_rounds": 3},
            },
        ],
        "end": {"action": "merge", "when": "checks_pass", "otherwise": "ask"},
    }
    lead = start(orch, project, data)
    with orch.store.transaction() as conn:
        conn.execute("UPDATE step_runs SET started_at = '2026-12-20T10:00:00+00:00'")
    worker, _ = orch.spawn(project, "Help.", parent_id=lead)
    run = orch.chat_run(project, lead)
    assert run is not None
    assert (run["end"], run["otherwise"], run["rounds"]) == ("merge", "ask", 3)
    spec, gate, build, check = run["steps"]
    assert (spec["role"], spec["model"], spec["output"]) == ("lead", "opus", "spec.md")
    assert spec["agents"] == [worker.id]
    assert (gate["shows"], spec["shows"]) == ("spec.md", None)
    assert (gate["role"], gate["model"], gate["agents"]) == (None, None, [])
    assert (build["model"], build["splits"], build["sub_roles"]) == ("sonnet", True, ["worker"])
    assert spec["splits"] is False
    assert (check["role"], check["model"], check["read_only"]) == ("checker", "haiku", True)


def test_a_step_a_branch_jumped_over_is_pending(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project)
    record = step_runs.latest(orch.store, lead)
    assert record is not None
    spec = step_runs.current(orch.store, record.id)
    assert spec is not None and step_runs.finish(orch.store, spec)
    assert step_runs.add_step(orch.store, record, spec, 2)

    run = orch.chat_run(project, lead)
    assert run is not None
    assert states(run) == [
        ("spec", "done", False),
        ("build", "pending", False),
        ("review", "running", True),
    ]
    assert run["steps"][1]["agents"] == []


def test_a_step_the_run_went_back_before_is_pending_again(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project)
    hand_over(orch, lead)
    end_turn(orch, 0.5)
    record = step_runs.latest(orch.store, lead)
    assert record is not None
    build = step_runs.current(orch.store, record.id)
    assert build is not None and build.step == "build"
    assert step_runs.finish(orch.store, build)
    # What a loop or a gate's Send back writes: the spec again, sent back from the build's place.
    assert step_runs.add_step(orch.store, record, build, 0, back_from=1)

    run = orch.chat_run(project, lead)
    assert run is not None
    assert states(run) == [
        ("spec", "running", True),
        ("build", "pending", False),
        ("review", "pending", False),
    ]
    assert [row["step"] for row in run["rows"]] == ["spec", "build", "spec"]


def test_a_chat_without_a_workflow_run_has_none(orch: Orchestrator, project: str) -> None:
    lead = orch.start_chat(project, "What does the login page do?")["chat"]["id"]
    assert orch.chat_run(project, lead) is None
    with pytest.raises(OrchestratorError, match="unknown chat"):
        orch.chat_run(project, "nobody-0000")


def test_a_workflows_runs_are_the_projects_newest_first(orch: Orchestrator, project: str) -> None:
    first = start(orch, project)
    other = start(orch, project, {**THREE, "name": "other"})
    second = start(orch, project)
    runs = orch.workflow_runs(project, "three")
    assert [run["chat"]["id"] for run in runs] == [second, first]
    assert [run["chat"]["id"] for run in orch.workflow_runs(project, "three", limit=1)] == [second]
    assert len(orch.workflow_runs(project, "three", limit=10**9)) == 2  # capped, not refused
    assert [run["chat"]["id"] for run in orch.workflow_runs(project, "other")] == [other]
    assert orch.workflow_runs(project, "none") == []
    tried = orch.start_chat(project, "Fix it", workflow="three", trial=True)["chat"]["id"]
    newest = orch.workflow_runs(project, "three")[0]
    assert (newest["chat"]["id"], newest["trial"]) == (tried, True)
    with pytest.raises(OrchestratorError):
        orch.workflow_runs("elsewhere", "three")


def test_the_routes_give_a_chats_run_and_a_workflows_runs(orch: Orchestrator, project: str) -> None:
    lead = start(orch, project)
    client = TestClient(app, base_url="http://localhost")
    reply = client.get(f"/api/projects/{project}/chats/{lead}/steps")
    assert reply.status_code == 200
    assert reply.json()["run"]["steps"][0]["id"] == "spec"
    reply = client.get(f"/api/projects/{project}/workflows/three/runs?limit=5")
    assert reply.status_code == 200
    assert [run["chat"]["id"] for run in reply.json()["runs"]] == [lead]
    assert client.get(f"/api/projects/{project}/workflows/three/runs?limit=x").status_code == 400


def test_a_gate_gives_the_file_it_shows(orch: Orchestrator, project: str) -> None:
    gate = {"id": "approve", "gate": {"show": "spec.md", "ask": "Approve the spec?"}}
    steps = [THREE["steps"][0], gate, THREE["steps"][1]]
    lead = start(orch, project, {**THREE, "name": "gated", "steps": steps})
    client = TestClient(app, base_url="http://localhost")
    base = f"/api/projects/{project}/chats/{lead}/steps"
    missing = client.get(f"{base}/approve/file")
    assert missing.status_code == 400
    assert "not in the chat's folder" in missing.json()["error"]

    hand_over(orch, lead)
    shown = client.get(f"{base}/approve/file").json()
    assert shown == {"name": "spec.md", "text": "# The spec\n"}
    # A step that is no gate shows none, and a link out of the chat's folder is not followed.
    assert "is no gate" in client.get(f"{base}/spec/file").json()["error"]
    folder = task_workflow.task_dir(orch.agent(lead))
    (folder / "spec.md").unlink()
    (folder / "spec.md").symlink_to(Path(orch.project(project).path) / "README.md")
    assert client.get(f"{base}/approve/file").status_code == 400
    # Nor is a path out of it, in a run whose stored workflow has one.
    with orch.store.transaction() as conn:
        conn.execute(
            "UPDATE workflow_runs SET definition = replace(definition, 'spec.md', '../../../README.md')"
        )
    (Path(orch.agent(lead).cwd) / "README.md").write_text("not the chat's\n")
    escaped = client.get(f"{base}/approve/file")
    assert escaped.status_code == 400
    assert "not in the chat's folder" in escaped.json()["error"]
