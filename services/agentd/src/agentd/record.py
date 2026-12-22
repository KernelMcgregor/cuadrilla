"""The full record of every chat (table `chat_record`, ADR 0014): what was said and done in
it, in one shape whatever program ran the agents, kept until the chat is deleted.

The providers' own session files are not the history: each has its own format, and Claude Code
deletes its files after 30 days. The runner writes an agent's turns here (`message`, `reply`,
`tool`, `run_ended`), messages.py the team's messages (`team_message`). The agent's log
(`events`) is something else: short lines on how a turn goes, cut to a length.

`search` finds text in a project's chats. `summary` tells an agent its own conversation again
when the provider's session is gone (runner.execute).
"""

from __future__ import annotations

import json
import re
import sqlite3
from collections import Counter
from dataclasses import asdict, dataclass
from typing import Any

from . import config
from .models import COMPACT, NOTIFICATION, Agent, Run, RunStatus, ToolCall
from .redact import redact
from .store import Store, now

MESSAGE, REPLY, TOOL, TEST, TEAM = "message", "reply", "tool", "test", "team"
NOTICE, ERROR, NOTE = "notification", "error", "note"
USER, SYSTEM = "user", "system"  # authors that are no agent (system: openfleet itself)

# Messages and replies are kept whole; a tool's input and output can be files, so they are cut.
INPUT_LIMIT, OUTPUT_LIMIT = 20_000, 4_000


@dataclass
class Entry:
    id: int
    chat_id: str
    agent_id: str
    ts: str
    kind: str
    author: str
    text: str
    project: str | None = None
    run_id: int | None = None
    provider: str | None = None
    recipient: str | None = None
    message_id: int | None = None
    tool: str | None = None
    call_id: str | None = None
    ok: bool | None = None
    output: str | None = None

    @classmethod
    def from_row(cls, row: sqlite3.Row) -> Entry:
        names = cls.__dataclass_fields__
        entry = cls(**{key: value for key, value in dict(row).items() if key in names})
        entry.ok = None if entry.ok is None else bool(entry.ok)
        return entry

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def clip(text: str, limit: int) -> str:
    """`text` cut to about `limit` characters in its middle: a command's outcome is at its end."""
    if len(text) <= limit:
        return text
    head = limit // 3
    tail = limit - head
    return f"{text[:head]}\n… [{len(text) - limit} characters left out] …\n{text[-tail:]}"


# -- test runs ----------------------------------------------------------------------------

_SHELL = re.compile(r"""^\S*sh\s+-l?c\s+(['"])(.*)\1$""", re.DOTALL)
_TEST = re.compile(
    r"""(?:(?:\w+=\S*|sudo|time|env|npx|bunx|timeout\s+\S+|(?:uv|poetry|pdm|pipenv|hatch)\s+run
          |(?:npm|pnpm|yarn)\s+(?:exec|dlx)|python[\d.]*\s+-m|bundle\s+exec)(?:\s+-\S+)*\s+)*
        (?:\S*/)?
        (?:pytest|py\.test|unittest|vitest|jest|mocha|rspec|phpunit|ctest|tox|nox
          |playwright\s+test|node\s+--test
          |(?:npm|pnpm|yarn|bun)(?:\s+(?:(?:--filter|--dir|--prefix|--workspace|-F|-C|-w)\s+\S+|-\S+))*
            (?:\s+run)?\s+test(?::\S+)?
          |(?:go|cargo|swift|dotnet|deno|mix|mvn|gradle|gradlew)\s+test|cargo\s+nextest
          |make\s+(?:test|check)[\w-]*)
        (?:\s|$)""",
    re.VERBOSE,
)


def is_test_run(command: str) -> bool:
    """Whether a command line runs a test suite: one of its commands is a known runner."""
    if wrapped := _SHELL.match(command.strip()):
        command = wrapped.group(2)
    parts = re.split(r"&&|\|\||[;|\n]", command)
    return any(_TEST.match(part.strip().lstrip("( ")) for part in parts)


# -- writing ------------------------------------------------------------------------------


def _chat_of(conn: sqlite3.Connection, agent_id: str) -> sqlite3.Row | None:
    """The agent's `project` and `provider`, and its `chat`: the agent at the top of its tree
    within the project (core/chats.py). None: there is no such agent."""
    return conn.execute(
        "WITH RECURSIVE up(id, parent_id, project, depth) AS ("
        " SELECT id, parent_id, project, 0 FROM agents WHERE id = ?"
        " UNION SELECT a.id, a.parent_id, a.project, up.depth + 1 FROM agents a"
        " JOIN up ON a.id = up.parent_id AND a.project IS up.project WHERE up.depth < 100)"
        " SELECT a.project, a.provider, (SELECT id FROM up ORDER BY depth DESC LIMIT 1) AS chat"
        " FROM agents a WHERE a.id = ?",
        (agent_id, agent_id),
    ).fetchone()


