# ruff: noqa: F811  (the fixtures of the other tests, imported, are parameters here)
"""Conflicts (core/conflicts.py, #736): the base is merged into a chat's branch in its worktree and
left unfinished, an agent may resolve it, and the chat waits meanwhile. The repositories are real."""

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

from agentd import devserver, owner, record
from agentd import git as plumbing
from agentd.core import git_steps, lifecycle
from agentd.errors import OrchestratorError
from agentd.models import RunStatus
from agentd.service import Orchestrator
from agentd.web.app import app

ORIGIN = {"Origin": "http://localhost"}


@pytest.fixture
def chat(orch: Orchestrator, project: str, tree: Path, repo: Path) -> str:
    """A chat whose `login.py` conflicts with main's; `logout.py` does not."""
    lead = ended(orch, project, "none")
    owner_of_tree = git_steps.tree_of(orch.store, orch.agent(lead))
    assert owner_of_tree is not None
    if orch.store.get_agent(owner_of_tree.id) is None:  # the fixture's is stored nowhere
        orch.store.add_agent(replace(owner_of_tree, project=project))
    committed(tree, "login.py", "ours\n")
    committed(repo, "login.py", "theirs\n")
    committed(repo, "logout.py", "x\n")
    return lead


def seen(orch: Orchestrator, project: str, chat: str) -> list[dict[str, Any]]:
    repos = orch.land_options(project, chat)["repos"]
    return [{key: each[key] for key in ("name", "base", "tip", "head")} for each in repos]


def start(orch: Orchestrator, project: str, chat: str) -> list[dict[str, Any]]:
    return orch.start_merge(project, chat, seen(orch, project, chat))["merging"]


def finish(tree: Path) -> None:
    git(tree, "add", "-A")
    git(tree, "commit", "-q", "--no-edit", "--cleanup=strip")


# -- the merge -------------------------------------------------------------------------------


def test_land_names_what_conflicts_and_the_merge_starts_in_the_chats_worktree(
    orch: Orchestrator, project: str, chat: str, tree: Path, repo: Path
) -> None:
    [shown] = orch.land_options(project, chat)["repos"]
    assert shown["conflicts"] == ["login.py"] and shown["merging"] is False
    ours, theirs = git(tree, "rev-parse", "HEAD"), git(repo, "rev-parse", "HEAD")

    assert start(orch, project, chat) == [{"name": None, "base": "main", "files": ["login.py"]}]
    assert git(tree, "rev-parse", "MERGE_HEAD") == theirs
    assert git(tree, "rev-parse", "HEAD") == ours
    assert git(tree, "show", ":2:login.py") == "ours"
    assert git(tree, "show", ":3:login.py") == "theirs"
    assert git(repo, "status", "--porcelain") == ""
    assert said(orch, chat)[-1] == (
        "`main` changed the same lines as `orch/chat` in `login.py`. Resolve them in Conflicts."
    )

    [shown] = orch.land_options(project, chat)["repos"]
    assert shown["merging"] is True and "is not finished" in shown["merge"]
    with pytest.raises(OrchestratorError, match="is not finished"):
        orch.land(
            project, chat, "merge", [{"name": None, "base": "main", "tip": theirs, "head": ours}]
        )
    with pytest.raises(OrchestratorError, match="is not finished"):
        orch.start_merge(
            project, chat, [{"name": None, "base": "main", "tip": theirs, "head": ours}]
        )


def test_once_it_is_finished_the_work_lands(
    orch: Orchestrator, project: str, chat: str, tree: Path, repo: Path
) -> None:
    start(orch, project, chat)
    (tree / "login.py").write_text("both\n")
    finish(tree)
    assert git(tree, "log", "-1", "--format=%B") == "Merge branch 'main' into orch/chat"
    assert orch.merge_over(project, chat) == {"merging": False}
    orch.land(project, chat, "merge", seen(orch, project, chat))
    assert (repo / "login.py").read_text() == "both\n"


def test_work_that_is_not_committed_refuses_the_merge(
    orch: Orchestrator, project: str, chat: str, tree: Path
) -> None:
    (tree / "notes.txt").write_text("mine\n")
    with pytest.raises(OrchestratorError, match=r"`notes\.txt` is not committed"):
        start(orch, project, chat)
    assert git(tree, "status", "--porcelain") == "?? notes.txt"


