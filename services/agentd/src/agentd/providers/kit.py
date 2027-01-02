"""Building blocks shared by the providers. Nothing here knows a provider: each provider
writes its own `invocation()` and its own event mapping, and takes from here what is the
same for every CLI."""

from __future__ import annotations

import json
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .base import (
    CHECKLIST,
    DONE,
    IN_PROGRESS,
    PENDING,
    REMOVED,
    Checklist,
    Event,
    McpServer,
    RunContext,
    Step,
    wired_servers,
)

# The one way to run a CLI briefly. It lives in locate, which probes the CLIs with it and
# holds the install directories it searches; a module of its own would import locate both
# ways round.
from .locate import run_cli as run_cli

# cuadrilla's own MCP server (`mcp__orch__…`), in every agent's turn; a capability's server of
# that name is left out.
OWN_SERVER = "orch"
# Its only tools in the turn of an agent that is not a lead (the server keeps only these for
# such a caller; the providers allow only these).
MESSAGING_TOOLS = ("post_message", "read_inbox", "list_team", "memory_read")
DESCRIBE_CHANGE = "describe_change"  # the tool of every agent with a connection (RunContext.held)


# The permission mode of a small question of cuadrilla's own (base.QuickTurn), on a provider whose
# CLI has no mode of that kind among those it offers: it answers, and changes nothing.
ANSWER = "answer"


# A provider's model list and its note (shown next to the picker; None: nothing to say).
Models = tuple[list[Any], str | None]
MODEL_LIST_RETRY_SECONDS = 600


class ModelCatalog:
    """How a provider class looks up its model list: once per provider object, behind the
    catalog's lock (one per class that declares it). `lookup()` gives the list and its note,
    and handles its own failures; `retry_when(models, note)` says whether that answer is
    asked for again once it is `retry_seconds` old (None: MODEL_LIST_RETRY_SECONDS).

    The answer is kept on the provider object: `_models`, `_models_at` (time.monotonic() of
    the lookup) and `models_note` (read by base.model_choices)."""

    def __init__(
        self,
        lookup: Callable[[], Models],
        retry_when: Callable[[list[Any], str | None], bool],
        retry_seconds: float | None = None,
    ) -> None:
        self.lookup = lookup
        self.retry_when = retry_when
        self.retry_seconds = retry_seconds
        self._lock = threading.Lock()

    def models(self, owner: Any) -> list[Any]:
        """`owner`'s model list."""
        with self._lock:
            models = getattr(owner, "_models", None)
            age = time.monotonic() - getattr(owner, "_models_at", 0.0)
            interval = self.retry_seconds
            if interval is None:
                interval = MODEL_LIST_RETRY_SECONDS
            if models is None or (
                self.retry_when(models, getattr(owner, "models_note", None)) and age >= interval
            ):
                owner._models_at = time.monotonic()
                owner._models, owner.models_note = self.lookup()
            return owner._models

    def forget(self, owner: Any) -> None:
        """Look `owner`'s list up again when it is next asked for, however old it is."""
        with self._lock:
            owner._models = None


class JsonLines:
    """Reads a CLI's output of one JSON object per line: a line that is no JSON object
    becomes an `info` event (none when blank), an object goes to `on_json`."""

    def feed(self, line: str) -> list[Event]:
        try:
            data = json.loads(line)
        except json.JSONDecodeError:
            data = None
        if not isinstance(data, dict):
            return [Event("info", line.strip())] if line.strip() else []
        return self.on_json(data)

    def on_json(self, data: dict) -> list[Event]:
        return []

    def finish(self, exit_code: int | None) -> list[Event]:
        """Events once the output has ended."""
        return []


# A todo's status in the CLIs' own words -> its state; any other one says nothing new.
TODO_STATES = {
    "pending": PENDING,
    "blocked": PENDING,
    "in_progress": IN_PROGRESS,
    "completed": DONE,
    "cancelled": REMOVED,
    "deleted": REMOVED,
}


def checklist(todos: Any, text: str = "content", merge: bool = False) -> list[Event]:
    """The checklist event of a CLI's list of todos, objects with a `status`, the step's text
    under `text` and perhaps an `id`; none when it is no list."""
    if not isinstance(todos, list):
        return []
    steps = []
    for todo in todos:
        if not isinstance(todo, dict):
            continue
        said, key = todo.get(text), todo.get("id")
        # Cursor's are named as in its protocol: TODO_STATUS_IN_PROGRESS.
        status = str(todo.get("status") or "").lower().removeprefix("todo_status_")
        steps.append(
            Step(
                said if isinstance(said, str) and said.strip() else None,
                TODO_STATES.get(status),
                None if key is None else str(key),
            )
        )
    return [Event(CHECKLIST, checklist=Checklist(steps, merge))]


