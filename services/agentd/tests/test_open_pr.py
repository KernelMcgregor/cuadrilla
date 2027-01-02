# ruff: noqa: F811  (the fixtures of the other tests, imported, are parameters here)
"""Open PR (core/open_pr.py): what a chat's pull requests would say, and opening one. The
repositories are real, the remote a bare one, and `gh` a script."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from test_chat_repos import commit, folder, run_git  # noqa: F401  (fixtures)
from test_chat_repos_steps import both, workspace
from test_git_steps import delivering, ended, said  # noqa: F401  (fixtures)
from test_step_blocks import checks, committed, git, identity, tree  # noqa: F401  (fixtures)
from test_step_end import gh, remote  # noqa: F401  (fixtures)
from test_step_runner import end_turn, launched, start  # noqa: F401  (fixtures)

from agentd import record
from agentd.core import git_deliver
from agentd.errors import OrchestratorError
from agentd.service import Orchestrator
from agentd.web.app import app

URL = "https://github.com/example/my-app/pull/7"
ORIGIN = {"Origin": "http://localhost"}


@pytest.fixture
def chat(orch: Orchestrator, project: str, tree: Path) -> str:
    """A chat with one commit on its branch."""
    lead = ended(orch, project, "none")
    committed(tree, "login.py", "x\n")
    return lead


def on_host(gh: dict[str, Any], state: str = "OPEN", draft: bool = False) -> None:
    gh["open"].write_text(
        json.dumps([{"url": URL, "isDraft": draft, "state": state, "baseRefName": "main"}])
    )


def created(gh: dict[str, Any]) -> list[str]:
    return [call for call in gh["calls"]() if call.startswith("pr create")]


def only(orch: Orchestrator, project: str, chat: str) -> dict[str, Any]:
    [repo] = orch.pull_request_drafts(project, chat)["repos"]
    return repo


# -- the draft --------------------------------------------------------------------------------


def test_the_draft_is_written_from_the_chat(
    orch: Orchestrator, project: str, chat: str, tree: Path, remote: Path, gh: dict[str, Any]
) -> None:
    (tree / "left.py").write_text("x\n")
    (tree / ".agents/tasks/x").mkdir(parents=True)
    (tree / ".agents/tasks/x/plan.md").write_text("no part of the work\n")
    whole = orch.pull_request_drafts(project, chat)
    [draft] = whole["repos"]

    assert draft["name"] is None and draft["branch"] == "orch/chat"
    assert draft["base"] == "main" and draft["branches"] == ["main"]
    assert whole["title"] == "Build the login page"
    assert whole["body"].startswith("The workflow `ending` ran")  # no second title
    assert "> Build the login page" in whole["body"]
    assert (draft["files"], draft["added"], draft["removed"]) == (1, 1, 0)
    assert draft["commits"] == 1 and draft["uncommitted"] == 1
    assert draft["pull_request"] is None and draft["blocked"] is None


def test_the_base_is_next_where_the_remote_has_it(
    orch: Orchestrator, project: str, chat: str, repo: Path, remote: Path, gh: dict[str, Any]
) -> None:
    git(repo, "push", "-q", "origin", "main:next", "main:release/1", "main:orch/chat")
    draft = only(orch, project, chat)
    assert draft["base"] == "next"
    assert draft["branches"] == ["main", "next", "release/1"]  # not into itself


def test_a_token_in_the_chat_stays_out_of_the_draft(
    orch: Orchestrator, project: str, chat: str, remote: Path, gh: dict[str, Any]
) -> None:
    orch.rename_chat(project, chat, "Use ghp_" + "a" * 36)
    draft = orch.pull_request_drafts(project, chat)
    assert "ghp_" not in draft["title"] + draft["body"]


def test_the_draft_has_the_pull_request_there_is(
    orch: Orchestrator, project: str, chat: str, remote: Path, gh: dict[str, Any]
) -> None:
    on_host(gh, draft=True)
    assert only(orch, project, chat)["pull_request"] == {
        "number": 7,
        "url": URL,
        "state": "open",
        "draft": True,
        "base": "main",
    }


def test_what_cannot_be_opened_says_why(
    orch: Orchestrator, project: str, tree: Path, repo: Path, request: pytest.FixtureRequest
) -> None:
    lead = ended(orch, project, "none")
    assert "no remote" in only(orch, project, lead)["blocked"]
    request.getfixturevalue("remote")
    fake = request.getfixturevalue("gh")
    assert "no commit" in only(orch, project, lead)["blocked"]
    committed(tree, "login.py", "x\n")
    assert only(orch, project, lead)["blocked"] is None
    fake["open"].write_text("not JSON")
    assert "cannot be read" in only(orch, project, lead)["blocked"]


def test_one_that_cannot_be_compared_blocks_only_itself(
    orch: Orchestrator, project: str, chat: str, tree: Path, remote: Path, gh: dict[str, Any]
) -> None:
    git(tree, "checkout", "-q", "--orphan", "other")
    git(tree, "commit", "-q", "--allow-empty", "-m", "Another start")
    git(tree, "checkout", "-q", "-B", "orch/chat")
    draft = only(orch, project, chat)
    assert "no merge base" in draft["blocked"] and draft["files"] == 0


# -- after the merge --------------------------------------------------------------------------


def merged(gh: dict[str, Any], head: str) -> None:
    """The host has the chat's pull request as merged at the commit `head`."""
    pull = {"url": URL, "isDraft": False, "state": "MERGED", "baseRefName": "main"}
    gh["open"].write_text(json.dumps([pull | {"headRefOid": head}]))


