"""The worktrees of finished chats: removed once nothing in them would be lost, and checked out
again when the chat comes back. Which chats are finished is core/chats.py's (clear_worktrees).

A removal keeps the branch, and puts the agents' own files (KEPT_DIRS, which git ignores) aside
among the owner's (config.agent_files_dir), where they also tell that the worktree was removed.
One lock (`lock`) keeps a removal apart from a turn or a take-over that needs the worktree: those
register first (a queued run, a pause) and then come here (`bring_back`), and a removal takes the
lock before it looks for them. So either the removal sees them, or they wait for it to end."""

from __future__ import annotations

import contextlib
import fcntl
import shutil
from collections.abc import Iterator
from pathlib import Path

from .. import config, copies, git, repo_trees, task_workflow
from ..models import Agent, Project
from ..store import Store
from . import env_files, folders
from .bus import NOTES_DIR

WORKING_DIRS = (config.IDENTITY_DIR, NOTES_DIR)  # the agent's own files, not the project's
KEPT_DIRS = (*WORKING_DIRS, ".agents/tasks")  # and the task folder, where git ignores it


@contextlib.contextmanager
def lock(wait: bool = True) -> Iterator[bool]:
    """Hold the lock on removing worktrees and bringing them back; without `wait`, False when
    another process holds it."""
    with open(config.runtime_dir() / "worktrees.lock", "w") as file:
        try:
            fcntl.flock(file, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        except BlockingIOError:
            yield False
            return
        yield True


def _kept(owner: Agent) -> Path:
    return config.agent_files_dir(owner.id) / "worktree"


def removed(agent: Agent) -> bool:
    """Whether the worktree the agent owns was removed, and not brought back since."""
    return _kept(agent).is_dir() and not Path(agent.cwd).exists()


def _own_folder(root: Path, name: str) -> Path | None:
    """The folder `name` of KEPT_DIRS in the worktree `root`; None when a link is on the way,
    which could lead outside it."""
    folder = root / name
    return None if any(p.is_symlink() for p in (root / ".agents", folder)) else folder


def _copy_new(source: str, target: str) -> None:
    if not Path(target).exists() and not Path(target).is_symlink():
        shutil.copy2(source, target, follow_symlinks=False)


def _copy(source: Path, target: Path) -> None:
    """Copy the folder, leaving what `target` has already as it is there."""
    if source.is_dir():
        shutil.copytree(source, target, symlinks=True, copy_function=_copy_new, dirs_exist_ok=True)


def disposable(store: Store, project: Project, owner: Agent) -> bool:
    """Whether the worktree the agent owns can go while its branch stays (git.disposable); of a
    workspace in a folder of several repositories, all of them, and its copy of the other files.
    Raises GitError, CopyError or OSError when that cannot be told."""
    if not owner.owns_copy:
        return git.disposable(project.path, owner.cwd, owner.branch or "", project.base_branch)
    if owner.base_ref is not None:
        return False  # it started with another agent's changes, which no fresh copy would have
    trees = repo_trees.of_project(store, project.name).get(owner.id, [])
    copy = copies.of(project.name, owner.id, owner.cwd)
    return bool(trees) and copies.changed(copy) == 0 and all(map(repo_trees.disposable, trees))


def remove(store: Store, project: Project, owner: Agent) -> None:
    """Remove the worktree the agent owns, keeping its branch. The caller holds the lock and
    has checked that nothing would be lost (`disposable`). Raises GitError or OSError when it
    stays."""
    root = Path(owner.cwd)
    config.private_dir()
    kept = _kept(owner)
    shutil.rmtree(kept, ignore_errors=True)
    kept.mkdir(parents=True)
    try:
        for name in KEPT_DIRS:
            if folder := _own_folder(root, name):
                _copy(folder, kept / name)
        if owner.owns_copy:
            for tree in repo_trees.of_project(store, project.name).get(owner.id, []):
                repo_trees.put_away(tree)
            copies.remove(copies.of(project.name, owner.id, owner.cwd))
        else:
            git.remove_clean_worktree(project.path, root)
    except git.GitError, OSError:
        if (root / ".git").exists() or (owner.owns_copy and root.exists()):  # git refused
            shutil.rmtree(kept, ignore_errors=True)
            raise
        # A file written there meanwhile outlived the rest: no worktree any more.
        shutil.rmtree(root, ignore_errors=True)


def delete(store: Store, project: Project, owner: Agent) -> None:
    """Delete the worktree the agent owns with its branch, and what `remove` put aside. The
    caller holds the lock and has checked that the work is merged. Raises GitError, OSError."""
    if owner.owns_copy:
        repo_trees.remove(store, owner, delete_branches=True)
        copies.remove(copies.of(project.name, owner.id, owner.cwd))
    else:
        git.remove_worktree(project.path, owner.cwd, owner.branch)
    shutil.rmtree(_kept(owner), ignore_errors=True)


def _restore(root: Path, kept: Path) -> None:
    """Put back what `remove` put aside, in the worktree made again."""
    for name in KEPT_DIRS:
        if folder := _own_folder(root, name):
            _copy(kept / name, folder)
    shutil.rmtree(kept, ignore_errors=True)


def bring_back(store: Store, agent: Agent) -> list[str]:
    """Check out again the removed worktrees that a turn or a take-over of the agent needs: the
    one it works in, its own or shared, and for a task's lead those of its task, which its
    workers join. One never made is left to its owner's first turn. Returns what happened, for
    the chat. Raises GitError when the agent's own working directory cannot be brought back."""
    project = store.get_project(agent.project) if agent.project else None
    if project is None:
        return []
    owners = [
        other
        for other in store.list_agents(project.name)
        if other.owns_worktree and other.cwd == agent.cwd
    ]
    if task_workflow.lead_of(store, agent) == agent:
        owners += [each for each in task_workflow.task_worktrees(store, agent) if each != agent]
    notes = []
    with lock():
        for owner in owners:
            root, kept = Path(owner.cwd), _kept(owner)
            branch = owner.branch or ""
            if owner.owns_copy:
                if root.exists() or not kept.is_dir():
                    continue
                try:
                    notes += folders.make_copy(store, owner, project, again=True)
                except copies.CopyError as exc:
                    if owner.cwd == agent.cwd:
                        raise git.GitError(str(exc)) from None
                    notes.append(f"The workspace of `{owner.id}` could not be made again: {exc}")
                    continue
                _restore(root, kept)
                env_files.place(store, owner, project)
                continue
            if root.exists() or not (kept.is_dir() or git.branch_exists(project.path, branch)):
                continue
            try:
                git.git(project.path, "worktree", "prune")
                base = owner.base_ref or project.base_branch
                git.add_worktree(project.path, root, branch, base)
            except git.GitError as exc:
                if owner.cwd == agent.cwd:
                    raise
                notes.append(f"The worktree of `{branch}` could not be checked out again: {exc}")
                continue
            _restore(root, kept)
            env_files.place(store, owner, project)
            notes.append(f"Checked `{branch}` out again: its worktree had been removed.")
    return notes
