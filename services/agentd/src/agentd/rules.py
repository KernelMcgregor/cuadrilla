"""The rules of a workflow, which cuadrilla checks itself and never takes on an agent's word
(docs/workflows.md#rules, ADR 0016). A condition is a rule or a step's result: core/steps.py
judges the results, and the rules are checked here. Those that run commands (`checks_pass`,
`command`) run in a process of their own (core/step_check.py); those on the diff
(`max_changed_lines`, `allowed_paths`, `no_new_dependencies`) wherever they are asked.

The diff is the chat's worktree as it is, committed or not, untracked files included, against
the commit it shares with the base branch. A path is from the repository's top: `*` matches
within a folder, `**` across folders, and a pattern that ends in `/` matches what is below it.

The project's settings (`checks` among them) are read from `.agents/config.yaml` as committed on
the repository's default branch, never from the chat's worktree, so an agent cannot drop a check
by editing the file (`settings`).

A rule that cannot be checked has failed: RuleError says why.
"""

from __future__ import annotations

import glob
import os
import re
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from . import copies, dependencies, git, workflows

CHECKS, COMMAND = "checks_pass", "command"
LINES, PATHS, DEPENDENCIES = "max_changed_lines", "allowed_paths", "no_new_dependencies"
RUN = (CHECKS, COMMAND)  # the rules that run commands
DIFF = (LINES, PATHS, DEPENDENCIES)  # the rules on the diff
CONFIG = ".agents/config.yaml"
FILE_CAP = 8 * 1024 * 1024  # bytes of one file read for its lines or its dependencies
SHOWN = 5  # paths or names a failure lists


class RuleError(ValueError):
    """A rule that cannot be checked; the message says why."""


def kind(condition: Any) -> str | None:
    """The rule the condition is (CHECKS, COMMAND or one of DIFF); None: a step's result."""
    if isinstance(condition, str):
        return condition
    if isinstance(condition, dict) and "step" not in condition:
        return next(iter(condition))
    return None


def all_of(conditions: Any) -> list[Any]:
    """One condition, or a list of them, as a list."""
    return conditions if isinstance(conditions, list) else [conditions]


# -- the project's settings -------------------------------------------------------------------


def settings(project_path: str, with_git: bool = True) -> tuple[workflows.RepoSettings, str]:
    """The project's settings and where they were read: its `.agents/config.yaml` as committed on
    the repository's default branch (git.default_branch); in a folder without Git, the folder's
    file. Raises RuleError."""
    if not with_git:
        try:
            return workflows.repo_settings(project_path), str(Path(project_path) / CONFIG)
        except workflows.WorkflowError as exc:
            raise RuleError(str(exc)) from None
    where = CONFIG
    try:
        env = git.view_env(project_path)
        branch = git.default_branch(project_path, env)
        where = f"{branch}:{CONFIG}"
        commit = git.resolve_commit(project_path, branch, env)
        if commit is None:
            raise RuleError(f"the default branch `{branch}` has no commit")
        text, cut = git.file_at(project_path, commit, CONFIG, env, FILE_CAP)
    except (git.GitError, OSError) as exc:
        raise RuleError(f"the project's settings cannot be read: {exc}") from None
    if cut:
        raise RuleError(f"{where} is too long to read")
    if text is None:
        return workflows.RepoSettings(), where
    try:
        return workflows.parse_repo_settings(text.decode("utf-8", "replace"), where), where
    except workflows.WorkflowError as exc:
        raise RuleError(str(exc)) from None


def checks(project_path: str, with_git: bool = True) -> list[str]:
    """The commands `checks_pass` runs. Raises RuleError, also when the project has none."""
    found, where = settings(project_path, with_git)
    if not found.checks:
        raise RuleError(f"the project names no checks (`checks` in {where})")
    return found.checks


# -- the diff ---------------------------------------------------------------------------------


@dataclass(frozen=True)
class File:
    """A file that differs from the base: its lines added and removed (0 for a binary file),
    and whether it is gone."""

    path: str
    added: int
    removed: int
    deleted: bool = False


@dataclass
class Diff:
    """The worktree's changes against `base`, the commit it shares with the base branch."""

    worktree: str
    branch: str
    base: str
    env: dict[str, str]
    files: list[File] = field(default_factory=list)

    def before(self, path: str) -> str | None:
        """The file as the base has it; None: it has none. Raises RuleError."""
        try:
            data, cut = git.file_at(self.worktree, self.base, path, self.env, FILE_CAP)
        except git.GitError as exc:
            raise RuleError(f"`{path}` cannot be read at the base: {exc}") from None
        if cut:
            raise RuleError(f"`{path}` is too long to read")
        return None if data is None else data.decode("utf-8", "replace")

    def after(self, path: str) -> str | None:
        """The file in the worktree; None: it is gone. Raises RuleError."""
        data = _read(Path(self.worktree) / path)
        return None if data is None else data.decode("utf-8", "replace")


@dataclass
class Joined:
    """The changes of a workspace of several repositories (repo_trees.py) as one Diff: each file
    under its repository's directory, and those of the folder's other files (the part "")."""

    parts: dict[str, Diff]

    @property
    def files(self) -> list[File]:
        return [
            replace(file, path=f"{name}/{file.path}" if name else file.path)
            for name, part in self.parts.items()
            for file in part.files
        ]

    @property
    def branch(self) -> str:
        return ", ".join(f"{name}: {part.branch}" for name, part in self.parts.items() if name)

    def _part(self, path: str) -> tuple[Diff, str]:
        name, _, inner = path.partition("/")
        found = self.parts.get(name) if inner else None
        return (found, inner) if found else (self.parts[""], path)

    def before(self, path: str) -> str | None:
        part, inner = self._part(path)
        return part.before(inner)

    def after(self, path: str) -> str | None:
        part, inner = self._part(path)
        return part.after(inner)


