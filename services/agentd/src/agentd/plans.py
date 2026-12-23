"""Plan review: an agent spawned with `plan` writes a Markdown plan before it changes anything,
and its reviewer approves it, approves it with edits, or sends it back.

The agent's planning turns run in Claude Code's plan mode (agents.plan_state 'planning';
providers/claude.py). Its ExitPlanMode is held by plan_guard.py, which writes the plan to the
task folder, `<cwd>/.agents/tasks/<task>/plans/<agent id>-plan-<n>.md` (<task>: the lead's
id), and
tells the agent to end its turn. After that turn (runner.py, `submitted`) the agent waits in
'review', and its reviewer is asked:

- an agent with no lead above it (spawned by the owner or the top-level orchestrator): the
  owner, through a decision of kind 'plan' (decisions.py) with the options of CHOICES;
- a worker whose lead spawned it with `plan`: that lead, told in the worker's result, who
  answers with the MCP tool `review_plan`.

The answers (`prepare`):
- Approve: the agent leaves plan mode and starts a new session whose prompt names the plan
  file: execution starts fresh, from the plan.
- Approve with my edits: the same, after the reviewer has edited the plan file in place; the
  prompt carries the changes against the submitted copy (`…-plan-<n>.submitted.md`).
- Keep planning: the agent stays in plan mode, in its session, and gets the reviewer's
  comments, each quoting the plan line it is about (`> line`, then the comment).

Approved plans stay in the task folder. The IDE reads a plan decision's plan and its earlier
versions (`view`), and saves the owner's edits to it before Approve with my edits (`save`).
"""

from __future__ import annotations

import contextlib
import difflib
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

from . import decisions, plan_guard
from .decisions import Decision, Delivery
from .models import Agent
from .store import Store

PLANNING, REVIEW = "planning", "review"
KIND = "plan"
APPROVE, APPROVE_EDITED, KEEP_PLANNING = "Approve", "Approve with my edits", "Keep planning"
CHOICES = (APPROVE, APPROVE_EDITED, KEEP_PLANNING)
DIFF_CHARS = 6000
PLAN_CHARS = 200_000  # the owner's edited plan, saved from the IDE
OWNER = "the owner"
SUPERSEDED = "a newer plan was submitted"


def task_id(store: Store, agent: Agent) -> str:
    """Whose task folder the agent's plans go to: its lead's (reviewer's) or its own."""
    lead = reviewer(store, agent)
    return lead.id if lead else agent.id


def plans_dir(store: Store, agent: Agent) -> Path:
    """The task folder's plans directory, in the agent's working directory."""
    return Path(agent.cwd) / ".agents" / "tasks" / task_id(store, agent) / "plans"


def relative_plans_dir(store: Store, agent: Agent) -> str:
    """The same, as Claude Code's `plansDirectory` setting takes it."""
    return f"./.agents/tasks/{task_id(store, agent)}/plans"


def reviewer(store: Store, agent: Agent) -> Agent | None:
    """The lead that reviews the agent's plans; None: the owner. An agent's parent in a
    project is a lead (only leads spawn there); the top-level orchestrator has none."""
    parent = store.get_agent(agent.parent_id) if agent.parent_id else None
    return parent if parent is not None and parent.project is not None else None


def submitted_note(agent: Agent, path: str, lead: Agent | None) -> str:
    """The planning turn's result once its plan was submitted."""
    if lead is None:
        return f"Plan submitted for review: {path}. Waiting for the owner's decision."
    return (
        f"Plan submitted for review: {path}. Read it, then answer with review_plan("
        f'agent_id="{agent.id}", choice="{APPROVE}" | "{APPROVE_EDITED}" | "{KEEP_PLANNING}",'
        " comments=...). Edit the file first for an approval with edits; each comment for"
        " keep planning quotes its line as `> line`."
    )


def submitted(store: Store, agent: Agent, path: str) -> tuple[str, Decision | None]:
    """After a planning turn whose plan `path` plan_guard recorded: the agent waits for its
    review. Returns the turn's result text and, for the owner, the decision recorded."""
    store.set_plan_state(agent.id, REVIEW)
    decisions.withdraw_kind(store, agent.id, KIND, SUPERSEDED)
    lead = reviewer(store, agent)
    note = submitted_note(agent, path, lead)
    if lead is not None:
        return note, None
    name = agent.title or agent.name or agent.id
    decision = decisions.record(
        store,
        agent,
        f"Review the plan of {name}: {path}",
        list(CHOICES),
        None,
        kind=KIND,
        plan_path=path,
    )
    return note, decision


