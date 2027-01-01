# ruff: noqa: F811  (the fixtures of the other tests, imported, are parameters here)
"""Quick actions (core/quick_actions.py, quick_plans.py): what a chat's lead does with Git and pull
requests on the owner's checkouts. The repositories are real, their remotes bare ones, and `gh` a
script."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient
from test_chat_repos import commit, folder, run_git  # noqa: F401  (fixtures)
from test_hosts import GITHUB_PR, cli  # noqa: F401  (fixtures)
from test_new_pull import ORIGIN, created, repos  # noqa: F401  (fixtures)

from agentd import (
    automation,
    branch_flow,
    decisions,
    devserver,
    git,
    mcp_server,
    overnight,
    owner,
    plans,
    record,
)
from agentd.core import overnight as overnight_ops
from agentd.core import quick_actions
from agentd.models import Agent
from agentd.service import Orchestrator, OrchestratorError
from agentd.web.app import app

pytestmark = pytest.mark.usefixtures("repos")


@pytest.fixture
def lead(orch: Orchestrator, repos: Path, monkeypatch: pytest.MonkeyPatch) -> Agent:
    monkeypatch.setattr(orch, "_launch", lambda run: None)
    chat = orch.start_chat("my-app", "Do it", provider="fake")["chat"]["id"]
    for run in orch.store.active_runs(chat):
        orch.store.finish_run(run.id, "done")
    return orch.agent(chat)


def allow(orch: Orchestrator, *branches: str) -> None:
    automation.change(orch.store, "my-app", preset="autopilot", merge_branches=list(branches))


def card(orch: Orchestrator, asked: dict[str, Any]) -> dict[str, Any]:
    decision = decisions.get(orch.store, asked["decision_id"])
    assert decision and decision.candidate and decision.state == decisions.OPEN
    return decision.candidate


def confirm(orch: Orchestrator, asked: dict[str, Any]) -> str:
    """The owner's OK; what the lead is told."""
    done = orch.answer_decision(asked["decision_id"], "1")
    run = orch.store.get_run(done["run_id"])
    assert run
    return run.prompt


def tip(repo: Path, name: str) -> str:
    return git.git(repo, "rev-parse", name)


def notes(orch: Orchestrator, lead: Agent) -> list[str]:
    return [each.text or "" for each in record.entries(orch.store, lead.id, None, 100)[0]]


# -- the card ---------------------------------------------------------------------------------


def test_a_pull_request_in_each_repository_waits_on_one_card(
    orch: Orchestrator, repos: Path, lead: Agent, cli: dict[str, Any]
) -> None:
    asked = orch.quick_action(
        lead.id, "open_pull_request", branch="develop", base="main", title="Release 2.5"
    )
    assert asked["skipped"] == {"backend": "develop and main are the same"}
    assert asked["asks"] == "Your profile asks before pull requests."
    assert created(cli) == []

    shown = card(orch, asked)
    assert (shown["heading"], shown["confirm"]) == ("Open a pull request", "Open it")
    front, back = shown["repos"]
    assert (front["source"], front["target"]) == ("develop", "main")
    assert (front["name"], front["commits"], front["files"]) == ("frontend", 2, 2)
    assert (back["name"], back["skipped"]) == ("backend", "develop and main are the same")
    assert shown["commands"] == ["gh pr create --base main --head develop (frontend)"]
    assert orch.chat_list("my-app")[0]["state"] == "waiting"

    told = confirm(orch, asked)
    assert "The owner confirmed it" in told and f"Opened [#7]({GITHUB_PR}) in `frontend`." in told
    assert len(created(cli)) == 1
    assert f"Opened [#7]({GITHUB_PR}) in `frontend`." in notes(orch, lead)


def test_the_text_of_the_card_says_the_same(orch: Orchestrator, lead: Agent) -> None:
    orch.quick_action(lead.id, "open_pull_request", branch="develop", base="main", title="Release")
    [listed] = orch.list_decisions()
    assert listed["question"].splitlines() == [
        "Open a pull request?",
        "- Title: Release",
        "- `frontend`: `develop` → `main`, 2 commits, 2 files",
        "- `backend`: skipped, develop and main are the same",
        "- `gh pr create --base main --head develop (frontend)`",
    ]
    assert listed["options"] == ["Open it", "Cancel"]
    assert listed["without_answer"] == "Nothing is changed until you answer."
    assert not {"request", "seen"} & set(listed["candidate"])


