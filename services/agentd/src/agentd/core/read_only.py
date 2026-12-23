"""A read-only step (docs/workflows.md#read-only-steps): its agent works without the file-writing
tools (`tools`), and cuadrilla checks that the worktrees of the chat's team did not change while
the step ran: `record` when it starts, `changed` when it is done (core/steps.py).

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

from .. import copies, git, roles
from ..models import Agent
from ..ownership_guard import PATH_FIELDS

WRITING_TOOLS = tuple(PATH_FIELDS)  # Write, Edit, MultiEdit, NotebookEdit


def tools(declared: tuple[str, ...] | None) -> tuple[str, ...]:
    """The built-in tools of a read-only step's agent: the `declared` ones (None: the program's
    default set, read as roles.STANDARD_TOOLS) without the file-writing ones."""
    found = roles.STANDARD_TOOLS if declared is None else declared
    return tuple(tool for tool in found if tool not in WRITING_TOOLS)


@dataclass(frozen=True)
class Tree:
    head: str
    changes: str  # the fingerprint of what is not committed; "" for nothing


def record(team: list[Agent], repo: str, base: str) -> str:
    """The team's worktrees as they are now, and the commits they and `base` (the chat's base
    branch, in the repository at `repo`) are at, as the row keeps it. Raises GitError (also for a
    base that names no commit: a new worktree could not be told from one with work), OSError."""
    trees = {agent.cwd: _read(agent.cwd) for agent in _worktrees(team)}
    found = git.resolve_commit(repo, base, git.view_env(repo))
    if found is None:
        raise git.GitError(f"the base branch '{base}' names no commit")
    known = sorted({tree.head for tree in trees.values()} | {found})
    return json.dumps(
        {"known": known, "trees": {cwd: [tree.head, tree.changes] for cwd, tree in trees.items()}}
    )


def changed(team: list[Agent], recorded: str) -> list[str]:
    """What changed in the team's worktrees since `recorded`, a sentence part each, by the agent
    that owns the worktree; []: nothing. Raises GitError, OSError."""
    data = json.loads(recorded)
    before = {cwd: Tree(head, changes) for cwd, (head, changes) in data["trees"].items()}
    found = []
    for agent in _worktrees(team):
        now = _read(agent.cwd)
        was = before.get(agent.cwd)
        if was is None:
            if _new_commits(agent.cwd, data["known"]):
                found.append(f"`{agent.id}`'s worktree has new commits")
            elif now.changes:
                found.append(f"`{agent.id}`'s worktree has uncommitted changes")
        elif now.head != was.head:
            found.append(f"`{agent.id}`'s worktree is at another commit")
        elif now.changes != was.changes:
            found.append(f"`{agent.id}`'s worktree has changed files")
    return found


def _worktrees(team: list[Agent]) -> list[Agent]:
    """The agents that own a Git worktree that exists, one per worktree."""
    seen: dict[str, Agent] = {}
    for agent in team:
        if agent.owns_worktree and not agent.owns_copy and Path(agent.cwd).is_dir():
            seen.setdefault(agent.cwd, agent)
    return list(seen.values())


def _read(cwd: str) -> Tree:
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
    """Whether the worktree's HEAD has a commit none of `known` has."""
    args = ("rev-list", "--count", "HEAD", "--not", *known, "--")
    return int(git.git(cwd, *args, timeout=git.CHECK_TIMEOUT, env=git.own_env())) > 0
