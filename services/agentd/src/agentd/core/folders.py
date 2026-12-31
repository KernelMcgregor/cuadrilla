"""Folders without Git (spec item 17, ADR 0015): the copy each chat works on, its snapshots, undoing
and applying its changes, and Initialize Git, after which the folder and its chats are like any
other's. The copies themselves: copies.py."""

from __future__ import annotations

import contextlib
import fcntl
import time
from collections.abc import Callable
from dataclasses import asdict
from pathlib import Path
from typing import Any, Protocol

from .. import (
    applied,
    branch_flow,
    branch_names,
    config,
    copies,
    git,
    record,
    repo_trees,
    workflow_picks,
)
from ..errors import NeedsConfirmation, OrchestratorError
from ..models import Agent, Project
from ..store import Store

COPIED = (
    "Working on a copy of {folder}, which is not a Git repository; the folder changes when"
    " you apply the chat's changes to it."
)
UNREADABLE = (
    "{folder} can't be read: the system refuses it. On macOS, allow it under Files and Folders in"
    " System Settings > Privacy & Security."
)
NO_TREE = "The repository `{name}` could not be checked out for this chat: {why}"
IN_REPOS = (
    "Working on the branch `{branch}` in a worktree of each repository of {folder}: {names}. Its"
    " other files are a copy; the folder changes when you apply the chat's changes to them."
)


REPOS_KEPT = 2.0  # seconds the repositories found in a folder are kept: the state is read often
_found: dict[tuple[str, bool], tuple[float, list[dict[str, str | None]]]] = {}


def repositories(project: Project) -> list[dict[str, str | None]]:
    """The project's repositories (ADR 0019), as they are on the disk now: the folder's own or,
    when it is in none, those one level down. [{name, path, branch}], `branch` None for a
    detached head. Found each time and never stored, so one cloned in later is there too."""
    key = (project.path, project.git)
    kept = _found.get(key)
    now = time.monotonic()
    if kept and now - kept[0] < REPOS_KEPT:
        return kept[1]
    own = project.git or Path(project.path, ".git").exists()  # or made one by other means
    paths = [Path(project.path)] if own else git.repositories_in(project.path)
    found = [
        {"name": path.name, "path": str(path), "branch": git.head_branch(path)} for path in paths
    ]
    _found[key] = (now, found)
    return found


def project_repositories(orch: Facade, project: Project) -> list[dict[str, str | None]]:
    return repositories(project)


def project_refused(orch: Facade, project: Project) -> bool:
    """Whether the project's folder can't be read, so that its repositories aren't known."""
    return git.refused(project.path)


def context(
    agent: Agent,
    project: Project,
    trees: list[repo_trees.Tree] | None = None,
    lead: bool = False,
) -> str:
    """What an agent of a folder that is no repository is told about where it works; `trees`: the
    repositories of its workspace; `lead`: it leads the task there."""
    if trees:
        text = repo_trees.brief(trees, project.path, lead)
        return text + _not_copied(agent, project)
    names = [path.name for path in git.repositories_in(project.path)]
    if names and lead and agent.cwd == project.path:
        listed = ", ".join(f"`{name}`" for name in names)
        return (
            f"This folder is not a Git repository; it holds {len(names)}: {listed}. You are in the"
            " user's own checkouts: read them, and change no file here. Branches, commits and pull"
            " requests go through `quick_action`, in one repository or in each; do not run `git init`."
        )
    if names:
        listed = ", ".join(f"`{name}`" for name in names)
        text = (
            f"This folder is not a Git repository; it holds {len(names)}: {listed}. This task has"
            " no commits, branches or pull requests, whatever your role or a skill says: change"
            " files only, leave the repositories' Git to the user, and do not run `git init`."
        )
    else:
        text = (
            "This folder has no Git: no commits, branches or pull requests, whatever your role or"
            " a skill says, and do not run `git init`."
        )
    if agent.cwd == project.path:
        return text
    text += (
        f" You work in a copy of `{project.path}`. Change files only in the copy, never in the"
        " folder itself: the user applies your changes to it."
    )
    return text + _not_copied(agent, project)


def _not_copied(agent: Agent, project: Project) -> str:
    about = copies.about(copies.of(project.name, agent.id, agent.cwd)) if agent.owns_copy else None
    if about and (left_out := copies.described(about, 20)):
        return f" Not in the copy, and to be read in the folder: {left_out}."
    return ""


class Facade(Protocol):
    """What these functions use of the facade (they are its methods)."""

    store: Store

    def project(self, name: str) -> Project: ...

    def chat_lead(self, project_name: str, chat_id: str) -> Agent: ...


def copy_of(store: Store, agent: Agent) -> copies.Copy | None:
    """The copy the agent works in, its own or a teammate's; None: it works in none."""
    owner = _copy_owner(store, agent)
    return copies.of(owner.project or "", owner.id, owner.cwd) if owner else None


