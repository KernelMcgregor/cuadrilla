"""Memory as the owner sees it: list, search, edit, validate and delete entries (memory.py) of
the user location and, given a project, of its project and private locations. The facade binds
these; the dashboard (web/memory_api.py) and the `memory` command call them. And memory as an
agent reads it: memory_read, the MCP tool's, gives the entries of its Memory section in full
(memory_prompt.py). And memory as it is written (build plan, Part 3.3): a lead or the
orchestrator proposes a candidate (`propose`, the MCP tool propose_memory) from a worker's
report, the owner's correction or a "remember ..." request; the owner picks where it goes on a
decision card of kind KIND (CHOICES), and the answer writes it (`prepare`, memory.promote).
Nothing is written before that answer, and workers propose nothing: they list candidates in
their report's `memory` field (roles/worker.schema.json). The owner's answers to questions
are proposed too, by the facade as it delivers them (`propose_answers`, build plan, Part 3.4):
an entry confirmed from one keeps the question from being asked again (decisions.ask).

Each candidate says where its text came from (memory.PROVENANCES; build plan, Part 3.6): the
owner's words, an agent's own finding, or untrusted text (an issue, a PR, a web page, a
tool's output), the default. Only the service marks text as the owner's (propose_answers): an
agent proposes `agent` or `untrusted` (PROPOSABLE), and its label is only as honest as it
is, so an `agent` card names who quotes. An untrusted card says so and carries no
recommendation, so the text cannot argue for itself; only the owner's answer writes it
(memory.promote's `confirmed`), and the entry's origin records it.

An entry is named by its scope and id: ids are unique within one location only. A refusal or an
unknown entry is an OrchestratorError.
"""

from __future__ import annotations

import datetime as dt
import json
import re
from typing import Any, Protocol

from .. import decisions, memory, memory_prompt
from ..decisions import Decision, Delivery
from ..errors import OrchestratorError
from ..memory import Candidate, Entry, MemoryRefused, Scope
from ..models import Agent, Project, Run, RunStatus
from ..store import Store
from ..textfmt import fit_line
from ..timeline import AgentRuns
from . import access

KIND = "memory"  # decisions.kind of a memory card
THIS_PROJECT, ALL_PROJECTS, PRIVATE = "This project", "All projects", "Private"
DONT_REMEMBER = "Don't remember"
# A card's choices, in order, and the location each writes to (None: nothing is written).
CHOICES: dict[str, Scope | None] = {
    THIS_PROJECT: Scope.PROJECT,
    ALL_PROJECTS: Scope.USER,
    PRIVATE: Scope.PRIVATE,
    DONT_REMEMBER: None,
}
CANDIDATE_FIELDS = ("title", "body", "type", "source", "topic", "paths")
UNTRUSTED_ORIGIN = "from untrusted text"  # added to the origin of an entry kept from one
PROPOSABLE = (memory.AGENT, memory.UNTRUSTED)  # the provenances an agent may give
ANSWERS_TOPIC = "answers"  # the topic file of the owner's answers (propose_answers)
ANSWER_TITLE_CHARS = 100
LOG_LINE_CHARS = 200  # a run's note in the daily log (log_run)


class Facade(Protocol):
    store: Store

    def project(self, name: str) -> Project: ...

    def agent(self, agent_id: str) -> Agent: ...


def memory_list(
    orch: Facade,
    project: str | None = None,
    scope: str | None = None,
    type: str | None = None,
    query: str | None = None,
    all: bool = False,
) -> list[dict[str, Any]]:
    """The entries, user first then project and private, each with its `flags` (memory.flags,
    found across every location, whatever the filters). `query`: a case-insensitive part of
    the title, body or source. Only active entries unless `all`."""
    repo = _repo(orch, project)
    scopes = [Scope.USER] if repo is None else list(Scope)
    if scope is not None:
        wanted = _scope(scope)
        if wanted not in scopes:
            raise OrchestratorError(f"{wanted} memory needs a project (--project)")
    if type is not None and type not in memory.TYPES:
        raise OrchestratorError(f"type {type!r}: use one of {', '.join(memory.TYPES)}")
    today = dt.date.today()
    entries = [entry for each in scopes for entry in memory.read(each, repo)]
    flags = memory.flags(entries, today)
    needle = (query or "").casefold()
    return [
        _row(entry, flags.get((entry.scope, entry.id), []), today)
        for entry in entries
        if (scope is None or entry.scope == scope)
        and (type is None or entry.type == type)
        and (all or entry.active_on(today))
        and needle in f"{entry.title}\n{entry.body}\n{entry.source}".casefold()
    ]


