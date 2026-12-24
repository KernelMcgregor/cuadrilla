"""The owner's corrections of agents (table `corrections`, ADR 0017): "no, use pnpm", "tabs, not
spaces", "stop adding comments".

`find` reads a message for corrections, by rules on its words: no model is asked, and English
only. `take` keeps those of a turn that has ended, each with its chat and the agent's action it
answered, and returns the ones that came a second time; core/corrections.py suggests a memory
for them.

Only what the owner typed in the app or the dashboard counts (run_meta.typed, or left in an
inbox): agents use the command line and `cuadrilla chat` too, and the service words the answers
to decisions. Nor does a message count that carries text from a pull request or an issue. One
that looks like it holds a secret is not kept at all.
"""

from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Iterable
from dataclasses import dataclass

from . import memory, record
from .store import Store, now
from .textfmt import fit_line

type Terms = frozenset[tuple[int, str]]  # (1 wanted or -1 not wanted, a word's stem)

MESSAGE_CHARS = 1000  # a longer message is a task, not a correction
SENTENCE_CHARS = 200
ACTION_CHARS = 300
ACTIONS_READ = 50  # the agent's latest entries looked through for the action corrected
SHARED, OVERLAP = 0.6, 1 / 3  # of the shorter and of the longer correction's terms (`same`)

UNTRUSTED = "<untrusted-data"  # a host's text that the app sends (asUntrusted, packages/forge)
# Beyond memory.SECRETS: a credential told in a sentence, one in a URL or a header, and a long
# word that mixes letters and digits. A correction missed costs nothing; a secret kept could be committed.
SECRETS = re.compile(
    r"\b(?:pass(?:word|wd|phrase|code)|secret|credential|token|(?:api|access|private)[ _-]?key)s?"
    r"\s*(?:is\b|was\b|to\b|=|:)\s*\S"
    r"|\b(?:pass(?:word|wd|phrase|code)|secret|token|key|bearer|basic)s?\s+"
    r"(?=\S*\d)(?=\S*[a-z])\S{6,}"
    r"|://[^\s/@]+:[^\s/@]+@"
    r"|\b(?=[\w+/=-]*\d)(?=[\w+/=-]*[a-z])[\w+/=-]{24,}",
    re.IGNORECASE,
)

_CODE = re.compile(r"```.*?(?:```|\Z)", re.DOTALL)
_SENTENCE = re.compile(r"(?<=[.!?;])\s+|\n+")
# What opens a correction, and is no part of the rule it states.
_OPENER = re.compile(
    r"(?:(?:no|nope|nah)(?=\s*[,.:;!–—-]|\s+(?:use|it|that|the|this|you|i|we|don't|do|not|stop"
    r"|always|never|please|just|keep|run|put|no)\b|$)"
    r"|wrong\b|incorrect\b|again(?=\s*[,:])"
    r"|(?:that|this|it)(?:'s| is) (?:wrong|not right|not what i \w+)"
    r"|(?:as |like )?i(?:'ve)? (?:already |just )?(?:said|told you|asked(?: you)?)"
    r"(?: (?:before|already|again|twice))*(?: (?:to|that)\b)?)[\s,.:;!–—-]*",
    re.IGNORECASE,
)
_FILLER = re.compile(
    r"(?:please|ok(?:ay)?|hey|and|but|so|also|just|actually)\b[\s,]*", re.IGNORECASE
)
_TAIL = re.compile(r"(?:[\s,]+(?:please|again|thanks|thank you)|[\s.!;,:])+\Z", re.IGNORECASE)
_NOT_CUES = re.compile(
    r"(?:no (?:problem|worries|need|rush|thanks|idea|longer|issue|one)"
    r"|never mind|not (?:sure|yet|now|bad|really|a problem|this|that|these|those)"
    r"|(?:don't|do not) (?:worry|forget|hesitate|know|think|mind|bother|care|understand))\b",
    re.IGNORECASE,
)
_FOR_NOW = re.compile(r"\b(?:yet|for now|right now|this time)\W*\Z", re.IGNORECASE)  # no rule
_CUE = re.compile(
    r"\A(?:stop|don't|do not|never|not|no|avoid|always)\b"
    r"|\b(?:you|we|please|should|must|and|but|just) (?:always|never|don't|do not|stop|not)\b"
    r"|\b(?:shouldn't|mustn't)\b"
    r"|\binstead\b|\brather than\b|,\s*not\s+\S|\buse\b.*\bnot\b"
    r"|\A\S+(?:\s\S+)?\s+please\W*\Z",
    re.IGNORECASE,
)
_WORD = re.compile(r"[\w@#][\w@#.+/-]*(?:'\w+)?|[,:;()–—]")
_BREAKS = frozenset(",:;()–—")
_NOT = "not no never stop avoid without don't doesn't shouldn't mustn't can't cannot than"
_NEGATIONS = frozenset(_NOT.split())
# Words that say nothing of what is wanted.
_SAYS_NOTHING = """
    a an the this that these those it its it's i me my you your we our us they them he she
    is are was were be been being am do does did done doing have has had having will would can
    could should must may might shall to of in on at by for from with as into over up out off
    and or but if then than so because when while where what which who how why there here
    all any some every each both more most much many very too also just only even still yet
    again now always please ok okay yes no not never stop avoid without instead rather like
    use uses used using make makes made making keep run runs running go going get getting put
    try let need want work works working look see say said tell told ask asked know think mean
    thing things stuff way one ones time write writes writing written touch touching thanks
    thank sure good right wrong fine great actually really ahead continue
    fix change meant mind needed other else file files i'm i've that's
    don't doesn't shouldn't mustn't can't cannot
"""
_PLAIN = frozenset(_SAYS_NOTHING.split())


