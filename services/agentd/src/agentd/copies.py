"""Copies of folders without Git (spec item 17, ADR 0015): what a chat works on there, in place
of a worktree, and the snapshots its changes are read from, undone and applied to the folder with.

The snapshots of a copy are commits of a private Git repository in cuadrilla's home, outside the
copy: its agents see no repository, and nothing is written to the folder before `apply`. Files
are kept there byte for byte (no line ending is converted and no filter runs, whatever a
`.gitattributes` in the folder says). Two references: BASE, what the changes are counted from,
a commit without a parent (the folder as it was copied, with what was applied since), and TAKEN,
the latest snapshot, with the earlier ones behind it.

Left out of the copy and of its snapshots: what the folder's `.gitignore` files ignore, EXCLUDED
(a `.gitignore` can bring those back), files over FILE_LIMIT and, of a folder over TOTAL_LIMIT,
its largest ones, `.git` directories, links that lead out of the folder, and what cannot be read. The copy knows what was left out.
Env files (SECRETS) too: a chat gets those as it does in a worktree (env_files.py), so they are in no
snapshot, and an apply never changes the folder's.

The repositories one level down in the folder are no part of the copy either: where they would be,
a chat has worktrees of them (repo_trees.py). REPOS_FILE names them.
"""

from __future__ import annotations

import contextlib
import ctypes
import fcntl
import hashlib
import json
import os
import re
import shutil
import stat
import sys
import tempfile
import time
import uuid
from collections.abc import Callable, Collection, Iterable, Iterator
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from . import config, git

FILE_LIMIT = 100 * 1024 * 1024  # bytes of one file
TOTAL_LIMIT = 2 * 1024 * 1024 * 1024  # bytes of a copy
FILES_LIMIT = 100_000  # files of a copy
REPOS_FILE = "repos.json"  # in the store; a copy from before there were such worktrees has none
LEFT_OUT_SHOWN = 200  # of what a copy left out, kept by name
SNAPSHOTS_SHOWN = 200
BASE, TAKEN, START = "refs/copy/base", "refs/copy/taken", "refs/copy/start"
AUTHOR = {"NAME": config.PROJECT_NAME, "EMAIL": "snapshots@localhost"}

# The agents' own working files, never the folder's.
WORKING = ("/.agents/identity/", "/.agents/notes/", "/.agents/tasks/")
EXCLUDED = (
    "node_modules/",
    ".venv/",
    "venv/",
    "__pycache__/",
    ".ipynb_checkpoints/",
    ".mypy_cache/",
    ".pytest_cache/",
    ".ruff_cache/",
    ".tox/",
    ".DS_Store",
)
# What a file is called that an env file starts from (env_files.py): it holds no secrets, and is an
# ordinary file. The likeliest first.
STARTS = ("worktree", "example", "sample", "template", "dist")
SECRETS = (".env", ".env.*", *(f"!.env{more}.{name}" for name in STARTS for more in ("", ".*")))
# Why something is left out. A link out of the folder: writing through it would change what is
# there, at once and without a snapshot.
IGNORED, LARGE, HISTORY, UNREADABLE, LINK = "ignored", "large", "git", "unreadable", "link"


class CopyError(RuntimeError):
    """What went wrong with a copy, for the owner."""


class Conflict(CopyError):
    """Files of the folder changed since they were copied; `paths` names them."""

    def __init__(self, paths: list[str]) -> None:
        self.paths = paths
        super().__init__(", ".join(paths))


@dataclass(frozen=True)
class LeftOut:
    path: str
    reason: str
    size: int | None = None


@dataclass(frozen=True)
class Copy:
    """The copy at `root`, with its snapshots in `store`."""

    root: Path
    store: Path

    @property
    def env(self) -> dict[str, str]:
        return git.private_env(self.store / "repo.git", self.root)

    @property
    def made(self) -> bool:
        return self.root.is_dir() and (self.store / "copy.json").is_file()

    @property
    def repos(self) -> frozenset[str] | None:
        """The directories at its top that are worktrees, no part of the copy; None: a copy from
        before there were any, which holds the repositories' files."""
        try:
            return frozenset(json.loads((self.store / REPOS_FILE).read_text(encoding="utf-8")))
        except FileNotFoundError:
            return None
        except (OSError, ValueError) as exc:
            raise CopyError(f"what the copy {self.root} holds cannot be read: {exc}") from None


@dataclass(frozen=True)
class Snapshot:
    """`agent`, `run`: whose turn it was taken in; None: the owner did something."""

    id: str
    at: str
    label: str
    agent: str | None
    run: int | None
    files: list[str]  # that differ from the snapshot before it


@dataclass
class _Tree:
    """What `_walk` found: files and links to keep, and every directory it entered."""

    files: list[str] = field(default_factory=list)
    folders: list[str] = field(default_factory=list)
    left_out: list[LeftOut] = field(default_factory=list)


def of(project: str, owner_id: str, cwd: str | Path) -> Copy:
    """The copy of the agent `owner_id`, whether it is made yet or not."""
    return Copy(Path(cwd), config.snapshots_dir(project) / owner_id)