def merge_on_host(tree: Path, tmp_path: Path, how: str) -> str:
    """Push the branch and merge it on the remote, by a merge commit or a squash, which this
    machine has not fetched: the commit it was merged at."""
    git(tree, "push", "-q", "origin", "orch/chat")
    host = tmp_path / "host"
    git(tmp_path, "clone", "-q", "-b", "main", str(tmp_path / "origin.git"), str(host))
    for key, value in (("user.name", "Host"), ("user.email", "host@example.com")):
        git(host, "config", key, value)
    git(host, "merge", "-q", how, "origin/orch/chat")
    if how == "--squash":
        git(host, "commit", "-qm", "Build the login page (#7)")
    git(host, "push", "-q", "origin", "main")
    return git(tree, "rev-parse", "orch/chat")


@pytest.mark.parametrize("how", ["--no-ff", "--squash"])
@pytest.mark.parametrize("fetched", [False, True])
def test_commits_after_the_merge_can_land(
    orch: Orchestrator,
    project: str,
    chat: str,
    tree: Path,
    remote: Path,
    gh: dict[str, Any],
    tmp_path: Path,
    how: str,
    fetched: bool,
) -> None:
    merged(gh, merge_on_host(tree, tmp_path, how))
    if fetched:
        git(tree, "fetch", "-q", "origin")
    assert only(orch, project, chat)["pull_request"]["state"] == "merged"
    assert orch.chat_outcome(project, chat)["next"] == "mark_done"

    committed(tree, "logout.py", "x\n")
    draft = only(orch, project, chat)
    assert draft["pull_request"] is None and draft["blocked"] is None and draft["commits"]
    assert orch.chat_outcome(project, chat)["next"] == "land"
    assert orch.land_options(project, chat)["repos"][0]["merge"] is None
    assert orch.open_pull_request(project, chat, "main", "Log out", "")["opened"] is True


def test_the_base_merged_in_after_a_squash_is_nothing_to_land(
    orch: Orchestrator,
    project: str,
    chat: str,
    tree: Path,
    remote: Path,
    gh: dict[str, Any],
    tmp_path: Path,
) -> None:
    merged(gh, merge_on_host(tree, tmp_path, "--squash"))
    git(tree, "fetch", "-q", "origin")
    git(tree, "merge", "-q", "--no-edit", "origin/main")
    assert only(orch, project, chat)["pull_request"]["state"] == "merged"
    committed(tree, "logout.py", "x\n")
    assert only(orch, project, chat)["pull_request"] is None


