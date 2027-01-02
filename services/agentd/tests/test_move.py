# ruff: noqa: F811  (the fixtures of the other tests, imported, are parameters here)
"""Move work between branches (core/move.py, #783): merge, rebase and cherry-pick, on a branch that is
checked out nowhere, in the owner's checkout and in a chat's worktree, with and without a conflict.
The repositories are real."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from test_chat_repos import commit, folder  # noqa: F401  (fixtures)
from test_chat_repos_steps import workspace
from test_git_steps import delivering, ended, said, turn  # noqa: F401  (fixtures)
from test_step_blocks import checks, committed, git, identity, tree  # noqa: F401  (fixtures)
from test_step_runner import end_turn, launched, queued  # noqa: F401  (fixtures)

from agentd import branch_flow, devserver, hosts, owner
from agentd import git as plumbing
from agentd.core import git_steps
from agentd.errors import OrchestratorError
from agentd.models import RunStatus
from agentd.service import Orchestrator
from agentd.web.app import app

ORIGIN = {"Origin": "http://localhost"}
CONFLICT = "both.txt"


@pytest.fixture
def branched(repo: Path) -> Path:
    """The owner's checkout, on `main`. `fix` has two commits of its own, one.txt and two.txt, and
    `release` one, notes.txt. `clash` and `release` both changed both.txt."""
    committed(repo, CONFLICT, "start\n")
    git(repo, "branch", "release")
    git(repo, "switch", "-qc", "clash")
    committed(repo, "before.txt", "x\n")
    committed(repo, CONFLICT, "clash's\n")
    git(repo, "switch", "-qc", "fix", "main")
    committed(repo, "one.txt", "1\n")
    committed(repo, "two.txt", "2\n")
    git(repo, "switch", "-q", "release")
    committed(repo, "notes.txt", "x\n")
    committed(repo, CONFLICT, "release's\n")
    git(repo, "switch", "-q", "main")
    return repo


def plan(orch: Orchestrator, *args: Any, **more: Any) -> dict[str, Any]:
    [row] = orch.move_plan("demo", *args, **more)["repos"]
    return row


def go(orch: Orchestrator, *args: Any, **more: Any) -> dict[str, Any]:
    """Does it for what the plan showed."""
    row = plan(orch, *args, **more)
    seen = [{key: row[key] for key in ("name", "tip", "head")}]
    [done] = orch.move("demo", *args, seen, **more)["moved"]
    return done


def subjects(repo: Path, branch: str, *flags: str) -> list[str]:
    return git(repo, "log", "--format=%s", *flags, branch).splitlines()


def state(repo: Path) -> tuple[str, str, str]:
    """All that an action which only looks, or is refused, leaves as it was."""
    refs = git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/")
    return refs, git(repo, "status", "--porcelain"), git(repo, "branch", "--show-current")


# -- on a branch that is checked out nowhere ------------------------------------------------------


def test_a_branch_is_merged_into_one_that_is_checked_out_nowhere(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    before = state(branched)
    row = plan(orch, "merge", "fix", "release")
    assert [each["subject"] for each in row["commits"]] == ["one.txt", "two.txt"]
    assert (row["count"], row["where"], row["ahead"], row["blocked"]) == (2, "branch", False, None)
    assert state(branched) == before

    done = go(orch, "merge", "fix", "release")
    assert done == {
        "name": None,
        "branch": "release",
        "commit": git(branched, "rev-parse", "release"),
        "files": [],
        "chat": None,
    }
    assert subjects(branched, "release", "-1") == ["Merge branch 'fix' into release"]
    assert git(branched, "show", "release:one.txt") == "1"
    assert git(branched, "rev-parse", "release^2") == git(branched, "rev-parse", "fix")
    assert state(branched)[1:] == before[1:]
    assert "has all of `fix` already" in plan(orch, "merge", "fix", "release")["blocked"]


def test_one_with_nothing_of_its_own_only_moves_on(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    git(branched, "branch", "old", "main")
    assert plan(orch, "merge", "fix", "old")["ahead"] is True
    go(orch, "merge", "fix", "old")
    assert git(branched, "rev-parse", "old") == git(branched, "rev-parse", "fix")


def test_a_branch_is_rebased_onto_another(orch: Orchestrator, project: str, branched: Path) -> None:
    env = ("-c", "user.name=Ada")
    git(branched, "switch", "-q", "fix")
    (branched / "three.txt").write_text("3\n")
    git(branched, "add", "-A")
    git(branched, *env, "commit", "-qm", "Third\n\nIts body.\n", "--author=Ada <ada@example.com>",
        "--date=2020-02-03T04:05:06+0100")  # fmt: skip
    git(branched, "switch", "-q", "main")
    go(orch, "rebase", "fix", "release")
    assert subjects(branched, "fix")[:4] == ["Third", "two.txt", "one.txt", CONFLICT]
    assert git(branched, "rev-parse", "fix~3") == git(branched, "rev-parse", "release")
    about = git(branched, "log", "-1", "--format=%an|%ae|%ad|%B", "--date=iso", "fix")
    assert about == "Ada|ada@example.com|2020-02-03 04:05:06 +0100|Third\n\nIts body."
    assert "is on `release` already" in plan(orch, "rebase", "fix", "release")["blocked"]


def test_what_the_other_branch_has_already_is_not_made_again(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    first = git(branched, "rev-parse", "fix~1")
    go(orch, "cherry-pick", None, "release", commits=[first])
    assert subjects(branched, "release", "-1") == ["one.txt"]
    row = plan(orch, "rebase", "fix", "release")
    assert [each["subject"] for each in row["commits"]] == ["two.txt"]
    again = plan(orch, "cherry-pick", None, "release", commits=[first])
    assert "has those changes already" in again["blocked"]


def test_chosen_commits_are_picked_in_the_order_they_were_made(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    two, one = git(branched, "rev-list", "--max-count=2", "fix").splitlines()
    done = go(orch, "cherry-pick", "fix", "release", commits=[two, one])
    assert subjects(branched, "release", "-2") == ["two.txt", "one.txt"]
    assert done["commit"] == git(branched, "rev-parse", "release")
    # And all that the branch has, when none is chosen.
    git(branched, "branch", "other", "main")
    go(orch, "cherry-pick", "fix", "other")
    assert subjects(branched, "other", "-2") == ["two.txt", "one.txt"]


def test_a_branch_brings_its_own_commits_and_not_the_work_branchs(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    git(branched, "branch", "old", "main")
    committed(branched, "of-main.txt", "x\n")
    git(branched, "switch", "-qc", "late")
    committed(branched, "of-late.txt", "x\n")
    git(branched, "switch", "-q", "main")
    row = plan(orch, "cherry-pick", "late", "old")
    assert [each["subject"] for each in row["commits"]] == ["of-late.txt"]
    row = plan(orch, "cherry-pick", "main", "old")
    assert [each["subject"] for each in row["commits"]] == ["of-main.txt"]
    git(branched, "branch", "same", "main")
    assert "no commit of its own" in plan(orch, "cherry-pick", "same", "old")["blocked"]


def test_a_merge_or_an_unknown_commit_is_not_picked(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    go(orch, "merge", "fix", "release")
    merged = git(branched, "rev-parse", "release")
    said_ = plan(orch, "cherry-pick", None, "main", commits=[merged])["blocked"]
    assert "is a merge: pick the commits it brought" in said_
    assert (
        "no commit `0000000`"
        in plan(orch, "cherry-pick", None, "main", commits=["0" * 40])["blocked"]
    )


# -- in the owner's checkout ------------------------------------------------------------------------


def test_the_checkout_follows_and_keeps_what_is_not_committed(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    (branched / "mine.txt").write_text("not committed\n")
    (branched / CONFLICT).write_text("not committed\n")
    assert plan(orch, "merge", "fix", "main")["where"] == "checkout"
    go(orch, "merge", "fix", "main")
    assert (branched / "one.txt").read_text() == "1\n"
    assert (branched / CONFLICT).read_text() == "not committed\n"
    assert (branched / "mine.txt").exists()
    # A file in the way refuses it, with nothing changed.
    before = state(branched)
    with pytest.raises(OrchestratorError, match="overwritten"):
        go(orch, "merge", "release", "main")
    assert state(branched) == before


def test_a_rebase_of_the_branch_checked_out_needs_a_clean_checkout(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    git(branched, "switch", "-q", "fix")
    (branched / "one.txt").write_text("changed\n")
    assert "`one.txt` is not committed" in plan(orch, "rebase", "fix", "release")["blocked"]
    git(branched, "restore", "one.txt")
    (branched / "new.txt").write_text("git doesn't know it\n")
    go(orch, "rebase", "fix", "release")
    assert (branched / "notes.txt").exists() and (branched / "new.txt").exists()
    assert git(branched, "status", "--porcelain") == "?? new.txt"


def test_a_conflict_is_said_first_and_starts_in_the_checkout(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    before = state(branched)
    row = plan(orch, "merge", "clash", "release")
    assert (row["files"], row["where"], row["blocked"]) == ([CONFLICT], "switch", None)
    assert state(branched) == before

    done = go(orch, "merge", "clash", "release")
    assert (done["files"], done["commit"], done["chat"]) == ([CONFLICT], None, None)
    assert git(branched, "branch", "--show-current") == "release"
    assert plumbing.unfinished(branched) == ("merge", git(branched, "rev-parse", "clash"))
    said_ = plan(orch, "merge", "fix", "release")["blocked"]
    assert said_ == "a merge on `release` is not finished: finish or abort it first"
    (branched / CONFLICT).write_text("both\n")
    git(branched, "add", "-A")
    git(branched, "commit", "-q", "--no-edit")
    assert subjects(branched, "release", "-1") == ["Merge branch 'clash' into release"]


def test_a_rebase_and_a_cherry_pick_stop_at_the_commit_that_conflicts(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    clash = git(branched, "rev-parse", "clash")
    done = go(orch, "rebase", "clash", "release")
    assert done["files"] == [CONFLICT]
    assert plumbing.unfinished(branched) == ("rebase", clash)
    # Its branch isn't free to move meanwhile, though git lists none as checked out.
    blocked = plan(orch, "merge", "fix", "clash")["blocked"]
    assert blocked == "a rebase on `clash` is not finished: finish or abort it first"
    git(branched, "rebase", "--abort")
    assert git(branched, "rev-parse", "clash") == clash

    done = go(orch, "cherry-pick", "clash", "release")
    assert done["files"] == [CONFLICT]
    assert plumbing.unfinished(branched) == ("cherry-pick", clash)
    assert subjects(branched, "release", "-1") == ["before.txt"]
    git(branched, "cherry-pick", "--abort")
    assert subjects(branched, "release", "-1") == [CONFLICT]


def test_a_pick_stops_at_its_conflict_and_not_at_a_commit_that_changes_nothing(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    clash, before = git(branched, "rev-list", "--max-count=2", "clash").splitlines()
    go(orch, "cherry-pick", None, "release", commits=[before])
    assert plan(orch, "cherry-pick", None, "release", commits=[before, clash])["files"] == [
        CONFLICT
    ]
    done = go(orch, "cherry-pick", None, "release", commits=[before, clash])
    assert done["files"] == [CONFLICT]
    assert plumbing.unfinished(branched) == ("cherry-pick", clash)


def test_a_conflict_is_refused_where_aborting_could_lose_work(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    (branched / CONFLICT).write_text("mine\n")
    blocked = plan(orch, "merge", "clash", "release")["blocked"]
    assert "`both.txt` is not committed in your checkout" in blocked
    git(branched, "restore", CONFLICT)
    git(branched, "worktree", "add", "-q", str(branched.parent / "other"), "release")
    row = plan(orch, "merge", "clash", "release")
    assert row["where"] == "worktree" and "in another worktree" in row["blocked"]
    go(orch, "merge", "fix", "release")  # one that fits is made there
    assert (branched.parent / "other" / "one.txt").exists()


# -- in a chat's worktree --------------------------------------------------------------------------


@pytest.fixture
def chat(orch: Orchestrator, project: str, tree: Path, branched: Path) -> str:
    """A chat at rest, on `orch/chat` in a worktree of its own, with a commit."""
    lead = ended(orch, project, "none")
    owner_of_tree = git_steps.tree_of(orch.store, orch.agent(lead))
    assert owner_of_tree is not None
    orch.store.add_agent(replace(owner_of_tree, project=project, parent_id=lead))
    git(tree, "reset", "-q", "--hard", "main")
    committed(tree, "login.py", "ours\n")
    return lead


def test_a_chats_branch_goes_into_any_other_and_any_other_into_it(
    orch: Orchestrator, project: str, chat: str, tree: Path, branched: Path
) -> None:
    go(orch, "merge", "orch/chat", "release")
    assert git(branched, "show", "release:login.py") == "ours"
    row = plan(orch, "merge", "fix", "orch/chat")
    assert (row["where"], row["chat"]) == ("chat", chat)
    go(orch, "merge", "fix", "orch/chat")
    assert (tree / "one.txt").exists() and git(tree, "status", "--porcelain") == ""
    assert said(orch, chat)[-1].startswith("You merged `fix` into `orch/chat` (")


def test_a_commit_is_picked_from_one_chats_worktree_into_anothers(
    orch: Orchestrator, project: str, chat: str, tree: Path, branched: Path
) -> None:
    other = branched.parent / "other-tree"
    git(branched, "worktree", "add", "-q", "-b", "orch/other", str(other), "main")
    orch.store.add_agent(
        replace(orch.agent("host"), id="b", name="b", cwd=str(other), branch="orch/other")
    )
    picked = git(tree, "rev-parse", "HEAD")
    go(orch, "cherry-pick", "orch/chat", "orch/other", commits=[picked])
    assert (other / "login.py").read_text() == "ours\n"


def test_a_rebased_chat_says_where_it_still_lands(
    orch: Orchestrator, project: str, chat: str, tree: Path
) -> None:
    assert plan(orch, "rebase", "orch/chat", "release")["lands"] == "main"
    go(orch, "rebase", "orch/chat", "release")
    assert (tree / "notes.txt").exists() and (tree / "login.py").exists()


def test_a_worktree_in_use_is_refused_and_says_by_whom(
    orch: Orchestrator, project: str, chat: str, tree: Path, branched: Path
) -> None:
    before = git(tree, "rev-parse", "HEAD")
    row = plan(orch, "merge", "fix", "orch/chat")
    orch.send(chat, "Go on")
    blocked = plan(orch, "merge", "fix", "orch/chat")["blocked"]
    name = orch.agent(chat).name
    assert blocked is not None and blocked.startswith(f"{name} is working on `orch/chat`, in the")
    seen = [{key: row[key] for key in ("name", "tip", "head")}]
    with pytest.raises(OrchestratorError, match="is working on `orch/chat`"):
        orch.move(project, "merge", "fix", "orch/chat", seen)
    assert git(tree, "rev-parse", "HEAD") == before
    # What it has committed can go elsewhere meanwhile: that worktree isn't touched.
    assert plan(orch, "merge", "orch/chat", "release")["blocked"] is None
    end_turn(orch)
    assert plan(orch, "merge", "fix", "orch/chat")["blocked"] is None


@pytest.mark.parametrize("action", ["merge", "rebase", "cherry-pick"])
def test_the_chat_waits_until_its_conflict_is_over(
    orch: Orchestrator, project: str, chat: str, tree: Path, branched: Path, action: str
) -> None:
    committed(tree, CONFLICT, "the chat's\n")
    ends = ("orch/chat", "release") if action == "rebase" else ("release", "orch/chat")
    done = go(orch, action, *ends)
    assert (done["files"], done["chat"]) == ([CONFLICT], chat)
    assert "stopped at a conflict in `both.txt`" in said(orch, chat)[-1]
    [shown] = orch.land_options(project, chat)["repos"]
    assert shown["merging"] is True and f"a {action} on `orch/chat`" in shown["merge"]

    # Nothing of it is committed after a turn, markers and all.
    head = git(tree, "rev-parse", "HEAD")
    end_turn_of(orch, chat)
    assert git(tree, "rev-parse", "HEAD") == head and plumbing.unmerged(tree) == [CONFLICT]
    assert f"A {action} is not finished" in said(orch, chat)[-1]

    # An agent may resolve it, and is told which side is whose.
    agent = orch.resolve_conflicts(project, chat)["agent"]
    [asked] = [run.prompt for run in orch.store.active_runs(agent)]
    first = "the other branch's" if action == "rebase" else "this chat's"
    assert f"Between `<<<<<<<` and `=======` is {first} side" in asked
    end_turn(orch)
    git(tree, action, "--abort")
    assert orch.merge_over(project, chat) == {"merging": False}


def end_turn_of(orch: Orchestrator, chat: str) -> None:
    orch.send(chat, "What is left?")
    end_turn(orch, RunStatus.DONE)


# -- what refuses it --------------------------------------------------------------------------------


def test_a_protected_branch_is_refused_but_can_go_elsewhere(
    orch: Orchestrator, project: str, branched: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    committed(branched, ".agents/config.yaml", "protected_branches: ['rel*']\n")
    assert "`protected_branches` in main" in plan(orch, "merge", "fix", "release")["blocked"]
    assert plan(orch, "merge", "release", "fix")["blocked"] is None
    bare = branched.parent / "origin.git"
    git(branched.parent, "init", "-q", "--bare", "-b", "main", str(bare))
    git(branched, "remote", "add", "origin", str(bare))
    git(branched, "push", "-q", "origin", "main")
    assert plan(orch, "merge", "release", "fix")["blocked"] is None  # its host can't say
    monkeypatch.setattr(hosts, "protected", lambda *_: True)
    assert "protected on its host" in plan(orch, "merge", "release", "fix")["blocked"]


def test_a_branch_that_moved_since_you_looked_is_refused(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    row = plan(orch, "merge", "fix", "main")
    seen = [{key: row[key] for key in ("name", "tip", "head")}]
    committed(branched, "late.txt", "x\n")
    with pytest.raises(OrchestratorError, match="`main` has moved since you looked"):
        orch.move(project, "merge", "fix", "main", seen)
    assert subjects(branched, "main", "-1") == ["late.txt"]


def test_what_is_asked_for_is_checked(orch: Orchestrator, project: str, branched: Path) -> None:
    for args, why in [
        (("squash", "fix", "main"), "an action is one of"),
        (("merge", "fix", "fix"), "another branch than `fix` itself"),
        (("merge", "--all", "main"), "not a branch's name"),
        (("cherry-pick", None, "main"), "name the commits to pick"),
        (("cherry-pick", None, "main", None, ["fix"]), "by its whole id"),
    ]:
        with pytest.raises(OrchestratorError, match=why):
            orch.move_plan(project, *args)
    assert plan(orch, "merge", "gone", "main")["blocked"] == "there is no branch `gone`"


def test_a_rebase_says_what_the_remote_has(
    orch: Orchestrator, project: str, branched: Path
) -> None:
    bare = branched.parent / "origin.git"
    git(branched.parent, "init", "-q", "--bare", str(bare))
    git(branched, "remote", "add", "origin", str(bare))
    git(branched, "push", "-q", "origin", "release")
    assert plan(orch, "rebase", "fix", "release")["pushed"] is False
    git(branched, "push", "-q", "origin", "fix")
    assert plan(orch, "rebase", "fix", "release")["pushed"] is True


# -- several repositories, and the routes ----------------------------------------------------------


def test_it_is_done_in_every_repository_or_in_none(orch: Orchestrator, folder: Path) -> None:
    front, back = folder / "frontend", folder / "backend"
    git(back, "branch", "-m", "trunk", "main")
    for each in (front, back):
        git(each, "switch", "-qc", "develop")
        commit(each, "a.txt")
        git(each, "switch", "-q", "main")
    git(front, "branch", "alone")
    assert [row["name"] for row in orch.move_plan("my-app", "merge", "alone", "main")["repos"]] == [
        "frontend"
    ]
    rows = orch.move_plan("my-app", "merge", "develop", "main")["repos"]
    seen = [{key: row[key] for key in ("name", "tip", "head")} for row in rows]
    commit(back, "late.txt")
    with pytest.raises(OrchestratorError, match="`main` in `backend` has moved"):
        orch.move("my-app", "merge", "develop", "main", seen)
    assert not (front / "a.txt").exists()
    rows = orch.move_plan("my-app", "merge", "develop", "main")["repos"]
    seen = [{key: row[key] for key in ("name", "tip", "head")} for row in rows]
    done = orch.move("my-app", "merge", "develop", "main", seen)["moved"]
    assert [each["name"] for each in done] == ["backend", "frontend"]
    assert (front / "a.txt").exists() and (back / "a.txt").exists()


def test_the_branches_to_pick_from(
    orch: Orchestrator, folder: Path, team_chats: str, checks: list[int], launched: list[int]
) -> None:
    git(folder / "backend", "branch", "develop")
    git(folder / "backend", "branch", "a-fix")
    git(folder / "backend", "branch", "main")
    branch_flow.choose(orch.store, "my-app", "backend", {"work_branch": "develop"})
    lead = orch.start_chat("my-app", "Export", provider="fake", workflow="team")["chat"]["id"]
    workspace(orch, lead)
    [back] = [each for each in orch.branches("my-app")["repos"] if each["name"] == "backend"]
    *ours, chats = back["branches"]
    assert [(each["name"], each["is"]) for each in ours] == [
        ("develop", "work"),
        ("a-fix", None),
        ("trunk", None),
        ("main", "release"),
    ]
    assert (chats["is"], chats["chat"]) == ("chat", lead)


def test_only_the_owner_moves_work(
    orch: Orchestrator, project: str, branched: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = TestClient(app, base_url="http://localhost")
    at = f"/api/projects/{project}"
    monkeypatch.setenv(owner.ENV, "secret")
    asked = {"action": "merge", "source": "fix", "target": "release"}
    assert client.get(f"{at}/branches").json()["repos"][0]["name"] is None
    [row] = client.post(f"{at}/move/plan", json=asked, headers=ORIGIN).json()["repos"]
    body = asked | {"repos": [row]}
    refused = client.post(f"{at}/move", json=body, headers=ORIGIN)
    assert refused.status_code == 400 and "only the owner" in refused.json()["error"]
    done = client.post(f"{at}/move", json=body, headers=ORIGIN | {owner.HEADER: "secret"})
    assert done.json()["moved"][0]["branch"] == "release"
    monkeypatch.delenv(owner.ENV)
    monkeypatch.setenv(devserver.TURN_ENV, "1")
    with pytest.raises(OrchestratorError, match="only the owner"):
        orch.move(project, "merge", "fix", "release", [row])