@pytest.mark.parametrize(
    ("answer", "said"), [("Cancel", ""), ("Into develop please", "The owner says: Into develop")]
)
def test_a_cancelled_card_does_nothing(
    orch: Orchestrator, repos: Path, lead: Agent, answer: str, said: str
) -> None:
    asked = orch.quick_action(lead.id, "create_branch", branch="fix", base="develop")
    done = orch.answer_decision(asked["decision_id"], answer)
    told = orch.store.get_run(done["run_id"]).prompt
    assert "nothing was done" in told and said in told
    assert not git.branch_exists(repos / "frontend", "fix")


def test_only_the_owner_confirms(
    orch: Orchestrator, repos: Path, lead: Agent, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked = orch.quick_action(lead.id, "create_branch", branch="fix", base="develop")
    monkeypatch.setenv(owner.ENV, "s3cret")
    with TestClient(app, base_url="http://localhost") as client:
        path = f"/api/decisions/{asked['decision_id']}/answer"
        refused = client.post(path, json={"answer": "1"}, headers=ORIGIN)
        assert refused.status_code == 400 and "only the owner" in refused.text
    monkeypatch.delenv(owner.ENV)
    monkeypatch.setenv(devserver.TURN_ENV, "1-abc")  # `cuadrilla decide` inside a turn
    with pytest.raises(OrchestratorError, match="only the owner"):
        orch.answer_decision(asked["decision_id"], "1")
    with pytest.raises(OrchestratorError, match="only the owner"):
        orch.retitle_quick_action(asked["decision_id"], "x")
    assert not git.branch_exists(repos / "frontend", "fix")


def test_overnight_mode_leaves_it_to_the_owner(orch: Orchestrator, lead: Agent) -> None:
    asked = orch.quick_action(lead.id, "create_branch", branch="fix", base="develop")
    orch.start_overnight("07:00")
    assert overnight.active(orch.store)
    decision = decisions.get(orch.store, asked["decision_id"])
    assert decision and not overnight_ops.answer(orch, decision)
    assert card(orch, asked)


def test_an_answer_to_an_older_card_does_nothing(
    orch: Orchestrator, repos: Path, lead: Agent
) -> None:
    (repos / "frontend" / "new.ts").write_text("x\n")
    asked = orch.quick_action(lead.id, "commit", files=["frontend/new.ts"], title="Add it")
    old = card(orch, asked)["version"]
    (repos / "frontend" / "new.ts").write_text("other\n")
    with pytest.raises(OrchestratorError, match="something changed"):  # the file's own text too
        orch.answer_decision(asked["decision_id"], "1", version=old)
    assert card(orch, asked)["version"] != old
    with pytest.raises(OrchestratorError, match="something changed"):
        orch.answer_decision(asked["decision_id"], "1", version=old)
    assert git.git(repos / "frontend", "log", "-1", "--format=%s") == "banner.ts"
    orch.answer_decision(asked["decision_id"], "1", version=card(orch, asked)["version"])
    assert git.git(repos / "frontend", "log", "-1", "--format=%s") == "Add it"


def test_a_token_in_a_message_is_not_committed(
    orch: Orchestrator, repos: Path, lead: Agent
) -> None:
    (repos / "frontend" / "new.ts").write_text("x\n")
    secret = "ghp_" + "a1B2" * 9
    asked = orch.quick_action(
        lead.id, "commit", files=["frontend/new.ts"], title="Add it", body=f"With {secret}"
    )
    confirm(orch, asked)
    assert secret not in git.git(repos / "frontend", "log", "-1", "--format=%B")


def test_the_same_asked_again_is_the_same_card(orch: Orchestrator, lead: Agent) -> None:
    first = orch.quick_action(lead.id, "create_branch", branch="fix", base="develop")
    again = orch.quick_action(lead.id, "create_branch", branch="fix", base="develop")
    other = orch.quick_action(lead.id, "create_branch", branch="fix-2", base="develop")
    assert first["decision_id"] == again["decision_id"] != other["decision_id"]
    pull = {"branch": "develop", "base": "main", "title": "Release"}
    first = orch.quick_action(lead.id, "open_pull_request", **pull)
    orch.retitle_quick_action(first["decision_id"], "Release 2.5")
    again = orch.quick_action(lead.id, "open_pull_request", **pull)
    assert first["decision_id"] == again["decision_id"]
    assert card(orch, again)["title"] == "Release 2.5"


def test_what_moved_since_the_card_shows_anew_before_it_is_done(
    orch: Orchestrator, repos: Path, lead: Agent, cli: dict[str, Any]
) -> None:
    asked = orch.quick_action(
        lead.id, "open_pull_request", branch="develop", base="main", title="Release"
    )
    commit(repos / "frontend", "late.ts")
    run_git(repos / "frontend", "push", "-q", "origin", "develop")
    with pytest.raises(OrchestratorError, match="something changed"):
        orch.answer_decision(asked["decision_id"], "1")
    assert created(cli) == []
    assert card(orch, asked)["repos"][0]["commits"] == 3
    confirm(orch, asked)
    assert len(created(cli)) == 1


def test_the_owner_changes_the_title(orch: Orchestrator, lead: Agent, cli: dict[str, Any]) -> None:
    asked = orch.quick_action(
        lead.id, "open_pull_request", branch="develop", base="main", title="Release"
    )
    with TestClient(app, base_url="http://localhost") as client:
        path = f"/api/decisions/{asked['decision_id']}/title"
        assert client.post(path, json={"title": " "}, headers=ORIGIN).status_code == 400
        saved = client.post(path, json={"title": "Release  2.5"}, headers=ORIGIN)
        assert saved.status_code == 200
    assert card(orch, asked)["title"] == "Release 2.5"
    confirm(orch, asked)
    [call] = created(cli)
    assert call[call.index("--title") + 1] == "Release 2.5"


def test_what_fails_in_one_repository_says_what_was_done(
    orch: Orchestrator, repos: Path, lead: Agent, monkeypatch: pytest.MonkeyPatch
) -> None:
    allow(orch)
    real = git.git

    def broken(repo: Any, *args: str, **more: Any) -> str:
        if args[0] == "branch" and Path(repo).name == "frontend":
            raise git.GitError("disk full")
        return real(repo, *args, **more)

    monkeypatch.setattr(git, "git", broken)
    with pytest.raises(
        OrchestratorError, match=r"Made `fix` in `backend`.*failed in `frontend`: disk"
    ):
        orch.quick_action(lead.id, "create_branch", branch="fix", base="develop")
    assert git.branch_exists(repos / "backend", "fix")
    assert any("It failed in `frontend`: disk full." in note for note in notes(orch, lead))


# -- who may, and what the profile allows ---------------------------------------------------------


def test_a_planning_lead_and_a_worker_change_nothing(orch: Orchestrator, lead: Agent) -> None:
    worker = orch.create_agent("my-app", role="worker", provider="fake")
    with pytest.raises(OrchestratorError, match="only the lead"):
        orch.quick_action(worker.id, "create_branch", branch="fix")
    orch.store.set_plan_state(lead.id, plans.PLANNING)
    with pytest.raises(OrchestratorError, match="planning"):
        orch.quick_action(lead.id, "create_branch", branch="fix")


def test_only_a_projects_lead_gets_the_tools(orch: Orchestrator, lead: Agent) -> None:
    worker = orch.create_agent("my-app", role="worker", provider="fake")
    tools = set(mcp_server.LEAD_TOOLS)
    assert not tools & set(mcp_server.removed_tools(lead.id))
    for caller in (worker.id, None, "orchestrator"):
        assert tools <= set(mcp_server.removed_tools(caller))


def test_autopilot_acts_without_a_card(
    orch: Orchestrator, repos: Path, lead: Agent, monkeypatch: pytest.MonkeyPatch
) -> None:
    allow(orch)
    monkeypatch.setenv("ORCH_AGENT_ID", lead.id)
    done = mcp_server.quick_action("create_branch", branch="fix", base="develop")
    assert done == {"done": "Made `fix` in `backend` from `develop` "
        f"({tip(repos / 'backend', 'develop')[:9]}); made `fix` in `frontend` from `develop` "
        f"({tip(repos / 'frontend', 'develop')[:9]}).", "skipped": {}}  # fmt: skip
    assert orch.list_decisions() == []
    assert tip(repos / "frontend", "fix") == tip(repos / "frontend", "develop")
    assert git.head_branch(repos / "frontend") == "develop"


def test_each_action_asks_by_its_own_dial(orch: Orchestrator, repos: Path, lead: Agent) -> None:
    commit(repos / "frontend", "late.ts")
    allow(orch)

    def asks(action: str, **asked: Any) -> bool:
        found = orch.quick_action(lead.id, action, repos=["frontend"], **asked)
        return "decision_id" in found

    automation.change(orch.store, "my-app", dials={"push": "pr"})
    assert asks("push", branch="develop")
    automation.change(orch.store, "my-app", dials={"push": "commit"})
    assert not asks("push", branch="develop")
    automation.change(orch.store, "my-app", dials={"pull_request": "draft"})
    assert asks("open_pull_request", branch="develop", base="main", title="x")
    automation.change(orch.store, "my-app", dials={"commit": "you"})
    assert asks("cherry_pick", commits=["develop"], base="main")
    assert not asks("create_branch", branch="fix")


def test_a_merge_without_a_card_needs_the_list_and_the_repositorys_word(
    orch: Orchestrator, repos: Path, lead: Agent
) -> None:
    allow(orch, "main")
    asked = orch.quick_action(lead.id, "merge", branch="develop", base="main")
    assert "decision_id" in asked  # `allow_merge` is off
    settings(repos / "frontend", "allow_merge: true\n")
    done = orch.quick_action(lead.id, "merge", branch="develop", base="main", repos=["frontend"])
    assert done["done"] == "Merged `develop` into `main` in `frontend`, not pushed."


def settings(repo: Path, text: str) -> None:
    """The project's settings, committed on the remote's default branch."""
    branch = git.head_branch(repo)
    run_git(repo, "switch", "-q", "main")
    (repo / ".agents").mkdir(exist_ok=True)
    commit(repo, ".agents/config.yaml", text)
    run_git(repo, "push", "-q", "origin", "main")
    run_git(repo, "switch", "-q", str(branch))


# -- protected branches -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("action", "asked"),
    [
        ("merge", {"branch": "develop", "base": "main"}),
        ("cherry_pick", {"commits": ["develop"], "base": "main"}),
        ("push", {"branch": "main"}),
        ("rebase", {"branch": "main", "base": "develop"}),
    ],
)
@pytest.mark.parametrize("how", ["the project", "the flow"])
def test_a_protected_branch_is_refused_under_every_profile(
    orch: Orchestrator, repos: Path, lead: Agent, action: str, asked: dict[str, Any], how: str
) -> None:
    front = repos / "frontend"
    if how == "the project":
        settings(front, "allow_merge: true\nprotected_branches: [main]\n")
    else:
        branch_flow.choose(orch.store, "my-app", "frontend", {"work_branch": "develop"})
    if action == "push":
        run_git(front, "switch", "-q", "main")
        commit(front, "hotfix.ts")
    before = tip(front, "main")
    for preset in ("review", "autopilot"):
        automation.change(orch.store, "my-app", preset=preset, merge_branches=["main"])
        with pytest.raises(OrchestratorError, match="protected"):
            orch.quick_action(lead.id, action, repos=["frontend"], **asked)
    assert tip(front, "main") == before
    assert orch.list_decisions() == []


