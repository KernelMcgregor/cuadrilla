"""Folders with several repositories (ADR 0019): the ones one level down are found, each with its
branch, as VS Code finds them."""

from __future__ import annotations

import subprocess
from dataclasses import replace
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from agentd import git
from agentd.core import folders
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app


def init(path: Path, branch: str = "main") -> Path:
    subprocess.run(["git", "init", "-q", "-b", branch, str(path)], check=True)
    return path


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    path = tmp_path / "my-app"
    init(path / "frontend")
    init(path / "backend", "feat/auth")
    (path / "docs").mkdir()
    (path / "notes.txt").write_text("n")
    return path


@pytest.fixture(autouse=True)
def fresh(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(folders, "REPOS_KEPT", 0.0)


def test_only_the_repositories_one_level_down_are_found(folder: Path) -> None:
    init(folder / "node_modules")
    init(folder / "docs" / "deep")

    assert [path.name for path in git.repositories_in(folder)] == ["backend", "frontend"]
    assert git.repositories_in(folder / "gone") == []


def test_a_broken_entry_hides_no_repository(folder: Path) -> None:
    (folder / "loop").symlink_to("loop")
    (folder / "broken").mkdir()
    (folder / "broken" / ".git").write_bytes(bytes(8))

    names = [path.name for path in git.repositories_in(folder)]
    assert names == ["backend", "broken", "frontend"]
    assert git.head_branch(folder / "broken") is None


def test_a_reftables_branch_is_read(tmp_path: Path) -> None:
    made = subprocess.run(
        ["git", "init", "-q", "--ref-format=reftable", "-b", "trunk", str(tmp_path / "new")],
        capture_output=True,
    )
    if made.returncode:
        pytest.skip("this git has no reftable")
    assert git.head_branch(tmp_path / "new") == "trunk"


def test_the_branch_is_read_as_git_says_it(folder: Path, tmp_path: Path) -> None:
    front = folder / "frontend"
    who = ("-c", "user.name=a", "-c", "user.email=a@localhost")
    git.git(front, *who, "commit", "-q", "--allow-empty", "-m", "one")
    git.git(front, "worktree", "add", "-q", "-b", "fix/login", str(folder / "tree"))

    assert git.head_branch(folder / "backend") == "feat/auth"  # no commit yet
    assert git.head_branch(folder / "tree") == "fix/login"  # its .git is a file
    git.git(front, "checkout", "-q", "--detach")
    assert git.head_branch(front) is None
    assert git.head_branch(folder / "docs") is None


def test_the_state_lists_a_projects_repositories(orch: Orchestrator, folder: Path) -> None:
    project = orch.add_project(str(folder))
    assert not project.git and "2 Git repositories: backend, frontend" in (
        orch.project_note(project) or ""
    )
    client = TestClient(app, base_url="http://localhost")

    def repos() -> list[tuple[str, str | None]]:
        (listed,) = client.get("/api/state").json()["projects"]
        assert all(Path(repo["path"]).name == repo["name"] for repo in listed["repos"])
        return [(repo["name"], repo["branch"]) for repo in listed["repos"]]

    assert repos() == [("backend", "feat/auth"), ("frontend", "main")]
    init(folder / "app")  # cloned in later: there without registering anything
    assert [name for name, _ in repos()] == ["app", "backend", "frontend"]


def test_a_folder_in_a_repository_is_that_repository_alone(
    orch: Orchestrator, tmp_path: Path
) -> None:
    root = init(tmp_path / "my-app", "trunk")
    init(root / "vendored")
    project = orch.add_project(str(root))

    (repo,) = orch.project_repositories(project)
    assert (repo["name"], repo["branch"]) == ("my-app", "trunk")


def test_what_was_found_is_kept_for_a_moment(
    orch: Orchestrator, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(folders, "REPOS_KEPT", 60.0)
    project = orch.add_project(str(folder))
    assert len(orch.project_repositories(project)) == 2
    init(folder / "app")
    assert len(orch.project_repositories(project)) == 2
    # Not across Initialize Git: the folder is then one repository.
    (repo,) = orch.project_repositories(replace(project, base_branch="main"))
    assert repo["name"] == "my-app"


def test_a_plain_folder_has_none(orch: Orchestrator, tmp_path: Path) -> None:
    (tmp_path / "sales").mkdir()
    assert orch.project_repositories(orch.add_project(str(tmp_path / "sales"))) == []


def test_a_folder_that_cant_be_read_says_so(orch: Orchestrator, folder: Path) -> None:
    project = orch.add_project(str(folder))
    client = TestClient(app, base_url="http://localhost")

    def refused() -> bool:
        (listed,) = client.get("/api/state").json()["projects"]
        return listed["refused"]

    assert refused() is False
    assert git.refused(folder / "gone") is False  # nothing there is no refusal
    folder.chmod(0)
    try:
        if not git.refused(folder):
            pytest.skip("this user may read everything")
        assert refused() is True
        note = orch.project_note(project) or ""
        assert "can't be read" in note and "no Git" not in note
        with pytest.raises(OrchestratorError, match="can't be read"):
            orch.initialize_git("my-app")
    finally:
        folder.chmod(0o755)
    assert refused() is False


def test_initialize_git_is_refused_and_names_them(orch: Orchestrator, folder: Path) -> None:
    orch.add_project(str(folder))
    with pytest.raises(OrchestratorError, match="repositories already: backend, frontend"):
        orch.initialize_git("my-app")
    assert not (folder / ".git").exists()


def test_an_agent_is_told_which_repositories_the_folder_holds(
    orch: Orchestrator, folder: Path
) -> None:
    orch.add_project(str(folder))
    lead = orch.start_chat("my-app", "hello", provider="fake")["chat"]["id"]
    text = folders.context(orch.agent(lead), orch.project("my-app"))
    assert "it holds 2: `backend`, `frontend`" in text and "has no Git" not in text
