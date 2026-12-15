"""PreToolUse hook: an agent that shares its lead's worktree does not commit when the task's
workflow has the lead commit (`finish.commits: lead`, spec principle 6).

The Claude provider runs this guard before each Bash call as
`<python> -I commit_guard.py || exit 2` (providers/claude.py). The CLI passes the call as JSON
on stdin. Exit 0 hands the call on to the CLI's own permission checks; exit 2 refuses it and
shows stderr to the model.

A command is refused when one of its simple commands (split at `;`, `&`, `|`, newlines,
parentheses and backticks) runs `git` with the subcommand `commit`, after any of git's own
options. Fails closed: input that is not a Bash call with a command, or a crash, refuses the
call.

Not covered: a commit made without naming `git commit` in the command (a script, an alias,
`sh -c` with a quoted command); this is a guide rail for an agent told not to commit.

Standard library only, and no imports from the package: it runs as a script in isolated mode.
"""

from __future__ import annotations

import json
import re
import shlex
import sys
from typing import Any

MATCHER = "Bash"
REFUSED = (
    "Refused (workflow): the lead commits in this task (finish.commits: lead). Leave your"
    " changes uncommitted and tell your lead they are ready."
)
SEPARATORS = re.compile(r"[;&|()`\n]")
# git's options that take a value as the next word (`git -C dir commit`).
VALUE_OPTIONS = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"}


def commits(command: str) -> bool:
    """Whether the shell command runs `git commit`."""
    for part in SEPARATORS.split(command):
        try:
            words = shlex.split(part)
        except ValueError:  # unbalanced quotes: judged by its plain words
            words = part.split()
        while words and "=" in words[0] and not words[0].startswith("-"):
            words = words[1:]  # VAR=value before the command
        if not words or words[0].rsplit("/", 1)[-1] != "git":
            continue
        rest = words[1:]
        while rest and rest[0].startswith("-"):
            rest = rest[2:] if rest[0] in VALUE_OPTIONS else rest[1:]
        if rest and rest[0] == "commit":
            return True
    return False


def check(call: Any) -> str | None:
    """None to let the call through, else the reason it is refused."""
    if not isinstance(call, dict) or call.get("tool_name") != MATCHER:
        return "Refused (workflow): the commit guard got a call it does not know"
    command = (call.get("tool_input") or {}).get("command")
    if not isinstance(command, str):
        return "Refused (workflow): the commit guard got a Bash call without a command"
    return REFUSED if commits(command) else None


def main() -> int:
    try:
        reason = check(json.loads(sys.stdin.read()))
    except Exception as exc:  # fail closed
        reason = f"Refused (workflow): the commit guard failed ({type(exc).__name__})"
    if reason is None:
        return 0
    print(reason, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