def parse(given: Any) -> tuple[str, str]:
    """(the choice of CHOICES, the comments): the first line names the choice, by number or
    name (any case); the lines after it are the comments. Raises ValueError."""
    if not isinstance(given, str) or not given.strip():
        raise ValueError(f"answer with one of: {', '.join(CHOICES)}")
    first, _, rest = given.strip().partition("\n")
    first = first.strip()
    names = {choice.lower(): choice for choice in CHOICES}
    if first.isdigit() and 1 <= int(first) <= len(CHOICES):
        choice = CHOICES[int(first) - 1]
    elif first.lower() in names:
        choice = names[first.lower()]
    else:
        raise ValueError(f"unknown choice {first!r}; answer with one of: {', '.join(CHOICES)}")
    return choice, rest.strip()


def comments(plan: str, text: str) -> list[tuple[str, str]]:
    """The reviewer's comments as (quoted plan line, comment). Each starts with the line it
    is about as `> line`, which must be a line of the plan. Raises ValueError."""
    lines = {line.strip() for line in plan.splitlines() if line.strip()}
    found: list[tuple[str, list[str]]] = []
    for line in text.splitlines():
        if line.startswith(">"):
            quote = line[1:].strip()
            if quote not in lines:
                raise ValueError(f"the plan has no line {quote!r}; quote it exactly")
            found.append((quote, []))
        elif line.strip() and not found:
            raise ValueError("start each comment with the plan line it is about, as `> line`")
        elif found:
            found[-1][1].append(line)
    if not found:
        raise ValueError(f"{KEEP_PLANNING} needs comments, each quoting its line as `> line`")
    result = []
    for quote, body in found:
        comment = "\n".join(body).strip()
        if not comment:
            raise ValueError(f"the comment on {quote!r} is empty")
        result.append((quote, comment))
    return result


def submitted_copy(path: Path) -> Path:
    return path.with_name(path.stem + ".submitted.md")


def edits(path: Path) -> str:
    """The reviewer's changes to the plan, as a unified diff against the submitted copy
    (cut at DIFF_CHARS); empty when there are none."""
    before = submitted_copy(path).read_text(encoding="utf-8").splitlines(keepends=True)
    after = path.read_text(encoding="utf-8").splitlines(keepends=True)
    diff = "".join(difflib.unified_diff(before, after, "submitted", "approved"))
    return diff if len(diff) <= DIFF_CHARS else diff[:DIFF_CHARS] + "\n[diff cut]\n"


def latest(store: Store, agent: Agent) -> Path:
    """The agent's last submitted plan. Raises ValueError when it has none."""
    folder = plans_dir(store, agent)
    found = plan_guard.numbered(str(folder), agent.id)
    if not found:
        raise ValueError(f"{agent.id} has no plan in {folder}")
    return Path(found[max(found)])


def heading(plan: str) -> str | None:
    """The plan's title: its first `# ` heading, without trailing `#`s; None without one."""
    found = re.search(r"^#\s+(.+?)\s*#*\s*$", plan, flags=re.MULTILINE)
    return found.group(1).strip() if found else None


def _plan_of(store: Store, decision_id: int) -> tuple[Decision, Path]:
    decision = decisions.get(store, decision_id)
    if decision is None or decision.kind != KIND or not decision.plan_path:
        raise ValueError(f"decision #{decision_id} has no plan")
    return decision, Path(decision.plan_path)


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise ValueError(f"the plan {path} cannot be read: {exc}") from None


