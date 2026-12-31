# ruff: noqa: F811  (the fixtures of the other tests, imported, are parameters here)
"""A project's branch flow (branch_flow.py, core/branch_flow.py, #784): where chats start and land,
and Release. The repositories are real, the remotes bare ones, and `gh` a script."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from test_chat_repos import chat, commit, folder, run_git  # noqa: F401  (fixtures)
from test_step_blocks import committed, git, identity  # noqa: F401  (fixtures)
from test_step_end import gh, remote  # noqa: F401  (fixtures)

from agentd import automation, branch_flow, landing, owner, permissions, repo_trees, runner
from agentd.core import launcher, step_end
from agentd.errors import OrchestratorError
from agentd.models import RunStatus
from agentd.providers.base import RunContext
from agentd.service import Orchestrator
from agentd.skill_lines import read
from agentd.web.app import app

# Chats on Auto run as one team, without a pick (conftest.team_chats).
pytestmark = pytest.mark.usefixtures("team_chats", "owner_commits")

ORIGIN = {"Origin": "http://localhost"}


def begun(orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch, **given: Any) -> str:
    """A new chat, whose turn does not run."""
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)
    return orch.start_chat(project, "Fix the login", provider="fake", workflow="team", **given)[
        "chat"
    ]["id"]


def only(orch: Orchestrator, project: str) -> dict[str, Any]:
    [repo] = orch.project_branch_flow(project)["repos"]
    return repo


def bare(repo: Path, at: Path) -> Path:
    """A remote with every branch of `repo`, whose default is main."""
    git(at.parent, "init", "-q", "--bare", str(at))
    git(repo, "remote", "add", "origin", str(at))
    git(repo, "push", "-q", "origin", "--all")
    return at


# -- which branches apply ------------------------------------------------------------------------


def test_with_nothing_chosen_it_is_the_default_branch(
    orch: Orchestrator, project: str, repo: Path, remote: Path
) -> None:
    git(repo, "checkout", "-q", "-b", "mine")  # what is checked out is not it
    shown = only(orch, project)
    assert shown["name"] is None
    assert shown["work"] == {"branch": "main", "source": "default", "skill": None}
    assert shown["release"]["branch"] == "main"
    assert shown["branches"] == ["main", "mine"]
    assert orch.project_branch_flow(project)["protected"] == []  # chats land straight into it


def test_a_branch_that_is_gone_falls_back_to_the_default(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    git(repo, "branch", "develop")
    orch.set_branch_flow(project, {"work": "develop"})
    assert only(orch, project)["work"] == {"branch": "develop", "source": "you", "skill": None}
    git(repo, "branch", "-D", "develop")
    shown = only(orch, project)
    assert (shown["work"]["branch"], shown["lacks"]) == ("main", "develop")


@pytest.mark.parametrize(
    ("changes", "why"),
    [
        ({"work": "nope"}, "there is no branch `nope`"),
        ({"repo": "api", "work": "main"}, "holds no repository 'api'"),
        ({"prefix": "x/"}, "'prefix' is one of"),
        ({"release_button": "yes"}, "true or false"),
        ({"other": 1}, "unknown: other"),
    ],
)
def test_what_can_not_be_is_refused(
    orch: Orchestrator, project: str, changes: dict[str, Any], why: str
) -> None:
    with pytest.raises(OrchestratorError, match=why):
        orch.set_branch_flow(project, changes)
    assert branch_flow.chosen(orch.store, project) == {}


def test_only_the_owner_changes_it(
    orch: Orchestrator, project: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(owner, "confirmed", lambda proof: proof == "s")
    with pytest.raises(OrchestratorError, match="only the owner"):
        orch.set_branch_flow(project, {"release_button": False})
    assert orch.set_branch_flow(project, {"release_button": False}, "s")["release_button"] is False


# -- chats start and land there ------------------------------------------------------------------


def test_a_chat_branches_from_the_work_branch_and_lands_there(
    orch: Orchestrator, project: str, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    git(repo, "checkout", "-q", "-b", "develop")
    committed(repo, "on-develop.py", "x\n")
    git(repo, "checkout", "-q", "main")
    orch.set_branch_flow(project, {"work": "develop"})
    lead = orch.agent(begun(orch, project, monkeypatch))
    assert lead.base_ref == "develop"
    worker = orch.create_agent(project, name="w", role="worker", parent_id=lead.id, worktree=True)
    assert worker.base_ref == "develop"
    runner.prepare_workspace(worker, orch.project(project))
    assert (Path(worker.cwd) / "on-develop.py").is_file()

    delivery = step_end.Delivery(str(repo), worker.cwd, worker.branch or "", "develop")
    monkeypatch.setattr("agentd.core.open_pr.deliveries", lambda orch, lead: [delivery])
    committed(Path(worker.cwd), "login.py", "x\n")
    for run in orch.store.runs_of(lead.id):  # it never ran, and holds the landing back
        orch.store.finish_run(run.id, RunStatus.DONE)
    options = orch.land_options(project, lead.id)
    [shown] = options["repos"]
    assert (shown["base"], shown["merge"]) == ("develop", None)
    asked = [{key: shown[key] for key in ("name", "base", "tip", "head")}]
    main = git(repo, "rev-parse", "main")
    [landed] = orch.land(project, lead.id, landing.MERGE, asked)["landed"]
    assert git(repo, "rev-parse", "develop") == landed["commit"]
    assert git(repo, "rev-parse", "main") == main


def test_the_branch_picked_for_a_chat_wins(
    orch: Orchestrator, project: str, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    git(repo, "branch", "develop")
    orch.set_branch_flow(project, {"work": "develop"})
    assert orch.agent(begun(orch, project, monkeypatch, branch="main")).base_ref == "main"


def test_a_work_branch_only_the_remote_has_is_started_from_and_not_tracked(
    orch: Orchestrator, project: str, repo: Path, remote: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    git(repo, "push", "-q", "origin", "main:develop")
    git(repo, "fetch", "-q", "origin")
    orch.set_branch_flow(project, {"work": "develop"})
    lead = orch.agent(begun(orch, project, monkeypatch))
    assert lead.base_ref == "origin/develop"
    worker = orch.create_agent(project, name="w", role="worker", parent_id=lead.id, worktree=True)
    runner.prepare_workspace(worker, orch.project(project))
    assert git(repo, "for-each-ref", "--format=%(upstream)", f"refs/heads/{worker.branch}") == ""


def test_a_work_branch_that_parted_from_the_remotes_is_started_from_as_it_is_here(
    orch: Orchestrator, project: str, repo: Path, remote: Path
) -> None:
    committed(repo, "theirs.py", "x\n")
    git(repo, "push", "-q", "origin", "main")
    there = orch.project(project)
    git(repo, "reset", "-q", "--hard", "HEAD~1")
    assert branch_flow.start_ref(orch.store, there, repo) == "origin/main"  # only behind
    committed(repo, "mine.py", "x\n")
    assert branch_flow.start_ref(orch.store, there, repo) == "main"


def test_in_a_folder_each_repository_has_its_own_and_one_without_it_falls_back(
    orch: Orchestrator, folder: Path
) -> None:
    run_git(folder / "frontend", "branch", "develop")
    run_git(folder / "frontend", "branch", "other")
    orch.set_branch_flow("my-app", {"repo": "frontend", "work": "develop"})
    run_git(folder / "frontend", "checkout", "-q", "other")
    shown = {each["name"]: each for each in orch.project_branch_flow("my-app")["repos"]}
    assert shown["frontend"]["work"]["branch"] == "develop"
    assert (shown["backend"]["work"]["branch"], shown["backend"]["lacks"]) == ("trunk", "develop")
    lead, _ = chat(orch, "TOUCH frontend/new.txt")
    bases = {tree.name: tree.base_ref for tree in repo_trees.read(orch.store, lead)}
    assert bases == {"backend": "trunk", "frontend": "develop"}


# -- what the chats' branches are called -----------------------------------------------------------


def test_the_chats_branches_can_begin_with_feature(orch: Orchestrator, folder: Path) -> None:
    orch.set_branch_flow("my-app", {"prefix": "feature/"})
    lead, _ = chat(orch, "Show the odds")
    branches = {tree.branch for tree in repo_trees.read(orch.store, lead)}
    [branch] = branches
    assert branch.startswith("feature/")
    # It is a chat's: no base to offer, whatever its name.
    shown = orch.project_branch_flow("my-app")["repos"]
    assert all(branch not in each["branches"] for each in shown)


def test_a_branch_named_like_the_prefix_refuses_it(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    git(repo, "branch", "feature")
    with pytest.raises(OrchestratorError, match="there is a branch `feature`"):
        orch.set_branch_flow(project, {"prefix": "feature/"})


# -- skills --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "said"),
    [
        ("Branch from `develop`.", {"work_branch": "develop"}),
        ("Create a feature branch off develop.", {"work_branch": "develop"}),
        ("When the tests pass, open a pull request into `develop`.", {"work_branch": "develop"}),
        ("Open a PR from your branch into develop.", {"work_branch": "develop"}),
        (
            "Open a pull request from `develop` into `main`.",
            {"work_branch": "develop", "release_branch": "main"},
        ),
        ("Never branch from main.", {}),
        ("If you are asked, open a pull request into main.", {}),
        ("Open a pull request.", {}),
    ],
)
def test_what_a_skill_says_of_the_branches(text: str, said: dict[str, str]) -> None:
    found = {dial: value for dial, value, _, _ in read({}, text) if dial.endswith("_branch")}
    assert found == said


def test_a_skill_wins_until_the_owner_does(orch: Orchestrator, project: str, repo: Path) -> None:
    git(repo, "branch", "develop")
    skill = repo / ".claude/skills/ship/SKILL.md"
    skill.parent.mkdir(parents=True)
    skill.write_text("---\nname: ship\ndescription: x\n---\nBranch from `develop`.\n")
    work = only(orch, project)["work"]
    assert (work["branch"], work["source"]) == ("develop", "skill")
    assert (work["skill"]["skill"], work["skill"]["line"]) == ("ship", "Branch from develop.")

    automation.overrule(orch.store, project, "work_branch", work["skill"]["file"], True)
    now = only(orch, project)["work"]
    assert (now["branch"], now["source"], now["skill"]) == ("main", "default", work["skill"])
    [line] = branch_flow.overruled_lines(orch.store, orch.project(project))
    assert "do not follow the `ship` skill" in line


def test_a_branch_a_skill_names_that_is_not_there_says_nothing(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    skill = repo / ".claude/skills/ship/SKILL.md"
    skill.parent.mkdir(parents=True)
    skill.write_text("---\nname: ship\ndescription: x\n---\nBranch from the default branch.\n")
    assert only(orch, project)["work"]["skill"] is None


# -- the release branch is protected ----------------------------------------------------------------


def test_agents_can_not_push_to_the_release_branch(
    orch: Orchestrator, project: str, repo: Path, tmp_path: Path
) -> None:
    git(repo, "branch", "develop")
    orch.set_branch_flow(project, {"work": "develop"})
    assert orch.project_branch_flow(project)["protected"] == ["main"]
    names = tuple(branch_flow.protected_in(orch.store, orch.project(project)))
    assert names == ("main",)
    denied = [permissions.expression(each) for each in permissions.pushes_to("main")]

    def refused(command: str) -> bool:
        return any(re.fullmatch(each, command) for each in denied)

    for command in (
        "git push origin main",
        "git push origin HEAD:main",
        "git -C backend push origin develop:refs/heads/main",
        "git push origin main --no-verify",
    ):
        assert refused(command), command
    for command in ("git push origin develop", "git push -u origin orch/main-menu", "git push"):
        assert not refused(command), command


@pytest.mark.parametrize(
    ("line", "names"),
    [
        ("Branch from `main`.", ["main"]),
        ("Open a pull request from `develop` into `staging`.", ["main", "staging"]),
    ],
)
def test_a_skill_can_not_lift_the_protection(
    orch: Orchestrator, project: str, repo: Path, line: str, names: list[str]
) -> None:
    git(repo, "branch", "develop")
    git(repo, "branch", "staging")
    orch.set_branch_flow(project, {"work": "develop", "release": "main"})
    skill = repo / ".claude/skills/ship/SKILL.md"
    skill.parent.mkdir(parents=True)
    skill.write_text(f"---\nname: ship\ndescription: x\n---\n{line}\n")
    assert orch.project_branch_flow(project)["protected"] == names


def test_nothing_is_merged_into_the_release_branch_by_itself(
    orch: Orchestrator, project: str, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    git(repo, "branch", "develop")
    orch.set_branch_flow(project, {"work": "develop"})
    lead = orch.agent(begun(orch, project, monkeypatch, branch="main"))
    monkeypatch.setattr(step_end, "_may_merge", lambda each, profile: (None, "main"))
    work = step_end.Delivery(str(repo), str(repo), "orch/x", "main")
    with pytest.raises(step_end.EndError, match="`main` is the release branch"):
        step_end.merge_all(orch.store, lead, [work], lambda tips=None: None)


def test_the_turns_deny_list_has_them() -> None:
    ctx = RunContext.__new__(RunContext)
    object.__setattr__(ctx, "protected_branches", ("main",))
    assert set(ctx.denied) == {*permissions.DENIED, *permissions.pushes_to("main")}


# -- Release ----------------------------------------------------------------------------------------


def test_release_opens_one_pull_request_from_work_into_release(
    orch: Orchestrator, project: str, repo: Path, remote: Path, gh: dict[str, Any]
) -> None:
    git(repo, "checkout", "-q", "-b", "develop")
    committed(repo, "one.py", "x\n")
    git(repo, "push", "-q", "origin", "develop")
    committed(repo, "two.py", "x\n")  # only here
    orch.set_branch_flow(project, {"work": "develop"})
    shown = only(orch, project)
    assert (shown["ahead"], shown["unpushed"]) == (1, 1)

    [made] = orch.release(project)["repos"]
    assert (made["number"], made["opened"], made["error"], made["commits"]) == (7, True, None, 1)
    [call] = [each for each in gh["calls"]() if each.startswith("pr create")]
    assert "--head develop --base main --title Release develop into main" in call
    assert gh["body"].read_text() == "## Commits\n\n- one.py\n"

    url = "https://github.com/example/my-app/pull/9"
    other = {"url": url, "isDraft": False, "state": "OPEN", "baseRefName": "staging"}
    gh["open"].write_text(json.dumps([other]))
    assert orch.release(project)["repos"][0]["opened"] is True  # into another branch: not it
    gh["open"].write_text(json.dumps([other | {"baseRefName": "main"}]))
    [there] = orch.release(project)["repos"]
    assert (there["number"], there["opened"]) == (9, False)


def test_nothing_ahead_is_nothing_to_release(
    orch: Orchestrator, project: str, repo: Path, remote: Path, gh: dict[str, Any]
) -> None:
    with pytest.raises(OrchestratorError, match="nothing to release"):
        orch.release(project)
    git(repo, "checkout", "-q", "-b", "develop")
    committed(repo, "one.py", "x\n")
    git(repo, "push", "-q", "origin", "develop")
    orch.set_branch_flow(project, {"work": "develop"})
    # The last release was merged as one commit: other commits, the same files.
    git(repo, "checkout", "-q", "main")
    git(repo, "merge", "-q", "--squash", "develop")
    git(repo, "commit", "-q", "-m", "Release")
    git(repo, "push", "-q", "origin", "main")
    assert only(orch, project)["ahead"] == 0
    with pytest.raises(OrchestratorError, match="nothing to release"):
        orch.release(project)


def test_release_covers_every_repository_with_changes_and_a_failure_stops_no_other(
    orch: Orchestrator, folder: Path, tmp_path: Path, gh: dict[str, Any]
) -> None:
    for name, main in (("backend", "trunk"), ("frontend", "main")):
        run_git(folder / name, "checkout", "-q", "-b", "develop")
        commit(folder / name, f"{name}.txt")
        run_git(folder / name, "checkout", "-q", main)
        changes = {"repo": name, "work": "develop", "release": main}
        orch.set_branch_flow("my-app", changes)
    bare(folder / "frontend", tmp_path / "frontend.git")  # backend has no remote
    done = {each["name"]: each for each in orch.release("my-app")["repos"]}
    assert done["frontend"]["number"] == 7 and done["frontend"]["error"] is None
    assert "no remote" in done["backend"]["error"] and done["backend"]["url"] is None


def test_a_work_branch_that_is_not_pushed_says_so(
    orch: Orchestrator, project: str, repo: Path, remote: Path, gh: dict[str, Any]
) -> None:
    git(repo, "branch", "develop")
    orch.set_branch_flow(project, {"work": "develop"})
    [done] = orch.release(project)["repos"]
    assert done["error"] == "`develop` is not on origin: push it first"


# -- the API and older databases -----------------------------------------------------------------


def test_the_api_reads_changes_and_releases(
    orch: Orchestrator, project: str, repo: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    git(repo, "branch", "develop")
    with TestClient(app, base_url="http://localhost") as client:
        at = f"/api/projects/{project}/branch-flow"
        assert client.get(at).json()["prefix"] == "orch/"
        changed = client.post(at, json={"work": "develop"}, headers=ORIGIN).json()
        assert changed["repos"][0]["work"]["branch"] == "develop"
        back = client.post(at, json={"work": None}, headers=ORIGIN).json()
        assert back["repos"][0]["work"]["source"] == "default"
        assert client.post(at, json={"work": 3}, headers=ORIGIN).status_code == 400
        refused = client.post(f"/api/projects/{project}/release", json={}, headers=ORIGIN)
        assert "nothing to release" in refused.json()["error"]
