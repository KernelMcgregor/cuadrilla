"""Memory: what agents keep of the owner's preferences and feedback (spec item 6), as files.

Four locations (Scope), each a directory of Markdown that a plain Claude Code session can
read too (docs/adr/0005-memory-format.md):

- user: ~/.agents/memory/ (config.agents_home()), across all repos, never in git;
- project: <repo>/.agents/memory/, committed with the repo;
- learned: <repo>/.knowledge/learned/, committed too: what the owner kept of their own
  corrections of agents (core/corrections.py, docs/adr/0017-memory-from-corrections.md);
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
    - global: true
    - status: active

    Use Inter for every font.

`expires` (the last day the entry holds), `paths` (a glob of the files it is about) and
`global` (a user entry that wins over project and private ones, memory_prompt.py) are
optional; `source` is the exact words it came from, JSON-quoted so they stay on one line;
`status` is `active` or `superseded by <file>#<id>`. Text outside entries (a title, notes
above the first entry) is kept as it is.

`write` updates instead of appending: a body an active entry already holds only refreshes that
entry's `last_validated`, and `replaces` supersedes the entry it names. It checks everything
before it writes anything, and refuses (MemoryRefused) a topic name that is not a plain file
name, a path a symbolic link takes elsewhere, text that looks like a secret, and a one-line
field with any line break `str.splitlines` splits on (U+2028 too), which could forge a field
or a heading. `promote` writes a Candidate the owner confirmed (core/memories.py),
superseding the active entry of the same title in that location that says something else. A
candidate carries its provenance (PROVENANCES): text from an issue, a PR, a web page, a tool
or another program is UNTRUSTED, the default, and `promote` refuses it unless `confirmed`.

Every write also links its location for plain Claude Code sessions (`link`, spec principle 8):
a user write adds an `@` import of the user index to <Claude user dir>/CLAUDE.md, once; a
project, learned or private write renders <repo>/.claude/rules/agents-memory.md (RULES), which states
the precedence of docs/adr/0006-memory-precedence.md and imports the private,
learned and project indexes. The index marks a user entry that is `global`, so a session can follow that order.

The owner's changes go through `edit` (in place, with the same checks), `validate` (the entry
still holds), `move` (to another location) and `remove` (the only way an entry is deleted). `flags` marks what needs a look:
entries not validated for STALE_AFTER, and entries whose titles clash but whose bodies differ.
"""

from __future__ import annotations

import contextlib
import datetime as dt
import json
import os
import re
import tempfile
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, replace
from enum import StrEnum
from pathlib import Path
from typing import cast

from . import config, memory_guard
from .redact import KEY_HEADER, TOKENS

INDEX_NAME = "MEMORY.md"
INDEX_MAX_LINES = 200
INDEX_MAX_BYTES = 25 * 1024
# A convention is how things are done here, a gotcha what goes wrong and how to avoid it, a map
# where something is in the code (docs/adr/0025-memory-kinds.md).
TYPES = ("preference", "feedback", "decision", "fact", "convention", "gotcha", "map")
ACTIVE, SUPERSEDED = "active", "superseded"
# Where a candidate's text came from: the owner's own words, an agent's own finding, or text
# anyone could have written (an issue, a PR, a review, a web page, a tool's output).
OWNER, AGENT, UNTRUSTED = "owner", "agent", "untrusted"
PROVENANCES = (OWNER, AGENT, UNTRUSTED)
# Line breaks json.dumps leaves as they are and str.splitlines splits on: a `source` escapes them.
UNESCAPED_BREAKS = {"\x85": "\\u0085", "\u2028": "\\u2028", "\u2029": "\\u2029"}
TOPIC = re.compile(r"[a-z0-9][a-z0-9-]{0,63}\Z")
TOPIC_RULE = (
    "lowercase letters, digits and '-', at most 64 characters, starting with a letter or digit"
)
LOG_DIR = "log"  # the daily log, in project memory (append_log)
RESERVED_TOPICS = ("memory", LOG_DIR)  # the index; the daily log (build plan, Part 3.3)
ID_MAX = 60
EDITABLE = ("title", "body", "type", "paths", "expires", "global")
STALE_AFTER = dt.timedelta(days=90)  # an active entry not validated for longer is flagged
HEADING = re.compile(r"## ([a-z0-9][a-z0-9-]*): (.+)\Z")
FIELD = re.compile(r"- ([a-z_]+): (.*)\Z")
SUPERSEDED_BY = re.compile(r"superseded by (\S+)\Z")
# What plain Claude Code reads of memory (link). Imports resolve from the importing file.
RULES = Path(".claude") / "rules" / "agents-memory.md"
RULES_TEXT = """\
# Agents' memory

Written again on every project, learned or private memory write: edit the memory, not this file.

What the owner asked agents to remember, one line per entry, with a link to its topic file in
.agents/ or .knowledge/learned/. Where entries are about the same subject, follow private memory
over learned memory over project memory over user memory (imported by the user's CLAUDE.md),
unless a user entry is marked global.
An agent whose system prompt has a Memory section follows that section instead: it applies
the same order.

Private memory, not in git:

@../../.agents/memory.local/MEMORY.md

Learned from the owner's corrections:

@../../.knowledge/learned/MEMORY.md

Project memory:

@../../.agents/memory/MEMORY.md
"""
USER_IMPORT_NOTE = (
    "What the owner asked agents to remember in every project (user memory; a repo's "
    ".claude/rules/agents-memory.md says which memory wins):"
)