@contextlib.contextmanager
def _locked(copy: Copy) -> Iterator[None]:
    """One at a time: a chat's agents share its copy, each in a process of its own."""
    if not copy.made:
        raise CopyError("the copy of the folder is not made yet: it is as the chat starts")
    with open(copy.store / "lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


locked = _locked


def leave_out(copy: Copy, name: str) -> None:
    """Have the directory `name` at the copy's top be no part of it: a worktree goes there."""
    _write_repos(copy, {*(copy.repos or ()), name})


def _write_repos(copy: Copy, names: Iterable[str]) -> None:
    part = copy.store / f".{REPOS_FILE}.part"
    part.write_text(json.dumps(sorted(names)), encoding="utf-8")
    os.replace(part, copy.store / REPOS_FILE)


def _lines(paths: Iterable[str]) -> bytes:
    return b"".join(os.fsencode(path) + b"\0" for path in paths)


def _names(output: bytes) -> list[str]:
    return [os.fsdecode(name) for name in output.split(b"\0") if name]


# -- what belongs to a copy ------------------------------------------------------------------


def _ignored(root: Path, env: dict[str, str], paths: Iterable[str]) -> set[str]:
    """Those of `paths` that the rules of the repository of `env` ignore, tracked or not (git is
    slow to leave the tracked ones out: it looks through all of them for each path)."""
    data = _lines(f"./{path}" for path in paths)
    if not data:
        return set()
    found = _names(git.feed(root, env, "check-ignore", "--no-index", "-z", "--stdin", data=data))
    return {name.removeprefix("./") for name in found}


def _walk(
    root: Path, env: dict[str, str], limited: bool = True, without: Collection[str] = ()
) -> _Tree:
    """The files below `root`, one level at a time, so that nothing ignored is entered. `env`:
    of a repository whose work tree is `root` (its ignore rules hold). `limited`: more than
    FILES_LIMIT files raise CopyError. `without`: names at its top that are not looked at."""
    tree = _Tree()
    sizes: dict[str, int] = {}
    home = os.path.realpath(config.home())
    holds_home = Path(home).is_relative_to(os.path.realpath(root))
    level = [""]
    while level:
        found: dict[str, os.DirEntry[str]] = {}
        for folder in level:
            try:
                with os.scandir(root / folder) as entries:
                    for entry in entries:
                        path = f"{folder}/{entry.name}" if folder else entry.name
                        if path in without:
                            continue
                        if entry.name.lower() == ".git":
                            tree.left_out.append(LeftOut(path, HISTORY))
                        else:
                            found[path] = entry
            except OSError:
                if not folder:
                    raise
                tree.left_out.append(LeftOut(folder, UNREADABLE))
                continue
            if folder:
                tree.folders.append(folder)
        ignored = _ignored(root, env, found)
        level = []
        for path, entry in found.items():
            if path in ignored:
                if not path.startswith(".agents/"):  # cuadrilla's own files, not the folder's
                    tree.left_out.append(LeftOut(path, IGNORED))
            elif entry.is_dir(follow_symlinks=False):
                if not holds_home or os.path.realpath(entry.path) != home:
                    level.append(path)
            elif entry.is_symlink():
                sizes[path] = 0
            elif entry.is_file(follow_symlinks=False):
                try:
                    size = entry.stat(follow_symlinks=False).st_size
                except OSError:  # gone meanwhile
                    continue
                if not os.access(entry.path, os.R_OK):
                    tree.left_out.append(LeftOut(path, UNREADABLE))
                elif size > FILE_LIMIT:
                    tree.left_out.append(LeftOut(path, LARGE, size))
                else:
                    sizes[path] = size
        if limited and len(sizes) > FILES_LIMIT:
            raise CopyError(
                f"the folder has more than {FILES_LIMIT:,} files: name what agents do not need"
                " in a .gitignore file in it, or open a smaller folder"
            )
    total = sum(sizes.values())
    for path in sorted(sizes, key=lambda each: sizes[each], reverse=True):
        if total <= TOTAL_LIMIT:
            break
        total -= sizes[path]
        tree.left_out.append(LeftOut(path, LARGE, sizes.pop(path)))
    tree.files = sorted(sizes)
    tree.left_out.sort(key=lambda each: each.path)
    return tree


def _clone(source: str, target: str) -> None:
    """Copy one file or link with its metadata, sharing its blocks where the disk can."""
    if sys.platform == "darwin":
        clonefile = getattr(ctypes.CDLL(None, use_errno=True), "clonefile", None)
        no_follow = 1
        if clonefile and not clonefile(os.fsencode(source), os.fsencode(target), no_follow):
            return
    Path(source).copy(target, follow_symlinks=False, preserve_metadata=True)


def make(copy: Copy, source: Path, repos: Collection[str] | None = ()) -> dict[str, Any]:
    """Copy the folder `source`, but for the repositories `repos` at its top, and take the first
    snapshot. The copy appears complete or not at all. `repos` None: a copy of one from before
    repositories were left out, and like it. Returns `about`."""
    if not source.is_dir():
        raise CopyError(f"{source} is no longer there")
    shutil.rmtree(copy.store, ignore_errors=True)  # of a copy that is gone
    copy.store.mkdir(parents=True, mode=0o700)
    partial = Copy(copy.root.parent / f".{copy.root.name}.partial", copy.store)
    shutil.rmtree(partial.root, ignore_errors=True)
    try:
        partial.root.mkdir(parents=True, mode=0o700)
        _new_repository(partial)
        if repos is not None:
            _write_repos(copy, repos)
        tree = _walk(source, git.private_env(copy.store / "repo.git", source), without=repos or ())
        links = {path for path in tree.files if _leads_out(source, path)}
        tree.files = [path for path in tree.files if path not in links]
        tree.left_out += [LeftOut(path, LINK) for path in sorted(links)]
        # The chat gets those (env_files.py), so its agents aren't told to read the folder's.
        tree.left_out = [
            each
            for each in tree.left_out
            if each.reason != IGNORED
            or not Path(each.path).name.startswith(".env")
            or each.path.endswith(tuple(f".{name}" for name in STARTS))
        ]
        for folder in tree.folders:
            (partial.root / folder).mkdir()
        for path in tree.files:
            with contextlib.suppress(FileNotFoundError):  # gone meanwhile
                _clone(str(source / path), str(partial.root / path))
        for folder in reversed(["", *tree.folders]):  # last: a folder may be read-only
            with contextlib.suppress(FileNotFoundError):
                shutil.copystat(source / folder, partial.root / folder)
                mode = stat.S_IMODE(os.stat(partial.root / folder).st_mode)
                os.chmod(partial.root / folder, mode | 0o700)
        _sync(partial)
        first = _commit(partial, _write_tree(partial), {"label": "The folder as it was copied"})
        for ref in (BASE, TAKEN):
            git.feed(partial.root, partial.env, "update-ref", ref, first)
        about = {
            "folder": str(source),
            "made_at": datetime.now(UTC).isoformat(timespec="seconds"),
            "left_out": [asdict(each) for each in tree.left_out[:LEFT_OUT_SHOWN]],
            "left_out_total": len(tree.left_out),
        }
        (copy.store / "copy.json").write_text(json.dumps(about), encoding="utf-8")
        os.rename(partial.root, copy.root)
    except (OSError, shutil.Error, git.GitError) as exc:
        raise CopyError(f"the folder {source} could not be copied: {exc}") from exc
    finally:
        shutil.rmtree(partial.root, ignore_errors=True)
    return about


def _leads_out(root: Path, path: str) -> bool:
    """Whether `path` is a link that would not stay inside a copy of `root`."""
    if not (root / path).is_symlink():
        return False
    target = os.path.realpath(root / path)
    return os.path.isabs(os.readlink(root / path)) or not Path(target).is_relative_to(
        os.path.realpath(root)
    )


def _new_repository(copy: Copy) -> None:
    repo = copy.store / "repo.git"
    env = git.own_env()
    options = ("--quiet", "--bare", "--template=", "--object-format=sha1")
    git.feed(copy.store, env, "init", *options, str(repo))
    for key, value in (
        ("core.bare", "false"),
        ("core.compression", "1"),
        ("gc.auto", "0"),
    ):
        git.feed(copy.store, env, "config", "--file", str(repo / "config"), key, value)
    (repo / "info").mkdir(exist_ok=True)
    # The last word on every file, before any .gitattributes of the folder.
    attributes = "* -text -filter -ident -working-tree-encoding\n"
    (repo / "info" / "attributes").write_text(attributes, encoding="utf-8")
    write_excludes(repo, SECRETS)


def write_excludes(repo: Path, more: Iterable[str] = ()) -> None:
    """Add WORKING, EXCLUDED and `more` to the repository's own ignore rules, the weakest."""
    (repo / "info").mkdir(exist_ok=True)
    with open(repo / "info" / "exclude", "a", encoding="utf-8") as rules:
        rules.writelines(f"{rule}\n" for rule in (*WORKING, *EXCLUDED, *more))


def about(copy: Copy) -> dict[str, Any] | None:
    """{folder, made_at, left_out: [{path, reason, size}], left_out_total}; None: not made yet."""
    try:
        return json.loads((copy.store / "copy.json").read_text(encoding="utf-8"))
    except OSError, ValueError:
        return None


def described(about: dict[str, Any], shown: int = 5) -> str:
    """What the copy left out, in words; "" for nothing."""
    words = {
        IGNORED: "ignored",
        HISTORY: "a Git repository's history",
        UNREADABLE: "not readable",
        LINK: "a link that leads out of the folder",
    }
    parts = []
    for each in about["left_out"][:shown]:
        why = words.get(each["reason"]) or f"{each['size'] / 1024 / 1024:,.0f} MB, too large"
        parts.append(f"`{each['path']}` ({why})")
    more = about["left_out_total"] - len(parts)
    return ", ".join(parts) + (f" and {more} more" if parts and more > 0 else "")


def remove(copy: Copy) -> None:
    """Delete the copy and its snapshots. Raises OSError. The copy is moved away first, so one
    that cannot be deleted whole is gone all the same, and not half there."""
    gone = copy.root.parent / f".{copy.root.name}.gone"
    if copy.root.exists():
        if gone.exists():
            shutil.rmtree(gone)
        os.rename(copy.root, gone)
    for folder in (copy.store, gone):
        if folder.exists():
            shutil.rmtree(folder)


def forget(copy: Copy) -> None:
    """Delete the snapshots and keep the copy, now a worktree. Raises OSError."""
    if copy.store.exists():
        shutil.rmtree(copy.store)


# -- snapshots -------------------------------------------------------------------------------


def _plain_parents(root: Path, path: str, known: dict[str, bool]) -> bool:
    """Whether every directory above `path` is one, and no link."""
    folder = os.path.dirname(path)
    if not folder:
        return True
    if folder not in known:
        try:
            is_folder = stat.S_ISDIR(os.lstat(root / folder).st_mode)
        except OSError:
            is_folder = False
        known[folder] = is_folder and _plain_parents(root, folder, known)
    return known[folder]


def _sync(copy: Copy) -> list[str]:
    """Bring the private index up to date with the copy; the caller has the lock. Returns the
    files too large to be kept, or past FILES_LIMIT: they are in no snapshot, or as they were
    when they last fit."""
    repos = copy.repos or frozenset()
    tree = _walk(copy.root, copy.env, limited=False, without=repos)
    large = [each.path for each in tree.left_out if each.reason == LARGE]
    present, gone, known = set(tree.files), [], {}
    folded = {path.casefold(): path for path in tree.files}
    kept_before = _names(git.feed(copy.root, copy.env, "ls-files", "-z", "-c"))
    if len(present) > FILES_LIMIT:  # what was there first stays
        added = sorted(present - set(kept_before))
        past = added[max(0, FILES_LIMIT - len(present) + len(added)) :]
        present -= set(past)
        large += past
    for path in kept_before:
        if path in present or path.split("/")[0] in repos:  # a worktree now: as it was last kept
            continue
        twin = folded.get(path.casefold())  # renamed in case only: the disk still finds it
        if twin and _same_file(copy.root / path, copy.root / twin):
            gone.append(path)
            continue
        try:  # ignored since it was first kept, unreadable now, or grown past the limit
            info = os.lstat(copy.root / path)
            there = stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode)
        except OSError:
            there = False
        if not there or not _plain_parents(copy.root, path, known):
            gone.append(path)
        elif path not in large and os.access(copy.root / path, os.R_OK, follow_symlinks=False):
            present.add(path)
    update = ("update-index", "-z")
    if gone:
        git.feed(copy.root, copy.env, *update, "--force-remove", "--stdin", data=_lines(gone))
    kept = ("--add", "--remove", "--replace", "--stdin")
    git.feed(copy.root, copy.env, *update, *kept, data=_lines(sorted(present)))
    return large


