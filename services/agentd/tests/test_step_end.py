# ruff: noqa: F811  (the fixtures of test_step_blocks, imported, are parameters here)
"""The end of a workflow with steps (core/step_end.py, core/steps.py; docs/workflows.md#endings):
its rules, a report, a pull request, and what waits on you. `gh` is a script of the test's."""

from __future__ import annotations

import json
import os
import stat
from pathlib import Path
from typing import Any

import pytest
from test_step_blocks import (  # noqa: F401  (fixtures)
    BUILD,
    SHARED,
    agent,
    answer,
    checks,
    committed,
    flow,
    git,
    identity,
    notes,
    tree,
)
from test_step_runner import (  # noqa: F401  (turns are queued and never run)
    current,
    end_turn,
    launched,
    open_step_decision,
    run_of,
    start,
    state,
)

from agentd import hosts, step_runs, task_workflow
from agentd.core import step_check, step_end, steps
from agentd.errors import OrchestratorError
from agentd.service import Orchestrator


def ending(action: str, **end: Any) -> dict[str, Any]:
    return {**flow("ending", BUILD, team=SHARED), "end": {"action": action, **end}}


def at_end(orch: Orchestrator, project: str, data: dict[str, Any]) -> str:
    lead = start(orch, project, data)
    end_turn(orch)
    assert current(orch, lead).step == "end"
    return lead


def run_end(orch: Orchestrator, lead: str) -> None:
    step_check.main(current(orch, lead).id)


