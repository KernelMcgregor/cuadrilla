"""PreToolUse hook: Claude Code's file-writing tools may change only the agent's owned paths.

A worker that shares its lead's worktree owns a set of paths in it (spawn_agent's
`owned_paths`, stored in agents.owned_paths). The Claude provider runs this guard before each
Write, Edit, MultiEdit and NotebookEdit call as
`<python> -I ownership_guard.py [--plans <dir>] <root> <owned>... || exit 2`
(providers/claude.py), with the agent's working directory as <root> and its owned paths
relative to it. The CLI passes the call as JSON on stdin. Exit 0 hands the call on to the
CLI's own permission checks; exit 2 refuses it and shows stderr to the model.

On a planning turn, `--plans` names the task's plans directory (plans.py): Claude Code in
plan mode writes its plan to a file of its own there before it calls ExitPlanMode, and fills
the call's plan from that file. A `.md` file directly in it may be written too, except the
plan guard's records (`<agent id>-plan-<n>.md` and its `.submitted.md`), which no agent may
change.

Fails closed, as memory_guard.py does: input that is not such a call, a tool it does not
know, a path that is not plain and absolute, a hard link, or a crash refuses the write; the
`|| exit 2` covers an interpreter that does not even start. Symbolic links and `..` are
resolved before the target is placed, so neither leads out of an owned path.

Not covered: Bash and other tools that write files without naming them; the hook only sees
the file-writing tools.

Standard library only, and no imports from the package: it runs as a script in isolated mode.
"""

from __future__ import annotations

import json
import os
import re
import sys
from collections.abc import Sequence
from typing import Any

# Tool name -> the input field naming the file it writes.
PATH_FIELDS = {
    "Write": "file_path",
    "Edit": "file_path",
    "MultiEdit": "file_path",
    "NotebookEdit": "notebook_path",
}
MATCHER = "|".join(PATH_FIELDS)
# plan_guard.py's files: a submitted plan and its untouched copy.
PLAN_RECORD = re.compile(r".+-plan-\d+(\.submitted)?\.md")


def check_owned(paths: Sequence[str]) -> list[str]:
    """The owned paths as stored: relative, inside the working directory, without
    duplicates. Raises ValueError on one that is not."""
    clean: list[str] = []
    for path in paths:
        text = path.strip()
        if not text or "\0" in text:
            raise ValueError(f"owned path {path!r} is empty or unusable")
        if os.path.isabs(text) or text.startswith("~"):
            raise ValueError(f"owned path {path!r} must be relative to the working directory")
        normal = os.path.normpath(text)
        if normal == ".." or normal.startswith(".." + os.sep):
            raise ValueError(f"owned path {path!r} leads out of the working directory")
        if normal == ".":
            raise ValueError(f"owned path {path!r} is the whole working directory")
        if text not in clean:
            clean.append(text)
    if not clean:
        raise ValueError("owned paths: name at least one path")
    return clean


def outside(paths: Sequence[str], within: Sequence[str]) -> list[str]:
    """The checked `paths` that do not lie inside one of the checked `within`, compared as
    written (normalized); the guard resolves links when a tool writes."""
    roots = [os.path.normpath(root) for root in within]
    return [
        path
        for path in paths
        if not any(
            (normal := os.path.normpath(path)) == root or normal.startswith(root + os.sep)
            for root in roots
        )
    ]


def plan_file(resolved: str, plans: str) -> bool:
    """Whether `resolved` (a real path) is a plan file Claude Code may write in `plans`, the
    plans directory: a `.md` file directly in it that is not one of plan_guard's records."""
    if not os.path.isabs(plans):
        raise ValueError(f"the plans directory {plans!r} is not an absolute path")
    name = os.path.basename(resolved)
    return (
        os.path.dirname(resolved) == os.path.realpath(plans)
        and name.endswith(".md")
        and not PLAN_RECORD.fullmatch(name)
    )


def refusal(call: Any, root: str, owned: Sequence[str], plans: str | None = None) -> str | None:
    """Why this tool call must not run, or None when it writes inside an owned path, or
    writes a plan file in `plans`, the plans directory of a planning turn."""
    if not isinstance(call, dict) or call.get("hook_event_name") != "PreToolUse":
        return "not a PreToolUse call"
    tool = call.get("tool_name")
    if tool not in PATH_FIELDS:
        return f"unknown tool {tool!r}"
    tool_input = call.get("tool_input")
    target = tool_input.get(PATH_FIELDS[tool]) if isinstance(tool_input, dict) else None
    if not isinstance(target, str) or "\0" in target:
        return f"{tool} names no usable file path"
    # The CLI trims whitespace and expands `~`; only plain absolute paths map with certainty.
    if target != target.strip() or not os.path.isabs(target):
        return f"{tool} needs a plain absolute path, not {target!r}"
    if not os.path.isabs(root):
        return f"the working directory {root!r} is not an absolute path"
    owned = check_owned(owned)
    resolved = os.path.realpath(target)  # `..`, and symlinks along the way, resolved
    where = f"{tool} may only change your owned paths ({', '.join(owned)}) in {root}"
    for path in owned:
        allowed = os.path.realpath(os.path.join(root, path))
        if resolved == allowed or os.path.commonpath([allowed, resolved]) == allowed:
            break
    else:
        if plans is None or not plan_file(resolved, plans):
            return f"{where}; {target} is outside them. Ask your lead to make this change"
    if os.path.isfile(resolved) and os.stat(resolved).st_nlink > 1:
        return f"{where}; {target} is a hard link to a file that may lie outside them"
    return None


def main(argv: Sequence[str]) -> int:
    try:
        plans = None
        if argv[:1] == ["--plans"]:
            plans, argv = argv[1], argv[2:]
        if len(argv) < 2:
            raise ValueError("usage: ownership_guard.py [--plans <dir>] <root> <owned path>...")
        reason = refusal(json.loads(sys.stdin.read()), argv[0], argv[1:], plans)
    except Exception as exc:  # fail closed  # noqa: BLE001
        reason = f"the ownership guard failed: {type(exc).__name__}: {exc}"
    if reason is None:
        return 0
    print(f"Refused (file ownership): {reason}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