def _write_tree(copy: Copy, env: dict[str, str] | None = None) -> str:
    return git.feed(copy.root, env or copy.env, "write-tree").decode().strip()


def _commit(copy: Copy, tree: str, about: dict[str, Any], parent: str | None = None) -> str:
    who = {f"GIT_{role}_{key}": AUTHOR[key] for role in ("AUTHOR", "COMMITTER") for key in AUTHOR}
    args = ("commit-tree", tree, *(("-p", parent) if parent else ()))
    message = json.dumps(about).encode()
    return git.feed(copy.root, copy.env | who, *args, data=message).decode().strip()


def _resolve(copy: Copy, name: str) -> str:
    args = ("rev-parse", "--verify", "--quiet", "--end-of-options", name)
    return git.feed(copy.root, copy.env, *args).decode().strip()


def base(copy: Copy) -> str:
    """The commit the changes are counted from."""
    return _resolve(copy, f"{BASE}^{{commit}}")


def _take(copy: Copy, label: str, agent: str | None = None, run: int | None = None) -> str:
    """The snapshot of the copy as it is, a new one when it changed; the caller has the lock."""
    _sync(copy)
    last, tree = _resolve(copy, f"{TAKEN}^{{commit}}"), _write_tree(copy)
    if tree == _resolve(copy, f"{TAKEN}^{{tree}}"):
        return last
    taken = _commit(copy, tree, {"label": label, "agent": agent, "run": run}, last)
    git.feed(copy.root, copy.env, "update-ref", TAKEN, taken)
    return taken


