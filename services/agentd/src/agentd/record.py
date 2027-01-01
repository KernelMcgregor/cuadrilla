"""The full record of every chat (table `chat_record`, ADR 0014): what was said and done in
it, in one shape whatever program ran the agents, kept until the chat is deleted. An `edit` holds
the files it wrote with their diffs; the consecutive commands of an agent's turn are one entry.

The providers' own session files are not the history: each has its own format, and Claude Code
deletes its files after 30 days. The runner writes an agent's turns here (`message`, `reply`,
`tool`, `run_ended`), messages.py the team's messages (`team_message`). The agent's log
(`events`) is something else: short lines on how a turn goes, cut to a length.

`search` finds text in a project's chats. `summary` tells an agent its own conversation again
when the provider's session is gone (runner.execute).
"""

from __future__ import annotations

import contextlib
import json
import re
import sqlite3
from collections import Counter
from collections.abc import Collection
from dataclasses import asdict, dataclass, replace
from datetime import datetime, timedelta
from typing import Any

from . import config, done_rounds, step_runs
from .models import COMPACT, NOTIFICATION, Agent, FileEdit, Run, RunStatus, ToolCall
from .providers import kit
from .redact import redact, redact_diff
from .store import Store, chat_of, now

MESSAGE, REPLY, TOOL, TEST, TEAM = "message", "reply", "tool", "test", "team"
COMMAND, EDIT = "command", "edit"  # tool uses with a kind of their own, as TEST is
COMMANDS = "commands"  # consecutive COMMANDs and TESTs as one entry (`entries`), never a row
NOTICE, ERROR, NOTE = "notification", "error", "note"
USER, SYSTEM = "user", "system"  # authors that are no agent (system: cuadrilla itself)

# Messages and replies are kept whole; a tool's input and output can be files, so they are cut.
INPUT_LIMIT, OUTPUT_LIMIT = 20_000, 4_000
DIFF_LIMIT, DIFFS_LIMIT = 20_000, 100_000  # characters of one file's diff, and of an edit's all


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
    exit_code: int | None = None
    duration_ms: int | None = None
    # Of an EDIT, a dict per file: path, change, old_path, added, removed, diff, truncated.
    edits: list[dict[str, Any]] | None = None
    commands: list[Entry] | None = None  # of COMMANDS, in order
    # Of the REPLY that is its run's structured answer: `data`, and what the text says around it
    # (`said`). Read from the run, so no column.
    answer: dict[str, Any] | None = None

    @classmethod
    def from_row(cls, row: sqlite3.Row) -> Entry:
        names = cls.__dataclass_fields__
        entry = cls(**{key: value for key, value in dict(row).items() if key in names})
        entry.ok = None if entry.ok is None else bool(entry.ok)
        entry.edits = json.loads(row["edits"]) if row["edits"] else None
        return entry

    @classmethod
    def batch(cls, commands: list[Entry]) -> Entry:
        """Consecutive commands as one entry, with the first one's id: `ok` False when one
        failed, True when all succeeded."""
        outcomes = {command.ok for command in commands}
        ok = False if False in outcomes else None if None in outcomes else True
        return replace(
            commands[0], kind=COMMANDS, text="", ok=ok, commands=commands,
            tool=None, call_id=None, output=None, exit_code=None, duration_ms=None,
        )  # fmt: skip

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
    return any(_TEST.match(part) for part in _parts(command))


def _parts(command: str) -> list[str]:
    """The commands of a command line."""
    if wrapped := _SHELL.match(command.strip()):
        command = wrapped.group(2)
    return [part.strip().lstrip("( ") for part in re.split(r"&&|\|\||[;|\n]", command)]


# -- writing ------------------------------------------------------------------------------


