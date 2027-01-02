"""The env files a new worktree gets (ADR 0044). Git ignores them, so a checkout has none. Per
repository (table `env_files`), and for one chat (`chat_env_files`), it is a choice: the owner's own
are copied (MINE), or the worktree's start from another file, such as `.env.example` (OWN), or the
chat's lead picks one of these (LEAD). core/env_files.py decides which; this module finds the files
and writes the copies.

The values are secrets. They go from one file to another and nowhere else: the tables hold paths,
and what was placed is noted as digests in the worktree's own git directory (Mark), which goes with
it. Nothing here puts a value in an error."""

from __future__ import annotations

import contextlib
import fcntl
import hashlib
import json
import os
import re
import stat
from collections.abc import Iterable, Iterator
from dataclasses import asdict, dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any

from . import chat_ports, copies, git, repo_trees, run_commands
from .errors import OrchestratorError
from .models import Project
from .redact import REDACTED
from .store import Store, now

MINE, OWN, LEAD = "mine", "own", "lead"
CHOICES = (MINE, OWN, LEAD)
BY_LEAD, BY_OWNER = "lead", "owner"

INCLUDE = ".worktreeinclude"  # the files a new worktree needs, in the words of a .gitignore
SIZE_LIMIT = 1024 * 1024  # bytes of one file
MOST = 50  # files of a repository
DEPTH = 5  # parts of a path, looked for in a folder without Git
LISTED = 16 * 1024 * 1024  # bytes of git's listing
WHY_LENGTH = 300
NONE_NOW = "you have none there"  # why a file of the owner's was left out
MARK, LOCK = "orch-env.json", "orch-env.lock"  # in the worktree's git directory

# What a file to start from is called, the first that is there first: `.env.example` is for `.env`,
# `.env.local.example` for `.env.local`.
STARTS = copies.STARTS
_START = re.compile(rf"(\.env(?:\.[\w-]+)*?)\.(?:{'|'.join(STARTS)})")


# -- finding them ----------------------------------------------------------------------


def _is_env(path: str) -> bool:
    name = PurePosixPath(path).name
    return (name == ".env" or name.startswith(".env.")) and not _START.fullmatch(name)


def _is_start(path: str) -> bool:
    return _START.fullmatch(PurePosixPath(path).name) is not None


def _walk(folder: Path) -> list[str]:
    """The files of a folder without Git that are called like an env file, but for those of its
    repositories."""
    skipped = {rule.rstrip("/") for rule in copies.EXCLUDED}
    found = []
    for at, folders, files in os.walk(folder):
        here = Path(at).relative_to(folder)
        deep = len(here.parts) + 1 >= DEPTH
        folders[:] = [
            name
            for name in folders
            if not deep and name not in skipped and not Path(at, name, ".git").exists()
        ]
        folders[:] = [name for name in folders if name != ".git"]
        found += [str(here / name) for name in files if name.startswith(".env")]
    return sorted(found)


def _listed(repo: Path) -> tuple[list[str], list[str], list[str]]:
    """Of a repository: the files Git ignores, the directories it ignores (and doesn't enter), and
    the other ones called like an env file."""
    env = git.view_env(repo)
    args = ("status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=all")
    status = git.view(repo, env, *args, "--no-renames", "--ignore-submodules=all", cap=LISTED)
    entries = [entry for entry in status.text.split("\0") if len(entry) > 3]
    ignored = [entry[3:] for entry in entries if entry.startswith("!! ")]
    known = git.view(repo, env, "ls-files", "-c", "-z", cap=LISTED)
    others = [entry[3:] for entry in entries if entry.startswith("?? ")] + known.text.split("\0")
    return (
        [path for path in ignored if not path.endswith("/")],
        [path for path in ignored if path.endswith("/")],
        [path for path in others if PurePosixPath(path).name.startswith(".env")],
    )


def _included(repo: Path, files: list[str], folders: list[str]) -> list[str] | None:
    """Those ignored files that the repository's INCLUDE names; None: it has none."""
    rules = repo / INCLUDE
    if rules.is_symlink() or not rules.is_file():
        return None
    skipped = {rule.rstrip("/") for rule in copies.EXCLUDED}
    inside = [path for path in folders if PurePosixPath(path).name not in skipped]
    places = [*files, *inside][:500]  # git.view takes them as they are, not as patterns
    if not places:
        return []
    args = ("ls-files", "--others", "--ignored", f"--exclude-from={INCLUDE}", "-z", "--")
    found = git.view(repo, git.view_env(repo), *args, *places, cap=LISTED)
    return sorted({path for path in found.text.split("\0") if path})


