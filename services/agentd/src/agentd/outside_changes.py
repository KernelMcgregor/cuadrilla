"""Changes outside the code (ADR 0043): cuadrilla holds each call of an agent's turn to a connection
(connection_access.py) and decides it, in every permission mode. The agent's program asks before each one
(RunContext.held), and the runner answers with what `Calls.decide` says:

- A tool that only looks things up runs, unless agents may do nothing with the connection.
- Any other is a change. By the access it is refused, runs (a test connection with *Allow changes*),
  or waits for the owner: it is refused for now, and a decision of kind KIND shows its card. The turn
  goes on, so that one request can ask for several changes, or do its part in the code.

Once the owner confirms (`prepare`), the agent makes the call again. It runs when it is the same tool
with the same arguments on the same connection, by the same agent, and once; anything else asks anew.
A card runs out after EXPIRES. Only the owner confirms, with their secret (owner.py); overnight mode
answers CANCEL.

The card tells what cuadrilla knows from what it was told. The connection, the tool and the
arguments, and so the new value, come from the held call; the setting's name, the value before and
what it affects are the agent's words (`describe`).
"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import unicodedata
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from . import connection_access, decisions
from .connection_access import ALLOW, ASK, OFF, READ, Allowed
from .models import Agent, Ask
from .providers.kit import DESCRIBE_CHANGE
from .redact import redact
from .store import Store, now

KIND = decisions.OUTSIDE_CHANGE
CONFIRM, CANCEL = "Change it", "Cancel"
EXPIRES = timedelta(hours=72)
RAN_OUT = "ran out after 72 hours: nothing was changed"
CALL_CHARS = 100_000  # of the arguments: what can't be shown in full can't be confirmed
REPEATED_CHARS = 4000  # of the arguments, repeated to the agent once they are confirmed
WORD_CHARS = 200  # of the setting's name
NUMBER = re.compile(r"(?i)\b(ten|hundred|thousand|million|billion|dozen)s?\b")
UNIT = re.compile(r"%|(?=.{1,20}$)[^\W\d_]+([ /][^\W\d_]+)?")
TEXT_CHARS = 4000  # of the value before, and of what it affects
PREFIX = "mcp__"

NOT_NOW = {  # why an agent changes nothing outside the code now, whatever the access
    "planning": "you are planning, and nothing changes until your plan is approved",
    "reads_only": "this step only reads",
    "trial": "this chat is a trial of its workflow, which changes nothing outside this machine",
}


@dataclass(frozen=True)
class Answer:
    """What the program is told: `allowed`, or why not."""

    allowed: bool
    why: str = ""


ALLOWED = Answer(True)


# -- the held call ------------------------------------------------------------------------------


@dataclass
class Calls:
    """The calls of one turn to the connections it has, `held`. `not_now`: a key of NOT_NOW."""

    store: Store
    agent: Agent
    run_id: int
    held: Collection[str]
    not_now: str | None = None
    _told: set[tuple[str, str]] = field(default_factory=set)  # to describe the change first

    def target(self, tool: str) -> tuple[str, str] | None:
        """The connection and the tool a request is for; None: it is for none of `held`. No
        connection's name holds `__` (mcp.NAME)."""
        if not tool.startswith(PREFIX):
            return None
        server, _, name = tool.removeprefix(PREFIX).partition("__")
        return (server, name) if server in self.held and name else None

    def decide(self, ask: Ask, offered: Mapping[str, Any] | None) -> Answer:
        """`offered`: the tools each server has now (models.Event.offered); None: the program
        didn't say, and then nothing counts as a read."""
        target = self.target(ask.tool)
        assert target is not None
        server, tool = target
        found = connection_access.find(self.store, server, self.agent.project)
        if found is None or found.access == OFF:
            return Answer(False, f"The owner lets agents do nothing with {server}. {GO_ON}")
        words = _take_words(
            self.store, self.agent.id, found.name, tool
        )  # of this call, however it ends
        now_said = _said((offered or {}).get(server, ()))
        connection_access.saw(self.store, server, now_said)
        if tool in now_said and connection_access.reads(self.store, server, tool):
            return ALLOWED
        if found.access == READ:
            why = (
                f"The owner lets agents only look things up in {server}, and {tool} isn't marked as"
            )
            return Answer(False, f"{why} doing only that. Nothing was changed. {GO_ON}")
        if self.not_now:
            return Answer(False, f"Nothing was changed: {NOT_NOW[self.not_now]}. {GO_ON}")
        if found.access == ALLOW:
            return ALLOWED
        arguments = ask.input if isinstance(ask.input, dict) else {}
        sealed = digest(server, tool, arguments)
        if _take_confirmed(self.store, self.agent, self.run_id, sealed, found.seal):
            return ALLOWED
        return self._ask(found, tool, arguments, sealed, words)

    def _ask(
        self,
        found: Allowed,
        tool: str,
        arguments: dict[str, Any],
        sealed: str,
        words: dict[str, Any] | None,
    ) -> Answer:
        if card := _open_card(self.store, self.agent, sealed, found.seal):
            return Answer(False, WAITS.format(number=card.id))
        if len(json.dumps(arguments)) > CALL_CHARS:
            return Answer(False, f"Nothing was changed: {TOO_LONG}")
        if words is None and (found.name, tool) not in self._told:
            self._told.add((found.name, tool))
            return Answer(False, TELL_FIRST.format(connection=found.name, tool=tool))
        card = decisions.record_card(
            self.store,
            self.agent,
            [decisions.item(*question_of(card := card_of(found, tool, arguments, words, sealed)))],
            KIND,
            candidate=card,
        )
        return Answer(False, WAITS.format(number=card.id))