def _add(
    conn: sqlite3.Connection, agent_id: str, kind: str, author: str, text: str, **more: Any
) -> int | None:
    """Write one entry of the agent's conversation and return its id; nothing for an agent that
    is gone."""
    chat = chat_of(conn, agent_id)
    if chat is None:
        return None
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
    return conn.execute(
        f"INSERT INTO chat_record ({', '.join(values)}) VALUES ({', '.join('?' * len(values))})",
        tuple(values.values()),
    ).lastrowid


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
    own = step_runs.is_own(conn, run.id) or done_rounds.is_own(conn, run.id)  # cuadrilla's
    if kind == NOTIFICATION or own:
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
    """A line of cuadrilla's own in the chat."""
    with store.connection() as conn:
        _add(conn, run.agent_id, NOTE, SYSTEM, text, run_id=run.id)


def chat_note(conn: sqlite3.Connection, chat_id: str, text: str) -> None:
    """A line of cuadrilla's own in the chat, about no turn of it."""
    _add(conn, chat_id, NOTE, SYSTEM, text)


def chat_error(conn: sqlite3.Connection, chat_id: str, text: str) -> None:
    """Something of cuadrilla's own that failed in the chat, about no turn of it."""
    _add(conn, chat_id, ERROR, SYSTEM, text)


def _edits(edits: list[FileEdit]) -> str:
    """The files of an edit as they are kept (JSON): tokens of known formats left out, each diff
    cut after a whole line."""
    room = DIFFS_LIMIT
    kept = []
    for edit in edits:
        entry = asdict(replace(edit, path=redact(edit.path), old_path=redact(edit.old_path)))
        del entry["texts"]
        diff = None if edit.diff is None else redact_diff(edit.diff)
        limit = min(DIFF_LIMIT, room)
        entry["truncated"] = diff is not None and len(diff) > limit
        if entry["truncated"]:
            diff = diff[: diff.rfind("\n", 0, limit) + 1]
        entry["diff"] = diff
        room -= len(diff or "")
        kept.append(entry)
    return json.dumps(kept, ensure_ascii=False)


def _open_batch(conn: sqlite3.Connection, run: Run) -> int | None:
    """The batch a command of the run goes on with: that of the agent's last entry in it, None
    when that was no command."""
    row = conn.execute(
        "SELECT batch FROM chat_record WHERE run_id = ? AND agent_id = ? ORDER BY id DESC LIMIT 1",
        (run.id, run.agent_id),
    ).fetchone()
    return row["batch"] if row else None