@dataclass(frozen=True)
class Found:
    """Of a repository as it is now. `files`: the owner's that a worktree lacks; `start`: those of
    them it gets until the owner chose; `starts`: the files that one of its own can start from, the
    likeliest first."""

    files: list[str]
    start: list[str]
    starts: list[str]


def _likely(path: str) -> tuple[int, int, str]:
    at = PurePosixPath(path)
    return len(at.parts), STARTS.index(at.name.rpartition(".")[2]), path


def find(repo: Path, with_git: bool) -> Found:
    """Raises GitError."""
    if with_git:
        ignored, folders, others = _listed(repo)
        included = _included(repo, ignored, folders)
    else:
        ignored, others, included = _walk(repo), [], None
    envs = sorted(path for path in ignored if _is_env(path))
    files = sorted({*envs, *(included or [])})
    start = envs if included is None else included
    starts = sorted(
        {
            path
            for path in [*ignored, *others]
            if _is_start(path) and not (repo / path).is_symlink()
        },
        key=_likely,
    )
    fits = [path for path in files if _readable(repo / path)][:MOST]
    return Found(fits, [path for path in start if path in fits], starts)


def _readable(path: Path) -> bool:
    try:
        info = path.stat()
    except OSError:
        return False
    return stat.S_ISREG(info.st_mode) and info.st_size <= SIZE_LIMIT


def repos(project: Project) -> dict[str, Path]:
    """Where env files are looked for, by name: '' for the project's folder, whether it is a
    repository or not, and each repository in it."""
    return {"": Path(project.path), **{each.name: each for each in repo_trees.sources(project)}}


def with_git(project: Project, repo: str) -> bool:
    return project.git or bool(repo)


# -- their names, and hiding their values ----------------------------------------------

_LINE = re.compile(
    r"""^[ \t]*(?:export[ \t]+)?([A-Za-z_][\w.-]*)[ \t]*=[ \t]*
    (?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\r\n]*))""",
    re.MULTILINE | re.VERBOSE,
)
# A value as short or as common as these says nothing, and would take ordinary words out of a text.
SHORTEST = 6
_COMMON = {"development", "production", "testing", "staging", "localhost", "postgres", "disabled",
           "enabled", "default", "warning", "sqlite3", "127.0.0.1", "0.0.0.0"}  # fmt: skip


def _text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def names(path: Path) -> list[str]:
    """The variables of an env file, in its order, each once."""
    return list(dict.fromkeys(match[1] for match in _LINE.finditer(_text(path))))


def _values(text: str) -> set[str]:
    found = set()
    for match in _LINE.finditer(text):
        value = match[2] or match[3] or re.sub(r"\s+#.*", "", match[4] or "").strip()
        # One over several lines, as a key is, may be printed line by line.
        for part in (value, *re.split(r"\\n|\n", value)):
            if len(part) >= SHORTEST and part.lower() not in _COMMON:
                found.add(part)
    return found


def hide(text: str, files: Iterable[Path]) -> str:
    """`text` without the values that the env files have now."""
    values: set[str] = set()
    for path in files:
        if _is_env(path.name):
            values |= _values(_text(path))
    for value in sorted(values, key=len, reverse=True):
        text = text.replace(value, REDACTED)
    return text


# -- what was chosen -------------------------------------------------------------------


@dataclass(frozen=True)
class Choice:
    """For a repository. `files`: the owner's that are copied, None for those that were found;
    `start`: what its own start from, '' for the likeliest one."""

    mode: str = MINE
    files: list[str] | None = None
    start: str = ""


