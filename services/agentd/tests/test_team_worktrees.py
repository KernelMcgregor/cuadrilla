"""A task's `team.worktrees` at spawn time (task_workflow.shared_worktree): in a `shared` task the
sub-agents that would get a worktree by their role's default join the task's one; in a `separate`
task each gets its own."""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from agentd import task_workflow, workflows
from agentd.service import Orchestrator


def task(orch: Orchestrator, project: str, worktrees: str | None, **lead: object) -> str:
    """A lead of the workflow `small` in the repo, with this `team.worktrees`; its id."""
    folder = Path(orch.project(project).path) / ".agents" / "workflows"
    folder.mkdir(parents=True, exist_ok=True)
    data = {
        "name": "small",
        "description": "A small team.",
        "roles": {"lead": {"model": "opus"}, "worker": {"model": "sonnet"}},
        "team": {"worktrees": worktrees} if worktrees else {},
    }
    (folder / "small.yaml").write_text(yaml.safe_dump(data))
    agent = orch.create_agent(project, role="lead", workflow="small", **lead)
    path = orch.project(project).path  # the roles its first turn writes
    task_workflow.generate(
        workflows.find("small", path), task_workflow.roles_dir(orch.store, agent), path
    )
    return agent.id


def spawn(orch: Orchestrator, project: str, parent: str | None, **options: object):
    return orch.create_agent(project, parent_id=parent, **options)


def test_a_shared_tasks_workers_work_in_one_worktree(orch: Orchestrator, project: str) -> None:
    lead = task(orch, project, "shared")

    first = spawn(orch, project, lead)
    second = spawn(orch, project, lead)
    third = spawn(orch, project, second.id)  # a worker's own sub-agent is in the task too

    assert first.owns_worktree
    assert first.cwd != orch.agent(lead).cwd
    assert (second.cwd, second.branch) == (first.cwd, None)
    assert (third.cwd, third.branch) == (first.cwd, None)


def test_a_shared_task_whose_lead_has_a_worktree_works_in_it(
    orch: Orchestrator, project: str
) -> None:
    lead = orch.agent(task(orch, project, "shared", worktree=True))

    worker = spawn(orch, project, lead.id)

    assert lead.owns_worktree
    assert (worker.cwd, worker.branch) == (lead.cwd, None)


@pytest.mark.parametrize("worktrees", ["separate", None])
def test_a_separate_tasks_workers_each_get_their_own(
    orch: Orchestrator, project: str, worktrees: str | None
) -> None:
    lead = task(orch, project, worktrees, worktree=True)

    first, second = spawn(orch, project, lead), spawn(orch, project, lead)

    assert first.owns_worktree and second.owns_worktree
    assert len({first.cwd, second.cwd, orch.agent(lead).cwd}) == 3


def test_the_leads_explicit_choice_wins(orch: Orchestrator, project: str) -> None:
    lead = task(orch, project, "shared")
    first = spawn(orch, project, lead)

    own = spawn(orch, project, lead, worktree=True)
    based = spawn(orch, project, lead, base=first.id)
    checkout = spawn(orch, project, lead, worktree=False)
    reviewer = spawn(orch, project, lead, role="reviewer", share_with=own.id)

    assert own.owns_worktree and own.cwd != first.cwd
    assert based.owns_worktree and based.base_ref == first.branch
    assert checkout.cwd == orch.project(project).path
    assert reviewer.cwd == own.cwd


def test_the_tasks_worktree_stays_the_first_within_one_second(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("agentd.store.now", lambda: "2026-01-01T00:00:00+00:00")
    lead = task(orch, project, "shared")
    first = spawn(orch, project, lead, name="zz-worker")
    spawn(orch, project, lead, name="aa-own", worktree=True)  # its id sorts before first's

    joiner = spawn(orch, project, lead)

    assert joiner.cwd == first.cwd


def test_a_role_without_a_worktree_stays_in_the_checkout(orch: Orchestrator, project: str) -> None:
    lead = task(orch, project, "shared")
    spawn(orch, project, lead)

    reviewer = spawn(orch, project, lead, role="reviewer")

    assert reviewer.cwd == orch.project(project).path


def test_a_sub_leads_worktree_is_not_the_tasks(orch: Orchestrator, project: str) -> None:
    lead = task(orch, project, "shared")
    sub = spawn(orch, project, lead, role="lead", worktree=True)

    worker = spawn(orch, project, lead)

    assert worker.owns_worktree and worker.cwd != sub.cwd


def test_an_archived_worktree_is_not_joined(orch: Orchestrator, project: str) -> None:
    lead = task(orch, project, "shared")
    first = spawn(orch, project, lead)
    orch.archive(first.id, confirm=True)

    second = spawn(orch, project, lead)

    assert second.owns_worktree and second.cwd != first.cwd


def test_an_agent_outside_a_task_gets_its_own(orch: Orchestrator, project: str) -> None:
    first, second = spawn(orch, project, None), spawn(orch, project, None)

    assert first.owns_worktree and second.owns_worktree
    assert first.cwd != second.cwd


@pytest.mark.parametrize(
    ("worktrees", "says"),
    [
        ("shared", "workers share the task's worktree"),
        ("separate", "each worker gets its own worktree and branch"),
        (None, "each worker gets its own worktree and branch"),
    ],
)
def test_the_team_line_states_the_policy(worktrees: str | None, says: str) -> None:
    workflow = workflows.Workflow(
        name="small",
        description="",
        roles={},
        team={"worktrees": worktrees} if worktrees else {},
    )

    assert says in task_workflow.team_line(workflow)