def test_a_branch_that_moved_since_you_looked_refuses_it(
    orch: Orchestrator, project: str, chat: str, tree: Path, repo: Path
) -> None:
    before = seen(orch, project, chat)
    committed(repo, "more.py", "x\n")
    with pytest.raises(OrchestratorError, match="has moved since you looked"):
        orch.start_merge(project, chat, before)
    before = seen(orch, project, chat)
    committed(tree, "more-of-mine.py", "x\n")
    with pytest.raises(OrchestratorError, match="commits you haven't seen"):
        orch.start_merge(project, chat, before)


def test_without_a_conflict_there_is_nothing_to_resolve(
    orch: Orchestrator, project: str, chat: str, tree: Path
) -> None:
    git(tree, "rm", "-q", "login.py")
    git(tree, "commit", "-qm", "not that")
    committed(tree, "other.py", "x\n")
    [shown] = orch.land_options(project, chat)["repos"]
    assert shown["conflicts"] == []
    with pytest.raises(OrchestratorError, match="nothing conflicts"):
        start(orch, project, chat)


def test_a_chat_at_work_refuses_it(orch: Orchestrator, project: str, chat: str) -> None:
    before = seen(orch, project, chat)
    orch.send(chat, "go on")
    with pytest.raises(OrchestratorError, match="at work"):
        orch.start_merge(project, chat, before)


