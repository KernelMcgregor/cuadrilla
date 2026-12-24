"""`scripts/changelog_fold.py`: the change notes of `changes/` folded into CHANGELOG.md's
`## [Unreleased]`, and the repository's own notes are ones it can fold (no home, no network)."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

SERVICE = Path(__file__).parent.parent
ROOT = SERVICE.parent.parent  # the repository: CHANGELOG.md and changes/
SCRIPTS = SERVICE / "scripts"

CHANGELOG = """\
# Changelog

Notes on the format.

## [Unreleased]

### Added

- Written here before the notes existed.

### Fixed

- An older fix.

## [0.2.0] - 2026-11-13

### Added

- A new command.

[Unreleased]: https://example.com/compare/v0.2.0...HEAD
[0.2.0]: https://example.com/compare/v0.1.0...v0.2.0
"""


@pytest.fixture
def fold(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.syspath_prepend(str(SCRIPTS))
    import changelog_fold

    return changelog_fold


def write(folder: Path, name: str, text: str) -> Path:
    folder.mkdir(exist_ok=True)
    path = folder / name
    path.write_text(text, encoding="utf-8")
    return path


def test_notes_go_under_their_headings_in_number_order(fold, tmp_path: Path) -> None:
    changes = tmp_path / "changes"
    write(changes, "512-merge-ending.md", "### Added\n\n- The merge ending.\n")
    write(changes, "97-chat-states.md", "### Added\n\n- Chat states,\n  on two lines.\n")
    write(changes, "463-inbox-time.md", "### Fixed\n\n- The Inbox shows local time.\n")
    write(changes, "README.md", "How to write a note.\n")

    text, used = fold.fold(CHANGELOG, fold.read_notes(changes))

    unreleased = text.split("## [Unreleased]\n", 1)[1].split("## [0.2.0]", 1)[0]
    assert unreleased == (
        "\n### Added\n\n"
        "- Chat states,\n  on two lines.\n"
        "- The merge ending.\n"
        "- Written here before the notes existed.\n\n"
        "### Fixed\n\n"
        "- The Inbox shows local time.\n"
        "- An older fix.\n\n"
    )
    assert sorted(p.name for p in used) == [
        "463-inbox-time.md",
        "512-merge-ending.md",
        "97-chat-states.md",
    ]
    assert text.endswith("[0.2.0]: https://example.com/compare/v0.1.0...v0.2.0\n")


def test_a_heading_the_section_lacks_is_added_in_the_usual_order(fold, tmp_path: Path) -> None:
    changes = tmp_path / "changes"
    write(changes, "1-renamed.md", "### Changed\n\n- Renamed.\n")
    write(changes, "2-gone.md", "### Removed\n\n- A panel.\n")

    text, _ = fold.fold(CHANGELOG, fold.read_notes(changes))

    unreleased = text.split("## [Unreleased]\n", 1)[1].split("## [0.2.0]", 1)[0]
    headings = re.findall(r"^### (\w+)", unreleased, re.MULTILINE)
    assert headings == ["Added", "Changed", "Removed", "Fixed"]
    assert "### Changed\n\n- Renamed.\n\n### Removed\n\n- A panel.\n\n### Fixed" in unreleased


def test_one_note_may_hold_several_headings(fold, tmp_path: Path) -> None:
    changes = tmp_path / "changes"
    write(changes, "5-both.md", "### Added\n\n- A view.\n\n### Fixed\n\n- A crash.\n")

    text, _ = fold.fold(CHANGELOG, fold.read_notes(changes))

    assert "### Added\n\n- A view.\n- Written here" in text
    assert "### Fixed\n\n- A crash.\n- An older fix." in text


@pytest.mark.parametrize(
    ("name", "body", "message"),
    [
        ("7-x.md", "- No heading.\n", "starts with no '### ' heading"),
        ("7-x.md", "### Improved\n\n- Better.\n", "'Improved' is not one of"),
        ("7-x.md", "### Added\n\n", "has no entry under 'Added'"),
        ("7-x.md", "### Added\n\nNot a list item.\n", "entries start with '- '"),
        ("no-number.md", "### Added\n\n- A.\n", "start with the issue number"),
    ],
)
def test_a_note_it_cannot_fold_is_refused(fold, tmp_path, name, body, message) -> None:
    changes = tmp_path / "changes"
    write(changes, name, body)

    with pytest.raises(fold.FoldError, match=re.escape(message)):
        fold.read_notes(changes)


def test_a_changelog_without_unreleased_is_refused(fold, tmp_path: Path) -> None:
    changes = tmp_path / "changes"
    write(changes, "1-a.md", "### Added\n\n- A.\n")

    with pytest.raises(fold.FoldError, match=r"no section '## \[Unreleased\]'"):
        fold.fold("# Changelog\n\n## [0.2.0] - 2026-11-13\n", fold.read_notes(changes))


def test_main_rewrites_the_changelog_and_deletes_the_notes(fold, tmp_path: Path) -> None:
    changes = tmp_path / "changes"
    note = write(changes, "3-a.md", "### Fixed\n\n- A fix.\n")
    readme = write(changes, "README.md", "How to write a note.\n")
    changelog = tmp_path / "CHANGELOG.md"
    changelog.write_text(CHANGELOG, encoding="utf-8")

    assert fold.main([str(changelog), str(changes)]) == 0

    assert "### Fixed\n\n- A fix.\n- An older fix." in changelog.read_text(encoding="utf-8")
    assert not note.exists()
    assert readme.exists()


def test_main_with_no_notes_changes_nothing(fold, tmp_path: Path) -> None:
    changelog = tmp_path / "CHANGELOG.md"
    changelog.write_text(CHANGELOG, encoding="utf-8")

    assert fold.main([str(changelog), str(tmp_path / "changes")]) == 0

    assert changelog.read_text(encoding="utf-8") == CHANGELOG


def test_the_repositorys_notes_fold_and_their_links_resolve(fold) -> None:
    """Every note in changes/ is one the release can fold, and its relative links, written
    as CHANGELOG.md will hold them, name files that exist from the repository's root."""
    notes = fold.read_notes(ROOT / "changes")
    fold.fold((ROOT / "CHANGELOG.md").read_text(encoding="utf-8"), notes)
    broken = [
        f"{note.path.name}: {target}"
        for note in notes
        for target in re.findall(r"\]\(([^)#\s]+)(?:#[^)]*)?\)", note.text)
        if not re.match(r"[a-z][a-z0-9+.-]*:", target) and not (ROOT / target).exists()
    ]
    assert not broken, "links in changes/ that name no file:\n" + "\n".join(broken)
