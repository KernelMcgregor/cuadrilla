"""A memory suggested from the owner's corrections (spec item 21, ADR 0017): when the same
correction comes a second time in a project (corrections.take), a memory card asks whether to
remember it, with the owner's words as evidence. The card is the chat's lead's, as an answer's is
(memories.propose_answers), and nothing is written before the owner answers it."""

from __future__ import annotations

from .. import corrections, decisions, memory
from ..corrections import Kept
from ..decisions import Decision
from ..memory import Scope
from ..models import Project
from ..store import Store
from ..textfmt import fit_line
from . import memories

TOPIC = "corrections"  # the topic file they are kept in
TITLE_CHARS = 100
EVIDENCE = 5  # the latest corrections a card holds
CHOICES = [memories.THIS_PROJECT, memories.ALL_PROJECTS, memories.DONT_REMEMBER]


def suggest(store: Store, run_id: int) -> list[Decision]:
    """After a run ended (core/lifecycle): keep the corrections in the owner's messages it took,
    and record a memory card for each that came a second time. Left out: what an active entry
    says already, what a memory card asked before, and what memory would refuse."""
    run = store.get_run(run_id)
    if run is None or run.status.active:
        return []
    cards = []
    for group in corrections.take(store, run_id):
        lead = store.get_agent(group[-1].chat_id)
        project = store.get_project(lead.project) if lead and lead.project else None
        if lead is None or project is None or _known(store, project, group):
            continue
        texts = _candidate(group)
        try:
            memory.check(memories.candidate_of(texts, texts["origin"]))
            card = decisions.record(
                store, lead, _question(texts["title"], group), CHOICES, None,
                kind=memories.KIND, candidate=texts,
            )  # fmt: skip
        except ValueError:  # MemoryRefused is one
            continue
        cards.append(card)
    return cards


def _candidate(group: list[Kept]) -> dict:
    """The memory card's candidate: the fullest of the corrections as the rule (of equals, the
    latest), every one's words as its source."""
    rule = max(reversed(group), key=lambda each: len(each.terms)).rule
    shown = group[-EVIDENCE:]
    return {
        "title": fit_line(rule, TITLE_CHARS),
        "body": f"{rule}.",
        "type": "feedback",
        "source": "\n".join(each.words for each in shown),
        "topic": TOPIC,
        "paths": None,
        "provenance": memory.OWNER,
        "origin": f"{memories.LEARNED_ORIGIN} {len(group)} times",
        "learned": True,
        "evidence": [
            {
                "chat_id": each.chat_id,
                "entry_id": each.entry_id,
                "ts": each.ts,
                "words": each.words,
                "action_id": each.action_id,
                "action": each.action,
            }
            for each in shown
        ],
    }


def _question(title: str, group: list[Kept]) -> str:
    quotes = ", ".join(f'"{fit_line(each.words, 120)}"' for each in group[-2:])
    return f'Remember "{title}"? You corrected this {len(group)} times: {quotes}'


def _known(store: Store, project: Project, group: list[Kept]) -> bool:
    """Whether an active memory entry says it, or a memory card not withdrawn asked it: an
    agent proposes corrections too (propose_memory)."""
    said = [
        text
        for card in decisions.listing(store, closed=True)
        if card.kind == memories.KIND
        and card.project == project.name
        and card.state != decisions.WITHDRAWN
        for text in ((card.candidate or {}).get("title"), (card.candidate or {}).get("source"))
        if isinstance(text, str)
    ]
    for scope in Scope:
        try:
            entries = memory.active(scope, project.path)
        except OSError, ValueError:  # cannot be read: the owner decides
            continue
        said += [text for entry in entries for text in (entry.title, entry.body)]
    known = [corrections.terms_of(text) for text in said]
    return any(corrections.same(terms, each.terms) for terms in known for each in group)