def tool(store: Store, run: Run, call: ToolCall) -> None:
    """Record a tool use, or, for a call recorded before (the same id), how it ended. With the
    files it wrote it is an EDIT. Tokens of known formats are left out (redact.py), before the
    cut."""
    ended = {
        "ok": None if call.ok is None else int(call.ok),
        "output": None if call.output is None else clip(redact(call.output), OUTPUT_LIMIT),
        "exit_code": call.exit_code,
        "duration_ms": call.duration_ms,
    }
    if call.edits:
        ended["edits"] = _edits(call.edits)
    with store.transaction() as conn:
        if call.name is None:
            if call.edits:
                ended["kind"] = EDIT
            conn.execute(
                f"UPDATE chat_record SET {', '.join(f'{key} = ?' for key in ended)}"
                " WHERE run_id = ? AND call_id = ?",
                (*ended.values(), run.id, call.id),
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
        kind = EDIT if call.edits else TOOL
        if isinstance(command, str):
            kind = TEST if is_test_run(command) else COMMAND
            ended["batch"] = _open_batch(conn, run)
        entry_id = _add(
            conn, run.agent_id, kind, run.agent_id, clip(text, INPUT_LIMIT), run_id=run.id,
            tool=call.name, call_id=call.id, **ended,
        )  # fmt: skip
        if kind in (TEST, COMMAND) and ended["batch"] is None:
            conn.execute("UPDATE chat_record SET batch = id WHERE id = ?", (entry_id,))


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


def _answer(replies: list[tuple[int, str]], structured: Any) -> tuple[int, dict[str, Any]] | None:
    """Which of a run's replies (id, text) is its structured answer, and that as Entry.answer:
    the one that holds the data, else the last, which the program gave the data beside. While the
    run has no data of its own (`structured`), its last reply when that is JSON."""
    split = [(reply_id, text, kit.split_json(text)) for reply_id, text in replies]
    reply_id, text, found = next(
        (each for each in reversed(split) if each[2] and each[2][1] == structured), split[-1]
    )
    said, data = found or (text, None)
    data = data if structured is None else structured
    return (reply_id, {"data": data, "said": said}) if isinstance(data, (dict, list)) else None


def _answers(conn: sqlite3.Connection, run_ids: set[int]) -> dict[int, dict[str, Any]]:
    """The structured answers of those of the runs that were asked for one, by their reply's id."""
    marks = ", ".join("?" * len(run_ids))
    asked = conn.execute(
        f"SELECT id, structured FROM runs WHERE id IN ({marks}) AND output_schema IS NOT NULL",
        tuple(run_ids),
    ).fetchall()
    replies: dict[int, list[tuple[int, str]]] = {row["id"]: [] for row in asked}
    for row in conn.execute(
        "SELECT id, run_id, text FROM chat_record WHERE kind = ?"
        f" AND run_id IN ({', '.join('?' * len(replies))}) ORDER BY id",
        (REPLY, *replies),
    ):
        replies[row["run_id"]].append((row["id"], row["text"]))
    answers = {}
    for row in asked:
        structured = json.loads(row["structured"]) if row["structured"] else None
        said = replies[row["id"]]
        if said and (found := _answer(said, structured)):
            answers[found[0]] = found[1]
    return answers


def entries(
    store: Store, chat_id: str, before: int | None = None, limit: int = 200
) -> tuple[list[Entry], bool]:
    """The chat's latest `limit` entries (before the entry id `before`), oldest first, and
    whether there are earlier ones. Consecutive commands of one agent are one entry (COMMANDS),
    in the place of the first and always whole; a notification that agents finished is in words."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM chat_record WHERE chat_id = ? AND (? IS NULL OR id < ?)"
            " AND (batch IS NULL OR batch = id) ORDER BY id DESC LIMIT ?",
            (chat_id, before, before, limit + 1),
        ).fetchall()
        shown = rows[:limit]
        batches: dict[int, list[Entry]] = {row["id"]: [] for row in shown if row["batch"]}
        for row in conn.execute(
            f"SELECT * FROM chat_record WHERE batch IN ({', '.join('?' * len(batches))})"
            " ORDER BY id",
            tuple(batches),
        ):
            batches[row["batch"]].append(Entry.from_row(row))
        said = {row["run_id"] for row in shown if row["kind"] == REPLY and row["run_id"]}
        answers = _answers(conn, said)
        found = [
            Entry.batch(batches[row["id"]]) if row["id"] in batches else Entry.from_row(row)
            for row in reversed(shown)
        ]
        _in_words(conn, chat_id, [entry for entry in found if entry.kind == NOTICE])
    for entry in found:
        entry.answer = answers.get(entry.id)
    return found, len(rows) > limit


def last_said(store: Store, agent_id: str) -> Entry | None:
    """The agent's last reply, or why its last turn failed when that came after it."""
    with store.connection() as conn:
        row = conn.execute(
            "SELECT * FROM chat_record WHERE agent_id = ? AND kind IN (?, ?)"
            " AND run_id IS NOT NULL ORDER BY id DESC LIMIT 1",
            (agent_id, REPLY, ERROR),
        ).fetchone()
        if row is None:
            return None
        entry = Entry.from_row(row)
        if entry.kind == REPLY and entry.run_id is not None:
            answers = _answers(conn, {entry.run_id})
            entry.answer = answers.get(entry.id)
    return entry


def last_test(store: Store, chat_id: str, repos: Collection[str] = ()) -> Entry | None:
    """The chat's last test run whose outcome is known, unless files were edited after it. In a
    folder of several repositories (`repos`), only edits in those its agent edited count, and of the
    agents' last runs one that failed comes first."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT * FROM chat_record WHERE chat_id = ? AND ((kind = ? AND ok IS NOT NULL)"
            " OR (kind = ? AND ok IS NOT 0)) ORDER BY id DESC",
            (chat_id, TEST, EDIT),
        ).fetchall()
    entries = [Entry.from_row(row) for row in rows]

    def places(entry: Entry) -> set[str]:
        tops = {str(edit["path"]).split("/")[0] for edit in entry.edits or []}
        return (tops & set(repos)) or {""}

    own: dict[str, set[str]] = {}
    for entry in entries:
        if entry.kind == EDIT:
            own.setdefault(entry.agent_id, set()).update(places(entry))

    def about(agent_id: str) -> set[str]:
        """What the agent's tests are about: the repositories it edited, else all there is."""
        return (own.get(agent_id, set()) - {""}) or {"", *repos}

    edited: set[str] = set()
    found: dict[str, Entry] = {}
    for entry in entries:  # the newest first
        if entry.kind == EDIT:
            edited |= places(entry)
        elif entry.agent_id not in found and not edited & about(entry.agent_id):
            found[entry.agent_id] = entry
    runs = list(found.values())
    return next((run for run in runs if run.ok is False), runs[0] if runs else None)


_ENDED = {"done": "finished", "failed": "failed", "stopped": "stopped"}


def _finished(text: str) -> dict[str, Any] | None:
    """The data of a notification that agents finished (notify.render); None for any other text."""
    head, _, body = text.rpartition("\n")
    if not (head.startswith("[orch notification]") and body.startswith('{"agents":')):
        return None
    try:
        return json.loads(body)
    except ValueError:  # cut short
        return None


def _told(data: dict[str, Any], names: dict[str, str]) -> str:
    """Such a notification in words: "core and tests finished; still working: docs"."""

    def listed(ids: list[str]) -> str:
        named = [names.get(each, each) for each in ids]
        return " and ".join(filter(None, [", ".join(named[:-1]), named[-1]]))

    by_end: dict[str, list[str]] = {}
    for agent in [*data["agents"], *data.get("not_shown", [])]:
        ended = _ENDED.get(agent["status"], agent["status"])
        by_end.setdefault(ended, []).append(agent["id"])
    parts = [f"{listed(ids)} {ended}" for ended, ids in by_end.items()]
    if more := data.get("not_shown_more"):
        parts.append(f"{more} more ended")
    if running := data.get("still_running"):
        others = data.get("still_running_more")
        parts.append(f"still working: {listed(running)}" + (f" (+{others})" if others else ""))
    return "; ".join(parts)


def _in_words(conn: sqlite3.Connection, chat_id: str, notices: list[Entry]) -> None:
    """Have the notifications that agents finished say so in words. The agent got its JSON, and
    each agent's answer is its own reply in the record. One of another shape stays as it is."""
    found = [(entry, data) for entry in notices if (data := _finished(entry.text))]
    if not found:
        return
    rows = conn.execute(
        "SELECT id, name FROM agents WHERE project = (SELECT project FROM agents WHERE id = ?)",
        (chat_id,),
    )
    names = {row["id"]: row["name"] for row in rows}
    for entry, data in found:
        with contextlib.suppress(KeyError, TypeError, AttributeError):
            entry.text = _told(data, names) or entry.text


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
    SHOWN as {id, batch, agent_id, run_id, ts, kind, author, tool, snippet}, the newest first
    (`batch`: the id of the COMMANDS entry a command is in)."""
    words = query.casefold().split()
    if not words:
        return {}
    found: dict[str, dict[str, Any]] = {}
    keys = ("id", "batch", "agent_id", "run_id", "ts", "kind", "author", "tool")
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


# -- what each agent did (core/team_view.py) -------------------------------------------------

# A command that makes commits, and the line git prints for each: "[main 1a2b3c4] Fix odds".
_COMMITS = re.compile(
    r"(?:\w+=\S*\s+)*git(?:\s+(?:-[cC]\s+\S+|-\S+))*\s+"
    r"(?:commit|merge|cherry-pick|revert|am)(?=\s|$)"
)
_MADE = re.compile(r"^\[[^\]\n]* ([0-9a-f]{7,64})\] ", re.MULTILINE)
# The line of cuadrilla's own commits (core/git_steps.py).
_OWN_COMMIT = re.compile(r"Committed \d+ files? on `[^`]*`.*? \(([0-9a-f]{7,64})\): ")


@dataclass(frozen=True)
class CommitCommand:
    """A command of an agent that makes commits: those git printed (the ids, abbreviated), and
    when it ran (`until` None: not known to have ended)."""

    agent_id: str
    made: list[str]
    began: datetime
    until: datetime | None


def commit_commands(store: Store, chat_id: str) -> list[CommitCommand]:
    """The commands of the chat's agents that make commits, in order."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT agent_id, ts, text, output, duration_ms FROM chat_record WHERE chat_id = ?"
            " AND kind IN (?, ?) AND instr(text, 'git') > 0 ORDER BY id",
            (chat_id, COMMAND, TEST),
        ).fetchall()
    found = []
    for row in rows:
        if not any(_COMMITS.match(part) for part in _parts(row["text"])):
            continue
        began, took = datetime.fromisoformat(row["ts"]), row["duration_ms"]
        until = None if took is None else began + timedelta(milliseconds=took)
        made = _MADE.findall(row["output"] or "")
        found.append(CommitCommand(row["agent_id"], made, began, until))
    return found


