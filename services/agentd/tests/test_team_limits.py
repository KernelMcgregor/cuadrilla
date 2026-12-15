"""Team limits from a task's workflow (task_workflow.check_team): how many sub-agents a lead may
run at once, and whether it may add a stronger worker for a hard slice."""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from agentd import task_workflow, workflows
from agentd.errors import OrchestratorError
from agentd.models import RunStatus
from agentd.service import Orchestrator


def small(orch: Orchestrator, project: str, **team: object) -> str:
    """The workflow `small` in the repo, with this `team`; returns the task lead's id."""
    folder = Path(orch.project(project).path) / ".agents" / "workflows"
    folder.mkdir(parents=True, exist_ok=True)
    data = {
        "name": "small",
        "description": "A small team.",
        "roles": {
            "lead": {"model": "opus"},
            "worker": {"model": "sonnet"},
            "hard-worker": {"model": "opus"},
        },
        "team": team,
    }
    (folder / "small.yaml").write_text(yaml.safe_dump(data))
    lead = orch.create_agent(project, role="lead", workflow="small")
    path = orch.project(project).path  # the roles its first turn writes
    task_workflow.generate(
        workflows.find("small", path), task_workflow.roles_dir(orch.store, lead), path
    )
    return lead.id


def worker(orch: Orchestrator, project: str, parent: str, **options: object) -> str:
    return orch.create_agent(project, parent_id=parent, worktree=False, **options).id


def busy(orch: Orchestrator, agent_id: str) -> int:
    """A queued run for the agent (not launched): it counts as running."""
    return orch.store.add_run(agent_id, "work").id


# -- max_subagents -------------------------------------------------------------------------


def test_a_lead_runs_at_most_max_subagents_at_once(orch: Orchestrator, project: str) -> None:
    lead = small(orch, project, max_subagents=2)
    first, second = worker(orch, project, lead), worker(orch, project, lead)
    run = busy(orch, first)
    busy(orch, second)

    with pytest.raises(OrchestratorError) as refused:
        worker(orch, project, lead)

    assert str(refused.value) == (
        "the task's workflow 'small' runs at most 2 sub-agents at once, and 2 are running"
        f" ({', '.join(sorted([first, second]))}): wait for one to finish, or give the work to"
        " an idle one with send_message"
    )
    assert len(orch.store.list_agents(project)) == 3  # nothing was added
    orch.store.finish_run(run, RunStatus.DONE)
    worker(orch, project, lead)  # one finished: room for another


def test_idle_sub_agents_do_not_count(orch: Orchestrator, project: str) -> None:
    lead = small(orch, project, max_subagents=1)

    worker(orch, project, lead)
    worker(orch, project, lead)

    assert len(orch.store.list_agents(project)) == 3


def test_a_sub_lead_counts_and_its_own_agents_do_not(orch: Orchestrator, project: str) -> None:
    lead = small(orch, project, max_subagents=1)
    sub = orch.create_agent(project, role="lead", parent_id=lead).id
    busy(orch, sub)
    busy(orch, worker(orch, project, sub))  # the sub-lead's task, which has room

    with pytest.raises(OrchestratorError, match="at most 1 sub-agents"):
        worker(orch, project, lead)


def test_without_a_workflow_the_default_allows_six(orch: Orchestrator, project: str) -> None:
    lead = orch.create_agent(project, role="lead").id
    for _ in range(6):
        busy(orch, worker(orch, project, lead))

    with pytest.raises(OrchestratorError, match="'default' runs at most 6 sub-agents"):
        worker(orch, project, lead)


def test_agents_outside_a_task_have_no_limit(orch: Orchestrator, project: str) -> None:
    parent = orch.create_agent(project, worktree=False).id
    for _ in range(7):
        busy(orch, worker(orch, project, parent))


def test_spawn_refuses_with_the_reason_and_queues_nothing(orch: Orchestrator, project: str) -> None:
    lead = small(orch, project, max_subagents=1)
    busy(orch, worker(orch, project, lead))
    runs = len(orch.store.active_runs())

    with pytest.raises(OrchestratorError, match="at most 1 sub-agents"):
        orch.spawn(project, "do it", parent_id=lead, sender=lead, worktree=False)

    assert len(orch.store.active_runs()) == runs


# -- hard_slice_worker ---------------------------------------------------------------------


def test_without_hard_slice_workers_the_role_and_stronger_models_are_refused(
    orch: Orchestrator, project: str
) -> None:
    lead = small(orch, project, hard_slice_worker=False)

    with pytest.raises(OrchestratorError, match="allows no hard-slice worker: spawn a worker"):
        worker(orch, project, lead, role="hard-worker")
    with pytest.raises(OrchestratorError, match=r"stronger than its worker's \(sonnet\)"):
        worker(orch, project, lead, model="opus")
    with pytest.raises(OrchestratorError, match="stronger than its worker's"):
        worker(orch, project, lead, model="claude-opus-5-5")
    worker(orch, project, lead, model="sonnet")
    worker(orch, project, lead, model="haiku")


def test_with_hard_slice_workers_the_lead_may_add_one(orch: Orchestrator, project: str) -> None:
    lead = small(orch, project, hard_slice_worker=True)

    worker(orch, project, lead, role="hard-worker")
    worker(orch, project, lead, model="opus")