# Text that looks like a credential. Better to refuse an odd preference than keep a key in a
# file that may be committed.
SECRETS = re.compile(
    "|".join(
        (
            KEY_HEADER,
            *TOKENS,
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
    LEARNED = "learned"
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
    is_global: bool = False  # `global: true`, user entries only: wins over the repo's entries

    def active_on(self, day: dt.date) -> bool:
        return self.status == ACTIVE and (self.expires is None or day <= self.expires)


@dataclass(frozen=True)
class Candidate:
    """An entry proposed for memory and not written: the lead or the owner decides. `topic`
    and `paths` as `write` takes them; `promote` needs a topic. `provenance`: one of
    PROVENANCES, UNTRUSTED unless the proposer says otherwise."""

    title: str
    body: str
    type: str
    source: str
    origin: str
    topic: str = ""
    paths: str | None = None
    provenance: str = UNTRUSTED


LOCATIONS = {  # of the scopes in a repo
    Scope.PROJECT: Path(".agents") / "memory",
    Scope.LEARNED: Path(".knowledge") / "learned",
    Scope.PRIVATE: Path(".agents") / "memory.local",
}


def root(scope: Scope, repo: Path | str | None) -> Path:
    if scope is Scope.USER:
        return config.agents_home() / "memory"
    if repo is None:
        raise MemoryRefused(f"{scope} memory needs a repo")
    return Path(repo) / LOCATIONS[scope]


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
    _check_topic(topic)
    title, body, origin = title.strip(), body.strip(), origin.strip()
    _check(title, body, type, source, origin, paths, expires, day)
    base = slug(title)

    folder, texts, entries = _load(scope, repo)
    current = {e.id: e for e in entries if e.active_on(day)}
    if replaces is not None and replaces not in current:
        raise MemoryRefused(f"cannot replace {replaces!r}: no active entry has that id")

    same = next((e for e in current.values() if same_text(e.body) == same_text(body)), None)
    if same is not None:
        stored = replace(same, last_validated=day)
        texts[same.file] = _set_field(texts[same.file], same.id, "last_validated", day.isoformat())
    else:
        taken = {e.id for e in entries}
        entry_id, n = base, 1
        while entry_id in taken:
            n += 1
            entry_id = f"{base}-{n}"
        stored = Entry(
            entry_id, title, f"{topic}.md", scope, type, source, origin, day, day,
            expires, paths or None, ACTIVE, None, body,
        )  # fmt: skip
        old = (texts.get(stored.file) or "").rstrip("\n")
        texts[stored.file] = (old + "\n\n" if old else "") + _render(stored)
    if replaces is not None and replaces != stored.id:
        gone = current[replaces]
        link = f"{stored.file}#{stored.id}"
        texts[gone.file] = _set_field(texts[gone.file], gone.id, "status", f"superseded by {link}")
    _commit(scope, folder, texts, current.values(), day)
    return stored


def check(candidate: Candidate, today: dt.date | None = None) -> None:
    """Refuses (MemoryRefused) a candidate that `promote` would refuse for what it says: its
    topic, fields and provenance. The location's state (the index caps, a symbolic link) is
    checked only when it is written."""
    if candidate.provenance not in PROVENANCES:
        raise MemoryRefused(
            f"provenance {candidate.provenance!r}: use one of {', '.join(PROVENANCES)}"
        )
    _check_topic(candidate.topic)
    _check(
        candidate.title.strip(), candidate.body.strip(), candidate.type,
        candidate.source.strip(), candidate.origin.strip(), candidate.paths, None, today or dt.date.today(),
    )  # fmt: skip


def promote(
    scope: Scope,
    repo: Path | str | None,
    candidate: Candidate,
    today: dt.date | None = None,
    *,
    confirmed: bool = False,
) -> tuple[Entry, Entry | None]:
    """Writes the candidate to its topic in the location (`write`), superseding the active
    entry there whose title makes the same id but whose body differs: update on write, not a
    second answer beside the old one (build plan, Part 3.3). Returns (the entry as stored,
    the entry it superseded or None). Another entry of that title, or one in another
    location, is left to `flags`. An UNTRUSTED candidate is refused unless `confirmed`: the
    owner chose to keep it (build plan, Part 3.6)."""
    day = today or dt.date.today()
    check(candidate, day)
    if candidate.provenance == UNTRUSTED and not confirmed:
        raise MemoryRefused(
            "a candidate from untrusted text needs the owner's confirmation: propose it on a"
            " memory card"
        )
    live = active(scope, repo, day)
    held = any(same_text(e.body) == same_text(candidate.body) for e in live)
    clash = (
        None
        if held
        else next(  # a body held already is a refresh: it supersedes nothing
            (e for e in live if slug(e.title) == slug(candidate.title)), None
        )
    )
    stored = write(
        scope, repo, topic=candidate.topic, title=candidate.title, body=candidate.body,
        type=candidate.type, source=candidate.source, origin=candidate.origin,
        paths=candidate.paths, replaces=clash.id if clash else None, today=day,
    )  # fmt: skip
    return stored, clash


def log_path(repo: Path | str, day: dt.date) -> Path:
    """The project's daily log file of `day` (append_log), which may not exist yet. Refuses
    (MemoryRefused) a folder or file a symbolic link takes elsewhere."""
    folder = _checked_root(Scope.PROJECT, repo) / LOG_DIR
    path = folder / f"{day.isoformat()}.md"
    if folder.is_symlink() or folder.exists() and not folder.is_dir():
        raise MemoryRefused(f"{folder} is not a plain directory: it may point outside")
    if path.is_symlink() or path.exists() and not path.is_file():
        raise MemoryRefused(f"{path} is not a plain file: it may point outside")
    return path


def append_log(
    repo: Path | str, line: str, today: dt.date | None = None, unless: re.Pattern | None = None
) -> bool:
    """Appends `line` (one line) to the project's daily log, `.agents/memory/log/<day>.md`,
    which starts with a `# Memory log <day>` title; with `unless`, only when no line of the
    file starts with a match of it. Returns whether it was written. Refuses (MemoryRefused) a folder
    or file a symbolic link takes elsewhere. Not entries: `read` never looks into log/. The
    folder holds a `.gitignore` of `*`, as private memory does: the log is raw notes of
    agents' turns, kept out of git (and of a clean checkout's status) until the curator
    turns them into entries."""
    day = today or dt.date.today()
    if "\n" in line or "\r" in line:
        raise MemoryRefused("a log line must be one line")
    path = log_path(repo, day)
    folder = path.parent
    old = path.read_text() if path.exists() else ""
    if unless is not None and any(unless.match(each) for each in old.splitlines()):
        return False
    folder.mkdir(parents=True, exist_ok=True)
    ignore = folder / ".gitignore"
    if not ignore.exists() and not ignore.is_symlink():
        _atomic(ignore, "*\n")
    with path.open("a") as out:
        out.write(("" if old else f"# Memory log {day.isoformat()}\n\n") + line + "\n")
    return True


def edit(
    scope: Scope,
    repo: Path | str | None,
    entry_id: str,
    changes: Mapping[str, object],
    today: dt.date | None = None,
) -> Entry:
    """Changes the entry `entry_id` in place and sets its `last_validated` to today: an edit by
    the owner validates it. `changes` holds any of EDITABLE; `paths` "" or None and `expires`
    None clear those; `global` (True or False) only for a user entry. The id, file, source,
    origin and `created` stay. Unknown fields a hand edit added to the entry are dropped.
    Returns the entry as stored."""
    day = today or dt.date.today()
    unknown = sorted(set(changes) - set(EDITABLE))
    if unknown:
        raise MemoryRefused(f"cannot change {', '.join(unknown)}: only {', '.join(EDITABLE)}")
    if not changes:
        raise MemoryRefused("nothing to change")
    for key in ("title", "body", "type"):
        if key in changes and not isinstance(changes[key], str):
            raise MemoryRefused(f"{key} must be text")
    if not isinstance(changes.get("paths"), str | None):
        raise MemoryRefused("paths must be text, or empty to clear it")
    if "global" in changes:
        if not isinstance(changes["global"], bool):
            raise MemoryRefused("global must be true or false")
        if changes["global"] and scope is not Scope.USER:
            raise MemoryRefused("only user entries can be global")
    folder, texts, entries = _load(scope, repo)
    entry = _find(entries, entry_id)
    title = cast(str, changes.get("title", entry.title)).strip()
    body = cast(str, changes.get("body", entry.body)).strip()
    type = cast(str, changes.get("type", entry.type))
    paths = cast(str | None, changes.get("paths", entry.paths)) or None
    expires = changes.get("expires", entry.expires)
    if expires is not None and not isinstance(expires, dt.date):
        raise MemoryRefused("expires must be a date")
    # An expiry already past is checked only when it is the one being set.
    _check(title, body, type, entry.source, entry.origin, paths,
           expires if "expires" in changes else None, day)  # fmt: skip
    same = next(
        (e for e in entries
         if e.id != entry.id and e.active_on(day) and same_text(e.body) == same_text(body)),
        None,
    )  # fmt: skip
    if same is not None:
        raise MemoryRefused(f"the active entry {same.id} already says that")
    stored = replace(
        entry, title=title, body=body, type=type, paths=paths, expires=expires,
        last_validated=day, is_global=bool(changes.get("global", entry.is_global)),
    )  # fmt: skip
    texts[entry.file] = _replace_block(texts[entry.file], entry.id, _render(stored))
    _commit(scope, folder, texts, [e for e in entries if e.active_on(day)], day)
    return stored


def validate(
    scope: Scope, repo: Path | str | None, entry_id: str, today: dt.date | None = None
) -> Entry:
    """Sets the entry's `last_validated` to today, and nothing else: it still holds."""
    day = today or dt.date.today()
    folder, texts, entries = _load(scope, repo)
    entry = _find(entries, entry_id)
    texts[entry.file] = _set_field(texts[entry.file], entry.id, "last_validated", day.isoformat())
    _commit(scope, folder, texts, [e for e in entries if e.active_on(day)], day)
    return replace(entry, last_validated=day)


def move(
    scope: Scope,
    repo: Path | str | None,
    entry_id: str,
    to: Scope,
    today: dt.date | None = None,
) -> Entry:
    """Moves the active entry `entry_id` to the location `to`, as it is: whom it applies to
    changes, not what it says or where it came from. The owner's choice validates it. Refused when
    an active entry there has its title or its body: one of the two would have to give way, which
    is the owner's to decide. So is a private entry: it holds what was not to be shared, and its
    source the words that said so. It is written there before it goes here, so nothing is ever
    lost; when it can't go here, it is taken back there."""
    day = today or dt.date.today()
    if to is scope:
        raise MemoryRefused(f"the entry is in {to} memory already")
    if scope is Scope.PRIVATE:
        raise MemoryRefused("a private entry stays private: add a note to share what it says")
    entry = _find(_load(scope, repo)[2], entry_id)
    if not entry.active_on(day):
        raise MemoryRefused("only an active entry can be moved")
    folder, texts, entries = _load(to, repo)
    live = [e for e in entries if e.active_on(day)]
    for other in live:
        if slug(other.title) == slug(entry.title):
            raise MemoryRefused(f"{to} memory has an entry with this title: {other.title}")
        if same_text(other.body) == same_text(entry.body):
            raise MemoryRefused(f"{to} memory says this already: {other.title}")
    taken, base, n = {e.id for e in entries}, entry.id, 1
    new_id = base
    while new_id in taken:
        n += 1
        new_id = f"{base}-{n}"
    stored = replace(
        entry, id=new_id, scope=to, last_validated=day, is_global=False
    )  # global is the owner's word on a user entry, given there
    old = (texts.get(stored.file) or "").rstrip("\n")
    texts[stored.file] = (old + "\n\n" if old else "") + _render(stored)
    _commit(to, folder, texts, live, day)
    try:
        remove(scope, repo, entry_id)
    except (MemoryRefused, OSError) as exc:
        remove(to, repo, stored.id)
        raise MemoryRefused(f"the entry could not be moved: {exc}") from None
    return stored


def remove(scope: Scope, repo: Path | str | None, entry_id: str) -> Entry:
    """Deletes the entry `entry_id` from its topic file, and the file if nothing else is left
    in it. Entries superseded by it stay superseded. Returns the entry removed."""
    day = dt.date.today()
    folder, texts, entries = _load(scope, repo)
    entry = _find(entries, entry_id)
    rest = _replace_block(texts[entry.file], entry.id, "")
    texts[entry.file] = rest if rest.strip() else None
    _commit(scope, folder, texts, [e for e in entries if e.active_on(day)], day)
    return entry


def link(scope: Scope, repo: Path | str | None) -> bool:
    """Makes plain Claude Code sessions read the location's index: user memory through an `@`
    import appended to <Claude user dir>/CLAUDE.md when no line of it is that import yet,
    the repo's memory through RULES in the repo, rendered whole. Returns whether a
    file was written. Skips (False) a repo path a symbolic link takes elsewhere; the user's
    own CLAUDE.md may be one."""
    if scope is Scope.USER:
        index = root(scope, None) / INDEX_NAME
        home = Path.home()
        target = f"~/{index.relative_to(home)}" if index.is_relative_to(home) else str(index)
        path = config.claude_user_dir() / "CLAUDE.md"
        old = path.read_text() if path.is_file() else ""
        if f"@{target}" in (line.strip() for line in old.splitlines()):
            return False
        path.parent.mkdir(parents=True, exist_ok=True)
        gap = "" if not old else "\n" if old.endswith("\n") else "\n\n"
        with path.open("a") as out:
            out.write(f"{gap}{USER_IMPORT_NOTE}\n\n@{target}\n")
        return True
    if repo is None:
        raise MemoryRefused(f"{scope} memory needs a repo")
    base = Path(repo)
    path = base / RULES
    if any(p.is_symlink() for p in (base / ".claude", path.parent, path)):
        return False
    if path.exists() and not path.is_file() or _read_or_none(path) == RULES_TEXT:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    _atomic(path, RULES_TEXT)
    return True


def flags(entries: list[Entry], today: dt.date | None = None) -> dict[tuple[Scope, str], list[str]]:
    """What needs the owner's look, by (scope, id), for the entries active today: `stale`, not
    validated for more than STALE_AFTER; `conflict`, active entries (of any location given)
    whose titles make the same id but whose bodies differ. A conflict is found by title only:
    two entries that disagree under different titles are not caught."""
    day = today or dt.date.today()
    found: dict[tuple[Scope, str], list[str]] = {}
    groups: dict[str, list[Entry]] = {}
    live = [e for e in entries if e.active_on(day)]
    for entry in live:
        if day - entry.last_validated > STALE_AFTER:
            found.setdefault((entry.scope, entry.id), []).append("stale")
        groups.setdefault(slug(entry.title), []).append(entry)
    for group in groups.values():
        if len({same_text(e.body) for e in group}) > 1:
            for entry in group:
                found.setdefault((entry.scope, entry.id), []).append("conflict")
    return found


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


def _check_topic(topic: str) -> None:
    if not TOPIC.match(topic) or topic in RESERVED_TOPICS:
        raise MemoryRefused(
            f"topic {topic!r}: use {TOPIC_RULE}, not {' or '.join(RESERVED_TOPICS)}"
        )


def _check(
    title: str,
    body: str,
    type: str,
    source: str,
    origin: str,
    paths: str | None,
    expires: dt.date | None,
    day: dt.date,
) -> None:
    """Refuses an entry's fields (title, body and origin already stripped)."""
    if type not in TYPES:
        raise MemoryRefused(f"type {type!r}: use one of {', '.join(TYPES)}")
    one_line = {"title": title, "origin": origin, "paths": paths or ""}
    for name, value in one_line.items():  # any break the parser splits on, U+2028 too
        if len(f"{value}.".splitlines()) > 1:
            raise MemoryRefused(f"{name} must be one line")
    for name, value in {**one_line, "source": source, "body": body}.items():
        if SECRETS.search(value):
            raise MemoryRefused(f"{name} looks like it holds a secret; memory keeps none")
    if not body:
        raise MemoryRefused("body is empty")
    if any(line.startswith("## ") for line in body.splitlines()):
        raise MemoryRefused("body lines may not start with '## ', which starts an entry")
    if not source or not origin:
        raise MemoryRefused("source and origin are required: where the entry came from")
    if expires is not None and expires < day:
        raise MemoryRefused(f"expires {expires} is before today")
    if not slug(title):
        raise MemoryRefused(f"title {title!r} needs a letter or digit")


def slug(title: str) -> str:
    """The id a title makes: entries of different locations with the same one are about the
    same thing (flags, memory_prompt.visible)."""
    return re.sub(r"[^a-z0-9]+", "-", title.lower())[:ID_MAX].strip("-")


def _load(scope: Scope, repo: Path | str | None) -> tuple[Path, dict[str, str | None], list[Entry]]:
    """The checked root, its topic files' text by name, and their entries."""
    folder = _checked_root(scope, repo)
    texts: dict[str, str | None] = {
        path.name: path.read_text()
        for path in (sorted(folder.glob("*.md")) if folder.is_dir() else ())
        if path.name != INDEX_NAME and path.is_file() and not path.is_symlink()
    }
    entries = [e for name, text in texts.items() for e in _parse(text or "", name, scope)]
    return folder, texts, entries


def _find(entries: list[Entry], entry_id: str) -> Entry:
    entry = next((e for e in entries if e.id == entry_id), None)
    if entry is None:
        raise MemoryRefused(f"no entry {entry_id!r} here")
    return entry


def _replace_block(text: str, entry_id: str, block: str) -> str:
    """`text` with the entry `entry_id`, from its heading to the next `## ` line, replaced by
    `block` (a rendered entry, or "" to cut it)."""
    lines = text.splitlines(keepends=True)
    start = next(i for i, line in enumerate(lines) if line.startswith(f"## {entry_id}: "))
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith("## ")), None)
    if end is None:
        return "".join(lines[:start]) + block
    return "".join(lines[:start]) + (block + "\n" if block else "") + "".join(lines[end:])


def _commit(
    scope: Scope,
    folder: Path,
    texts: dict[str, str | None],
    before: Iterable[Entry],
    day: dt.date,
) -> None:
    """Writes the changed topic files (None: delete the file) and renders MEMORY.md again,
    after the index caps and the plain-file checks. `before`: the entries active before."""
    after = [
        e for name in sorted(texts) if (text := texts[name]) for e in _parse(text, name, scope)
    ]
    index = "".join(_index_line(e) for e in after if e.active_on(day))
    # Each cap is checked only when the write grows that measure: topic files edited by hand
    # past a cap still take a refresh, which adds nothing to the index.
    old = "".join(_index_line(e) for e in before)
    lines, size = index.count("\n"), len(index.encode())
    if lines > INDEX_MAX_LINES and lines > old.count("\n"):
        raise MemoryRefused(
            f"{INDEX_NAME} would pass {INDEX_MAX_LINES} lines: supersede or remove entries"
        )
    if size > INDEX_MAX_BYTES and size > len(old.encode()):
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
        if text is None:
            (folder / name).unlink()
        else:
            _atomic(folder / name, text)
    _atomic(folder / INDEX_NAME, index)
    # The memory is written: a session that cannot be linked only misses the import. ValueError:
    # a CLAUDE.md that is not UTF-8.
    with contextlib.suppress(OSError, ValueError):
        link(scope, None if scope is Scope.USER else folder.parent.parent)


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
        # Only a user entry can be global: on another, a hand-written field is ignored.
        scope is Scope.USER and fields.get("global") == "true",
    )  # fmt: skip


