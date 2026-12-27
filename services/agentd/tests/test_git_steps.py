# ruff: noqa: F811  (the fixtures of the other tests, imported, are parameters here)
"""The Git steps by automation profile (core/git_steps.py, core/git_deliver.py): commit, push,
pull request, merge. The repositories are real, the remote a bare one, and `gh` a script."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from test_step_blocks import (  # noqa: F401  (fixtures)
    BUILD,
    SHARED,
    agent,
    checks,
    committed,
    flow,
    git,
    identity,
    tree,
)
from test_step_end import gh, remote  # noqa: F401  (fixtures)
from test_step_runner import (  # noqa: F401  (turns are queued and never run)
    current,
    end_turn,
    launched,
    open_step_decision,
    run_of,
    start,
)

from agentd import approvals, record, step_runs, task_workflow
from agentd import git as plumbing
from agentd.core import commands, done_review, git_deliver, git_steps, launcher, step_check, steps
from agentd.models import Ask, RunStatus
from agentd.service import Orchestrator

URL = "https://github.com/example/my-app/pull/7"


@pytest.fixture(autouse=True)
def delivering(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str, str]]:
    """The deliveries that were started, not run: a test runs them with `deliver`."""
    started: list[tuple[str, str, str]] = []
    monkeypatch.setattr(launcher, "launch_deliver", lambda *given: started.append(given) or 1)
    return started


def deliver(orch: Orchestrator, delivering: list[tuple[str, str, str]]) -> None:
    while delivering:
        chat, mode, profile = delivering.pop(0)
        git_deliver.deliver(orch.store, chat, mode, json.loads(profile))


def said(orch: Orchestrator, lead: str, kind: str = record.NOTE) -> list[str]:
    return [e.text for e in record.entries(orch.store, lead)[0] if e.kind == kind]


def profile(orch: Orchestrator, project: str, preset: str = "review", **more: Any) -> None:
    branches = {"merge_branches": more.pop("into")} if "into" in more else {}
    orch.set_automation_profile(project, preset=preset, dials=more, **branches)


def ended(orch: Orchestrator, project: str, action: str = "pull_request") -> str:
    """A chat whose workflow has run to its end, which has nothing to deliver yet."""
    data = {**flow("ending", BUILD, team=SHARED), "end": {"action": action}}
    lead = start(orch, project, data)
    end_turn(orch)
    if action != "none":
        step_check.main(current(orch, lead).id)
    assert run_of(orch, lead).status == step_runs.DONE
    return lead


def turn(orch: Orchestrator, lead: str, text: str = "Make the button blue") -> None:
    orch.send(lead, text)
    end_turn(orch)


# -- commit -----------------------------------------------------------------------------------


def test_each_step_is_committed_with_a_message_from_the_step(
    orch: Orchestrator, project: str, tree: Path
) -> None:
    lead = start(orch, project, flow("two", BUILD, agent("polish"), team=SHARED))
    (tree / "login.py").write_text("x\n")
    (tree / ".agents/tasks/x").mkdir(parents=True)
    (tree / ".agents/tasks/x/plan.md").write_text("no part of the work\n")
    end_turn(orch)

    assert git(tree, "log", "-1", "--format=%s") == "Build the login page (build)"
    assert git(tree, "show", "--format=", "--name-only") == "login.py"
    head = git(tree, "rev-parse", "HEAD")
    assert said(orch, lead) == [
        f"Committed 1 file on `orch/chat` ({head[:12]}): Build the login page (build)"
    ]
    end_turn(orch)  # `polish` changed nothing
    assert git(tree, "rev-parse", "HEAD") == head


def test_you_commit_leaves_the_work_and_tells_the_lead(
    orch: Orchestrator, project: str, tree: Path, delivering: list
) -> None:
    profile(orch, project, "hands-on")
    lead = start(orch, project, flow("two", BUILD, agent("polish"), team=SHARED))
    before = git(tree, "rev-parse", "HEAD")
    (tree / "login.py").write_text("x\n")
    end_turn(orch)

    assert git(tree, "rev-parse", "HEAD") == before
    assert task_workflow.OWNER_COMMITS in task_workflow.brief(orch.store, orch.agent(lead))
    end_turn(orch)
    turn(orch, lead)
    assert git(tree, "rev-parse", "HEAD") == before and delivering == []
    assert task_workflow.OWNER_COMMITS in task_workflow.brief(orch.store, orch.agent(lead))


def test_outside_a_workflow_a_turn_is_committed_as_what_you_asked(
    orch: Orchestrator, project: str, tree: Path
) -> None:
    lead = ended(orch, project, "none")
    (tree / "button.css").write_text("blue\n")
    turn(orch, lead, "\nMake the button blue\nand round")
    assert git(tree, "log", "-1", "--format=%s") == "Make the button blue"


def test_nothing_is_committed_while_a_turn_waits_for_your_approval(
    orch: Orchestrator, project: str, tree: Path
) -> None:
    lead = ended(orch, project, "none")
    before = git(tree, "rev-parse", "HEAD")
    (tree / "button.css").write_text("blue\n")
    orch.send(lead, "Make the button blue")
    request = Ask.of("Bash", {"command": "npm test"})
    asked = approvals.ask(orch.store, orch.agent(lead), request)
    end_turn(orch)
    assert git(tree, "rev-parse", "HEAD") == before

    orch.answer_decision(asked.id, approvals.DENY)
    end_turn(orch)
    assert git(tree, "show", "--format=", "--name-only") == "button.css"


@pytest.mark.parametrize("status", [RunStatus.FAILED, RunStatus.STOPPED])
def test_a_turn_that_did_not_succeed_is_not_committed(
    orch: Orchestrator, project: str, tree: Path, status: RunStatus
) -> None:
    lead = ended(orch, project, "none")
    before = git(tree, "rev-parse", "HEAD")
    (tree / "half.py").write_text("x\n")
    orch.send(lead, "Go on")
    end_turn(orch, status, error="boom")
    assert git(tree, "rev-parse", "HEAD") == before


def test_a_commit_a_hook_refuses_is_an_error_in_the_chat(
    orch: Orchestrator, project: str, tree: Path, repo: Path
) -> None:
    hook = repo / ".git/hooks/pre-commit"
    hook.parent.mkdir(exist_ok=True)
    hook.write_text("#!/bin/sh\necho 'lint: line 3' >&2\nexit 1\n")
    hook.chmod(0o755)
    lead = ended(orch, project, "none")
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)

    [error] = said(orch, lead, record.ERROR)
    assert "could not be committed" in error and "lint: line 3" in error
    assert "still in the worktree" in error


def test_conflicts_and_another_branch_are_never_committed(tree: Path, repo: Path) -> None:
    committed(tree, "shared.txt", "the chat's\n")
    committed(repo, "shared.txt", "the base's\n")
    with pytest.raises(plumbing.GitError, match="has `orch/chat` checked out"):
        plumbing.commit_all(tree, "other", "x")
    with pytest.raises(Exception, match="returned non-zero"):
        git(tree, "merge", "main")
    with pytest.raises(plumbing.GitError, match="is not finished"):
        plumbing.commit_all(tree, "orch/chat", "x")


def test_a_change_of_the_profile_applies_from_the_next_turn(
    orch: Orchestrator, project: str, tree: Path
) -> None:
    lead = ended(orch, project, "none")
    before = git(tree, "rev-parse", "HEAD")
    run = orch.send(lead, "Make it blue")
    profile(orch, project, "hands-on")
    git_steps.note(orch.store, run.id, orch.agent(lead))  # as its runner does when it starts
    profile(orch, project, "review")
    (tree / "button.css").write_text("blue\n")
    end_turn(orch)
    assert git(tree, "rev-parse", "HEAD") == before


# -- push -------------------------------------------------------------------------------------


def test_every_commit_is_pushed_while_the_workflow_runs(
    orch: Orchestrator, project: str, tree: Path, remote: Path, delivering: list
) -> None:
    profile(orch, project, push="commit")
    lead = start(orch, project, flow("two", BUILD, agent("polish"), team=SHARED))
    (tree / "login.py").write_text("x\n")
    end_turn(orch)
    assert [mode for _, mode, _ in delivering] == [git_steps.PUSH]
    deliver(orch, delivering)

    head = git(tree, "rev-parse", "HEAD")
    assert git(remote, "rev-parse", "orch/chat") == head
    assert said(orch, lead)[-1] == f"Pushed `orch/chat` ({head[:12]})."


def test_a_push_that_fails_is_an_error_and_is_tried_again(
    orch: Orchestrator, project: str, tree: Path, remote: Path, delivering: list
) -> None:
    profile(orch, project, push="commit", pull_request="you")
    lead = ended(orch, project)
    deliver(orch, delivering)  # nothing yet
    git(tree, "remote", "set-url", "origin", str(remote.parent / "gone.git"))
    committed(tree, "login.py", "x\n")
    turn(orch, lead)
    deliver(orch, delivering)
    [error] = said(orch, lead, record.ERROR)
    assert "`orch/chat` could not be pushed" in error and error.endswith(git_steps.AGAIN)

    git(tree, "remote", "set-url", "origin", str(remote))
    turn(orch, lead)
    deliver(orch, delivering)
    assert git(remote, "rev-parse", "orch/chat") == git(tree, "rev-parse", "HEAD")


# -- pull request -----------------------------------------------------------------------------


def test_a_chat_done_opens_a_draft_once_and_pushes_what_follows(
    orch: Orchestrator, project: str, tree: Path, remote: Path, gh: dict, delivering: list
) -> None:
    lead = ended(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    deliver(orch, delivering)
    assert [call for call in gh["calls"]() if call.startswith("pr create")][0].endswith(
        " --draft --body-file -"
    )
    assert said(orch, lead)[-1] == (
        f"Opened the draft pull request {URL} of `orch/chat` into `main`."
    )

    gh["open"].write_text(json.dumps([{"url": URL, "isDraft": True, "state": "OPEN"}]))
    calls, lines = len(gh["calls"]()), len(said(orch, lead))
    turn(orch, lead, "What does it do?")  # nothing new: nothing asked, nothing said
    deliver(orch, delivering)
    assert (len(gh["calls"]()), len(said(orch, lead))) == (calls, lines)

    (tree / "login.py").write_text("y\n")
    turn(orch, lead)
    deliver(orch, delivering)
    assert said(orch, lead)[-1] == f"Pushed `orch/chat` to its pull request {URL}."
    assert git(remote, "rev-parse", "orch/chat") == git(tree, "rev-parse", "HEAD")


def test_a_pull_request_you_closed_is_left_alone(
    orch: Orchestrator, project: str, tree: Path, remote: Path, gh: dict, delivering: list
) -> None:
    gh["open"].write_text(json.dumps([{"url": URL, "isDraft": True, "state": "CLOSED"}]))
    lead = ended(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    deliver(orch, delivering)
    assert [call.split()[1] for call in gh["calls"]()] == ["list"]
    assert "orch/chat" not in git(remote, "branch")


@pytest.mark.parametrize("action", ["none", "report"])
def test_a_workflow_that_opens_none_gets_none(
    orch: Orchestrator, project: str, tree: Path, checks: list, delivering: list, action: str
) -> None:
    lead = ended(orch, project, action)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    assert delivering == []


def test_a_chat_that_went_on_is_left_until_it_rests(
    orch: Orchestrator, project: str, tree: Path, remote: Path, gh: dict, delivering: list
) -> None:
    lead = ended(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    orch.send(lead, "One more thing")
    deliver(orch, delivering)
    assert gh["calls"]() == []
    end_turn(orch)
    deliver(orch, delivering)
    assert "Opened the draft" in said(orch, lead)[-1]


def test_ready_when_the_checks_pass(
    orch: Orchestrator,
    project: str,
    tree: Path,
    repo: Path,
    remote: Path,
    gh: dict,
    delivering: list,
) -> None:
    committed(repo, ".agents/config.yaml", "checks: ['test -f fixed']\n")
    git(repo, "push", "-q", "origin", "main")
    profile(orch, project, pull_request="ready")
    lead = ended(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    deliver(orch, delivering)
    [error] = said(orch, lead, record.ERROR)
    assert f"{URL} stays a draft: `test -f fixed` failed (exit 1)" in error

    gh["open"].write_text(json.dumps([{"url": URL, "isDraft": True, "state": "OPEN"}]))
    (tree / "fixed").write_text("x\n")
    turn(orch, lead)
    deliver(orch, delivering)
    assert gh["calls"]()[-1] == f"pr ready {URL}"
    assert said(orch, lead)[-1].startswith("The checks pass: the pull request")


# -- merge ------------------------------------------------------------------------------------


def merging(orch: Orchestrator, project: str, repo: Path, into: list[str], **more: Any) -> None:
    """A project that lets cuadrilla merge; `into`: the owner's list. No remote."""
    committed(repo, ".agents/config.yaml", "checks: ['true']\nallow_merge: true\n")
    dials = {"merge": "listed", "done_means": ["tests"], **more}
    profile(orch, project, into=into, **dials)


