"""Fold the change notes of `changes/` into CHANGELOG.md's `## [Unreleased]`.

    python3 scripts/changelog_fold.py [<changelog, default CHANGELOG.md> [<notes, default changes>]]

A pull request with a change users notice writes its changelog entry to a note of its own,
`changes/<issue>-<slug>.md`, instead of editing CHANGELOG.md: pull requests that run side by
side then never conflict there. A note holds one or more Keep a Changelog headings, each with
its list items, written as CHANGELOG.md will hold them:

    ### Added

    - The thing that changed ([docs](docs/usage.md#a-heading)).

The release runs this script (docs/releasing.md): each note's items go under their heading of
`## [Unreleased]`, before the items already there and in issue-number order, a missing
heading is added in the usual order, and the notes are deleted. `changes/README.md` stays.

Exit code 0. A note it cannot fold, or a changelog without `## [Unreleased]`: a one-line error
on stderr, nothing changed, exit code 1. Standard library only, like changelog_section.py.
"""

from __future__ import annotations

import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_CHANGELOG = "CHANGELOG.md"
DEFAULT_NOTES = "changes"
# Keep a Changelog's headings, in the order a section lists them.
HEADINGS = ("Added", "Changed", "Deprecated", "Removed", "Fixed", "Security")
NOTE_NAME = re.compile(r"(\d+)-[^/]+\.md")
SUBHEADING = re.compile(r"### (\S.*?)\s*$")
UNRELEASED = "## [Unreleased]"
SECTION_END = re.compile(r"(#{1,2}\s|\[[^\]]+\]:\s*\S)")  # the next section, or link references


class FoldError(Exception):
    """Why the notes cannot be folded (a one-line message)."""


@dataclass
class Note:
    path: Path
    number: int
    text: str
    entries: dict[str, list[str]] = field(default_factory=dict)  # heading: its list items


def parse_entries(lines: list[str], where: str) -> dict[str, list[str]]:
    """The list items under each `### ` heading of `lines`: an item is its `- ` line with the
    indented lines that continue it. FoldError for anything else."""
    entries: dict[str, list[str]] = {}
    heading: str | None = None
    for line in lines:
        if not line.strip():
            continue
        match = SUBHEADING.match(line)
        if match:
            heading = match.group(1)
            if heading not in HEADINGS:
                raise FoldError(f"{where}: '{heading}' is not one of {', '.join(HEADINGS)}")
            entries.setdefault(heading, [])
        elif heading is None:
            raise FoldError(f"{where}: starts with no '### ' heading")
        elif line.startswith("- "):
            entries[heading].append(line)
        elif line[0].isspace() and entries[heading]:
            entries[heading][-1] += "\n" + line
        else:
            raise FoldError(f"{where}: under '{heading}', entries start with '- '")
    return entries


def read_notes(folder: Path) -> list[Note]:
    """The notes of `folder` in issue-number order (none when it does not exist)."""
    if not folder.is_dir():
        return []
    notes = []
    for path in sorted(folder.glob("*.md")):
        if path.name == "README.md":
            continue
        match = NOTE_NAME.fullmatch(path.name)
        if not match:
            raise FoldError(f"{path.name}: a note's name must start with the issue number")
        text = path.read_text(encoding="utf-8")
        entries = parse_entries(text.splitlines(), path.name)
        if not entries:
            raise FoldError(f"{path.name}: starts with no '### ' heading")
        for heading, items in entries.items():
            if not items:
                raise FoldError(f"{path.name}: has no entry under '{heading}'")
        notes.append(Note(path, int(match.group(1)), text, entries))
    return sorted(notes, key=lambda note: (note.number, note.path.name))


def fold(changelog: str, notes: list[Note]) -> tuple[str, list[Path]]:
    """The changelog with the notes' items under `## [Unreleased]`, and the notes used."""
    lines = changelog.splitlines()
    start = next((i + 1 for i, line in enumerate(lines) if line.startswith(UNRELEASED)), None)
    if start is None:
        raise FoldError(f"the changelog has no section '{UNRELEASED}'")
    stop = next((i for i in range(start, len(lines)) if SECTION_END.match(lines[i])), len(lines))
    merged: dict[str, list[str]] = {heading: [] for heading in HEADINGS}
    for note in notes:
        for heading, items in note.entries.items():
            merged[heading].extend(items)
    for heading, items in parse_entries(lines[start:stop], UNRELEASED).items():
        merged[heading].extend(items)
    body = [""]
    for heading in HEADINGS:
        if merged[heading]:
            body += [f"### {heading}", "", *merged[heading], ""]
    text = "\n".join([*lines[:start], *body, *lines[stop:]])
    return text + ("\n" if changelog.endswith("\n") else ""), [note.path for note in notes]


def main(argv: list[str]) -> int:
    if len(argv) > 2:
        print("usage: changelog_fold.py [<changelog> [<notes folder>]]", file=sys.stderr)
        return 2
    changelog = Path(argv[0] if argv else DEFAULT_CHANGELOG)
    folder = Path(argv[1] if len(argv) == 2 else DEFAULT_NOTES)
    try:
        notes = read_notes(folder)
        if not notes:
            return 0
        text, used = fold(changelog.read_text(encoding="utf-8"), notes)
    except (FoldError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    changelog.write_text(text, encoding="utf-8")
    for path in used:
        path.unlink()
    print(f"folded {len(used)} note(s) into {changelog}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
