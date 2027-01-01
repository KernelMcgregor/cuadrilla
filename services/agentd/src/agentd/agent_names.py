"""What an agent is called: for the job it does, in plain words.

A lead names the agents it starts and says in one line what each is for (`purpose`). A name that
says nothing of the job (none, only a role, or a code such as `h1-readpath`) is replaced by the
role's readable name and the purpose's first words. Without a purpose there is nothing better to
say, so the name stays as given."""

from __future__ import annotations

import re
from collections.abc import Collection

from .textfmt import fit_line

NAME_CHARS = 60
PURPOSE_CHARS = 160
FALLBACK_WORDS = 6  # of the purpose, after the role
# Words a name does not end with.
JOINING = frozenset(
    [
        "a",
        "an",
        "and",
        "at",
        "by",
        "for",
        "from",
        "in",
        "of",
        "on",
        "or",
        "so",
        "that",
        "the",
        "to",
        "with",
    ]
)

# One word that begins with a letter or two and a number: `h1-readpath`, `w2`, `3-cards`. A slug
# such as `s3-cleanup` is one too: the purpose says it in plainer words.
CODE = re.compile(r"(?:[a-z]{0,2}\d+)(?:[-_.]\S*)?", re.IGNORECASE)


def purpose_line(text: str | None) -> str | None:
    """The purpose as one line of at most PURPOSE_CHARS; None for an empty one."""
    return fit_line(text or "", PURPOSE_CHARS) or None


def readable(role: str) -> str:
    """`test-runner` as "Test runner"."""
    words = re.sub(r"[-_]+", " ", role).strip()
    return words[:1].upper() + words[1:]


def says_nothing(name: str, roles: Collection[str]) -> bool:
    """Whether the name is only one of the `roles`, numbered or not, or a code."""
    plain = re.sub(r"[\s_]+", "-", name.strip().casefold())
    return re.sub(r"-?\d+$", "", plain) in roles or CODE.fullmatch(name.strip()) is not None


def called(name: str | None, role: str, purpose: str, roles: Collection[str]) -> str:
    """The name of an agent with a purpose. `roles`: every role's name, besides its own."""
    given = fit_line(name or "", NAME_CHARS)
    if given and not says_nothing(given, {role, *roles}):
        return given
    words = purpose.split()[:FALLBACK_WORDS]
    while len(words) > 1 and words[-1].casefold() in JOINING:
        words.pop()
    return fit_line(f"{readable(role)}: {' '.join(words).rstrip('.,;:')}", NAME_CHARS)