def memory_entry(orch: Facade, project: str | None, scope: str, entry_id: str) -> dict[str, Any]:
    """One entry, with its flags."""
    rows = memory_list(orch, project, scope, all=True)
    row = next((row for row in rows if row["id"] == entry_id), None)
    if row is None:
        raise OrchestratorError(f"no {scope} memory entry {entry_id!r}")
    return row


def memory_edit(
    orch: Facade, project: str | None, scope: str, entry_id: str, changes: dict[str, Any]
) -> dict[str, Any]:
    """Changes title, body, type, paths, expires (an ISO date, or "" or None to clear) or
    global (True or False, a user entry only)."""
    if "expires" in changes and isinstance(changes["expires"], str):
        changes = {**changes, "expires": _date(changes["expires"])}
    return _apply(orch, project, scope, entry_id, memory.edit, changes)


def memory_validate(orch: Facade, project: str | None, scope: str, entry_id: str) -> dict[str, Any]:
    """Marks the entry as still holding: its last_validated becomes today."""
    return _apply(orch, project, scope, entry_id, memory.validate)


def memory_remove(orch: Facade, project: str | None, scope: str, entry_id: str) -> dict[str, Any]:
    """Deletes the entry for good; returns it as it was."""
    return _apply(orch, project, scope, entry_id, memory.remove)


def memory_read(orch: Facade, agent_id: str | None, scope: str, topic: str = "") -> dict[str, Any]:
    """For the agent `agent_id` (None: the interactive session, user memory only): the entries
    of one topic of one scope that its Memory section shows, in full; without `topic`, the
    topics of that scope it has entries in."""
    where = _scope(scope)
    agent = orch.agent(agent_id) if agent_id else None
    repo = orch.project(agent.project).path if agent and agent.project else None
    if repo is None and where is not Scope.USER:
        raise OrchestratorError(f"{where} memory needs a project: you have user memory only")
    if topic and (not memory.TOPIC.match(topic) or topic in memory.RESERVED_TOPICS):
        raise OrchestratorError(f"topic {topic!r}: use {memory.TOPIC_RULE}")
    owned = json.loads(agent.owned_paths) if agent and agent.owned_paths else None
    today = dt.date.today()
    entries = [e for e in memory_prompt.visible(repo, owned, today) if e.scope == where]
    if not topic:
        topics = sorted({e.file.removesuffix(".md") for e in entries})
        return {"scope": where.value, "topics": topics}
    rows = [_row(e, [], today) for e in entries if e.file == f"{topic}.md"]
    return {"scope": where.value, "topic": topic, "entries": rows}


def propose_memory(orch: Facade, agent_id: str, fields: dict[str, Any]) -> Decision:
    """Records a memory card for the candidate in `fields`: CANDIDATE_FIELDS (`paths`
    optional), `provenance` (optional, one of PROPOSABLE, untrusted when left out) and
    `recommendation` (optional: the choice the agent would make, and why; dropped for
    untrusted text). memory's own checks run first, so a candidate that could not be written
    is refused now. Only a lead or the orchestrator proposes; a card without a project offers
    All projects and Don't remember only."""
    agent = orch.agent(agent_id)
    if agent.project is not None and not access.is_lead(orch, agent):
        raise OrchestratorError(
            "workers never write memory: list memory candidates in your report's `memory`"
            " field, and your lead decides what to propose"
        )
    unknown = sorted(set(fields) - {*CANDIDATE_FIELDS, "provenance", "recommendation"})
    if unknown:
        raise OrchestratorError(f"unknown fields: {', '.join(unknown)}")
    texts = {key: fields.get(key) for key in CANDIDATE_FIELDS}
    if not all(isinstance(texts[key], str) for key in CANDIDATE_FIELDS[:-1]):
        raise OrchestratorError(f"{', '.join(CANDIDATE_FIELDS[:-1])} must be text")
    if not isinstance(texts["paths"], str | None):
        raise OrchestratorError("paths must be text")
    texts["paths"] = (texts["paths"] or "").strip() or None
    texts["provenance"] = fields.get("provenance") or memory.UNTRUSTED
    if texts["provenance"] not in PROPOSABLE:
        raise OrchestratorError(
            f"provenance {texts['provenance']!r}: use {' or '.join(PROPOSABLE)}; only the"
            " owner's answers are marked as the owner's words"
        )
    candidate = _candidate(texts, f"proposed by {agent.id}")
    try:
        memory.check(candidate)
    except MemoryRefused as exc:
        raise OrchestratorError(str(exc)) from None
    options = [
        label for label, scope in CHOICES.items() if agent.project or scope in (Scope.USER, None)
    ]
    trusted = candidate.provenance != memory.UNTRUSTED
    try:
        return decisions.record(
            orch.store,
            agent,
            _question(candidate, agent.id),
            options,
            (fields.get("recommendation") or None) if trusted else None,
            kind=KIND,
            candidate=texts,
        )
    except ValueError as exc:
        raise OrchestratorError(str(exc)) from None


