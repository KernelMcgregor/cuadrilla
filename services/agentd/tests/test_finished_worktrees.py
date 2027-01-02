"""The worktrees of finished chats: removed once their work is merged or pushed, never with work
that is only there, and checked out again when the chat comes back (core/worktrees.py,
chats.clear_worktrees)."""

from __future__ import annotations

import subprocess
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from agentd import chat_state, config, decisions, git, step_runs, workflows
from agentd.core import chats, launcher, memories, worktrees
from agentd.models import Agent, RunStatus
from agentd.service import Orchestrator, OrchestratorError

pytestmark = pytest.mark.usefixtures("team_chats", "owner_commits")

Later = Callable[..., None]


@pytest.fixture
def queued(monkeypatch: pytest.MonkeyPatch) -> None:
    """Turns are queued and never run."""
    monkeypatch.setattr(launcher, "launch", lambda store, run: None)
    monkeypatch.setattr("agentd.store.Store.reconcile", lambda self: None)


@pytest.fixture
def later(monkeypatch: pytest.MonkeyPatch) -> Later:
    def move(**span: float) -> None:
        monkeypatch.setattr(chat_state, "clock", lambda: datetime.now(UTC) + timedelta(**span))

    return move


def run_git(where: str | Path, *args: str) -> str:
    identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"]
    done = subprocess.run(
        ["git", "-C", str(where), *identity, *args], check=True, capture_output=True, text=True
    )
    return done.stdout.strip()


def commit(agent: Agent, name: str = "work.txt") -> None:
    (Path(agent.cwd) / name).write_text("work\n")
    run_git(agent.cwd, "add", name)
    run_git(agent.cwd, "commit", "-q", "-m", name)


def push(repo: Path, agent: Agent) -> None:
    remote = repo.parent / "remote.git"
    if not remote.exists():
        run_git(repo.parent, "init", "-q", "--bare", str(remote))
        run_git(repo, "remote", "add", "origin", str(remote))
    run_git(agent.cwd, "push", "-q", "origin", agent.branch or "")


def finish(orch: Orchestrator) -> None:
    for run in orch.store.active_runs():
        orch.store.finish_run(run.id, RunStatus.DONE)


def a_chat(orch: Orchestrator, project: str) -> tuple[str, Agent]:
    """A chat whose turns have ended, and its worker, with one commit in its worktree."""
    chat = orch.start_chat(project, "Fix the login")["chat"]["id"]
    worker = orch.create_agent(project, parent_id=chat)
    git.add_worktree(orch.project(project).path, worker.cwd, worker.branch or "", "main")
    commit(worker)
    finish(orch)
    return chat, worker


def archived(orch: Orchestrator, project: str) -> tuple[str, Agent]:
    chat, worker = a_chat(orch, project)
    orch.archive_chat(project, chat, confirm=True)
    return chat, worker


# -- what goes and what stays ---------------------------------------------------------------


@pytest.mark.parametrize("how", ["merged", "pushed"])
def test_an_archived_chats_worktree_goes_and_its_branch_stays(
    orch: Orchestrator, project: str, repo: Path, queued: None, how: str
) -> None:
    chat, worker = archived(orch, project)
    assert orch.clear_worktrees() == []  # only on this machine
    assert Path(worker.cwd).is_dir()

    if how == "merged":
        run_git(repo, "merge", "-q", "--no-edit", worker.branch or "")
    else:
        push(repo, worker)

    assert orch.clear_worktrees() == [worker.id]
    assert not Path(worker.cwd).exists()
    assert worker.cwd not in run_git(repo, "worktree", "list")
    assert git.branch_exists(repo, worker.branch or "")
    notes = [e["text"] for e in orch.chat_record(project, chat)["entries"] if e["kind"] == "note"]
    assert notes == [
        f"Removed the worktree of `{worker.branch}`: merged or pushed. The branch stays."
    ]
    assert orch.clear_worktrees() == []


@pytest.mark.parametrize("work", ["commit", "change", "untracked", "detached", "locked"])
def test_work_that_is_only_there_keeps_the_worktree(
    orch: Orchestrator, project: str, repo: Path, queued: None, work: str
) -> None:
    _, worker = archived(orch, project)
    push(repo, worker)
    run_git(repo, "config", "status.showUntrackedFiles", "no")  # must not hide a new file
    if work == "commit":
        commit(worker, "more.txt")
    elif work == "change":
        (Path(worker.cwd) / "work.txt").write_text("changed\n")
    elif work == "untracked":
        (Path(worker.cwd) / "new.txt").write_text("new\n")
    elif work == "detached":
        run_git(worker.cwd, "checkout", "-q", "--detach")
    else:
        run_git(repo, "worktree", "lock", worker.cwd)

    assert orch.clear_worktrees() == []
    assert (Path(worker.cwd) / "work.txt").exists()