def chosen(store: Store, project: str) -> dict[str, Choice]:
    """By repository; one without a row has what Choice() says."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT repo, mode, files, start FROM env_files WHERE project = ?", (project,)
        ).fetchall()
    return {
        row["repo"]: Choice(
            row["mode"], None if row["files"] is None else json.loads(row["files"]), row["start"]
        )
        for row in rows
    }


def _inside(path: Any) -> bool:
    """Whether it is a plain path below a repository's top, and not in a git directory."""
    if not isinstance(path, str) or not path or not path.isprintable() or "\\" in path:
        return False
    at = PurePosixPath(path)
    parts = {part.lower() for part in at.parts}
    return not at.is_absolute() and str(at) == path and not parts & {"..", ".", ".git"}


def choose(
    store: Store, project: Project, repo: Any, mode: Any, files: Any = None, start: Any = ""
) -> None:
    """Keep what the repository's new worktrees get. Raises OrchestratorError."""
    there = repos(project)
    if not isinstance(repo, str) or repo not in there:
        raise OrchestratorError(f"{project.name} has no repository {repo}.")
    if mode not in CHOICES:
        raise OrchestratorError(f"'mode' must be one of {', '.join(CHOICES)}")
    if files is not None:
        if not isinstance(files, list) or not all(map(_inside, files)) or len(files) > MOST:
            raise OrchestratorError(f"'files' must be at most {MOST} paths in the repository")
        found = find(there[repo], with_git(project, repo)).files
        # One that was chosen before, and is gone for now, stays chosen.
        before = chosen(store, project.name).get(repo, Choice()).files or []
        if new := [path for path in files if path not in found and path not in before]:
            raise OrchestratorError(f"{new[0]} is no file that Git ignores there.")
        files = sorted(set(files))
    start = start or ""
    if start and not _inside(start):
        raise OrchestratorError("Name a file in the repository to start from.")
    if start and _target(start) == start:
        raise OrchestratorError(f"{start} is your own env file: name another one to start from.")
    if start and not _own(there[repo] / start):
        raise OrchestratorError(f"There is no file {start} to start from.")
    with store.connection() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO env_files (project, repo, mode, files, start, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (project.name, repo, mode, None if files is None else json.dumps(files), start, now()),
        )


@dataclass(frozen=True)
class Pick:
    """What one chat has instead, and who picked it: BY_LEAD, with why, or BY_OWNER."""

    mode: str
    by: str
    why: str


def picks(store: Store, chat_id: str) -> dict[str, Pick]:
    """Of the chat, by repository."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT repo, mode, picked_by, why FROM chat_env_files WHERE chat_id = ?", (chat_id,)
        ).fetchall()
    return {row["repo"]: Pick(row["mode"], row["picked_by"], row["why"]) for row in rows}


def pick(store: Store, chat_id: str, repo: str, picked: Pick) -> None:
    with store.connection() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO chat_env_files (chat_id, repo, mode, picked_by, why, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (chat_id, repo, picked.mode, picked.by, picked.why, now()),
        )


# -- a worktree's files ----------------------------------------------------------------


@dataclass(frozen=True)
class Place:
    """A worktree of the repository `repo`, or a copy of a folder without Git. `source`: the
    owner's folder it came from; `root`: where it is; `folder`: where its mark is, out of the
    agents' files and gone with it; `env`: of git, for its ignore rules."""

    repo: str
    source: Path
    root: Path
    folder: Path
    env: dict[str, str] = field(repr=False)
    with_git: bool = True


@dataclass(frozen=True)
class Placed:
    """A file that was placed. `start`: the one it was made from; `was`: the digest of that one;
    `written`: of what was written, which is another once an agent changed it."""

    start: str
    was: str
    written: str


@dataclass
class Mark:
    """What a worktree has: `mode`, the files by path, those left out with why, and `ports`: the
    chat's own in place of each fixed one that these files had; `port`: what PORT is in the first file that has it."""

    mode: str
    files: dict[str, Placed] = field(default_factory=dict)
    left: dict[str, str] = field(default_factory=dict)
    ports: dict[int, int] = field(default_factory=dict)
    port: int | None = None


def mark_of(place: Place) -> Mark | None:
    """None: no files were placed there yet."""
    try:
        raw = json.loads((place.folder / MARK).read_text(encoding="utf-8"))
        files = {path: Placed(**each) for path, each in raw["files"].items()}
        ports = {int(old): new for old, new in raw["ports"].items()}
        return Mark(raw["mode"], files, raw["left"], ports, raw["port"])
    except OSError, ValueError, KeyError, TypeError, AttributeError:
        return None