def _add(
    conn: sqlite3.Connection, agent_id: str, kind: str, author: str, text: str, **more: Any
) -> None:
    """Write one entry of the agent's conversation; nothing for an agent that is gone."""
    chat = _chat_of(conn, agent_id)
    if chat is None:
        return
    values = {
        "project": chat["project"],
        "chat_id": chat["chat"],
        "agent_id": agent_id,
        "ts": now(),
        "provider": chat["provider"],
        "kind": kind,
        "author": author,
        "text": text,
        **more,
    }
    conn.execute(
        f"INSERT INTO chat_record ({', '.join(values)}) VALUES ({', '.join('?' * len(values))})",
        tuple(values.values()),
    )


def _has(conn: sqlite3.Connection, run_id: int, *kinds: str) -> bool:
    marks = ", ".join("?" * len(kinds))
    query = f"SELECT 1 FROM chat_record WHERE run_id = ? AND kind IN ({marks}) LIMIT 1"
    return conn.execute(query, (run_id, *kinds)).fetchone() is not None


_WAKE = re.compile(r"Answer the blocking message (\d+) from \S+ \(post_message\)\.")


def wake_prompt(message_id: int, sender_id: str) -> str:
    """The prompt of the turn a blocking team message starts (core/bus.py). The message itself
    is in the record (team_message), so this line is not."""
    return f"Answer the blocking message {message_id} from {sender_id} (post_message)."


def _wakes(conn: sqlite3.Connection, prompt: str) -> bool:
    found = _WAKE.fullmatch(prompt)
    query = "SELECT 1 FROM chat_record WHERE message_id = ?"
    return bool(found and conn.execute(query, (int(found.group(1)),)).fetchone())


def _add_message(conn: sqlite3.Connection, run: Run, kind: str, sender: str | None) -> None:
    """What started the run, once: the owner's message, another agent's, or a notification."""
    if _has(conn, run.id, MESSAGE, TEAM, NOTICE):
        return
    if kind == NOTIFICATION:
        _add(conn, run.agent_id, NOTICE, SYSTEM, run.prompt, run_id=run.id)
    elif sender and _wakes(conn, run.prompt):
        return
    elif sender:
        _add(conn, run.agent_id, TEAM, sender, run.prompt, run_id=run.id, recipient=run.agent_id)
    else:
        _add(conn, run.agent_id, MESSAGE, USER, run.prompt, run_id=run.id)


def message(store: Store, run: Run) -> None:
    """Record what started the run, as its turn begins. A compaction is no part of the chat."""
    meta = store.meta(run.id)
    if meta.kind != COMPACT:
        with store.transaction() as conn:
            _add_message(conn, run, meta.kind, meta.sender)


def reply(store: Store, run: Run, text: str) -> None:
    with store.connection() as conn:
        _add(conn, run.agent_id, REPLY, run.agent_id, text, run_id=run.id)


def note(store: Store, run: Run, text: str) -> None:
    """A line of openfleet's own in the chat."""
    with store.connection() as conn:
        _add(conn, run.agent_id, NOTE, SYSTEM, text, run_id=run.id)


def tool(store: Store, run: Run, call: ToolCall) -> None:
    """Record a tool use, or, for a call recorded before (the same id), how it ended.
    Tokens of known formats are left out (redact.py), before the cut."""
    ok = None if call.ok is None else int(call.ok)
    output = None if call.output is None else clip(redact(call.output), OUTPUT_LIMIT)
    with store.connection() as conn:
        if call.name is None:
            conn.execute(
                "UPDATE chat_record SET ok = ?, output = ? WHERE run_id = ? AND call_id = ?",
                (ok, output, run.id, call.id),
            )
            return
        given = redact(call.input)
        command = given.get("command") if isinstance(given, dict) else None
        if isinstance(command, list):  # as an argument list
            command = " ".join(str(word) for word in command)
        if isinstance(command, str):
            text = command
        elif isinstance(given, str):
            text = given
        else:
            text = "" if given is None else json.dumps(given, ensure_ascii=False, default=str)
        kind = TEST if isinstance(command, str) and is_test_run(command) else TOOL
        _add(
            conn, run.agent_id, kind, run.agent_id, clip(text, INPUT_LIMIT), run_id=run.id,
            tool=call.name, call_id=call.id, ok=ok, output=output,
        )  # fmt: skip


