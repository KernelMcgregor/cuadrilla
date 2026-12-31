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
import shlex
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from . import config, copies, git, landing, record, rules
from .models import Agent, Project, ToolCall
from .store import Store

BRANCH_PREFIX = "orch/"
PREFIXES = (BRANCH_PREFIX, "feature/")  # that the owner can have the chats' branches begin with


def prefix_of(store: Store, project: str) -> str:
    """What the names of the project's new branches begin with (branch_flow.set_options)."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT prefix FROM branch_flow_options WHERE project = ?", (project,)
        ).fetchone()
    return row["prefix"] if row and row["prefix"] in PREFIXES else BRANCH_PREFIX


def bare(branch: str) -> str:
    """An agent's branch without what it begins with."""
    prefix = next((each for each in PREFIXES if branch.startswith(each)), "")
    return branch.removeprefix(prefix)


def is_agents(branch: str) -> bool:
    """Whether only an agent's branch has such a name. A chat's on another prefix is told by
    `chat_branches`: the owner's own begin with `feature/` too."""
    return branch.startswith(BRANCH_PREFIX)


def chat_branches(store: Store, project: str) -> set[str]:
    """The branches of the project's agents, archived ones too."""
    own = {agent.branch for agent in store.list_agents(project) if agent.branch}
    return own | {tree.branch for trees in of_project(store, project).values() for tree in trees}


@dataclass(frozen=True)
class Tree:
    """A repository of a workspace. `repo`: the owner's checkout of it; `path`: the worktree;
    `base_ref`: what its branch started from, and is compared with; `start`: that commit then.
    The rest is kept for what is read too often to ask git, a listing of chats (Turn, `measure`):
    whether the chat changed it, by how many lines, whether its base has all of that, the agent
    that edited it last, and how the last test run in it since then ended."""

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
    merged: bool = field(default=False, compare=False)
    edited_by: str | None = field(default=None, compare=False)
    tests: bool | None = field(default=None, compare=False)

    def view(self) -> dict[str, Any]:
        """As the interfaces list a repository the chat changed."""
        return {
            "name": self.name,
            "branch": self.branch,
            "base": self.base_ref,
            "added": self.added,
            "removed": self.removed,
            "merged": self.merged,
            "edited_by": self.edited_by,
            "tests": self.tests,
        }