@contextlib.contextmanager
def alone(place: Place) -> Iterator[None]:
    """One at a time: agents that share a worktree may start at once, as the owner switches it."""
    with open(place.folder / LOCK, "w") as file:
        fcntl.flock(file, fcntl.LOCK_EX)
        yield


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _read(path: Path) -> bytes | None:
    """The file, through a link of the owner's; None when it can't be had."""
    try:
        return path.read_bytes() if _readable(path) else None
    except OSError:
        return None


def _own(path: Path) -> bytes | None:
    """A file to start from: it may come with the repository, so no link is followed."""
    return None if path.is_symlink() else _read(path)


def _target(start: str) -> str:
    """What a file to start from is for."""
    at = PurePosixPath(start)
    named = _START.fullmatch(at.name)
    return str(at.with_name(named[1] if named else ".env"))


def starts_from(found: Found, choice: Choice) -> str:
    """What the worktree's own files start from; '' for nothing."""
    return choice.start or next(iter(found.starts), "")


def sources(place: Place, mode: str, choice: Choice, found: Found) -> dict[str, tuple[str, Path]]:
    """What the worktree gets: {path: (the path it is made from, where that is)}. The files that
    its own start from are all those of the same name, one per part of the repository."""
    if mode == MINE:
        files = found.start if choice.files is None else choice.files
        return {path: (path, place.source / path) for path in files}
    first = starts_from(found, choice)
    alike = [each for each in found.starts if Path(each).name == Path(first).name]
    wanted: dict[str, tuple[str, Path]] = {}
    for start in dict.fromkeys([*([first] if first else []), *alike]):
        here = place.root / start  # as the chat's branch has it, when Git does
        wanted.setdefault(_target(start), (start, here if _own(here) else place.source / start))
    return wanted


def _way_in(place: Place, path: str) -> str | None:
    """Why the file can't be written there; None: it can. Never through a link, never one that Git
    has or would commit."""
    at = place.root
    for part in PurePosixPath(path).parts[:-1]:
        at = at / part
        if at.is_symlink() or not at.is_dir():
            return "its folder isn't there"
    if not git.ignored(place.root, path, place.env):  # nor is one that Git tracks
        return "Git doesn't ignore it there"
    return None


def _write(path: Path, data: bytes, mode: int) -> None:
    """In place of what is there, and never through it."""
    path.unlink(missing_ok=True)
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    with open(os.open(path, flags, 0o600), "wb") as file:
        file.write(data)
    os.chmod(path, stat.S_IMODE(mode) | 0o600)


def fill(
    place: Place, mode: str, wanted: dict[str, tuple[str, Path]], ports: dict[int, int], anew: bool
) -> Mark:
    """Place the files and note it. A file that is there already stays, unless `anew`: then those
    placed before make way. `ports`: of the chat, for each fixed one. The caller holds `alone`.
    Raises GitError, OSError."""
    before = mark_of(place) or Mark(mode)
    mark = Mark(mode)
    for path, (start, source) in sorted(wanted.items()):
        data = _own(source) if mode == OWN else _read(source)
        if data is None:
            mark.left[path] = f"{start} isn't there" if mode == OWN else NONE_NOW
            continue
        if why := _way_in(place, path):
            mark.left[path] = why
            continue
        target = place.root / path
        if os.path.lexists(target) and not anew:
            mark.left[path] = "there was one already"
            continue
        written = moved(data, ports, mark.ports) if _is_env(path) else data
        if target.is_dir() and not target.is_symlink():
            mark.left[path] = "a folder is in its place"
            continue
        _write(target, written, source.stat().st_mode)
        mark.files[path] = Placed(start, _digest(data), _digest(written))
        if _is_env(path) and mark.port is None:
            mark.port = next(
                (ports.get(port) for name, port in _fixed(data) if name == "PORT"), None
            )
    for path in sorted(before.files.keys() - mark.files.keys()) if anew else ():
        target = place.root / path
        if target.is_dir() and not target.is_symlink():
            continue
        if _way_in(place, path) is None:
            target.unlink(missing_ok=True)
        elif os.path.lexists(target):  # it can't be taken away: what it holds stays known
            mark.files[path] = before.files[path]
            mark.ports = before.ports | mark.ports
            mark.port = mark.port or before.port
    part = place.folder / f"{MARK}.part"
    part.write_text(json.dumps(asdict(mark)), encoding="utf-8")
    os.replace(part, place.folder / MARK)
    return mark