def test_a_done_chats_worktree_goes_after_30_days(
    orch: Orchestrator, project: str, repo: Path, queued: None, later: Later
) -> None:
    chat, worker = a_chat(orch, project)
    push(repo, worker)
    later(days=40)
    assert orch.clear_worktrees() == []  # in review

    later(days=0)
    orch.mark_chat_done(project, chat)
    later(days=29)
    assert orch.clear_worktrees() == []

    later(days=31)
    assert orch.clear_worktrees() == [worker.id]


@pytest.mark.parametrize("busy", ["turn", "question", "taken over", "workflow", "shared", "lock"])
def test_a_worktree_in_use_stays(
    orch: Orchestrator,
    project: str,
    repo: Path,
    queued: None,
    monkeypatch: pytest.MonkeyPatch,
    busy: str,
) -> None:
    _, worker = archived(orch, project)
    push(repo, worker)
    if busy == "turn":
        orch.store.add_run(worker.id, "go on")
    elif busy == "question":
        orch.request_decision(worker.id, "Which one?", ["a", "b"])
    elif busy == "taken over":
        assert orch.store.pause_for_user(worker.id, "test") is None
    elif busy == "workflow":

        class Going:
            status = step_runs.RUNNING

        monkeypatch.setattr(step_runs, "latest", lambda store, chat_id: Going())
    elif busy == "shared":
        orch.create_agent(project, share_with=worker.id)
    if busy == "lock":
        with worktrees.lock():
            assert orch.clear_worktrees() == []
    else:
        assert orch.clear_worktrees() == []
    assert Path(worker.cwd).is_dir()