def take(copy: Copy, label: str, agent: str | None = None, run: int | None = None) -> str:
    """The id of the snapshot of the copy as it is now."""
    with _locked(copy):
        return _take(copy, label, agent, run)


def refresh(copy: Copy) -> None:
    """Have git know every file of the copy, so that a diff in `Copy.env` shows them all."""
    with _locked(copy):
        _sync(copy)


def ever_changed(copy: Copy) -> bool:
    """Whether a turn ever left the copy other than it was made, read from its files alone, for
    what is asked too often to run git."""
    refs = [copy.store / "repo.git" / name for name in (BASE, TAKEN)]
    try:
        base, taken = (ref.read_text(encoding="ascii") for ref in refs)
    except OSError, ValueError:
        return False  # not made yet
    return base != taken


def fingerprint(copy: Copy) -> str:
    """What the copy holds now, as one id: the same for the same files."""
    with _locked(copy):
        _sync(copy)
        return _write_tree(copy)


def snapshots(copy: Copy, limit: int = SNAPSHOTS_SHOWN) -> list[Snapshot]:
    """The latest snapshots, the newest first; the first one ever taken is the folder's copy."""
    if not copy.made:
        return []
    log = ("log", "-z", f"--max-count={limit}", "--format=%x01%H%x02%P%x02%ct%x02%B%x03")
    output = git.feed(copy.root, copy.env, *log, "--name-only", "--no-renames", TAKEN)
    found = []
    # A file's name may hold any byte but NUL: an entry begins where a commit's id follows.
    for entry in re.split(rb"\x01(?=[0-9a-f]{40}\x02)", output)[1:]:
        head, _, names = entry.partition(b"\x03")
        commit, parent, at, message = head.split(b"\x02", 3)
        given = json.loads(message)
        when = datetime.fromtimestamp(int(at), UTC).isoformat(timespec="seconds")
        files = _names(names.lstrip(b"\0\n")) if parent else []
        found.append(
            Snapshot(
                commit.decode(), when, given["label"], given.get("agent"), given.get("run"), files
            )
        )
    return found


