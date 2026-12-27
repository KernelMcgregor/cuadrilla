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
    write,
)

from agentd import hosts, step_runs, task_workflow, workflows
from agentd.core import launcher, step_check, step_end, steps
from agentd.errors import OrchestratorError
from agentd.service import Orchestrator


@pytest.fixture(autouse=True)
def may_merge(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch) -> None:
    """The owner's profile lets cuadrilla merge into `main`, and what it does after the end
    (core/git_deliver.py, tests/test_git_steps.py) is not started."""
    orch.set_automation_profile(project, dials={"merge": "listed"}, merge_branches=["main"])
    monkeypatch.setattr(launcher, "launch_deliver", lambda *given: 1)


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
    fake["protected"] = tmp_path / "gh-protected"  # what `gh api` says; none: it fails
    fake["protected"].write_text("false\n")
    script = folder / "gh"
    script.write_text(
        "#!/bin/sh\n"
        f'echo "$@" >> {fake["log"]}\n'
        'if [ "$2" = list ]; then cat ' + str(fake["open"]) + "; exit 0; fi\n"
        f'if [ "$1" = api ]; then cat {fake["protected"]} || exit 1; exit 0; fi\n'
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
        ({**ending("merge"), "team": {}}, "for its end: it delivers the chat's one worktree"),
        ({**ending("pull_request"), "team": {}}, "for its end: it delivers the chat's one"),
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
    assert " --draft " in created  # the Review preset's
    body = gh["body"].read_text()
    assert "## Steps" in body and "Its conditions held: `allowed_paths: ['src/**']`" in body
    assert "1 file changed against `main`, 1 lines added and 0 removed." in body
    assert notes(orch, lead)[-1].endswith(
        "it opened the draft pull request https://github.com/example/my-app/pull/7 of `orch/chat`"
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


# -- merging ----------------------------------------------------------------------------------


def allow(repo: Path, settings: str = "allow_merge: true\n") -> None:
    committed(repo, ".agents/config.yaml", settings)


def test_an_allowed_merge_moves_the_base_on_to_the_checked_commit(
    orch: Orchestrator, project: str, checks: list[int], tree: Path, repo: Path
) -> None:
    lead = at_end(orch, project, ending("merge", when={"max_changed_lines": 1}))
    chat_work(tree)
    allow(repo)  # the base moved on since the chat's branch left it
    committed(repo, "upstream.txt", "x\n" * 50)  # not the chat's: no line of it counts
    run_end(orch, lead)

    assert run_of(orch, lead).status == step_runs.DONE
    head = git(tree, "rev-parse", "HEAD")
    assert git(repo, "rev-parse", "main") == head
    assert (repo / "src/login.py").is_file()  # the checkout of main moved on with it
    assert git(tree, "log", "-1", "--format=%s") == "Merge main into orch/chat"
    assert notes(orch, lead)[-1].endswith(f"it merged `orch/chat` into `main` ({head[:12]}).")
    assert state(orch, project, lead) == "in_review"


@pytest.mark.parametrize(
    ("settings", "why"),
    [
        ("checks: [make test]\n", "this project does not let a workflow merge without you"),
        ("allow_merge: true\nprotected_branches: [main]\n", "`main` is a protected branch of the"),
        ("allow_merge: true\nprotected_branches: ['ma*']\n", "`main` is a protected branch of the"),
    ],
)
def test_a_merge_without_permission_or_into_a_protected_branch_waits(
    orch: Orchestrator,
    project: str,
    checks: list[int],
    tree: Path,
    repo: Path,
    settings: str,
    why: str,
) -> None:
    lead = at_end(orch, project, ending("merge"))
    chat_work(tree)
    allow(repo, settings)
    before = git(repo, "rev-parse", "main")
    run_end(orch, lead)

    asked = open_step_decision(orch, lead)
    assert why in asked.question
    assert asked.options == [steps.TRY_END, steps.STOP]
    assert git(repo, "rev-parse", "main") == before


def test_the_permission_counts_only_on_the_default_branch(
    orch: Orchestrator, project: str, checks: list[int], tree: Path, repo: Path
) -> None:
    lead = at_end(orch, project, ending("merge"))
    chat_work(tree)
    allow(tree)  # the chat's own edit grants nothing
    run_end(orch, lead)
    assert "does not let a workflow merge without you" in open_step_decision(orch, lead).question


def test_a_rule_that_fails_on_the_merged_commit_merges_nothing(
    orch: Orchestrator, project: str, checks: list[int], tree: Path, repo: Path
) -> None:
    lead = at_end(orch, project, ending("merge", when={"max_changed_lines": 1}))
    committed(tree, "src/login.py", "a\nb\nc\n")
    allow(repo)
    before = git(repo, "rev-parse", "main")
    run_end(orch, lead)

    assert "3 lines changed against `main`, more than 1" in open_step_decision(orch, lead).question
    assert git(repo, "rev-parse", "main") == before


def test_a_base_that_conflicts_waits_on_you(
    orch: Orchestrator, project: str, checks: list[int], tree: Path, repo: Path
) -> None:
    lead = at_end(orch, project, ending("merge"))
    committed(tree, "shared.txt", "the chat's\n")
    allow(repo)
    committed(repo, "shared.txt", "the base's\n")
    run_end(orch, lead)

    question = open_step_decision(orch, lead).question
    assert "`main` moved on and conflicts with the chat's branch in shared.txt" in question
    assert git(tree, "status", "--porcelain") == ""  # the merge was undone


def test_a_branch_merged_already_is_not_merged_twice(
    orch: Orchestrator, project: str, checks: list[int], tree: Path, repo: Path
) -> None:
    lead = at_end(orch, project, ending("merge"))
    chat_work(tree)
    allow(repo)
    git(repo, "merge", "-q", "--no-edit", "orch/chat")  # as a first try that died had
    before = git(repo, "rev-parse", "main")
    run_end(orch, lead)

    assert "`main` has the chat's branch `orch/chat` already" in notes(orch, lead)[-1]
    assert git(repo, "rev-parse", "main") == before


def remote_allowed(repo: Path) -> None:
    allow(repo)
    git(repo, "push", "-q", "origin", "main")


def test_with_a_remote_the_merge_is_pushed_when_the_host_allows_it(
    orch: Orchestrator,
    project: str,
    checks: list[int],
    tree: Path,
    repo: Path,
    remote: Path,
    gh: dict,
) -> None:
    lead = at_end(orch, project, ending("merge"))
    chat_work(tree)
    remote_allowed(repo)
    run_end(orch, lead)

    assert run_of(orch, lead).status == step_runs.DONE
    assert git(remote, "rev-parse", "main") == git(tree, "rev-parse", "HEAD")
    assert gh["calls"]() == ["api repos/{owner}/{repo}/branches/main --jq .protected"]


@pytest.mark.parametrize(
    ("host", "why"),
    [
        ("true\n", "`main` is a protected branch on the host"),
        (None, "the host cannot say whether `main` is protected"),
    ],
)
def test_a_branch_the_host_protects_or_cannot_tell_about_is_not_merged(
    orch: Orchestrator,
    project: str,
    checks: list[int],
    tree: Path,
    repo: Path,
    remote: Path,
    gh: dict,
    host: str | None,
    why: str,
) -> None:
    if host is None:
        gh["protected"].unlink()
    else:
        gh["protected"].write_text(host)
    lead = at_end(orch, project, ending("merge"))
    chat_work(tree)
    remote_allowed(repo)
    before = git(remote, "rev-parse", "main")
    run_end(orch, lead)

    assert why in open_step_decision(orch, lead).question
    assert git(remote, "rev-parse", "main") == before


def test_the_settings_say_what_merging_needs() -> None:
    found = workflows.parse_repo_settings(
        "allow_merge: true\nprotected_branches: [main, release/*]\n", "x"
    )
    assert found.allow_merge and found.protected_branches == ["main", "release/*"]
    assert workflows.parse_repo_settings("", "x").allow_merge is False
    with pytest.raises(workflows.WorkflowError, match="allow_merge: must be true or false"):
        workflows.parse_repo_settings("allow_merge: yes please\n", "x")
    with pytest.raises(workflows.WorkflowError, match="protected_branches: must be a list"):
        workflows.parse_repo_settings("protected_branches: main\n", "x")


# -- a trial ----------------------------------------------------------------------------------


def trial(orch: Orchestrator, project: str, data: dict[str, Any]) -> str:
    """A chat the workflow editor started to try `data`, at its end."""
    write(orch, project, data)
    started = orch.start_chat(project, "Fix the login", workflow=data["name"], trial=True)
    lead = started["chat"]["id"]
    assert started["chat"]["title"] == "Trial: Fix the login"
    end_turn(orch)
    assert current(orch, lead).step == "end"
    return lead


@pytest.mark.parametrize("action", ["merge", "pull_request"])
def test_a_trial_checks_the_rules_and_delivers_nothing(
    orch: Orchestrator,
    project: str,
    checks: list[int],
    tree: Path,
    repo: Path,
    remote: Path,
    gh: dict,
    action: str,
) -> None:
    lead = trial(orch, project, ending(action, when={"allowed_paths": ["src/**"]}))
    chat_work(tree)
    remote_allowed(repo)
    before = git(remote, "rev-parse", "main")
    run_end(orch, lead)

    assert run_of(orch, lead).trial
    assert run_of(orch, lead).status == step_runs.DONE
    assert git(remote, "rev-parse", "main") == before
    assert git(repo, "rev-parse", "main") != git(tree, "rev-parse", "HEAD")
    assert "orch/chat" not in git(remote, "branch", "--list")
    assert gh["calls"]() == []  # no pull request, and not even a look at the host
    would = "merged" if action == "merge" else "opened a pull request of"
    assert f"would have {would} `orch/chat` into `main`" in notes(orch, lead)[-1]
    assert "Nothing was merged, pushed or opened" in notes(orch, lead)[-1]


def test_a_trial_whose_rules_fail_waits_as_any_run(
    orch: Orchestrator, project: str, checks: list[int], tree: Path, repo: Path
) -> None:
    lead = trial(orch, project, ending("merge", when={"allowed_paths": ["docs/**"]}))
    chat_work(tree)
    allow(repo)
    before = git(repo, "rev-parse", "main")
    run_end(orch, lead)

    assert "src/login.py" in open_step_decision(orch, lead).question
    assert git(repo, "rev-parse", "main") == before


def test_a_trial_that_ends_in_a_report_writes_it(
    orch: Orchestrator, project: str, checks: list[int], tree: Path
) -> None:
    lead = trial(orch, project, ending("report"))
    run_end(orch, lead)
    assert run_of(orch, lead).status == step_runs.DONE
    assert "its report is in" in notes(orch, lead)[-1]


def test_an_ordinary_run_is_no_trial(orch: Orchestrator, project: str, tree: Path) -> None:
    lead = at_end(orch, project, ending("report"))
    assert not run_of(orch, lead).trial
    assert not orch.in_trial(lead)