def test_a_merged_commit_made_on_the_host_is_fetched(
    orch: Orchestrator,
    project: str,
    chat: str,
    tree: Path,
    remote: Path,
    gh: dict[str, Any],
    tmp_path: Path,
) -> None:
    git(tree, "push", "-q", "origin", "orch/chat")
    host = tmp_path / "host"
    git(tmp_path, "clone", "-q", "-b", "orch/chat", str(remote), str(host))
    for key, value in (("user.name", "Host"), ("user.email", "host@example.com")):
        git(host, "config", key, value)
    committed(host, "suggested.py", "x\n")  # a suggestion applied there
    git(host, "push", "-q", "origin", "orch/chat")
    merged(gh, git(host, "rev-parse", "HEAD"))
    assert only(orch, project, chat)["pull_request"]["state"] == "merged"
    committed(tree, "logout.py", "x\n")
    assert only(orch, project, chat)["pull_request"] is None
    merged(gh, "b" * 40)  # one the remote no longer gives: nothing to compare with
    assert only(orch, project, chat)["pull_request"]["state"] == "merged"


# -- opening ----------------------------------------------------------------------------------


def test_it_pushes_and_opens_what_you_wrote(
    orch: Orchestrator,
    project: str,
    chat: str,
    tree: Path,
    repo: Path,
    remote: Path,
    gh: dict[str, Any],
) -> None:
    git(repo, "push", "-q", "origin", "main:next")
    opened = orch.open_pull_request(project, chat, "next", "Add the login", "Because.\n")

    assert git(remote, "rev-parse", "orch/chat") == git(tree, "rev-parse", "HEAD")
    assert created(gh) == [
        "pr create --head orch/chat --base next --title Add the login --body-file -"
    ]
    assert gh["body"].read_text() == "Because.\n"
    made = {"number": 7, "url": URL, "state": "open", "draft": False, "base": "next"}
    assert opened == {**made, "opened": True}
    assert said(orch, chat)[-1] == f"Opened the pull request {URL} of `orch/chat` into `next`."


def test_it_opens_a_draft_when_you_say_so(
    orch: Orchestrator, project: str, chat: str, remote: Path, gh: dict[str, Any]
) -> None:
    assert orch.open_pull_request(project, chat, "main", "x", "", draft=True)["draft"] is True
    assert "--draft" in created(gh)[0]
    assert said(orch, chat)[-1].startswith("Opened the draft pull request")


def test_an_open_one_is_pushed_to_and_none_is_opened_twice(
    orch: Orchestrator, project: str, chat: str, tree: Path, remote: Path, gh: dict[str, Any]
) -> None:
    on_host(gh, draft=True)
    found = orch.open_pull_request(project, chat, "main", "Again", "")
    assert found["draft"] is True and found["opened"] is False
    assert created(gh) == []
    assert git(remote, "rev-parse", "orch/chat") == git(tree, "rev-parse", "HEAD")


def test_a_closed_one_does_not_stop_you(
    orch: Orchestrator, project: str, chat: str, remote: Path, gh: dict[str, Any]
) -> None:
    on_host(gh, "CLOSED")
    orch.open_pull_request(project, chat, "main", "Again", "")
    assert len(created(gh)) == 1


@pytest.mark.parametrize(
    ("base", "title", "why"),
    [
        ("main", " ", "title"),
        ("--web", "x", "not a branch"),
        ("orch/chat", "x", "into itself"),
    ],
)
def test_what_you_give_is_checked_before_anything_is_pushed(
    orch: Orchestrator,
    project: str,
    chat: str,
    remote: Path,
    gh: dict[str, Any],
    base: str,
    title: str,
    why: str,
) -> None:
    with pytest.raises(OrchestratorError, match=why):
        orch.open_pull_request(project, chat, base, title, "")
    assert git(remote, "branch", "--list", "orch/*") == "" and created(gh) == []