def snapshot(copy: Copy, name: str) -> str:
    """The id of the snapshot that `name` is the full id of. Raises CopyError."""
    if git.is_commit(name):
        with contextlib.suppress(git.GitError):
            git.feed(copy.root, copy.env, "merge-base", "--is-ancestor", name, TAKEN)
            return name
    raise CopyError(f"there is no snapshot {name!r}")


@dataclass(frozen=True)
class _Change:
    """A file that differs between two trees: its mode and content's id in each; None: absent."""

    path: str
    old: tuple[str, str] | None
    new: tuple[str, str] | None


def _changes(copy: Copy, since: str) -> list[_Change]:
    """The files that differ between the commit `since` and the index."""
    args = ("diff-index", "--cached", "--raw", "-z", "--no-renames", "--full-index", since, "--")
    fields = git.feed(copy.root, copy.env, *args).split(b"\0")
    found = []
    for info, name in zip(fields[::2], fields[1::2], strict=False):
        old_mode, new_mode, old, new, _ = info.decode().lstrip(":").split(" ")
        absent = "000000"
        found.append(
            _Change(
                os.fsdecode(name),
                None if old_mode == absent else (old_mode, old),
                None if new_mode == absent else (new_mode, new),
            )
        )
    return found


def summary(copy: Copy, limit: int | None = None) -> str:
    """The files the copy changed, as `git status --short` lists them, at most `limit` lines."""
    if not copy.made:
        return "workspace not created yet"
    with _locked(copy):
        _sync(copy)
        found = _changes(copy, base(copy))
    lines = [f" {'M' if c.old and c.new else 'A' if c.new else 'D'} {c.path}" for c in found]
    shown = lines[:limit] if limit else lines
    more = [f"(+{len(lines) - len(shown)} more)"] if len(lines) > len(shown) else []
    return "\n".join(["changed in the copy:", *shown, *more]) if lines else "no changes"


def changed(copy: Copy) -> int:
    """How many files of the copy differ from its base: 0, nothing would be lost with it."""
    return len(changed_files(copy))


def changed_files(copy: Copy) -> list[str]:
    """The files of the copy that differ from its base, sorted."""
    if not copy.root.exists():
        return []
    if not copy.made:  # e.g. a home brought back without its snapshots/
        raise CopyError(f"the snapshots of {copy.root} are missing")
    with _locked(copy):
        return sorted({*_sync(copy), *(change.path for change in _changes(copy, base(copy)))})


def _unlink(root: Path, path: str) -> None:
    """Delete the file and the directories above it that it leaves empty."""
    with contextlib.suppress(FileNotFoundError):
        os.unlink(root / path)
    folder = os.path.dirname(path)
    while folder:
        try:
            os.rmdir(root / folder)
        except OSError:  # it holds something else
            break
        folder = os.path.dirname(folder)


@contextlib.contextmanager
def _scratch_index(copy: Copy) -> Iterator[dict[str, str]]:
    """The environment of git calls on an empty index that is thrown away after."""
    with tempfile.TemporaryDirectory(prefix="index-", dir=copy.store) as folder:
        yield copy.env | {"GIT_INDEX_FILE": str(Path(folder) / "index")}


def _entry(path: str, content: tuple[str, str] | None) -> bytes:
    """A line of `update-index --index-info`: the file's mode and content, or its removal."""
    mode, content_id = content or ("0", "0" * 40)
    return f"{mode} {content_id}\t".encode() + os.fsencode(path) + b"\0"


def undo(copy: Copy, path: str, to: str | None = None) -> dict[str, Any]:
    """Put one file back as it was in the base, or in the snapshot `to`. The state before is
    kept as a snapshot, so this can be undone too. {path, snapshot: the one before}."""
    with _locked(copy):
        goal = snapshot(copy, to) if to else base(copy)
        before = _take(copy, f"Before undoing {path}")
        change = next((each for each in _changes(copy, goal) if each.path == path), None)
        if change is None:
            raise CopyError(f"{path} has no changes to undo")
        if change.old is None:
            _unlink(copy.root, path)
        else:
            with _scratch_index(copy) as env:
                info = ("update-index", "--add", "-z", "--index-info")
                git.feed(copy.root, env, *info, data=_entry(path, change.old))
                args = ("checkout-index", "--force", "-z", "--stdin")
                git.feed(copy.root, env, *args, data=_lines([path]))
        _take(copy, f"Undid the changes to {path}")
    return {"path": path, "snapshot": before}


