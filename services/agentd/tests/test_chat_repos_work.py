# ruff: noqa: F811  (the `folder` fixture, imported, is a parameter here)
"""What a chat changed in each repository of its folder (ADR 0024): the code view and the chat
list. A workflow's rules and ends across them: test_chat_repos_steps.py."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from test_chat_repos import chat, commit, folder, new_repo, run_git, turn  # noqa: F401

from agentd import copies, repo_trees
from agentd.models import FileEdit, ToolCall
from agentd.service import Orchestrator, OrchestratorError

pytestmark = pytest.mark.usefixtures("team_chats", "owner_commits")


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
        ("backend", repo_trees.branch_of(lead), "trunk", 1, 2, 0),
        ("frontend", repo_trees.branch_of(lead), "main", 2, 3, 1),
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
    seen = repo_trees.Turn(orch.store, repo_trees.read(orch.store, lead), "web")

    def now() -> dict[str, tuple[Any, ...]]:
        trees = repo_trees.read(orch.store, lead)
        return {tree.name: (tree.changed, tree.edited_by, tree.tests) for tree in trees}

    def ran(command: str, ok: bool) -> None:  # begun, then ended
        seen.saw(ToolCall(id="t", name="Bash", input={"command": command}))
        seen.saw(ToolCall(id="t", ok=ok))

    seen.saw(ToolCall(id="a", name="Edit", edits=[FileEdit("compose.yml")]))
    seen.saw(ToolCall(id="b", name="Edit", edits=[FileEdit("frontend/code.txt")]))
    assert now() == {"backend": (False, None, None), "frontend": (True, "web", None)}
    ran("pnpm test", ok=True)  # in the one it edited
    ran("cd backend && cargo test", ok=False)  # in the one it names
    ran("git status", ok=True)
    assert now() == {"backend": (False, None, False), "frontend": (True, "web", True)}
    seen.saw(ToolCall(id="c", name="Edit", edits=[FileEdit("frontend/code.txt")]))
    assert now()["frontend"] == (True, "web", None)  # not tested since


@pytest.mark.parametrize(
    ("commands", "ok", "backend", "frontend"),
    [
        (["pytest"], True, None, None),  # both were edited: whose tests is not known
        (["npm test"], False, None, None),
        (["cd backend && pytest"], True, True, None),
        (["cd backend", "pytest"], True, True, None),  # a shell that stays where it was
        (["cd backend", "cd ../frontend && pnpm test"], True, None, True),
        (["cd backend", "cd ..", "pytest"], True, None, None),
        (["cd backend && pytest && cd ../frontend && pnpm test"], True, True, True),
        (["cd backend && pytest && cd ../frontend && pnpm test"], False, None, None),
        (["vitest --dir frontend"], False, None, False),
        (["pytest backend/tests"], True, True, None),
        (["cd backend && pytest | tail -5"], True, None, None),  # the outcome is tail's
        (["cd backend && pytest; echo done"], True, None, None),
        (["pytest -k backend"], True, None, None),  # a word, not a folder
    ],
)
def test_a_test_run_counts_only_where_it_is_known_to_run(
    orch: Orchestrator,
    folder: Path,
    commands: list[str],
    ok: bool,
    backend: bool | None,
    frontend: bool | None,
) -> None:
    lead, _ = chat(orch)
    seen = repo_trees.Turn(orch.store, repo_trees.read(orch.store, lead), "web")
    edits = [FileEdit("backend/code.txt"), FileEdit("frontend/code.txt")]
    seen.saw(ToolCall(id="e", name="Edit", edits=edits))
    for command in commands:
        done = ok if command == commands[-1] else True
        seen.saw(ToolCall(id="t", name="Bash", input={"command": command}, ok=done))
    found = {tree.name: tree.tests for tree in repo_trees.read(orch.store, lead)}
    assert found == {"backend": backend, "frontend": frontend}


def test_the_last_agent_to_edit_a_repository_is_told_with_two_at_work(
    orch: Orchestrator, folder: Path
) -> None:
    lead, _ = chat(orch)
    trees = repo_trees.read(orch.store, lead)
    one, two = (repo_trees.Turn(orch.store, trees, name) for name in ("api", "web"))
    edit = ToolCall(id="e", name="Edit", edits=[FileEdit("frontend/code.txt")])
    for turn_of, who in ((one, "api"), (two, "web"), (one, "api")):
        turn_of.saw(edit)
        assert repo_trees.read(orch.store, lead)[1].edited_by == who
    two.saw(ToolCall(id="t", name="Bash", input={"command": "pnpm test"}, ok=True))
    assert repo_trees.read(orch.store, lead)[1].tests is None  # it is api's by now


def test_the_list_says_whether_the_other_files_ever_changed(
    orch: Orchestrator, folder: Path
) -> None:
    lead, _ = chat(orch, "TOUCH frontend/new.txt")
    assert orch.chat_list("my-app")[0]["copy"]["changed"] is False
    turn(orch, lead, "TOUCH notes.txt")
    assert orch.chat_list("my-app")[0]["copy"]["changed"] is True
    orch.apply_chat("my-app", lead.id)
    assert orch.chat_list("my-app")[0]["copy"]["changed"] is True


def test_a_repository_is_merged_once_its_base_has_the_work(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    both = [commit(root / name, "new.txt") for name in ("backend", "frontend")]
    turn(orch, lead, "again")

    def merged() -> dict[str, bool]:
        (view,) = orch.chat_list("my-app")
        return {repo["name"]: repo["merged"] for repo in view["repos"]}

    assert len(both) == 2 and merged() == {"backend": False, "frontend": False}
    run_git(folder / "backend", "merge", "-q", repo_trees.branch_of(lead))
    run_git(
        folder / "frontend", "update-ref", "refs/remotes/origin/main", repo_trees.branch_of(lead)
    )
    orch.mark_chat_done("my-app", lead.id)
    assert merged() == {"backend": True, "frontend": True}
    (root / "backend/more.txt").write_text("x")
    turn(orch, lead, "again")
    assert merged() == {"backend": False, "frontend": True}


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
