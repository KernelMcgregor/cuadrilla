"""PreToolUse hook on commits: refuses those of an agent that may not commit, and warns the
others of a subject that is too long.

**Refusing.** An agent that shares its lead's worktree does not commit when the task's workflow
has the lead commit (`finish.commits: lead`, spec principle 6).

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

**Warning.** Run with `--subjects`, for an agent that may commit, it refuses nothing: when a
commit's subject is longer than SUBJECT characters, the model reads so beside the command's
result, as the hook's `additionalContext`. The subject is read from the command: `-m` or `--message`,
also from a heredoc, and `-F -` with one. A message from anywhere else (a file, a variable) is
not checked, and a failure here says nothing.

Standard library only, and no imports from the package: it runs as a script in isolated mode.
"""

from __future__ import annotations

import json
import re
import shlex
import sys
from collections.abc import Sequence
from typing import Any

MATCHER = "Bash"
REFUSED = (
    "Refused (workflow): the lead commits in this task (finish.commits: lead). Leave your"
    " changes uncommitted and tell your lead they are ready."
)
SEPARATORS = re.compile(r"[;&|()`\n]")
SUBJECTS = "--subjects"
SUBJECT = 72  # characters of a commit's subject
# git's options that take a value as the next word (`git -C dir commit`).
VALUE_OPTIONS = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"}


# Of `git commit`: the short options that take a value, attached or as the next word, and those
# whose value is only ever attached.
SHORT_VALUES, SHORT_ATTACHED = "mFCct", "uS"
# `<<'EOF'`, the rest of its line, the text, and the line that ends it.
HEREDOC = re.compile(
    r"(?<!<)<<-?[ \t]*(['\"]?)(\w+)\1([^\n]*)\n(.*?)^\t*\2[ \t]*$", re.DOTALL | re.MULTILINE
)
CAT_HEREDOC = re.compile(r"\$\(\s*cat\s*<<\0(\d+)\0\s*\)")


def _commit_arguments(words: list[str]) -> list[str] | None:
    """What a simple command passes to `git commit`; None when it is another command."""
    while words and "=" in words[0] and not words[0].startswith("-"):
        words = words[1:]  # VAR=value before the command
    if not words or words[0].rsplit("/", 1)[-1] != "git":
        return None
    rest = words[1:]
    while rest and rest[0].startswith("-"):
        rest = rest[2:] if rest[0] in VALUE_OPTIONS else rest[1:]
    return rest[1:] if rest and rest[0] == "commit" else None


def commits(command: str) -> bool:
    """Whether the shell command runs `git commit`."""
    for part in SEPARATORS.split(command):
        try:
            words = shlex.split(part)
        except ValueError:  # unbalanced quotes: judged by its plain words
            words = part.split()
        if _commit_arguments(words) is not None:
            return True
    return False


def _simple_commands(command: str) -> list[list[str]]:
    """The words of each simple command. Raises ValueError for quotes that do not close."""
    lexer = shlex.shlex(command, posix=True, punctuation_chars="();|&\n")
    lexer.whitespace, lexer.whitespace_split, lexer.commenters = " \t\r", True, ""
    found: list[list[str]] = [[]]
    for word in lexer:
        if word and set(word) <= set("();|&\n"):
            found.append([])
        else:
            found[-1].append(word)
    return found


def _message(arguments: list[str]) -> str | None:
    """The first message among the arguments of `git commit`, or the mark of the heredoc it
    reads; None when they give none."""
    heredoc = next((word[2:] for word in arguments if word.startswith("<<\0")), None)
    words = iter(arguments)
    for word in words:
        option, value = "", None
        if word == "--":
            return None
        if word.startswith("--"):
            option, equals, attached = word.partition("=")
            if option in ("--message", "--file"):
                value = attached if equals else next(words, None)
        elif word.startswith("-"):
            for at, letter in enumerate(word[1:], start=2):
                if letter in SHORT_VALUES:
                    option, value = f"-{letter}", word[at:] or next(words, None)
                if letter in SHORT_VALUES + SHORT_ATTACHED:
                    break
        if option in ("-m", "--message"):
            return value
        if option in ("-F", "--file"):
            return heredoc if value == "-" else None
    return None


def subjects(command: str) -> list[str]:
    """The subjects of the commits the shell command makes, those it says itself. As git reads
    one: the lines up to the first blank one, joined."""
    texts: list[str] = []

    def mark(match: re.Match[str]) -> str:
        texts.append(match[4])
        return f"<<\0{len(texts) - 1}\0{match[3]}\n"

    try:
        marked = HEREDOC.sub(mark, command)
        parts = _simple_commands(marked.replace("\\\n", " "))  # a line that goes on in the next
    except ValueError:
        return []
    found = []
    for words in parts:
        arguments = _commit_arguments(words)
        message = _message(arguments) if arguments is not None else None
        if message is None:
            continue
        if message.startswith("\0"):
            message = texts[int(message.strip("\0"))]
        else:
            message = CAT_HEREDOC.sub(lambda match: texts[int(match[1])], message)
        first = re.split(r"\n[ \t]*\n", message.strip(), maxsplit=1)[0]
        if first and "$(" not in first:
            found.append(" ".join(line.strip() for line in first.splitlines()))
    return found


def warning(call: Any) -> str | None:
    """What to tell the model of a commit whose subject is too long; None: nothing."""
    if not isinstance(call, dict) or call.get("tool_name") != MATCHER:
        return None
    command = (call.get("tool_input") or {}).get("command")
    if not isinstance(command, str):
        return None
    longest = max(map(len, subjects(command)), default=0)
    if longest <= SUBJECT:
        return None
    return (
        f"The subject of this commit has {longest} characters, more than {SUBJECT}. Git takes"
        " every line up to the first blank one as the subject. Keep it to one short line in the"
        " imperative, then a blank line, then a body that says why. If the commit was made and"
        " is not pushed, reword it now with `git commit --amend`."
    )


def check(call: Any) -> str | None:
    """None to let the call through, else the reason it is refused."""
    if not isinstance(call, dict) or call.get("tool_name") != MATCHER:
        return "Refused (workflow): the commit guard got a call it does not know"
    command = (call.get("tool_input") or {}).get("command")
    if not isinstance(command, str):
        return "Refused (workflow): the commit guard got a Bash call without a command"
    return REFUSED if commits(command) else None


def warn() -> int:
    """`--subjects`: never stops a command, whatever happens."""
    try:
        text = warning(json.loads(sys.stdin.read()))
    except Exception:
        return 0
    if text is not None:
        said = {"hookEventName": "PreToolUse", "additionalContext": text}
        print(json.dumps({"hookSpecificOutput": said}))
    return 0


def main(arguments: Sequence[str] = ()) -> int:
    if SUBJECTS in arguments:
        return warn()
    try:
        reason = check(json.loads(sys.stdin.read()))
    except Exception as exc:  # fail closed
        reason = f"Refused (workflow): the commit guard failed ({type(exc).__name__})"
    if reason is None:
        return 0
    print(reason, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
