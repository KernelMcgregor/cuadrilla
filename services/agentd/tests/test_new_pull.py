# ruff: noqa: F811  (the fixtures of the other tests, imported, are parameters here)
"""New pull request (core/new_pull.py): between any two branches, in each repository picked, with no
chat. The repositories are real, their remotes bare ones, and `gh` and `glab` scripts."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from test_chat_repos import commit, folder, run_git  # noqa: F401  (fixtures)
from test_chat_titles import Claude, Cli, use
from test_hosts import GITHUB_PR, GITLAB_MR, cli  # noqa: F401  (fixtures)

from agentd import branch_flow, devserver, hosts, owner
from agentd.core import new_pull, quick_ask
from agentd.errors import OrchestratorError
from agentd.service import Orchestrator
from agentd.web.app import app

ORIGIN = {"Origin": "http://localhost"}
PATH = "/api/projects/my-app/new-pull-request"


@pytest.fixture
def repos(folder: Path, tmp_path: Path, cli: dict[str, Any]) -> Path:
    """`frontend` and `backend` on main and develop, both pushed: develop is two commits ahead in
    frontend, and even in backend. Checked out: develop."""
    run_git(folder / "backend", "branch", "-m", "trunk", "main")
    for name in ("frontend", "backend"):
        repo, bare = folder / name, tmp_path / "remotes" / f"{name}.git"
        run_git(tmp_path, "init", "-q", "--bare", "-b", "main", str(bare))
        run_git(repo, "remote", "add", "origin", str(bare))
        run_git(repo, "push", "-q", "origin", "main")
        run_git(repo, "remote", "set-head", "origin", "main")
        run_git(repo, "switch", "-q", "-c", "develop")
        if name == "frontend":
            commit(repo, "export.ts")
            commit(repo, "banner.ts")
        run_git(repo, "push", "-q", "origin", "develop")
    cli["answer"]("gh", "pr list", "[]")
    cli["answer"]("gh", "pr create", GITHUB_PR)
    return folder


def rows(orch: Orchestrator, *args: Any, **more: Any) -> dict[str, dict[str, Any]]:
    return {row["name"]: row for row in orch.new_pull_options("my-app", *args, **more)["repos"]}


def created(cli: dict[str, Any], name: str = "gh") -> list[list[str]]:
    return [call for call in cli["calls"](name) if call[1] == "create"]


# -- what it would bring ----------------------------------------------------------------------


def test_it_starts_from_the_branch_checked_out_into_the_default_one(
    orch: Orchestrator, repos: Path
) -> None:
    run_git(repos / "backend", "branch", "orch/chat")
    run_git(repos / "backend", "branch", "zebra")
    found = orch.new_pull_options("my-app")
    assert (found["head"], found["base"]) == ("develop", "main")
    assert found["branches"] == ["develop", "main", "zebra", "orch/chat"]
    assert found["bases"] == ["develop", "main"]  # one that is only here can't be merged into
    assert found["unfetched"] == []


def test_it_starts_by_the_branch_flow(orch: Orchestrator, repos: Path) -> None:
    for name in ("frontend", "backend"):
        branch_flow.choose(orch.store, "my-app", name, {"work_branch": "develop"})
    found = orch.new_pull_options("my-app")
    assert (found["head"], found["base"]) == ("develop", "main")
    assert all(row["release"] for row in found["repos"])
    assert not any(row["release"] for row in rows(orch, "main", "develop").values())
    for name in ("frontend", "backend"):
        run_git(repos / name, "switch", "-q", "main")
    assert orch.new_pull_options("my-app")["head"] == "develop"
    for name in ("frontend", "backend"):
        run_git(repos / name, "switch", "-q", "-c", "fix")
    found = orch.new_pull_options("my-app")
    assert (found["head"], found["base"]) == ("fix", "develop")


def test_on_the_default_branch_you_pick_where_it_comes_from(
    orch: Orchestrator, repos: Path
) -> None:
    for name in ("frontend", "backend"):
        run_git(repos / name, "switch", "-q", "main")
    found = orch.new_pull_options("my-app")
    assert found["head"] is None and found["base"] == "main"
    assert {row["blocked"] for row in found["repos"]} == {"pick two branches"}


def test_it_shows_the_commits_and_files_of_each_repository(orch: Orchestrator, repos: Path) -> None:
    found = rows(orch, "develop", "main")
    front = found["frontend"]
    assert (front["count"], front["files"], front["blocked"]) == (2, 2, None)
    assert [each["subject"] for each in front["commits"]] == ["export.ts", "banner.ts"]
    assert run_git(repos / "frontend", "rev-parse", "develop").startswith(
        front["commits"][1]["commit"]
    )
    assert found["backend"]["blocked"] == "nothing to bring"
    assert rows(orch, "main", "develop")["frontend"]["blocked"] == "nothing to bring"


def test_commits_that_change_nothing_are_nothing_to_bring(orch: Orchestrator, repos: Path) -> None:
    """main merged back into develop, after a release."""
    repo = repos / "backend"
    run_git(repo, "commit", "-q", "--allow-empty", "-m", "Merge main")
    run_git(repo, "push", "-q", "origin", "develop")
    assert rows(orch, "develop", "main")["backend"]["blocked"] == "nothing to bring"
    with pytest.raises(OrchestratorError, match="nothing to bring into `main` in `backend`"):
        orch.open_new_pull("my-app", "develop", "main", "x", "", "backend")


def test_what_is_not_pushed_is_counted_and_stays_out(orch: Orchestrator, repos: Path) -> None:
    commit(repos / "frontend", "late.ts")
    front = rows(orch, "develop", "main")["frontend"]
    assert (front["count"], front["unpushed"], front["push"]) == (2, 1, False)


def test_a_repository_without_the_branches_or_a_remote_says_so(
    orch: Orchestrator, repos: Path
) -> None:
    run_git(repos / "frontend", "branch", "fix")
    found = rows(orch, "fix", "main")
    assert found["frontend"]["push"] is True and found["frontend"]["count"] == 2
    assert found["backend"]["blocked"] == "no branch fix"
    run_git(repos / "backend", "remote", "remove", "origin")
    assert rows(orch, "develop", "main")["backend"]["blocked"] == "no remote"


def test_one_that_is_open_into_that_base_is_not_opened_again(
    orch: Orchestrator, repos: Path, cli: dict[str, Any]
) -> None:
    there = {"url": GITHUB_PR, "isDraft": False, "state": "OPEN", "baseRefName": "main"}
    cli["answer"]("gh", "pr list", json.dumps([there]))
    front = rows(orch, "develop", "main")["frontend"]
    assert front["blocked"] == "#7 is open" and front["pull_request"]["number"] == 7
    [asked] = [call for call in cli["calls"]("gh") if call[1] == "list"]
    assert asked[asked.index("--base") + 1] == "main"
    opened = orch.open_new_pull("my-app", "develop", "main", "x", "", "frontend")
    assert opened["opened"] is False and created(cli) == []


def test_one_that_was_closed_leaves_room_for_another(
    orch: Orchestrator, repos: Path, cli: dict[str, Any]
) -> None:
    there = {"url": GITHUB_PR, "isDraft": False, "state": "CLOSED", "baseRefName": "main"}
    cli["answer"]("gh", "pr list", json.dumps([there]))
    assert rows(orch, "develop", "main")["frontend"]["blocked"] is None
    assert orch.open_new_pull("my-app", "develop", "main", "x", "", "frontend")["opened"] is True


def test_a_host_that_gives_no_answer_blocks_only_its_repository(
    orch: Orchestrator, repos: Path, cli: dict[str, Any]
) -> None:
    cli["answer"]("gh", "pr list", "not JSON")
    found = rows(orch, "develop", "main")
    assert "cannot be read" in found["frontend"]["error"]
    assert found["backend"]["error"] is None


def test_it_fetches_first_when_asked(orch: Orchestrator, repos: Path, tmp_path: Path) -> None:
    other = tmp_path / "other"
    run_git(tmp_path, "clone", "-q", str(tmp_path / "remotes/backend.git"), str(other))
    run_git(other, "switch", "-q", "develop")
    commit(other, "theirs.py")
    run_git(other, "push", "-q", "origin", "develop")
    assert rows(orch, "develop", "main")["backend"]["count"] == 0
    assert rows(orch, "develop", "main", fetch=True)["backend"]["count"] == 1
    run_git(repos / "backend", "remote", "set-url", "origin", str(tmp_path / "gone.git"))
    found = orch.new_pull_options("my-app", "develop", "main", fetch=True)
    assert found["unfetched"] == ["backend"]


# -- opening ----------------------------------------------------------------------------------


def test_it_opens_one_in_the_repository_you_pick(
    orch: Orchestrator, repos: Path, cli: dict[str, Any], tmp_path: Path
) -> None:
    before = commit(repos / "frontend", "late.ts")
    opened = orch.open_new_pull("my-app", "develop", "main", " Release  2.5 ", "Why", "frontend")
    made = {"number": 7, "url": GITHUB_PR, "state": "open", "draft": False, "base": "main"}
    assert opened == {**made, "opened": True}
    [call] = created(cli)
    want = ["pr", "create", "--head", "develop", "--base", "main", "--title"]
    assert call == [*want, "Release 2.5", "--body-file", "-"]
    # Your commits that aren't pushed stay yours.
    there = run_git(tmp_path / "remotes/frontend.git", "rev-parse", "develop")
    assert there != before


def test_a_branch_the_remote_never_had_is_pushed(
    orch: Orchestrator, repos: Path, cli: dict[str, Any], tmp_path: Path
) -> None:
    run_git(repos / "frontend", "branch", "fix")
    orch.open_new_pull("my-app", "fix", "main", "Fix", "", "frontend", draft=True)
    bare = tmp_path / "remotes/frontend.git"
    assert run_git(bare, "rev-parse", "fix") == run_git(repos / "frontend", "rev-parse", "fix")
    assert "--draft" in created(cli)[0]


def test_a_branch_deleted_on_the_remote_is_not_pushed_again(
    orch: Orchestrator, repos: Path, cli: dict[str, Any], tmp_path: Path
) -> None:
    bare = tmp_path / "remotes/frontend.git"
    run_git(bare, "update-ref", "-d", "refs/heads/develop")
    with pytest.raises(OrchestratorError, match="no longer on `origin`"):
        orch.open_new_pull("my-app", "develop", "main", "x", "", "frontend")
    assert "develop" not in run_git(bare, "branch") and created(cli) == []


@pytest.mark.parametrize(
    ("head", "base", "title", "repo", "why"),
    [
        ("develop", "main", " ", "frontend", "needs a title"),
        ("--web", "main", "x", "frontend", "not a branch"),
        ("develop", "a..b", "x", "frontend", "not a branch"),
        ("main", "main", "x", "frontend", "into itself"),
        ("develop", "main", "x", None, "say which repository"),
        ("develop", "main", "x", "../other", "no repository"),
        ("nope", "main", "x", "frontend", "no branch `nope`"),
        ("develop", "nope", "x", "frontend", "no branch `nope`"),
        ("develop", "main", "x", "backend", "nothing to bring"),
    ],
)
def test_what_it_refuses(
    orch: Orchestrator,
    repos: Path,
    cli: dict[str, Any],
    head: str,
    base: str,
    title: str,
    repo: str | None,
    why: str,
) -> None:
    with pytest.raises(OrchestratorError, match=why):
        orch.open_new_pull("my-app", head, base, title, "", repo)
    assert created(cli) == []


def test_a_merge_request_on_gitlab(
    orch: Orchestrator, repos: Path, cli: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(hosts, "on_gitlab", lambda worktree: True)
    cli["answer"]("glab", "mr list", "[]")
    cli["answer"]("glab", "mr create", f"Creating\n{GITLAB_MR}")
    assert rows(orch, "develop", "main")["frontend"]["blocked"] is None
    asked = cli["calls"]("glab")[0]
    assert asked[asked.index("--target-branch") + 1] == "main"
    opened = orch.open_new_pull("my-app", "develop", "main", "Release", "Why", "frontend")
    assert opened["url"] == GITLAB_MR
    [call] = created(cli, "glab")
    want = [
        "mr",
        "create",
        "--source-branch",
        "develop",
        "--target-branch",
        "main",
        "--title",
        "Release",
    ]
    assert call == [*want, "--description", "Why", "--yes"]


def test_a_folder_that_is_the_repository_has_no_name(
    orch: Orchestrator, project: str, repo: Path, tmp_path: Path, cli: dict[str, Any]
) -> None:
    [row] = orch.new_pull_options(project)["repos"]
    assert row["name"] is None and row["blocked"] == "no remote"


# -- the draft --------------------------------------------------------------------------------


@pytest.fixture
def model(orch: Orchestrator, repos: Path, monkeypatch: pytest.MonkeyPatch) -> Cli:
    fake = Cli()
    fake.answer = "Release 2.5: CSV export\n\n**Added**\n- Export to CSV\n"
    monkeypatch.setattr(quick_ask, "run_cli", fake)
    use(monkeypatch, Claude())
    return fake


def test_the_lead_drafts_it_from_the_commits(orch: Orchestrator, model: Cli) -> None:
    draft = orch.draft_new_pull("my-app", "develop", "main", ["frontend", "backend"])
    assert draft == {
        "title": "Release 2.5: CSV export",
        "body": "**Added**\n- Export to CSV\n",
    }
    asked = model.calls[0]["stdin"]
    assert "`develop` into `main`" in asked
    assert "frontend:\n- export.ts\n- banner.ts" in asked and "backend:" not in asked


def test_a_draft_that_can_not_be_made_says_why(
    orch: Orchestrator, repos: Path, model: Cli, monkeypatch: pytest.MonkeyPatch
) -> None:
    with pytest.raises(OrchestratorError, match="nothing to bring"):
        orch.draft_new_pull("my-app", "develop", "main", ["backend"])
    assert model.calls == []
    model.code = 1
    with pytest.raises(OrchestratorError, match="gave no draft"):
        orch.draft_new_pull("my-app", "develop", "main")

    def slow(*args: Any, **more: Any) -> Any:
        raise subprocess.TimeoutExpired("claude", 1)

    monkeypatch.setattr(quick_ask, "run_cli", slow)
    with pytest.raises(OrchestratorError, match="too long"):
        orch.draft_new_pull("my-app", "develop", "main")


def test_a_program_without_a_quick_model_leaves_it_to_you(orch: Orchestrator, repos: Path) -> None:
    with pytest.raises(OrchestratorError, match="no quick model"):
        orch.draft_new_pull("my-app", "develop", "main")


@pytest.mark.parametrize(
    ("answer", "want"),
    [
        ("```markdown\n# Release\n\n- One\n```", ("Release", "- One\n")),
        ('Title: "Release"', ("Release", "")),
        ("  \n", ("", "")),
    ],
)
def test_an_answer_is_a_title_and_a_description(answer: str, want: tuple[str, str]) -> None:
    assert new_pull.split(answer) == want


# -- the routes -------------------------------------------------------------------------------


def test_the_routes(orch: Orchestrator, repos: Path, model: Cli) -> None:
    client = TestClient(app, base_url="http://localhost")
    shown = client.get(PATH, params={"head": "develop", "base": "main", "fetch": "1"}).json()
    assert [row["count"] for row in shown["repos"]] == [0, 2]
    pair = {"head": "develop", "base": "main"}
    draft = client.post(f"{PATH}/draft", json={**pair, "repos": ["frontend"]}, headers=ORIGIN)
    assert draft.json()["title"].startswith("Release")
    assert (
        client.post(f"{PATH}/draft", json={**pair, "repos": "x"}, headers=ORIGIN).status_code == 400
    )
    given = {**pair, **draft.json(), "repo": "frontend"}
    assert (
        client.post(PATH, json=given, headers={"Origin": "https://example.com"}).status_code == 403
    )
    assert client.post(PATH, json={**given, "draft": 1}, headers=ORIGIN).status_code == 400
    opened = client.post(PATH, json=given, headers=ORIGIN).json()["pull_request"]
    assert opened["number"] == 7 and opened["opened"] is True


def test_only_the_owner_opens_one(
    orch: Orchestrator, repos: Path, cli: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    client = TestClient(app, base_url="http://localhost")
    monkeypatch.setattr(owner, "_taken", "placeholder")
    given = {"head": "develop", "base": "main", "title": "x", "repo": "frontend"}
    refused = client.post(PATH, json=given, headers=ORIGIN)
    assert refused.status_code == 400 and "only the owner" in refused.json()["error"]
    proven = ORIGIN | {owner.HEADER: "placeholder"}
    with monkeypatch.context() as turn:
        turn.setenv(devserver.TURN_ENV, "1")
        assert client.post(PATH, json=given, headers=proven).status_code == 400
    assert created(cli) == []
    assert client.post(PATH, json=given, headers=proven).status_code == 200