def test_a_failure_is_the_answer_and_no_line_in_the_chat(
    orch: Orchestrator, project: str, chat: str, tree: Path, remote: Path, gh: dict[str, Any]
) -> None:
    git(tree, "remote", "set-url", "origin", str(remote.parent / "gone.git"))
    before = said(orch, chat)
    with pytest.raises(OrchestratorError, match="could not be pushed"):
        orch.open_pull_request(project, chat, "main", "x", "")
    assert said(orch, chat) == before and said(orch, chat, record.ERROR) == []


def test_it_does_not_wait_behind_the_profiles_own_delivery(
    orch: Orchestrator, project: str, chat: str, remote: Path, gh: dict[str, Any]
) -> None:
    with (
        git_deliver.alone(chat),
        pytest.raises(OrchestratorError, match="try again"),
    ):
        orch.open_pull_request(project, chat, "main", "x", "")
    assert created(gh) == []


# -- a folder of several repositories ---------------------------------------------------------


def test_each_changed_repository_has_its_own(
    orch: Orchestrator, folder: Path, tmp_path: Path, gh: dict[str, Any], checks: list[int]
) -> None:
    lead = orch.start_chat("my-app", "Build the login page")["chat"]["id"]
    _, root = workspace(orch, lead)
    assert orch.pull_request_drafts("my-app", lead)["repos"] == []
    both(root)
    for name in ("backend", "frontend"):
        bare = tmp_path / f"{name}.git"
        run_git(tmp_path, "init", "-q", "--bare", str(bare))
        run_git(folder / name, "remote", "add", "origin", str(bare))
        run_git(folder / name, "push", "-q", "origin", "HEAD:main")
        run_git(folder / name, "remote", "set-head", "origin", "main")

    whole = orch.pull_request_drafts("my-app", lead)
    drafts = whole["repos"]
    assert [each["name"] for each in drafts] == ["backend", "frontend"]
    assert [each["base"] for each in drafts] == ["main", "main"]
    assert whole["body"] == (
        "> Build the login page\n\n## Commits\n\n**backend**\n\n- api.txt\n\n**frontend**\n\n- page.txt\n"
    )
    with pytest.raises(OrchestratorError, match="which repository"):
        orch.open_pull_request("my-app", lead, "main", "x", "")
    orch.open_pull_request("my-app", lead, "main", "The API", "", "backend")
    assert len(created(gh)) == 1
    assert said(orch, lead)[-1].endswith("into `main` in backend.")
    with pytest.raises(OrchestratorError, match="changed nothing in `docs`"):
        orch.open_pull_request("my-app", lead, "main", "x", "", "docs")


# -- the routes -------------------------------------------------------------------------------


def test_the_routes(
    orch: Orchestrator, project: str, chat: str, remote: Path, gh: dict[str, Any]
) -> None:
    client = TestClient(app, base_url="http://localhost")
    path = f"/api/projects/{project}/chats/{chat}/pull-request"
    assert client.get(path).json()["repos"][0]["base"] == "main"
    foreign = {"Origin": "https://example.com"}
    assert client.post(path, json={}, headers=foreign).status_code == 403
    wrong = client.post(path, json={"base": "main", "title": 3}, headers=ORIGIN)
    assert wrong.status_code == 400 and "'title'" in wrong.json()["error"]
    wrong = client.post(path, json={"base": "main", "title": "x", "draft": 1}, headers=ORIGIN)
    assert wrong.status_code == 400
    given = {"base": "main", "title": "Add the login", "body": "Why.\n"}
    done = client.post(path, json=given, headers=ORIGIN)
    assert done.json()["pull_request"]["number"] == 7
    assert gh["body"].read_text() == "Why.\n"
