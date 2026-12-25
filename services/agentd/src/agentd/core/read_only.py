"""A read-only step (docs/workflows.md#read-only-steps): its agent works without the file-writing
tools (`tools`), and cuadrilla checks that the worktrees of the chat's team did not change while
the step ran: `record` when it starts, `changed` when it is done (core/steps.py).

In a folder of several repositories the worktree of each is read, and the copy of the other files
as the tree of its snapshot (copies.fingerprint).

A worktree is read as its HEAD and a fingerprint of what is not committed: the paths `git status`
lists (untracked ones included, ignored ones not), each with its content, the agents' own working
files (copies.WORKING) left out. A worktree that appeared during the step, a new worker's, is
unchanged when it has nothing uncommitted and no commit that the worktrees and the chat's base did
not have when the step started. A worktree that is gone by then is not read.
"""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass
from pathlib import Path

from .. import copies, git, repo_trees, roles
from ..models import Agent
from ..ownership_guard import PATH_FIELDS
from ..store import Store

WRITING_TOOLS = tuple(PATH_FIELDS)  # Write, Edit, MultiEdit, NotebookEdit


def tools(declared: tuple[str, ...] | None) -> tuple[str, ...]:
    """The built-in tools of a read-only step's agent: the `declared` ones (None: the program's
    default set, read as roles.STANDARD_TOOLS) without the file-writing ones."""
    found = roles.STANDARD_TOOLS if declared is None else declared
    return tuple(tool for tool in found if tool not in WRITING_TOOLS)


@dataclass(frozen=True)
class Place:
    """A worktree of the team, or the copy in place of one. `what`: whose, in words; `start`: a
    commit known before the step, when the worktree's own is recorded."""

    what: str
    path: str
    start: str | None = None
    copy: copies.Copy | None = None


def places(store: Store, team: list[Agent]) -> list[Place]:
    """The worktrees that exist, one of each: those the team's agents own, and in a workspace of
    several repositories each one's and the copy of the other files."""
    found: dict[str, Place] = {}
    for agent in team:
        if not agent.owns_worktree or not Path(agent.cwd).is_dir():
            continue
        whose = f"`{agent.id}`'s worktree"
        if not agent.owns_copy:
            found.setdefault(agent.cwd, Place(whose, agent.cwd))
            continue
        trees = [tree for tree in repo_trees.read(store, agent) if tree.path.is_dir()]
        for tree in trees:
            path = str(tree.path)
            found.setdefault(path, Place(f"{whose} of {tree.name}", path, tree.start))
        if trees:
            copy = copies.of(agent.project or "", agent.id, agent.cwd)
            place = Place(f"`{agent.id}`'s copy of the other files", agent.cwd, copy=copy)
            found.setdefault(agent.cwd, place)
    return list(found.values())


@dataclass(frozen=True)
class Tree:
    head: str
    changes: str  # the fingerprint of what is not committed; "" for nothing


def record(places: list[Place], repo: str | None, base: str) -> str:
    """The team's worktrees as they are now, and the commits they and `base` (the chat's base
    branch, in the repository at `repo`; None: a folder of several) are at, as the row keeps it.
    Raises GitError (also for a base that names no commit: a new worktree could not be told from
    one with work), CopyError, OSError."""
    trees = {place.path: _read(place) for place in places}
    heads = {tree.head for tree in trees.values() if tree.head}
    if repo is not None:
        found = git.resolve_commit(repo, base, git.view_env(repo))
        if found is None:
            raise git.GitError(f"the base branch '{base}' names no commit")
        heads.add(found)
    known = sorted(heads)
    return json.dumps(
        {"known": known, "trees": {cwd: [tree.head, tree.changes] for cwd, tree in trees.items()}}
    )


def changed(places: list[Place], recorded: str) -> list[str]:
    """What changed in the team's worktrees since `recorded`, a sentence part each, by the agent
    that owns the worktree; []: nothing. Raises GitError, CopyError, OSError."""
    data = json.loads(recorded)
    before = {cwd: Tree(head, changes) for cwd, (head, changes) in data["trees"].items()}
    found = []
    for place in places:
        was = before.get(place.path)
        if place.copy and was is None:
            if copies.changed(place.copy):
                found.append(f"{place.what} has changed files")
            continue
        now = _read(place)
        if was is None:
            known = [*data["known"], *([place.start] if place.start else [])]
            if _new_commits(place.path, known):
                found.append(f"{place.what} has new commits")
            elif now.changes:
                found.append(f"{place.what} has uncommitted changes")
        elif now.head != was.head:
            found.append(f"{place.what} is at another commit")
        elif now.changes != was.changes:
            found.append(f"{place.what} has changed files")
    return found


def _read(place: Place) -> Tree:
    if place.copy:
        return Tree("", copies.fingerprint(place.copy))
    cwd = place.path
    env = git.view_env(cwd)
    head = git.resolve_commit(cwd, "HEAD", env) or ""
    paths = sorted(p for p in git.status_paths(cwd, env) if not f"/{p}".startswith(copies.WORKING))
    if not paths:
        return Tree(head, "")
    digest = hashlib.sha256()
    for path in paths:
        digest.update(path.encode("utf-8", "surrogateescape") + b"\0")
        digest.update(_content(Path(cwd) / path) + b"\0")
    return Tree(head, digest.hexdigest())


def _content(path: Path) -> bytes:
    """What the file holds, by digest: a link's target, `-` for none (deleted)."""
    if path.is_symlink():
        return b"link:" + os.fsencode(os.readlink(path))
    if not path.is_file():
        return b"-"
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").digest()


def _new_commits(cwd: str, known: list[str]) -> bool:
    """Whether the worktree's HEAD has a commit none of `known` has; those of other repositories
    are passed over."""
    env = git.view_env(cwd)
    known = [commit for commit in known if git.resolve_commit(cwd, commit, env)]
    args = ("rev-list", "--count", "HEAD", "--not", *known, "--")
    return int(git.git(cwd, *args, timeout=git.CHECK_TIMEOUT, env=git.own_env())) > 0
