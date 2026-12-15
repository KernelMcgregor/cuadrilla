"""Memory: what agents keep of the owner's preferences and feedback (spec item 6), as files.

Three locations (Scope), each a directory of Markdown that a plain Claude Code session can
read too (docs/adr/0005-memory-format.md):

- user: ~/.agents/memory/ (config.agents_home()), across all repos, never in git;
- project: <repo>/.agents/memory/, committed with the repo;
- private: <repo>/.agents/memory.local/, which holds a `.gitignore` of `*`, so git leaves it out.

Each holds topic files (`typography.md`) of entries and an index, MEMORY.md, with one line per
active entry. The index belongs to this module: every write renders it again from the topic
files, and refuses a write that would take it past INDEX_MAX_LINES or INDEX_MAX_BYTES (the
limits of Claude Code's auto memory). An entry in a topic file:

    ## fonts-are-inter: Fonts are Inter
    - type: preference
    - scope: project
    - source: "all fonts should be like this"
    - origin: owner, task fix-login-3f2a
    - created: 2026-12-14
    - last_validated: 2026-12-14
    - expires: 2027-03-01
    - paths: apps/web/**
    - status: active

    Use Inter for every font.

`expires` (the last day the entry holds) and `paths` (a glob of the files it is about) are
optional; `source` is the exact words it came from, JSON-quoted so they stay on one line;
`status` is `active` or `superseded by <file>#<id>`. Text outside entries (a title, notes
above the first entry) is kept as it is.

`write` updates instead of appending: a body an active entry already holds only refreshes that
entry's `last_validated`, and `replaces` supersedes the entry it names. It checks everything
before it writes anything, and refuses (MemoryRefused) a topic name that is not a plain file
name, a path a symbolic link takes elsewhere, and text that looks like a secret.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import tempfile
from collections.abc import Mapping
from dataclasses import dataclass, replace
from enum import StrEnum
from pathlib import Path

from . import config, memory_guard

INDEX_NAME = "MEMORY.md"
INDEX_MAX_LINES = 200
INDEX_MAX_BYTES = 25 * 1024
TYPES = ("preference", "feedback", "decision", "fact")
ACTIVE, SUPERSEDED = "active", "superseded"
TOPIC = re.compile(r"[a-z0-9][a-z0-9-]{0,63}\Z")
TOPIC_RULE = (
    "lowercase letters, digits and '-', at most 64 characters, starting with a letter or digit"
)
RESERVED_TOPICS = ("memory", "log")  # the index; the daily log directory (build plan, Part 3.3)
ID_MAX = 60
HEADING = re.compile(r"## ([a-z0-9][a-z0-9-]*): (.+)\Z")
FIELD = re.compile(r"- ([a-z_]+): (.*)\Z")
SUPERSEDED_BY = re.compile(r"superseded by (\S+)\Z")

# Text that looks like a credential. Better to refuse an odd preference than keep a key in a
# file that may be committed.
SECRETS = re.compile(
    "|".join(
        (
            r"-----BEGIN [A-Z ]*PRIVATE KEY-----",
            r"\bsk-[A-Za-z0-9_-]{20,}",  # Anthropic (sk-ant-…) and OpenAI keys
            r"\bgh[pousr]_[A-Za-z0-9]{30,}",
            r"\bgithub_pat_[A-Za-z0-9_]{20,}",
            r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b",
            r"\bxox[abprs]-[A-Za-z0-9-]{10,}",
            r"\bAIza[0-9A-Za-z_-]{35}",
            r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}",  # a JWT
            r"(?i:\b(?:password|passwd|secret|api[_-]?key|access[_-]?key|client[_-]?secret"
            r"|auth[_-]?token|token)\b\s*[:=]\s*[\"']?[^\s\"']{8,})",
        )
    )
)


class MemoryRefused(ValueError):
    """A write that was refused, with the reason; nothing was written."""


class Scope(StrEnum):
    USER = "user"
    PROJECT = "project"
    PRIVATE = "private"


@dataclass(frozen=True)
class Entry:
    id: str
    title: str
    file: str  # the topic file, relative to the location's root
    scope: Scope
    type: str
    source: str
    origin: str
    created: dt.date
    last_validated: dt.date
    expires: dt.date | None
    paths: str | None
    status: str
    superseded_by: str | None  # "<file>#<id>" of the entry that replaced it
    body: str

    def active_on(self, day: dt.date) -> bool:
        return self.status == ACTIVE and (self.expires is None or day <= self.expires)


@dataclass(frozen=True)
class Candidate:
    """An entry proposed for memory and not written: the lead or the owner decides."""

    title: str
    body: str
    type: str
    source: str
    origin: str


def root(scope: Scope, repo: Path | str | None) -> Path:
    if scope is Scope.USER:
        return config.agents_home() / "memory"
    if repo is None:
        raise MemoryRefused(f"{scope} memory needs a repo")
    return Path(repo) / ".agents" / ("memory" if scope is Scope.PROJECT else "memory.local")


def read(scope: Scope, repo: Path | str | None) -> list[Entry]:
    """Every entry of the location, superseded and expired ones included, by file then order."""
    folder = root(scope, repo)
    if not folder.is_dir():
        return []
    entries: list[Entry] = []
    for path in sorted(folder.glob("*.md")):
        if path.name != INDEX_NAME and path.is_file() and not path.is_symlink():
            entries.extend(_parse(path.read_text(), path.name, scope))
    return entries


def active(scope: Scope, repo: Path | str | None, today: dt.date | None = None) -> list[Entry]:
    day = today or dt.date.today()
    return [entry for entry in read(scope, repo) if entry.active_on(day)]


def index_text(scope: Scope, repo: Path | str | None) -> str:
    path = root(scope, repo) / INDEX_NAME
    return path.read_text() if path.is_file() and not path.is_symlink() else ""


def write(
    scope: Scope,
    repo: Path | str | None,
    *,
    topic: str,
    title: str,
    body: str,
    type: str,
    source: str,
    origin: str,
    paths: str | None = None,
    expires: dt.date | None = None,
    replaces: str | None = None,
    today: dt.date | None = None,
) -> Entry:
    """Adds an entry to `topic`.md, or refreshes the active entry that already holds `body`;
    `replaces`: the id of an active entry the new one supersedes. Returns the entry as stored.

    A refresh matches the body in any topic of the location and changes only `last_validated`:
    the new call's topic, title, type, source, `paths` and `expires` are not taken. To change
    those, write the entry under a new body with `replaces`."""
    day = today or dt.date.today()
    if not TOPIC.match(topic) or topic in RESERVED_TOPICS:
        raise MemoryRefused(
            f"topic {topic!r}: use {TOPIC_RULE}, not {' or '.join(RESERVED_TOPICS)}"
        )
    if type not in TYPES:
        raise MemoryRefused(f"type {type!r}: use one of {', '.join(TYPES)}")
    title, body = title.strip(), body.strip()
    one_line = {"title": title, "origin": origin.strip(), "paths": paths or ""}
    for name, value in one_line.items():
        if "\n" in value or "\r" in value:
            raise MemoryRefused(f"{name} must be one line")
    for name, value in {**one_line, "source": source, "body": body}.items():
        if SECRETS.search(value):
            raise MemoryRefused(f"{name} looks like it holds a secret; memory keeps none")
    if not body:
        raise MemoryRefused("body is empty")
    if any(line.startswith("## ") for line in body.splitlines()):
        raise MemoryRefused("body lines may not start with '## ', which starts an entry")
    if not source or not origin.strip():
        raise MemoryRefused("source and origin are required: where the entry came from")
    if expires is not None and expires < day:
        raise MemoryRefused(f"expires {expires} is before today")
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower())[:ID_MAX].strip("-")
    if not slug:
        raise MemoryRefused(f"title {title!r} needs a letter or digit")

    folder = _checked_root(scope, repo)
    entries = read(scope, repo)
    texts = {
        path.name: path.read_text()
        for path in (folder.glob("*.md") if folder.is_dir() else ())
        if path.name != INDEX_NAME and path.is_file() and not path.is_symlink()
    }
    current = {e.id: e for e in entries if e.active_on(day)}
    if replaces is not None and replaces not in current:
        raise MemoryRefused(f"cannot replace {replaces!r}: no active entry has that id")

    same = next((e for e in current.values() if _norm(e.body) == _norm(body)), None)
    if same is not None:
        stored = replace(same, last_validated=day)
        texts[same.file] = _set_field(texts[same.file], same.id, "last_validated", day.isoformat())
    else:
        taken = {e.id for e in entries}
        entry_id, n = slug, 1
        while entry_id in taken:
            n += 1
            entry_id = f"{slug}-{n}"
        stored = Entry(
            entry_id, title, f"{topic}.md", scope, type, source, origin.strip(), day, day,
            expires, paths or None, ACTIVE, None, body,
        )  # fmt: skip
        old = texts.get(stored.file, "").rstrip("\n")
        texts[stored.file] = (old + "\n\n" if old else "") + _render(stored)
    if replaces is not None and replaces != stored.id:
        gone = current[replaces]
        link = f"{stored.file}#{stored.id}"
        texts[gone.file] = _set_field(texts[gone.file], gone.id, "status", f"superseded by {link}")

    after = [e for name in sorted(texts) for e in _parse(texts[name], name, scope)]
    index = "".join(_index_line(e) for e in after if e.active_on(day))
    # Each cap is checked only when the write grows that measure: topic files edited by hand
    # past a cap still take a refresh, which adds nothing to the index.
    before = "".join(_index_line(e) for e in current.values())
    lines, size = index.count("\n"), len(index.encode())
    if lines > INDEX_MAX_LINES and lines > before.count("\n"):
        raise MemoryRefused(
            f"{INDEX_NAME} would pass {INDEX_MAX_LINES} lines: supersede or remove entries"
        )
    if size > INDEX_MAX_BYTES and size > len(before.encode()):
        raise MemoryRefused(f"{INDEX_NAME} would pass 25 KB: supersede or remove entries")

    changed = {name: text for name, text in texts.items() if text != _read_or_none(folder / name)}
    targets = [folder / name for name in changed] + [folder / INDEX_NAME, folder / ".gitignore"]
    for path in targets:
        if path.is_symlink() or path.exists() and not path.is_file():
            raise MemoryRefused(f"{path.name} is not a plain file: it may point outside {folder}")
    folder.mkdir(parents=True, exist_ok=True)
    if scope is Scope.PRIVATE and not (folder / ".gitignore").exists():
        _atomic(folder / ".gitignore", "*\n")
    for name, text in changed.items():
        _atomic(folder / name, text)
    _atomic(folder / INDEX_NAME, index)
    return stored


def claude_code_candidates(
    repo: Path | str, env: Mapping[str, str] | None = None
) -> list[Candidate]:
    """Claude Code's auto memory of `repo` (~/.claude/projects/<key>/memory/) as candidates.
    Types map user > preference, feedback > feedback, project and reference > fact; a file
    with no such type, or that looks like it holds a secret, is left out."""
    environ = os.environ if env is None else env
    try:
        folder = Path(memory_guard.memory_dir({**environ, "CLAUDE_PROJECT_DIR": str(repo)}))
    except ValueError:
        return []
    if not folder.is_dir():
        return []
    kinds = {"user": "preference", "feedback": "feedback", "project": "fact", "reference": "fact"}
    candidates = []
    for path in sorted(folder.glob("*.md")):
        if path.name == INDEX_NAME or not path.is_file() or path.is_symlink():
            continue
        meta, body = _frontmatter(path.read_text())
        kind = kinds.get(meta.get("type", ""))
        name, description = meta.get("name", ""), meta.get("description", "")
        if not (kind and name and body) or SECRETS.search("\n".join((name, description, body))):
            continue
        origin = f"Claude Code auto memory: {path.name}"
        candidates.append(Candidate(name, body, kind, description, origin))
    return candidates


def _checked_root(scope: Scope, repo: Path | str | None) -> Path:
    folder = root(scope, repo)
    if folder.is_symlink() or folder.exists() and not folder.is_dir():
        raise MemoryRefused(f"{folder} is not a plain directory: it may point outside")
    if repo is not None and scope is not Scope.USER:
        base = Path(repo).resolve()
        if not folder.resolve().is_relative_to(base):
            raise MemoryRefused(f"{folder} resolves outside {base}")
    return folder


def _parse(text: str, file: str, scope: Scope) -> list[Entry]:
    entries = []
    lines = text.splitlines()
    starts = [i for i, line in enumerate(lines) if line.startswith("## ")] + [len(lines)]
    for start, end in zip(starts, starts[1:], strict=False):
        heading = HEADING.match(lines[start])
        if not heading:
            continue  # a section of its own, kept as it is
        fields: dict[str, str] = {}
        i = start + 1
        while i < end and (field := FIELD.match(lines[i])):
            fields[field[1]] = field[2]
            i += 1
        try:
            entries.append(_entry(heading[1], heading[2], file, scope, fields, lines[i:end]))
        except KeyError, ValueError:
            continue  # not an entry this module wrote or can read: left alone
    return entries


def _entry(
    entry_id: str, title: str, file: str, scope: Scope, fields: dict[str, str], body: list[str]
) -> Entry:
    status, superseded_by = fields["status"], None
    if moved := SUPERSEDED_BY.match(status):
        status, superseded_by = SUPERSEDED, moved[1]
    elif status != ACTIVE:
        raise ValueError(status)
    try:
        source = json.loads(fields["source"])
    except json.JSONDecodeError:
        source = fields["source"]
    expires = fields.get("expires")
    return Entry(
        entry_id, title, file, scope, fields["type"], str(source), fields["origin"],
        dt.date.fromisoformat(fields["created"]), dt.date.fromisoformat(fields["last_validated"]),
        dt.date.fromisoformat(expires) if expires else None, fields.get("paths") or None,
        status, superseded_by, "\n".join(body).strip(),
    )  # fmt: skip


def _render(entry: Entry) -> str:
    fields = {
        "type": entry.type,
        "scope": entry.scope.value,
        "source": json.dumps(entry.source, ensure_ascii=False),
        "origin": entry.origin,
        "created": entry.created.isoformat(),
        "last_validated": entry.last_validated.isoformat(),
        "expires": entry.expires.isoformat() if entry.expires else None,
        "paths": entry.paths,
        "status": entry.status,
    }
    meta = "".join(f"- {key}: {value}\n" for key, value in fields.items() if value is not None)
    return f"## {entry.id}: {entry.title}\n{meta}\n{entry.body}\n"


def _set_field(text: str, entry_id: str, key: str, value: str) -> str:
    """`text` with the field `key` of the entry `entry_id` set to `value`."""
    lines = text.splitlines(keepends=True)
    start = next(i for i, line in enumerate(lines) if line.startswith(f"## {entry_id}: "))
    i = start + 1
    while i < len(lines) and (field := FIELD.match(lines[i].rstrip("\n"))):
        if field[1] == key:
            lines[i] = f"- {key}: {value}\n"
            return "".join(lines)
        i += 1
    raise ValueError(f"{entry_id} has no {key}")


def _index_line(entry: Entry) -> str:
    summary = entry.body.splitlines()[0].strip()
    title = re.sub(r"([\\\[\]])", r"\\\1", entry.title)  # link text: \, [ and ] escaped
    return f"- [{title}]({entry.file}#{entry.id}) {entry.type}: {summary}\n"


def _frontmatter(text: str) -> tuple[dict[str, str], str]:
    """The top-level `key: value` fields (and `metadata.type` as `type`) and the body."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---" or "---" not in (line.strip() for line in lines[1:]):
        return {}, ""
    end = next(i for i in range(1, len(lines)) if lines[i].strip() == "---")
    meta: dict[str, str] = {}
    for line in lines[1:end]:
        key, _, value = line.strip().partition(":")
        if line.startswith((" ", "\t")):
            if key == "type" and "type" not in meta:
                meta["type"] = value.strip()
        elif value.strip():
            meta[key] = value.strip()
    return meta, "\n".join(lines[end + 1 :]).strip()


def _norm(text: str) -> str:
    return " ".join(text.split()).casefold()


def _read_or_none(path: Path) -> str | None:
    return path.read_text() if path.is_file() else None


def _atomic(path: Path, text: str) -> None:
    handle, temp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(handle, "w") as out:
            out.write(text)
        os.replace(temp, path)
    except BaseException:
        Path(temp).unlink(missing_ok=True)
        raise
