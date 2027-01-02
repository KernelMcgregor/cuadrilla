"""A chat in a folder that holds several repositories (ADR 0024): its workspace has a worktree of
each on the chat's branch, and a copy of the folder's other files."""

from __future__ import annotations

import dataclasses
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from agentd import (
    chat_state,
    config,
    copies,
    edits,
    git,
    repo_trees,
    runner,
    workflow_picks,
)
from agentd.core import chats, folders, step_parallel, worktrees
from agentd.models import Agent, FileEdit
from agentd.service import NeedsConfirmation, Orchestrator, OrchestratorError

# Chats on Auto run as one team, without a pick (conftest.team_chats).
pytestmark = pytest.mark.usefixtures("team_chats", "owner_commits")


def run_git(root: Path, *args: str) -> str:
    who = ("-c", "user.name=t", "-c", "user.email=t@example.com")
    return git.git(root, *who, *args)


def new_repo(path: Path, branch: str = "main") -> Path:
    subprocess.run(["git", "init", "-q", "-b", branch, str(path)], check=True)
    (path / "code.txt").write_text("one\n")
    run_git(path, "add", "-A")
    run_git(path, "commit", "-q", "-m", "one")
    return path


def commit(tree: Path, name: str, text: str = "x\n") -> str:
    (tree / name).write_text(text)
    run_git(tree, "add", "-A")
    run_git(tree, "commit", "-q", "-m", name)
    return git.git(tree, "rev-parse", "HEAD")


