# ruff: noqa: F811  (the fixtures of the other tests, imported, are parameters here)
"""Land (core/land.py, #735): a chat's work into its base by a merge or a push of the owner's. The
repositories are real, the remote a bare one, and `gh` a script."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from test_chat_repos import commit, folder, run_git  # noqa: F401  (fixtures)
from test_chat_repos_steps import workspace
from test_git_steps import deliver, delivering, ended, merging, said, turn  # noqa: F401
from test_step_blocks import checks, committed, git, identity, tree  # noqa: F401  (fixtures)
from test_step_end import gh, remote  # noqa: F401  (fixtures)
from test_step_runner import end_turn, launched, start  # noqa: F401  (fixtures)

from agentd import devserver, hosts, landing, owner
from agentd.core import git_deliver
from agentd.errors import OrchestratorError
from agentd.service import Orchestrator
from agentd.web.app import app

ORIGIN = {"Origin": "http://localhost"}
URL = "https://github.com/example/my-app/pull/7"


@pytest.fixture
def chat(orch: Orchestrator, project: str, tree: Path) -> str:
    """A chat with one commit on its branch `orch/chat`."""
    lead = ended(orch, project, "none")
    committed(tree, "login.py", "x\n")
    return lead


def seen(orch: Orchestrator, project: str, chat: str) -> list[dict[str, Any]]:
    """The repositories as the owner sees them, for `land`."""
    repos = orch.land_options(project, chat)["repos"]
    return [{key: each[key] for key in ("name", "base", "tip", "head")} for each in repos]


def only(orch: Orchestrator, project: str, chat: str) -> dict[str, Any]:
    [repo] = orch.land_options(project, chat)["repos"]
    return repo


def land(orch: Orchestrator, project: str, chat: str, way: str = "merge") -> list[dict[str, Any]]:
    return orch.land(project, chat, way, seen(orch, project, chat))["landed"]


def head(repo: Path, ref: str = "HEAD") -> str:
    return git(repo, "rev-parse", ref)


# -- merge -----------------------------------------------------------------------------------


def test_a_merge_makes_a_merge_commit_and_pushes_the_base(
    orch: Orchestrator,
    project: str,
    chat: str,
    tree: Path,
    repo: Path,
    remote: Path,
    gh: dict[str, Any],
) -> None:
    before = head(repo)
    shown = only(orch, project, chat)
    assert (shown["base"], shown["merge"], shown["push"]) == ("main", None, None)
    assert shown["pushes"] is True and shown["unpushed"] == 0 and shown["landed"] is None

    [landed] = land(orch, project, chat)
    made = landed["commit"]
    assert git(repo, "log", "-1", "--format=%P", made) == f"{before} {head(tree)}"
    assert git(repo, "log", "-1", "--format=%s", made) == "Merge branch 'orch/chat' into main"
    assert head(remote, "main") == head(repo, "main") == made
    assert (repo / "login.py").is_file()  # the checkout followed
    assert landed["note"] is None
    assert said(orch, chat)[-1] == (
        f"Merged `orch/chat` into `main` and pushed `main` ({made[:12]})."
    )
    assert not [call for call in gh["calls"]() if call.startswith("pr create")]


def test_what_landed_is_what_the_chat_shows_next(
    orch: Orchestrator, project: str, chat: str, tree: Path, remote: Path, gh: dict[str, Any]
) -> None:
    assert orch.chat_outcome(project, chat)["next"] == "land"
    [landed] = land(orch, project, chat)
    found = orch.chat_outcome(project, chat)
    [repo] = found["repos"]
    assert repo["landed"] == {"base": "main", "way": "merge", "commit": landed["commit"]}
    assert (repo["files"], repo["added"], repo["commits"]) == (1, 1, 0)
    assert found["next"] == "mark_done"
    assert "has landed" in only(orch, project, chat)["merge"]

    committed(tree, "logout.py", "x\n")  # it goes on
    found = orch.chat_outcome(project, chat)
    assert found["repos"][0]["landed"] is None and found["next"] == "land"


def test_without_a_remote_it_merges_on_this_machine(
    orch: Orchestrator, project: str, chat: str, repo: Path
) -> None:
    shown = only(orch, project, chat)
    assert (shown["base"], shown["merge"], shown["pushes"]) == ("main", None, False)
    [landed] = land(orch, project, chat)
    assert head(repo, "main") == landed["commit"]
    assert said(orch, chat)[-1].startswith("Merged `orch/chat` into `main` (")


def test_your_commits_not_pushed_go_along_and_it_says_so(
    orch: Orchestrator, project: str, chat: str, repo: Path, remote: Path, gh: dict[str, Any]
) -> None:
    committed(repo, "mine.py", "x\n")
    mine = head(repo)
    assert only(orch, project, chat)["unpushed"] == 1
    land(orch, project, chat)
    assert git(remote, "merge-base", "main", mine) == mine


def moved(repo: Path, tmp_path: Path, name: str = "theirs.py") -> str:
    """Someone else pushed to main."""
    other = tmp_path / f"other-{name}"
    git(tmp_path, "clone", "-q", str(tmp_path / "origin.git"), str(other))
    git(other, "config", "user.email", "you@example.com")
    git(other, "config", "user.name", "you")
    git(other, "checkout", "-q", "main")
    committed(other, name, "theirs\n")
    git(other, "push", "-q", "origin", "main")
    return head(other)


def test_a_base_that_moved_on_the_remote_is_merged_with(
    orch: Orchestrator,
    project: str,
    chat: str,
    repo: Path,
    remote: Path,
    gh: dict[str, Any],
    tmp_path: Path,
) -> None:
    theirs = moved(repo, tmp_path)
    [landed] = land(orch, project, chat)
    assert git(repo, "log", "-1", "--format=%P", landed["commit"]).startswith(theirs)
    assert (repo / "theirs.py").is_file() and (repo / "login.py").is_file()


def test_a_base_that_parted_from_the_remotes_is_refused(
    orch: Orchestrator,
    project: str,
    chat: str,
    repo: Path,
    remote: Path,
    gh: dict[str, Any],
    tmp_path: Path,
) -> None:
    moved(repo, tmp_path)
    committed(repo, "mine.py", "x\n")
    shown = only(orch, project, chat)
    assert "pull `main` first" in shown["merge"] and shown["push"] == shown["merge"]


def test_files_that_conflict_are_named_and_no_checkout_is_touched(
    orch: Orchestrator, project: str, chat: str, tree: Path, repo: Path
) -> None:
    committed(repo, "login.py", "other\n")
    before = head(repo), head(tree)
    assert "conflicts with `main` in `login.py`" in only(orch, project, chat)["merge"]
    with pytest.raises(OrchestratorError, match=r"conflicts with `main` in `login\.py`"):
        land(orch, project, chat)
    assert (head(repo), head(tree)) == before
    assert git(repo, "status", "--porcelain") == git(tree, "status", "--porcelain") == ""


def test_a_checkout_that_cannot_follow_is_left_with_a_note(
    orch: Orchestrator, project: str, chat: str, repo: Path, remote: Path, gh: dict[str, Any]
) -> None:
    (repo / "login.py").write_text("not committed\n")
    before = head(repo)
    [landed] = land(orch, project, chat)
    assert head(remote, "main") == landed["commit"] and head(repo) == before
    assert "is behind: pull it" in landed["note"]
    assert (repo / "login.py").read_text() == "not committed\n"


def test_without_a_remote_a_checkout_that_cannot_follow_refuses(
    orch: Orchestrator, project: str, chat: str, repo: Path
) -> None:
    (repo / "login.py").write_text("not committed\n")
    before = head(repo)
    with pytest.raises(OrchestratorError, match="could not take the work"):
        land(orch, project, chat)
    assert head(repo) == before and landing.landed(orch.store, chat) == {}


# -- push ------------------------------------------------------------------------------------


def test_a_push_moves_the_base_on_without_a_merge_commit(
    orch: Orchestrator,
    project: str,
    chat: str,
    tree: Path,
    repo: Path,
    remote: Path,
    gh: dict[str, Any],
) -> None:
    [landed] = land(orch, project, chat, "push")
    assert landed["commit"] == head(tree) == head(remote, "main") == head(repo, "main")
    assert said(orch, chat)[-1].startswith("Pushed `orch/chat` into `main` (")


def test_a_push_is_refused_once_the_base_moved(
    orch: Orchestrator,
    project: str,
    chat: str,
    repo: Path,
    remote: Path,
    gh: dict[str, Any],
    tmp_path: Path,
) -> None:
    theirs = moved(repo, tmp_path)
    shown = only(orch, project, chat)
    assert shown["moved"] is True and "merge instead" in shown["push"] and shown["merge"] is None
    with pytest.raises(OrchestratorError, match="merge instead"):
        land(orch, project, chat, "push")
    assert head(remote, "main") == theirs


def test_a_push_the_remote_refuses_changes_nothing_here(
    orch: Orchestrator, project: str, chat: str, repo: Path, remote: Path, gh: dict[str, Any]
) -> None:
    hook = remote / "hooks/pre-receive"
    hook.parent.mkdir(exist_ok=True)
    hook.write_text("#!/bin/sh\necho 'main takes pull requests only' >&2\nexit 1\n")
    hook.chmod(0o755)
    before = head(repo)
    for way in landing.WAYS:
        with pytest.raises(OrchestratorError):
            land(orch, project, chat, way)
    assert head(repo) == head(remote, "main") == before
    assert landing.landed(orch.store, chat) == {}


def test_a_base_that_moves_while_it_lands_is_never_overwritten(
    orch: Orchestrator,
    project: str,
    chat: str,
    repo: Path,
    remote: Path,
    gh: dict[str, Any],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asked = seen(orch, project, chat)
    theirs = []

    def protected(*given: Any) -> bool:  # asked after the base was read
        theirs.append(moved(repo, tmp_path))
        return False

    monkeypatch.setattr(hosts, "protected", protected)
    with pytest.raises(OrchestratorError, match="moved on origin meanwhile"):
        orch.land(project, chat, "merge", asked)
    assert [head(remote, "main")] == theirs


# -- what refuses it -------------------------------------------------------------------------


def test_a_protected_base_refuses_both_ways(
    orch: Orchestrator, project: str, chat: str, repo: Path, remote: Path, gh: dict[str, Any]
) -> None:
    gh["protected"].write_text("true\n")
    before = head(remote, "main")
    shown = only(orch, project, chat)
    assert "protected on its host" in shown["merge"] and shown["push"] == shown["merge"]
    for way in landing.WAYS:
        with pytest.raises(OrchestratorError, match="protected on its host"):
            land(orch, project, chat, way)
    assert head(remote, "main") == before


def test_the_project_protects_a_branch_too(
    orch: Orchestrator, project: str, chat: str, repo: Path
) -> None:
    committed(repo, ".agents/config.yaml", "protected_branches: ['ma*']\n")
    with pytest.raises(OrchestratorError, match="`protected_branches` in main"):
        land(orch, project, chat)


def test_a_default_branch_not_known_here_is_asked_for(
    orch: Orchestrator, project: str, chat: str, repo: Path, remote: Path, gh: dict[str, Any]
) -> None:
    git(remote, "symbolic-ref", "HEAD", "refs/heads/main")
    git(repo, "fetch", "-q")
    git(repo, "remote", "set-head", "origin", "--delete")
    assert only(orch, project, chat)["merge"] is None
    assert git(repo, "symbolic-ref", "refs/remotes/origin/HEAD") == "refs/remotes/origin/main"


def test_a_host_that_cannot_say_counts_as_protected(
    orch: Orchestrator,
    project: str,
    chat: str,
    repo: Path,
    remote: Path,
    gh: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gh["protected"].unlink()
    assert only(orch, project, chat)["merge"] is None  # a remote that is on neither host
    monkeypatch.setattr(hosts, "name_of", lambda worktree: "GitHub")
    assert "counts as protected" in only(orch, project, chat)["merge"]


@pytest.mark.parametrize(
    ("url", "name"),
    [
        ("git@github.com:example/my-app.git", "GitHub"),
        ("https://gitlab.example.com/example/my-app.git", "GitLab"),
        ("https://git.example.com/github/my-app.git", None),
        ("/srv/github.com/my-app.git", None),
    ],
)
def test_a_host_is_known_by_its_address(repo: Path, url: str, name: str | None) -> None:
    git(repo, "remote", "add", "origin", url)
    assert hosts.name_of(repo) == name


def test_only_the_commits_you_saw_land(
    orch: Orchestrator, project: str, chat: str, tree: Path, repo: Path
) -> None:
    asked = seen(orch, project, chat)
    committed(tree, "later.py", "x\n")
    with pytest.raises(OrchestratorError, match="haven't seen"):
        orch.land(project, chat, "merge", asked)


def test_a_commit_of_yours_you_were_not_shown_is_never_pushed(
    orch: Orchestrator, project: str, chat: str, repo: Path, remote: Path, gh: dict[str, Any]
) -> None:
    asked = seen(orch, project, chat)
    committed(repo, "draft.py", "x\n")
    before = head(remote, "main")
    for way in landing.WAYS:
        with pytest.raises(OrchestratorError, match="has moved since you looked"):
            orch.land(project, chat, way, asked)
    assert head(remote, "main") == before


def test_nothing_lands_while_the_chat_works(
    orch: Orchestrator, project: str, chat: str, repo: Path
) -> None:
    orch.send(chat, "Go on")
    assert "at work" in only(orch, project, chat)["merge"]
    with pytest.raises(OrchestratorError, match="at work"):
        land(orch, project, chat)


def test_it_does_not_overlap_the_profiles_own_delivery(
    orch: Orchestrator, project: str, chat: str
) -> None:
    asked = seen(orch, project, chat)
    with git_deliver.alone(chat), pytest.raises(OrchestratorError, match="try again"):
        orch.land(project, chat, "merge", asked)


def test_only_the_owner_lands(
    orch: Orchestrator, project: str, chat: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked = seen(orch, project, chat)
    monkeypatch.setattr(owner, "_taken", "placeholder")
    for proof in (None, "wrong"):
        with pytest.raises(OrchestratorError, match="only the owner"):
            orch.land(project, chat, "merge", asked, proof)
        with pytest.raises(OrchestratorError, match="only the owner"):
            orch.set_land_base(project, chat, "main", proof)
        with pytest.raises(OrchestratorError, match="only the owner"):
            orch.mark_drafts_ready(project, chat, proof)
    monkeypatch.setenv(devserver.TURN_ENV, "1")
    with pytest.raises(OrchestratorError, match="only the owner"):
        orch.land(project, chat, "merge", asked, "placeholder")


@pytest.mark.parametrize(
    "given",
    [None, [], ["x"], [{"name": None, "base": "--web", "head": "0" * 40}], [{"base": "main"}]],
)
def test_what_you_give_is_checked(orch: Orchestrator, project: str, chat: str, given: Any) -> None:
    with pytest.raises(OrchestratorError, match="repositor"):
        orch.land(project, chat, "merge", given)


# -- another base, and a stack ---------------------------------------------------------------


def test_another_base_is_kept_and_used_by_every_way(
    orch: Orchestrator, project: str, chat: str, repo: Path, remote: Path, gh: dict[str, Any]
) -> None:
    git(repo, "push", "-q", "origin", "main:release")
    shown = orch.set_land_base(project, chat, "release")
    assert shown["chosen"] == "release" and shown["repos"][0]["base"] == "release"
    assert orch.pull_request_drafts(project, chat)["repos"][0]["base"] == "release"
    before = head(remote, "main")
    [landed] = land(orch, project, chat)
    assert head(remote, "release") == landed["commit"] and head(remote, "main") == before
    assert orch.set_land_base(project, chat, None)["chosen"] is None


def test_the_bases_to_pick_are_the_remotes_and_yours_but_no_chats(
    orch: Orchestrator, project: str, chat: str, repo: Path, remote: Path, gh: dict[str, Any]
) -> None:
    git(repo, "push", "-q", "origin", "main:release", "main:orch/old")
    git(repo, "branch", "mine")
    assert only(orch, project, chat)["branches"] == ["main", "mine", "release"]


def test_a_base_must_be_there(orch: Orchestrator, project: str, chat: str) -> None:
    with pytest.raises(OrchestratorError, match="no branch `nowhere`"):
        orch.set_land_base(project, chat, "nowhere")
    with pytest.raises(OrchestratorError, match="in itself"):
        orch.set_land_base(project, chat, "orch/chat")


@pytest.fixture
def second(orch: Orchestrator, folder: Path) -> tuple[str, str, Path, Path]:
    """Two chats of a folder of several repositories, each with a commit in backend."""
    first = orch.start_chat("my-app", "Build the login page")["chat"]["id"]
    then = orch.start_chat("my-app", "Style the login page")["chat"]["id"]
    roots = [workspace(orch, each)[1] / "backend" for each in (first, then)]
    commit(roots[0], "login.txt", "a\n")
    commit(roots[1], "style.txt", "b\n")
    for each in orch.store.active_runs():
        orch.store.finish_run(each.id, "done")
    return first, then, *roots


def branch(tree: Path) -> str:
    return git(tree, "symbolic-ref", "--short", "HEAD")


def test_work_is_stacked_on_another_chats_branch(
    orch: Orchestrator, folder: Path, second: tuple[str, str, Path, Path]
) -> None:
    first, then, below, above = second
    main = git(folder / "backend", "symbolic-ref", "--short", "HEAD")
    shown = orch.set_land_base("my-app", then, branch(below))
    assert shown["stack"] == [
        {"branch": branch(below), "chat": "Build the login page"},
        {"branch": main, "chat": None},
    ]
    assert [each["branch"] for each in shown["chats"]] == [branch(below)]
    with pytest.raises(OrchestratorError, match="stacked on this chat's work already"):
        orch.set_land_base("my-app", first, branch(above))

    before = head(folder / "backend", main)
    land(orch, "my-app", then)
    assert (below / "style.txt").is_file()  # in the other chat's worktree
    assert head(folder / "backend", main) == before


def test_what_was_stacked_follows_the_chat_that_lands(
    orch: Orchestrator, folder: Path, second: tuple[str, str, Path, Path]
) -> None:
    first, then, below, _ = second
    main = git(folder / "backend", "symbolic-ref", "--short", "HEAD")
    orch.set_land_base("my-app", then, branch(below))
    land(orch, "my-app", first)
    assert orch.land_options("my-app", then)["repos"][0]["base"] == main
    assert "now goes there too" in said(orch, then)[-1]


def test_the_other_chats_agents_are_not_changed_under(
    orch: Orchestrator, folder: Path, second: tuple[str, str, Path, Path]
) -> None:
    first, then, below, _ = second
    orch.set_land_base("my-app", then, branch(below))
    orch.send(first, "Go on")
    with pytest.raises(OrchestratorError, match="Build the login page"):
        land(orch, "my-app", then)


def test_a_pull_request_onto_a_chats_branch_pushes_that_first(
    orch: Orchestrator, project: str, chat: str, repo: Path, remote: Path, gh: dict[str, Any]
) -> None:
    git(repo, "branch", "orch/other")
    orch.set_land_base(project, chat, "orch/other")
    draft = orch.pull_request_drafts(project, chat)["repos"][0]
    assert draft["base"] == "orch/other" and "orch/other" in draft["branches"]
    orch.open_pull_request(project, chat, "orch/other", "x", "")
    assert head(remote, "orch/other") == head(repo, "orch/other")


def test_the_profile_pushes_no_other_chats_branch(
    orch: Orchestrator,
    project: str,
    tree: Path,
    repo: Path,
    remote: Path,
    gh: dict[str, Any],
    delivering: list,
) -> None:
    lead = ended(orch, project)
    git(repo, "branch", "orch/other")
    committed(tree, "login.py", "x\n")
    orch.set_land_base(project, lead, "orch/other")
    turn(orch, lead)
    deliver(orch, delivering)
    assert "`orch/other` is not on origin yet" in said(orch, lead, "error")[-1]
    assert "orch/other" not in git(remote, "branch")


# -- a folder of several repositories --------------------------------------------------------


def test_every_changed_repository_lands_in_one_action(
    orch: Orchestrator, folder: Path, second: tuple[str, str, Path, Path]
) -> None:
    first, _, below, _ = second
    commit(below.parent / "frontend", "page.txt", "p\n")
    landed = land(orch, "my-app", first)
    assert [each["name"] for each in landed] == ["backend", "frontend"]
    assert (folder / "backend/login.txt").is_file() and (folder / "frontend/page.txt").is_file()
    assert orch.chat_outcome("my-app", first)["next"] == "mark_done"


def test_none_lands_when_one_is_refused(
    orch: Orchestrator, folder: Path, second: tuple[str, str, Path, Path]
) -> None:
    first, _, below, _ = second
    commit(below.parent / "frontend", "page.txt", "p\n")
    commit(folder / "frontend", "page.txt", "other\n")
    before = head(folder / "backend")
    with pytest.raises(OrchestratorError, match=r"in frontend in `page\.txt`"):
        land(orch, "my-app", first)
    assert head(folder / "backend") == before


def test_what_stops_half_way_says_what_landed(
    orch: Orchestrator, folder: Path, second: tuple[str, str, Path, Path]
) -> None:
    first, _, below, _ = second
    commit(below.parent / "frontend", "page.txt", "p\n")
    (folder / "frontend/page.txt").write_text("not committed\n")
    with pytest.raises(OrchestratorError, match=r"Landed before that: `\S+` in backend"):
        land(orch, "my-app", first)
    (folder / "frontend/page.txt").unlink()
    left = [each for each in orch.land_options("my-app", first)["repos"] if not each["landed"]]
    assert [each["name"] for each in left] == ["frontend"]
    assert merged_chats(orch) == []
    asked = [{key: left[0][key] for key in ("name", "base", "tip", "head")}]
    orch.land("my-app", first, "merge", asked)  # the rest: now all of it has landed
    assert merged_chats(orch) == [first]


def merged_chats(orch: Orchestrator) -> list[str]:
    with orch.store.connection() as conn:
        return [row["chat_id"] for row in conn.execute("SELECT chat_id FROM chat_merges")]


# -- the profile -----------------------------------------------------------------------------


def test_a_profile_that_merges_directly_opens_no_pull_request(
    orch: Orchestrator,
    project: str,
    tree: Path,
    repo: Path,
    delivering: list,
    request: pytest.FixtureRequest,
) -> None:
    merging(orch, project, repo, ["main"], land="merge")
    request.getfixturevalue("remote")
    fake = request.getfixturevalue("gh")
    lead = ended(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    deliver(orch, delivering)
    assert said(orch, lead)[-1].startswith("It merged `orch/chat` into `main` (")
    assert not [call for call in fake["calls"]() if call.startswith("pr create")]
    assert orch.land_options(project, lead)["how"] == "merge"


def test_a_workflows_end_leaves_direct_work_to_you(
    orch: Orchestrator, project: str, tree: Path, remote: Path, gh: dict[str, Any]
) -> None:
    orch.set_automation_profile(project, dials={"land": "merge"})
    committed(tree, "login.py", "x\n")
    lead = ended(orch, project)
    assert said(orch, lead)[-1].endswith("lands work without a pull request: land `orch/chat`.")
    assert not [call for call in gh["calls"]() if call.startswith("pr create")]


def test_a_direct_profile_still_merges_only_into_the_list(
    orch: Orchestrator, project: str, tree: Path, repo: Path, delivering: list
) -> None:
    merging(orch, project, repo, [], land="merge")
    before = head(repo, "main")
    lead = ended(orch, project)
    (tree / "login.py").write_text("x\n")
    turn(orch, lead)
    deliver(orch, delivering)
    assert head(repo, "main") == before


# -- drafts, and the routes ------------------------------------------------------------------


def test_a_draft_is_pushed_to_and_marked_ready(
    orch: Orchestrator, project: str, chat: str, tree: Path, remote: Path, gh: dict[str, Any]
) -> None:
    with pytest.raises(OrchestratorError, match="no draft"):
        orch.mark_drafts_ready(project, chat)
    gh["open"].write_text(json.dumps([{"url": URL, "isDraft": True, "state": "OPEN"}]))
    [marked] = orch.mark_drafts_ready(project, chat)["marked"]
    assert marked == {"number": 7, "url": URL, "state": "open", "draft": False, "base": None}
    assert f"pr ready {URL}" in gh["calls"]()
    assert head(remote, "orch/chat") == head(tree)


def test_the_route_that_marks_drafts_ready_is_the_owners(
    orch: Orchestrator,
    project: str,
    chat: str,
    remote: Path,
    gh: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gh["open"].write_text(json.dumps([{"url": URL, "isDraft": True, "state": "OPEN"}]))
    client = TestClient(app, base_url="http://localhost")
    path = f"/api/projects/{project}/chats/{chat}/pull-request-ready"
    monkeypatch.setattr(owner, "_taken", "placeholder")
    refused = client.post(path, json={}, headers=ORIGIN)
    assert refused.status_code == 400 and "only the owner" in refused.json()["error"]
    proven = ORIGIN | {owner.HEADER: "placeholder"}
    with monkeypatch.context() as turn_:
        turn_.setenv(devserver.TURN_ENV, "1")
        assert client.post(path, json={}, headers=proven).status_code == 400
    assert not [call for call in gh["calls"]() if call.startswith("pr ready")]
    [marked] = client.post(path, json={}, headers=proven).json()["marked"]
    assert marked["number"] == 7 and marked["draft"] is False


def test_the_routes(orch: Orchestrator, project: str, chat: str, repo: Path) -> None:
    client = TestClient(app, base_url="http://localhost")
    path = f"/api/projects/{project}/chats/{chat}/land"
    [shown] = client.get(path).json()["repos"]
    foreign = {"Origin": "https://example.com"}
    assert client.post(path, json={}, headers=foreign).status_code == 403
    assert client.post(path, json={"way": "force"}, headers=ORIGIN).status_code == 400
    based = client.post(f"{path}-base", json={"branch": None}, headers=ORIGIN).json()
    assert based["chosen"] is None
    given = {"way": "push", "repos": [{key: shown[key] for key in ("name", "base", "tip", "head")}]}
    [landed] = client.post(path, json=given, headers=ORIGIN).json()["landed"]
    assert landed["commit"] == head(repo, "main")
