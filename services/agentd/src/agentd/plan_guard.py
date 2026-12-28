"""PreToolUse hook: a planning agent's `ExitPlanMode` hands its plan over for review.

An agent spawned with `plan` runs its planning turns in Claude Code's plan mode
(`--permission-mode plan`, providers/claude.py). When it calls ExitPlanMode, the CLI runs
`<python> -I plan_guard.py <plans dir> <agent id> <record> || exit 2` with the call as JSON on
stdin. The guard always refuses the call (exit 2, stderr shown to the model): the agent stays
in plan mode and the review happens outside the session (plans.py).

- A plan without every section of SECTIONS (as `##` headings) is refused with the missing
  ones, so the agent completes it and calls ExitPlanMode again.
- A complete plan is written to `<plans dir>/<agent id>-plan-<n>.md` (a lead's workers share
  its task folder), with an untouched copy `<agent id>-plan-<n>.submitted.md` to compare the
  reviewer's edits with. Its path is written to <record>, a file the runner reads after the
  turn, and the agent is told to end its turn.

Fails closed: input that is not such a call, or a crash, refuses the call without recording
a plan. Standard library only, and no imports from the package: it runs as a script in
isolated mode.
"""

from __future__ import annotations

import json
import os
import re
import sys
from collections.abc import Sequence
from typing import Any

MATCHER = "ExitPlanMode"
SECTIONS = (
    "Goal and issue",
    "Questions and answers",
    "Team",
    "Contract changes",
    "Tests",
    "Risks and out of scope",
)
SUBMITTED = (
    "Submitted for review as {path}. End your turn now; the review arrives as your next message."
)


def headings(plan: str) -> set[str]:
    """The plan's `##` headings, lower case and without trailing `#`s or spaces."""
    found = re.findall(r"^##\s+(.+?)\s*#*\s*$", plan, flags=re.MULTILINE)
    return {heading.strip().lower() for heading in found}


def missing_sections(plan: str) -> list[str]:
    """The required sections the plan has no `##` heading for, in order."""
    have = headings(plan)
    return [section for section in SECTIONS if section.lower() not in have]


def numbered(plans_dir: str, agent_id: str) -> dict[int, str]:
    """The agent's plans in the folder, by number: `<agent id>-plan-<n>.md`."""
    found = {}
    if os.path.isdir(plans_dir):
        for name in os.listdir(plans_dir):
            match = re.fullmatch(re.escape(agent_id) + r"-plan-(\d+)\.md", name)
            if match:
                found[int(match.group(1))] = os.path.join(plans_dir, name)
    return found


def next_path(plans_dir: str, agent_id: str) -> str:
    """The agent's next plan file: n one more than its highest there."""
    n = max(numbered(plans_dir, agent_id), default=0) + 1
    return os.path.join(plans_dir, f"{agent_id}-plan-{n}.md")


def submit(call: Any, plans_dir: str, agent_id: str, record: str) -> str:
    """What the model is told; a complete plan is written and recorded first."""
    if not isinstance(call, dict) or call.get("hook_event_name") != "PreToolUse":
        return "Refused (plan review): not a PreToolUse call"
    if call.get("tool_name") != MATCHER:
        return f"Refused (plan review): unknown tool {call.get('tool_name')!r}"
    tool_input = call.get("tool_input")
    plan = tool_input.get("plan") if isinstance(tool_input, dict) else None
    if not isinstance(plan, str) or not plan.strip():
        return "Refused (plan review): ExitPlanMode came without a plan"
    missing = missing_sections(plan)
    if missing:
        wanted = ", ".join(f"## {section}" for section in missing)
        return (
            f"The plan is not complete. Add these sections, then call ExitPlanMode again: {wanted}"
        )
    return SUBMITTED.format(path=write(plan, plans_dir, agent_id, record))


def write(plan: str, plans_dir: str, agent_id: str, record: str) -> str:
    """Write a complete plan as the agent's next one, with its untouched copy, and its path to
    `record`; returns the path."""
    os.makedirs(plans_dir, exist_ok=True)
    path = next_path(plans_dir, agent_id)
    text = plan if plan.endswith("\n") else plan + "\n"
    for target in (path, path.removesuffix(".md") + ".submitted.md"):
        with open(target, "x", encoding="utf-8") as file:
            file.write(text)
    with open(record, "w", encoding="utf-8") as file:
        file.write(path)
    return path


def main(argv: Sequence[str]) -> int:
    try:
        if len(argv) != 3:
            raise ValueError("usage: plan_guard.py <plans dir> <agent id> <record>")
        message = submit(json.loads(sys.stdin.read()), *argv)
    except Exception as exc:  # fail closed  # noqa: BLE001
        message = f"Refused (plan review): the plan guard failed: {type(exc).__name__}: {exc}"
    print(message, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