@pytest.fixture
def folder(tmp_path: Path, orch: Orchestrator, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(folders, "REPOS_KEPT", 0.0)
    for who in ("AUTHOR", "COMMITTER"):  # joins and merges are commits
        monkeypatch.setenv(f"GIT_{who}_NAME", "t")
        monkeypatch.setenv(f"GIT_{who}_EMAIL", "t@example.com")
    path = tmp_path / "my-app"
    new_repo(path / "frontend")
    new_repo(path / "backend", "trunk")
    (path / "compose.yml").write_text("services\n")
    (path / ".gitignore").write_text(".fake-*\n")  # what the fake provider writes
    orch.add_project(str(path), "my-app", "fake")
    return path


def chat(orch: Orchestrator, prompt: str = "hello") -> tuple[Agent, Path]:
    """A chat whose first turn has ended, and its workspace."""
    started = orch.start_chat("my-app", prompt, provider="fake", workflow="team")
    lead = started["chat"]["id"]
    assert orch.wait([lead], timeout=60)[0]
    run = orch.store.get_run(started["run_id"])
    assert run and run.status == "done", run and run.error
    return orch.agent(lead), Path(orch.agent(lead).cwd)


def turn(orch: Orchestrator, agent: Agent, prompt: str) -> None:
    orch.send(agent.id, prompt)
    assert orch.wait([agent.id], timeout=60)[0]


def touched(orch: Orchestrator, agent: Agent) -> list[str]:
    return [tree.name for tree in repo_trees.read(orch.store, agent) if repo_trees.touched(tree)]


# -- the workspace -----------------------------------------------------------------------------


def test_a_chat_has_a_worktree_of_each_repository_and_a_copy_of_the_rest(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch, "TOUCH frontend/new.txt")

    branch = repo_trees.branch_of(lead)
    trees = repo_trees.read(orch.store, lead)
    assert [(t.name, t.branch, t.base_ref) for t in trees] == [
        ("backend", branch, "trunk"),
        ("frontend", branch, "main"),
    ]
    for tree in trees:
        assert git.verified_worktree(folder / tree.name, root / tree.name) == tree.path.resolve()
        assert git.current_branch(tree.path) == branch
    assert (root / "compose.yml").read_text() == "services\n"
    assert touched(orch, lead) == ["frontend"]
    # The owner's checkouts are as they were.
    assert not (folder / "frontend/new.txt").exists()
    assert git.current_branch(folder / "backend") == "trunk"


def test_the_folders_other_files_alone_are_in_the_copy(orch: Orchestrator, folder: Path) -> None:
    lead, root = chat(orch)
    (root / "frontend/code.txt").write_text("two\n")
    (root / "compose.yml").write_text("more\n")

    copy = copies.of("my-app", lead.id, lead.cwd)
    assert copies.summary(copy) == "changed in the copy:\n M compose.yml"
    assert orch.apply_chat("my-app", lead.id)["applied"] == ["compose.yml"]
    assert (folder / "compose.yml").read_text() == "more\n"
    assert (folder / "frontend/code.txt").read_text() == "one\n"


def test_a_repository_cloned_in_later_joins_at_the_next_turn(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    new_repo(folder / "app")
    new_repo(folder / "mine")
    (root / "mine").mkdir()  # the chat's own folder of that name stays

    turn(orch, lead, "again")

    names = [tree.name for tree in repo_trees.read(orch.store, lead)]
    assert names == ["app", "backend", "frontend"]
    assert git.current_branch(root / "app") == repo_trees.branch_of(lead)
    assert copies.changed(copies.of("my-app", lead.id, lead.cwd)) == 0


def test_a_worktree_an_agent_deleted_is_checked_out_again(orch: Orchestrator, folder: Path) -> None:
    lead, root = chat(orch)
    commit(root / "frontend", "kept.txt")
    shutil.rmtree(root / "frontend")

    turn(orch, lead, "again")

    assert (root / "frontend/kept.txt").exists()


def test_a_chat_from_before_keeps_its_copy(orch: Orchestrator, folder: Path) -> None:
    """A copy made by an earlier version holds the repositories' files, and stays one."""
    lead, root = chat(orch)
    copy = old_copy(orch, lead, folder)

    turn(orch, lead, "TOUCH frontend/new.txt")

    assert repo_trees.read(orch.store, lead) == []
    assert not (root / "frontend/.git").exists()
    assert "frontend/new.txt" in copies.summary(copy)


def test_a_repository_that_cannot_have_a_worktree_is_named_and_left_out(
    orch: Orchestrator, folder: Path
) -> None:
    (folder / "broken").mkdir()
    (folder / "broken/.git").write_text("nothing\n")

    lead, root = chat(orch)

    assert [t.name for t in repo_trees.read(orch.store, lead)] == ["backend", "frontend"]
    notes = [e["text"] for e in orch.chat_record("my-app", lead.id)["entries"]]
    assert any("`broken`" in text for text in notes)


def test_an_agent_is_told_its_repositories_and_who_commits(
    orch: Orchestrator, folder: Path
) -> None:
    orch.set_automation_profile(preset="review")  # its agents commit
    started = orch.start_chat("my-app", "hello", provider="fake")
    lead = orch.agent(started["chat"]["id"])
    assert orch.wait([lead.id], timeout=60)[0]

    ctx = json.loads((config.run_dir(started["run_id"]) / "ctx.json").read_text())
    prompt = ctx["system_prompt"]
    assert f"`{repo_trees.branch_of(lead)}`" in prompt
    assert "`backend` (from `trunk`)" in prompt and "`frontend` (from `main`)" in prompt
    assert repo_trees.SAY_WHICH in prompt  # which the task touches, and why not the others
    assert "you commit the task's work" in prompt and "- Commits: none" not in prompt
    assert "this task opens none" not in prompt
    writable = {str(git.common_dir(folder / name)) for name in ("backend", "frontend")}
    trees = repo_trees.read(orch.store, lead)
    assert set(runner.prepare_workspace(lead, orch.project("my-app"), trees)) == writable


def test_only_the_lead_is_asked_which_repositories_the_task_touches(
    orch: Orchestrator, folder: Path
) -> None:
    lead, _ = chat(orch)
    trees = repo_trees.read(orch.store, lead)
    project = orch.project("my-app")
    assert repo_trees.SAY_WHICH in folders.context(lead, project, trees, lead=True)
    told = folders.context(lead, project, trees)
    assert "`backend`" in told and repo_trees.SAY_WHICH not in told


def test_sub_agents_share_the_workspace_or_start_from_its_commits(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    commit(root / "backend", "api.txt")

    worker = orch.create_agent("my-app", parent_id=lead.id)
    alone, _ = orch.spawn("my-app", "TOUCH backend/own.txt", parent_id=lead.id, worktree=True)
    assert orch.wait([alone.id], timeout=60)[0]

    assert worker.cwd == str(root)
    assert repo_trees.read(orch.store, worker) == repo_trees.read(orch.store, lead)
    assert (Path(alone.cwd) / "backend/api.txt").exists()
    trees = {tree.name: tree for tree in repo_trees.read(orch.store, alone)}
    assert trees["backend"].base_ref == repo_trees.branch_of(lead)
    assert touched(orch, alone) == ["backend"]


def test_an_edit_in_a_repository_is_recorded_against_what_it_held(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    copy = copies.of("my-app", lead.id, lead.cwd)
    paths = [tree.path for tree in repo_trees.read(orch.store, lead)]
    files = edits.Files(root, copy, copies.take(copy, "now"), paths)

    (root / "frontend/code.txt").write_text("one\ntwo\n")
    found = files.edited(FileEdit(str(root / "frontend/code.txt")))
    assert (found.path, found.change, found.added, found.removed) == (
        "frontend/code.txt",
        "update",
        1,
        0,
    )
    (root / "compose.yml").write_text("services\nweb\n")
    assert files.edited(FileEdit("compose.yml")).added == 1


# -- what would be lost, and cleaning up ---------------------------------------------------------


def test_work_in_any_repository_is_unsaved_until_it_is_merged(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    assert orch.unsaved(lead) is None
    commit(root / "backend", "api.txt")
    (root / "frontend/new.txt").write_text("n")
    (root / "compose.yml").write_text("more\n")

    held = orch.unsaved(lead) or ""
    assert "1 commit not merged into trunk in backend" in held
    assert "1 uncommitted change in frontend" in held
    assert "1 changed file not applied" in held

    with pytest.raises(NeedsConfirmation) as asked:
        orch.delete_chat("my-app", lead.id)
    assert "backend" in str(asked.value) and "frontend" in str(asked.value)

    orch.delete_chat("my-app", lead.id, confirm=True)
    assert not root.exists()
    for name in ("backend", "frontend"):
        assert not git.branch_exists(folder / name, repo_trees.branch_of(lead))
        assert len(git.git(folder / name, "worktree", "list").splitlines()) == 1
    assert repo_trees.read(orch.store, lead) == []


def test_a_task_is_cleaned_up_once_each_repository_it_changed_is_merged(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    heads = {name: commit(root / name, "new.txt") for name in ("backend", "frontend")}

    with pytest.raises(OrchestratorError, match="frontend"):
        orch.clean_up_task(lead.id, {"backend": heads["backend"]})
    with pytest.raises(OrchestratorError, match="each repository"):
        orch.clean_up_task(lead.id, heads["backend"])
    assert (root / "backend/new.txt").exists() and (root / "frontend/new.txt").exists()

    assert orch.clean_up_task(lead.id, heads)["archived"] == lead.id
    assert not root.exists()
    assert not git.branch_exists(folder / "backend", repo_trees.branch_of(lead))

    turn(orch, lead, "TOUCH frontend/more.txt")  # the chat goes on, from the base
    assert not (root / "frontend/new.txt").exists() and (root / "frontend/more.txt").exists()


def test_a_finished_chats_workspace_goes_only_when_all_of_it_is_safe(
    orch: Orchestrator, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, root = chat(orch)
    commit(root / "backend", "api.txt")
    commit(root / "frontend", "page.txt")
    (root / ".agents/notes").mkdir(parents=True, exist_ok=True)
    (root / ".agents/notes/mine.md").write_text("note")
    orch.mark_chat_done("my-app", lead.id)
    later = chat_state.clock() + chats.CLEAR_AFTER * 2
    monkeypatch.setattr(chat_state, "clock", lambda: later)

    run_git(folder / "backend", "merge", "-q", repo_trees.branch_of(lead))
    assert orch.clear_worktrees() == [] and root.exists()  # frontend's is only here

    run_git(folder / "frontend", "merge", "-q", repo_trees.branch_of(lead))
    (root / "compose.yml").write_text("more\n")
    assert orch.clear_worktrees() == [] and root.exists()  # not applied

    orch.apply_chat("my-app", lead.id)
    assert orch.clear_worktrees() == [lead.id]
    assert not root.exists()
    assert git.branch_exists(folder / "backend", repo_trees.branch_of(lead))

    turn(orch, lead, "again")
    assert (root / "backend/api.txt").exists() and (root / "frontend/page.txt").exists()
    assert (root / ".agents/notes/mine.md").read_text() == "note"


def test_an_untouched_repositorys_branch_goes_with_the_worktree(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    commit(root / "backend", "api.txt")
    run_git(folder / "backend", "merge", "-q", repo_trees.branch_of(lead))
    orch.archive_chat("my-app", lead.id)

    assert orch.clear_worktrees() == [lead.id]
    assert git.branch_exists(folder / "backend", repo_trees.branch_of(lead))
    assert not git.branch_exists(folder / "frontend", repo_trees.branch_of(lead))


def test_a_repository_the_owner_deleted_does_not_keep_the_chat(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    shutil.rmtree(folder / "backend")
    orch.delete_chat("my-app", lead.id, confirm=True)
    assert not root.exists()


# -- joining parallel work -----------------------------------------------------------------------


def test_the_work_of_parallel_agents_joins_in_each_repository(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    one, _ = orch.spawn("my-app", "hello", parent_id=lead.id, worktree=True)
    two, _ = orch.spawn("my-app", "hello", parent_id=lead.id, worktree=True)
    assert orch.wait([one.id, two.id], timeout=60)[0]
    commit(Path(one.cwd) / "backend", "one.txt")
    (Path(one.cwd) / "compose.yml").write_text("one\n")
    commit(Path(two.cwd) / "frontend", "two.txt")
    (Path(two.cwd) / "frontend/left.txt").write_text("x")
    assert step_parallel.uncommitted(orch.store, one) == 0
    assert step_parallel.uncommitted(orch.store, two) == 1

    step_parallel.join_workspaces(orch.store, lead, [one, two])
    assert (root / "backend/one.txt").exists() and (root / "frontend/two.txt").exists()
    assert (root / "compose.yml").read_text() == "one\n"

    commit(Path(one.cwd) / "backend", "code.txt", "theirs\n")
    commit(root / "backend", "code.txt", "ours\n")
    with pytest.raises(step_parallel.JoinError, match=r"backend/code\.txt"):
        step_parallel.join_workspaces(orch.store, lead, [one])
    assert (root / "backend/code.txt").read_text() == "ours\n"


def old_copy(orch: Orchestrator, lead: Agent, folder: Path) -> copies.Copy:
    """The chat's workspace as an earlier version made it: a copy of everything."""
    repo_trees.remove(orch.store, lead, delete_branches=True)
    copy = copies.of("my-app", lead.id, lead.cwd)
    copies.remove(copy)
    copies.make(copy, folder)
    (copy.store / copies.REPOS_FILE).unlink(missing_ok=True)
    return copy


def test_agents_of_a_chat_from_before_get_copies_that_join_its_copy(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    old_copy(orch, lead, folder)
    (root / "frontend/code.txt").write_text("the lead's\n")

    alone, _ = orch.spawn("my-app", "TOUCH frontend/new.txt", parent_id=lead.id, worktree=True)
    assert orch.wait([alone.id], timeout=60)[0]

    assert repo_trees.read(orch.store, alone) == []
    assert (Path(alone.cwd) / "frontend/code.txt").read_text() == "the lead's\n"
    step_parallel.join_workspaces(orch.store, lead, [alone])
    assert (root / "frontend/new.txt").exists()


def test_a_removal_that_stops_half_way_keeps_the_agents_own_files(
    orch: Orchestrator, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, root = chat(orch)
    (root / ".agents/notes").mkdir(parents=True, exist_ok=True)
    (root / ".agents/notes/mine.md").write_text("note")
    orch.archive_chat("my-app", lead.id)
    rmtree = shutil.rmtree

    def stuck(path: Path, *args: object, **options: object) -> None:
        if Path(path).name == f".{root.name}.gone" and Path(path).exists():
            raise PermissionError("read-only")
        rmtree(path, *args, **options)

    monkeypatch.setattr(copies.shutil, "rmtree", stuck)
    orch.clear_worktrees()
    monkeypatch.setattr(copies.shutil, "rmtree", rmtree)
    assert not root.exists()

    turn(orch, lead, "again")
    assert (root / ".agents/notes/mine.md").read_text() == "note"
    assert (root / "frontend/code.txt").exists()


def test_a_take_over_that_cannot_bring_the_workspace_back_is_refused(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    orch.archive_chat("my-app", lead.id)
    assert orch.clear_worktrees() == [lead.id]
    folder.rename(folder.with_name("moved"))

    with pytest.raises(git.GitError, match="no longer there"):
        worktrees.bring_back(orch.store, lead)


def test_the_workspace_an_agent_was_given_unapplied_changes_in_stays(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    (root / "compose.yml").write_text("the lead's\n")
    alone, _ = orch.spawn("my-app", "hello", parent_id=lead.id, worktree=True)
    assert orch.wait([alone.id], timeout=60)[0]
    assert copies.changed(copies.of("my-app", alone.id, alone.cwd)) == 0
    assert not worktrees.disposable(orch.store, orch.project("my-app"), orch.agent(alone.id))


def test_a_worktree_is_recorded_before_it_is_made(
    orch: Orchestrator, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead, root = chat(orch)
    new_repo(folder / "app")
    recorded: list[list[str]] = []
    add = git.add_worktree

    def fails(*args: object) -> None:
        recorded.append([tree.name for tree in repo_trees.read(orch.store, lead)])
        raise git.GitError("no room")

    monkeypatch.setattr(git, "add_worktree", fails)
    assert "no room" in repo_trees.ensure(orch.store, lead, orch.project("my-app"))["app"]
    assert recorded == [["app", "backend", "frontend"]]
    assert [t.name for t in repo_trees.read(orch.store, lead)] == ["backend", "frontend"]
    monkeypatch.setattr(git, "add_worktree", add)
    assert repo_trees.ensure(orch.store, lead, orch.project("my-app")) == {}
    assert (root / "app/code.txt").exists()


def test_work_is_still_told_when_the_branch_it_started_from_is_gone(
    orch: Orchestrator, folder: Path
) -> None:
    lead, root = chat(orch)
    alone, _ = orch.spawn("my-app", "hello", parent_id=lead.id, worktree=True)
    assert orch.wait([alone.id], timeout=60)[0]
    commit(Path(alone.cwd) / "backend", "own.txt")
    git.git(root / "backend", "checkout", "-q", "--detach")
    git.git(folder / "backend", "branch", "-D", repo_trees.branch_of(lead))
    assert "1 commit not merged" in (orch.unsaved(orch.agent(alone.id)) or "")


def test_a_cleanup_names_only_repositories_the_chat_has(orch: Orchestrator, folder: Path) -> None:
    lead, _ = chat(orch)
    with pytest.raises(OrchestratorError, match="no repository 'fronted'"):
        orch.clean_up_task(lead.id, {"fronted": "a" * 40})


def test_a_chat_that_changes_no_file_works_on_the_checkouts(
    orch: Orchestrator, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Until its lead picks a workflow there is no workspace (ADR 0035)."""
    launch = orch._launch
    monkeypatch.setattr(orch, "_launch", lambda run: None)
    started = orch.start_chat("my-app", "What changed?", provider="fake")
    lead = orch.agent(started["chat"]["id"])
    workflow_picks.open_pick(orch.store, lead.id)
    workflow_picks.choose(orch.store, lead.id, workflow_picks.NONE, "")
    project = orch.project("my-app")
    assert folders.on_checkouts(orch.store, lead, project)

    run = orch.store.get_run(started["run_id"])
    assert run
    launch(run)
    assert orch.wait([lead.id], timeout=60)[0]

    ended = orch.store.get_run(run.id)
    assert ended and ended.status == "done", ended and ended.error
    assert not Path(lead.cwd).exists()
    assert repo_trees.read(orch.store, lead) == []
    assert git.branches_under(folder / "frontend", "orch/") == []
    chat = orch.chat_list("my-app")[0]
    assert chat["worktree"] == str(folder) and chat["repos"] == []
    told = folders.context(
        dataclasses.replace(lead, cwd=str(folder), branch=None), project, lead=True
    )
    assert "the user's own checkouts" in told and "`quick_action`" in told

    workflow_picks.done(orch.store, lead.id)  # it has picked one: now files are written
    assert not folders.on_checkouts(orch.store, lead, project)