def _copy_owner(store: Store, agent: Agent) -> Agent | None:
    """The agent whose copy the agent works in, itself or a teammate; None: it works in none."""
    if agent.project is None or agent.owns_copy:
        return agent if agent.project else None
    project = store.get_project(agent.project)
    if project is None or project.git or agent.cwd == project.path:
        return None
    team = store.list_agents(agent.project)
    return next((each for each in team if each.owns_copy and each.cwd == agent.cwd), None)


def _start(store: Store, project: Project) -> Callable[[Path], str | None]:
    """What a new branch in a repository of the folder starts from: its work branch."""
    return lambda repo: branch_flow.start_ref(store, project, repo)


def on_checkouts(store: Store, agent: Agent, project: Project | None) -> bool:
    """Whether the agent, a chat's lead, still works in the folder itself, where the owner's checkouts
    are: in one of several repositories, until the chat has picked a workflow (auto_pick.py). Only
    then are files to be written, in a workspace with a worktree of each (ADR 0035)."""
    return (
        project is not None
        and agent.owns_copy
        and workflow_picks.picking(store, agent.id)
        and not Path(agent.cwd).exists()
        and not copies.of(project.name, agent.id, agent.cwd).made
        and bool(repo_trees.sources(project))
    )


def make_copy(store: Store, agent: Agent, project: Project, again: bool = False) -> list[str]:
    """Make the agent's copy: of the copy of the agent it starts from (base_ref) when that one
    is there, else of the folder, with a worktree of each repository in it (repo_trees.py). What
    the chat is told of it. `again`: it had one, so its branches keep their names."""
    copy = copies.of(project.name, agent.id, agent.cwd)
    start = store.get_agent(agent.base_ref) if agent.base_ref else None
    source = Path(start.cwd) if start and start.owns_copy and Path(start.cwd).is_dir() else None
    names: set[str] | None = {repo.name for repo in repo_trees.sources(project)}
    if start and source:
        held = copies.of(project.name, start.id, start.cwd).repos
        # A copy from before holds the repositories' files, and so does one made of it. A name the
        # other agent made something of itself is a part of its copy.
        names = None if held is None else held | {n for n in names if not (source / n).exists()}
    about = copies.make(copy, source or Path(project.path), names)
    failed = repo_trees.ensure(store, agent, project, _start(store, project))
    if not again:
        # A failure costs the better name alone: the branches keep the one they were made with.
        with contextlib.suppress(git.GitError, copies.CopyError, OSError):
            branch_names.follow_title(store, agent.id)
    trees = repo_trees.read(store, agent)
    if trees:
        listed = ", ".join(f"`{tree.name}`" for tree in trees)
        note = IN_REPOS.format(branch=trees[0].branch, folder=project.path, names=listed)
    else:
        note = COPIED.format(folder=project.path)
    if left_out := copies.described(about):
        note += f" Left out: {left_out}."
    return [note, *(NO_TREE.format(name=name, why=why) for name, why in failed.items())]


def repo_worktrees(store: Store, agent: Agent, project: Project) -> list[repo_trees.Tree]:
    """The repositories of the workspace the agent works in, as its turn starts: with the
    worktrees of those cloned into the folder since (repo_trees.ensure)."""
    if project.git:
        return []
    if owner := _copy_owner(store, agent):
        known = copies.of(project.name, owner.id, owner.cwd).repos or frozenset()
        failed = repo_trees.ensure(store, owner, project, _start(store, project))
        for name in failed.keys() - known:  # once: it is known from now on
            with store.connection() as conn:
                record.chat_note(conn, owner.id, NO_TREE.format(name=name, why=failed[name]))
    return repo_trees.read(store, agent)


def view(agent: Agent | None) -> dict[str, Any] | None:
    """An agent's own copy, as a chat shows it: {folder, made_at, left_out, left_out_total,
    changed: whether a turn ever changed it}, all null or empty before it is made; None: it has none."""
    if agent is None or not agent.owns_copy or agent.project is None:
        return None
    copy = copies.of(agent.project, agent.id, agent.cwd)
    about = copies.about(copy) or {
        "folder": None,
        "made_at": None,
        "left_out": [],
        "left_out_total": 0,
    }
    return about | {"changed": copies.ever_changed(copy)}


def _chat_copy(orch: Facade, project_name: str, chat_id: str) -> tuple[Project, Agent, copies.Copy]:
    project, lead = orch.project(project_name), orch.chat_lead(project_name, chat_id)
    if not lead.owns_copy:
        why = "is in a Git repository: use its branch" if project.git else "has no copy of its own"
        raise OrchestratorError(f"the chat {why}")
    return project, lead, copies.of(project.name, lead.id, lead.cwd)


@contextlib.contextmanager
def _told() -> Any:
    """A failure of the copy or of git as an answer to the caller."""
    try:
        yield
    except (copies.CopyError, git.GitError, OSError) as exc:
        raise OrchestratorError(str(exc)) from None