def test_a_merge_that_fails_in_one_repository_is_undone_in_the_others(
    orch: Orchestrator, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = ended(orch, "my-app", "none")
    _, root = workspace(orch, lead)
    for name in ("backend", "frontend"):
        commit(root / name, "api.txt", "ours\n")
        commit(folder / name, "api.txt", "theirs\n")
    before, begin, begun = seen(orch, "my-app", lead), plumbing.begin_merge, []

    def once(*given: Any) -> list[str]:
        if begun:
            raise plumbing.GitError("no answer")
        begun.append(given)
        return begin(*given)

    monkeypatch.setattr(plumbing, "begin_merge", once)
    with pytest.raises(OrchestratorError, match="no answer"):
        orch.start_merge("my-app", lead, before)
    for name in ("backend", "frontend"):
        assert git(root / name, "status", "--porcelain") == ""


def test_a_push_does_not_need_the_merge_to_be_tried(
    orch: Orchestrator, project: str, tree: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = ended(orch, project, "none")
    committed(tree, "login.py", "ours\n")

    def fails(*given: Any) -> Any:
        raise plumbing.GitError("an old git")

    monkeypatch.setattr(plumbing, "merged_tree", fails)
    [shown] = orch.land_options(project, lead)["repos"]
    assert (shown["merge"], shown["push"]) == ("an old git", None)


def test_only_the_repositories_that_conflict_are_merged(orch: Orchestrator, folder: Path) -> None:
    lead = ended(orch, "my-app", "none")
    _, root = workspace(orch, lead)
    commit(root / "backend", "api.txt", "ours\n")
    commit(root / "frontend", "page.txt", "ours\n")
    commit(folder / "backend", "api.txt", "theirs\n")

    before = seen(orch, "my-app", lead)
    assert start(orch, "my-app", lead) == [
        {"name": "backend", "base": "trunk", "files": ["api.txt"]}
    ]
    assert git(root / "frontend", "status", "--porcelain") == ""
    git(root / "backend", "merge", "--abort")

    # One that can't be merged now leaves the other as it was.
    commit(folder / "frontend", "page.txt", "theirs\n")
    (root / "frontend/new.txt").write_text("x\n")
    before = seen(orch, "my-app", lead)
    with pytest.raises(OrchestratorError, match=r"`new\.txt` in frontend is not committed"):
        orch.start_merge("my-app", lead, before)
    assert git(root / "backend", "status", "--porcelain") == ""


# -- the chat meanwhile ------------------------------------------------------------------------


def test_nothing_is_committed_or_checked_while_it_is_unfinished(
    orch: Orchestrator, project: str, chat: str, tree: Path, delivering: list
) -> None:
    start(orch, project, chat)
    head = git(tree, "rev-parse", "HEAD")
    delivering.clear()
    turn(orch, chat, "What conflicts?")
    assert git(tree, "rev-parse", "HEAD") == head and delivering == []
    assert "nothing is checked or committed" in said(orch, chat)[-1]
    assert said(orch, chat, record.ERROR) == []

    (tree / "login.py").write_text("both\n")
    finish(tree)
    orch.merge_over(project, chat)
    before = said(orch, chat)
    turn(orch, chat, "Go on")
    assert not [text for text in said(orch, chat)[len(before) :] if "not finished" in text]


def test_the_chat_moves_on_once_every_merge_is_over(
    orch: Orchestrator, project: str, chat: str, tree: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    start(orch, project, chat)
    moved: list[str] = []
    monkeypatch.setattr(lifecycle, "came_to_rest", lambda store, lead, launch: moved.append(lead))
    assert orch.merge_over(project, chat) == {"merging": True} and moved == []
    git(tree, "merge", "--abort")
    assert orch.merge_over(project, chat) == {"merging": False} and moved == [chat]


# -- an agent resolves them -------------------------------------------------------------------


def test_an_agent_gets_both_sides_the_purpose_and_the_bases_commits(
    orch: Orchestrator, project: str, chat: str, tree: Path
) -> None:
    start(orch, project, chat)
    found = orch.resolve_conflicts(project, chat)
    assert found is not None and found["working"] is True and found["failed"] is None
    assert found["files"] == [{"repo": None, "path": "login.py"}]
    agent, run = orch.agent(found["agent"]), queued(orch)
    assert (agent.cwd, agent.parent_id, agent.owns_worktree) == (str(tree), chat, False)
    assert run.agent_id == agent.id
    for text in (
        "- `login.py`",
        "> Build the login page",
        "logout.py",
        ":2:",
        ":3:",
        "Do not stage",
    ):
        assert text in run.prompt
    with pytest.raises(OrchestratorError, match="at work"):
        orch.resolve_conflicts(project, chat)

    (tree / "login.py").write_text("both\n")
    end_turn(orch)
    assert orch.store.active_runs() == []  # the lead isn't woken
    assert git(tree, "rev-parse", "--verify", "MERGE_HEAD")
    assert said(orch, chat)[-1].startswith("The agent resolved the conflicts: review them")
    after = orch.resolution(project, chat)
    assert after is not None and after["working"] is False and after["failed"] is None

    again = orch.resolve_conflicts(project, chat)  # the same agent, asked again
    assert again is not None and again["agent"] == agent.id
    end_turn(orch)
    finish(tree)
    orch.merge_over(project, chat)
    assert orch.resolution(project, chat) is None


def test_what_the_agent_left_or_failed_at_is_said(
    orch: Orchestrator, project: str, chat: str
) -> None:
    start(orch, project, chat)
    orch.resolve_conflicts(project, chat)
    end_turn(orch)
    assert "left a conflict in `login.py`" in said(orch, chat)[-1]
    orch.resolve_conflicts(project, chat)
    end_turn(orch, RunStatus.FAILED, "no credit")
    assert "did not finish resolving" in said(orch, chat, record.ERROR)[-1]
    found = orch.resolution(project, chat)
    assert found is not None and found["failed"] == "no credit"


def test_a_merge_that_ends_while_the_agent_works_commits_nothing_of_it(
    orch: Orchestrator, project: str, chat: str, tree: Path
) -> None:
    start(orch, project, chat)
    orch.resolve_conflicts(project, chat)
    git(tree, "merge", "--abort")
    assert orch.merge_over(project, chat) == {"merging": False}
    head = git(tree, "rev-parse", "HEAD")
    (tree / "login.py").write_text("<<<<<<< half\n")
    end_turn(orch)
    assert git(tree, "rev-parse", "HEAD") == head
    assert "ended while an agent was resolving it" in said(orch, chat, record.ERROR)[-1]
    assert orch.resolution(project, chat) is None


def test_without_a_merge_there_is_nothing_for_an_agent(
    orch: Orchestrator, project: str, chat: str
) -> None:
    with pytest.raises(OrchestratorError, match="no conflict is left"):
        orch.resolve_conflicts(project, chat)


# -- who may ------------------------------------------------------------------------------------


def test_only_the_owner_may(
    orch: Orchestrator, project: str, chat: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = TestClient(app, base_url="http://localhost")
    at = f"/api/projects/{project}/chats/{chat}"
    repos = seen(orch, project, chat)
    monkeypatch.setenv(owner.ENV, "secret")
    for path in ("merge", "conflicts", "merge-over"):
        refused = client.post(f"{at}/{path}", json={"repos": repos}, headers=ORIGIN)
        assert refused.status_code == 400 and "only the owner" in refused.json()["error"]
    mine = ORIGIN | {owner.HEADER: "secret"}
    done = client.post(f"{at}/merge", json={"repos": repos}, headers=mine)
    assert done.json()["merging"][0]["files"] == ["login.py"]
    assert client.get(f"{at}/conflicts").json() == {"resolution": None}
    assert client.post(f"{at}/conflicts", json={}, headers=mine).json()["resolution"]["working"]
    monkeypatch.delenv(owner.ENV)
    monkeypatch.setenv(devserver.TURN_ENV, "1")
    with pytest.raises(OrchestratorError, match="only the owner"):
        orch.merge_over(project, chat)
