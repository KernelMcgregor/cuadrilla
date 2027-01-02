"""What makes a new worktree ready to run (ADR 0043): a command per repository, such as `uv sync`.
It is found in the repository's lockfiles, and kept once the owner has confirmed or edited it
(table `setup_commands`), on this machine only: a command out of a repository never runs before
that. The table `worktree_setups` has what it came to in each worktree; core/worktree_setup.py
runs it."""

from __future__ import annotations

import hashlib
import json
import shlex
import tomllib
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any

from . import git, repo_trees
from .errors import OrchestratorError
from .models import Project
from .store import Store, now

COMMAND_LENGTH = 1000
DEPTH = 4  # parts of a lockfile's path: how deep a part of the repository is looked for
MOST = 6  # parts of a repository that are set up, of those found
# What is in these belongs to the tests or to someone else.
NOT_OURS = {
    "test", "tests", "__tests__", "testdata", "fixtures", "example", "examples", "template",
    "templates", "vendor", "third_party", "node_modules",
}  # fmt: skip

RUNNING, READY, FAILED, SKIPPED, STOPPED, AGAIN = (
    "running", "ready", "failed", "skipped", "stopped", "again",
)  # fmt: skip


# -- finding it ------------------------------------------------------------------------


def _text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError, UnicodeDecodeError:
        return ""


def _package(folder: Path) -> dict[str, Any]:
    try:
        package = json.loads(_text(folder / "package.json") or "{}")
    except ValueError:
        return {}
    return package if isinstance(package, dict) else {}


def _yarn(folder: Path) -> str:
    """Yarn 2 and later have another name for the same flag."""
    tool, _, version = str(_package(folder).get("packageManager") or "").partition("@")
    later = tool == "yarn" and version and not version.startswith(("0.", "1."))
    later = later or (folder / ".yarnrc.yml").is_file()
    return "yarn install --immutable" if later else "yarn install --frozen-lockfile"


def _always(command: str) -> Callable[[Path], str]:
    return lambda folder: command


# What installs from each lockfile; the first of a kind in a directory wins.
LOCKFILES: tuple[tuple[str, str, Callable[[Path], str]], ...] = (
    ("pnpm-lock.yaml", "node", _always("pnpm install --frozen-lockfile")),
    ("yarn.lock", "node", _yarn),
    ("bun.lock", "node", _always("bun install --frozen-lockfile")),
    ("bun.lockb", "node", _always("bun install --frozen-lockfile")),
    ("package-lock.json", "node", _always("npm ci")),
    ("npm-shrinkwrap.json", "node", _always("npm ci")),
    ("uv.lock", "python", _always("uv sync")),
    ("poetry.lock", "python", _always("poetry install")),
    ("Pipfile.lock", "python", _always("pipenv sync --dev")),
    ("Gemfile.lock", "ruby", _always("bundle install")),
    ("composer.lock", "php", _always("composer install")),
    ("go.sum", "go", _always("go mod download")),
    ("Cargo.lock", "rust", _always("cargo fetch --locked")),
    ("mix.lock", "elixir", _always("mix deps.get")),
)
LOCKFILE_NAMES = {name for name, _, _ in LOCKFILES}


def _unlocked(folder: Path, files: set[str], kinds: set[str]) -> list[tuple[str, str]]:
    """For a repository without a lockfile of the kind: (file, command)."""
    found = []
    if "node" not in kinds and "package.json" in files:
        package = _package(folder)
        if package.get("dependencies") or package.get("devDependencies"):
            named = str(package.get("packageManager") or "").partition("@")[0]
            tool = named if named in ("pnpm", "yarn", "bun") else "npm"
            found.append(("package.json", f"{tool} install"))
    if "python" not in kinds:
        try:
            tools = tomllib.loads(_text(folder / "pyproject.toml")).get("tool", {})
        except tomllib.TOMLDecodeError:
            tools = {}
        if "pyproject.toml" in files and isinstance(tools, dict) and "uv" in tools:
            found.append(("pyproject.toml", "uv sync"))
        elif "requirements.txt" in files and git.ignored(folder, ".venv", git.own_env()):
            install = ".venv/bin/python -m pip install -r requirements.txt"
            found.append(("requirements.txt", f"python3 -m venv .venv && {install}"))
    return found


