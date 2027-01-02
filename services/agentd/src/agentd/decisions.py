"""Decisions the owner is asked for: one list across projects instead of questions buried in
conversations.

The orchestrator and the leads record one with the MCP tool `request_decision` (table
`decisions`); it stays `open` until the owner answers it (dashboard, `cuadrilla decide`), or the
agent, the top-level orchestrator or the project's lead withdraws it (`withdraw_decision`),
or the agent is removed. Removing a project deletes its decisions, open and closed. The
answer reaches the agent as an ordinary user message (Orchestrator.send, sender None):

    Decision #12 — <question>
    Answer: <answer>

A question card holds up to MAX_QUESTIONS questions (Decision.questions), answered together
with one answer per question and delivered as one message, each answer under its question.
A question the owner answered before in the project is not asked again (`ask`), nor one that
an active memory entry of the project's locations has as its `source`: an answer the owner
confirmed for memory (core/memories.propose_answers).

A message to an archived agent restores it, as any message does. Recording one shows a
desktop notification (desktop.py).

A decision of kind 'plan' asks the owner to review an agent's plan (plans.py): its answer is
checked and delivered by plans.prepare, passed to `answer` as `prepare`. One of kind 'memory'
asks where a memory candidate goes (Decision.candidate; core/memories.py), and its answer
writes it. One of kind 'permission' asks for what the chat's profile does not allow
(approvals.py), and one of kind 'quick_action' before cuadrilla changes branches or pull requests
for a lead (core/quick_actions.py), or of kind 'issue_action' before it files or changes an issue
(core/issue_actions.py), and one of kind 'outside_change' before an agent changes something in a
service (outside_changes.py). One of kind 'connection' asks to sign in to a service again
(core/connections.py).
"""

from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from typing import Any

from . import desktop, memory
from .models import Agent
from .store import Store, now
from .textfmt import fit_line

OPEN, ANSWERED, WITHDRAWN = "open", "answered", "withdrawn"
PERMISSION = "permission"  # the kind of a request for approval (approvals.py)
QUICK_ACTION = "quick_action"  # the kind of a quick action's card (core/quick_actions.py)
ISSUE_ACTION = "issue_action"  # the kind of an issue's card (core/issue_actions.py)
ACTIONS = (QUICK_ACTION, ISSUE_ACTION)  # what cuadrilla does once the owner confirms it
OUTSIDE_CHANGE = "outside_change"  # the kind of a change outside the code (outside_changes.py)
QUESTION_CHARS = 500
OPTION_CHARS = 100
MAX_OPTIONS = 6
RECOMMENDATION_CHARS = 1000
ANSWER_CHARS = 4000
MAX_QUESTIONS = 6  # in one decision (a question card)
FIELDS = ("question", "options", "recommendation")  # of each question of a card
REMOVED = "the agent was removed"
CARDS = (*ACTIONS, OUTSIDE_CHANGE)  # the app draws their `candidate`


@dataclass
class Decision:
    id: int
    agent_id: str
    project: str | None
    question: str
    options: list[str] = field(default_factory=list)
    recommendation: str | None = None
    state: str = OPEN
    answer: str | None = None
    created_at: str = ""
    closed_at: str | None = None
    run_id: int | None = None
    note: str | None = None
    # 'plan': a plan review (plans.py); 'memory'; 'step'; 'permission' (approvals.py);
    # 'quick_action'; 'issue_action'; 'outside_change'; 'connection'; None: a question.
    kind: str | None = None
    plan_path: str | None = None
    # Every question (a card of one for a single question), each {question, options,
    # recommendation}; and once answered, one answer per question.
    questions: list[dict[str, Any]] = field(default_factory=list)
    answers: list[str] = field(default_factory=list)
    for_message: int | None = None  # the team message a lead forwarded (its sender is told)
    # kind 'memory': the entry proposed (memories); kind 'permission': the request (approvals);
    # kinds 'quick_action' and 'issue_action': the card (core/quick_actions.py, issue_actions.py),
    # as of 'outside_change'; kind 'connection': {"server"}.
    candidate: dict[str, Any] | None = None
    answered_by: str | None = None  # 'overnight': overnight mode answered (overnight.py)

    @classmethod
    def from_row(cls, row: sqlite3.Row) -> Decision:
        data = dict(row)
        data["options"] = json.loads(data.get("options") or "[]")
        data["questions"] = json.loads(data.get("questions") or "null") or [
            item(data["question"], data["options"], data.get("recommendation"))
        ]
        given = json.loads(data.get("answers") or "null")
        data["answers"] = given or ([data["answer"]] if data.get("answer") is not None else [])
        data["candidate"] = json.loads(data.get("candidate") or "null")
        names = cls.__dataclass_fields__
        return cls(**{key: value for key, value in data.items() if key in names})

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        if self.kind == PERMISSION:  # its question shows it, without its secrets
            data["candidate"] = None
        elif self.kind in CARDS and self.candidate:  # without what it is done from
            data["candidate"] = {
                key: value
                for key, value in self.candidate.items()
                if key not in ("request", "asked", "seen", "call", "seal")
            }
        return data