@dataclass(frozen=True)
class Correction:
    """One correction in a message: the owner's `words`, the `rule` they state, and its terms."""

    words: str
    rule: str
    terms: Terms


@dataclass(frozen=True)
class Kept(Correction):
    """A correction as kept. `entry_id`: the message in the chat's record; `action_id`,
    `action`: what the agent did before it, there ("": it looked like it holds a secret)."""

    chat_id: str
    agent_id: str
    entry_id: int
    ts: str
    action_id: int
    action: str


# -- reading a message ---------------------------------------------------------------------


def has_secret(text: str) -> bool:
    return bool(memory.SECRETS.search(text) or SECRETS.search(text))


def find(text: str) -> list[Correction]:
    """The corrections in a message to an agent, in order; none in one that is not the owner's
    own words, that is long, or that looks like it holds a secret."""
    if UNTRUSTED in text.lower() or has_secret(text):
        return []
    text = _CODE.sub("\n", text.replace("’", "'"))
    lines = [line for line in text.splitlines() if not line.lstrip().startswith(">")]
    text = "\n".join(lines).strip()
    if len(text) > MESSAGE_CHARS:
        return []
    found, opened = [], False  # opened: the sentence before was only "No."
    for sentence in filter(None, (part.strip() for part in _SENTENCE.split(text))):
        rest, corrects = _opened(sentence)
        if not rest:
            opened = corrects
            continue
        corrects = corrects or opened or bool(_CUE.search(rest))
        opened = False
        terms = terms_of(rest)
        if (
            corrects
            and terms
            and len(rest) <= SENTENCE_CHARS
            and not rest.endswith("?")
            and not _NOT_CUES.match(rest)
            and not _FOR_NOW.search(rest)
        ):
            found.append(Correction(sentence, _rule(rest), terms))
    return found


def _opened(sentence: str) -> tuple[str, bool]:
    """The sentence without what opens it, and whether that says a correction follows."""
    corrects = False
    while True:
        if _NOT_CUES.match(sentence):
            return sentence, corrects
        if opener := _OPENER.match(sentence):
            corrects = True
        elif not (opener := _FILLER.match(sentence)):
            return sentence, corrects
        sentence = sentence[opener.end() :]


def _rule(rest: str) -> str:
    """The correction as a rule: "pnpm please" is "Use pnpm"."""
    rule = " ".join(_TAIL.sub("", rest).split())
    if " " not in rule:
        return f"Use {rule}"
    return rule[0].upper() + rule[1:]


def terms_of(text: str) -> Terms:
    """The words that say what is wanted (1) and what is not (-1): a negation holds to the next
    comma, "but" or "and use"."""
    words = [word.rstrip(".-/") or word for word in _WORD.findall(text.replace("’", "'").lower())]
    sign, terms = 1, set()
    for at, word in enumerate(words):
        after = words[at + 1] if at + 1 < len(words) else ""
        if word in _BREAKS or word in ("but", "always") or (word == "and" and after == "use"):
            sign = 1
        elif word in _NEGATIONS or (word == "instead" and after == "of"):
            sign = -1
        elif word not in _PLAIN and _stem(word) not in _PLAIN:
            terms.add((sign, _stem(word)))
    return frozenset(terms)


def _stem(word: str) -> str:
    """The word without a plural or an -ing: comments, commenting -> comment."""
    if not word.isalpha():
        return word
    if len(word) > 5 and word.endswith("ing"):
        word = word[:-3]
        return word[:-1] if word[-1] == word[-2] and word[-1] not in "ls" else word
    return word[:-1] if len(word) > 3 and word.endswith("s") and word[-2] != "s" else word


def same(one: Terms, other: Terms) -> bool:
    """Whether two corrections say the same: they share most of the shorter one's terms and
    enough of the longer one's, and neither wants what the other does not."""
    if not one or not other or any((-sign, word) in other for sign, word in one):
        return False
    shared, (short, long) = len(one & other), sorted((len(one), len(other)))
    return shared / short >= SHARED and shared / long >= OVERLAP


# -- keeping them --------------------------------------------------------------------------

_COLUMNS = "words, rule, terms, chat_id, agent_id, entry_id, ts, action_id, action"
_DID = (record.REPLY, record.TOOL, record.COMMAND, record.TEST, record.EDIT)


