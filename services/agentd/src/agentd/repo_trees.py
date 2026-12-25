"""The repositories of a chat's workspace in a folder that holds several (ADR 0024; table
`agent_repos`).

Such a workspace has the folder's shape: `<cwd>/<name>` is a worktree of the repository
`<folder>/<name>` on the agent's branch, and the folder's other files are a copy (copies.py). Every
repository has its worktree from the start; one is the chat's only once it is `touched`. The rows
belong to the agent that owns the workspace; the agents that share it read them by its directory.
A copy made before there were such workspaces holds the repositories' files, and stays as it is.
"""

from __future__ import annotations

import contextlib
import os
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from . import config, copies, git, rules
from .models import Agent, Project
from .store import Store


@dataclass(frozen=True)
class Tree:
    """A repository of a workspace. `repo`: the owner's checkout of it; `path`: the worktree;
    `base_ref`: what its branch started from, and is compared with; `start`: that commit then.
    `changed`, `added`, `removed`: whether the chat changed it and by how many lines, as `measure`
    last found, for what is read too often to ask git (a listing of chats)."""

    agent_id: str
    name: str
    repo: Path
    path: Path
    branch: str
    base_ref: str
    start: str
    changed: bool = field(default=False, compare=False)
    added: int = field(default=0, compare=False)
    removed: int = field(default=0, compare=False)


_SELECT = (
    "SELECT r.agent_id, r.name, r.branch, r.base_ref, r.start, r.changed, r.added, r.removed,"
    " a.cwd, p.path"
    " FROM agent_repos r JOIN agents a ON a.id = r.agent_id JOIN projects p ON p.name = a.project"
)


def _tree(row: Any) -> Tree:
    name = row["name"]
    repo, path = Path(row["path"], name), Path(row["cwd"], name)
    return Tree(
        row["agent_id"],
        name,
        repo,
        path,
        row["branch"],
        row["base_ref"],
        row["start"],
        bool(row["changed"]),
        row["added"] or 0,
        row["removed"] or 0,
    )


def read(store: Store, agent: Agent) -> list[Tree]:
    """The repositories of the workspace the agent works in, its own or a teammate's, by name."""
    if agent.project is None:
        return []
    with store.connection() as conn:
        rows = conn.execute(
            f"{_SELECT} WHERE a.project = ? AND a.cwd = ? ORDER BY r.name",
            (agent.project, agent.cwd),
        ).fetchall()
    return [_tree(row) for row in rows]


def of_project(store: Store, project: str) -> dict[str, list[Tree]]:
    """The repositories of each workspace of the project, by the agent that owns it."""
    with store.connection() as conn:
        rows = conn.execute(
            f"{_SELECT} WHERE a.project = ? ORDER BY r.agent_id, r.name", (project,)
        ).fetchall()
    found: dict[str, list[Tree]] = {}
    for row in rows:
        found.setdefault(row["agent_id"], []).append(_tree(row))
    return found


def sources(project: Project) -> list[Path]:
    """The repositories a workspace of the project has: those one level down in its folder, and
    none when the folder is a repository itself."""
    if project.git or Path(project.path, ".git").exists():
        return []
    return git.repositories_in(project.path)


def ensure(store: Store, owner: Agent, project: Project) -> dict[str, str]:
    """Give the made workspace of `owner` the worktrees it lacks: each repository's when it is
    new, one cloned in since, and one whose directory was deleted. A name the chat made something
    of itself stays the chat's. Returns the repositories that could not have one, with why."""
    copy = copies.of(project.name, owner.id, owner.cwd)
    if not copy.made or copy.repos is None:
        return {}
    failed: dict[str, str] = {}
    with copies.locked(copy):
        there = {tree.name: tree for tree in read(store, owner)}
        for repo in sources(project):
            path = copy.root / repo.name
            if os.path.lexists(path):
                continue
            try:
                if tree := there.get(repo.name):
                    git.git(repo, "worktree", "prune")
                    git.add_worktree(repo, path, tree.branch, tree.start)
                else:
                    _add(store, owner, copy, repo, path)
            except (git.GitError, OSError) as exc:
                failed[repo.name] = str(exc)
    return failed