def own_server_entry(mcp: McpServer) -> dict[str, Any]:
    """cuadrilla's own MCP server as an entry of the shape of mcp.Server.entry()."""
    return {"command": mcp.command, "args": mcp.args, "env": mcp.env}


def turn_servers(ctx: RunContext) -> dict[str, dict[str, Any]]:
    """The MCP servers of a turn, name -> entry as mcp.Server.entry() gives it: the own
    server first (when the turn has it), then the wirings' servers but one of the own name."""
    servers: dict[str, dict[str, Any]] = {}
    if ctx.mcp:
        servers[OWN_SERVER] = own_server_entry(ctx.mcp)
    for name, entry in wired_servers(ctx.wirings).items():
        if name != OWN_SERVER:
            servers[name] = dict(entry)
    return servers


def schema_file(ctx: RunContext) -> Path:
    """The turn's output schema written to its scratch directory, for a CLI that reads it
    from a file."""
    path = ctx.scratch / "output-schema.json"
    path.write_text(json.dumps(ctx.output_schema), encoding="utf-8")
    return path


def with_role_prefix(ctx: RunContext) -> str:
    """The prompt for a CLI without a system-prompt option: the role prompt opens the first
    turn of a session; a resumed session has it already, but may have compacted the
    agent's identity away, so that opens every resumed turn but a compaction."""
    if ctx.system_prompt and not ctx.agent.session_id:
        return f"{ctx.system_prompt}\n\n---\n\n{ctx.prompt}"
    if ctx.identity and ctx.compact_below is None:
        return f"{ctx.identity}\n\n---\n\n{ctx.prompt}"
    return ctx.prompt


# How a CLI without a schema option is asked for a structured answer; extract_json reads it.
SCHEMA_ASK = (
    "Answer with a single JSON value that matches this JSON schema, in one ```json code"
    " block, and write nothing after the block:"
)
FENCE = re.compile(r"```[ \t]*(?:json)?[ \t]*\n(.*?)```", re.DOTALL | re.IGNORECASE)


def schema_in_prompt(prompt: str, schema: dict[str, Any] | None) -> str:
    """The prompt for a CLI without a schema option: the answer schema asked for after it
    (none: the prompt as it is). Nothing enforces it; extract_json reads the answer."""
    if not schema:
        return prompt
    return f"{prompt}\n\n---\n\n{SCHEMA_ASK}\n\n```json\n{json.dumps(schema, indent=2)}\n```\n"


def split_json(text: str) -> tuple[str, Any] | None:
    """An answer to schema_in_prompt as what it says around its JSON and that JSON: the whole
    text when it is JSON, else the last code block that is; None when there is none."""
    try:
        return "", json.loads(text)
    except ValueError:
        pass
    for block in reversed(list(FENCE.finditer(text))):
        try:
            data = json.loads(block.group(1))
        except ValueError:
            continue
        return (text[: block.start()] + text[block.end() :]).strip(), data
    return None


def extract_json(text: str) -> Any | None:
    """The JSON of an answer to schema_in_prompt (split_json); None when there is none (the
    answer stays text)."""
    found = split_json(text or "")
    return None if found is None else found[1]


# How a commit's Co-Authored-By trailer names cuadrilla; `{project}` is the project's name.
TRAILER = "`Co-Authored-By: <name> via {project} <email>`"
# The rule for a CLI that asks for a trailer of its own unless that is switched off.
TRAILER_AS_ASKED = (
    "take the Co-Authored-By trailer your CLI asks for, keep its email exactly, and add "
    "` via {project}` right after the name: " + TRAILER + "; if your CLI asks for no "
    "trailer, add none, and do not invent a trailer or an email."
)
# The rule for a CLI without a trailer of its own: the agent may still add one.
TRAILER_IF_ADDED = (
    "when you add a Co-Authored-By trailer, keep its email exactly and add "
    "` via {project}` right after the name: " + TRAILER + "; do not invent a trailer "
    "or an email."
)


@dataclass(frozen=True)
class Credit:
    """How a provider's agents credit its CLI: `link`, after cuadrilla in the closing line of
    a pull request description, and `trailer_rule`, how a commit's trailer names cuadrilla."""

    link: str
    trailer_rule: str
