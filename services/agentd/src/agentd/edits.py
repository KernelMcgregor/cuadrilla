"""What a tool call changed in the files it wrote: the lines added and removed, and the diff.

A CLI that reports a file's text before and after, or its diff, is taken at its word. Others name
only the path (Codex, Gemini CLI, Antigravity CLI, Grok Build, Factory Droid, a write in
opencode): the diff is then between the file now and what it held before, which is what the turn's
last edit of it left, else what it held when the turn began (HEAD, or a copy of each file that
differed from it). So a change made in between by something else, a command or a teammate in the
same worktree, shows in the next edit of that file.
"""

from __future__ import annotations

import os
import stat
import time
from collections.abc import Iterable
from dataclasses import replace
from pathlib import Path

from . import copies, git
from .models import FileEdit

FILE_LIMIT = 1024 * 1024  # bytes of a file that is compared
COPIES_LIMIT = 32 * 1024 * 1024  # bytes kept of the files that differ from HEAD as a turn begins
SECONDS = 60.0  # a turn spends on its edits; the later ones have no diff of cuadrilla's own
ADD, UPDATE, DELETE = "add", "update", "delete"


class Unknown(Exception):
    """What a file held cannot be told."""


def count(diff: str) -> tuple[int, int]:
    """The lines a diff (from its first `@@`) adds and removes."""
    lines = diff.split("\n")
    added = sum(line.startswith("+") for line in lines)
    return added, sum(line.startswith("-") for line in lines)


def hunks(patch: str) -> str:
    """A unified diff of one file without its header."""
    if patch.startswith("@@ "):
        return patch
    _, found, rest = patch.partition("\n@@ ")
    return f"@@ {rest}" if found else ""


def read(path: str) -> bytes | None:
    """The file's content; None: no such file."""
    try:
        found = os.stat(path)
        if not stat.S_ISREG(found.st_mode) or found.st_size > FILE_LIMIT:
            raise Unknown(path)
        with open(path, "rb") as file:
            return file.read(FILE_LIMIT)
    except FileNotFoundError, NotADirectoryError:
        return None
    except OSError as exc:
        raise Unknown(path) from exc