_SELECT = (
    "SELECT r.agent_id, r.name, r.branch, r.base_ref, r.start, r.changed, r.added, r.removed,"
    " r.merged, r.edited_by, r.tests, a.cwd, p.path"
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
        bool(row["merged"]),
        row["edited_by"],
        None if row["tests"] is None else bool(row["tests"]),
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


def ensure(
    store: Store,
    owner: Agent,
    project: Project,
    start: Callable[[Path], str | None] = lambda repo: None,
) -> dict[str, str]:
    """Give the made workspace of `owner` the worktrees it lacks: each repository's when it is
    new, one cloned in since, and one whose directory was deleted. A name the chat made something
    of itself stays the chat's. `start`: what a new branch in a repository starts from, None for
    what is checked out there (branch_flow.start_ref). Returns the repositories that could not have one, with why."""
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
                    _add(store, owner, copy, repo, path, start)
            except (git.GitError, OSError) as exc:
                failed[repo.name] = str(exc)
    return failed


def _add(
    store: Store,
    owner: Agent,
    copy: copies.Copy,
    repo: Path,
    path: Path,
    begin: Callable[[Path], str | None],
) -> None:
    """A new repository of the workspace, on a branch from `begin`'s, else from what is checked out
    in the owner's checkout, or from the branch of the agent the workspace starts from."""
    git.ensure_initial_commit(repo)
    head = git.git(repo, "rev-parse", "HEAD", timeout=git.CHECK_TIMEOUT)
    base = begin(repo) or git.head_branch(repo) or head
    first = store.get_agent(owner.base_ref) if owner.base_ref else None
    if first and git.branch_exists(repo, from_branch := _branch(store, first, repo.name)):
        base = from_branch
    here = base != head and git.branch_exists(repo, base)
    ref = f"refs/heads/{base}" if here else base
    start = git.git(repo, "rev-parse", f"{ref}^{{commit}}", timeout=git.CHECK_TIMEOUT)
    branch = _branch(store, owner, repo.name)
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


def begin_at(store: Store, agent: Agent, name: str, base: str, start: str) -> None:
    """Have the agent's branch in the repository `name` start from `base`, at the commit `start`,
    when its workspace is made (ensure)."""
    with store.connection() as conn:
        conn.execute(
            "INSERT INTO agent_repos (agent_id, name, branch, base_ref, start)"
            " VALUES (?, ?, ?, ?, ?)",
            (agent.id, name, branch_of(agent, prefix_of(store, agent.project or "")), base, start),
        )


def _forget(store: Store, agent_id: str, name: str) -> None:
    with store.connection() as conn:
        conn.execute("DELETE FROM agent_repos WHERE agent_id = ? AND name = ?", (agent_id, name))


def branch_of(owner: Agent, prefix: str = BRANCH_PREFIX) -> str:
    """The branch a copy's owner gets in the repositories: its folder's name (branch_names.py)."""
    return prefix + Path(owner.cwd).name


def _branch(store: Store, owner: Agent, name: str) -> str:
    """The owner's branch in the repository `name`: the recorded one, else the one it has in the
    others, which may have been renamed since they were made."""
    trees = of_project(store, owner.project or "").get(owner.id, [])
    here = next((tree for tree in trees if tree.name == name), None)
    if trees:
        return (here or trees[0]).branch
    return branch_of(owner, prefix_of(store, owner.project or ""))


def rename(store: Store, owner: Agent, trees: list[Tree], branch: str) -> None:
    """Give the owner's branch in every repository of its workspace the new name `branch`, and
    tell the workspaces that started from it. Raises GitError, with all of them as they were."""
    done: list[Tree] = []
    try:
        for tree in trees:
            git.git(tree.repo, "branch", "-m", tree.branch, branch, timeout=git.CHECK_TIMEOUT)
            done.append(tree)
        with store.transaction() as conn:
            for tree in trees:
                conn.execute(
                    "UPDATE agent_repos SET branch = ? WHERE agent_id = ? AND name = ?",
                    (branch, owner.id, tree.name),
                )
                conn.execute(
                    "UPDATE agent_repos SET base_ref = ? WHERE base_ref = ? AND name = ?"
                    " AND agent_id IN (SELECT id FROM agents WHERE project = ?)",
                    (branch, tree.branch, tree.name, owner.project),
                )
            landing.rename_base(conn, owner.project or "", trees[0].branch, branch)
    except BaseException:
        for tree in done:
            with contextlib.suppress(git.GitError):
                git.git(tree.repo, "branch", "-m", branch, tree.branch, timeout=git.CHECK_TIMEOUT)
        raise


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


def _merged(tree: Tree) -> bool:
    """Whether the base, here or on a remote as last fetched, has every commit of the chat's
    changed branch, and nothing is left uncommitted. Raises GitError."""
    where = tree.path if tree.path.is_dir() else tree.repo
    if tree.path.is_dir() and git.uncommitted(tree.path):
        return False
    tip = "HEAD" if tree.path.is_dir() else f"refs/heads/{tree.branch}"
    base = _base(tree)
    remotes = [] if git.is_commit(base) else [f"--remotes=*/{base}"]
    args = ("rev-list", "--max-count=1", tip, "--not", base, *remotes, "--")
    return not git.git(where, *args, timeout=git.CHECK_TIMEOUT)


def measure(store: Store, trees: list[Tree]) -> None:
    """Record what the chat changed in each repository now. One that cannot be read keeps what
    was recorded; never raises."""
    for tree in trees:
        try:
            changed, files = touched(tree), []
            merged = changed and _merged(tree)
            if changed and tree.path.is_dir():
                files = rules.diff(str(tree.path), _base(tree)).files
        except git.GitError, rules.RuleError, OSError:
            continue
        lines = sum(file.added for file in files), sum(file.removed for file in files)
        _set(
            store, tree, changed=int(changed), merged=int(merged), added=lines[0], removed=lines[1]
        )


def _set(store: Store, tree: Tree, **values: Any) -> None:
    """Write columns of AGENT_REPOS_ADDED."""
    names = ", ".join(f"{name} = ?" for name in values)
    with store.connection() as conn:
        conn.execute(
            f"UPDATE agent_repos SET {names} WHERE agent_id = ? AND name = ?",
            (*values.values(), tree.agent_id, tree.name),
        )


class Turn:
    """What one turn of an agent does in the repositories of its workspace, recorded as its tool
    calls come: the one it edits is the chat's from then on, its own until another agent edits it,
    and a test run says how it stands until the next edit. A run whose repository, or whose own
    outcome, the command line does not tell is not recorded."""

    def __init__(self, store: Store, trees: list[Tree], agent_id: str) -> None:
        self.store, self.trees, self.agent_id = store, trees, agent_id
        self.runs: dict[str, str] = {}  # the commands not ended, by their call's id
        self.at: str | None = None  # the repository its shell is in, which some CLIs keep

    def saw(self, call: ToolCall) -> None:
        """A tool call, begun or ended (record.tool)."""
        if not self.trees:
            return
        for name in {edit.path.split("/")[0] for edit in call.edits or []}:
            if tree := self._named(name):  # written each time: another agent may have come between
                facts = {"changed": 1, "edited_by": self.agent_id, "tests": None, "merged": 0}
                _set(self.store, tree, **facts)
        command = call.input.get("command") if isinstance(call.input, dict) else None
        if isinstance(command, list):
            command = " ".join(str(word) for word in command)
        if call.id and isinstance(command, str):
            self.runs[call.id] = command
        if call.id in self.runs and call.ok is not None:
            self._ran(self.runs.pop(call.id), bool(call.ok))

    def _named(self, name: str) -> Tree | None:
        return next((tree for tree in self.trees if tree.name == name), None)

    def _ran(self, command: str, ok: bool) -> None:
        """A command line that ended. It is told apart only when it is commands joined by `&&`: in
        any other (a pipe, `;`) the outcome may be another command's than the test run's."""
        parts = _chain(command)
        if parts is None:
            self.at = None
            return
        tested: list[Tree] = []
        for words in parts:
            if words[0] == "cd":
                self.at = self._into(words[1] if len(words) > 1 else "")
            elif record.is_test_run(shlex.join(words)):
                tested += filter(None, [self._where(words)])
        # One that failed among several does not say which.
        if ok or sum(words[0] != "cd" for words in parts) == 1:
            for tree in tested:
                _set(self.store, tree, tests=int(ok))

    def _into(self, folder: str) -> str | None:
        """The repository a `cd` leads to; None: out of them, or not known."""
        for tree in self.trees:
            if folder == str(tree.path) or folder.startswith(f"{tree.path}/"):
                return tree.name
        first, *rest = folder.removeprefix("./").split("/")
        if first == ".." and rest and self.at:  # from one to another beside it
            first = rest[0]
        elif self.at and first not in ("..", "", "~", "-"):
            return self.at  # a folder of the one it is in
        found = self._named(first)
        return found.name if found else None

    def _where(self, words: list[str]) -> Tree | None:
        """The repository a test command runs in: the one an option or a path names, else the
        one the shell is in, else the only one the agent edited last."""
        named = {
            tree.name
            for tree in self.trees
            for before, word in zip(["", *words], words, strict=False)
            if (before in FOLDER_OPTIONS and word.rstrip("/") == tree.name)
            or word.removeprefix("./").startswith(f"{tree.name}/")
        }
        if len(named) > 1:
            return None
        if named or self.at:
            return self._named(named.pop() if named else self.at or "")
        own = [tree.name for tree in self._now() if tree.edited_by == self.agent_id]
        return self._named(own[0]) if len(own) == 1 else None

    def _now(self) -> list[Tree]:
        """The repositories as recorded now, by any agent."""
        with self.store.connection() as conn:
            rows = conn.execute(f"{_SELECT} WHERE r.agent_id = ?", (self.trees[0].agent_id,))
            return [_tree(row) for row in rows]

    def end(self) -> None:
        measure(self.store, self.trees)


# The options that name the directory a tool runs in: `make -C`, `pnpm --dir`, `npm --prefix`.
FOLDER_OPTIONS = ("-C", "--dir", "--prefix", "--directory", "--cwd")


def _chain(command: str) -> list[list[str]] | None:
    """The commands of a line that joins them by `&&` alone; None for any other line."""
    try:
        lexer = shlex.shlex(command.strip(), posix=True, punctuation_chars=True)
        lexer.whitespace_split = True
        words = list(lexer)
    except ValueError:  # a quote left open
        return None
    parts: list[list[str]] = [[]]
    for word in words:
        if word == "&&":
            parts.append([])
        elif word and set(word) <= set("();<>|&"):
            return None
        else:
            parts[-1].append(word)
    return parts if "\n" not in command.strip() and all(parts) else None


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


SAY_WHICH = (
    "In your plan, or in your first message to the user when you write no plan, say which of these"
    " repositories the task touches and, for each of the others, why it does not."
)


def brief(trees: list[Tree], folder: str, lead: bool = False) -> str:
    """What an agent of the workspace is told about where it works; a `lead` also says which
    repositories its task is about."""
    branch = trees[0].branch
    text = (
        f"Your working directory has the shape of `{folder}`, a folder that holds several Git"
        f" repositories. Each is a worktree here, on the branch `{branch}`: {described(trees)}."
        f" Change files only here, never in `{folder}` itself. Change whichever repositories the"
        " task needs, and leave the others alone. Whoever commits does so in each repository"
        " changed (`git -C <repository> commit`); a pull request is one per repository, and only"
        " for those changed. Never switch branches, and do not run `git init`. The other files"
        f" here are a copy {config.PROJECT_NAME} keeps: they have no Git, and the user applies"
        " your changes to them."
    )
    return f"{text} {SAY_WHICH}" if lead else text