def _kept(row: sqlite3.Row) -> Kept:
    terms = frozenset((sign, word) for sign, word in json.loads(row["terms"]))
    return Kept(row["words"], row["rule"], terms, *tuple(row)[3:9])


def of_project(store: Store, project: str) -> list[Kept]:
    """The corrections kept in the project, oldest first."""
    with store.connection() as conn:
        rows = conn.execute(
            f"SELECT {_COLUMNS} FROM corrections WHERE project = ? ORDER BY id", (project,)
        ).fetchall()
    return [_kept(row) for row in rows]


def take(store: Store, run_id: int) -> list[list[Kept]]:
    """Keep the corrections in the owner's messages that the run took, and return those that
    came a second time in the project: each with the ones before it, oldest first. One
    returned before, with all that match it, never is again. A run taken twice changes
    nothing; the lock makes one of two runs that end together the second."""
    with store.transaction() as conn:
        rows = conn.execute(
            "SELECT id, project, chat_id, agent_id, ts, text FROM chat_record"
            " WHERE kind = ? AND author = ? AND project IS NOT NULL AND ((run_id = ?"
            " AND EXISTS (SELECT 1 FROM run_meta WHERE run_id = chat_record.run_id AND typed = 1))"
            " OR message_id IN (SELECT id FROM messages WHERE delivered_run_id = ?)) ORDER BY id",
            (record.MESSAGE, record.USER, run_id, run_id),
        ).fetchall()
        return [
            repeated
            for row in rows
            for correction in find(row["text"])
            if (repeated := _keep(conn, row, correction))
        ]


def _keep(conn: sqlite3.Connection, message: sqlite3.Row, new: Correction) -> list[Kept]:
    """Keep one correction of a message; the group to suggest, when it is the second."""
    did = _action(conn, message, new.terms)
    if did is None:  # the agent has done nothing yet: a task, not a correction
        return []
    earlier = [
        (row["id"], row["suggested_at"], _kept(row))
        for row in conn.execute(
            f"SELECT {_COLUMNS}, id, suggested_at FROM corrections WHERE project = ? ORDER BY id",
            (message["project"],),
        )
    ]
    matching = [each for each in earlier if same(each[2].terms, new.terms)]
    if any(_sent_again(conn, each, message) for _, _, each in matching):
        return []
    kept = Kept(
        new.words, new.rule, new.terms, message["chat_id"], message["agent_id"], message["id"],
        message["ts"], *did,
    )  # fmt: skip
    suggested = now() if matching else None
    conn.execute(
        f"INSERT INTO corrections (project, suggested_at, {_COLUMNS})"
        f" VALUES ({', '.join('?' * 11)})",
        (
            message["project"], suggested, kept.words, kept.rule, json.dumps(sorted(kept.terms)),
            kept.chat_id, kept.agent_id, kept.entry_id, kept.ts, kept.action_id, kept.action,
        ),
    )  # fmt: skip
    if not matching:
        return []
    ids = [row_id for row_id, _, _ in matching]
    conn.execute(
        f"UPDATE corrections SET suggested_at = ? WHERE id IN ({', '.join('?' * len(ids))})"
        " AND suggested_at IS NULL",
        (suggested, *ids),
    )
    if any(before for _, before, _ in matching):
        return []
    return [*(each for _, _, each in matching), kept]


def _sent_again(conn: sqlite3.Connection, earlier: Kept, message: sqlite3.Row) -> bool:
    """Whether the message only says again, in the same chat, what no agent of it has acted on
    yet: a turn that failed, two sentences of one message, a run taken twice."""
    if earlier.chat_id != message["chat_id"]:
        return False
    marks = ", ".join("?" * len(_DID))
    return not conn.execute(
        f"SELECT 1 FROM chat_record WHERE chat_id = ? AND id > ? AND id < ? AND kind IN ({marks})"
        " LIMIT 1",
        (earlier.chat_id, earlier.entry_id, message["id"], *_DID),
    ).fetchone()


def _action(conn: sqlite3.Connection, message: sqlite3.Row, terms: Terms) -> tuple[int, str] | None:
    """What the agent did that the message answers: of its last turn before it, the latest
    entry with a word of the correction, else the latest. None: it has done nothing."""
    marks = ", ".join("?" * len(_DID))
    rows = conn.execute(
        "SELECT id, run_id, text FROM chat_record WHERE chat_id = ? AND agent_id = ? AND id < ?"
        f" AND kind IN ({marks}) ORDER BY id DESC LIMIT ?",
        (message["chat_id"], message["agent_id"], message["id"], *_DID, ACTIONS_READ),
    ).fetchall()
    if not rows:
        return None
    wanted = _words(terms)
    turn = [row for row in rows if row["run_id"] == rows[0]["run_id"]]
    about = next((row for row in turn if wanted & _words(terms_of(row["text"]))), rows[0])
    text = about["text"]
    return about["id"], "" if has_secret(text) else fit_line(text, ACTION_CHARS)


def _words(terms: Iterable[tuple[int, str]]) -> set[str]:
    return {word for _, word in terms}
