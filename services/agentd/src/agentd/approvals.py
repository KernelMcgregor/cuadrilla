"""The owner's approval for what a chat's profile does not let its agents do by themselves
(ADR 0028). Agents run with nobody at the terminal, so a turn whose program would ask stops, and
a decision of kind KIND asks in the Inbox instead.

What the owner allows is allowed in that chat: the same command, file or page, for each of its
agents. For OpenCode and Gemini CLI, which look at each command of a list by itself, that
includes each part of it. The deny list (permissions.py) is never asked about: the program refuses it by itself.
Overnight mode answers DENY, so it never raises what agents may do.

`level` is what an agent may do: its chat's profile (automation.py), read once per step of a
workflow (table `step_permissions`), and once per turn outside one.
"""

from __future__ import annotations

import re
from typing import Any

from . import automation, decisions, permissions, step_runs
from .models import Agent, Ask
from .redact import redact
from .store import Store, chat_of, subtree_sql

KIND = decisions.PERMISSION
ALLOW = "Allow it in this chat"
DENY = "Don't allow it"
BRIEF = 500  # characters of a request in the turn's own answer; the card has all of it
WORDS = {
    "command": "run this command",
    "file_path": "change this file",
    "notebook_path": "change this file",
    "url": "open this page",
}


def _chat(store: Store, agent: Agent) -> str:
    with store.connection() as conn:
        found = chat_of(conn, agent.id)
    return found["chat"] if found else agent.id


def _step(store: Store, agent: Agent) -> step_runs.StepRun | None:
    """The workflow step the agent works in: the one it leads, or an agent above it does."""
    above: Agent | None = agent
    seen: set[str] = set()
    while above is not None and above.id not in seen and above.project == agent.project:
        if led := step_runs.led_by(store, above.id):
            return led[1]
        seen.add(above.id)
        above = store.get_agent(above.parent_id) if above.parent_id else None
    return None


def level(store: Store, agent: Agent) -> str:
    """What the agent may do without asking, a value of automation.PERMISSIONS."""
    step = _step(store, agent)
    found = automation.resolve(store, agent.project, _chat(store, agent))
    value = found.value(automation.PERMISSIONS)
    if step is None:
        return value
    with store.transaction() as conn:  # the first turn of the step decides; Retry starts it anew
        key = (step.id, step.started_at)
        conn.execute(
            "INSERT OR IGNORE INTO step_permissions (step_run, started_at, level) VALUES (?, ?, ?)",
            (*key, value),
        )
        row = conn.execute(
            "SELECT level FROM step_permissions WHERE step_run = ? AND started_at = ?", key
        ).fetchone()
    known = automation.CHOICES[automation.PERMISSIONS]
    return row["level"] if row["level"] in known else permissions.EDIT  # a newer version's


def allowed(store: Store, agent: Agent) -> set[Ask]:
    """What the owner allowed in the agent's chat."""
    with store.connection() as conn:
        rows = conn.execute(
            f"{subtree_sql()} SELECT * FROM decisions WHERE kind = ? AND state = ? AND answer = ?"
            " AND answered_by IS NULL AND project IS ? AND agent_id IN (SELECT id FROM tree)",
            (_chat(store, agent), KIND, decisions.ANSWERED, ALLOW, agent.project),
        ).fetchall()
    return {_asked(decisions.Decision.from_row(row)) for row in rows}


def _asked(decision: decisions.Decision) -> Ask:
    request = decision.candidate or {}
    command = bool(request.get("command"))
    return Ask(str(request.get("tool")), str(request.get("what")), command)


def words(ask: Ask) -> str:
    """What the agent would do, as the card asks it: in full, as that is what gets allowed."""
    given = ask.input if isinstance(ask.input, dict) else {}
    doing = next((said for key, said in WORDS.items() if given.get(key) == ask.what), None)
    return f"May it {doing or f'use {ask.tool}'}?\n{_code(redact(ask.what))}"


def _code(text: str) -> str:
    """The text as a block of code: a card's question is drawn as Markdown, which would hide
    characters of a command. The fence is longer than any run of backticks in it."""
    longest = max((len(run) for run in re.findall("`+", text)), default=0)
    fence = "`" * max(3, longest + 1)
    return f"{fence}\n{text}\n{fence}"


def ask(store: Store, agent: Agent, request: Ask) -> decisions.Decision:
    """The open decision that asks the owner: the agent's own for the same request, else a new
    one."""
    for each in decisions.asked_by(store, agent.id):
        if each.kind == KIND and each.state == decisions.OPEN and _asked(each) == request:
            return each
    return decisions.record_card(
        store,
        agent,
        [decisions.item(words(request), [ALLOW, DENY], None)],
        KIND,
        candidate={"tool": request.tool, "what": request.what, "command": request.command},
    )


def stopped(decision: decisions.Decision) -> str:
    """The answer of a turn that stopped to ask, for its lead and its chat."""
    what = redact(_asked(decision).what)
    what = what if len(what) <= BRIEF else f"{what[:BRIEF]}…"
    asked = decision.question.partition("\n")[0]
    return (
        f"Stopped to ask the owner (decision #{decision.id}): {asked}\n{_code(what)}\n"
        "Nothing of it was done. The agent goes on once the owner has answered."
    )


def prepare(
    decision: decisions.Decision, given: Any, overnight: bool = False
) -> tuple[str, decisions.Delivery]:
    """The owner's answer (decisions.answer's `prepare`): ALLOW or DENY, by its number or its
    words. Any other text refuses too, and tells the agent what to do instead.
    `overnight`: overnight mode answers. Raises ValueError."""
    chosen = decisions.choose(decision.options, given)
    about = f"Decision #{decision.id} — {decision.question}\n"
    if chosen == ALLOW:
        said = "The owner allows it in this chat. Do it now, exactly as you asked, and go on."
    else:
        said = "The owner does not allow it. Go on without it, and do not try it another way."
        if overnight:
            said = f"Overnight mode answered for the owner. {said}"
        if chosen != DENY:
            said += f"\nThe owner says: {chosen}"
    return chosen, decisions.Delivery(about + said)