def _text(value: Any, what: str, limit: int, required: bool = True) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ValueError(f"{what} must be a string")
    value = value.strip()
    if required and not value:
        raise ValueError(f"{what} must not be empty")
    if len(value) > limit:
        raise ValueError(f"{what} is too long ({len(value)} chars; at most {limit})")
    return value


def check(question: Any, options: Any, recommendation: Any) -> tuple[str, list[str], str | None]:
    """A decision request as stored. Raises ValueError."""
    question = _text(question, "question", QUESTION_CHARS)
    if options is None:
        options = []
    if not isinstance(options, list):
        raise ValueError("options must be a list of short strings")
    if len(options) > MAX_OPTIONS:
        raise ValueError(f"at most {MAX_OPTIONS} options")
    cleaned = [_text(option, f"option {n}", OPTION_CHARS) for n, option in enumerate(options, 1)]
    if len(set(cleaned)) < len(cleaned):
        raise ValueError("options must differ from each other")
    return (
        question,
        cleaned,
        _text(recommendation, "recommendation", RECOMMENDATION_CHARS, False) or None,
    )


def fence(text: str) -> str:
    """The fence of a Markdown code block with the text: longer than any run of backticks in it, so
    that all of it shows."""
    return "`" * max(3, 1 + max((len(run) for run in re.findall("`+", text)), default=0))


def item(question: str, options: list[str], recommendation: str | None) -> dict[str, Any]:
    """One question of a card, as Decision.questions holds it."""
    return {"question": question, "options": options, "recommendation": recommendation}


def check_card(questions: Any) -> list[dict[str, Any]]:
    """The questions of a card as stored (`item`s), each checked as `check` does, at most
    MAX_QUESTIONS and none asked twice (same_question). Raises ValueError; for a card of
    several questions, the message names the question."""
    if not isinstance(questions, list) or not questions:
        raise ValueError("questions must be a list of at least one question")
    if len(questions) > MAX_QUESTIONS:
        raise ValueError(f"at most {MAX_QUESTIONS} questions in one decision")
    several = len(questions) > 1
    checked: list[dict[str, Any]] = []
    for n, given in enumerate(questions, 1):
        if not isinstance(given, dict):
            raise ValueError(f"question {n} must be an object: {', '.join(FIELDS)}")
        extra = sorted(set(given) - set(FIELDS))
        if extra:
            raise ValueError(f"question {n}: unknown field '{extra[0]}' (use: {', '.join(FIELDS)})")
        try:
            question = item(*check(*(given.get(name) for name in FIELDS)))
        except ValueError as exc:
            raise ValueError(f"question {n}: {exc}" if several else str(exc)) from None
        wanted = same_question(question["question"])
        again = next(
            (m for m, each in enumerate(checked, 1) if same_question(each["question"]) == wanted),
            None,
        )
        if again is not None:
            raise ValueError(f"question {n} asks question {again} again")
        checked.append(question)
    return checked


def record(
    store: Store,
    agent: Agent,
    question: Any,
    options: Any,
    recommendation: Any,
    *,
    kind: str | None = None,
    plan_path: str | None = None,
    candidate: dict[str, Any] | None = None,
) -> Decision:
    """Record an open decision of one question for the agent and its project, and say so on
    the desktop. Raises ValueError."""
    return record_card(
        store,
        agent,
        [item(*check(question, options, recommendation))],
        kind,
        plan_path,
        candidate=candidate,
    )