# -- applying to the folder ------------------------------------------------------------------


# The files an apply wrote, each with its mode and content's id; None: it deleted the file.
type Written = dict[str, tuple[str, str] | None]


def held(path: Path) -> tuple[str, str] | None:
    """What the folder's file holds, as a tree says it (mode, content id); None: nothing there.
    A directory: ("040000", "")."""
    try:
        info = os.lstat(path)
    except FileNotFoundError, NotADirectoryError:
        return None
    if stat.S_ISDIR(info.st_mode):
        return "040000", ""
    if stat.S_ISLNK(info.st_mode):
        content = os.fsencode(os.readlink(path))
        return "120000", hashlib.sha1(b"blob %d\0" % len(content) + content).hexdigest()
    if not stat.S_ISREG(info.st_mode):
        return "special", ""
    with open(path, "rb") as file:
        size = os.fstat(file.fileno()).st_size
        digest = hashlib.sha1(b"blob %d\0" % size)
        while chunk := file.read(1024 * 1024):
            digest.update(chunk)
    return ("100755" if info.st_mode & 0o100 else "100644"), digest.hexdigest()


def _in_the_way(folder: Path, change: _Change, deleted: set[str]) -> str | None:
    """What stands where the change would be written and is not itself deleted by the chat: a
    file or a link in place of a directory above it, or a directory in its place."""
    parts = change.path.split("/")
    for depth in range(1, len(parts)):
        above = "/".join(parts[:depth])
        there = held(folder / above)
        if there is None or above in deleted:
            break
        if there[0] != "040000":
            return above
    if change.new and (held(folder / change.path) or ("",))[0] in ("040000", "special"):
        inside = [
            os.path.relpath(os.path.join(at, name), folder)
            for at, _, names in os.walk(folder / change.path)
            for name in names
        ]
        if not inside or not set(inside) <= deleted:
            return change.path
    return None


def apply(
    copy: Copy,
    folder: Path,
    paths: Collection[str] | None = None,
    overwrite: bool = False,
    on_written: Callable[[Written], None] | None = None,
) -> dict[str, Any]:
    """Write to the folder what the copy changed (only `paths`, when given), and count the
    changes from there on. A file that changed in the folder since it was copied raises
    Conflict, with nothing written, unless `overwrite`. {applied: the paths, too_large: those
    left out as too large to be kept}. `on_written` gets what was written, before anything else
    can change it, also when writing stopped halfway; not a file the folder held already."""
    if not folder.is_dir():
        raise CopyError(f"{folder} is no longer there")
    with _locked(copy):
        _take(copy, "Before applying to the folder")
        large = _sync(copy)
        since = base(copy)
        changes = _changes(copy, since)
        if paths is not None:
            if unknown := sorted(set(paths) - {change.path for change in changes}):
                raise CopyError(f"no changes to apply in {', '.join(unknown)}")
            changes = [change for change in changes if change.path in paths]
        changes = [change for change in changes if change.path not in large]
        deleted = {change.path for change in changes if change.new is None}
        folded = {path.casefold(): path for path in deleted}
        conflicts, writes, removals = [], [], []
        for change in changes:
            if way := _in_the_way(folder, change, deleted):
                raise CopyError(
                    f"{way} in the folder is in the way of {change.path}: move it first"
                )
            there = held(folder / change.path)
            twin = folded.get(change.path.casefold()) if change.new else None
            if there and (
                there[0] == "040000"  # emptied by the removals
                or (twin and _same_file(folder / twin, folder / change.path))  # Readme, README
            ):
                there = None
            if there == change.new:
                continue
            if there != change.old:
                conflicts.append(change.path)
            (writes if change.new else removals).append(change)
        if conflicts and not overwrite:
            raise Conflict(sorted(conflicts))
        pending = {change.path for change in (*removals, *writes)}
        done = [change for change in changes if change.path not in pending]
        try:
            for change in removals:
                _unlink(folder, change.path)
                done.append(change)
            for change in _written(copy, folder, writes):
                done.append(change)
        except OSError as exc:
            raise CopyError(
                f"applying stopped after {len(done)} of {len(changes)} files: {exc}."
                " Applying again goes on with the rest"
            ) from exc
        finally:
            _advance(copy, since, done)
            written = {change.path: change.new for change in done if change.path in pending}
            if written and on_written:
                on_written(written)
    return {"applied": sorted(change.path for change in done), "too_large": large}


def _same_file(one: Path, other: Path) -> bool:
    try:
        return os.path.samestat(os.lstat(one), os.lstat(other))
    except OSError:
        return False


def _written(copy: Copy, folder: Path, writes: list[_Change]) -> Iterator[_Change]:
    """Write each file as the index has it, whole or not at all, never through a link."""
    with tempfile.TemporaryDirectory(prefix="apply-", dir=copy.store) as staged:
        args = ("checkout-index", "-z", "--stdin", f"--prefix={staged}/")
        git.feed(copy.root, copy.env, *args, data=_lines(change.path for change in writes))
        for change in writes:
            assert change.new
            target = folder / change.path
            target.parent.mkdir(parents=True, exist_ok=True)
            mode = _mode(copy.root / change.path, target, change.new[0] == "100755")
            part = target.with_name(f".{config.SLUG}-{uuid.uuid4().hex}.part")
            try:
                shutil.copyfile(Path(staged) / change.path, part, follow_symlinks=False)
                if mode is not None and not part.is_symlink():
                    os.chmod(part, mode)
                os.replace(part, target)
            finally:
                part.unlink(missing_ok=True)
            yield change


