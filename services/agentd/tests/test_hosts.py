"""The repository's host (hosts.py): `gh` for a remote on GitHub, `glab` for one on GitLab. Both
are scripts of the test's that log their arguments and answer what the test gives them."""

from __future__ import annotations

import json
import os
import stat
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from agentd import hosts

GITLAB_MR = "https://gitlab.com/my-group/my-app/-/merge_requests/7"
GITHUB_PR = "https://github.com/example/my-app/pull/7"
FAKE = """\
import json, sys
log, answers = sys.argv[1], sys.argv[2]
args = sys.argv[3:]
with open(log, "a") as f:
    f.write(json.dumps(args) + "\\n")
said = json.load(open(answers)).get(" ".join(args[:2]))
if said is None:
    print("404 Not Found", file=sys.stderr)
    sys.exit(1)
print(said)
"""


def git(repo: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)


@pytest.fixture
def cli(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """A `gh` and a `glab` on PATH. `answers[name]["mr list"]` is what `name mr list …` prints;
    a call with no answer fails. `calls(name)` are the argument lists each was run with."""
    folder = tmp_path / "bin"
    folder.mkdir()
    (tmp_path / "fake.py").write_text(FAKE)
    fake: dict[str, Any] = {"answers": {"gh": {}, "glab": {}}}
    for name in ("gh", "glab"):
        log, answers = tmp_path / f"{name}.log", tmp_path / f"{name}.json"
        script = folder / name
        script.write_text(
            f'#!/bin/sh\nexec "{sys.executable}" "{tmp_path / "fake.py"}" "{log}" "{answers}" "$@"\n'
        )
        script.chmod(script.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("PATH", f"{folder}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setattr(hosts, "GH_PLACES", ())
    monkeypatch.setattr(hosts, "GLAB_PLACES", ())

    def answer(name: str, call: str, text: str) -> None:
        fake["answers"][name][call] = text
        (tmp_path / f"{name}.json").write_text(json.dumps(fake["answers"][name]))

    def calls(name: str) -> list[list[str]]:
        log = tmp_path / f"{name}.log"
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    for name in ("gh", "glab"):
        (tmp_path / f"{name}.json").write_text("{}")
    fake["answer"], fake["calls"] = answer, calls
    return fake


def repo_on(tmp_path: Path, url: str | None, remote: str = "origin") -> Path:
    repo = tmp_path / "my-app"
    repo.mkdir()
    git(repo, "init", "-q")
    if url is not None:
        git(repo, "remote", "add", remote, url)
    return repo


@pytest.mark.parametrize(
    "url",
    [
        "git@gitlab.com:my-group/my-app.git",
        "https://gitlab.com/my-group/sub/my-app.git",
        "ssh://git@gitlab.example.com:2222/my-group/my-app.git",
        "https://user@GitLab.example.com/my-group/my-app",
    ],
)
def test_a_remote_on_gitlab_is_gitlabs(tmp_path: Path, url: str) -> None:
    assert hosts.on_gitlab(repo_on(tmp_path, url))


@pytest.mark.parametrize(
    "url",
    [
        "git@github.com:example/my-app.git",
        "https://github.example.com/example/my-app",
        "https://notgitlab.com/example/my-app",
        "/srv/git/my-app.git",
        None,
    ],
)
def test_any_other_remote_is_githubs(tmp_path: Path, url: str | None) -> None:
    assert not hosts.on_gitlab(repo_on(tmp_path, url))


def test_the_only_remote_counts_when_there_is_no_origin(tmp_path: Path) -> None:
    assert hosts.on_gitlab(repo_on(tmp_path, "git@gitlab.com:my-group/my-app.git", "upstream"))


def test_gitlab_finds_the_open_merge_request(tmp_path: Path, cli: dict[str, Any]) -> None:
    repo = repo_on(tmp_path, "git@gitlab.com:my-group/my-app.git")
    cli["answer"]("glab", "mr list", json.dumps([{"web_url": GITLAB_MR, "state": "opened"}]))

    assert hosts.open_pull_request(repo, "orch/chat") == GITLAB_MR
    assert cli["calls"]("glab") == [
        ["mr", "list", "--source-branch", "orch/chat", "--output", "json"]
    ]
    assert cli["calls"]("gh") == []


def test_gitlab_finds_none(tmp_path: Path, cli: dict[str, Any]) -> None:
    repo = repo_on(tmp_path, "git@gitlab.com:my-group/my-app.git")
    cli["answer"]("glab", "mr list", "[]")

    assert hosts.open_pull_request(repo, "orch/chat") is None
    assert hosts.last_pull_request(repo, "orch/chat") is None


def test_gitlab_prefers_the_open_merge_request_and_maps_its_state(
    tmp_path: Path, cli: dict[str, Any]
) -> None:
    repo = repo_on(tmp_path, "git@gitlab.com:my-group/my-app.git")
    merged = {"web_url": GITLAB_MR.replace("/7", "/6"), "state": "merged", "draft": False}
    opened = {"web_url": GITLAB_MR, "state": "opened", "draft": True}
    cli["answer"]("glab", "mr list", json.dumps([merged, opened]))

    found = hosts.last_pull_request(repo, "orch/chat")

    assert found == hosts.PullRequest(GITLAB_MR, True, "OPEN") and found.number == 7
    assert cli["calls"]("glab")[0][-1] == "--all"
    cli["answer"]("glab", "mr list", json.dumps([merged]))
    assert hosts.last_pull_request(repo, "orch/chat") == hosts.PullRequest(
        merged["web_url"], False, "MERGED"
    )


def test_gitlab_answers_that_cannot_be_read_are_errors(tmp_path: Path, cli: dict[str, Any]) -> None:
    repo = repo_on(tmp_path, "git@gitlab.com:my-group/my-app.git")
    cli["answer"]("glab", "mr list", "not json")
    with pytest.raises(hosts.HostError, match="not JSON"):
        hosts.last_pull_request(repo, "orch/chat")
    cli["answer"]("glab", "mr list", json.dumps([{"state": "opened"}]))
    with pytest.raises(hosts.HostError, match="cannot be read"):
        hosts.last_pull_request(repo, "orch/chat")


def test_the_last_one_has_its_head_commit(tmp_path: Path, cli: dict[str, Any]) -> None:
    sha = "a" * 40
    lab = repo_on(tmp_path, "git@gitlab.com:my-group/my-app.git")
    cli["answer"](
        "glab", "mr list", json.dumps([{"web_url": GITLAB_MR, "state": "merged", "sha": sha}])
    )
    found = hosts.last_pull_request(lab, "orch/chat")
    assert found is not None and (found.state, found.head) == ("MERGED", sha)

    git(lab, "remote", "set-url", "origin", "git@github.com:example/my-app.git")
    pull = {"url": GITHUB_PR, "isDraft": False, "state": "MERGED", "headRefOid": sha}
    cli["answer"]("gh", "pr list", json.dumps([pull]))
    found = hosts.last_pull_request(lab, "orch/chat")
    assert found is not None and (found.state, found.head) == ("MERGED", sha)
    assert "headRefOid" in cli["calls"]("gh")[0][-1]


@pytest.mark.parametrize("draft", [False, True])
def test_gitlab_opens_a_merge_request(tmp_path: Path, cli: dict[str, Any], draft: bool) -> None:
    repo = repo_on(tmp_path, "git@gitlab.com:my-group/my-app.git")
    cli["answer"]("glab", "mr create", f"Creating merge request for orch/chat\n{GITLAB_MR}")

    url = hosts.new_pull_request(repo, "orch/chat", "main", "Fix login", "Line one\nTwo", draft)

    assert url == GITLAB_MR
    [call] = cli["calls"]("glab")
    assert call[:6] == ["mr", "create", "--source-branch", "orch/chat", "--target-branch", "main"]
    assert call[6:11] == ["--title", "Fix login", "--description", "Line one\nTwo", "--yes"]
    assert call[11:] == (["--draft"] if draft else [])


def test_gitlab_marks_a_merge_request_ready(tmp_path: Path, cli: dict[str, Any]) -> None:
    repo = repo_on(tmp_path, "git@gitlab.com:my-group/my-app.git")
    cli["answer"]("glab", "mr update", "")

    hosts.mark_ready(repo, GITLAB_MR)

    assert cli["calls"]("glab") == [["mr", "update", "7", "--ready"]]
    with pytest.raises(hosts.HostError, match="not the address"):
        hosts.mark_ready(repo, "https://gitlab.com/my-group/my-app")


@pytest.mark.parametrize("answer", [True, False])
def test_gitlab_says_whether_a_branch_is_protected(
    tmp_path: Path, cli: dict[str, Any], answer: bool
) -> None:
    repo = repo_on(tmp_path, "git@gitlab.com:my-group/my-app.git")
    cli["answer"](
        "glab",
        "api projects/:id/repository/branches/release%2F1",
        json.dumps({"name": "release/1", "protected": answer}),
    )

    assert hosts.protected(repo, "release/1") is answer
    assert cli["calls"]("glab") == [["api", "projects/:id/repository/branches/release%2F1"]]


def test_gitlab_failures_say_glabs_reason(tmp_path: Path, cli: dict[str, Any]) -> None:
    repo = repo_on(tmp_path, "git@gitlab.com:my-group/my-app.git")
    with pytest.raises(hosts.HostError, match=r"`glab api projects/:id/.*` failed: 404 Not Found"):
        hosts.protected(repo, "gone")
    cli["answer"]("glab", "api projects/:id/repository/branches/main", json.dumps({"name": "x"}))
    with pytest.raises(hosts.HostError, match="no answer about `main`"):
        hosts.protected(repo, "main")


def test_gitlab_without_glab_says_how_to_get_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo = repo_on(tmp_path, "git@gitlab.com:my-group/my-app.git")
    monkeypatch.setattr(hosts, "GLAB_PLACES", ())
    monkeypatch.setattr(hosts.shutil, "which", lambda name: None)
    with pytest.raises(hosts.HostError) as raised:
        hosts.open_pull_request(repo, "orch/chat")
    assert str(raised.value) == (
        "the GitLab CLI (`glab`) is not installed: install it and sign in with `glab auth login`"
    )


def test_github_still_runs_gh(tmp_path: Path, cli: dict[str, Any]) -> None:
    repo = repo_on(tmp_path, "git@github.com:example/my-app.git")
    cli["answer"](
        "gh", "pr list", json.dumps([{"url": GITHUB_PR, "isDraft": True, "state": "OPEN"}])
    )
    cli["answer"]("gh", "pr ready", "")

    assert hosts.last_pull_request(repo, "orch/chat") == hosts.PullRequest(GITHUB_PR, True, "OPEN")
    hosts.mark_ready(repo, GITHUB_PR)

    assert [call[:2] for call in cli["calls"]("gh")] == [["pr", "list"], ["pr", "ready"]]
    assert cli["calls"]("glab") == []
