"""Domain records. Plain dataclasses that mirror the SQLite rows."""

from __future__ import annotations

import json
from collections.abc import Collection, Iterable
from dataclasses import dataclass, field, fields
from enum import StrEnum
from typing import Any


class RunStatus(StrEnum):
    WAITING = "waiting"  # queued behind dependencies or an earlier run of the same agent
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"
    STOPPED = "stopped"
    SKIPPED = "skipped"  # a dependency did not succeed

    @property
    def active(self) -> bool:
        return self in (RunStatus.WAITING, RunStatus.RUNNING)


ACTIVE = (RunStatus.WAITING.value, RunStatus.RUNNING.value)

MESSAGE = "message"
NOTIFICATION = "notification"
COMPACT = "compact"  # a turn that compacts the agent's conversation (Orchestrator.compact)
IN_ORDER = (MESSAGE, COMPACT)  # kinds that keep their queue order among themselves
NOTIFY_MODES = ("each", "all")


@dataclass
class Project:
    name: str
    path: str
    base_branch: str  # "": the folder has no Git; its chats work on copies of it (copies.py)
    default_provider: str = "claude"
    created_at: str = ""

    @property
    def git(self) -> bool:
        return bool(self.base_branch)


@dataclass
class Agent:
    id: str
    project: str | None  # None for the top-level orchestrator agent
    name: str
    role: str
    provider: str
    cwd: str
    parent_id: str | None = None
    model: str | None = None
    # Set when the agent owns a worktree; "": it owns a copy of a folder without Git.
    branch: str | None = None
    # What its worktree starts from; of a copy, the agent whose copy it is one of (None: the
    # folder itself).
    base_ref: str | None = None
    session_id: str | None = None  # provider-side conversation id, known after the first run
    permission: str | None = None
    created_at: str = ""
    effort: str | None = None  # explicit override; otherwise from settings
    # The agent's own capabilities, JSON {"<name>": true|false} (capabilities.py); None: none.
    capabilities: str | None = None
    # The paths it may edit, relative to cwd, JSON ["src/api/", ...] (ownership_guard.py);
    # None: no restriction.
    owned_paths: str | None = None
    # The skills routed to it at its spawn, JSON ["renderer-change", ...] (skill_routing.py);
    # None: no routing, it sees every skill.
    skills: str | None = None
    # Plan review (plans.py): 'planning', 'review'; None: not in plan mode.
    plan_state: str | None = None
    # A task lead's workflow, by name (task_workflow.py); None: the built-in `default`.
    workflow: str | None = None
    # At a task's root: the task's estimate in USD (core/ledger.py); None: none.
    estimate_usd: float | None = None
    # A chat's title, on its lead (core/chats.py); None: not started as a chat, nor renamed.
    title: str | None = None
    # What it is for, in one line (agent_names.py); None: whoever started it did not say.
    purpose: str | None = None
    # Not stored: what choosing the provider had to tell (a fallback, a lead that already
    # runs on another one), for the reply to the request that created or found the agent.
    provider_note: str | None = field(default=None, repr=False, compare=False)

    @property
    def owns_worktree(self) -> bool:
        return self.branch is not None

    @property
    def owns_copy(self) -> bool:
        return self.branch == ""


@dataclass
class Run:
    """One turn: a prompt sent to an agent and the answer it produced."""

    id: int
    agent_id: str
    prompt: str
    status: RunStatus = RunStatus.WAITING
    depends_on: list[int] = field(default_factory=list)
    output_schema: dict[str, Any] | None = None
    result: str | None = None
    structured: Any = None
    error: str | None = None
    cost_usd: float | None = None
    pid: int | None = None
    created_at: str = ""
    started_at: str | None = None
    ended_at: str | None = None


TOKEN_FIELDS = ("input_tokens", "output_tokens", "cache_read_tokens", "cache_creation_tokens")
# How full the conversation was after the run, and a compaction the run saw (see Usage).
CONTEXT_FIELDS = (
    "context_tokens",
    "context_window",
    "compact_trigger",
    "compact_pre_tokens",
    "compact_post_tokens",
    "first_context_tokens",
)