def record_card(
    store: Store,
    agent: Agent,
    questions: list[dict[str, Any]],
    kind: str | None = None,
    plan_path: str | None = None,
    for_message: int | None = None,
    candidate: dict[str, Any] | None = None,
) -> Decision:
    """Record an open decision of the questions (as check_card returns them), and say so on
    the desktop. The first question also goes where older code reads it. `for_message`: the
    team message it forwards (checked by the caller); `candidate`: a memory candidate."""
    with store.connection() as conn:
        decision_id = insert(
            conn, agent, questions, kind, plan_path, for_message=for_message, candidate=candidate
        )
    return announce(store, decision_id)


def insert(
    conn: sqlite3.Connection,
    agent: Agent,
    questions: list[dict[str, Any]],
    kind: str | None = None,
    plan_path: str | None = None,
    for_message: int | None = None,
    candidate: dict[str, Any] | None = None,
) -> int:
    """record_card on `conn`, without saying so: `announce` does, once it is committed."""
    first = questions[0]
    cursor = conn.execute(
        "INSERT INTO decisions (agent_id, project, question, options, recommendation,"
        " state, created_at, kind, plan_path, questions, for_message, candidate)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            agent.id,
            agent.project,
            first["question"],
            json.dumps(first["options"]),
            first["recommendation"],
            OPEN,
            now(),
            kind,
            plan_path,
            json.dumps(questions) if len(questions) > 1 else None,
            for_message,
            json.dumps(candidate) if candidate is not None else None,
        ),
    )
    decision_id = cursor.lastrowid
    assert decision_id is not None
    return decision_id


def announce(store: Store, decision_id: int) -> Decision:
    """Say on the desktop that the new decision waits; the decision."""
    decision = get(store, decision_id)
    assert decision is not None
    where = decision.project or desktop.display_name(store, decision.agent_id)
    several = len(decision.questions)
    more = f" (and {several - 1} more)" if several > 1 else ""
    # These have what they are about below their first line, however long that is.
    asked = decision.question
    asked = asked.partition("\n")[0] if decision.kind in (PERMISSION, *CARDS) else asked
    text = f"Decision needed ({where}): {asked}{more}"
    desktop.show(store, text, decision.agent_id, decision.id)
    return decision


def redraw(
    store: Store, decision_id: int, question: str, options: list[str], candidate: dict[str, Any]
) -> bool:
    """Change what an open decision of one question asks; False when it is not open."""
    with store.connection() as conn:
        return (
            conn.execute(
                "UPDATE decisions SET question = ?, options = ?, candidate = ?"
                " WHERE id = ? AND state = ?",
                (question, json.dumps(options), json.dumps(candidate), decision_id, OPEN),
            ).rowcount
            == 1
        )


def keep_outcome(store: Store, decision_id: int, candidate: dict[str, Any]) -> None:
    """Keep with a confirmed card what came of it."""
    with store.connection() as conn:
        conn.execute(
            "UPDATE decisions SET candidate = ? WHERE id = ?", (json.dumps(candidate), decision_id)
        )


def get(store: Store, decision_id: int) -> Decision | None:
    with store.connection() as conn:
        row = conn.execute("SELECT * FROM decisions WHERE id = ?", (decision_id,)).fetchone()
    return Decision.from_row(row) if row else None


def listing(store: Store, closed: bool = False) -> list[Decision]:
    """Open decisions, oldest first; with `closed` all of them."""
    query = "SELECT * FROM decisions" + ("" if closed else " WHERE state = ?") + " ORDER BY id"
    with store.connection() as conn:
        rows = conn.execute(query, () if closed else (OPEN,)).fetchall()
    return [Decision.from_row(row) for row in rows]