def detect(repo: Path) -> tuple[str, list[str]]:
    """The command that sets up a worktree of the repository, as its tracked files are now, and
    the files that say so; ('', []) when nothing does. Parts of the repository that have a
    lockfile of their own are set up too, each in its directory."""
    try:
        tracked = git.git(repo, "ls-files", "-z", timeout=git.CHECK_TIMEOUT).split("\0")
    except git.GitError, OSError:
        return "", []
    parts: dict[PurePosixPath, set[str]] = {PurePosixPath(): set()}
    for name in tracked:
        path = PurePosixPath(name)
        if path.parent == PurePosixPath():
            parts[path.parent].add(path.name)
        elif (
            path.name in LOCKFILE_NAMES
            and len(path.parts) <= DEPTH
            and not NOT_OURS & set(path.parts[:-1])
        ):
            parts.setdefault(path.parent, set()).add(path.name)
    lines: list[str] = []
    files: list[str] = []
    for part in sorted(parts, key=lambda each: (len(each.parts), each))[:MOST]:
        folder, kinds = repo / part, set()
        steps: list[tuple[str, str]] = []
        for name, kind, command in LOCKFILES:
            if name in parts[part] and kind not in kinds:
                kinds.add(kind)
                steps.append((name, command(folder)))
        if not part.parts:
            steps += _unlocked(folder, parts[part], kinds)
        if not steps:
            continue
        line = " && ".join(command for _, command in steps)
        lines.append(f"(cd {shlex.quote(str(part))} && {line})" if part.parts else line)
        files += [str(part / name) for name, _ in steps]
    return " && ".join(lines), files


def repos(project: Project) -> dict[str, Path]:
    """The repositories whose worktrees are set up, by name: '' for a project that is one, those
    in its folder for one that holds several, none for a folder without Git."""
    if project.git:
        return {"": Path(project.path)}
    return {path.name: path for path in repo_trees.sources(project)}


# -- what the owner confirmed ----------------------------------------------------------


def confirmed(store: Store, project: str) -> dict[str, str]:
    """The confirmed command of each repository that has one; '' for none to run."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT repo, command FROM setup_commands WHERE project = ?", (project,)
        ).fetchall()
    return {row["repo"]: row["command"] for row in rows}


def confirm(store: Store, project: Project, repo: Any, command: Any) -> None:
    """Keep `command` as what sets up the repository's worktrees ('': nothing does); None: forget
    it, so that it is found again and doesn't run. Raises OrchestratorError."""
    if not isinstance(repo, str) or repo not in repos(project):
        raise OrchestratorError(f"{project.name} has no repository {repo}.")
    if command is None:
        with store.connection() as conn:
            conn.execute(
                "DELETE FROM setup_commands WHERE project = ? AND repo = ?", (project.name, repo)
            )
        return
    if not isinstance(command, str):
        raise OrchestratorError("'command' must be a text")
    command = command.strip()
    if command and not command.isprintable():
        raise OrchestratorError("The setup command must be on one line.")
    if len(command) > COMMAND_LENGTH:
        raise OrchestratorError(f"The setup command has {COMMAND_LENGTH} characters at most.")
    with store.connection() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO setup_commands (project, repo, command, updated_at)"
            " VALUES (?, ?, ?, ?)",
            (project.name, repo, command, now()),
        )


def brief(store: Store, project: Project) -> str:
    """What the project's agents are told of it; '' while nothing is confirmed."""
    there = repos(project)
    listed = ", ".join(
        f"`{command}`" + (f" in `{repo}`" if repo else "")
        for repo, command in confirmed(store, project.name).items()
        if command and repo in there
    )
    if not listed:
        return ""
    return (
        f"Worktrees are set up before an agent changes files in them, with {listed}, and again when a"
        " committed lockfile changes. Install nothing yourself, unless your task changes the"
        " dependencies, or the setup failed or was skipped."
    )


# -- what it came to in each worktree --------------------------------------------------