def test_one_protected_since_the_card_is_refused_as_it_is_confirmed(
    orch: Orchestrator, repos: Path, lead: Agent
) -> None:
    asked = orch.quick_action(lead.id, "merge", branch="develop", base="main")
    before = tip(repos / "frontend", "main")
    branch_flow.choose(orch.store, "my-app", "frontend", {"work_branch": "develop"})
    with pytest.raises(OrchestratorError, match="protected"):
        orch.answer_decision(asked["decision_id"], "1")
    assert tip(repos / "frontend", "main") == before
    assert card(orch, asked)


def test_a_pull_request_into_a_protected_branch_may_be_opened_not_merged(
    orch: Orchestrator, repos: Path, lead: Agent, cli: dict[str, Any]
) -> None:
    branch_flow.choose(orch.store, "my-app", "frontend", {"work_branch": "develop"})
    orch.quick_action(lead.id, "open_pull_request", branch="develop", base="main", title="x")
    cli["answer"]("gh", "pr view", pull())
    with pytest.raises(OrchestratorError, match="protected"):
        orch.quick_action(lead.id, "merge_pull_request", number=7, repos=["frontend"])


# -- branches, commits and moves ------------------------------------------------------------------


def test_switching_takes_the_branch_of_the_remote_or_makes_it(
    orch: Orchestrator, repos: Path, lead: Agent
) -> None:
    allow(orch)
    front = repos / "frontend"
    run_git(front, "push", "-q", "origin", "develop:theirs")
    done = orch.quick_action(lead.id, "switch_branch", branch="theirs")
    assert done["skipped"] == {"backend": "there is no branch theirs"}
    assert git.head_branch(front) == "theirs"
    assert git.git(front, "rev-parse", "--abbrev-ref", "theirs@{upstream}") == "origin/theirs"
    orch.quick_action(lead.id, "switch_branch", branch="new", base="main")
    assert git.head_branch(front) == git.head_branch(repos / "backend") == "new"
    assert tip(front, "new") == tip(front, "main")