def worked(orch: Orchestrator, project: str, tree: Path, delivering: list) -> str:
    lead = ended(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    deliver(orch, delivering)
    return lead


def test_a_listed_branch_is_merged_into_once_the_checks_pass(
    orch: Orchestrator, project: str, tree: Path, repo: Path, delivering: list
) -> None:
    merging(orch, project, repo, ["main"])
    lead = worked(orch, project, tree, delivering)
    assert (repo / "login.py").is_file()
    assert git(repo, "rev-parse", "main") == git(tree, "rev-parse", "HEAD")
    assert said(orch, lead)[-1].startswith("It merged `orch/chat` into `main` (")


@pytest.mark.parametrize("into", [[], ["next"], ["mai*"]])
def test_a_branch_not_on_the_list_is_never_merged_into(
    orch: Orchestrator, project: str, tree: Path, repo: Path, delivering: list, into: list[str]
) -> None:
    if into == ["mai*"]:
        with pytest.raises(Exception, match="without patterns"):
            merging(orch, project, repo, into)
        return
    merging(orch, project, repo, into)
    before = git(repo, "rev-parse", "main")
    worked(orch, project, tree, delivering)
    assert git(repo, "rev-parse", "main") == before


def test_a_branch_taken_off_the_list_while_the_checks_run_is_not_merged_into(
    orch: Orchestrator,
    project: str,
    tree: Path,
    repo: Path,
    delivering: list,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    merging(orch, project, repo, ["main"])
    before = git(repo, "rev-parse", "main")

    def meanwhile(*_: Any) -> None:
        orch.set_automation_profile(project, merge_branches=[])

    monkeypatch.setattr(commands, "run_one", meanwhile)
    lead = worked(orch, project, tree, delivering)
    assert git(repo, "rev-parse", "main") == before
    assert (
        "is not one of the branches your automation profile" in (said(orch, lead, record.ERROR)[-1])
    )


@pytest.mark.parametrize("state", ["passed", "failed", "error"])
def test_the_review_is_made_before_a_merge_and_holds_it(
    orch: Orchestrator,
    project: str,
    tree: Path,
    repo: Path,
    delivering: list,
    monkeypatch: pytest.MonkeyPatch,
    state: str,
) -> None:
    merging(orch, project, repo, ["main"], done_means=["tests", "review"])
    note = None if state == "passed" else "The review asks for changes"
    monkeypatch.setattr(done_review, "check", lambda *_: (state, note))
    before = git(repo, "rev-parse", "main")
    lead = worked(orch, project, tree, delivering)
    assert (git(repo, "rev-parse", "main") != before) is (state == "passed")
    if note:
        assert said(orch, lead, record.ERROR) == [f"{note}. Not merged."]


def test_a_merge_needs_the_owners_ok_when_done_means_it(
    orch: Orchestrator, project: str, tree: Path, repo: Path, delivering: list
) -> None:
    merging(orch, project, repo, ["main"], done_means=["tests", "owner"])
    before = git(repo, "rev-parse", "main")
    lead = worked(orch, project, tree, delivering)
    assert git(repo, "rev-parse", "main") == before
    assert said(orch, lead)[-1] == (
        "Did not merge `orch/chat`: done also means your OK, which it does not have."
    )


def test_a_check_that_nothing_can_make_holds_the_merge(
    orch: Orchestrator, project: str, tree: Path, repo: Path, delivering: list
) -> None:
    merging(orch, project, repo, ["main"])
    committed(repo, ".agents/config.yaml", "allow_merge: true\n")
    before = git(repo, "rev-parse", "main")
    lead = worked(orch, project, tree, delivering)
    assert git(repo, "rev-parse", "main") == before
    assert "the project names no checks" in said(orch, lead, record.ERROR)[-1]


def test_failing_checks_merge_nothing_and_are_not_run_again_on_the_same_commits(
    orch: Orchestrator, project: str, tree: Path, repo: Path, delivering: list
) -> None:
    merging(orch, project, repo, ["main"])
    committed(repo, ".agents/config.yaml", "checks: ['false']\nallow_merge: true\n")
    before = git(repo, "rev-parse", "main")
    lead = worked(orch, project, tree, delivering)
    assert git(repo, "rev-parse", "main") == before
    assert "`false` failed (exit 1)" in said(orch, lead, record.ERROR)[-1]
    turn(orch, lead, "Why?")
    deliver(orch, delivering)
    assert len(said(orch, lead, record.ERROR)) == 1


@pytest.mark.parametrize("listed", [None, ["next"]])
def test_a_workflows_end_merges_only_into_a_listed_branch(
    orch: Orchestrator, project: str, checks: list, tree: Path, repo: Path, listed: list | None
) -> None:
    if listed is None:  # Review never merges
        committed(repo, ".agents/config.yaml", "allow_merge: true\n")
    else:
        merging(orch, project, repo, listed)
    data = {**flow("ending", BUILD, team=SHARED), "end": {"action": "merge"}}
    lead = start(orch, project, data)
    (tree / "login.py").write_text("x\n")
    end_turn(orch)
    before = git(repo, "rev-parse", "main")
    step_check.main(current(orch, lead).id)
    assert git(repo, "rev-parse", "main") == before
    asked = open_step_decision(orch, lead)
    assert "your automation profile" in asked.question or "never merges" in asked.question
    assert asked.options == [steps.TRY_END, steps.STOP]


def test_a_workflows_end_leaves_the_pull_request_to_you(
    orch: Orchestrator, project: str, checks: list, tree: Path, remote: Path, gh: dict
) -> None:
    profile(orch, project, pull_request="you")
    data = {**flow("ending", BUILD, team=SHARED), "end": {"action": "pull_request"}}
    lead = start(orch, project, data)
    (tree / "login.py").write_text("x\n")
    end_turn(orch)
    step_check.main(current(orch, lead).id)
    assert said(orch, lead)[-1].endswith("The pull request of `orch/chat` is yours to open.")
    assert gh["calls"]() == [] and "orch/chat" not in git(remote, "branch")


# -- what must not go wrong -------------------------------------------------------------------


def test_a_new_file_that_may_hold_a_secret_is_left_out(
    orch: Orchestrator, project: str, tree: Path
) -> None:
    lead = ended(orch, project, "none")
    (tree / ".env").write_text("TOKEN=x\n")
    (tree / "login.py").write_text("x\n")
    git(tree, "add", "-A")  # an agent staged it
    turn(orch, lead)
    assert git(tree, "show", "--format=", "--name-only") == "login.py"
    assert said(orch, lead)[-1] == "Left `.env` out of the commit: it may hold a secret."


def test_a_chat_without_a_worktree_never_commits_in_your_checkout(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    lead = ended(orch, project, "none")
    before = git(repo, "rev-parse", "HEAD")
    (repo / "yours.txt").write_text("x\n")
    turn(orch, lead)
    assert git(repo, "rev-parse", "HEAD") == before
    assert "yours.txt" in git(repo, "status", "--porcelain")


def test_a_commit_made_during_a_delivery_is_delivered_next(
    orch: Orchestrator,
    project: str,
    tree: Path,
    remote: Path,
    gh: dict,
    delivering: list,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    create = git_deliver.hosts.new_pull_request

    def slow(*args: Any, **more: Any) -> str:
        committed(tree, "meanwhile.py", "x\n")
        return create(*args, **more)

    monkeypatch.setattr(git_deliver.hosts, "new_pull_request", slow)
    lead = worked(orch, project, tree, delivering)
    gh["open"].write_text(json.dumps([{"url": URL, "isDraft": True, "state": "OPEN"}]))
    turn(orch, lead, "Thanks")
    deliver(orch, delivering)
    assert git(remote, "rev-parse", "orch/chat") == git(tree, "rev-parse", "HEAD")


def test_new_work_after_a_merged_pull_request_opens_another(
    orch: Orchestrator, project: str, tree: Path, remote: Path, gh: dict, delivering: list
) -> None:
    gh["open"].write_text(json.dumps([{"url": URL, "isDraft": False, "state": "MERGED"}]))
    lead = worked(orch, project, tree, delivering)
    assert said(orch, lead)[-1].startswith("Opened the draft pull request")


def test_work_not_committed_keeps_the_pull_request_a_draft(
    orch: Orchestrator,
    project: str,
    tree: Path,
    repo: Path,
    remote: Path,
    gh: dict,
    delivering: list,
) -> None:
    committed(repo, ".agents/config.yaml", "checks: ['true']\n")
    git(repo, "push", "-q", "origin", "main")
    profile(orch, project, pull_request="ready", commit="you")
    lead = ended(orch, project)
    committed(tree, "login.py", "x\n")
    (tree / "left.py").write_text("x\n")
    turn(orch, lead)
    deliver(orch, delivering)
    assert "changes that are not committed" in said(orch, lead, record.ERROR)[-1]
    assert not any(call.startswith("pr ready") for call in gh["calls"]())


def test_a_chat_that_works_again_is_not_merged(
    orch: Orchestrator,
    project: str,
    tree: Path,
    repo: Path,
    delivering: list,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    merging(orch, project, repo, ["main"])
    before = git(repo, "rev-parse", "main")
    monkeypatch.setattr(
        commands,
        "run_one",
        lambda *_: orch.send(orch.chat_list(project)[0]["id"], "More") and None,
    )
    lead = worked(orch, project, tree, delivering)
    assert git(repo, "rev-parse", "main") == before
    assert said(orch, lead, record.ERROR) == []


def test_what_nobody_foresaw_is_an_error_in_the_chat(
    orch: Orchestrator,
    project: str,
    tree: Path,
    remote: Path,
    gh: dict,
    delivering: list,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken(*_: Any) -> None:
        raise KeyError("isDraft")

    monkeypatch.setattr(git_deliver.hosts, "last_pull_request", broken)
    lead = worked(orch, project, tree, delivering)
    assert "the Git steps stopped" in said(orch, lead, record.ERROR)[-1]