def prepare(orch: Facade, decision: Decision, agent: Agent, given: Any) -> tuple[str, Delivery]:
    """Checks an answer to a memory card: one of its options, by number or by name (in any
    case). Returns (the choice, its delivery); applying the delivery writes the entry
    (memory.promote), and a refused write, a MemoryRefused, leaves the card open. Raises
    ValueError."""
    if isinstance(given, list) and len(given) == 1:  # the command line gives a list
        given = given[0]
    text = given.strip() if isinstance(given, str) else ""
    named = {option.casefold(): option for option in decision.options}
    if text.isdigit() and 1 <= int(text) <= len(decision.options):
        choice = decision.options[int(text) - 1]
    elif text.casefold() in named:
        choice = named[text.casefold()]
    else:
        raise ValueError(f"a memory card takes one answer: choose one of {decision.options}")
    texts = decision.candidate or {}
    asked = f"Decision #{decision.id} — Remember {texts.get('title')!r}?"
    scope = CHOICES[choice]
    if scope is None:
        return choice, Delivery(f"{asked}\nAnswer: {choice}: nothing was saved.")
    origin = texts.get("origin") or f"owner, decision #{decision.id}, proposed by {agent.id}"
    if _provenance(texts) == memory.UNTRUSTED:
        origin = f"{origin}, {UNTRUSTED_ORIGIN}"
    candidate = _candidate(texts, origin)
    repo = orch.project(agent.project).path if agent.project else None
    delivery = Delivery(asked)

    # No undo: if sending fails, the card opens again but the entry stays; answering again
    # is harmless, as promote only refreshes an entry that already says the same.
    def apply() -> None:  # the message names the entry, known once it is written
        # The owner's answer is the confirmation untrusted text needs.
        stored, gone = memory.promote(scope, repo, candidate, confirmed=True)
        also = f" (supersedes {gone.file}#{gone.id})" if gone else ""
        delivery.message = (
            f"{asked}\nAnswer: {choice}: saved as {scope} memory {stored.file}#{stored.id}{also}."
        )

    delivery.apply = apply
    return choice, delivery


def propose_answers(orch: Facade, decision: Decision) -> list[Decision]:
    """After the owner answered a question decision: a memory card for each of its questions,
    for the agent that asked (title and source the question, body the answer, type
    `decision`, topic ANSWERS_TOPIC, origin `owner, decision #N`, provenance the owner's).
    Left out: an answer that
    memory would refuse (a secret, a line that starts an entry), and a question an active
    entry already answers (decisions.remembered_answer). Raises nothing for them: the answer
    is delivered either way."""
    agent = orch.store.get_agent(decision.agent_id)
    if decision.kind is not None or decision.state != decisions.ANSWERED or agent is None:
        return []
    options = [
        label for label, scope in CHOICES.items() if agent.project or scope in (Scope.USER, None)
    ]
    recommendation = (
        f"{THIS_PROJECT}: the answer was given for this project" if agent.project else None
    )
    origin = f"owner, decision #{decision.id}"
    cards = []
    for asked, answer in zip(decision.questions, decision.answers, strict=False):
        question = asked["question"]
        wanted = decisions.same_question(question)
        if agent.project and decisions.remembered_answer(orch.store, agent.project, wanted):
            continue
        texts = {
            "title": fit_line(question, ANSWER_TITLE_CHARS),
            "body": answer,
            "type": "decision",
            "source": question,
            "topic": ANSWERS_TOPIC,
            "paths": None,
            "provenance": memory.OWNER,
        }
        candidate = _candidate(texts, origin)
        try:
            memory.check(candidate)
            card = decisions.record(
                orch.store,
                agent,
                _answer_question(question, answer),
                options,
                recommendation,
                kind=KIND,
                candidate={**texts, "origin": origin},
            )
        except ValueError:  # MemoryRefused is one
            continue
        cards.append(card)
    return cards