def own_commits(store: Store, chat_id: str) -> list[tuple[str, int]]:
    """The commits cuadrilla itself made in the chat, in order: the id, abbreviated, and that of
    the entry that says so."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT id, text FROM chat_record WHERE chat_id = ? AND kind = ? AND author = ?"
            " ORDER BY id",
            (chat_id, NOTE, SYSTEM),
        ).fetchall()
    return [
        (found.group(1), row["id"]) for row in rows if (found := _OWN_COMMIT.match(row["text"]))
    ]


@dataclass(frozen=True)
class Edited:
    """One file of an EDIT, without its diff, which can be long."""

    entry_id: int
    agent_id: str
    path: str
    change: str | None
    added: int | None
    removed: int | None


def edited_files(store: Store, chat_id: str) -> list[Edited]:
    """The files the chat's agents wrote with their tools, edit by edit, in order."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT chat_record.id, agent_id, json_extract(value, '$.path'),"
            " json_extract(value, '$.change'), json_extract(value, '$.added'),"
            " json_extract(value, '$.removed') FROM chat_record, json_each(chat_record.edits)"
            " WHERE chat_id = ? AND edits IS NOT NULL ORDER BY chat_record.id",
            (chat_id,),
        ).fetchall()
    return [Edited(*row) for row in rows]