def run_ended(store: Store, run_id: int) -> None:
    """Complete the record of a run that has ended, however it did (core/lifecycle.py): the
    message, when its turn never began; the answer, when none was recorded; why it failed.
    Doing it twice changes nothing."""
    run, meta = store.get_run(run_id), store.meta(run_id)
    if run is None or run.status.active or meta.kind == COMPACT:
        return
    with store.transaction() as conn:
        _add_message(conn, run, meta.kind, meta.sender)
        if run.status is RunStatus.DONE:
            if run.result and not _has(conn, run.id, REPLY):
                _add(conn, run.agent_id, REPLY, run.agent_id, run.result, run_id=run.id)
        elif not _has(conn, run.id, ERROR):
            text = run.error or run.status.value
            _add(conn, run.agent_id, ERROR, SYSTEM, text, run_id=run.id)


def team_message(
    conn: sqlite3.Connection, message_id: int, sender: str, recipient: str, body: str
) -> None:
    """Record a message of messages.py in the transaction that adds it: the team's, or the
    owner's (USER) left for the agent's next turn."""
    owner = sender == USER
    _add(
        conn, recipient if owner else sender, MESSAGE if owner else TEAM, sender, body,
        recipient=recipient, message_id=message_id,
    )  # fmt: skip


# -- reading ------------------------------------------------------------------------------


