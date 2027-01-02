# ruff: noqa: F811  (the fixtures of the other test files, imported, are parameters here)
"""A workflow with steps in a chat of several repositories (ADR 0024): its rules on the diff, its
checks, read-only steps and ends. Its turns are queued, never run."""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import pytest
from test_chat_repos import commit, folder, run_git  # noqa: F401
from test_chat_repos_work import work
from test_step_blocks import BUILD, SHARED, answer, checks, flow, notes  # noqa: F401
from test_step_end import gh, run_end  # noqa: F401
from test_step_runner import (  # noqa: F401
    current,
    end_turn,
    first_step,
    launched,
    open_step_decision,
    start,
)

from agentd import git
from agentd.core import folders
from agentd.models import Agent
from agentd.service import Orchestrator

pytestmark = pytest.mark.usefixtures("checks")  # the test runs each check itself (run_end)


def workspace(orch: Orchestrator, lead_id: str) -> tuple[Agent, Path]:
    """The chat's workspace, as its first turn makes it."""
    lead = orch.agent(lead_id)
    folders.make_copy(orch.store, lead, orch.project("my-app"))
    return lead, Path(lead.cwd)


def config_of(repo: Path, text: str) -> None:
    (repo / ".agents").mkdir(exist_ok=True)
    (repo / ".agents/config.yaml").write_text(text)
    run_git(repo, "add", "-A")
    run_git(repo, "commit", "-q", "-m", "settings")


def ended(orch: Orchestrator, folder: Path, end: dict[str, Any], change: Any) -> tuple[str, Path]:
    """A chat whose only step is done, with what `change` did to its workspace."""
    lead = start(orch, "my-app", {**flow("ending", BUILD, team=SHARED), "end": end})
    _, root = workspace(orch, lead)
    change(root)
    end_turn(orch)
    assert current(orch, lead).step == "end"
    return lead, root


def both(root: Path) -> None:
    commit(root / "backend", "api.txt", "a\n")
    commit(root / "frontend", "page.txt", "p\n")


def asked(orch: Orchestrator, lead: str) -> str:
    return open_step_decision(orch, lead).question


def test_the_rules_on_the_diff_read_every_repository(orch: Orchestrator, folder: Path) -> None:
    allowed = {"allowed_paths": ["backend/", "compose.yml"]}
    lead, _ = ended(orch, folder, {"action": "report", "when": allowed}, work)
    run_end(orch, lead)
    text = asked(orch, lead)
    assert "`frontend/code.txt`" in text and "`frontend/new.txt`" in text
    assert "backend/api.txt" not in text and "compose.yml`" not in text


def test_the_size_rule_counts_every_repository(orch: Orchestrator, folder: Path) -> None:
    lead, _ = ended(orch, folder, {"action": "report", "when": {"max_changed_lines": 7}}, work)
    run_end(orch, lead)
    assert "8 lines changed" in asked(orch, lead)


def test_the_checks_of_each_changed_repository_run_in_it(orch: Orchestrator, folder: Path) -> None:
    config_of(folder / "backend", "checks: ['test -f api.txt']\n")
    config_of(folder / "frontend", "checks: ['test -f missing.txt']\n")
    lead, root = ended(
        orch,
        folder,
        {"action": "report", "when": "checks_pass"},
        lambda root: commit(root / "backend", "api.txt"),
    )
    run_end(orch, lead)  # frontend is not changed: its checks do not count
    assert "is done" in notes(orch, lead)[-1]

    lead, root = ended(orch, folder, {"action": "report", "when": "checks_pass"}, both)
    run_end(orch, lead)
    assert "test -f missing.txt" in asked(orch, lead)


def test_a_repository_without_checks_takes_the_folders(orch: Orchestrator, folder: Path) -> None:
    lead, _ = ended(orch, folder, {"action": "report", "when": "checks_pass"}, both)
    run_end(orch, lead)
    assert "backend names no checks" in asked(orch, lead)

    (folder / ".agents").mkdir(exist_ok=True)
    (folder / ".agents/config.yaml").write_text("checks: ['test -f backend/api.txt']\n")
    lead, _ = ended(orch, folder, {"action": "report", "when": "checks_pass"}, both)
    run_end(orch, lead)
    assert "is done" in notes(orch, lead)[-1]


def test_a_read_only_step_may_change_no_repository(orch: Orchestrator, folder: Path) -> None:
    lead = start(orch, "my-app", first_step(read_only=True))
    _, root = workspace(orch, lead)
    commit(root / "frontend", "page.txt")
    (root / "compose.yml").write_text("more\n")
    (root / ".agents/tasks" / lead).mkdir(parents=True, exist_ok=True)
    (root / ".agents/tasks" / lead / "spec.md").write_text("s")
    end_turn(orch)
    text = asked(orch, lead)
    assert "worktree of frontend has new commits" in text and "backend" not in text
    assert "copy of the other files has changed files" in text


def test_a_read_only_step_that_changed_nothing_goes_on(orch: Orchestrator, folder: Path) -> None:
    lead = start(orch, "my-app", first_step(read_only=True))
    _, root = workspace(orch, lead)
    (root / ".agents/tasks" / lead).mkdir(parents=True, exist_ok=True)
    (root / ".agents/tasks" / lead / "spec.md").write_text("s")
    before = current(orch, lead).step
    end_turn(orch)
    assert current(orch, lead).step != before