def edited_in(store: Store, project: str, paths: Collection[str]) -> dict[str, list[str]]:
    """The chats of the project whose agents wrote each of these files, the last to do so first."""
    with store.connection() as conn:
        rows = conn.execute(
            "SELECT chat_id, json_extract(value, '$.path') AS file"
            " FROM chat_record, json_each(chat_record.edits)"
            " WHERE project = ? AND edits IS NOT NULL"
            " AND file IN (SELECT value FROM json_each(?))"
            " GROUP BY chat_id, file ORDER BY MAX(chat_record.id) DESC",
            (project, json.dumps(sorted(paths))),
        ).fetchall()
    found: dict[str, list[str]] = {}
    for row in rows:
        found.setdefault(row["file"], []).append(row["chat_id"])
    return found


def answer_of(run: Run) -> dict[str, Any] | None:
    """The run's structured answer as Entry.answer; None for a run not asked for one."""
    if run.output_schema is None:
        return None
    found = _answer([(0, run.result or "")], run.structured)
    return found[1] if found else None


# -- the summary a new session starts from ---------------------------------------------------

USES = (TOOL, COMMAND, EDIT)  # counted in a summary; test runs are told one by one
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
    tools = Counter(entry.tool for entry in entries if entry.kind in USES)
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
            "SELECT * FROM chat_record WHERE run_id IS NOT ?"
            " AND NOT (kind IN (?, ?) AND run_id IS NULL) AND (agent_id = ?"  # chat_note: no turn
            " OR (kind = ? AND (recipient = ? OR author = ?)))"
            " AND (message_id IS NULL OR author = ? OR message_id IN (SELECT id FROM messages"
            " WHERE delivered_at IS NOT NULL AND delivered_run_id IS NOT ?)) ORDER BY id",
            (run_id, NOTE, ERROR, agent.id, TEAM, agent.id, agent.id, agent.id, run_id),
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