class Files:
    """The files of an agent's working directory over one turn. Made before the CLI starts. In
    the copy of a folder without Git (`copy`), what it held is read from the snapshot `taken` as
    the turn began. In such a folder itself, or when git fails, a file's content is known from its
    first edit on. `repos`: the worktrees in the directory (repo_trees.py), each read as one."""

    def __init__(
        self,
        cwd: str | Path,
        copy: copies.Copy | None = None,
        taken: str | None = None,
        repos: Iterable[Path] = (),
    ) -> None:
        self.cwd = os.path.realpath(cwd)
        self.repos = [Files(path) for path in repos if path.is_dir()]
        self.top = self.cwd  # the paths below are relative to it
        self.commit: str | None = None
        self.env: dict[str, str] | None = None  # git's; None: no Git here
        self.held: dict[str, bytes | None] = {}  # what a file held last; None: no such file
        self.unknown: set[str] = set()  # the files whose content was not kept
        self.seconds = SECONDS  # left for the comparing of this turn
        if copy and taken:
            self.commit, self.env = taken, copy.env
            return
        try:
            self._begin()
        except git.GitError, OSError, ValueError:
            self.env = None

    def _begin(self) -> None:
        env = git.view_env(self.cwd)
        self.top = os.path.realpath(git.repo_root(self.cwd))
        self.commit = git.resolve_commit(self.top, "HEAD", env)
        room = COPIES_LIMIT
        for path in git.status_paths(self.top, env):
            if room <= 0:
                self.unknown.add(path)
                continue
            self._note(path)
            room -= len(self.held.get(path) or b"")
        self.env = env

    def _now(self, path: str) -> bytes | None:
        """What the file holds now. Raises Unknown, also for a file outside the directory."""
        if os.path.isabs(path):
            raise Unknown(path)
        full = os.path.join(self.top, path)
        if not Path(os.path.realpath(full)).is_relative_to(self.top):  # through a link
            raise Unknown(path)
        return read(full)

    def _note(self, path: str) -> None:
        self.unknown.discard(path)
        self.held.pop(path, None)
        try:
            self.held[path] = self._now(path)
        except Unknown:
            self.unknown.add(path)

    def _before(self, path: str) -> bytes | None:
        """What the file held before the edit just made. Raises Unknown."""
        if path in self.held:
            return self.held[path]
        if path in self.unknown or os.path.isabs(path) or self.env is None:
            raise Unknown(path)
        try:
            if self.commit:
                found, cut = git.file_at(self.top, self.commit, path, self.env, FILE_LIMIT + 1)
                if cut:
                    raise Unknown(path)
                if found is not None:
                    return found
            if git.ignored(self.top, path, self.env):  # git status said nothing about it
                raise Unknown(path)
        except (git.GitError, OSError) as exc:
            raise Unknown(path) from exc
        return None

    def _from_top(self, path: str) -> str:
        """`path` as the CLI gives it (absolute, or from the working directory) from `top`;
        absolute when it is outside."""
        full = os.path.join(self.cwd, path)
        full = os.path.join(os.path.realpath(os.path.dirname(full)), os.path.basename(full))
        return os.path.relpath(full, self.top) if Path(full).is_relative_to(self.top) else full

    def _shown(self, path: str) -> str:
        """The path (of _from_top) from the working directory; absolute when it is outside."""
        full = os.path.join(self.top, path)
        return os.path.relpath(full, self.cwd) if Path(full).is_relative_to(self.cwd) else full

    def edited(self, edit: FileEdit) -> FileEdit:
        """The edit just made, complete as far as it can be told. Never raises: what is not known
        stays None."""
        change = edit.change if edit.change in (ADD, UPDATE, DELETE) else None
        began = time.monotonic()
        try:
            return self._edited(replace(edit, change=change))
        except Exception:  # a field of a form no CLI had yet: the turn matters more
            return FileEdit(str(edit.path), change or UPDATE)
        finally:
            self.seconds -= time.monotonic() - began

    def _in_repo(self, edit: FileEdit) -> FileEdit | None:
        """`_edited` by the worktree the file is in; None: it is in none."""
        full = os.path.join(self.top, self._from_top(edit.path))
        inner = next((each for each in self.repos if Path(full).is_relative_to(each.top)), None)
        if inner is None:
            return None
        old = edit.old_path and os.path.join(self.top, self._from_top(edit.old_path))
        done = inner.edited(replace(edit, path=full, old_path=old))
        done.path = self._from_top(os.path.join(inner.cwd, done.path))
        if done.old_path:
            done.old_path = self._from_top(os.path.join(inner.cwd, done.old_path))
        return done

    def _edited(self, edit: FileEdit) -> FileEdit:
        if self.repos and (done := self._in_repo(edit)):
            return done
        path = self._from_top(edit.path)
        old_path = self._from_top(edit.old_path) if edit.old_path else None
        done = replace(edit, path=self._shown(path), texts=None)
        done.old_path = self._shown(old_path) if old_path else None
        if done.diff is None and self.seconds > 0:
            try:
                before, after = self._contents(edit, path, old_path)
                self._compare(done, before, after)
            except Unknown, git.GitError:
                pass
        elif done.diff is not None:
            done.diff = hunks(done.diff)
        if done.diff is not None and done.added is None:
            done.added, done.removed = count(done.diff)
        for each in filter(None, (path, old_path)):
            self._note(each)
        done.change = done.change or UPDATE
        return done

    def _contents(
        self, edit: FileEdit, path: str, old_path: str | None
    ) -> tuple[bytes | None, bytes | None]:
        """What the file held before and after the edit. Raises Unknown."""
        if edit.texts is not None:
            before, after = (None if text is None else text.encode() for text in edit.texts)
            return before, after
        after = None if edit.change == DELETE else self._now(path)
        try:
            return self._before(old_path or path), after
        except Unknown:
            if edit.change != ADD:
                raise
            return None, after  # the CLI says that there was none

    @staticmethod
    def _compare(edit: FileEdit, before: bytes | None, after: bytes | None) -> None:
        if before is None and after is not None:
            edit.change = ADD
        elif after is None and before is not None:
            edit.change = DELETE
        elif not edit.change or (before is not None and after is not None):
            edit.change = UPDATE
        before, after = before or b"", after or b""
        if max(len(before), len(after)) > FILE_LIMIT or b"\0" in before + after:
            return
        edit.diff = git.diff_texts(before, after)
