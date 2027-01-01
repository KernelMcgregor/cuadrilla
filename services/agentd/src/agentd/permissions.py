"""What agents may do without asking the owner, as each program is told (ADR 0028): the levels
of an automation profile's `permissions` dial (automation.py), and the deny list, which holds at
every level and which neither a chat nor a skill can change.

A provider turns a level into its program's own options (docs/providers.md#permissions). It lets
the program go past its own approvals or its sandbox only where the deny list still holds.

The deny list is patterns over one shell command, with `*` for any text. ` *` at the end also
matches the command without arguments, as Claude Code and OpenCode read it. It keeps an agent
from doing these things by accident; it is no sandbox: a script that runs one is not seen.
"""

from __future__ import annotations

import json
import re

EDIT = "edit"  # read and edit files; everything else asks
SAFE_COMMANDS = "safe_commands"  # and run what the program holds for safe
ALL_BUT_DENIED = "all_but_denied"  # everything but the deny list

_PUSHES = ("git push", "git -* push")  # `git -C <folder> push` too
_REWRITES = ("--force *", "-f *", "--mirror *", "--delete *", "-d *")
DENIED = (
    # Another user's rights.
    "sudo *",
    "doas *",
    "su *",
    # Rewriting or deleting what is on the remote. `--force-with-lease` is left.
    *(f"{push} {flag}" for push in _PUSHES for flag in _REWRITES),
    *(f"{push} * {flag}" for push in _PUSHES for flag in _REWRITES),
    *(f"{push} * +*" for push in _PUSHES),
    "gh repo delete *",
    "gh repo archive *",
    # Publishing a package, which cannot be taken back.
    "npm publish *",
    "pnpm publish *",
    "yarn publish *",
    "yarn npm publish *",
    "bun publish *",
    "cargo publish *",
    "uv publish *",
    "twine upload *",
    "gem push *",
    # The whole disk or home folder.
    "rm * /",
    "rm * ~",
    "rm * ~/",
    "rm * $HOME",
    "rm * $HOME/",
    "mkfs*",
    "diskutil erase*",
    "dd *of=/dev/*",
)


def pushes_to(branch: str) -> tuple[str, ...]:
    """The patterns of the pushes that name this branch as where they go, for a turn's deny list."""
    ends = (f"* {branch}", f"*:{branch}", f"* refs/heads/{branch}", f"*:refs/heads/{branch}")
    return tuple(f"{push} {end} *" for push in _PUSHES for end in ends)


SPECIAL = re.compile(r"([\\.+*?()|\[\]{}^$])")


def escaped(text: str) -> str:
    """The text as a regular expression matches it, for RE2 as well as JavaScript."""
    return SPECIAL.sub(r"\\\1", text)


def forms(pattern: str) -> list[str]:
    """A pattern of DENIED for a program that takes `*` patterns: also without the ` *` at its
    end, which not every program reads as optional after another `*`."""
    return list(dict.fromkeys([pattern, pattern.removesuffix(" *")]))


def expression(pattern: str, anything: str = ".*") -> str:
    """A pattern of DENIED as a regular expression of a whole command, not anchored."""
    bare = pattern.removesuffix(" *")
    found = anything.join(escaped(part) for part in bare.split("*"))
    return found if bare == pattern else f"{found}( {anything})?"


def json_expression(pattern: str) -> str:
    """A pattern of DENIED as Gemini CLI's `commandRegex` takes it: matched from the start of the
    command inside its JSON text, so the quote that closes the text ends it."""
    return expression(pattern, r'(\\.|[^"\\])*') + '"'


def json_literal(command: str) -> str:
    """The same for exactly this command."""
    return escaped(json.dumps(command, ensure_ascii=False)[1:-1]) + '"'


def parts(command: str) -> list[str]:
    """The command, and each command of a list or pipeline in it (outside quotes): the programs
    look at each by itself."""
    found, start, quote, at = [], 0, "", 0
    while at < len(command):
        char = command[at]
        if char == "\\" and quote != "'":
            at += 1
        elif quote:
            quote = "" if char == quote else quote
        elif char in "'\"":
            quote = char
        elif (
            char in ";|&\n"
            and command[max(0, at - 1)] not in "<>"
            and command[at + 1 : at + 2] != ">"
        ):
            found.append(command[start:at])
            start = at + 1
        at += 1
    found.append(command[start:])
    return list(dict.fromkeys([command, *(part.strip() for part in found if part.strip())]))