@dataclass(frozen=True)
class Setup:
    """The last setup of the worktree that the agent `agent_id` owns in `repo`. `run_id`: the turn
    it ran before; `key`: what it was for (`key_of`); `seconds`: how long it took, None while it
    runs; `why`: how it failed; `tail`: the last lines of its output, all of which is in `log`."""

    agent_id: str
    chat_id: str
    repo: str
    run_id: int
    key: str
    command: str
    state: str
    started_at: str
    seconds: float | None
    why: str | None
    tail: str
    log: str


_COLUMNS = (
    "agent_id, chat_id, repo, run_id, key, command, state, started_at, seconds, why, tail, log"
)


def key_of(tree: Path, command: str) -> str:
    """What a setup of the worktree is for: the command, and the lockfiles as they are committed
    there. Another one after a merge or a rebase brought in a changed lockfile; the edits an agent
    hasn't committed don't count, since it installs what it adds. Raises GitError."""
    listed = git.git(tree, "ls-tree", "-r", "-z", "HEAD", timeout=git.CHECK_TIMEOUT)
    locks = [
        entry
        for entry in listed.split("\0")
        if entry.partition("\t")[2].rpartition("/")[2] in LOCKFILE_NAMES
    ]
    return hashlib.sha256("\0".join([command, *locks]).encode()).hexdigest()


def of_tree(store: Store, agent_id: str, repo: str) -> Setup | None:
    with store.connection() as conn:
        row = conn.execute(
            f"SELECT {_COLUMNS} FROM worktree_setups WHERE agent_id = ? AND repo = ?",
            (agent_id, repo),
        ).fetchone()
    return Setup(*row) if row else None


def of_chat(store: Store, chat_id: str) -> list[Setup]:
    """The setups of the chat's worktrees, by repository, then in the order they ran."""
    with store.connection() as conn:
        rows = conn.execute(
            f"SELECT {_COLUMNS} FROM worktree_setups WHERE chat_id = ?"
            " ORDER BY repo, run_id, agent_id",
            (chat_id,),
        ).fetchall()
    return [Setup(*row) for row in rows]


def failed(store: Store) -> list[Setup]:
    """Every setup that failed, and that the owner hasn't answered."""
    with store.connection() as conn:
        rows = conn.execute(
            f"SELECT {_COLUMNS} FROM worktree_setups WHERE state = ?", (FAILED,)
        ).fetchall()
    return [Setup(*row) for row in rows]


def skipped(store: Store, chat_id: str, repo: str, key: str) -> bool:
    """Whether the owner skipped this very setup in another worktree of the chat."""
    with store.connection() as conn:
        found = conn.execute(
            "SELECT 1 FROM worktree_setups WHERE chat_id = ? AND repo = ? AND key = ?"
            " AND state = ? LIMIT 1",
            (chat_id, repo, key, SKIPPED),
        ).fetchone()
    return found is not None


def put(store: Store, setup: Setup) -> None:
    """Record it, in place of the worktree's last one."""
    with store.connection() as conn:
        conn.execute(
            f"INSERT OR REPLACE INTO worktree_setups ({_COLUMNS})"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                setup.agent_id, setup.chat_id, setup.repo, setup.run_id, setup.key,
                setup.command, setup.state, setup.started_at, setup.seconds, setup.why,
                setup.tail, setup.log,
            ),
        )  # fmt: skip


def move(store: Store, setup: Setup, state: str) -> bool:
    """Give the setup another state, unless it has changed meanwhile (False)."""
    with store.connection() as conn:
        done = conn.execute(
            "UPDATE worktree_setups SET state = ?"
            " WHERE agent_id = ? AND repo = ? AND run_id = ? AND state = ?",
            (state, setup.agent_id, setup.repo, setup.run_id, setup.state),
        )
    return done.rowcount == 1


def forget(store: Store, agent_id: str, repo: str) -> None:
    """The worktree has no setup any more: the owner chose that nothing sets it up."""
    with store.connection() as conn:
        conn.execute(
            "DELETE FROM worktree_setups WHERE agent_id = ? AND repo = ?", (agent_id, repo)
        )