def diff_copy(copy: copies.Copy, folder: str) -> Diff:
    """What the copy of a folder's files changed since it was made. Raises RuleError."""
    try:
        copies.refresh(copy)
        base = copies.base(copy)
        changes, cut = git.diff_stat(copy.root, base, copy.env)
    except (copies.CopyError, git.GitError, OSError) as exc:
        raise RuleError(f"the changes cannot be read: {exc}") from None
    if cut:
        raise RuleError("the changes are too many to read")
    files = [File(c.path, c.added or 0, c.removed or 0, c.status == "D") for c in changes]
    return Diff(str(copy.root), folder, base, copy.env, files)


def diff(worktree: str, branch: str, at: str | None = None) -> Diff:
    """The worktree's changes against the base branch `branch`, or against `at`, the commit
    the base is at now when the repository's branch lags behind it. Raises RuleError."""
    try:
        env = git.view_env(worktree)
        tip = git.resolve_commit(worktree, at or branch, env)
        if tip is None:
            raise RuleError(f"the base branch `{branch}` is not in the repository")
        base = git.merge_base(worktree, tip, env)
        if base is None:
            raise RuleError(f"the worktree shares no commit with `{branch}`")
        changes, cut = git.diff_stat(worktree, base, env)
        untracked, more = git.listed_files(worktree, env, untracked=True)
    except (git.GitError, OSError) as exc:
        raise RuleError(f"the changes cannot be read: {exc}") from None
    if cut or more:
        raise RuleError("the changes are too many to read")
    found = Diff(worktree, branch, base, env)
    for change in changes:
        found.files.append(
            File(change.path, change.added or 0, change.removed or 0, change.status == "D")
        )
    for path in untracked:
        found.files.append(File(path, _lines(Path(worktree) / path), 0))
    return found


def _lines(path: Path) -> int:
    """The lines of an untracked file, as git would count them added: 0 for a binary file, 1
    for a link. Raises RuleError."""
    try:
        if path.is_symlink():
            return 1
        lines, last = 0, b"\n"
        with open(path, "rb") as file:
            while chunk := file.read(1 << 16):
                if b"\0" in chunk:
                    return 0
                lines += chunk.count(b"\n")
                last = chunk[-1:]
        return lines + (last != b"\n")
    except FileNotFoundError:
        return 0  # gone since it was listed
    except OSError as exc:
        raise RuleError(f"`{path.name}` cannot be read ({exc.strerror})") from None


def _read(path: Path) -> bytes | None:
    """A worktree file's bytes (a link's: its target's name); None: there is none. Raises
    RuleError."""
    try:
        if path.is_symlink():
            return os.readlink(path).encode()
        if not path.is_file():
            return None
        if path.stat().st_size > FILE_CAP:
            raise RuleError(f"`{path.name}` is too long to read")
        return path.read_bytes()
    except OSError as exc:
        raise RuleError(f"`{path.name}` cannot be read ({exc.strerror})") from None


def failure(condition: Any, found: Diff | Joined) -> str | None:
    """Why the diff rule does not hold, in words; None: it holds. Raises RuleError."""
    rule = kind(condition)
    if rule == LINES:
        limit = condition[LINES]
        lines = sum(each.added + each.removed for each in found.files)
        if lines > limit:
            return f"{lines} lines changed against `{found.branch}`, more than {limit}"
        return None
    if rule == PATHS:
        patterns = condition[PATHS]
        allowed = [_pattern(each) for each in patterns]
        outside = [
            each.path for each in found.files if not any(p.match(each.path) for p in allowed)
        ]
        if outside:
            return f"{_listed(outside)} outside the allowed paths ({', '.join(patterns)})"
        return None
    if rule == DEPENDENCIES:
        return _new_dependencies(found)
    raise RuleError(f"`{rule}` is no rule on the diff")


def _pattern(pattern: str) -> re.Pattern[str]:
    if pattern.endswith("/"):
        pattern += "**"
    return re.compile(glob.translate(pattern, recursive=True, include_hidden=True, seps="/"))


def _new_dependencies(found: Diff | Joined) -> str | None:
    added: list[str] = []
    for each in found.files:
        if not dependencies.known(each.path):
            continue
        try:
            before = found.before(each.path)
            after = None if each.deleted else found.after(each.path)
            new = dependencies.names(each.path, after or "") - dependencies.names(
                each.path, before or ""
            )
        except dependencies.DependencyError as exc:
            raise RuleError(str(exc)) from None
        added += [f"`{name}` in `{each.path}`" for name in sorted(new)]
    if added:
        return f"new dependencies: {_listed(added, quoted=True)}"
    return None


def _listed(items: list[str], quoted: bool = False) -> str:
    shown = items if quoted else [f"`{each}`" for each in items]
    text = ", ".join(shown[:SHOWN])
    if items[SHOWN:]:
        text += f" and {len(items) - SHOWN} more"
    return text if quoted else f"{text} {'is' if len(items) == 1 else 'are'}"
