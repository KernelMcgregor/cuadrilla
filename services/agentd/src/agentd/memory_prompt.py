"""What an agent reads of memory (memory.py): the Memory section of its system prompt, and the
entries the memory_read tool gives it (core/memories.py).

An agent sees the active entries of the user location and, with a project, of its project,
learned and private locations, chosen as follows (docs/adr/0006-memory-precedence.md):

- **Routing:** an entry with `paths` goes only to an agent whose owned paths it reaches, the
  way skills are routed (skill_routing.reaches). An agent without owned paths owns its whole
  working directory and sees every entry.
- **Precedence:** entries whose titles make the same id (memory.slug) are about the same
  thing, and only the strongest location's are kept: private over learned over project over
  user, except that a user entry marked `global` wins over them all.

The section lists one line per entry, strongest first, with its `last_validated` date, and keeps
to the caps of a memory index (MAX_LINES, MAX_BYTES): what does not fit is left out from the
weakest end, with a line saying how many and that memory_read lists the topics. The runner
records the entries a turn's section lists (`listed`), which the owner sees per agent.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Sequence
from pathlib import Path

from . import memory, skill_routing
from .memory import Entry, Scope

MAX_LINES = memory.INDEX_MAX_LINES
MAX_BYTES = memory.INDEX_MAX_BYTES
HEADER = (
    "## Memory\n\n"
    "What the owner asked agents to remember, strongest first: private over learned (from the"
    " owner's corrections) over project over user, unless a user entry is marked global; an"
    " entry that loses to a stronger one on the same"
    " subject is left out. Each line is the first line of an entry and when it was last"
    " validated: memory_read(scope, topic) gives the full text, and lists the topics of a"
    " scope without a topic. Follow these where they apply; an old one may no longer hold."
)
# Lower is stronger.
RANK = {Scope.PRIVATE: 1, Scope.LEARNED: 2, Scope.PROJECT: 3, Scope.USER: 4}


def rank(entry: Entry) -> int:
    return 0 if entry.is_global else RANK[entry.scope]


def routed(entry: Entry, owned: Sequence[str] | None) -> bool:
    """Whether an agent with these owned paths (None: no restriction) gets the entry."""
    if entry.paths is None or owned is None:
        return True
    return any(skill_routing.reaches(entry.paths, path) for path in owned)


def visible(
    repo: Path | str | None, owned: Sequence[str] | None, today: dt.date | None = None
) -> list[Entry]:
    """The entries an agent sees, strongest first, then by file and order."""
    day = today or dt.date.today()
    scopes = [Scope.USER] if repo is None else list(Scope)
    entries = [
        entry
        for scope in scopes
        for entry in memory.active(scope, repo, day)
        if routed(entry, owned)
    ]
    best: dict[str, int] = {}
    for entry in entries:
        key = memory.slug(entry.title)
        best[key] = min(best.get(key, rank(entry)), rank(entry))
    kept = [entry for entry in entries if rank(entry) == best[memory.slug(entry.title)]]
    return sorted(kept, key=rank)


def line(entry: Entry) -> str:
    marks = ", ".join(
        [entry.type, *(["global"] if entry.is_global else [])]
        + [f"validated {entry.last_validated.isoformat()}"]
    )
    # A body is required on a write, but a hand edit may leave one empty.
    summary = next(iter(entry.body.splitlines()), "").strip()
    text = f"- {entry.scope} {entry.file}#{entry.id}: {entry.title} ({marks})"
    return f"{text}: {summary}" if summary else text


def listed(entries: Sequence[Entry]) -> list[Entry]:
    """The entries the section lists: the strongest that fit its caps."""
    kept: list[Entry] = []
    size = len(HEADER.encode())
    for entry in entries:
        text = line(entry)
        if len(kept) == MAX_LINES or size + len(text.encode()) + 1 > MAX_BYTES:
            break
        kept.append(entry)
        size += len(text.encode()) + 1
    return kept


def section(entries: Sequence[Entry]) -> str:
    """The Memory section of a system prompt; "" when there is nothing to remember."""
    if not entries:
        return ""
    lines = [line(entry) for entry in listed(entries)]
    left = len(entries) - len(lines)
    if left:
        noun = "entry" if left == 1 else "entries"
        lines.append(f"({left} more {noun} left out, the weakest: memory_read lists the topics)")
    return "\n".join([HEADER, "", *lines])