def test_a_switch_that_would_lose_changes_is_refused_and_others_stay(
    orch: Orchestrator, repos: Path, lead: Agent
) -> None:
    allow(orch)
    front = repos / "frontend"
    (front / "code.txt").write_text("mine\n")
    (front / "export.ts").write_text("mine\n")
    with pytest.raises(OrchestratorError, match="in the way: `export.ts`"):
        orch.quick_action(lead.id, "switch_branch", branch="main", repos=["frontend"])
    run_git(front, "checkout", "-q", "export.ts")
    orch.quick_action(lead.id, "switch_branch", branch="main", repos=["frontend"])
    assert (front / "code.txt").read_text() == "mine\n"


def test_a_commit_takes_the_chosen_files_alone(
    orch: Orchestrator, repos: Path, lead: Agent
) -> None:
    front = repos / "frontend"
    (front / "src").mkdir()
    for name in ("src/a.ts", "src/b.ts", "other.ts"):
        (front / name).write_text("x\n")
    run_git(front, "add", "other.ts")
    asked = orch.quick_action(
        lead.id, "commit", files=["frontend/src"], title="Add it", body="Because."
    )
    shown = card(orch, asked)
    assert shown["heading"] == "Commit 2 files"
    assert shown["repos"][0]["names"] == ["src/a.ts", "src/b.ts"]
    confirm(orch, asked)
    assert git.git(front, "log", "-1", "--format=%B").strip() == "Add it\n\nBecause."
    assert git.git(front, "status", "--porcelain") == "A  other.ts"