GO_ON = "Don't try it another way: say so, and go on without it."
TOO_LONG = "its arguments are too long to show to the owner. Make it in smaller steps."
TELL_FIRST = (
    "Nothing was changed yet: the owner is asked first, on a card that shows what it is now and what"
    f" it becomes. Look up the value it has now, call `{DESCRIBE_CHANGE}` with connection `{{connection}}`"
    " and tool `{tool}`, and then make this call again, as it was."
)
WAITS = (
    "Nothing was changed yet: this waits for the owner's OK, on a card in the chat (decision"
    " #{number}). Don't make the call again and don't try it another way. If the request needs other"
    " changes too, make their calls now; then end your turn, and say in one line what waits. The"
    " owner's answer comes as a message."
)


def _said(offered: Sequence[Mapping[str, Any]]) -> dict[str, str]:
    """{tool_key: said_of} of a server's tools; not of two that the program calls by one name, of
    which a call doesn't say which it is."""
    keys = [connection_access.tool_key(tool["name"]) for tool in offered]
    return {
        key: connection_access.said_of(tool.get("annotations"))
        for key, tool in zip(keys, offered, strict=True)
        if keys.count(key) == 1
    }


def digest(server: str, tool: str, arguments: dict[str, Any]) -> str:
    """What makes two calls the same one."""
    text = json.dumps([server, tool, arguments], sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode()).hexdigest()


def _since() -> str:
    """Cards asked before this have run out."""
    return (datetime.now(UTC) - EXPIRES).isoformat(timespec="seconds")


def _sealed(decision: decisions.Decision) -> tuple[Any, Any]:
    card = decision.candidate or {}
    return card.get("call"), card.get("seal")


def _open_card(store: Store, agent: Agent, call: str, seal: str) -> decisions.Decision | None:
    for each in decisions.asked_by(store, agent.id):
        waits = each.kind == KIND and each.state == decisions.OPEN and each.created_at >= _since()
        if waits and _sealed(each) == (call, seal):
            return each
    return None


def _take_confirmed(store: Store, agent: Agent, run_id: int, call: str, seal: str) -> bool:
    """Whether the owner confirmed this call, this turn is the one that was told so, and it has not
    run: it is taken, before it runs, so that one cut off is not run again by itself. A call that
    turn doesn't make asks anew."""
    told = store.get_run(run_id)
    with store.transaction() as conn:
        rows = conn.execute(
            "SELECT * FROM decisions WHERE agent_id = ? AND kind = ? AND state = ? AND answer = ?"
            " AND answered_by IS NULL AND created_at >= ?"
            " AND id NOT IN (SELECT decision_id FROM confirmed_calls) ORDER BY id",
            (agent.id, KIND, decisions.ANSWERED, CONFIRM, _since()),
        ).fetchall()
        for decision in map(decisions.Decision.from_row, rows):
            if (
                _sealed(decision) == (call, seal)
                and told
                and told.prompt.startswith(_about(decision))
            ):
                conn.execute(
                    "INSERT INTO confirmed_calls (decision_id, run_id, used_at) VALUES (?, ?, ?)",
                    (decision.id, run_id, now()),
                )
                return True
    return False


# -- the agent's words ----------------------------------------------------------------------------


def _checked(value: Any, name: str, limit: int, required: bool = False) -> str:
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError(f"{name} is a text of at most {limit} characters")
    if required and not value.strip():
        raise ValueError(f"{name} must not be empty")
    return value.strip()


def _unit(value: Any) -> str:
    """It stands beside the new value, which is the call's: a word that can't be read as another."""
    unit = _checked(value, "unit", WORD_CHARS)
    number = NUMBER.search(unit) or any(
        unicodedata.numeric(char, None) is not None for char in unit
    )
    if unit and (number or not UNIT.fullmatch(unit)):
        raise ValueError("unit is one or two words such as 'characters', or '%'")
    return unit