def log_run(store: Store, run_id: int, agent_id: str) -> bool:
    """After a run ended (core/lifecycle): a turn that ended done, of an agent in a project,
    adds a line to the project's daily log (memory.append_log), once per run. A turn gives the
    summary of its report, else the first line of its answer; a compaction its result and the
    summary of the agent's last turn before it. A note that looks like a secret is left out.
    Returns whether a line was written."""
    run = store.get_run(run_id)
    agent = store.get_agent(agent_id)
    if run is None or agent is None or run.status != RunStatus.DONE or not agent.project:
        return False
    project = store.get_project(agent.project)
    if project is None:
        return False
    runs = AgentRuns.read(store, agent_id)
    note = _note(run)
    if run_id in runs.compactions:
        before = [r for r in runs.answers() if r.id < run_id and r.status == RunStatus.DONE]
        if before:
            note = f"{note}; last turn: {_note(before[-1])}"
    if memory.SECRETS.search(note):  # the whole note: a cut could hide part of a secret
        note = "(left out: it looks like it holds a secret)"
    note = fit_line(note, LOG_LINE_CHARS)
    key = f"{agent.id} ({agent.role}, run {run.id})"
    now = dt.datetime.now()
    logged = re.compile(rf"- \d\d:\d\d {re.escape(key)}: ")  # at a line's start, not in a note
    return memory.append_log(
        project.path, f"- {now:%H:%M} {key}: {note}", now.date(), unless=logged
    )


def _note(run: Run) -> str:
    """A finished run in a line: its report's summary, else its answer's first line."""
    if isinstance(run.structured, dict) and isinstance(run.structured.get("summary"), str):
        return " ".join(run.structured["summary"].split())
    return next((line.strip() for line in (run.result or "").splitlines() if line.strip()), "")


def _candidate(texts: dict[str, Any], origin: str) -> Candidate:
    return Candidate(
        texts["title"], texts["body"], texts["type"], texts["source"], origin,
        texts["topic"], texts.get("paths"), _provenance(texts),
    )  # fmt: skip


def _provenance(texts: dict[str, Any]) -> str:
    """A card's provenance. A card recorded before cards had one: the owner's for an answer
    (propose_answers, the only cards with an origin), else untrusted."""
    if texts.get("provenance"):
        return texts["provenance"]
    return memory.OWNER if texts.get("origin") else memory.UNTRUSTED


def _question(candidate: Candidate, agent_id: str) -> str:
    """The card's question: the candidate and the words it came from, said as what they are
    (the owner's, the agent's or untrusted), within the decision's limit."""
    title, quote = fit_line(candidate.title, 100), fit_line(candidate.source, 160)
    said = {
        memory.OWNER: "From your words",
        memory.AGENT: f"{agent_id} quotes",
        memory.UNTRUSTED: "From untrusted text (an issue, a PR, a web page or a tool), check it:",
    }[candidate.provenance]
    head = f'Remember "{title}"? {said} "{quote}":'
    return f"{head} {fit_line(candidate.body, decisions.QUESTION_CHARS - len(head) - 1)}"


def _answer_question(question: str, answer: str) -> str:
    """The card's question for an answer: the question asked and the answer given, within
    the decision's limit."""
    head = f'Remember your answer to "{fit_line(question, 200)}"?'
    return f"{head} {fit_line(answer, decisions.QUESTION_CHARS - len(head) - 1)}"


def _apply(
    orch: Facade, project: str | None, scope: str, entry_id: str, action: Any, *args: Any
) -> dict[str, Any]:
    where = _scope(scope)
    try:
        entry = action(where, _repo(orch, project), entry_id, *args)
    except MemoryRefused as exc:
        raise OrchestratorError(str(exc)) from None
    if action is memory.remove:
        return _row(entry, [], dt.date.today())
    return memory_entry(orch, project, where, entry.id)


def _repo(orch: Facade, project: str | None) -> str | None:
    return orch.project(project).path if project else None


def _scope(value: str) -> Scope:
    try:
        return Scope(value)
    except ValueError:
        raise OrchestratorError(
            f"scope {value!r}: use one of {', '.join(s.value for s in Scope)}"
        ) from None


def _date(value: str) -> dt.date | None:
    if not value.strip():
        return None
    try:
        return dt.date.fromisoformat(value.strip())
    except ValueError:
        raise OrchestratorError(f"expires {value!r}: use a date such as 2027-03-01") from None


def _row(entry: Entry, flags: list[str], today: dt.date) -> dict[str, Any]:
    return {
        "scope": entry.scope.value,
        "id": entry.id,
        "file": entry.file,
        "title": entry.title,
        "type": entry.type,
        "body": entry.body,
        "source": entry.source,
        "origin": entry.origin,
        "created": entry.created.isoformat(),
        "last_validated": entry.last_validated.isoformat(),
        "expires": entry.expires.isoformat() if entry.expires else None,
        "paths": entry.paths,
        "global": entry.is_global,
        "status": entry.status,
        "superseded_by": entry.superseded_by,
        "active": entry.active_on(today),
        "flags": flags,
    }
