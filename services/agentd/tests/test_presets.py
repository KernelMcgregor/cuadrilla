# ruff: noqa: F811  (the fixtures of test_step_blocks, imported, are parameters here)
"""Each preset run through its steps in a chat (src/agentd/workflows/; docs/workflows.md
#built-in-workflows): the test ends each turn with what the step hands over and answers each
gate, as test_step_runner.py does; checks and the end are run as their process would."""

from __future__ import annotations

from pathlib import Path

import pytest
from test_builtin_workflows import NAMES
from test_step_blocks import (  # noqa: F401  (fixtures)
    answer,
    checks,
    committed,
    git,
    identity,
    notes,
    tree,
)
from test_step_runner import (  # noqa: F401  (turns are queued and never run)
    current,
    end_turn,
    hand_over,
    launched,
    open_step_decision,
    run_of,
    state,
)

from agentd import step_runs, task_workflow, workflows
from agentd.core import step_check, steps
from agentd.service import Orchestrator

PASSING = "approved"  # the result each preset's judging step gives when the work is right


def drive(
    orch: Orchestrator, lead: str, checks: list[int], results: dict[str, list[str]]
) -> list[str]:
    """Run the chat's steps until its run ends or waits on the owner at its end: each agent
    step hands over its output and gives the next of `results` for it (else PASSING), each gate
    is approved, and each check is run. The steps run, in order."""
    ran: list[str] = []
    for _ in range(40):
        run = run_of(orch, lead)
        row = current(orch, lead) if run.status == step_runs.RUNNING else None
        if row is None:
            return ran
        if row.id in checks:  # a loop's commands, or the end's rules and action
            checks.remove(row.id)
            step_check.main(row.id)
            continue
        if row.step == "end":
            return ran
        ran.append(row.step)
        step = run.definition_of(row)
        if "gate" in step:
            answer(orch, lead, steps.APPROVE)
            continue
        if "output" in step:
            hand_over(orch, lead, step["output"])
        if "results" in step:
            given = results.get(row.step) or [PASSING]
            orch.give_step_result(lead, given.pop(0) if len(given) > 1 else given[0])
        end_turn(orch)
    raise AssertionError(f"the run did not end: {ran}")


def started(orch: Orchestrator, project: str, name: str) -> str:
    return orch.start_chat(project, "Fix the login form", workflow=name)["chat"]["id"]


@pytest.fixture
def green(repo: Path) -> Path:
    """The project's checks, committed on its default branch: they pass once `fixed` exists."""
    committed(repo, ".agents/config.yaml", "checks: ['true', test -f fixed]\n")
    return repo / "fixed"


# Each preset: the steps it runs when every judging step approves at once, and how it ends.
RUNS = {
    "default": (["plan", "approve-plan", "build", "review"], "pull_request"),
    "solo": (["build"], "pull_request"),
    "frontier": (["plan", "approve-plan", "build", "review"], "pull_request"),
    "budget": (["plan", "approve-plan", "build", "review"], "pull_request"),
    "review-pr": (["review"], "none"),
    "research": (["research"], "report"),
    "best-of-n": (["plan", "approve-plan", "build", "review"], "pull_request"),
    "debug": (["investigate", "review"], "pull_request"),
    "spec-build-approve": (["spec", "approve-spec", "build", "approve"], "merge"),
    "loop-until-green": (["fix"], "pull_request"),
    "triage": (["triage"], "none"),
}


def test_every_preset_has_a_run() -> None:
    assert sorted(RUNS) == sorted(NAMES)


@pytest.mark.parametrize("name", NAMES)
def test_each_preset_runs_through_its_steps_to_its_end(
    orch: Orchestrator, project: str, checks: list[int], green: Path, name: str
) -> None:
    green.touch()
    lead = started(orch, project, name)

    ran = drive(orch, lead, checks, {})

    expected, action = RUNS[name]
    assert ran == expected
    assert workflows.find(name).end["action"] == action
    # The chat changed nothing here, so no end delivers anything (test_step_end.py has them).
    assert run_of(orch, lead).status == step_runs.DONE, notes(orch, lead)
    assert state(orch, project, lead) == "in_review"