def describe(
    store: Store,
    agent: Agent,
    connection: str,
    tool: str,
    setting: str,
    before: str | None = None,
    argument: str = "",
    unit: str = "",
    affects: str = "",
) -> None:
    """Keep what the agent says of the call it makes next with this tool. Raises ValueError, also
    while what it said of an earlier one waits for that call."""
    if connection_access.find(store, connection, agent.project) is None:
        raise ValueError(f"there is no connection {connection!r}")
    tool = connection_access.tool_key(tool.removeprefix(f"{PREFIX}{connection}__"))
    words = {
        "setting": _checked(setting, "setting", WORD_CHARS, required=True),
        "before": None if before is None else _checked(before, "before", TEXT_CHARS),
        "argument": _checked(argument, "argument", WORD_CHARS),
        "unit": _unit(unit),
        "affects": _checked(affects, "affects", TEXT_CHARS),
    }
    with store.transaction() as conn:
        key = (agent.id, connection, tool)
        row = conn.execute(
            "SELECT words FROM change_words WHERE agent_id = ? AND server = ? AND tool = ?", key
        ).fetchone()
        if row and (other := json.loads(row["words"])["setting"]) != words["setting"]:
            raise ValueError(
                f"you described {other!r} and have not made that call: make it first, one change"
                " after the other"
            )
        conn.execute(
            "INSERT OR REPLACE INTO change_words (agent_id, server, tool, words, created_at)"
            " VALUES (?, ?, ?, ?, ?)",
            (*key, json.dumps(words), now()),
        )


def _take_words(store: Store, agent_id: str, server: str, tool: str) -> dict[str, Any] | None:
    key = (agent_id, server, tool)
    with store.transaction() as conn:
        row = conn.execute(
            "SELECT words FROM change_words WHERE agent_id = ? AND server = ? AND tool = ?", key
        ).fetchone()
        conn.execute("DELETE FROM change_words WHERE agent_id = ? AND server = ? AND tool = ?", key)
    return json.loads(row["words"]) if row else None


def forget_words(store: Store, agent_id: str) -> None:
    """A turn starts: what an earlier one said of a call it never made is not about this one's."""
    with store.connection() as conn:
        conn.execute("DELETE FROM change_words WHERE agent_id = ?", (agent_id,))


# -- the card ---------------------------------------------------------------------------------------


def _plain(text: str) -> str:
    """The text with what doesn't show, or turns the text around it, written out."""
    return "".join(
        f"\\u{ord(char):04x}"
        if unicodedata.category(char) in ("Cf", "Cc") and char not in "\n\t"
        else char
        for char in text
    )


_MISSING = object()


def _at(arguments: Any, path: str) -> Any:
    """The argument at `path`: its name, or those on the way to it, as `policy.min_length`."""
    if isinstance(arguments, dict) and path in arguments:
        return arguments[path]
    for part in path.split("."):
        if isinstance(arguments, dict) and part in arguments:
            arguments = arguments[part]
        elif isinstance(arguments, list) and part.isdecimal() and int(part) < len(arguments):
            arguments = arguments[int(part)]
        else:
            return _MISSING
    return arguments


def _values(arguments: Any) -> int:
    """How many values the call gives."""
    if isinstance(arguments, dict | list) and arguments:
        each = arguments.values() if isinstance(arguments, dict) else arguments
        return sum(map(_values, each))
    return 1


def card_of(
    found: Allowed, tool: str, arguments: dict[str, Any], words: dict[str, Any] | None, call: str
) -> dict[str, Any]:
    """What the app draws (`Decision.candidate`). `before`, `setting` and `affects`: the agent's
    words; None: it said none, or that the value couldn't be read. `after`: the argument it named,
    `argument`, as it is in the call, which gives `others` besides."""
    shown = redact(arguments)
    said = redact(words or {})
    unit = f" {said['unit']}" if said.get("unit") else ""
    after = _at(shown, said["argument"]) if said.get("argument") else _MISSING
    if after is not _MISSING and not isinstance(after, str):
        after = json.dumps(after, ensure_ascii=False)
    before = said.get("before")
    card = {
        "heading": f"Change {found.title}",
        "confirm": CONFIRM,
        "connection": found.name,
        "environment": found.environment,
        "asks": "Production always asks." if found.production else "You asked to be asked.",
        "tool": tool,
        "arguments": _plain(json.dumps(shown, indent=2, ensure_ascii=False)),
        "hidden": shown != arguments,
        "setting": _plain(said["setting"]) if words else None,
        "before": None if before is None else _plain(f"{before}{unit}"),
        "after": None if after is _MISSING else _plain(f"{after}{unit}"),
        "affects": _plain(said["affects"]) or None if words else None,
        "argument": None if after is _MISSING else _plain(said["argument"]),
        "others": 0
        if after is _MISSING
        else _values(arguments) - _values(_at(arguments, said["argument"])),
        "call": call,
        "seal": found.seal,
    }
    version = hashlib.sha256(json.dumps(card, sort_keys=True).encode()).hexdigest()[:16]
    return {**card, "version": version}