@pytest.mark.parametrize(
    ("files", "why"),
    [
        (["frontend/.env"], "may hold secrets"),
        (["frontend/code.txt"], "no changes"),
        (["../x"], "not a path inside"),
        (["/etc/hosts"], "not a path inside"),
        (["compose.yml"], "names no file of a repository"),
    ],
)
def test_files_that_cannot_be_committed(
    orch: Orchestrator, repos: Path, lead: Agent, files: list[str], why: str
) -> None:
    (repos / "frontend" / ".env").write_text("x\n")
    with pytest.raises(OrchestratorError, match=why):
        orch.quick_action(lead.id, "commit", files=files, title="x")


def test_a_merge_leaves_the_checkout_and_the_remote_be(
    orch: Orchestrator, repos: Path, lead: Agent
) -> None:
    front = repos / "frontend"
    run_git(front, "switch", "-q", "main")
    commit(front, "hotfix.ts")
    run_git(front, "push", "-q", "origin", "main")
    run_git(front, "switch", "-q", "develop")
    theirs = tip(front, "origin/main")
    asked = orch.quick_action(lead.id, "merge", branch="develop", base="main")
    confirm(orch, asked)
    assert git.git(front, "log", "-1", "--format=%P", "main").split() == [
        theirs,
        tip(front, "develop"),
    ]
    assert git.head_branch(front) == "develop" and tip(front, "origin/main") == theirs


def clash(repo: Path) -> None:
    """`main` and `develop` both change code.txt."""
    commit(repo, "code.txt", "ours\n")
    run_git(repo, "switch", "-q", "main")
    commit(repo, "code.txt", "theirs\n")
    run_git(repo, "switch", "-q", "develop")


@pytest.mark.parametrize(
    ("action", "asked"),
    [
        ("merge", {"branch": "develop", "base": "main"}),
        ("rebase", {"branch": "develop", "base": "main"}),
        ("cherry_pick", {"commits": ["develop"], "base": "main"}),
    ],
)
def test_a_conflict_is_told_before_anything_changes(
    orch: Orchestrator, repos: Path, lead: Agent, action: str, asked: dict[str, Any]
) -> None:
    front = repos / "frontend"
    clash(front)
    before = tip(front, "main"), tip(front, "develop")
    with pytest.raises(
        OrchestratorError, match=r"conflicts with `main` in `?frontend`? in `code.txt`"
    ):
        orch.quick_action(lead.id, action, repos=["frontend"], **asked)
    assert (tip(front, "main"), tip(front, "develop")) == before
    assert git.git(front, "status", "--porcelain") == ""