def view(store: Store, decision_id: int) -> dict[str, Any]:
    """A plan decision's plan as the owner reviews it: the version it is about (`n`, its
    text as it is now, with the owner's edits, and the submitted copy's), and every version of
    the agent's plans in its folder, oldest first. Only an open decision's plan is
    `editable`. Raises ValueError."""
    decision, path = _plan_of(store, decision_id)
    text = _read(path)
    copy = submitted_copy(path)
    versions = []
    for n, found in sorted(plan_guard.numbered(str(path.parent), decision.agent_id).items()):
        with contextlib.suppress(ValueError):  # one that cannot be read is left out
            version = _read(Path(found))
            versions.append({"n": n, "path": found, "heading": heading(version), "text": version})
    number = next((v["n"] for v in versions if v["path"] == str(path)), None)
    return {
        "decision_id": decision.id,
        "agent_id": decision.agent_id,
        "path": str(path),
        "n": number,
        "heading": heading(text),
        "text": text,
        "submitted": _read(copy) if copy.exists() else None,
        "editable": decision.state == decisions.OPEN,
        "versions": versions,
    }


def save(store: Store, decision_id: int, text: Any) -> dict[str, Any]:
    """Write the owner's edits to the plan an open decision is about, before they answer
    Approve with my edits; returns the plan's view. Raises ValueError."""
    decision, path = _plan_of(store, decision_id)
    if decision.state != decisions.OPEN:
        raise ValueError(f"decision #{decision_id} is no longer open: its plan stays as it is")
    if not isinstance(text, str) or not text.strip():
        raise ValueError("the plan must be non-empty text")
    if len(text) > PLAN_CHARS:
        raise ValueError(f"the plan is too long ({len(text)} chars; at most {PLAN_CHARS})")
    if not path.exists():
        _read(path)  # says why
    path.write_text(text, encoding="utf-8")
    return view(store, decision_id)


def execute_message(path: Path, by: str, diff: str) -> str:
    edited = f", with {by}'s edits" if diff else ""
    text = (
        f"Your plan was approved by {by}{edited}. This is a new session: read the plan, "
        f"{path}, and carry it out. Link the plan from the PR description."
    )
    if diff:
        text += f"\n\nThe changes against the plan you submitted:\n\n{diff}"
    return text


def keep_planning_message(path: Path, by: str, notes: list[tuple[str, str]]) -> str:
    body = "\n\n".join(f"> {quote}\n{comment}" for quote, comment in notes)
    return (
        f"{by[:1].upper() + by[1:]} sent your plan ({path}) back: keep planning, then call "
        f"ExitPlanMode with the revised plan.\n\n{body}"
    )


def prepare(store: Store, agent: Agent, given: Any, by: str = OWNER) -> tuple[str, Delivery]:
    """Check an answer to the agent's plan review; returns (the answer as recorded, what to
    deliver). Nothing changes until the delivery is applied. Raises ValueError."""
    if agent.plan_state != REVIEW:
        raise ValueError(f"{agent.id} has no plan waiting for review")
    choice, text = parse(given)
    path = latest(store, agent)
    if choice == KEEP_PLANNING:
        notes = comments(path.read_text(encoding="utf-8"), text)
        message = keep_planning_message(path, by, notes)
        return f"{choice}\n{text}", _delivery(store, agent, message, PLANNING, agent.session_id)
    diff = edits(path)
    if choice == APPROVE_EDITED and not diff:
        raise ValueError(f"{path} is unchanged: edit it first, or choose {APPROVE}")
    if text:
        raise ValueError(f"{choice} takes no comments; send them with {KEEP_PLANNING}")
    return choice, _delivery(store, agent, execute_message(path, by, diff), None, None)


def _delivery(
    store: Store, agent: Agent, message: str, state: str | None, session: str | None
) -> Delivery:
    """Set the agent's plan state and session before its next turn is queued (that turn may
    start at once), and put them back if it could not be."""

    def apply() -> None:
        store.set_plan_state(agent.id, state)
        store.set_session(agent.id, session)

    def undo() -> None:
        store.set_plan_state(agent.id, agent.plan_state)
        store.set_session(agent.id, agent.session_id)

    return Delivery(message, apply, undo)


def review(store: Store, agent: Agent, given: Any, by: str, send: Callable[[str, str], int]) -> int:
    """A lead's answer to its worker's plan: deliver it with `send(agent_id, text)`; the
    run id. Raises ValueError."""
    _, delivery = prepare(store, agent, given, by)
    run_id = decisions.deliver(delivery, lambda: send(agent.id, delivery.message or ""))
    assert run_id is not None  # a plan's answer always has a message
    return run_id