@pytest.mark.parametrize("name", ["default", "frontier", "budget", "best-of-n", "debug"])
def test_a_review_that_asks_for_changes_sends_the_work_back(
    orch: Orchestrator, project: str, checks: list[int], name: str
) -> None:
    lead = started(orch, project, name)

    ran = drive(orch, lead, checks, {"review": ["changes_needed", PASSING]})

    build = RUNS[name][0][-2]
    assert ran[-3:] == ["review", build, "review"]
    assert run_of(orch, lead).status == step_runs.DONE


def test_spec_build_approve_sends_back_until_the_approver_approves(
    orch: Orchestrator, project: str, checks: list[int], green: Path
) -> None:
    green.touch()
    lead = started(orch, project, "spec-build-approve")

    ran = drive(orch, lead, checks, {"approve": ["changes_needed", PASSING]})

    assert ran == ["spec", "approve-spec", "build", "approve", "build", "approve"]
    assert run_of(orch, lead).status == step_runs.DONE


def test_spec_build_approve_merges_only_when_the_project_allows_it(
    orch: Orchestrator, project: str, checks: list[int], tree: Path, repo: Path
) -> None:
    committed(repo, ".agents/config.yaml", "checks: [test -f fixed]\n")
    committed(tree, "fixed", "")  # the chat's work, which passes the checks
    lead = started(orch, project, "spec-build-approve")
    before = git(repo, "rev-parse", "main")

    drive(orch, lead, checks, {})

    asked = open_step_decision(orch, lead)
    assert "does not let a workflow merge without you" in asked.question
    assert git(repo, "rev-parse", "main") == before

    committed(repo, ".agents/config.yaml", "checks: [test -f fixed]\nallow_merge: true\n")
    orch.set_automation_profile(project, dials={"merge": "listed"}, merge_branches=["main"])
    answer(orch, lead, steps.TRY_END)
    drive(orch, lead, checks, {})

    assert run_of(orch, lead).status == step_runs.DONE
    assert git(repo, "rev-parse", "main") == git(tree, "rev-parse", "HEAD")


def test_spec_build_approve_asks_you_before_it_merges_a_new_dependency(
    orch: Orchestrator, project: str, checks: list[int], tree: Path, repo: Path
) -> None:
    committed(repo, ".agents/config.yaml", "checks: ['true']\nallow_merge: true\n")
    orch.set_automation_profile(project, dials={"merge": "listed"}, merge_branches=["main"])
    committed(tree, "package.json", '{"dependencies": {"left-pad": "1.3.0"}}\n')
    lead = started(orch, project, "spec-build-approve")
    before = git(repo, "rev-parse", "main")

    drive(orch, lead, checks, {})

    assert "no_new_dependencies" in open_step_decision(orch, lead).question
    assert git(repo, "rev-parse", "main") == before


def test_loop_until_green_runs_again_until_the_checks_pass(
    orch: Orchestrator, project: str, checks: list[int], green: Path
) -> None:
    lead = started(orch, project, "loop-until-green")
    end_turn(orch)  # round 1: the checks fail, `fixed` is missing
    step_check.main(checks.pop())

    rows = step_runs.steps_of(orch.store, run_of(orch, lead).id)
    assert [row.step for row in rows] == ["fix", "fix"]
    brief = task_workflow.brief(orch.store, orch.agent(lead))
    assert "round 2 of the loop at step `fix` (at most 5)" in brief
    assert "`test -f fixed` failed (exit 1), its output is in" in brief

    green.touch()
    ran = drive(orch, lead, checks, {})

    assert ran == ["fix"]
    assert run_of(orch, lead).status == step_runs.DONE