def test_the_last_commit_goes_onto_a_branch_not_checked_out(
    orch: Orchestrator, repos: Path, lead: Agent
) -> None:
    front = repos / "frontend"
    run_git(front, "branch", "release", "main")
    asked = orch.quick_action(
        lead.id, "cherry_pick", commits=["develop"], base="release", repos=["frontend"]
    )
    assert card(orch, asked)["repos"][0]["names"][0].endswith(" banner.ts")
    confirm(orch, asked)
    assert git.git(front, "log", "--format=%s", "main..release") == "banner.ts"
    assert git.git(front, "ls-tree", "--name-only", "release").split() == ["banner.ts", "code.txt"]
    with pytest.raises(OrchestratorError, match="release has that already"):
        orch.quick_action(lead.id, "cherry_pick", commits=["develop"], base="release")


def test_a_rebase_keeps_authors_and_the_files_being_worked_on(
    orch: Orchestrator, repos: Path, lead: Agent
) -> None:
    front = repos / "frontend"
    run_git(front, "switch", "-q", "main")
    commit(front, "hotfix.ts")
    run_git(front, "switch", "-q", "develop")
    (front / "scratch.txt").write_text("mine\n")
    args = ("log", "--format=%an %ae %ad %s", "--reverse")
    before = git.git(front, *args, "main..develop")
    asked = orch.quick_action(lead.id, "rebase", branch="develop", base="main", repos=["frontend"])
    [row] = card(orch, asked)["repos"]
    assert row["checkout"] == str(front) and "by force" in row["notes"][0]
    confirm(orch, asked)
    assert git.git(front, *args, "main..develop") == before
    assert git.is_ancestor(front, "main", "develop")
    assert (front / "hotfix.ts").exists() and (front / "scratch.txt").exists()
    assert git.git(front, "status", "--porcelain") == "?? scratch.txt"


def test_a_merge_commit_is_not_picked(orch: Orchestrator, repos: Path, lead: Agent) -> None:
    front = repos / "frontend"
    run_git(front, "switch", "-q", "-c", "side", "main")
    commit(front, "side.ts")
    run_git(front, "merge", "-q", "--no-ff", "-m", "both", "develop")
    with pytest.raises(OrchestratorError, match="is a merge"):
        orch.quick_action(lead.id, "cherry_pick", commits=["side"], base="main", repos=["frontend"])


def test_a_push_is_a_fast_forward_and_never_forced(
    orch: Orchestrator, repos: Path, lead: Agent, tmp_path: Path
) -> None:
    allow(orch)
    front = repos / "frontend"
    run_git(front, "switch", "-q", "-c", "fix")
    commit(front, "fix.ts")
    done = orch.quick_action(lead.id, "push", repos=["frontend"])
    assert done["done"] == "Pushed `fix` in `frontend` to origin."
    assert git.git(front, "rev-parse", "--abbrev-ref", "fix@{upstream}") == "origin/fix"
    run_git(front, "commit", "-q", "--amend", "-m", "rewritten")
    with pytest.raises(OrchestratorError, match="nothing is pushed by force"):
        orch.quick_action(lead.id, "push", repos=["frontend"])


def test_a_chats_own_branch_is_left_to_it(orch: Orchestrator, repos: Path, lead: Agent) -> None:
    run_git(repos / "frontend", "branch", "orch/other-1a2b", "main")
    with pytest.raises(OrchestratorError, match="is a chat's branch"):
        orch.quick_action(lead.id, "merge", branch="develop", base="orch/other-1a2b")


# -- pull requests ------------------------------------------------------------------------------


def pull(**more: Any) -> str:
    found = {
        **{"url": GITHUB_PR, "isDraft": False, "state": "OPEN", "baseRefName": "main"},
        **{"headRefName": "develop", "headRefOid": "a" * 40, "title": "Release"},
    }
    return json.dumps({**found, **more})