def asked_by(store: Store, agent_id: str) -> list[Decision]:
    """The decisions the agent asked for, open and closed, oldest first."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM decisions WHERE agent_id = ? ORDER BY id", (agent_id,)
        ).fetchall()
    return [Decision.from_row(row) for row in rows]


def same_question(question: str) -> str:
    """The question as compared with earlier ones: case, spacing and its closing punctuation
    do not count."""
    return " ".join(question.casefold().split()).rstrip("?.! ")


@dataclass(frozen=True)
class Earlier:
    """A question the owner answered: the decision it was asked in (None: not known), the
    question, the answer; and when memory holds it, the entry (`project memory
    answers.md#port`)."""

    decision: int | None
    question: str
    answer: str
    memory: str | None = None


def answered_questions(store: Store, project: str) -> list[Earlier]:
    """The project's questions the owner answered (not plan reviews, nor overnight mode's
    guesses), newest decision first, a card's in its order."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM decisions WHERE project = ? AND state = ? AND kind IS NULL"
            " AND answered_by IS NULL ORDER BY id DESC",
            (project, ANSWERED),
        ).fetchall()
    return [
        Earlier(decision.id, asked["question"], answer)
        for decision in map(Decision.from_row, rows)
        for asked, answer in zip(decision.questions, decision.answers, strict=False)
    ]


def earlier_answer(store: Store, project: str | None, question: str) -> Earlier | None:
    """The latest answer of the project to the same question (same_question), else an active
    memory entry of the project's locations (private, project, then user) whose source is
    that question; None outside a project, whose questions are not compared."""
    if project is None:
        return None
    wanted = same_question(question)
    return next(
        (
            each
            for each in answered_questions(store, project)
            if same_question(each.question) == wanted
        ),
        None,
    ) or remembered_answer(store, project, wanted)


ORIGIN_DECISION = re.compile(r"\bdecision #(\d+)")


def remembered_answer(store: Store, project: str, wanted: str) -> Earlier | None:
    """The active memory entry whose source is the question `wanted` (as same_question
    gives it); memory that cannot be read counts as none."""
    known = store.get_project(project)
    if known is None:
        return None
    for scope in (memory.Scope.PRIVATE, memory.Scope.PROJECT, memory.Scope.USER):
        try:
            entries = memory.active(scope, known.path)
        except OSError, ValueError:
            continue
        for entry in entries:
            if same_question(entry.source) == wanted:
                number = ORIGIN_DECISION.search(entry.origin)
                return Earlier(
                    int(number.group(1)) if number else None,
                    entry.source,
                    entry.body,
                    f"{scope} memory {entry.file}#{entry.id}",
                )
    return None


@dataclass
class Asked:
    """What `ask` did: the decision it recorded (None: every question had been answered),
    and the earlier answers to the questions it left out."""

    decision: Decision | None
    earlier: list[Earlier]


def ask(store: Store, agent: Agent, questions: Any, for_message: int | None = None) -> Asked:
    """Record an open decision of the questions (check_card) that the owner has not answered
    before in the agent's project; the others come back with their earlier answers.
    `for_message`: the team message the agent forwards (record_card). Raises ValueError."""
    checked = check_card(questions)
    earlier, left = [], []
    for question in checked:
        found = earlier_answer(store, agent.project, question["question"])
        if found is None:
            left.append(question)
        else:
            earlier.append(found)
    recorded = record_card(store, agent, left, for_message=for_message) if left else None
    return Asked(recorded, earlier)


EARLIER_ANSWERS = 10  # the project's answered questions a lead's system prompt lists
EARLIER_LINE = 200  # characters per listed answer


def earlier_answers(store: Store, project: str | None) -> str:
    """The section of a lead's system prompt that lists the project's latest answered
    questions, newest first (after its `## Workflow` section); "" when there are none."""
    answered = answered_questions(store, project)[:EARLIER_ANSWERS] if project else []
    if not answered:
        return ""
    lines = [fit_line(f"- {each.question} — {each.answer}", EARLIER_LINE) for each in answered]
    return "\n### Earlier answers\n" + "\n".join(lines)


def _close(
    store: Store,
    decision_id: int,
    state: str,
    answer: str | None = None,
    note: str | None = None,
    agent_id: str | None = None,
    answers: list[str] | None = None,
    by: str | None = None,
) -> bool:
    """Close an open decision (of `agent_id` only, when given); False if it was not open.
    `answers`: a card's, one per question (None for a decision of one question); `by`: who
    answered, when not the owner (answered_by)."""
    query = (
        "UPDATE decisions SET state = ?, answer = ?, note = ?, closed_at = ?, answers = ?,"
        " answered_by = ? WHERE id = ? AND state = ?"
    )
    stored = json.dumps(answers) if answers is not None else None
    args: tuple[Any, ...] = (state, answer, note, now(), stored, by, decision_id, OPEN)
    if agent_id is not None:
        query, args = query + " AND agent_id = ?", (*args, agent_id)
    with store.connection() as conn:
        return conn.execute(query, args).rowcount == 1