def _mode(source: Path, target: Path, executable: bool) -> int | None:
    """The permissions the written file gets: those of the one it replaces, else the copy's,
    executable as the change says."""
    for path in (target, source):
        with contextlib.suppress(OSError):
            info = os.lstat(path)
            if stat.S_ISREG(info.st_mode):
                mode = stat.S_IMODE(info.st_mode)
                return mode | (mode & 0o444) >> 2 if executable else mode & ~0o111
    return None


def _advance(copy: Copy, since: str, done: list[_Change]) -> None:
    """Have the base hold what was applied: those files have no changes any more."""
    if not done:
        return
    with _scratch_index(copy) as env:
        git.feed(copy.root, env, "read-tree", since)
        ordered = sorted(done, key=lambda change: change.new is not None)  # removals first
        data = b"".join(_entry(change.path, change.new) for change in ordered)
        info = ("update-index", "--add", "--replace", "-z", "--index-info")
        git.feed(copy.root, env, *info, data=data)
        tree = _write_tree(copy, env)
    label = {"label": "The folder after changes were applied"}
    git.feed(copy.root, copy.env, "update-ref", BASE, _commit(copy, tree, label))


# -- joining a copy of the copy --------------------------------------------------------------


def join(copy: Copy, other: Copy, name: str) -> list[str]:
    """Bring into the copy what `other`, a copy of it or of the folder, changed since it was
    made: a three-way merge from what `other` was made of, written to the copy between two
    snapshots. Its changes are then counted from there, so joining it again changes nothing.
    [] once joined; else the files both changed in ways that do not join, written with both
    sides marked, as `git merge` leaves them. `name`: whose work it is, for the snapshots."""
    with _locked(copy), _locked(other):
        theirs = _take(other, "Before it was joined")
        ours = _take(copy, f"Before joining {name}")
        quiet = ("--quiet", "--no-tags", "--no-write-fetch-head")
        start, taken = "refs/copy/joined/base", "refs/copy/joined/taken"
        refs = (f"+{BASE}:{start}", f"+{TAKEN}:{taken}")
        git.feed(copy.root, copy.env, "fetch", *quiet, str(other.store / "repo.git"), *refs)
        args = ("merge-tree", "--write-tree", "-z", "--name-only", "--no-messages")
        found = git.feed(copy.root, copy.env, *args, f"--merge-base={start}", ours, taken)
        tree, *conflicts = _names(found)
        if tree != _resolve(copy, f"{ours}^{{tree}}"):
            git.feed(copy.root, copy.env, "read-tree", "-m", "-u", ours, tree)
            _take(copy, f"Joined {name}")
        made = _commit(other, _resolve(other, f"{theirs}^{{tree}}"), {"label": "Joined"})
        git.feed(other.root, other.env, "update-ref", BASE, made)
    return sorted(set(conflicts))


# -- Initialize Git --------------------------------------------------------------------------


def initialize(folder: Path, owned: dict[str, Copy]) -> tuple[str, list[LeftOut]]:
    """Make the folder a Git repository and each made copy of `owned` (by the branch it gets)
    a worktree of it, where it is and as it is. The history: the folder as each chat found it,
    in that order, then as it is now, so that a chat's branch starts where its copy did and
    merging it is a three-way merge. SECRETS are never committed. Returns the branch checked
    out and what was left out of the commit. On a failure all is as it was before."""
    if (folder / ".git").exists():
        raise CopyError(f"{folder} has a .git already")
    copies = {branch: copy for branch, copy in owned.items() if copy.made}
    for copy in copies.values():
        if os.path.lexists(copy.root / ".git"):
            raise CopyError(f"an agent made a Git repository of its own in {copy.root}: remove it")
    outside = git.own_env()
    try:
        for who in ("GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"):
            git.feed(folder, outside, "-c", "user.useConfigOnly=true", "var", who)
    except git.GitError as exc:
        raise CopyError(f"Git needs your name and email for a commit first ({exc})") from exc
    linked: list[Copy] = []
    try:
        git.feed(folder, outside, "init", "--quiet", "--object-format=sha1")
        repo = folder / ".git"
        write_excludes(repo, SECRETS)
        env = git.private_env(repo, folder)
        tree = _walk(folder, env)
        if nested := [
            each.path for each in tree.left_out if each.path != ".git" and each.reason == HISTORY
        ]:
            named = ", ".join(os.path.dirname(path) for path in nested[:5])
            raise CopyError(
                f"the folder holds Git repositories ({named}): open one of them instead"
            )
        starts, last = _history(folder, env, copies)
        add = ("update-index", "--add", "-z", "--stdin")
        git.feed(folder, env, *add, data=_lines(tree.files))
        now = git.feed(folder, env, "write-tree").decode().strip()
        if (
            last is None
            or git.feed(folder, env, "rev-parse", f"{last}^{{tree}}").decode().strip() != now
        ):
            message = b"Initial commit" if last is None else b"The folder as Git was initialized"
            parent = ("-p", last) if last else ()
            last = git.feed(folder, env, "commit-tree", now, *parent, data=message).decode().strip()
        git.feed(folder, env, "update-ref", "HEAD", last)
        for branch, copy in copies.items():
            linked.append(copy)
            _link(folder, outside, copy, branch, starts[branch])
        checked_out = git.current_branch(folder)
    except BaseException as exc:
        for copy in linked:
            (copy.root / ".git").unlink(missing_ok=True)
            shutil.rmtree(_staging(copy), ignore_errors=True)
        shutil.rmtree(folder / ".git", ignore_errors=True)  # made above
        if isinstance(exc, (git.GitError, OSError)):
            raise CopyError(f"Git could not be initialized: {exc}") from exc
        raise
    left = [each for each in tree.left_out if each.reason != HISTORY]
    return checked_out, left