@dataclass
class Usage:
    """Tokens and cost of one run, as the provider CLI reported them.

    `input_tokens` excludes cache reads and cache writes for every provider, so
    input + cache_read + cache_creation is the whole prompt. `cumulative` marks figures
    that are totals for the whole session/thread rather than for this run; the runner
    turns those into per-run values before storing them.
    """

    input_tokens: int | None = None
    output_tokens: int | None = None
    cache_read_tokens: int | None = None
    cache_creation_tokens: int | None = None
    cost_usd: float | None = None
    model: str | None = None  # the model the CLI says it used
    cumulative: bool = False
    session_id: str | None = None  # session/thread the run belonged to, when reported
    # The conversation's size after the run: the prompt of its last model request (Claude:
    # input + cache read + cache write of the last main-chain message; Codex: the input of
    # the last request), and the model's context window. Unknown (None) after a compaction
    # that no request followed. Not summed: a property of the session at the run's end.
    context_tokens: int | None = None
    context_window: int | None = None
    # A compaction seen in the run: 'manual' | 'auto', with the sizes the CLI reported
    # (Claude's post_tokens counts the conversation only, not system prompt and tools).
    compact_trigger: str | None = None
    compact_pre_tokens: int | None = None
    compact_post_tokens: int | None = None
    # The conversation's size at the run's first model request (Claude): after a compaction,
    # what it really left, system prompt and tools included. Unknown for Codex.
    first_context_tokens: int | None = None

    def __add__(self, other: Usage) -> Usage:
        def add(a: Any, b: Any) -> Any:
            return b if a is None else a if b is None else a + b

        return Usage(
            *(add(getattr(self, key), getattr(other, key)) for key in (*TOKEN_FIELDS, "cost_usd")),
            model=other.model or self.model,
        )

    def since(self, earlier: Usage) -> Usage:
        """Per-run figures from a session total and the running total before this run.

        Never negative: when a reported figure is lower than what came before (the session
        or thread was started over) the reported figures are taken as this run's own.
        """
        keys = (*TOKEN_FIELDS, "cost_usd")
        delta = {key: (getattr(self, key), getattr(earlier, key) or 0) for key in keys}
        if any(now is not None and now < before - 1e-9 for now, before in delta.values()):
            return Usage(**{key: getattr(self, key) for key in keys}, model=self.model)
        values = {
            key: None if now is None else now - before for key, (now, before) in delta.items()
        }
        if values["cost_usd"] is not None:
            values["cost_usd"] = round(values["cost_usd"], 8)
        return Usage(**values, model=self.model)

    def tokens(self) -> dict[str, int] | None:
        """The four token counts with short keys, or None when none were reported."""
        if all(getattr(self, key) is None for key in TOKEN_FIELDS):
            return None
        short = ("in", "out", "cache_read", "cache_write")
        return {
            name: getattr(self, key) or 0 for name, key in zip(short, TOKEN_FIELDS, strict=True)
        }

    @property
    def cost(self) -> float | None:
        return None if self.cost_usd is None else round(self.cost_usd, 4)


def running_total(runs: Iterable[Run], usage: dict[int, Usage]) -> Usage:
    """Tokens and cost of an agent's runs so far, walking them in id order.

    A run with a usage record adds its own figures. A run without one but with a cost was
    written by code from before usage records (possibly still running next to newer code):
    its `cost_usd` is Claude's running total for the session, so it raises the total to at
    least that value instead of adding to it.
    """
    total = Usage()
    for run in sorted(runs, key=lambda run: run.id):
        if run.id in usage:
            total = total + usage[run.id]
        elif run.cost_usd:
            total.cost_usd = max(total.cost_usd or 0, run.cost_usd)
    return total


def spent(runs: Iterable[Run], usage: dict[int, Usage]) -> Usage:
    """Tokens and cost of the runs of any number of agents: each agent's running_total,
    added up. Every run counts, compactions too, whatever happened to its agent since."""
    by_agent: dict[str, list[Run]] = {}
    for run in runs:
        by_agent.setdefault(run.agent_id, []).append(run)
    total = Usage()
    for agent_runs in by_agent.values():
        total = total + running_total(agent_runs, usage)
    return total


def answers(runs: Iterable[Run], compactions: Collection[int]) -> list[Run]:
    """The runs that answer something: all but compaction runs (`compactions`, from
    Store.compactions, read after the runs). A compaction is housekeeping: it is never an
    agent's answer, last run or status, nor the result a `{{result:…}}` reference means."""
    return [run for run in runs if run.id not in compactions]


def turn_order(run: Run) -> tuple[str, int]:
    """Sort key for the order in which runs took their turns: an automatic compaction runs
    ahead of messages queued before it (lower ids). By start time, then id (a tie within
    one second is taken in id order)."""
    return (run.started_at or "", run.id)


def context_now(
    runs: Iterable[Run], usage: dict[int, Usage], session_id: str | None
) -> Usage | None:
    """The usage record that tells how full the agent's conversation is now: that of its
    latest run (in the order they ran, see turn_order) in the current session with a size
    or a compaction. A compaction that no request followed leaves the size unknown
    (context_tokens None, compact_trigger set): an older figure would be stale. None when
    no run in the session reported either."""
    if not session_id:
        return None
    for run in sorted(runs, key=turn_order, reverse=True):
        record = usage.get(run.id)
        if record is None or record.session_id != session_id:
            continue
        if record.context_tokens is not None or record.compact_trigger:
            return record
    return None


def from_row[T](cls: type[T], row: Any) -> T:
    """Build a record from a database row, ignoring columns a newer version added."""
    names = {f.name for f in fields(cls)}
    return cls(**{key: value for key, value in dict(row).items() if key in names})


@dataclass
class FileEdit:
    """One file a tool call wrote (ToolCall.edits). A provider fills in what its CLI reports;
    edits.Files completes the rest from the file itself."""

    path: str
    change: str | None = None  # add | update | delete
    old_path: str | None = None  # of a file that was moved
    added: int | None = None  # lines; None: not known (e.g. a binary file)
    removed: int | None = None
    # Unified, from its first `@@` (a provider may leave the header); "": nothing changed; None:
    # not known.
    diff: str | None = None
    # The file's text before and after, when the CLI reports them (None: no such file). They
    # only make the diff and are not kept.
    texts: tuple[str | None, str | None] | None = None