def _add(store: Store, owner: Agent, copy: copies.Copy, repo: Path, path: Path) -> None:
    """A new repository of the workspace, on a branch from what is checked out in the owner's
    checkout, or from the branch of the agent the workspace starts from."""
    git.ensure_initial_commit(repo)
    head = git.git(repo, "rev-parse", "HEAD", timeout=git.CHECK_TIMEOUT)
    base = git.head_branch(repo) or head
    if owner.base_ref and git.branch_exists(repo, from_branch := branch_of(owner.base_ref)):
        base = from_branch
    ref = f"refs/heads/{base}" if base != head else head
    start = git.git(repo, "rev-parse", f"{ref}^{{commit}}", timeout=git.CHECK_TIMEOUT)
    branch = branch_of(owner.id)
    copies.leave_out(copy, repo.name)  # first: its files are never the copy's
    with store.connection() as conn:  # before the worktree, so that none is there unrecorded
        conn.execute(
            "INSERT OR REPLACE INTO agent_repos (agent_id, name, branch, base_ref, start)"
            " VALUES (?, ?, ?, ?, ?)",
            (owner.id, repo.name, branch, base, start),
        )
    try:
        git.add_worktree(repo, path, branch, start)
    except git.GitError, OSError:
        if not path.exists():
            _forget(store, owner.id, repo.name)
        raise


def begin_at(store: Store, agent_id: str, name: str, base: str, start: str) -> None:
    """Have the agent's branch in the repository `name` start from `base`, at the commit `start`,
    when its workspace is made (ensure)."""
    with store.connection() as conn:
        conn.execute(
            "INSERT INTO agent_repos (agent_id, name, branch, base_ref, start)"
            " VALUES (?, ?, ?, ?, ?)",
            (agent_id, name, branch_of(agent_id), base, start),
        )


def _forget(store: Store, agent_id: str, name: str) -> None:
    with store.connection() as conn:
        conn.execute("DELETE FROM agent_repos WHERE agent_id = ? AND name = ?", (agent_id, name))


def branch_of(agent_id: str) -> str:
    return f"orch/{agent_id}"


def touched(tree: Tree) -> bool:
    """Whether the chat changed the repository: a commit since its branch was made, or a change
    not committed. Raises GitError."""
    if not tree.repo.is_dir():
        return False
    if git.branch_exists(tree.repo, tree.branch, git.CHECK_TIMEOUT):
        ref = f"refs/heads/{tree.branch}"
        if git.git(tree.repo, "rev-parse", ref, timeout=git.CHECK_TIMEOUT) != tree.start:
            return True
    if not tree.path.is_dir():
        return False
    head = git.git(tree.path, "rev-parse", "HEAD", timeout=git.CHECK_TIMEOUT)
    return head != tree.start or git.uncommitted(tree.path) > 0


def measure(store: Store, trees: list[Tree]) -> None:
    """Record what the chat changed in each repository now. One that cannot be read keeps what
    was recorded; never raises."""
    for tree in trees:
        try:
            changed, files = touched(tree), []
            if changed and tree.path.is_dir():
                files = rules.diff(str(tree.path), _base(tree)).files
        except git.GitError, rules.RuleError, OSError:
            continue
        lines = sum(file.added for file in files), sum(file.removed for file in files)
        with store.connection() as conn:
            conn.execute(
                "UPDATE agent_repos SET changed = ?, added = ?, removed = ?"
                " WHERE agent_id = ? AND name = ?",
                (int(changed), *lines, tree.agent_id, tree.name),
            )