@pytest.fixture
def gh(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """A `gh` on PATH: `pr list` answers what `open` holds, `pr create` prints an address; each
    call is logged with what it read."""
    folder = tmp_path / "bin"
    folder.mkdir()
    fake: dict[str, Any] = {"log": tmp_path / "gh.log", "open": tmp_path / "gh-open.json"}
    fake["open"].write_text("[]")
    script = folder / "gh"
    script.write_text(
        "#!/bin/sh\n"
        f'echo "$@" >> {fake["log"]}\n'
        'if [ "$2" = list ]; then cat ' + str(fake["open"]) + "; exit 0; fi\n"
        f"cat > {tmp_path / 'gh-body.md'}\n"
        "echo https://github.com/example/my-app/pull/7\n"
    )
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("PATH", f"{folder}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setattr(hosts, "GH_PLACES", ())
    fake["calls"] = lambda: fake["log"].read_text().splitlines() if fake["log"].exists() else []
    fake["body"] = tmp_path / "gh-body.md"
    return fake


@pytest.fixture
def remote(repo: Path, tmp_path: Path) -> Path:
    bare = tmp_path / "origin.git"
    git(tmp_path, "init", "-q", "--bare", str(bare))
    git(repo, "remote", "add", "origin", str(bare))
    git(repo, "push", "-q", "origin", "main")
    git(repo, "remote", "set-head", "origin", "main")
    return bare


# -- what a chat refuses ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("data", "why"),
    [
        (ending("merge"), r"an end that merges \(action: merge\), which a chat cannot run yet"),
        ({**ending("pull_request"), "team": {}}, "it opens a pull request of the chat's one"),
        ({**ending("report", when="checks_pass"), "team": {}}, "its rules are checked in"),
    ],
)
def test_a_chat_refuses_an_end_it_could_not_finish(
    orch: Orchestrator, project: str, data: dict[str, Any], why: str
) -> None:
    with pytest.raises(OrchestratorError, match=why):
        start(orch, project, data)


def test_rules_on_the_diff_of_the_end_need_git() -> None:
    workflow = steps.workflows.from_data(ending("report", when={"max_changed_lines": 3}))
    assert steps.unsupported(workflow) is None
    assert "on its end, which need Git" in (steps.unsupported(workflow, with_git=False) or "")


# -- report and none --------------------------------------------------------------------------


def test_a_report_is_written_and_the_chat_is_in_review(
    orch: Orchestrator, project: str, checks: list[int]
) -> None:
    lead = at_end(orch, project, ending("report"))
    row = current(orch, lead)
    assert checks == [row.id]
    assert state(orch, project, lead) == "working"  # the end is carried out apart

    run_end(orch, lead)

    assert run_of(orch, lead).status == step_runs.DONE
    report = task_workflow.task_dir(orch.agent(lead)) / step_end.REPORT_FILE
    text = report.read_text()
    assert "The workflow `ending` ran the chat's task:\n\n> Build the login page" in text
    assert "- `build`: done." in text
    assert f"its report is in `{report}`" in notes(orch, lead)[-1]
    assert state(orch, project, lead) == "in_review"


def test_an_end_that_does_nothing_with_a_condition_checks_it(
    orch: Orchestrator, project: str, checks: list[int]
) -> None:
    lead = at_end(orch, project, ending("none", when={"command": "true"}))
    run_end(orch, lead)
    assert run_of(orch, lead).status == step_runs.DONE
    assert notes(orch, lead)[-1] == "The workflow `ending` is done."


# -- the end's rules --------------------------------------------------------------------------


def test_a_rule_of_the_end_that_fails_waits_on_you_and_is_tried_again(
    orch: Orchestrator, project: str, checks: list[int], tree: Path
) -> None:
    lead = at_end(orch, project, ending("report", when=[{"max_changed_lines": 1}]))
    (tree / "big.txt").write_text("1\n2\n")
    run_end(orch, lead)

    asked = open_step_decision(orch, lead)
    assert asked.question.startswith(
        "The end of the workflow `ending` did not happen: 2 lines changed against `main`"
    )
    assert asked.options == [steps.TRY_END, steps.STOP]
    assert state(orch, project, lead) == "waiting"
    assert not (task_workflow.task_dir(orch.agent(lead)) / step_end.REPORT_FILE).exists()

    (tree / "big.txt").write_text("1\n")
    answer(orch, lead, steps.TRY_END)
    assert checks[-1] == current(orch, lead).id and len(checks) == 2
    assert "The end, you chose: Try the end again" in notes(orch, lead)
    run_end(orch, lead)
    assert run_of(orch, lead).status == step_runs.DONE


def test_a_result_the_end_needs_is_judged_at_once(
    orch: Orchestrator, project: str, checks: list[int]
) -> None:
    review = agent("review", results=["approved", "changes_needed"])
    data = {
        **flow("ending", review, team=SHARED),
        "end": {"action": "report", "when": {"step": "review", "result": "approved"}},
    }
    lead = start(orch, project, data)
    orch.give_step_result(lead, "changes_needed")
    end_turn(orch)

    assert checks == []
    assert "step `review` gave `changes_needed`, not `approved`" in (
        open_step_decision(orch, lead).question
    )
    answer(orch, lead, steps.STOP)
    assert run_of(orch, lead).status == step_runs.STOPPED


def test_an_end_whose_check_died_is_started_again_by_the_sweep(
    orch: Orchestrator, project: str, checks: list[int], monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = at_end(orch, project, ending("report"))
    monkeypatch.setattr(steps, "GRACE_SECONDS", 0)
    steps.resume(orch.store, orch._launch)  # its pid is no process
    assert checks == [current(orch, lead).id] * 2


# -- a pull request ---------------------------------------------------------------------------


def chat_work(tree: Path) -> None:
    committed(tree, "src/login.py", "print('login')\n")


def test_a_pull_request_is_pushed_and_opened_into_the_base(
    orch: Orchestrator, project: str, checks: list[int], tree: Path, remote: Path, gh: dict
) -> None:
    lead = at_end(orch, project, ending("pull_request", when={"allowed_paths": ["src/**"]}))
    chat_work(tree)
    run_end(orch, lead)

    assert run_of(orch, lead).status == step_runs.DONE
    assert git(remote, "rev-parse", "orch/chat") == git(tree, "rev-parse", "HEAD")
    listed, created = gh["calls"]()
    assert listed == "pr list --head orch/chat --state open --json url"
    assert created.startswith("pr create --head orch/chat --base main --title Build the login")
    body = gh["body"].read_text()
    assert "## Steps" in body and "Its conditions held: `allowed_paths: ['src/**']`" in body
    assert "1 file changed against `main`, 1 lines added and 0 removed." in body
    assert notes(orch, lead)[-1].endswith(
        "it opened the pull request https://github.com/example/my-app/pull/7 of `orch/chat`"
        " into `main`."
    )
    assert state(orch, project, lead) == "in_review"


def test_an_end_that_runs_again_opens_no_second_pull_request(
    orch: Orchestrator, project: str, checks: list[int], tree: Path, remote: Path, gh: dict
) -> None:
    lead = at_end(orch, project, ending("pull_request"))
    chat_work(tree)
    gh["open"].write_text(json.dumps([{"url": "https://github.com/example/my-app/pull/7"}]))
    run_end(orch, lead)

    assert [call.split()[1] for call in gh["calls"]()] == ["list"]
    assert (
        "pushed to its open pull request https://github.com/example/my-app/pull/7"
        in (notes(orch, lead)[-1])
    )


def test_work_not_committed_waits_before_the_rules(
    orch: Orchestrator, project: str, checks: list[int], tree: Path, remote: Path, gh: dict
) -> None:
    lead = at_end(orch, project, ending("pull_request", when={"command": "touch ran"}))
    chat_work(tree)
    (tree / "left.txt").write_text("x\n")
    run_end(orch, lead)

    assert (
        "1 file is not committed in the chat's worktree" in open_step_decision(orch, lead).question
    )
    assert not (tree / "ran").exists()  # the rules wait for what would be delivered
    assert gh["calls"]() == []


def test_without_a_remote_the_branch_is_yours(
    orch: Orchestrator, project: str, checks: list[int], tree: Path, gh: dict
) -> None:
    lead = at_end(orch, project, ending("pull_request"))
    chat_work(tree)
    run_end(orch, lead)

    assert run_of(orch, lead).status == step_runs.DONE
    assert (
        "has no remote, so no pull request: the chat's branch `orch/chat` is yours"
        in (notes(orch, lead)[-1])
    )
    assert gh["calls"]() == []


def test_with_nothing_changed_no_pull_request_is_opened(
    orch: Orchestrator, project: str, checks: list[int], tree: Path, remote: Path, gh: dict
) -> None:
    lead = at_end(orch, project, ending("pull_request"))
    run_end(orch, lead)
    assert "has no commit of its own, so no pull request" in notes(orch, lead)[-1]
    assert gh["calls"]() == []


def test_without_gh_the_chat_waits_with_how_to_get_it(
    orch: Orchestrator,
    project: str,
    checks: list[int],
    tree: Path,
    remote: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(hosts, "GH_PLACES", ())
    monkeypatch.setattr(hosts.shutil, "which", lambda name: None)
    lead = at_end(orch, project, ending("pull_request"))
    chat_work(tree)
    run_end(orch, lead)

    question = open_step_decision(orch, lead).question
    assert "the GitHub CLI (`gh`) is not installed" in question