@dataclass
class ToolCall:
    """One use of a tool, the same for every provider (record.py keeps it). A provider that
    reports the call and its outcome apart gives both the same `id`."""

    name: str | None = None  # as the program names it; None: only the outcome, by `id`
    input: Any = None  # its arguments; a shell tool's have the command line as `command`
    id: str | None = None
    ok: bool | None = None  # None: not known (yet)
    output: str | None = None
    exit_code: int | None = None  # of a command, when the CLI reports it
    duration_ms: int | None = None  # None: the runner measures it, from the call to its outcome
    edits: list[FileEdit] = field(default_factory=list)  # the files it wrote, once it succeeded


# Event kind of a request for the owner's approval (`ask`): the program would ask, and nobody is
# there. The runner answers it from what the owner allowed (approvals.py) or stops the turn.
ASK = "ask"
# Event kind of a call refused because the owner must sign in to its MCP server (`text`) again.
SIGN_IN = "sign_in"

# Event kind of the program's answer to what tools its MCP servers offer now (`offered`), which the
# runner asks for before it decides a held call (outside_changes.py).
MCP_TOOLS = "mcp_tools"

# Event kinds of a turn whose hooks the runner gives on the stream (providers/stream_hooks.py): the
# program took them (`is_error`: it did not), and it asks for one to be run (`hook`).
HOOKS_TAKEN = "hooks_taken"
HOOK_CALL = "hook_call"


@dataclass(frozen=True)
class HookCall:
    """`id`: of the program's request; `hook`: which one; `input`: what a hook reads on stdin."""

    id: str
    hook: str
    input: Any


@dataclass(frozen=True)
class Ask:
    """What a program asks approval for: its tool, and what it would do with it (the command, the
    file, the address, else the tool's arguments as JSON). Two are the same request when both
    agree."""

    tool: str
    what: str
    command: bool = field(default=False, compare=False)  # `what` is a shell command
    # How the program names the request it waits for an answer to; None: it refused by itself.
    id: str | None = field(default=None, compare=False)
    input: Any = field(default=None, compare=False)  # as the program gave it

    @classmethod
    def of(cls, tool: str, given: Any, request: str | None = None) -> Ask:
        named = given if isinstance(given, dict) else {}
        for key in ("command", "file_path", "notebook_path", "url"):
            if isinstance(named.get(key), str):
                return cls(tool, named[key], key == "command", request, given)
        shown = {key: value for key, value in named.items() if key != "description"} or given
        return cls(tool, json.dumps(shown, sort_keys=True, default=str), False, request, given)


# Event kind of a tool call that ended without an error: `call` has the outcome. It goes in
# the chat's record only, not in the agent's log.
TOOL_DONE = "tool_done"


# A step's state in an agent's checklist (checklists.py). REMOVED only in a change: the step goes.
PENDING, IN_PROGRESS, DONE, REMOVED = "pending", "in_progress", "done", "removed"


@dataclass
class Step:
    text: str | None  # None: as it was (a change to a step known by its key)
    state: str | None = PENDING  # None: as it was
    key: str | None = None  # the CLI's own id of the step, when it has one


@dataclass
class Checklist:
    """What a CLI's todo or plan event says: the agent's whole list, or, with `merge`, a change
    to the steps named by their keys."""

    steps: list[Step] = field(default_factory=list)
    merge: bool = False


# Event kind of such a report: `checklist` has it. It is not part of the agent's log.
CHECKLIST = "checklist"


@dataclass
class Event:
    """A normalised, provider-independent line of agent activity."""

    # session | text | tool | tool_result | result | error | info; parsers also yield
    # `context` (usage.context_tokens/model of a model request) and `compact` (a compaction,
    # text and usage.compact_*), which the runner keeps on the run's usage, not as events,
    # `tool_done` (TOOL_DONE) and `checklist` (CHECKLIST).
    kind: str
    text: str = ""
    session_id: str | None = None
    cost_usd: float | None = None
    is_error: bool = False
    structured: Any = None
    model: str | None = None  # the model the CLI reports, when it does (session events)
    usage: Usage | None = None  # on result, context and compact events
    windows: dict[str, int] | None = None  # on result events: context window per model
    # On session events: the MCP servers' statuses the CLI reports, name -> status (None:
    # it reports none).
    mcp: dict[str, str] | None = None
    call: ToolCall | None = None  # on tool, tool_result and tool_done events
    checklist: Checklist | None = None  # on checklist events
    ask: Ask | None = None  # on ask events
    # On mcp_tools events: {server: [{"name", "annotations"}]}.
    offered: dict[str, list[dict[str, Any]]] | None = None
    hook: HookCall | None = None  # on hook_call events
    id: int = 0
    run_id: int = 0
    agent_id: str = ""
    ts: str = ""