def _render(entry: Entry) -> str:
    fields = {
        "type": entry.type,
        "scope": entry.scope.value,
        "source": _one_line_json(entry.source),
        "origin": entry.origin,
        "created": entry.created.isoformat(),
        "last_validated": entry.last_validated.isoformat(),
        "expires": entry.expires.isoformat() if entry.expires else None,
        "paths": entry.paths,
        "global": "true" if entry.is_global else None,
        "status": entry.status,
    }
    meta = "".join(f"- {key}: {value}\n" for key, value in fields.items() if value is not None)
    return f"## {entry.id}: {entry.title}\n{meta}\n{entry.body}\n"


def _one_line_json(text: str) -> str:
    """`text` as a JSON string on one line, by str.splitlines too: json.dumps escapes the
    control characters, and the breaks it leaves (UNESCAPED_BREAKS) are escaped here."""
    quoted = json.dumps(text, ensure_ascii=False)
    return re.sub("[\x85\u2028\u2029]", lambda m: UNESCAPED_BREAKS[m[0]], quoted)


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
    marks = f"{entry.type}, global" if entry.is_global else entry.type
    return f"- [{title}]({entry.file}#{entry.id}) {marks}: {summary}\n"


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


def same_text(text: str) -> str:
    """The text as compared for "says the same": spaces collapsed, case folded."""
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