def revert(folder: Path, copies: Iterable[Copy]) -> None:
    """Take `initialize` back, just after it."""
    for copy in copies:
        (copy.root / ".git").unlink(missing_ok=True)
    shutil.rmtree(folder / ".git", ignore_errors=True)


def _history(
    folder: Path, env: dict[str, str], copies: dict[str, Copy]
) -> tuple[dict[str, str], str | None]:
    """A commit in the folder's new repository of each copy's base, the oldest first, each on
    the one before: {branch: commit}, and the last one."""
    bases = []
    for branch, copy in copies.items():
        with _locked(copy):
            _take(copy, "Before Git was initialized")
            at = int(git.feed(copy.root, copy.env, "show", "-s", "--format=%ct", BASE))
            bases.append((at, branch, copy))
    starts: dict[str, str] = {}
    last = last_tree = None
    for at, branch, copy in sorted(bases, key=lambda each: each[:2]):
        with _scratch_index(copy) as scratch:  # without what the repository ignores
            git.feed(copy.root, scratch, "read-tree", BASE)
            kept = git.feed(copy.root, scratch, "ls-files", "-z", "-c")
            ignored = _ignored(folder, env, _names(kept))
            drop = ("update-index", "--force-remove", "-z", "--stdin")
            git.feed(copy.root, scratch, *drop, data=_lines(ignored))
            tree = _write_tree(copy, scratch)
        if tree != last_tree:
            git.feed(
                copy.root, copy.env, "update-ref", START, _commit(copy, tree, {"label": "start"})
            )
            quiet = ("--quiet", "--no-tags", "--no-write-fetch-head")
            git.feed(folder, env, "fetch", *quiet, str(copy.store / "repo.git"), START)
            dated = env | {"GIT_AUTHOR_DATE": f"@{at} +0000", "GIT_COMMITTER_DATE": f"@{at} +0000"}
            when = datetime.fromtimestamp(at, UTC).strftime("%Y-%m-%d %H:%M UTC")
            message = f"The folder on {when}".encode() if last else b"Initial commit"
            parent = ("-p", last) if last else ()
            last = git.feed(folder, dated, "commit-tree", tree, *parent, data=message)
            last, last_tree = last.decode().strip(), tree
        assert last
        starts[branch] = last
    return starts, last


def _staging(copy: Copy) -> Path:
    return copy.root.parent / f".{copy.root.name}.worktree"


def _link(folder: Path, env: dict[str, str], copy: Copy, branch: str, start: str) -> None:
    """Make the copy, with its files as they are, the worktree of the new `branch`."""
    staging = _staging(copy)
    absolute = ("-c", "worktree.useRelativePaths=false")
    git.git(
        folder, *absolute, "worktree", "add", "--quiet", "--no-checkout", "-b", branch,
        str(staging), start, env=env,
    )  # fmt: skip
    os.rename(staging / ".git", copy.root / ".git")
    staging.rmdir()
    git.git(folder, *absolute, "worktree", "repair", str(copy.root), env=env)
    git.git(copy.root, "reset", "--quiet", env=env)


# -- the snapshots of a turn -----------------------------------------------------------------

TURN_SECONDS = 60.0  # a turn spends on snapshots between its beginning and its end


class Turn:
    """The snapshots of one turn in a copy: as it begins, after each thing that may have changed
    a file (so before the next one does), and as it ends. A failure costs the snapshot, never
    the turn: it is told to `warn`, once. Used as a context manager; without a copy, idle."""

    def __init__(self, copy: Copy | None, agent: str, run: int, warn: Any) -> None:
        self.copy, self.agent, self.run, self.warn = copy, agent, run, warn
        self.seconds = TURN_SECONDS
        self.warned = False
        self.start = self._take("Before a turn")

    def _take(self, label: str) -> str | None:
        if self.copy is None:
            return None
        try:
            return take(self.copy, label, self.agent, self.run)
        except (CopyError, git.GitError, OSError, ValueError) as exc:
            if not self.warned:
                self.warn(f"no snapshot of the copy could be taken: {exc}")
            self.warned = True
            return None

    def changed(self, label: str) -> None:
        if self.seconds > 0:
            began = time.monotonic()
            self._take(label)
            self.seconds -= time.monotonic() - began

    def __enter__(self) -> Turn:
        return self

    def __exit__(self, *exc: object) -> None:
        self._take("After a turn")