def refusal(decision: Decision | None, decision_id: int) -> str:
    if decision is None:
        return f"there is no decision #{decision_id}"
    return f"decision #{decision_id} is already {decision.state}"


def withdraw(
    store: Store,
    decision_id: int,
    agent_id: str,
    project: str | None = None,
    everywhere: bool = False,
) -> Decision:
    """Withdraw an open decision on behalf of `agent_id` ("" for the interactive session):
    its own, any in `project` (a lead's agents), or with `everywhere` any at all (the
    top-level orchestrator). One withdrawn by another agent keeps who did it in its note.
    Raises ValueError."""
    decision = get(store, decision_id)
    allowed = decision is not None and (
        everywhere
        or decision.agent_id == agent_id
        or (project is not None and decision.project == project)
    )
    if decision is None or not allowed:
        raise ValueError(f"you have no decision #{decision_id}")
    note = None if decision.agent_id == agent_id else f"withdrawn by {withdrawer(agent_id)}"
    if not _close(store, decision_id, WITHDRAWN, note=note, agent_id=decision.agent_id):
        raise ValueError(refusal(get(store, decision_id), decision_id))
    return get(store, decision_id) or decision


def withdrawer(agent_id: str) -> str:
    """Who withdrew a decision, as its note and the requester's message name it."""
    return agent_id or "the owner"


def withdrawn_message(decision: Decision, agent_id: str) -> str:
    """What the requesting agent is told when someone else withdrew its decision."""
    return (
        f"Decision #{decision.id} — {decision.question}\n"
        f"Withdrawn by {withdrawer(agent_id)}: no answer will come."
    )


def withdraw_all(store: Store, agent_id: str, note: str, keep: str | None = None) -> None:
    """Close the agent's open decisions without an answer (it is being removed, or its task is
    over), but for those of the kind `keep`."""
    with store.connection() as conn:
        conn.execute(
            "UPDATE decisions SET state = ?, note = ?, closed_at = ?"
            " WHERE agent_id = ? AND state = ? AND (? IS NULL OR kind IS NOT ?)",
            (WITHDRAWN, note, now(), agent_id, OPEN, keep, keep),
        )


def withdraw_kind(store: Store, agent_id: str, kind: str, note: str, by: str | None = None) -> int:
    """Close the agent's open decisions of `kind` without an answer; how many. `by`: who
    closed them, when not the owner or cuadrilla's rules (answered_by)."""
    with store.connection() as conn:
        return conn.execute(
            "UPDATE decisions SET state = ?, note = ?, closed_at = ?, answered_by = ?"
            " WHERE agent_id = ? AND state = ? AND kind = ?",
            (WITHDRAWN, note, now(), by, agent_id, OPEN, kind),
        ).rowcount


def delete_project(store: Store, project: str) -> list[int]:
    """Delete every decision of the project (recorded with its agents' project), open or
    closed, with their links to board items, in one transaction (the project is being
    removed); their ids. Matched by project only: an agent id used again elsewhere keeps its
    decisions there."""
    with store.transaction() as conn:
        rows = conn.execute("SELECT id FROM decisions WHERE project = ?", (project,)).fetchall()
        ids = json.dumps([row["id"] for row in rows])
        for table, key in (("board_blockers", "decision_id"), ("decisions", "id")):
            conn.execute(
                f"DELETE FROM {table} WHERE {key} IN (SELECT value FROM json_each(?))", (ids,)
            )
    return sorted(row["id"] for row in rows)


def choose(options: list[str], answer: Any, what: str = "answer") -> str:
    """The answer as given, or the option its number names (1-based). Raises ValueError."""
    text = _text(answer, what, ANSWER_CHARS)
    if text.isdigit() and 1 <= int(text) <= len(options):
        return options[int(text) - 1]
    return text