def test_a_pull_request_is_merged_at_the_commit_the_card_showed(
    orch: Orchestrator, lead: Agent, cli: dict[str, Any]
) -> None:
    cli["answer"]("gh", "pr view", pull())
    cli["answer"]("gh", "pr merge", "")
    asked = orch.quick_action(
        lead.id, "merge_pull_request", number=7, repos=["frontend"], method="squash"
    )
    assert card(orch, asked)["heading"] == "Merge pull request #7"
    cli["answer"]("gh", "pr view", pull(headRefOid="b" * 40))
    with pytest.raises(OrchestratorError, match="something changed"):
        orch.answer_decision(asked["decision_id"], "1")
    confirm(orch, asked)
    assert ["pr", "merge", "7", "--squash", "--match-head-commit", "b" * 40] in cli["calls"]("gh")


def test_a_pull_request_is_closed_by_its_branch(
    orch: Orchestrator, lead: Agent, cli: dict[str, Any]
) -> None:
    open_one = {"url": GITHUB_PR, "isDraft": False, "state": "OPEN", "baseRefName": "main"}
    cli["answer"]("gh", "pr list", json.dumps([open_one]))
    cli["answer"]("gh", "pr view", pull())
    cli["answer"]("gh", "pr close", "")
    asked = orch.quick_action(lead.id, "close_pull_request", branch="develop", repos=["frontend"])
    assert "closed" in confirm(orch, asked).lower()
    assert ["pr", "close", "7"] in cli["calls"]("gh")
    with pytest.raises(OrchestratorError, match="which repository"):
        orch.quick_action(lead.id, "close_pull_request", number=7)


@pytest.mark.parametrize(
    ("action", "asked", "why"),
    [
        ("destroy", {}, "action must be one of"),
        ("merge", {"branch": "develop"}, "merge needs: base"),
        ("commit", {"title": "x"}, "commit needs: files"),
        ("merge_pull_request", {}, "needs `number`"),
        ("create_branch", {"branch": "--force"}, "not a branch's name"),
        ("create_branch", {"branch": "x", "repos": ["mobile"]}, "no repository `mobile`"),
        ("push", {"branch": "nope"}, "there is nothing to do"),
    ],
)
def test_what_makes_no_sense_is_refused(
    orch: Orchestrator, lead: Agent, action: str, asked: dict[str, Any], why: str
) -> None:
    with pytest.raises(OrchestratorError, match=why):
        orch.quick_action(lead.id, action, **asked)


def test_the_kind_is_the_same_everywhere() -> None:
    assert quick_actions.KIND == decisions.QUICK_ACTION


# -- reading ------------------------------------------------------------------------------------


def test_a_lead_reads_status_log_and_diff_without_asking(
    orch: Orchestrator, repos: Path, lead: Agent, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ORCH_AGENT_ID", lead.id)
    front = repos / "frontend"
    (front / "code.txt").write_text("two\n")
    (front / "new.ts").write_text("x\n")

    status = mcp_server.read_git("status")
    assert status["backend"]["changes"] == []
    assert status["frontend"]["branch"] == "develop"
    assert status["frontend"]["changes"] == [" M code.txt", "?? new.ts"]

    log = mcp_server.read_git("log", ["frontend"], ref="develop", base="main")["frontend"]
    assert [line.rpartition(": ")[2] for line in log["commits"]] == ["banner.ts", "export.ts"]
    assert log["total"] == 2
    assert mcp_server.read_git("log", ["frontend"], since="2 days ago", limit=1)["frontend"] == {
        "commits": log["commits"][:1],
        "total": 3,
    }

    diff = mcp_server.read_git("diff", ["frontend"])["frontend"]
    assert "+two" in diff["patch"] and diff["new_files"] == ["new.ts"]
    diff = mcp_server.read_git("diff", ["frontend"], ref="develop", base="main")["frontend"]
    assert "export.ts" in diff["stat"] and "+two" not in diff["patch"]
    one = mcp_server.read_git("diff", ["frontend"], ref="develop", path="banner.ts")["frontend"]
    assert "banner.ts" in one["patch"]
    assert orch.list_decisions() == []


def test_a_long_diff_is_cut_and_a_bad_name_told(
    orch: Orchestrator, repos: Path, lead: Agent
) -> None:
    (repos / "frontend" / "code.txt").write_text("line\n" * 10_000)
    read = orch.read_git(lead.id, "diff", ["frontend"])["frontend"]
    assert len(read["patch"]) <= 16_000 and "cut here" in read["cut"]
    found = orch.read_git(lead.id, "log", ref="--output=x")
    assert "no branch or commit" in found["backend"]["error"]
    with pytest.raises(OrchestratorError, match="what must be one of"):
        orch.read_git(lead.id, "blame")