def outdated(place: Place, mark: Mark, files: list[str]) -> list[str]:
    """The files of the owner that changed since they were copied there, and those of `files`, the
    ones a new worktree gets, that came since."""
    if mark.mode != MINE:
        return []
    came = [
        path
        for path in files
        if path not in mark.files and mark.left.get(path, NONE_NOW) == NONE_NOW
    ]
    found = ((path, _read(place.source / each.start), each) for path, each in mark.files.items())
    changed = [path for path, data, each in found if data and _digest(data) != each.was]
    return sorted({*changed, *(path for path in came if _readable(place.source / path))})


def edited(place: Place, mark: Mark) -> list[str]:
    """The files that an agent changed there since."""
    found = ((path, _read(place.root / path), each) for path, each in mark.files.items())
    return sorted(path for path, data, each in found if data and _digest(data) != each.written)


# -- the chat's ports in place of fixed ones -------------------------------------------

# A port the project itself listens on, by its name: the database's stays as it is.
_OURS = {"APP", "WEB", "API", "SERVER", "HTTP", "DEV", "VITE", "NEXT", "UI", "CLIENT", "FRONTEND",
         "BACKEND", "SITE", "ADMIN", "DASHBOARD"}  # fmt: skip
_THEIRS = {"DB", "DATABASE", "POSTGRES", "PG", "MYSQL", "MONGO", "REDIS", "SMTP", "MAIL", "QUEUE"}
_PORT_LINE = re.compile(
    rb"""^([ \t]*(?:export[ \t]+)?([A-Z0-9_]*PORT)[ \t]*=[ \t]*["']?)(\d{4,5})(?=["']?[ \t]*(?:\#.*)?\r?$)""",
    re.MULTILINE | re.VERBOSE,
)
_LOCAL = re.compile(rb"((?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):)(\d{4,5})(?!\d)")


def _is_ours(name: str) -> bool:
    words = set(name.split("_")[:-1])
    return name == "PORT" or (
        name.endswith("_PORT") and bool(words & _OURS) and not words & _THEIRS
    )


def _fixed(data: bytes) -> list[tuple[str, int]]:
    """The variables that fix a port of the project's own."""
    found = ((match[2].decode(), int(match[3])) for match in _PORT_LINE.finditer(data))
    return [(name, port) for name, port in found if _is_ours(name) and port >= 1024]


def own_ports(
    files: Iterable[bytes],
    commands: list[run_commands.Command],
    own: chat_ports.Range | None,
    kept: dict[int, int] | None = None,
) -> dict[int, int]:
    """For each port that the chat's env files, or the project's run commands, fix: one of the
    chat's, in their order, so that every address of it in the files moves along. `kept`: what
    files of the chat have already, which stays so. Those the chat has no port left for stay fixed."""
    if own is None:
        return {}
    ports = {old: new for old, new in (kept or {}).items() if new in own}
    free = [port for port in own.ports() if port not in ports.values()]
    asked = [
        port for data in files for _, port in sorted(_fixed(data), key=lambda e: e[0] != "PORT")
    ]
    asked += [each.port for each in commands if each.port]
    new = [port for port in dict.fromkeys(asked) if port not in ports]
    return ports | dict(zip(new, free, strict=False))


def moved(data: bytes, ports: dict[int, int], used: dict[int, int] | None = None) -> bytes:
    """An env file with the chat's ports in place of the fixed ones; `used` gets those it had."""

    def port(written: bytes) -> bytes:
        old = int(written)
        if old not in ports:
            return written
        if used is not None:
            used[old] = ports[old]
        return str(ports[old]).encode()

    def line(match: re.Match[bytes]) -> bytes:
        return match[1] + (port(match[3]) if _is_ours(match[2].decode()) else match[3])

    # The addresses first: what a line gets may be another one's fixed port.
    data = _LOCAL.sub(lambda match: match[1] + port(match[2]), data)
    return _PORT_LINE.sub(line, data)