def choose_all(decision: Decision, given: Any) -> list[str]:
    """One answer per question (`choose`): a list, or for a single question its answer
    alone. Raises ValueError."""
    asked = decision.questions
    if not isinstance(given, list):
        given = [given] if len(asked) == 1 else []
    if len(given) != len(asked):
        raise ValueError(
            f"decision #{decision.id} asks {len(asked)} questions:"
            f" give {len(asked)} answers, one per question"
        )
    several = len(asked) > 1
    return [
        choose(question["options"], answer, f"answer {n}" if several else "answer")
        for n, (question, answer) in enumerate(zip(asked, given, strict=True), 1)
    ]


def message(decision: Decision, answers: list[str]) -> str:
    """The answer as the agent receives it; a card's, each answer under its question."""
    if len(decision.questions) == 1:
        return f"Decision #{decision.id} — {decision.question}\nAnswer: {answers[0]}"
    return "\n".join(
        [f"Decision #{decision.id}"]
        + [
            f"{n}. {question['question']}\nAnswer: {answer}"
            for n, (question, answer) in enumerate(zip(decision.questions, answers, strict=True), 1)
        ]
    )


@dataclass
class Delivery:
    """An answer's message (None: the answer starts no turn, core/steps.py), and the changes to
    the agent that must hold before its turn is queued (`apply`) and be undone if it could not
    be (`undo`)."""

    message: str | None
    apply: Callable[[], None] = lambda: None
    undo: Callable[[], None] = lambda: None


# Checks an answer to a decision of another kind (plans.prepare): (the answer as recorded,
# its delivery). Raises ValueError.
type Prepare = Callable[[Decision, Agent, Any], tuple[str, Delivery]]


def deliver(delivery: Delivery, send: Callable[[], int]) -> int | None:
    """Apply the delivery's changes, then send its message, if any; undone if sending fails."""
    delivery.apply()
    if delivery.message is None:
        return None
    try:
        return send()
    except BaseException:
        delivery.undo()
        raise


def answer(
    store: Store,
    decision_id: int,
    given: Any,
    send: Callable[[str, str], int],
    prepare: Prepare | None = None,
    note: str | None = None,
    by: str | None = None,
) -> tuple[Decision, int | None]:
    """Answer an open decision: close it as answered, then deliver the answer to its agent
    with `send(agent_id, text)` (returns the run id; None for an answer that starts no turn).
    A closed decision is refused; one whose agent no longer exists is closed with a note and
    refused. `prepare` checks and words the answer to a decision of another kind than a
    question; `note` ends a question's message; `by`: who answered, when not the owner
    (answered_by). Raises ValueError."""
    decision = get(store, decision_id)
    if decision is None or decision.state != OPEN:
        raise ValueError(refusal(decision, decision_id))
    agent = store.get_agent(decision.agent_id)
    if agent is None:
        _close(store, decision_id, WITHDRAWN, note=REMOVED)
        raise ValueError(
            f"decision #{decision_id}: agent '{decision.agent_id}' no longer exists;"
            " the decision was closed without an answer"
        )
    answers = None  # a card's, one per question
    if prepare is None:
        chosen = choose_all(decision, given)
        text = (
            chosen[0]
            if len(chosen) == 1
            else "\n".join(f"{n}. {a}" for n, a in enumerate(chosen, 1))
        )
        answers = chosen if len(chosen) > 1 else None
        delivery = Delivery(message(decision, chosen) + (f"\n{note}" if note else ""))
    else:
        text, delivery = prepare(decision, agent, given)
    if not _close(store, decision_id, ANSWERED, answer=text, answers=answers, by=by):  # someone
        raise ValueError(refusal(get(store, decision_id), decision_id))  # else was quicker
    try:
        run_id = deliver(delivery, lambda: send(decision.agent_id, delivery.message or ""))
    except BaseException:
        with store.connection() as conn:  # not delivered: open again
            conn.execute(
                "UPDATE decisions SET state = ?, answer = NULL, answers = NULL, closed_at = NULL,"
                " answered_by = NULL WHERE id = ?",
                (OPEN, decision_id),
            )
        raise
    with store.connection() as conn:
        conn.execute("UPDATE decisions SET run_id = ? WHERE id = ?", (run_id, decision_id))
    return get(store, decision_id) or decision, run_id
