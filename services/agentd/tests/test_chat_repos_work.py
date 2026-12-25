# ruff: noqa: F811  (the `folder` fixture, imported, is a parameter here)
"""What a chat changed in each repository of its folder (ADR 0024): the code view and the chat
list. A workflow's rules and ends across them: test_chat_repos_steps.py."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from test_chat_repos import chat, commit, folder, new_repo, run_git, turn  # noqa: F401

from agentd import copies, repo_trees
from agentd.service import Orchestrator, OrchestratorError

pytestmark = pytest.mark.usefixtures("team_chats")


def work(root: Path) -> None:
    commit(root / "backend", "api.txt", "a\nb\n")
    (root / "frontend/code.txt").write_text("two\nthree\n")
    (root / "frontend/new.txt").write_text("n\n")
    (root / "compose.yml").write_text("more\n")


# -- the code view -----------------------------------------------------------------------------


def test_the_changes_name_the_repository_of_each_file(orch: Orchestrator, folder: Path) -> None:
    lead, root = chat(orch)
    new_repo(folder / "app")
    turn(orch, lead, "again")  # a third, which the chat leaves alone
    work(root)

    found = orch.code_changes(lead.id)

    assert [(row["path"], row["status"]) for row in found["files"]] == [
        ("compose.yml", "M"),
        ("backend/api.txt", "A"),
        ("frontend/code.txt", "M"),
        ("frontend/new.txt", "A"),
    ]
    assert found["total"] == 4 and not found["truncated"]
    keys = ("name", "branch", "base", "files", "added", "removed")
    assert [tuple(repo[key] for key in keys) for repo in found["repos"]] == [
        ("backend", f"orch/{lead.id}", "trunk", 1, 2, 0),
        ("frontend", f"orch/{lead.id}", "main", 2, 3, 1),
    ]


def test_a_file_is_read_patched_and_reverted_in_its_repository(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    work(root)

    patch = orch.code_patch(lead.id, "frontend/code.txt")
    assert patch["path"] == "frontend/code.txt" and "+three" in patch["patch"]
    assert "+more" in orch.code_patch(lead.id, "compose.yml")["patch"]
    assert orch.code_file(lead.id, "backend/api.txt")["content"] == "a\nb\n"

    kept = orch.revert_file(lead.id, "frontend/code.txt")
    assert (root / "frontend/code.txt").read_text() == "one\n"
    assert orch.revert_file(lead.id, "frontend/code.txt", kept["snapshot"])["path"] == (
        "frontend/code.txt"
    )
    assert (root / "frontend/code.txt").read_text() == "two\nthree\n"
    with pytest.raises(OrchestratorError, match="undoes a file of the chat's copy"):
        orch.revert_file(lead.id, "compose.yml")

    files = orch.code_tree(lead.id)["files"]
    assert {"compose.yml", "backend/api.txt", "backend/code.txt", "frontend/new.txt"} <= set(files)
    assert not any(".git/" in path or path.endswith("/") for path in files)


@pytest.mark.parametrize(
    "path", ["frontend/../backend/code.txt", "frontend/.git", "frontend/.git/config", "frontend"]
)
def test_no_path_leaves_its_repository(orch: Orchestrator, folder: Path, path: str) -> None:
    lead, _ = chat(orch)
    with pytest.raises(OrchestratorError):
        orch.code_file(lead.id, path)


def test_a_repository_swapped_for_another_is_not_read(orch: Orchestrator, folder: Path) -> None:
    lead, root = chat(orch)
    (root / "frontend/.git").write_text((root / "backend/.git").read_text())
    with pytest.raises(OrchestratorError, match="not a worktree"):
        orch.code_file(lead.id, "frontend/code.txt")
    commit(root / "backend", "api.txt")  # and hides nothing of the others
    found = orch.code_changes(lead.id)
    assert [row["path"] for row in found["files"]] == ["backend/api.txt"]
    assert found["unreadable"] == ["frontend"]
    assert "backend/code.txt" in orch.code_tree(lead.id)["files"]


def test_a_revert_is_counted_at_once(orch: Orchestrator, folder: Path) -> None:
    lead, _ = chat(orch, "TOUCH frontend/new.txt")
    assert [repo["name"] for repo in orch.chat_list("my-app")[0]["repos"]] == ["frontend"]
    orch.revert_file(lead.id, "frontend/new.txt")
    assert orch.chat_list("my-app")[0]["repos"] == []


def test_the_commits_are_those_of_each_repository(orch: Orchestrator, folder: Path) -> None:
    lead, root = chat(orch)
    commit(root / "backend", "api.txt")
    commit(root / "frontend", "page.txt")

    found = orch.code_commits(lead.id)

    assert {(c["repo"], c["subject"], c["files"][0]) for c in found["commits"]} == {
        ("backend", "api.txt", "backend/api.txt"),
        ("frontend", "page.txt", "frontend/page.txt"),
    }
    assert found["total"] == 2
    assert [(r["name"], r["total"], r["upstream"]) for r in found["repos"]] == [
        ("backend", 1, None),
        ("frontend", 1, None),
    ]


def test_the_chat_lists_the_repositories_it_changed(orch: Orchestrator, folder: Path) -> None:
    lead, root = chat(orch)

    def repos() -> list[tuple[Any, ...]]:
        (view,) = orch.chat_list("my-app")
        return [(r["name"], r["base"], r["added"], r["removed"]) for r in view["repos"]]

    assert repos() == []
    commit(root / "backend", "api.txt", "a\nb\n")
    turn(orch, lead, "TOUCH frontend/new.txt")
    assert repos() == [("backend", "trunk", 2, 0), ("frontend", "main", 1, 0)]
    (agent,) = orch.overview("my-app")
    assert [(repo["name"], repo["changed"], repo["added"]) for repo in agent["repos"]] == [
        ("backend", True, 2),
        ("frontend", True, 1),
    ]


def test_an_edit_makes_its_repository_the_chats_at_once(orch: Orchestrator, folder: Path) -> None:
    lead, _ = chat(orch)
    trees = repo_trees.read(orch.store, lead)
    repo_trees.mark_changed(orch.store, trees, "compose.yml")
    repo_trees.mark_changed(orch.store, trees, "frontend/code.txt")
    now = {tree.name: tree.changed for tree in repo_trees.read(orch.store, lead)}
    assert now == {"backend": False, "frontend": True}


def test_the_loose_files_are_kept_out_of_the_repositories_snapshots(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    copy = copies.of("my-app", lead.id, lead.cwd)
    before = copies.fingerprint(copy)
    commit(root / "backend", "api.txt")
    assert copies.fingerprint(copy) == before


# -- starting from a branch of one of them ----------------------------------------------------------


def test_a_chat_starts_from_a_branch_of_one_repository(orch: Orchestrator, folder: Path) -> None:
    run_git(folder / "frontend", "checkout", "-q", "-b", "fix/login")
    commit(folder / "frontend", "login.txt")
    run_git(folder / "frontend", "checkout", "-q", "main")

    started = orch.start_chat(
        "my-app", "go on", provider="fake", workflow="team", branch="fix/login", repo="frontend"
    )
    lead = orch.agent(started["chat"]["id"])
    assert orch.wait([lead.id], timeout=60)[0]

    assert (Path(lead.cwd) / "frontend/login.txt").exists()
    trees = {tree.name: tree for tree in repo_trees.read(orch.store, lead)}
    assert (trees["frontend"].base_ref, trees["backend"].base_ref) == ("fix/login", "trunk")
    assert not any(repo_trees.touched(tree) for tree in trees.values())


def test_an_agent_starts_from_a_commit_of_one_repository(orch: Orchestrator, folder: Path) -> None:
    head = commit(folder / "backend", "api.txt")
    lead, _ = orch.spawn(
        "my-app",
        "Review it",
        name="review-7",
        role="lead",
        base=head,
        repo="backend",
        worktree=True,
        provider="fake",
    )
    assert orch.wait([lead.id], timeout=60)[0]
    assert (Path(lead.cwd) / "backend/api.txt").exists()


@pytest.mark.parametrize(
    ("options", "why"),
    [
        ({"branch": "main"}, "not a Git repository"),
        ({"branch": "gone", "repo": "frontend"}, "frontend has no branch 'gone'"),
        ({"branch": "main~0", "repo": "frontend"}, "frontend has no branch 'main~0'"),
        ({"branch": "main", "repo": "app"}, "holds no repository 'app'"),
        ({"repo": "frontend"}, "name one"),
    ],
)
def test_a_branch_to_start_from_is_checked_first(
    orch: Orchestrator, folder: Path, options: dict[str, str], why: str
) -> None:
    with pytest.raises(OrchestratorError, match=why):
        orch.start_chat("my-app", "hello", **options)
    assert orch.store.list_agents("my-app") == []