def remotes(folder: Path, tmp_path: Path) -> dict[str, Path]:
    found = {}
    for name, branch in (("backend", "trunk"), ("frontend", "main")):
        found[name] = tmp_path / f"{name}.git"
        subprocess.run(["git", "init", "-q", "--bare", str(found[name])], check=True)
        git.git(folder / name, "remote", "add", "origin", str(found[name]))
        git.git(folder / name, "push", "-q", "origin", branch)
        git.git(folder / name, "remote", "set-head", "origin", branch)
    return found


def test_a_pull_request_opens_in_each_changed_repository(
    orch: Orchestrator, folder: Path, gh: dict[str, Any], tmp_path: Path
) -> None:
    bare = remotes(folder, tmp_path)

    def change(root: Path) -> None:
        both(root)
        (root / "compose.yml").write_text("more\n")

    lead, root = ended(orch, folder, {"action": "pull_request"}, change)
    run_end(orch, lead)

    note = notes(orch, lead)[-1]
    assert "in backend" in note and "in frontend" in note
    assert "1 file in the folder, outside any repo, for you to apply: `compose.yml`." in note
    created = [call for call in gh["calls"]() if call.startswith("pr create")]
    assert "--base trunk" in created[0] and "--base main" in created[1], created
    assert all(git.branch_exists(path, f"orch/{root.name}") for path in bare.values())
    body = gh["body"].read_text()
    assert "`backend`: 1 file changed against `trunk`" in body


def test_the_folders_changed_files_are_named(orch: Orchestrator, folder: Path) -> None:
    def change(*names: str) -> Any:
        def write(root: Path) -> None:
            for name in names:
                (root / name).parent.mkdir(exist_ok=True)
                (root / name).write_text("n\n")

        return write

    end = {"action": "pull_request"}
    lead, _ = ended(orch, folder, end, change("PLAN.md", "docs/api.md"))
    run_end(orch, lead)
    said = "2 notes in the folder, outside any repo, for you to apply: `PLAN.md`, `docs/api.md`."
    assert said in notes(orch, lead)[-1]

    lead, _ = ended(orch, folder, end, change("a.md", "b.md", "c.yml", "d.md", "e.md"))
    run_end(orch, lead)
    assert "5 files in the folder" in notes(orch, lead)[-1]
    assert "`a.md`, `b.md`, `c.yml` and 2 more." in notes(orch, lead)[-1]


def may_merge(orch: Orchestrator) -> None:
    branches = ["trunk", "main"]
    orch.set_automation_profile("my-app", dials={"merge": "listed"}, merge_branches=branches)


def test_a_merge_goes_into_every_repository(orch: Orchestrator, folder: Path) -> None:
    may_merge(orch)
    for name in ("backend", "frontend"):
        config_of(folder / name, "allow_merge: true\n")
    lead, _ = ended(orch, folder, {"action": "merge"}, both)
    run_end(orch, lead)
    assert "in backend" in notes(orch, lead)[-1] and "in frontend" in notes(orch, lead)[-1]
    assert (folder / "backend/api.txt").exists() and (folder / "frontend/page.txt").exists()


@pytest.mark.parametrize("refusal", ["permission", "conflict", "uncommitted"])
def test_a_merge_refused_in_one_repository_merges_none(
    orch: Orchestrator, folder: Path, refusal: str
) -> None:
    may_merge(orch)
    if refusal == "uncommitted":  # and what is left is not committed for the owner
        orch.set_automation_profile("my-app", dials={"commit": "you"})
    config_of(folder / "backend", "allow_merge: true\n")
    config_of(folder / "frontend", f"allow_merge: {str(refusal != 'permission').lower()}\n")

    def change(root: Path) -> None:
        commit(root / "backend", "api.txt")
        commit(root / "frontend", "code.txt", "ours\n")
        if refusal == "uncommitted":
            (root / "frontend/left.txt").write_text("x")

    lead, root = ended(orch, folder, {"action": "merge"}, change)
    if refusal == "conflict":
        commit(folder / "frontend", "code.txt", "theirs\n")
    run_end(orch, lead)

    assert "frontend" in asked(orch, lead)
    assert not (folder / "backend/api.txt").exists()
    assert (root / "frontend/code.txt").read_text() == "ours\n"


def test_a_merge_that_stopped_half_way_says_what_it_did(
    orch: Orchestrator, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    may_merge(orch)
    for name in ("backend", "frontend"):
        config_of(folder / name, "allow_merge: true\n")
    lead, _ = ended(orch, folder, {"action": "merge"}, both)
    move = git.move_branch

    def refuses(repo: Any, *args: Any) -> bool:
        if Path(repo).name == "frontend":
            raise git.GitError("the checkout has changes of its own")
        return move(repo, *args)

    monkeypatch.setattr(git, "move_branch", refuses)
    run_end(orch, lead)
    text = asked(orch, lead)
    assert "changes of its own" in text and "Done before that: it merged" in text
    assert "in backend" in text and (folder / "backend/api.txt").exists()

    monkeypatch.setattr(git, "move_branch", move)
    answer(orch, lead, asked_options(orch, lead)[0])
    run_end(orch, lead)
    note = notes(orch, lead)[-1]
    assert "has the chat's branch" in note and "it merged" in note
    assert (folder / "frontend/page.txt").exists()


def asked_options(orch: Orchestrator, lead: str) -> list[str]:
    return open_step_decision(orch, lead).options


def test_a_chat_that_changed_no_repository_runs_the_checks_there_are(
    orch: Orchestrator, folder: Path
) -> None:
    config_of(folder / "backend", "checks: ['test -f code.txt']\n")
    lead, _ = ended(
        orch,
        folder,
        {"action": "report", "when": "checks_pass"},
        lambda root: (root / "compose.yml").write_text("more\n"),
    )
    run_end(orch, lead)
    assert "is done" in notes(orch, lead)[-1]