def _line(text: str) -> str:
    """An agent's words on one line, which can't pass for a part of the card in Markdown."""
    return re.sub(r"([`\[\]<>\\])", r"\\\1", " ".join(text.split()))


def question_of(card: dict[str, Any]) -> tuple[str, list[str], None]:
    """The card as a text, for the dashboard and the command line, with its two answers."""
    unknown = "not known: it couldn't be read" if card["setting"] else "not known"
    told = {
        "Setting": card["setting"],
        "Now": card["before"] if card["before"] is not None else unknown,
        "After": card["after"],
        "Besides": f"the call gives {others} more: {card['argument']} is the one above"
        if (others := card["others"])
        else None,
        "Affects": card["affects"],
    }
    lines = [f"{card['heading']} ({card['environment']})?"]
    lines += [f"- {name}: {_line(text)}" for name, text in told.items() if text is not None]
    if card["hidden"]:
        lines.append("- What looks like a secret in it is hidden")
    fence = decisions.fence(card["arguments"])
    lines += [f"- The call: `{card['tool']}`", "", fence, card["arguments"], fence]
    return "\n".join(lines), [CONFIRM, CANCEL], None


# -- the owner's answer ---------------------------------------------------------------------------


def run_out(store: Store) -> list[decisions.Decision]:
    """Close the cards that waited longer than EXPIRES; those closed now."""
    with store.transaction() as conn:
        rows: list[sqlite3.Row] = conn.execute(
            "UPDATE decisions SET state = ?, note = ?, closed_at = ?"
            " WHERE kind = ? AND state = ? AND created_at < ? RETURNING *",
            (decisions.WITHDRAWN, RAN_OUT, now(), KIND, decisions.OPEN, _since()),
        ).fetchall()
    return [decisions.Decision.from_row(row) for row in rows]


def ran_out(card: decisions.Decision) -> str:
    """What its agent is told of a card that run_out closed."""
    about = f"Decision #{card.id} — {(card.candidate or {}).get('heading')}"
    return f"{about}\nIt {RAN_OUT}. Go on without it, and say so; ask again only if it is needed."


def _about(decision: decisions.Decision) -> str:
    """The first line of the answer's message."""
    card = decision.candidate or {}
    return f"Decision #{decision.id} — {card.get('heading')} ({card.get('environment')})"


def prepare(
    store: Store,
    decision: decisions.Decision,
    agent: Agent,
    given: Any,
    version: str | None = None,
    overnight: bool = False,
) -> tuple[str, decisions.Delivery]:
    """The answer (decisions.answer's `prepare`): CONFIRM lets the agent make that call, once; any
    other text refuses it, and tells the agent what to do instead. `version`: of the card the owner
    saw; `overnight`: overnight mode answers. Raises ValueError, and the card stays, when what the
    owner let agents do has changed since."""
    chosen = decisions.choose(decision.options, given)
    card = decision.candidate or {}
    about = f"{_about(decision)}\n"
    if chosen != CONFIRM or overnight:
        said = "The owner said no: nothing was changed. Go on without it, and don't try it another way."
        if overnight:
            said = f"Overnight mode answered for the owner. {said}"
        elif chosen != CANCEL:
            said += f"\nThe owner says: {chosen}"
        return CANCEL if overnight else chosen, decisions.Delivery(about + said)
    if decision.created_at < _since():
        raise ValueError(f"decision #{decision.id} {RAN_OUT}")
    if version is not None and version != card["version"]:
        raise ValueError("this is another card than the one you saw: look again")
    found = connection_access.find(store, card["connection"], agent.project)
    if found is None or found.seal != card["seal"]:
        raise ValueError(f"{card['connection']} has changed since this was asked: cancel it")
    if found.access not in (ASK, ALLOW):
        raise ValueError(
            f"agents may no longer change {found.name}: allow it first, or cancel this"
        )
    said = (
        f"The owner confirmed it. Make the call now: `{PREFIX}{found.name}__{card['tool']}`, with the same"
        " arguments as before. It runs once; anything else asks again."
    )
    if not card["hidden"] and len(card["arguments"]) <= REPEATED_CHARS:
        fence = decisions.fence(card["arguments"])
        said += f"\n{fence}json\n{card['arguments']}\n{fence}"
    said += "\nThen read the value again, and say whether it took."
    return chosen, decisions.Delivery(about + said)