def mark_changed(store: Store, trees: list[Tree], path: str) -> None:
    """Record that an agent edited the file `path`, from the workspace's top: its repository is
    the chat's from now on, before the turn's end measures it. `trees` are the turn's: the one
    recorded is marked in it, so that it is recorded once."""
    name = path.split("/")[0]
    at = next((i for i, tree in enumerate(trees) if tree.name == name and not tree.changed), None)
    if at is not None:
        trees[at] = replace(trees[at], changed=True)
        with store.connection() as conn:
            conn.execute(
                "UPDATE agent_repos SET changed = 1 WHERE agent_id = ? AND name = ?",
                (trees[0].agent_id, name),
            )


def _base(tree: Tree) -> str:
    """What the work is merged into; the commit it started at when that branch is gone (an agent's,
    deleted with it)."""
    found = git.resolve_commit(tree.repo, tree.base_ref, git.view_env(tree.repo))
    return tree.base_ref if found else tree.start


def held(tree: Tree, base: str | None = None, deadline: float | None = None) -> str | None:
    """What of the repository would be lost with its worktree and branch, in words: commits not
    in `base` (the tree's own when None) and changes not committed. None: nothing. Raises
    GitError."""
    if not tree.repo.is_dir():
        return None  # its branch went with it
    into = base or _base(tree)
    commits, changes = git.unsaved_work(tree.repo, tree.path, tree.branch, into, deadline)
    parts = []
    if commits:
        what = "the merged pull request" if git.is_commit(into) and base else into
        plural = "commit" if commits == 1 else "commits"
        parts.append(f"{commits} {plural} not merged into {what} in {tree.name}")
    if changes:
        plural = "change" if changes == 1 else "changes"
        parts.append(f"{changes} uncommitted {plural} in {tree.name}")
    return " and ".join(parts) or None


def disposable(tree: Tree) -> bool:
    """git.disposable, for the repository's worktree; one that is gone is. Raises GitError."""
    if not tree.path.exists():
        return True
    return git.disposable(tree.repo, tree.path, tree.branch, _base(tree))


def put_away(tree: Tree) -> None:
    """Remove the repository's clean worktree, keeping its branch if the chat changed it: `ensure`
    checks it out again. Raises GitError when git refuses."""
    changed = touched(tree)
    if tree.path.exists():
        git.remove_clean_worktree(tree.repo, tree.path)
    if not changed and git.branch_exists(tree.repo, tree.branch):
        git.git(tree.repo, "branch", "-D", tree.branch, timeout=git.CHECK_TIMEOUT)


def remove(store: Store, owner: Agent, delete_branches: bool) -> None:
    """Remove the worktrees of the agent's workspace, whatever they hold, with their branches, or
    only those of the repositories the chat did not change. Raises GitError; what was removed by
    then stays so, and calling it again goes on."""
    for tree in read(store, owner):
        if tree.repo.is_dir():
            keep = not delete_branches and touched(tree)
            git.remove_worktree(tree.repo, tree.path, None if keep else tree.branch)
        _forget(store, owner.id, tree.name)


def git_dirs(trees: list[Tree]) -> list[str]:
    """The git directories that commits in the worktrees are written to."""
    found = []
    for tree in trees:
        with contextlib.suppress(git.GitError):
            found.append(str(git.common_dir(tree.path)))
    return found


def described(trees: list[Tree]) -> str:
    """The repositories with what each started from, for an agent."""
    return ", ".join(f"`{tree.name}` (from `{tree.base_ref}`)" for tree in trees)


def brief(trees: list[Tree], folder: str) -> str:
    """What an agent of the workspace is told about where it works."""
    branch = trees[0].branch
    return (
        f"Your working directory has the shape of `{folder}`, a folder that holds several Git"
        f" repositories. Each is a worktree here, on the branch `{branch}`: {described(trees)}."
        f" Change files only here, never in `{folder}` itself. Change whichever repositories the"
        " task needs, and leave the others alone. Whoever commits does so in each repository"
        " changed (`git -C <repository> commit`); a pull request is one per repository, and only"
        " for those changed. Never switch branches, and do not run `git init`. The other files"
        f" here are a copy {config.PROJECT_NAME} keeps: they have no Git, and the user applies"
        " your changes to them."
    )