def test_a_turn_queued_during_the_check_keeps_the_worktree(
    orch: Orchestrator, project: str, repo: Path, queued: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, worker = archived(orch, project)
    push(repo, worker)
    real = worktrees.lock

    def message_first(wait: bool = True):
        orch.store.add_run(worker.id, "go on")
        return real(wait)

    monkeypatch.setattr(worktrees, "lock", message_first)
    assert orch.clear_worktrees() == []
    assert Path(worker.cwd).is_dir()


def test_the_removal_runs_from_the_listings_and_not_at_every_one(
    orch: Orchestrator, project: str, queued: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[int] = []
    monkeypatch.setattr(launcher, "launch_sweep", lambda: calls.append(1))
    monkeypatch.setattr(chats, "CLEAR_EVERY", 0)
    chat, _ = a_chat(orch, project)
    orch.chat_list(project)
    assert calls == []  # no finished chat

    orch.archive_chat(project, chat, confirm=True)
    orch.chat_list(project)
    orch.overview()
    assert len(calls) == 2

    monkeypatch.setattr(chats, "CLEAR_EVERY", 3600)
    orch.overview()
    assert len(calls) == 2


def test_the_sweep_runs_in_a_process_of_its_own(
    orch: Orchestrator, project: str, repo: Path, queued: None
) -> None:
    _, worker = archived(orch, project)
    push(repo, worker)

    assert orch.tidy_worktrees()

    deadline = time.monotonic() + 30
    while Path(worker.cwd).exists() and time.monotonic() < deadline:
        time.sleep(0.1)
    assert not Path(worker.cwd).exists()
    with worktrees.lock():  # the process has let go of it
        pass


def test_the_code_view_says_why_the_worktree_is_gone(
    orch: Orchestrator, project: str, repo: Path, queued: None
) -> None:
    _, worker = archived(orch, project)
    push(repo, worker)
    orch.clear_worktrees()

    with pytest.raises(OrchestratorError, match="was removed after its work was merged or pushed"):
        orch.code_changes(worker.id)


def test_a_file_that_outlives_the_removal_goes_too(
    orch: Orchestrator, project: str, repo: Path, queued: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, worker = archived(orch, project)
    push(repo, worker)
    real = git.remove_clean_worktree

    def outlived(where: str, path: Path) -> None:
        real(where, path)
        path.mkdir()
        (path / "late.log").write_text("late\n")
        raise git.GitError("failed to delete: Directory not empty")

    monkeypatch.setattr(git, "remove_clean_worktree", outlived)
    assert orch.clear_worktrees() == [worker.id]
    assert not Path(worker.cwd).exists()


# -- a chat that comes back -----------------------------------------------------------------


def removed(orch: Orchestrator, project: str, repo: Path) -> tuple[str, Agent]:
    """A finished chat whose worktree is gone; its turns really run (the fake provider)."""
    chat = orch.start_chat(project, "Fix the login")["chat"]["id"]
    first, _ = orch.spawn(project, "TOUCH made.txt", parent_id=chat)
    assert orch.wait([chat, first.id], timeout=30)[0]
    own = Path(first.cwd) / config.identity_path(first.id)
    own.parent.mkdir(parents=True, exist_ok=True)
    own.write_text("the login worker\n")
    run_git(first.cwd, "add", "-A")
    run_git(first.cwd, "commit", "-q", "-m", "made")
    push(repo, first)
    orch.archive_chat(project, chat, confirm=True)
    assert orch.clear_worktrees() == [first.id]
    assert not Path(first.cwd).exists()
    return chat, first


@pytest.mark.parametrize("who", ["lead", "owner", "sharing"])
def test_a_message_checks_the_worktree_out_again(
    orch: Orchestrator, project: str, repo: Path, who: str
) -> None:
    chat, worker = removed(orch, project, repo)
    if who == "sharing":
        agent = orch.create_agent(project, parent_id=chat, share_with=worker.id).id
    else:
        agent = chat if who == "lead" else worker.id

    run = orch.send(agent, "go on")
    assert orch.wait([agent], timeout=30)[0]

    ended = orch.store.get_run(run.id)
    assert ended is not None and ended.status is RunStatus.DONE, ended
    root = Path(worker.cwd)
    assert (root / "made.txt").exists()
    assert run_git(root, "symbolic-ref", "--short", "HEAD") == worker.branch
    assert (root / config.identity_path(worker.id)).read_text() == "the login worker\n"
    notes = [e["text"] for e in orch.chat_record(project, chat)["entries"] if e["kind"] == "note"]
    assert f"Checked `{worker.branch}` out again: its worktree had been removed." in notes


def test_a_branch_deleted_meanwhile_starts_from_the_base_again(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    chat, worker = removed(orch, project, repo)
    run_git(repo, "branch", "-D", worker.branch or "")

    orch.send(chat, "go on")
    assert orch.wait([chat], timeout=30)[0]

    assert run_git(worker.cwd, "rev-parse", "HEAD") == run_git(repo, "rev-parse", "main")


def test_a_lead_answers_when_its_teams_worktree_cannot_come_back(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    chat, worker = removed(orch, project, repo)
    run_git(repo, "checkout", "-qf", worker.branch or "")  # git allows it in one place only

    run = orch.send(chat, "go on")
    assert orch.wait([chat], timeout=30)[0]

    ended = orch.store.get_run(run.id)
    assert ended is not None and ended.status is RunStatus.DONE
    entries = orch.chat_record(project, chat)["entries"]
    assert any("could not be checked out again" in entry["text"] for entry in entries)
    with pytest.raises(OrchestratorError, match="cannot take over"):
        orch.take_over(worker.id, by="test")
    assert orch.store.paused(worker.id) is None


def test_a_take_over_checks_the_worktree_out_again(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    _, worker = removed(orch, project, repo)

    taken = orch.take_over(worker.id, by="test")

    assert (Path(taken.cwd) / "made.txt").exists()


def test_nothing_is_written_through_a_link(tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    root = tmp_path / "root"
    root.mkdir()
    (root / ".agents").symlink_to(outside)

    assert worktrees._own_folder(root, config.IDENTITY_DIR) is None


# -- cleaning up a merged task (archive.clean_up_task) --------------------------------------


def cleaned(orch: Orchestrator, project: str) -> tuple[str, Agent]:
    """A chat cleaned up after its merge, and the worker it had; their turns really ran."""
    chat = orch.start_chat(project, "Fix the login")["chat"]["id"]
    worker, _ = orch.spawn(project, "TOUCH made.txt", parent_id=chat)
    assert orch.wait([chat, worker.id], timeout=30)[0]
    run_git(worker.cwd, "add", "-A")
    run_git(worker.cwd, "commit", "-q", "-m", "made")
    orch.clean_up_task(chat, run_git(worker.cwd, "rev-parse", "HEAD"))
    return chat, worker


def test_a_cleaned_up_chat_keeps_its_record_and_is_found(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    chat, worker = cleaned(orch, project)

    assert orch.store.get_agent(worker.id) is None
    assert not Path(worker.cwd).exists() and not git.branch_exists(repo, worker.branch or "")
    assert orch.chat_list(project) == []
    assert [view["id"] for view in orch.chat_list(project, archived=True)] == [chat]
    entries = orch.chat_record(project, chat)["entries"]
    assert any(e["kind"] == "message" and e["text"] == "Fix the login" for e in entries)
    assert any(e["agent_id"] == worker.id and e["kind"] == "reply" for e in entries)
    assert entries[-1]["text"].startswith("Cleaned up after the merge")
    again = orch.clean_up_task(chat, run_git(repo, "rev-parse", "main"))
    assert again == {"removed": [], "archived": chat}
    assert orch.chat_record(project, chat)["entries"] == entries  # said once
    for words in ("fix login", "TOUCH made.txt"):  # the owner's message, and the worker's task
        (result,) = orch.search_chats(project, words)
        assert result["chat"]["id"] == chat and result["chat"]["archived"]


def test_a_cleaned_up_chat_is_reopened_by_a_message_and_deleted_on_its_own(
    orch: Orchestrator, project: str
) -> None:
    chat, _ = cleaned(orch, project)

    run = orch.send(chat, "one more thing")
    assert orch.wait([chat], timeout=30)[0]

    ended = orch.store.get_run(run.id)
    assert ended is not None and ended.status is RunStatus.DONE, ended
    assert [view["id"] for view in orch.chat_list(project)] == [chat]
    orch.delete_chat(project, chat, confirm=True)
    assert orch.search_chats(project, "login") == []


def test_a_cleaned_up_lead_with_a_worktree_gets_a_new_one_from_the_base(
    orch: Orchestrator, project: str, repo: Path
) -> None:
    lead, _ = orch.spawn(project, "TOUCH made.txt", role="lead", worktree=True)
    assert orch.wait([lead.id], timeout=30)[0]
    run_git(lead.cwd, "add", "-A")
    run_git(lead.cwd, "commit", "-q", "-m", "made")
    orch.clean_up_task(lead.id, run_git(lead.cwd, "rev-parse", "HEAD"))
    assert not Path(lead.cwd).exists() and not git.branch_exists(repo, lead.branch or "")

    run = orch.send(lead.id, "go on")
    assert orch.wait([lead.id], timeout=30)[0]

    ended = orch.store.get_run(run.id)
    assert ended is not None and ended.status is RunStatus.DONE, ended
    assert run_git(lead.cwd, "rev-parse", "HEAD") == run_git(repo, "rev-parse", "main")


def test_a_cleanup_ends_what_could_wake_the_chat_and_keeps_its_memory_cards(
    orch: Orchestrator, project: str, queued: None
) -> None:
    chat, worker = a_chat(orch, project)
    question = orch.request_decision(chat, "Which one?", ["a", "b"])
    card = decisions.record(
        orch.store, orch.agent(chat), "Keep it?", ["yes", "no"], None, kind=memories.KIND
    )
    default = workflows.find("default")
    step_runs.start(orch.store, chat, default, "Fix the login", "fake", None, None)

    orch.clean_up_task(chat, run_git(worker.cwd, "rev-parse", "HEAD"))

    states = {each.id: each.state for each in decisions.asked_by(orch.store, chat)}
    assert states == {question.id: decisions.WITHDRAWN, card.id: decisions.OPEN}
    assert step_runs.running(orch.store) == []
    run = step_runs.latest(orch.store, chat)
    assert run is not None and run.status == step_runs.STOPPED


def test_a_turn_queued_during_the_cleanup_keeps_the_worktree(
    orch: Orchestrator, project: str, queued: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    lead = orch.create_agent(project, role="lead", worktree=True)
    git.add_worktree(orch.project(project).path, lead.cwd, lead.branch or "", "main")
    real = worktrees.lock

    def message_first(wait: bool = True):
        orch.store.add_run(lead.id, "go on")
        return real(wait)

    monkeypatch.setattr(worktrees, "lock", message_first)
    with pytest.raises(OrchestratorError, match="has a queued or running turn"):
        orch.clean_up_task(lead.id, run_git(lead.cwd, "rev-parse", "HEAD"))
    assert Path(lead.cwd).is_dir() and orch.store.archived() == {}