@contextlib.contextmanager
def _alone(project: Project) -> Any:
    """One change of the project's folder at a time: an apply or Initialize Git."""
    locks = config.snapshots_dir(project.name).parent
    locks.mkdir(parents=True, exist_ok=True, mode=0o700)
    with open(locks / f".{project.name}.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def chat_snapshots(orch: Facade, project_name: str, chat_id: str) -> list[dict[str, Any]]:
    """The snapshots of the chat's copy, the newest first: {id, at, label, agent, run, files},
    `files` those that differ from the one before."""
    _, _, copy = _chat_copy(orch, project_name, chat_id)
    with _told():
        return [asdict(each) for each in copies.snapshots(copy)]


def undo_file(
    orch: Facade, project_name: str, chat_id: str, path: Any, to: Any = None
) -> dict[str, Any]:
    """Put one file of the chat's copy back as it is in the folder's copy the changes are
    counted from, or as the snapshot `to` has it: {path, snapshot}, `snapshot` the state before
    this, to undo it with."""
    if not isinstance(path, str) or not path:
        raise OrchestratorError("'path' is required")
    if to is not None and not isinstance(to, str):
        raise OrchestratorError("'to' must be a snapshot's id")
    _, _, copy = _chat_copy(orch, project_name, chat_id)
    with _told():
        return copies.undo(copy, path, to)


def apply_chat(
    orch: Facade, project_name: str, chat_id: str, paths: Any = None, confirm: bool = False
) -> dict[str, Any]:
    """Write what the chat changed (only `paths`, when given) to the folder: {applied,
    too_large}. Files that changed in the folder since they were copied are overwritten only
    with `confirm`, else NeedsConfirmation names them and nothing is written."""
    if paths is not None and not (
        isinstance(paths, list) and paths and all(isinstance(path, str) for path in paths)
    ):
        raise OrchestratorError("'paths' must be a list of files")
    with _alone(orch.project(project_name)), _told():
        project, lead, copy = _chat_copy(orch, project_name, chat_id)

        def note(written: copies.Written) -> None:
            with orch.store.transaction() as conn:
                applied.note(conn, project.name, lead.id, written)

        try:
            done = copies.apply(copy, Path(project.path), paths, confirm, note)
        except copies.Conflict as exc:
            raise NeedsConfirmation(
                f"changed in {project.name} since this chat copied it, and would be"
                f" overwritten: {exc}"
            ) from None
    if count := len(done["applied"]):
        text = f"Applied {count} changed file{'' if count == 1 else 's'} to {project.name}."
        with orch.store.transaction() as conn:
            record.chat_note(conn, lead.id, text)
    return done


def applied_files(orch: Facade, project_name: str) -> list[dict[str, str]]:
    """The files of the folder that came from a chat and are still as it applied them:
    [{path, chat_id}], a deleted one too (applied.py)."""
    project = orch.project(project_name)
    return applied.listing(orch.store, project.name, Path(project.path))


def initialize_git(orch: Facade, project_name: str) -> dict[str, Any]:
    """Make the project's folder a Git repository, with its files committed, and the copies of
    its chats worktrees on branches of their own (copies.initialize). A folder that has become
    a repository by other means is taken as it is, once no chat has a copy. Refused while a
    turn is queued or running in it. {project, branch, agents: those whose copies became
    worktrees, left_out: [{path, reason, size}], not committed}."""
    with _alone(orch.project(project_name)):
        return _initialize(orch, orch.project(project_name))


def _initialize(orch: Facade, project: Project) -> dict[str, Any]:
    if project.git:
        raise OrchestratorError(f"{project.name} has Git already")
    owners = [agent for agent in orch.store.list_agents(project.name) if agent.owns_copy]
    ids = {agent.id for agent in orch.store.list_agents(project.name)}
    if busy := sorted({run.agent_id for run in orch.store.active_runs()} & ids):
        raise OrchestratorError(f"{', '.join(busy)} has a queued or running turn: stop it first")
    folder = Path(project.path)
    if git.refused(folder):
        raise OrchestratorError(UNREADABLE.format(folder=folder))
    branches = {agent.id: repo_trees.branch_of(agent) for agent in owners}
    owned = {branches[a.id]: copies.of(project.name, a.id, a.cwd) for a in owners}
    left: list[copies.LeftOut] = []
    with _told():
        found = (folder / ".git").exists()
        if found and (made := [agent.id for agent in owners if owned[branches[agent.id]].made]):
            raise OrchestratorError(
                f"{project.name} was made a Git repository by other means, and these chats"
                f" still have copies from before: {', '.join(made)}. Apply and delete them first"
            )
        if found:
            branch = git.current_branch(folder)
        elif nested := git.repositories_in(folder):
            named = ", ".join(path.name for path in nested)
            raise OrchestratorError(f"{project.name} holds Git repositories already: {named}")
        else:
            branch, left = copies.initialize(folder, owned)
    if not orch.store.set_git(project.name, branch, branches):
        if not found:
            copies.revert(folder, owned.values())
        raise OrchestratorError("an agent started meanwhile: nothing was changed, try again")
    for copy in owned.values():
        with contextlib.suppress(OSError):  # its snapshots: the branches hold the work now
            copies.forget(copy)
    return {
        "project": project.name,
        "branch": branch,
        "agents": sorted(branches),
        "left_out": [asdict(each) for each in left],
    }