def entries(
    store: Store, chat_id: str, before: int | None = None, limit: int = 200
) -> tuple[list[Entry], bool]:
    """The chat's latest `limit` entries (before the entry id `before`), oldest first, and
    whether there are earlier ones."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM chat_record WHERE chat_id = ? AND (? IS NULL OR id < ?)"
            " ORDER BY id DESC LIMIT ?",
            (chat_id, before, before, limit + 1),
        ).fetchall()
    return [Entry.from_row(row) for row in reversed(rows[:limit])], len(rows) > limit


SNIPPET = 160  # characters around a match
SHOWN = 3  # matches given per chat


def snippet(text: str, word: str) -> str:
    """One line of `text` around the first `word` in it, in any case."""
    flat = " ".join(text.split())
    at = max(flat.casefold().find(word), 0)
    start = max(0, at - SNIPPET // 3)
    end = start + SNIPPET
    return ("…" if start else "") + flat[start:end] + ("…" if end < len(flat) else "")


def search(store: Store, project: str, query: str) -> dict[str, dict[str, Any]]:
    """The project's chats with an entry that holds every word of `query`, in any case (in
    its text, or a tool's output): {chat_id: {"count", "matches"}}, `matches` the latest
    SHOWN as {id, agent_id, run_id, ts, kind, author, tool, snippet}, the newest first."""
    words = query.casefold().split()
    if not words:
        return {}
    found: dict[str, dict[str, Any]] = {}
    keys = ("id", "agent_id", "run_id", "ts", "kind", "author", "tool")
    with store.connection() as conn:
        # SQLite's own LIKE and lower() know the case of ASCII letters only.
        conn.create_function("fold", 1, str.casefold, deterministic=True)
        has = " AND ".join(["instr(body, ?) > 0"] * len(words))
        rows = conn.execute(
            "SELECT * FROM (SELECT *, fold(text || char(10) || COALESCE(output, '')) AS body"
            f" FROM chat_record WHERE project = ?) WHERE {has} ORDER BY id DESC",
            (project, *words),
        )
        for row in rows:
            chat = found.setdefault(row["chat_id"], {"count": 0, "matches": []})
            chat["count"] += 1
            if len(chat["matches"]) < SHOWN:
                in_text = words[0] in row["text"].casefold()
                shown = row["text"] if in_text else row["output"] or row["text"]
                match = {key: row[key] for key in keys}
                chat["matches"].append({**match, "snippet": snippet(shown, words[0])})
    return found


# -- the summary a new session starts from ---------------------------------------------------

SUMMARY_LIMIT = 24_000  # characters of the turns in a summary, about 6k tokens
FIRST_LIMIT, SAID_LIMIT, REPLY_LIMIT, TEAM_LIMIT = 4_000, 1_500, 2_500, 500
TESTS_SHOWN = 3
OPENING = (
    f"[{config.PROJECT_NAME}] The earlier session of this conversation is not available, so this"
    f" is a new one. Below is a summary of it, from {config.PROJECT_NAME}'s record: its first"
    " message and its latest turns. It is background, not a request: what it describes has"
    " happened. Look at the files for their present state. The new message comes after the line."
)


def _turn(entries: list[Entry], agent_id: str, said_limit: int = SAID_LIMIT) -> str:
    """One turn of the agent (or what reached it between turns) as text: what was said to it,
    the tools it used, counted, its tests, its last reply and how it failed."""
    lines: list[str] = []
    tools = Counter(entry.tool for entry in entries if entry.kind == TOOL)
    tests = [entry for entry in entries if entry.kind == TEST]
    replies = [entry for entry in entries if entry.kind == REPLY]
    for entry in entries:
        if entry.kind == MESSAGE:
            lines.append(f"User: {clip(entry.text, said_limit)}")
        elif entry.kind == NOTICE:
            lines.append(f"Notification: {clip(entry.text, said_limit)}")
        elif entry.kind == TEAM and entry.author == agent_id:
            lines.append(f"You to {entry.recipient}: {clip(entry.text, TEAM_LIMIT)}")
        elif entry.kind == TEAM:
            lines.append(f"{entry.author} to you: {clip(entry.text, said_limit)}")
    if tools:
        used = ", ".join(f"{name} ×{count}" for name, count in tools.most_common())
        lines.append(f"You used: {used}")
    for entry in tests[-TESTS_SHOWN:]:
        outcome = {True: "passed", False: "failed", None: "outcome not known"}[entry.ok]
        lines.append(f"You ran tests: {clip(entry.text, 200)} ({outcome})")
    if replies:
        lines.append(f"You: {clip(replies[-1].text, REPLY_LIMIT)}")
    lines += [f"The turn failed: {clip(e.text, 500)}" for e in entries if e.kind == ERROR]
    return "\n".join(lines)


def _turns(store: Store, agent: Agent, run_id: int) -> list[list[Entry]]:
    """The agent's conversation before the run `run_id`, a list of entries per turn. A turn
    from before the record was kept is made from its run. Of the messages left for it, only
    those an earlier turn got: the run has its own in its prompt, and the rest still wait."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM chat_record WHERE run_id IS NOT ? AND (agent_id = ?"
            " OR (kind = ? AND (recipient = ? OR author = ?)))"
            " AND (message_id IS NULL OR author = ? OR message_id IN (SELECT id FROM messages"
            " WHERE delivered_at IS NOT NULL AND delivered_run_id IS NOT ?)) ORDER BY id",
            (run_id, agent.id, TEAM, agent.id, agent.id, agent.id, run_id),
        ).fetchall()
    turns: dict[Any, list[Entry]] = {}
    for entry in map(Entry.from_row, rows):
        turns.setdefault(entry.run_id or f"entry-{entry.id}", []).append(entry)
    older = []
    runs, meta, _, compactions = store.snapshot(agent.id)
    for run in runs:
        if run.id == run_id or run.id in turns or run.id in compactions or run.status.active:
            continue
        sender = meta[run.id].sender if run.id in meta else None
        notice = run.id in meta and meta[run.id].kind == NOTIFICATION
        kind = NOTICE if notice else TEAM if sender else MESSAGE
        ts = run.started_at or run.created_at
        said = Entry(0, "", agent.id, ts, kind, sender or USER, run.prompt, recipient=agent.id)
        turn = [said]
        if run.result:
            turn.append(Entry(0, "", agent.id, ts, REPLY, agent.id, run.result))
        if run.error:
            turn.append(Entry(0, "", agent.id, ts, ERROR, SYSTEM, run.error))
        older.append(turn)
    # Older code wrote them, or a runner that died: by time, as neither has the other's ids.
    return sorted([*older, *turns.values()], key=lambda turn: turn[0].ts)


def summary(store: Store, agent: Agent, run_id: int) -> str:
    """The agent's conversation before the run `run_id`, told again for a new session, without
    asking a model: its first message and as many of its latest turns as fit; "" when there
    is none."""
    turns = _turns(store, agent, run_id)
    if not turns:
        return ""
    first = _turn(turns[0], agent.id, FIRST_LIMIT)
    kept: list[str] = []
    room = SUMMARY_LIMIT - len(first)
    for turn in reversed(turns[1:]):
        text = _turn(turn, agent.id)
        if len(text) > room:
            break
        room -= len(text)
        if text:
            kept.append(text)
    left_out = len(turns) - 1 - len(kept)
    parts = [OPENING, first]
    if left_out:
        parts.append(f"[{left_out} earlier turn{'' if left_out == 1 else 's'} left out]")
    return "\n\n".join([*parts, *reversed(kept)])


def with_summary(told: str, prompt: str) -> str:
    return f"{told}\n\n---\n\n{prompt}" if told else prompt
